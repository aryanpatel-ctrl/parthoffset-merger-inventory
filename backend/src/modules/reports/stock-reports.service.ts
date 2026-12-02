import { pushTo } from '../../common/collections';
import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { filterDateOf, idsOf } from '../../common/list-filters';
import { Paging, parsePaging } from '../../common/paging';
import { SettingsService } from '../../core/settings/settings.service';
import { DomainError } from '../../core/domain-error';
import { locationSubtreeSql } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { ITEM_TYPES, stockSectionOf } from '../masters/domain/item-types';
import { STOCK_TYPES, stockTypeOf } from '../stock/domain/movement-types';
import { roundTo } from '../../common/numbers';
import { localToday, DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { USABLE_KINDS } from '../stock/reservation.service';
import { IssueCheckService } from '../stock/issue-check.service';
import { AGING_LIMITS, AgingBucket, agingBucketsOf, agingLimitsOf, isBucket, ledgerDifferenceOf } from './domain/stock-report-rules';
import { inScope, DataScope } from '../../core/authz/data-scope';

/** The current app's right for its inventory reports (stock aging, stock summary) */
export const INVENTORY_REPORT_READ = 'inventoryReport_read';
/** The ledger check: the current app's /stock/reconcile (inventoryStock_read, the platform's stock_read) */
export const LEDGER_CHECK_READ = 'stock_read';
/** Setting: lots older than this many days without an expiry date are flagged for a retest (0: never), as the current app's stock_aging_retest_days */
export const AGING_RETEST_DAYS = 'reports.stock_aging_retest_days';

export type StockReportQuery = {
  asOf?: string; itemType?: string; itemId?: string; location?: string; storageLocationId?: string; plantId?: string; stockType?: string; bucket?: string;
  groupBy?: string; page?: string; limit?: string;
  /** store or floor: the stock of that inventory only */
  section?: string;
  /** true / 1: free stock only, as the live Stock Balance shows it (no job's, supplier's or order's stock, none in quality inspection) */
  freeOnly?: string;
};

const GROUP_BY = ['itemType', 'location', 'item', 'lot'] as const;
type GroupBy = (typeof GROUP_BY)[number];
const num = (v: unknown) => Number(v ?? 0);
/** A lot's key: free stock as before; special stock (a job's, a supplier's, an order's) with its kind and owner */
const lotKey = (r: Record<string, unknown>) => `${String(r.storage_location_id)}|${String(r.item_id)}|${String(r.batch)}|${String(r.stock_type)}${r.special_stock ? `|${String(r.special_stock)}|${String(r.special_ref)}` : ''}`;

/**
 * Stock reports read from the stock ledger, worked out in the database (GROUP BY and window functions; no ledger row
 * is loaded into the app): stock aging (the current app's Stock Aging), the stock balance now or at the end of a day
 * (its Stock Summary "as on"), and the ledger check (its reconcile: balances that differ from their movements).
 * Low stock is the stock module's own low-stock list (GET /admin/stock/reorder/low), not repeated here.
 */
@Injectable()
export class StockReportsService {
  constructor(private readonly settings: SettingsService, private readonly issueCheck: IssueCheckService) {}

  /** The aging buckets' limits (setting reports.stock_aging_limits, the tenant's) */
  async agingLimits(ctx: Ctx): Promise<number[]> {
    return agingLimitsOf((await this.settings.get<number[]>(ctx, AGING_LIMITS)).value);
  }

  /** The "as on" date: a date, not after today (the company's) */
  private async asOfOf(ctx: Ctx, value: unknown): Promise<string | null> {
    const asOf = filterDateOf(value, 'The "as on" date');
    if (!asOf) return null;
    const res = await ctx.tx.execute<{ time_zone: string }>(sql`select distinct time_zone from companies`);
    const latestToday = res.rows.map((r) => localToday(r.time_zone)).sort().pop() ?? localToday(DEFAULT_TIME_ZONE);
    if (asOf > latestToday) throw new DomainError('The "as on" date cannot be in the future', 422);
    return asOf;
  }

  /** The movements (alias m) a report counts: the user's plants and the filters asked for */
  private lotFilters(scope: DataScope, query: StockReportQuery, alias = 'm'): SQL[] {
    const a = sql.raw(alias);
    const itemIds = idsOf(query.itemId, 'item');
    const locationIds = idsOf(query.storageLocationId ?? query.location, 'storage location');
    const plantIds = idsOf(query.plantId, 'plant');
    const itemType = typeof query.itemType === 'string' && query.itemType.trim() ? query.itemType.trim() : null;
    if (itemType && !Object.keys(ITEM_TYPES).includes(itemType)) throw new DomainError(`Item type is one of: ${Object.keys(ITEM_TYPES).join(', ')}`, 422);
    const stockType = query.stockType ? stockTypeOf(query.stockType) : null;
    const section = query.section ? stockSectionOf(query.section) : null;
    const freeOnly = query.freeOnly === '1' || query.freeOnly === 'true';
    return [
      freeOnly ? sql`${a}.special_stock = '' and ${a}.stock_type <> 'quality'` : undefined,
      inScope(scope, sql`${a}.company_id`, sql`${a}.plant_id`),
      itemIds.length ? sql`${a}.item_id in ${itemIds}` : undefined,
      // A group of racks and bins rolls up: every bin under it
      locationIds.length ? sql`${a}.storage_location_id in ${locationSubtreeSql(locationIds)}` : undefined,
      plantIds.length ? sql`${a}.plant_id in ${plantIds}` : undefined,
      itemType ? sql`${a}.item_id in (select i.id from items i where i.item_type = ${itemType})` : undefined,
      stockType ? sql`${a}.stock_type = ${stockType}` : undefined,
      section ? sql`${a}.storage_location_id ${section === 'floor' ? sql`in` : sql`not in`} (select l.id from storage_locations l where l.kind = 'production')` : undefined,
    ].filter((w): w is SQL => !!w);
  }

  /** Each company's day and cut-off: the end of the "as on" day there, or everything posted (now) */
  private companiesAt(asOf: string | null) {
    return asOf
      ? sql`select id, time_zone, ${asOf}::date as on_date, ((${asOf}::date + 1)::timestamp at time zone time_zone) as cutoff from companies`
      : sql`select id, time_zone, (now() at time zone time_zone)::date as on_date, 'infinity'::timestamptz as cutoff from companies`;
  }

  /** The retest days of each company (setting reports.stock_aging_retest_days, 0: never), as JSON for the query */
  private async retestDaysOf(ctx: Ctx) {
    const res = await ctx.tx.execute<{ id: string }>(sql`select id from companies`);
    const map: Record<string, number> = {};
    for (const c of res.rows) map[c.id] = (await this.settings.get<number>(ctx, AGING_RETEST_DAYS, { companyId: c.id })).value;
    return map;
  }

  /**
   * Stock aging, now or as on a day: each lot with stock (item × storage location × batch × stock type), its age from
   * its receipt (the older of the batch's first receipt, not reversed, a batch made from another following that one,
   * and the lot's oldest stock since it was last empty: a transfer, a QC release or a return never makes old stock
   * young; moved stock keeps the age it had where it came from, out of a batch too, and stock put back by a reversal
   * the age it left with, its movement's aged_from; stock in that was reversed, a receipt as a transfer, counts no
   * more), in the buckets 0–30, 31–60, 61–90, 91–180 and over 180
   * days at its ledger value. Held stock (quality or blocked stock, a location that is not a store or production one,
   * a batch a retest blocked) is listed and flagged, kept out of the buckets and totals. Oldest first, then the most
   * valuable. `paging`: the page asked (50 a page), or every lot (the download)
   */
  async aging(ctx: Ctx, query: StockReportQuery, scope: DataScope, paging: Paging = parsePaging({ page: query.page, limit: query.limit ?? 50 })) {
    const asOf = await this.asOfOf(ctx, query.asOf);
    const limits = await this.agingLimits(ctx);
    const defs = agingBucketsOf(limits);
    if (query.bucket && !isBucket(query.bucket, limits)) throw new DomainError(`Bucket is one of: ${defs.map((b) => b.key).join(', ')}`, 422);
    const bucket = (query.bucket || null) as AgingBucket | null;
    const retest = await this.retestDaysOf(ctx);
    const filters = this.lotFilters(scope, query);
    // Now: only lots with stock now (their history is still read whole)
    const inStock = asOf ? sql`` : sql`and exists (select 1 from stock_balances b where b.storage_location_id = m.storage_location_id and b.item_id = m.item_id
      and b.batch = m.batch and b.stock_type = m.stock_type and b.special_stock = m.special_stock and b.special_ref = m.special_ref and b.quantity > 0)`;
    const res = await ctx.tx.execute<{ rows: Record<string, unknown>[] | null; total: number; summary: Record<string, unknown>[] | null }>(sql`
      with co as (${this.companiesAt(asOf)}),
      mv as (
        select m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref, m.plant_id, m.company_id, m.moment, m.quantity, m.value,
               -- The stock's own age: moved in, it keeps the age it had where it came from (aged_from), put back by a
               -- reversal the age it left with, else its moment; stock in that was reversed (by then: a receipt, a
               -- transfer in …) gives none: it went back out
               coalesce(m.aged_from, m.moment) as aged_at,
               (m.quantity > 0 and exists (select 1 from stock_movements rr where rr.reversal_of = m.id and rr.moment < co.cutoff)) as reversed_in,
               sum(m.quantity) over w as bal, row_number() over w as rn
        from stock_movements m join co on co.id = m.company_id
        where m.moment < co.cutoff ${filters.length ? sql`and ${sql.join(filters, sql` and `)}` : sql``} ${inStock}
        window w as (partition by m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref order by m.moment, m.created_at, m.material_doc_id, m.line_no)
      ),
      mv2 as (select mv.*, max(case when bal <= 0 then rn end) over (partition by storage_location_id, item_id, batch, stock_type, special_stock, special_ref) as emptied_rn from mv),
      lots as (
        select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id, sum(quantity) as quantity, sum(value) as value,
               min(aged_at) filter (where quantity > 0 and not reversed_in and rn > coalesce(emptied_rn, 0)) as lot_since
        from mv2 group by storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id
        having sum(quantity) > 0
      ),
      -- MATERIALIZED: worked out once per lot; inlined, its batch_since subquery ran again for every place that reads it
      -- (since, age_days, the bucket: six times over 60,000 lots)
      dated as materialized (
        select l.*, co.on_date, co.time_zone, i.code as item_code, i.name as item_name, i.item_type, i.stock_uom, sl.name as location_name, sl.kind as location_kind,
               root.expiry_date, root.status as batch_status,
               -- The batch's first receipt (its own, or of the batch it follows); a batch without a record (no expiry, not
               -- made from another) is its name; no batch: none
               (select min(rm.moment) from stock_movements rm
                  left join stock_batches rb on rb.company_id = rm.company_id and rb.item_id = rm.item_id and rb.batch = rm.batch
                 where l.batch <> '' and rm.company_id = l.company_id and rm.item_id = l.item_id
                   and (case when root.id is not null then coalesce(rb.parent_id, rb.id) = root.id else rm.batch = l.batch end)
                   and rm.movement_type in ('receipt', 'opening') and rm.reversal_of is null and rm.moment < co.cutoff
                   and not exists (select 1 from stock_movements rr where rr.reversal_of = rm.id and rr.moment < co.cutoff)) as batch_since
        from lots l join co on co.id = l.company_id join items i on i.id = l.item_id join storage_locations sl on sl.id = l.storage_location_id
        left join stock_batches lb on lb.company_id = l.company_id and lb.item_id = l.item_id and lb.batch = l.batch
        left join stock_batches root on root.id = coalesce(lb.parent_id, lb.id)
      ),
      aged as (
        select d.*, least(d.lot_since, d.batch_since) as since,
               greatest(0, d.on_date - (least(d.lot_since, d.batch_since) at time zone d.time_zone)::date) as age_days,
               (d.stock_type <> 'unrestricted' or d.special_stock <> '' or d.location_kind not in ${USABLE_KINDS} or coalesce(d.batch_status, 'usable') = 'blocked') as held,
               (d.expiry_date is not null and d.expiry_date < d.on_date) as expired,
               coalesce((${JSON.stringify(retest)}::jsonb ->> d.company_id::text)::int, 0) as retest_days
        from dated d
      ),
      bucketed as (
        select a.*, case ${sql.join(defs.filter((b) => b.maxDays !== null).map((b) => sql`when age_days <= ${b.maxDays} then ${b.key}`), sql` `)} else ${defs[defs.length - 1].key} end as bucket,
               (retest_days > 0 and expiry_date is null and age_days > retest_days) as retest_suggested
        from aged a
      ),
      chosen as (select * from bucketed ${bucket ? sql`where bucket = ${bucket}` : sql``})
      select
        (select json_agg(x) from (
          select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id, item_code, item_name, item_type, stock_uom, location_name, location_kind,
                 quantity, value, since, (since at time zone time_zone)::date::text as since_on, on_date::text as on_date, age_days, bucket, expiry_date::text as expiry_date, batch_status, held, expired, retest_suggested
          from chosen order by age_days desc, value desc, item_name, location_name, batch limit ${paging.limit} offset ${paging.offset}) x) as rows,
        (select count(*)::int from chosen) as total,
        (select json_agg(s) from (
          select bucket, held, count(*)::int as lots, sum(quantity) as quantity, sum(value) as value, count(*) filter (where expired)::int as expired,
                 count(*) filter (where retest_suggested)::int as retest_suggested
          from bucketed group by bucket, held) s) as summary`);
    const out = res.rows[0];
    const rows = (out.rows ?? []).map((r) => {
      const quantity = roundTo(num(r.quantity), 3);
      const value = roundTo(num(r.value), 2);
      return {
        stockId: lotKey(r), itemId: r.item_id, itemType: r.item_type, itemName: r.item_name, itemCode: r.item_code, batchNumber: r.batch, stockType: r.stock_type,
        location: r.storage_location_id, storageLocationId: r.storage_location_id, locationName: r.location_name, plantId: r.plant_id, quantity, unit: r.stock_uom,
        rate: quantity ? roundTo(num(r.value) / quantity, 6) : 0, value, since: r.since, sinceOn: r.since_on ?? null, ageDays: num(r.age_days), bucket: r.bucket, expiryDate: r.expiry_date, expired: r.expired,
        // The platform has no retest date: a retest gives the batch a new expiry date (BatchQualityService)
        retestDue: false, retestSuggested: r.retest_suggested, held: r.held, batchStatus: r.batch_status ?? null,
      };
    });
    const buckets = Object.fromEntries(defs.map((b) => [b.key, { lots: 0, quantity: 0, value: 0 }])) as Record<AgingBucket, { lots: number; quantity: number; value: number }>;
    const held = { lots: 0, quantity: 0, value: 0 };
    const flagged = { expired: 0, retestDue: 0, retestSuggested: 0, held: 0 };
    for (const s of out.summary ?? []) {
      const t = s.held ? held : buckets[s.bucket as AgingBucket];
      t.lots += num(s.lots);
      t.quantity = roundTo(t.quantity + num(s.quantity), 3);
      t.value = roundTo(t.value + num(s.value), 2);
      flagged.expired += num(s.expired);
      flagged.retestSuggested += num(s.retest_suggested);
    }
    flagged.held = held.lots;
    const usable = Object.values(buckets);
    const retestDays = [...new Set(Object.values(retest))];
    return {
      data: rows,
      summary: {
        buckets, held, flagged, totalLots: usable.reduce((t, b) => t + b.lots, 0), totalValue: roundTo(usable.reduce((t, b) => t + b.value, 0), 2),
        retestDays: retestDays.length === 1 ? retestDays[0] : retestDays.length ? Math.max(...retestDays) : 0,
        asOf, asAt: asOf ? null : new Date(), basis: asOf ? 'ledger' : 'now',
      },
      pagination: { page: paging.page, limit: paging.limit, total: out.total, pages: Math.ceil(out.total / paging.limit) },
    };
  }

  /**
   * The stock balance (the current app's Stock Summary): now (the lots' balances) or at the end of a day (the ledger
   * up to then, each movement at the value it was posted at), grouped by item type, storage location, item or lot,
   * the most valuable first
   */
  async balance(ctx: Ctx, query: StockReportQuery, scope: DataScope) {
    const asOf = await this.asOfOf(ctx, query.asOf);
    const groupBy = (query.groupBy || 'itemType') as GroupBy;
    if (!GROUP_BY.includes(groupBy)) throw new DomainError(`Group by one of: ${GROUP_BY.join(', ')}`, 422);
    const filters = this.lotFilters(scope, query, asOf ? 'm' : 'b');
    const where = filters.length ? sql`and ${sql.join(filters, sql` and `)}` : sql``;
    const lots = asOf
      ? sql`select m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref, m.plant_id, m.company_id, sum(m.quantity) as quantity, sum(m.value) as value
            from stock_movements m join co on co.id = m.company_id where m.moment < co.cutoff ${where}
            group by m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref, m.plant_id, m.company_id having sum(m.quantity) > 0`
      : sql`select b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref, b.plant_id, b.company_id, b.quantity, b.value from stock_balances b where b.quantity > 0 ${where}`;
    const res = await ctx.tx.execute<Record<string, unknown>>(sql`
      with co as (${this.companiesAt(asOf)}),
      lots as (${lots})
      select l.storage_location_id, l.item_id, l.batch, l.stock_type, l.special_stock, l.special_ref, l.plant_id, l.quantity, l.value, i.code as item_code, i.name as item_name, i.item_type, i.stock_uom,
             sl.name as location_name, root.expiry_date::text as expiry_date, (root.expiry_date is not null and root.expiry_date < co.on_date) as expired
      from lots l join co on co.id = l.company_id join items i on i.id = l.item_id join storage_locations sl on sl.id = l.storage_location_id
      left join stock_batches lb on lb.company_id = l.company_id and lb.item_id = l.item_id and lb.batch = l.batch
      left join stock_batches root on root.id = coalesce(lb.parent_id, lb.id)
      order by i.name, sl.name, l.batch`);
    const lotRows = res.rows.map((r) => ({
      key: lotKey(r), storageLocationId: r.storage_location_id as string, locationName: r.location_name as string, itemId: r.item_id as string, itemCode: r.item_code as string,
      itemName: r.item_name as string, itemType: r.item_type as string, unit: r.stock_uom as string, batch: r.batch as string, stockType: r.stock_type as string, plantId: r.plant_id as string,
      quantity: roundTo(num(r.quantity), 3), value: roundTo(num(r.value), 4), expiryDate: (r.expiry_date as string | null) ?? null, expired: !!r.expired,
    }));
    const groups = new Map<string, typeof lotRows>();
    const keyOf = (l: (typeof lotRows)[number]) => (groupBy === 'lot' ? l.key : groupBy === 'item' ? l.itemId : groupBy === 'location' ? l.storageLocationId : l.itemType);
    for (const l of lotRows) pushTo(groups, keyOf(l), l);
    const data = [...groups.values()].map((list) => {
      const first = list[0];
      const totalQuantity = roundTo(list.reduce((t, l) => t + l.quantity, 0), 3);
      const totalValue = roundTo(list.reduce((t, l) => t + l.value, 0), 2);
      if (groupBy === 'lot') {
        return {
          stockId: first.key, itemId: first.itemId, itemName: first.itemName, itemType: first.itemType, itemCode: first.itemCode, batchNumber: first.batch, stockType: first.stockType,
          locationId: first.storageLocationId, locationName: first.locationName, plantId: first.plantId, unit: first.unit, totalQuantity,
          rate: totalQuantity ? roundTo(list[0].value / totalQuantity, 6) : 0, totalValue, expiryDate: first.expiryDate, expired: first.expired,
        };
      }
      if (groupBy === 'item') {
        return {
          itemId: first.itemId, itemName: first.itemName, itemType: first.itemType, itemCode: first.itemCode, specification: null, unit: first.unit, totalQuantity, totalValue,
          // Value-weighted (value ÷ quantity), as the current app
          avgRate: totalQuantity ? roundTo(totalValue / totalQuantity, 2) : 0, locations: [...new Set(list.map((l) => l.locationName))], batches: list.length,
        };
      }
      if (groupBy === 'location') {
        return { locationId: first.storageLocationId, locationName: first.locationName, plantId: first.plantId, totalItems: list.length, totalQuantity, totalValue, itemTypes: [...new Set(list.map((l) => l.itemType))] };
      }
      return { itemType: first.itemType, totalItems: list.length, totalQuantity, totalValue, uniqueItemsCount: new Set(list.map((l) => l.itemId)).size };
    }).sort((a, b) => b.totalValue - a.totalValue);
    const byStockType = Object.fromEntries(STOCK_TYPES.map((t) => [t, { lots: 0, value: 0 }])) as Record<string, { lots: number; value: number }>;
    for (const l of lotRows) {
      byStockType[l.stockType].lots += 1;
      byStockType[l.stockType].value = roundTo(byStockType[l.stockType].value + l.value, 2);
    }
    const expired = lotRows.filter((l) => l.expired);
    return {
      data,
      summary: {
        totalItems: lotRows.length, totalQuantity: roundTo(lotRows.reduce((t, l) => t + l.quantity, 0), 3), totalValue: roundTo(lotRows.reduce((t, l) => t + l.value, 0), 2),
        groupBy, asOf, asAt: asOf ? null : new Date(), basis: asOf ? 'ledger' : 'now', byStockType,
        expired: { lots: expired.length, value: roundTo(expired.reduce((t, l) => t + l.value, 0), 2) },
      },
    };
  }

  /**
   * The ledger check (the current app's reconcile): every lot whose balance is not what its movements add up to,
   * quantity or value, and a lot with movements but no balance; should always be none
   */
  async ledgerCheck(ctx: Ctx, scope: DataScope) {
    const bScope = inScope(scope, sql`company_id`, sql`plant_id`);
    const res = await ctx.tx.execute<{ storage_location_id: string; item_id: string; batch: string; stock_type: string; balance_qty: string | null; ledger_qty: string; balance_value: string | null; ledger_value: string; item_name: string; unit: string; location_name: string }>(sql`
      with b as (select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, quantity, value from stock_balances ${bScope ? sql`where ${bScope}` : sql``}),
      m as (
        select storage_location_id, item_id, batch, stock_type, special_stock, special_ref, sum(quantity) as quantity, sum(value) as value
        from stock_movements ${bScope ? sql`where ${bScope}` : sql``} group by storage_location_id, item_id, batch, stock_type, special_stock, special_ref
      ),
      diff as (
        select coalesce(b.storage_location_id, m.storage_location_id) as storage_location_id, coalesce(b.item_id, m.item_id) as item_id,
               coalesce(b.batch, m.batch) as batch, coalesce(b.stock_type, m.stock_type) as stock_type,
               coalesce(b.special_stock, m.special_stock) as special_stock, coalesce(b.special_ref, m.special_ref) as special_ref,
               b.quantity as balance_qty, coalesce(m.quantity, 0) as ledger_qty, b.value as balance_value, coalesce(m.value, 0) as ledger_value
        from b full outer join m on m.storage_location_id = b.storage_location_id and m.item_id = b.item_id and m.batch = b.batch and m.stock_type = b.stock_type
          and m.special_stock = b.special_stock and m.special_ref = b.special_ref
        where coalesce(b.quantity, 0) <> coalesce(m.quantity, 0) or abs(coalesce(b.value, 0) - coalesce(m.value, 0)) > 0.0001
      )
      select d.*, i.name as item_name, i.stock_uom as unit, sl.name as location_name from diff d join items i on i.id = d.item_id join storage_locations sl on sl.id = d.storage_location_id
      order by i.name, sl.name, d.batch`);
    const [{ count }] = (await ctx.tx.execute<{ count: number }>(sql`select count(*)::int as count from stock_balances ${bScope ? sql`where ${bScope}` : sql``}`)).rows;
    const mismatches = res.rows.map((r) => ({
      stockId: lotKey(r), storageLocationId: r.storage_location_id, locationName: r.location_name, itemId: r.item_id, itemName: r.item_name, unit: r.unit, batch: r.batch, stockType: r.stock_type,
      balanceQty: r.balance_qty === null ? null : num(r.balance_qty), ledgerQty: num(r.ledger_qty), balanceValue: r.balance_value === null ? null : num(r.balance_value), ledgerValue: num(r.ledger_value),
      ...ledgerDifferenceOf({ balanceQty: r.balance_qty === null ? null : num(r.balance_qty), ledgerQty: num(r.ledger_qty), balanceValue: r.balance_value === null ? null : num(r.balance_value), ledgerValue: num(r.ledger_value) }),
    }));
    // And each MR line's issued figure against what the ledger issued on it (its source line; ERPNext comparison 2026-12-01)
    const issueMismatches = await this.issueCheck.mrIssueDifferences(ctx, inScope(scope, sql`r.company_id`, sql`r.plant_id`));
    return { stockRows: count, mismatches, issueMismatches, checkedAt: new Date() };
  }
}
