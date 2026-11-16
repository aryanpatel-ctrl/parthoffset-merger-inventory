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
        let left = s.toMove;
        const lots = await ctx.tx.execute<{ batch: string; q: string }>(sql`
          select b.batch, b.quantity as q from stock_balances b left join stock_batches sb on sb.item_id = b.item_id and sb.batch = b.batch and sb.company_id = b.company_id
          where b.item_id = ${s.itemId} and b.storage_location_id = ${s.sourceLocationId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0
            and (sb.id is null or (sb.status = 'usable' and (sb.expiry_date is null or sb.expiry_date >= current_date)))
          order by sb.expiry_date nulls last, sb.created_at nulls last, b.batch`);
        for (const lot of lots.rows) {
          if (left <= 0) break;
          const q = roundTo(Math.min(left, Number(lot.q)), UNITS[s.uom]?.decimals ?? 3);
          if (q <= 0) continue;
          lines.push({ itemId: s.itemId, storageLocationId: s.sourceLocationId as string, batch: lot.batch, stockType: 'unrestricted', quantity: q, uom: s.uom, remarks: `Floor top-up: ${s.onFloor} ${s.uom} on the floor, Min ${s.floorMin}, Max ${s.floorMax}` });
          left = roundTo(left - q, 6);
        }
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
