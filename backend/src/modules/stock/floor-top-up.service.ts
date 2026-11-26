import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { Principal } from '../../core/authz/authz';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { UNITS } from '../masters/domain/units';
import { StockTransferService } from './stock-transfer.service';

/** The setting: whether a floor item below its floor Min raises a store → floor transfer request by itself */
export const FLOOR_TOP_UP = 'stock.floor_top_up';
export type FloorTopUpMode = 'off' | 'request';

export interface FloorShortage {
  itemId: string; itemName: string; uom: string; plantId: string;
  floorLocationId: string; floorLocationName: string; sourceLocationId: string | null; sourceLocationName: string | null;
  onFloor: number; floorMin: number; floorMax: number;
  /** On draft transfers to the floor already (asked, not moved yet) */
  coming: number;
  /** Up to the floor Max, as far as the store has it */
  toMove: number; inSource: number;
}

/**
 * The production floor's own stock of Floor Inventory items (inks, chemicals) kept between its Min and Max
 * (Storage Policies: floor Min, floor Max, replenished from; ERPNext: Material Request "Material Transfer" raised by a
 * warehouse's reorder level). Below the Min, a draft stock transfer from the store to the floor asks for it up to
 * the Max; the store moves the goods by submitting it. Nothing is asked twice: a draft already asking counts as coming.
 */
@Injectable()
export class FloorTopUpService {
  constructor(private readonly transfers: StockTransferService, private readonly settings: SettingsService) {}

  /** Floor items of a plant below their floor Min (only those asked: itemIds) */
  async shortages(ctx: Ctx, plantId: string, itemIds?: string[]): Promise<FloorShortage[]> {
    if (itemIds && !itemIds.length) return [];
    const res = await ctx.tx.execute<{
      item_id: string; item_name: string; uom: string; floor_id: string | null; floor_name: string | null; source_id: string | null; source_name: string | null;
      floor_min: string; floor_max: string | null; on_floor: string; coming: string; in_source: string;
    }>(sql`
      with pol as (
        select distinct on (i.id) i.id as item_id, i.name as item_name, i.stock_uom as uom, p.floor_min, p.floor_max,
          coalesce((select l.id from storage_locations l where l.id = p.issue_location_id and l.kind = 'production'), (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'production' and l.status = 1 order by l.name limit 1)) as floor_id,
          coalesce(p.replenish_from_location_id, p.receiving_location_id, (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'store' and l.status = 1 order by l.name limit 1)) as source_id
        from material_storage_policies p join items i on (i.id = p.item_id or (p.item_id is null and i.item_type = p.item_type))
        where p.plant_id = ${plantId} and p.status = 'active' and p.floor_min is not null and i.stock_section = 'floor' and i.status = 1
          ${itemIds ? sql`and i.id in ${itemIds}` : sql``}
        order by i.id, (p.item_id is null)
      )
      select pol.item_id, pol.item_name, pol.uom, pol.floor_id, fl.name as floor_name, pol.source_id, sl.name as source_name, pol.floor_min, pol.floor_max,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pol.item_id and b.storage_location_id = pol.floor_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as on_floor,
        coalesce((select sum(tl.quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where t.to_location_id = pol.floor_id and tl.item_id = pol.item_id and d.status = 'draft'), 0) as coming,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pol.item_id and b.storage_location_id = pol.source_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as in_source
      from pol left join storage_locations fl on fl.id = pol.floor_id left join storage_locations sl on sl.id = pol.source_id
      where pol.floor_id is not null`);
    const out: FloorShortage[] = [];
    for (const r of res.rows) {
      const decimals = UNITS[r.uom]?.decimals ?? 3;
      const onFloor = Number(r.on_floor); const coming = Number(r.coming); const floorMin = Number(r.floor_min);
      const floorMax = r.floor_max === null ? floorMin : Math.max(floorMin, Number(r.floor_max));
      if (roundTo(onFloor + coming, decimals) >= floorMin) continue;
      const inSource = Number(r.in_source);
      const toMove = roundTo(Math.max(0, Math.min(floorMax - onFloor - coming, inSource)), decimals);
      out.push({
        itemId: r.item_id, itemName: r.item_name, uom: r.uom, plantId, floorLocationId: r.floor_id as string, floorLocationName: r.floor_name ?? '', sourceLocationId: r.source_id, sourceLocationName: r.source_name,
        onFloor, floorMin, floorMax, coming, toMove, inSource,
      });
    }
    return out.sort((a, b) => a.itemName.localeCompare(b.itemName));
  }

  /**
   * A draft transfer for each source and floor place, a line per lot of the store (oldest batch first) up to what
   * each item needs. Returns the drafts made; an item the store has none of is left for buying (its reorder level)
   */
  async request(ctx: Ctx, plantId: string, itemIds?: string[], actor?: Principal) {
    const short = (await this.shortages(ctx, plantId, itemIds)).filter((s) => s.toMove > 0 && s.sourceLocationId);
    const made = [];
    for (const key of new Set(short.map((s) => `${s.sourceLocationId}|${s.floorLocationId}`))) {
      const group = short.filter((s) => `${s.sourceLocationId}|${s.floorLocationId}` === key);
      const lines = [];
      for (const s of group) {
        lines.push(...await this.lotLines(ctx, s.itemId, s.sourceLocationId as string, s.toMove, s.uom, `Floor top-up: ${s.onFloor} ${s.uom} on the floor, Min ${s.floorMin}, Max ${s.floorMax}`));
      }
      if (!lines.length) continue;
      const [source, floor] = key.split('|');
      // An open top-up draft from that store to that floor takes the new lines: the store keeper sees one request
      const [open] = await ctx.tx.execute<{ id: string }>(sql`
        select t.id from stock_transfers t join documents d on d.id = t.id
        where t.from_location_id = ${source} and t.to_location_id = ${floor} and d.status = 'draft' and t.reason like 'Floor top-up:%'
        order by d.created_at desc limit 1`).then((r) => r.rows);
      if (open) {
        const had = await this.transfers.get(ctx, open.id);
        const names = [...new Set([...(had.reason ?? '').replace(/^Floor top-up: | below the floor Min$/g, '').split(', ').filter(Boolean), ...group.map((g) => g.itemName)])];
        made.push(await this.transfers.update(ctx, open.id, {
          reason: `Floor top-up: ${names.join(', ')} below the floor Min`,
          lines: [...had.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, remarks: l.remarks })), ...lines],
        }, actor));
        continue;
      }
      made.push(await this.transfers.create(ctx, {
        plantId, purpose: 'transfer', fromLocationId: source, toLocationId: floor,
        reason: `Floor top-up: ${group.map((s) => s.itemName).join(', ')} below the floor Min`, lines,
      }, actor));
    }
    return made;
  }

  /**
   * A line per lot of the store (the earliest expiry first, usable batches only) up to the quantity: what a draft transfer
   * to the floor moves
   */
  private async lotLines(ctx: Ctx, itemId: string, sourceId: string, quantity: number, uom: string, remarks: string) {
    const lines = [];
    let left = quantity;
    const lots = await ctx.tx.execute<{ batch: string; q: string }>(sql`
      select b.batch, b.quantity as q from stock_balances b left join stock_batches sb on sb.item_id = b.item_id and sb.batch = b.batch and sb.company_id = b.company_id
      where b.item_id = ${itemId} and b.storage_location_id = ${sourceId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0
        and (sb.id is null or (sb.status = 'usable' and (sb.expiry_date is null or sb.expiry_date >= current_date)))
      order by sb.expiry_date nulls last, sb.created_at nulls last, b.batch`);
    for (const lot of lots.rows) {
      if (left <= 0) break;
      const q = roundTo(Math.min(left, Number(lot.q)), UNITS[uom]?.decimals ?? 3);
      if (q <= 0) continue;
      lines.push({ itemId, storageLocationId: sourceId, batch: lot.batch, stockType: 'unrestricted', quantity: q, uom, remarks });
      left = roundTo(left - q, 6);
    }
    return lines;
  }

  /**
   * Where each floor item of a plant stands (owner 2026-11-23: the Production Floor is the production house; a floor item
   * is used there, never issued): its free stock on the floor, in its store (where the store keeps it: its storage
   * policy's replenish-from or receiving place, else the plant's first store) and on draft transfers to the floor
   */
  async floorFigures(ctx: Ctx, plantId: string, itemIds: string[]) {
    const out = new Map<string, { floorId: string | null; floorName: string | null; sourceId: string | null; sourceName: string | null; onFloor: number; inStore: number; coming: number }>();
    if (!itemIds.length) return out;
    const res = await ctx.tx.execute<{ item_id: string; floor_id: string | null; floor_name: string | null; source_id: string | null; source_name: string | null; on_floor: string; in_store: string; coming: string }>(sql`
      with places as (
        select i.id as item_id,
          coalesce((select l.id from material_storage_policies p join storage_locations l on l.id = p.issue_location_id
                     where p.plant_id = ${plantId} and p.status = 'active' and (p.item_id = i.id or (p.item_id is null and p.item_type = i.item_type)) and l.kind = 'production' order by (p.item_id is null) limit 1),
                   (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'production' and l.status = 1 order by l.code limit 1)) as floor_id,
          coalesce((select coalesce(p.replenish_from_location_id, p.receiving_location_id) from material_storage_policies p
                     where p.plant_id = ${plantId} and p.status = 'active' and (p.item_id = i.id or (p.item_id is null and p.item_type = i.item_type)) and coalesce(p.replenish_from_location_id, p.receiving_location_id) is not null order by (p.item_id is null) limit 1),
                   (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'store' and l.status = 1 order by l.code limit 1)) as source_id
        from items i where i.id in ${itemIds}
      )
      select pl.item_id, pl.floor_id, fl.name as floor_name, pl.source_id, sl.name as source_name,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pl.item_id and b.storage_location_id = pl.floor_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as on_floor,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pl.item_id and b.storage_location_id = pl.source_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as in_store,
        coalesce((select sum(tl.quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where t.to_location_id = pl.floor_id and tl.item_id = pl.item_id and d.status = 'draft'), 0) as coming
      from places pl left join storage_locations fl on fl.id = pl.floor_id left join storage_locations sl on sl.id = pl.source_id`);
    for (const r of res.rows) {
      out.set(r.item_id, { floorId: r.floor_id, floorName: r.floor_name, sourceId: r.source_id, sourceName: r.source_name, onFloor: Number(r.on_floor), inStore: Number(r.in_store), coming: Number(r.coming) });
    }
    return out;
  }

  /**
   * A job's floor items brought to the floor (owner 2026-11-23; ERPNext: Material Transfer for Manufacture): what its
   * lines still need beyond what the floor has and what is on its way, from the store as far as the store has it, on
   * a draft transfer the store moves by submitting it (one per job: a later ask adds to its open draft). Returns the
   * drafts made or added to; an item the store has none of is left for buying
   */
  async requestForJob(ctx: Ctx, plantId: string, label: string, needs: { itemId: string; itemName: string; uom: string; quantity: number }[], actor?: Principal) {
    const total = new Map<string, { itemName: string; uom: string; quantity: number }>();
    for (const n of needs) {
      const had = total.get(n.itemId);
      total.set(n.itemId, { itemName: n.itemName, uom: n.uom, quantity: roundTo((had?.quantity ?? 0) + n.quantity, 6) });
    }
    const figures = await this.floorFigures(ctx, plantId, [...total.keys()]);
    const groups = new Map<string, { floorId: string; sourceId: string; lines: Awaited<ReturnType<FloorTopUpService['lotLines']>>; names: string[] }>();
    for (const [itemId, n] of total) {
      const f = figures.get(itemId);
      if (!f?.floorId || !f.sourceId) continue;
      const decimals = UNITS[n.uom]?.decimals ?? 3;
      const toMove = roundTo(Math.max(0, Math.min(n.quantity - f.onFloor - f.coming, f.inStore)), decimals);
      if (toMove <= 0) continue;
      const key = `${f.sourceId}|${f.floorId}`;
      const g = groups.get(key) ?? { floorId: f.floorId, sourceId: f.sourceId, lines: [], names: [] };
      g.lines.push(...await this.lotLines(ctx, itemId, f.sourceId, toMove, n.uom, `${label} needs ${n.quantity} ${n.uom}: ${f.onFloor} on the floor${f.coming ? `, ${f.coming} coming` : ''}`));
      g.names.push(n.itemName);
      groups.set(key, g);
    }
    const made = [];
    for (const g of groups.values()) {
      if (!g.lines.length) continue;
      const reason = `Floor supply: ${label}`;
      const [open] = (await ctx.tx.execute<{ id: string }>(sql`
        select t.id from stock_transfers t join documents d on d.id = t.id
        where t.from_location_id = ${g.sourceId} and t.to_location_id = ${g.floorId} and d.status = 'draft' and t.reason = ${reason}
        order by d.created_at desc limit 1`)).rows;
      if (open) {
        const had = await this.transfers.get(ctx, open.id);
        made.push(await this.transfers.update(ctx, open.id, {
          reason, lines: [...had.lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, quantity: l.quantity, remarks: l.remarks })), ...g.lines],
        }, actor));
        continue;
      }
      made.push(await this.transfers.create(ctx, { plantId, purpose: 'transfer', fromLocationId: g.sourceId, toLocationId: g.floorId, reason, lines: g.lines }, actor));
    }
    return made;
  }

  /** After a posting (StockLedgerService.onPosted): floor items it moved at a floor place, topped up when the setting asks */
  async afterPosting(ctx: Ctx, moved: { itemIds: string[]; locationIds: string[]; plantIds: string[] }) {
    if (!moved.itemIds.length || !moved.locationIds.length) return;
    const floors = await ctx.tx.execute<{ plant_id: string }>(sql`
      select distinct l.plant_id from storage_locations l where l.id in ${moved.locationIds} and l.kind = 'production'`);
    if (!floors.rows.length) return;
    const floorItems = (await ctx.tx.execute<{ id: string }>(sql`select id from items where id in ${moved.itemIds} and stock_section = 'floor'`)).rows.map((r) => r.id);
    if (!floorItems.length) return;
    for (const { plant_id: plantId } of floors.rows) {
      if ((await this.settings.get<FloorTopUpMode>(ctx, FLOOR_TOP_UP, { plantId })).value !== 'request') continue;
      await this.request(ctx, plantId, floorItems);
    }
  }
}
