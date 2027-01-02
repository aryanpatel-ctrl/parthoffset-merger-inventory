import { LIVE_REORDER_RULE } from '../../../modules/stock/planning-policy.service';
import { Injectable } from '@nestjs/common';
import { and, inArray, sql } from 'drizzle-orm';
import { pushTo } from '../../../common/collections';
import { Ctx } from '../../../db/db.service';
import { materialPlanningPolicies, items, plants, storageLocations } from '../../../db/schema';
import { TRANSFERS } from '../../../modules/stock/domain/movement-types';
import { ReservationService } from '../../../modules/stock/reservation.service';
import { StockLedgerService } from '../../../modules/stock/stock-ledger.service';
import { inScope, DataScope } from '../../../core/authz/data-scope';
import { LotKey, lotIdOf, lotIdSql } from './lot-id';
import { Holder, ItemFacts, lotStateOf, round3, shareReservations, ViewLot } from './old-stock';

type Scope = DataScope;
/** An item's reservation at a plant: reserved, free and the MRs holding it */
type Allocation = { reserved: number; free: number; holders: Holder[] };
const uniq = <T>(list: T[]) => [...new Set(list)];
const d = (v: unknown) => (v ? new Date(String(v)) : null);

/**
 * The platform's stock as the current screens read it: its lots (StockLedgerService.balances) with what the stock
 * rows show next to them, looked up (item type, bin code and kind, first and last movement, each item's reservation
 * from ReservationService spread over its usable lots), an item's movements with their documents, and where a held
 * lot came from. Reads only: no figure here is the platform's own rule, they are its answers put side by side.
 */
@Injectable()
export class StockViewService {
  constructor(private readonly ledger: StockLedgerService, private readonly reservations: ReservationService) {}

  /**
   * The items' minimum stock: their reorder levels (the one place for it; owner 2026-11-02), per company and item, and
   * per item the highest of its companies' (a whole-item view)
   */
  private async minimumsOf(ctx: Ctx, itemIds: string[]) {
    const rows = itemIds.length ? await ctx.tx.select({ companyId: materialPlanningPolicies.companyId, itemId: materialPlanningPolicies.itemId, level: materialPlanningPolicies.reorderPoint })
      .from(materialPlanningPolicies).where(and(inArray(materialPlanningPolicies.itemId, itemIds), LIVE_REORDER_RULE)) : [];
    const byCompany = new Map(rows.map((r) => [`${r.companyId}|${r.itemId}`, Number(r.level)]));
    const byItem = new Map<string, number>();
    for (const r of rows) byItem.set(r.itemId as string, Math.max(byItem.get(r.itemId as string) ?? 0, Number(r.level)));
    return { byCompany, byItem };
  }

  /** The lots with stock (quality-inspection stock too when asked), with each item's reservation shared over them */
  async lots(ctx: Ctx, scope: Scope, f: { itemIds?: string[]; storageLocationId?: string; includeQc?: boolean } = {}): Promise<{ lots: ViewLot[]; allocations: Map<string, Allocation> }> {
    if (f.itemIds && !f.itemIds.length) return { lots: [] as ViewLot[], allocations: new Map<string, Allocation>() };
    // One bin's lots: the holds shared over every lot of their items first (as the whole Stock Balance shares them), then
    // that bin's kept; sharing over the bin alone would put the plant's whole hold on it
    if (f.storageLocationId) {
      const here = await this.ledger.balances(ctx, { itemIds: f.itemIds, storageLocationId: f.storageLocationId, scopes: scope, freeOnly: true });
      const all = await this.lots(ctx, scope, { itemIds: uniq(here.map((r) => r.itemId)), includeQc: f.includeQc });
      // (a group of racks and bins: the lots in every bin under it)
      const places = new Set(here.map((r) => r.storageLocationId));
      return { lots: all.lots.filter((l) => places.has(l.storageLocationId)), allocations: all.allocations };
    }
    // The current screens know free stock only: a job's, a supplier's or an order's special stock is not theirs to show
    const rows = await this.ledger.balances(ctx, { itemIds: f.itemIds, storageLocationId: f.storageLocationId, scopes: scope, freeOnly: true });
    const itemIds = uniq(rows.map((r) => r.itemId));
    const locIds = uniq(rows.map((r) => r.storageLocationId));
    if (!rows.length) return { lots: [] as ViewLot[], allocations: new Map<string, Allocation>() };
    const [itemInfo, locInfo, dates, minimums] = await Promise.all([
      ctx.tx.select({ id: items.id, itemType: items.itemType, stockSection: items.stockSection }).from(items).where(inArray(items.id, itemIds)),
      ctx.tx.select({ id: storageLocations.id, code: storageLocations.code, kind: storageLocations.kind, plantName: plants.name }).from(storageLocations)
        .innerJoin(plants, sql`${plants.id} = ${storageLocations.plantId}`).where(inArray(storageLocations.id, locIds)),
      this.lotDates(ctx, itemIds),
      this.minimumsOf(ctx, itemIds),
    ]);
    const itemOf = new Map(itemInfo.map((i) => [i.id, i]));
    const locOf = new Map(locInfo.map((l) => [l.id, l]));
    // What lies in work in process or at a vendor (reusable waste, our blanks: 0375) is in the Stock Ledger, never the store's to handle
    const lots: ViewLot[] = rows.filter((r) => !['wip', 'vendor'].includes(locOf.get(r.storageLocationId)?.kind ?? '')).map((r) => {
      const loc = locOf.get(r.storageLocationId);
      const key = lotIdOf(r);
      const at = dates.get(key);
      const lot: ViewLot = {
        lotId: key, itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, itemType: itemOf.get(r.itemId)?.itemType ?? 'other', stockSection: itemOf.get(r.itemId)?.stockSection ?? 'store', uom: r.uom,
        minStock: minimums.byCompany.get(`${r.companyId}|${r.itemId}`) ?? 0, storageLocationId: r.storageLocationId, locationName: r.location, locationCode: loc?.code ?? '',
        locationKind: loc?.kind ?? 'store', plantId: r.plantId, plantName: loc?.plantName ?? '', companyId: r.companyId, batch: r.batch, stockType: r.stockType,
        quantity: r.quantity, value: r.value, rate: r.rate, expiryDate: r.expiryDate ?? null, batchStatus: r.batchStatus ?? null, expired: !!r.expired,
        state: 'usable', firstIn: at?.firstIn ?? null, lastIn: at?.lastIn ?? null, lastOut: at?.lastOut ?? null, lastAt: at?.lastAt ?? null, reserved: 0, available: 0,
      };
      lot.state = lotStateOf(lot);
      return lot;
    });
    const allocations = await this.allocations(ctx, itemIds, uniq(lots.map((l) => l.plantId)));
    const reservedByKey = new Map([...allocations].map(([k, a]) => [k, a.reserved]));
    shareReservations(lots, reservedByKey);
    return { lots: f.includeQc ? lots : lots.filter((l) => l.state !== 'in_qc'), allocations };
  }

  /** Each item's reservation at each plant (key item|plant): reserved, free and the MRs holding it */
  async allocations(ctx: Ctx, itemIds: string[], plantIds: string[]) {
    const out = new Map<string, Allocation>();
    if (!itemIds.length || !plantIds.length) return out;
    const all = await this.reservations.allocations(ctx, itemIds, plantIds);
    // Each holding MR's job (its Job Card), named next to the MR
    const mrIds = uniq([...all.values()].flatMap((a) => a.demands.filter((dm) => (a.reserved.get(dm.lineId) ?? 0) > 0).map((dm) => dm.mrId)));
    const jobs = mrIds.length ? (await ctx.tx.execute<{ id: string; job_id: string | null; job_no: string | null }>(sql`
      select m.id, m.job_doc_id as job_id, d.number as job_no from material_requisitions m left join documents d on d.id = m.job_doc_id where m.id in ${mrIds}`)).rows : [];
    const jobOf = new Map(jobs.map((j) => [j.id, j]));
    for (const [key, a] of all) {
      const holders = a.demands.map((dm) => ({
        mrId: dm.mrId, requisitionNo: dm.number, lineId: dm.lineId, reserved: round3(a.reserved.get(dm.lineId) ?? 0), jobCardId: jobOf.get(dm.mrId)?.job_id ?? null, jobCardNo: jobOf.get(dm.mrId)?.job_no ?? null,
      })).filter((h) => h.reserved > 0);
      out.set(key, { reserved: round3(holders.reduce((t, h) => t + h.reserved, 0)), free: round3(a.free), holders });
    }
    return out;
  }

  /** First and last movement of each lot of the items (by lot id) */
  private async lotDates(ctx: Ctx, itemIds: string[]) {
    const out = new Map<string, { firstIn: Date | null; lastIn: Date | null; lastOut: Date | null; lastAt: Date | null }>();
    if (!itemIds.length) return out;
    const res = await ctx.tx.execute<{ storage_location_id: string; item_id: string; batch: string; stock_type: string; first_in: string | null; last_in: string | null; last_out: string | null; last_at: string | null }>(sql`
      select storage_location_id, item_id, batch, stock_type, min(moment) filter (where quantity > 0) as first_in, max(moment) filter (where quantity > 0) as last_in,
             max(moment) filter (where quantity < 0) as last_out, max(created_at) as last_at
      from stock_movements where item_id in ${itemIds} and special_stock = '' group by storage_location_id, item_id, batch, stock_type`);
    for (const r of res.rows) {
      out.set(lotIdOf({ storageLocationId: r.storage_location_id, itemId: r.item_id, batch: r.batch, stockType: r.stock_type }), { firstIn: d(r.first_in), lastIn: d(r.last_in), lastOut: d(r.last_out), lastAt: d(r.last_at) });
    }
    return out;
  }

  /** A lot by the id the screens keep for it (lot-id.ts), or null */
  async findLot(ctx: Ctx, id: unknown): Promise<LotKey | null> {
    const text = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (!/^[0-9a-f]{24}$/.test(text)) return null;
    const res = await ctx.tx.execute<{ storage_location_id: string; item_id: string; batch: string; stock_type: string }>(sql`
      select storage_location_id, item_id, batch, stock_type from stock_balances where special_stock = '' and ${lotIdSql()} = ${text} limit 1`);
    const r = res.rows[0];
    return r ? { storageLocationId: r.storage_location_id, itemId: r.item_id, batch: r.batch, stockType: r.stock_type } : null;
  }

  /** Items in the user's scope whose every lot is empty now (the current app lists them as out of stock) */
  async emptyItems(ctx: Ctx, scope: Scope, itemType?: string) {
    const where = inScope(scope, sql`b.company_id`, sql`b.plant_id`);
    const res = await ctx.tx.execute<{ item_id: string }>(sql`
      select distinct b.item_id from stock_balances b
      where b.quantity = 0 and b.special_stock = '' and b.item_id not in (select s.id from items s where s.system_key is not null) ${where ? sql`and ${where}` : sql``}
        and not exists (select 1 from stock_balances c where c.item_id = b.item_id and c.special_stock = '' and c.quantity > 0 ${inScope(scope, sql`c.company_id`, sql`c.plant_id`) ? sql`and ${inScope(scope, sql`c.company_id`, sql`c.plant_id`)}` : sql``})
        ${itemType ? sql`and b.item_id in (select i.id from items i where i.item_type = ${itemType})` : sql``}`);
    return res.rows.map((r) => r.item_id);
  }

  /** What a Stock Balance row says about each item besides its lots: name, code, unit, reservation, last movement */
  async itemFacts(ctx: Ctx, itemIds: string[], allocations: Map<string, { reserved: number; free: number; holders: Holder[] }>): Promise<Map<string, ItemFacts>> {
    const out = new Map<string, ItemFacts>();
    if (!itemIds.length) return out;
    const [rows, last, minimums] = await Promise.all([
      ctx.tx.select({ id: items.id, code: items.code, itemType: items.itemType, stockSection: items.stockSection, name: items.name, stockUom: items.stockUom }).from(items).where(inArray(items.id, itemIds)),
      ctx.tx.execute<{ item_id: string; at: string }>(sql`select item_id, max(created_at) as at from stock_movements where item_id in ${itemIds} group by item_id`),
      this.minimumsOf(ctx, itemIds),
    ]);
    const lastOf = new Map(last.rows.map((r) => [r.item_id, d(r.at)]));
    // Each item's plants (keys item|plant) grouped once
    const plantsOf = new Map<string, { reserved: number; free: number; holders: Holder[] }[]>();
    for (const [key, a] of allocations) pushTo(plantsOf, key.slice(0, key.indexOf('|')), a);
    for (const r of rows) {
      let reserved = 0; let free = 0; const holders: Holder[] = [];
      for (const a of plantsOf.get(r.id) ?? []) { reserved += a.reserved; free += a.free; holders.push(...a.holders); }
      out.set(r.id, { itemId: r.id, itemType: r.itemType, stockSection: r.stockSection, itemName: r.name, itemCode: r.code, uom: r.stockUom, minStock: minimums.byItem.get(r.id) ?? 0, reserved: round3(reserved), free: round3(free), holders, lastMovementAt: lastOf.get(r.id) ?? null });
    }
    return out;
  }

  /** The MR lines behind holders: their quantity, what was issued, when decided, the MR's status */
  async holderLines(ctx: Ctx, lineIds: string[]) {
    if (!lineIds.length) return new Map<string, { quantity: number; issued: number; decidedAt: Date | null; status: string }>();
    const res = await ctx.tx.execute<{ id: string; quantity: string; issued_qty: string; decided_at: string | null; status: string }>(sql`
      select l.id, l.quantity, l.issued_qty, l.decided_at, d.status from mr_lines l join documents d on d.id = l.mr_id where l.id in ${lineIds}`);
    return new Map(res.rows.map((r) => [r.id, { quantity: Number(r.quantity), issued: Number(r.issued_qty), decidedAt: d(r.decided_at), status: r.status }]));
  }

  /**
   * An item's movements, newest first: the lot's balance after each, the document behind it (a reversal: the document
   * of what it reverses), whether it was reversed later, who posted it, and the other leg of a transfer (its stock
   * type and bin kind, for the words)
   */
  async movements(ctx: Ctx, itemId: string, limit = 200) {
    const res = await ctx.tx.execute<Record<string, string | null>>(sql`
      select m.id, m.movement_type, m.storage_location_id, sl.name as bin, sl.kind as kind, m.batch, m.stock_type, m.quantity, m.value, m.entry_quantity, m.entry_uom,
             m.moment, m.created_at, m.reversal_of, md.posting_date::text as posting_date, md.reason, md.user_id, d.number as matdoc_number,
             rd.id as ref_id, rd.doc_type as ref_type, rd.number as ref_number,
             exists (select 1 from material_documents r where r.reversal_of = md.id) as reversed,
             p.stock_type as pair_stock_type, pl.kind as pair_kind,
             sum(m.quantity) over (partition by m.storage_location_id, m.batch, m.stock_type, m.special_stock, m.special_ref order by m.moment, m.created_at, m.material_doc_id, m.line_no) as balance
      from stock_movements m
      join material_documents md on md.id = m.material_doc_id
      join documents d on d.id = md.id
      join storage_locations sl on sl.id = m.storage_location_id
      left join material_documents om on om.id = md.reversal_of
      left join documents rd on rd.id = coalesce(om.reference_doc_id, md.reference_doc_id)
      left join lateral (
        select x.stock_type, x.storage_location_id from stock_movements x
        where m.movement_type in ${TRANSFERS} and x.material_doc_id = m.material_doc_id and x.item_id = m.item_id and x.movement_type = m.movement_type and x.quantity = -m.quantity and x.id <> m.id
        order by abs(x.line_no - m.line_no) limit 1
      ) p on true
      left join storage_locations pl on pl.id = p.storage_location_id
      where m.item_id = ${itemId} and m.special_stock = ''
      order by m.moment desc, m.created_at desc, m.material_doc_id desc, m.line_no desc
      limit ${limit}`);
    return res.rows;
  }

  /** Where each held lot's stock came from: its last inflow (when, the document, the movement, the source lot's batch) */
  async lastInflows(ctx: Ctx, lots: LotKey[]) {
    const out = new Map<string, Record<string, string | null>>();
    if (!lots.length) return out;
    // Every lot in one query (a lateral look-up each), not one query per lot
    const keys = sql.join(lots.map((l) => sql`(${l.storageLocationId}::uuid, ${l.itemId}::uuid, ${l.batch}::text, ${l.stockType}::text)`), sql`, `);
    const res = await ctx.tx.execute<Record<string, string | null>>(sql`
      select k.loc as key_location, k.item as key_item, k.batch as key_batch, k.st as key_stock_type, x.*
      from (values ${keys}) as k(loc, item, batch, st)
      cross join lateral (
        select m.moment, m.movement_type, md.reason, rd.id as ref_id, rd.doc_type as ref_type, rd.number as ref_number, d.number as matdoc_number,
               (select y.batch from stock_movements y where y.material_doc_id = m.material_doc_id and y.item_id = m.item_id and y.quantity < 0 order by abs(y.line_no - m.line_no) limit 1) as source_batch
        from stock_movements m join material_documents md on md.id = m.material_doc_id join documents d on d.id = md.id
        left join documents rd on rd.id = md.reference_doc_id
        where m.storage_location_id = k.loc and m.item_id = k.item and m.batch = k.batch and m.stock_type = k.st and m.special_stock = '' and m.quantity > 0
        order by m.moment desc, m.created_at desc limit 1
      ) x`);
    for (const r of res.rows) {
      out.set(lotIdOf({ storageLocationId: String(r.key_location), itemId: String(r.key_item), batch: String(r.key_batch ?? ''), stockType: String(r.key_stock_type) }), r);
    }
    return out;
  }

  /** Documents by number (the purchase returns holding a lot) */
  async docIdsByNumber(ctx: Ctx, docType: string, numbers: string[]) {
    if (!numbers.length) return new Map<string, string>();
    const res = await ctx.tx.execute<{ id: string; number: string }>(sql`select id, number from documents where doc_type = ${docType} and number in ${numbers}`);
    return new Map(res.rows.map((r) => [r.number, r.id]));
  }
}
