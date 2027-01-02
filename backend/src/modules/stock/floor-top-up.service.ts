import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { beforeCommit, Ctx, txState } from '../../db/db.service';
import { unitsOf } from '../masters/unit-views';
import { BATCH_ROOT_JOIN, BATCH_USABLE, ReservationService } from './reservation.service';
import { StockTransferService } from './stock-transfer.service';

/**
 * Where an item `i` is kept at a plant (one rule for the top-up, a job's floor supply and the floor entries): its floor,
 * the storage policy's issue place on the floor (its own row before its type's), else the plant's first active
 * production place by code; the store that fills it, the policy's replenish-from else receiving place, else the
 * plant's first active store by code. Inactive places are never chosen. When the policy lists the places the item may
 * sit in, the floor is one of them (none on the floor: no floor, so the item is not moved there)
 */
const placesSql = (plantId: string) => {
  // The places the item may sit in: its own row's list, else its type's (as storagePolicyFor); null when none listed
  const allowed = sql`(select p.allowed_location_ids from material_storage_policies p
             where p.plant_id = ${plantId} and p.status = 'active' and (p.item_id = i.id or (p.item_id is null and p.item_type = i.item_type)) and cardinality(p.allowed_location_ids) > 0
             order by (p.item_id is null) limit 1)`;
  return sql`
  coalesce((select l.id from material_storage_policies p join storage_locations l on l.id = p.issue_location_id
             where p.plant_id = ${plantId} and p.status = 'active' and (p.item_id = i.id or (p.item_id is null and p.item_type = i.item_type)) and l.kind = 'production' and l.status = 1
               and (${allowed} is null or l.id = any(${allowed}::uuid[]))
             order by (p.item_id is null) limit 1),
           (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'production' and l.status = 1 and not l.is_group
               and (${allowed} is null or l.id = any(${allowed}::uuid[])) order by l.code limit 1)) as floor_id,
  coalesce((select l.id from material_storage_policies p join storage_locations l on l.id = coalesce(p.replenish_from_location_id, p.receiving_location_id)
             where p.plant_id = ${plantId} and p.status = 'active' and (p.item_id = i.id or (p.item_id is null and p.item_type = i.item_type)) and l.status = 1
             order by (p.item_id is null) limit 1),
           (select l.id from storage_locations l where l.plant_id = ${plantId} and l.kind = 'store' and l.status = 1 and not l.is_group order by l.code limit 1)) as source_id`;
};

/**
 * What draft transfers already ask of the item's store (`a`: the row with item_id and source_id): asked, not moved yet,
 * so not there to ask again (a second Ask the store, or a job's Floor supply after a top-up, never asks for it twice)
 */
const ASKED_OUT = (a: 'pol' | 'pl') => sql.raw(`coalesce((select sum(tl.quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where tl.storage_location_id = ${a}.source_id and tl.item_id = ${a}.item_id and d.status = 'draft' and t.sent_at is null), 0)`);

/** What the postings of one transaction moved on the floor, topped up once just before it commits */
interface Pending { ctx: Ctx; plants: Map<string, Set<string>> }
const PENDING = 'stock:floor-top-up';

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
  private readonly log = new Logger(FloorTopUpService.name);

  constructor(private readonly transfers: StockTransferService, private readonly settings: SettingsService, private readonly reservations: ReservationService) {}

  /** Floor items of a plant below their floor Min (only those asked: itemIds) */
  async shortages(ctx: Ctx, plantId: string, itemIds?: string[]): Promise<FloorShortage[]> {
    if (itemIds && !itemIds.length) return [];
    const res = await ctx.tx.execute<{
      item_id: string; item_name: string; uom: string; floor_id: string | null; floor_name: string | null; source_id: string | null; source_name: string | null;
      floor_min: string; floor_max: string | null; on_floor: string; coming: string; in_source: string;
    }>(sql`
      with mins as (
        select distinct on (i.id) i.id as item_id, p.floor_min, p.floor_max
        from material_storage_policies p join items i on (i.id = p.item_id or (p.item_id is null and i.item_type = p.item_type))
        where p.plant_id = ${plantId} and p.status = 'active' and p.floor_min is not null and i.stock_section = 'floor' and i.status = 1
          ${itemIds ? sql`and i.id in ${itemIds}` : sql``}
        order by i.id, (p.item_id is null)
      ),
      pol as (
        select m.item_id, i.name as item_name, i.stock_uom as uom, m.floor_min, m.floor_max, ${placesSql(plantId)}
        from mins m join items i on i.id = m.item_id
      )
      select pol.item_id, pol.item_name, pol.uom, pol.floor_id, fl.name as floor_name, pol.source_id, sl.name as source_name, pol.floor_min, pol.floor_max,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pol.item_id and b.storage_location_id = pol.floor_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as on_floor,
        coalesce((select sum(tl.quantity - tl.received_quantity - tl.returned_quantity - tl.lost_quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where t.to_location_id = pol.floor_id and tl.item_id = pol.item_id and d.status = 'draft'), 0) as coming,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pol.item_id and b.storage_location_id = pol.source_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0)
          - ${ASKED_OUT('pol')} as in_source
      from pol left join storage_locations fl on fl.id = pol.floor_id left join storage_locations sl on sl.id = pol.source_id
      where pol.floor_id is not null`);
    const out: FloorShortage[] = [];
    const units = await unitsOf(ctx);
    for (const r of res.rows) {
      const decimals = units.decimals(r.uom);
      const onFloor = Number(r.on_floor); const coming = Number(r.coming); const floorMin = Number(r.floor_min);
      const floorMax = r.floor_max === null ? floorMin : Math.max(floorMin, Number(r.floor_max));
      if (roundTo(onFloor + coming, decimals) >= floorMin) continue;
      const inSource = Math.max(0, Number(r.in_source));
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
        where t.from_location_id = ${source} and t.to_location_id = ${floor} and d.status = 'draft' and t.sent_at is null and t.reason like 'Floor top-up:%'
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
    // Usable as the holds and the ledger count it: the batch it follows, expiry on the company's own day; less what
    // draft transfers already take of the lot
    const lots = await ctx.tx.execute<{ batch: string; q: string }>(sql`
      select b.batch, b.quantity - coalesce((select sum(tl.quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where tl.storage_location_id = b.storage_location_id and tl.item_id = b.item_id and tl.batch = b.batch and tl.stock_type = 'unrestricted' and d.status = 'draft' and t.sent_at is null), 0) as q
      from stock_balances b ${BATCH_ROOT_JOIN}
      where b.item_id = ${itemId} and b.storage_location_id = ${sourceId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0
        and ${BATCH_USABLE}
      order by r.expiry_date nulls last, sb.created_at nulls last, b.batch`);
    const units = await unitsOf(ctx);
    for (const lot of lots.rows) {
      if (left <= 0) break;
      const q = units.round(Math.min(left, Number(lot.q)), uom);
      if (q <= 0) continue;
      lines.push({ itemId, storageLocationId: sourceId, batch: lot.batch, stockType: 'unrestricted', quantity: q, uom, remarks });
      left = roundTo(left - q, 6);
    }
    return lines;
  }

  /**
   * Where each floor item of a plant stands (owner 2026-11-23: the Production Floor is the production house; a floor item
   * is used there, never issued): its floor and its store (placesSql), its free stock on each and on draft transfers
   * to the floor
   */
  async floorFigures(ctx: Ctx, plantId: string, itemIds: string[]) {
    const out = new Map<string, { floorId: string | null; floorName: string | null; sourceId: string | null; sourceName: string | null; onFloor: number; inStore: number; coming: number }>();
    if (!itemIds.length) return out;
    const res = await ctx.tx.execute<{ item_id: string; floor_id: string | null; floor_name: string | null; source_id: string | null; source_name: string | null; on_floor: string; in_store: string; coming: string }>(sql`
      with places as (
        select i.id as item_id, ${placesSql(plantId)}
        from items i where i.id in ${itemIds}
      )
      select pl.item_id, pl.floor_id, fl.name as floor_name, pl.source_id, sl.name as source_name,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pl.item_id and b.storage_location_id = pl.floor_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0) as on_floor,
        coalesce((select sum(b.quantity) from stock_balances b where b.item_id = pl.item_id and b.storage_location_id = pl.source_id and b.stock_type = 'unrestricted' and b.special_stock = ''), 0)
          - ${ASKED_OUT('pl')} as in_store,
        coalesce((select sum(tl.quantity - tl.received_quantity - tl.returned_quantity - tl.lost_quantity) from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines tl on tl.transfer_id = t.id
          where t.to_location_id = pl.floor_id and tl.item_id = pl.item_id and d.status = 'draft'), 0) as coming
      from places pl left join storage_locations fl on fl.id = pl.floor_id left join storage_locations sl on sl.id = pl.source_id`);
    for (const r of res.rows) {
      out.set(r.item_id, { floorId: r.floor_id, floorName: r.floor_name, sourceId: r.source_id, sourceName: r.source_name, onFloor: Number(r.on_floor), inStore: Math.max(0, Number(r.in_store)), coming: Number(r.coming) });
    }
    return out;
  }

  /**
   * A job's floor items brought to the floor (owner 2026-11-23; ERPNext: Material Transfer for Manufacture): what its
   * lines still need beyond what the floor has and what is on its way, from the store as far as the store has it, on
   * a draft transfer the store moves by submitting it (one per job: a later ask adds to its open draft). The floor's
   * stock is shared: what the other jobs in production still hold of it to use is theirs, so only the rest counts for
   * this job (needs give their MR line, mrLineId, to tell this job's holds from theirs). Returns the drafts made or
   * added to; an item the store has none of is left for buying
   */
  async requestForJob(ctx: Ctx, plantId: string, label: string, needs: { itemId: string; itemName: string; uom: string; quantity: number; mrLineId?: string | null }[], actor?: Principal) {
    const total = new Map<string, { itemName: string; uom: string; quantity: number }>();
    for (const n of needs) {
      const had = total.get(n.itemId);
      total.set(n.itemId, { itemName: n.itemName, uom: n.uom, quantity: roundTo((had?.quantity ?? 0) + n.quantity, 6) });
    }
    const figures = await this.floorFigures(ctx, plantId, [...total.keys()]);
    const othersHold = await this.othersInProduction(ctx, plantId, [...total.keys()], new Set(needs.map((n) => n.mrLineId).filter((id): id is string => !!id)));
    const groups = new Map<string, { floorId: string; sourceId: string; lines: Awaited<ReturnType<FloorTopUpService['lotLines']>>; names: string[] }>();
    for (const [itemId, n] of total) {
      const f = figures.get(itemId);
      if (!f?.floorId || !f.sourceId) continue;
      const decimals = (await unitsOf(ctx)).decimals(n.uom);
      const others = othersHold.get(itemId) ?? 0;
      const toMove = roundTo(Math.max(0, Math.min(n.quantity, n.quantity + others - f.onFloor - f.coming, f.inStore)), decimals);
      if (toMove <= 0) continue;
      const key = `${f.sourceId}|${f.floorId}`;
      const g = groups.get(key) ?? { floorId: f.floorId, sourceId: f.sourceId, lines: [], names: [] };
      g.lines.push(...await this.lotLines(ctx, itemId, f.sourceId, toMove, n.uom, `${label} needs ${n.quantity} ${n.uom}: ${f.onFloor} on the floor${others ? `, ${roundTo(others, decimals)} of it for other jobs` : ''}${f.coming ? `, ${f.coming} coming` : ''}`));
      g.names.push(n.itemName);
      groups.set(key, g);
    }
    const made = [];
    for (const g of groups.values()) {
      if (!g.lines.length) continue;
      const reason = `Floor supply: ${label}`;
      const [open] = (await ctx.tx.execute<{ id: string }>(sql`
        select t.id from stock_transfers t join documents d on d.id = t.id
        where t.from_location_id = ${g.sourceId} and t.to_location_id = ${g.floorId} and d.status = 'draft' and t.sent_at is null and t.reason = ${reason}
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

  /** What the other jobs in production (submitted, not stopped) still hold of each item at the plant to use */
  private async othersInProduction(ctx: Ctx, plantId: string, itemIds: string[], mine: Set<string>) {
    const out = new Map<string, number>();
    if (!itemIds.length) return out;
    for (const [key, a] of await this.reservations.allocations(ctx, itemIds, [plantId])) {
      const held = a.demands.filter((d) => d.submitted && !d.ownOnly && !mine.has(d.lineId)).reduce((t, d) => t + (a.reserved.get(d.lineId) ?? 0), 0);
      if (held > 0) out.set(key.slice(0, key.indexOf('|')), held);
    }
    return out;
  }

  /**
   * After a posting (StockLedgerService.onPosted): floor items it moved at a floor place, topped up when the setting
   * asks. Kept for the end of the transaction (beforeCommit): the document that posted has its own status by then (a
   * transfer being submitted is no draft that counts as coming or takes new lines). Best effort: a top-up refused (a
   * place switched off, a draft at its line limit) is logged and never undoes the posting that asked for it
   */
  async afterPosting(ctx: Ctx, moved: { itemIds: string[]; locationIds: string[]; plantIds: string[] }) {
    if (!moved.itemIds.length || !moved.locationIds.length) return;
    const floors = await ctx.tx.execute<{ plant_id: string }>(sql`
      select distinct l.plant_id from storage_locations l where l.id in ${moved.locationIds} and l.kind = 'production'`);
    if (!floors.rows.length) return;
    const floorItems = (await ctx.tx.execute<{ id: string }>(sql`select id from items where id in ${moved.itemIds} and stock_section = 'floor'`)).rows.map((r) => r.id);
    if (!floorItems.length) return;
    const w = txState<Pending>(PENDING, (tx) => ({ ctx: { tx, tenantId: ctx.tenantId, userId: ctx.userId }, plants: new Map() }));
    const now: Pending = w ?? { ctx, plants: new Map() };
    for (const { plant_id: plantId } of floors.rows) {
      const set = now.plants.get(plantId) ?? new Set<string>();
      for (const id of floorItems) set.add(id);
      now.plants.set(plantId, set);
    }
    // Outside a transaction (nothing to wait for): now
    if (!w || !beforeCommit(PENDING, () => this.flush(w))) await this.flush(now);
  }

  private async flush(w: Pending) {
    const plants = [...w.plants];
    w.plants.clear();
    for (const [plantId, itemIds] of plants) {
      if ((await this.settings.get<FloorTopUpMode>(w.ctx, FLOOR_TOP_UP, { plantId })).value !== 'request') continue;
      try {
        // A savepoint: a refused top-up leaves nothing half made
        await w.ctx.tx.transaction(async (sp) => { await this.request({ ...w.ctx, tx: sp }, plantId, [...itemIds]); });
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        this.log.warn(`Floor top-up at plant ${plantId} not asked: ${e.message}`);
      }
    }
  }
}
