import { Injectable } from '@nestjs/common';
import { asc, inArray, SQL, sql } from 'drizzle-orm';
import { mrLineLots } from '../../db/schema';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { allocate, stockCapOf, stillToIssue } from './domain/mr-rules';
import { roundTo } from '../../common/numbers';
import { CLOSED_REORDER, MR_RESERVING } from './domain/mr-rules';
import { inReceiptOrder } from './domain/lot-claims';
import type { HoldLot, LotClaims } from './domain/lot-claims';
import { LotReceived, ProcurementHooks } from './procurement-hooks';

/** Storage locations whose unrestricted stock can be issued (quarantine, scrap, transit can't) */
export const USABLE_KINDS = ['store', 'production'];
/**
 * Where stock a job holds may stand: also on its way to another place of the plant (0375), where it is still the job's
 * but nobody can take it until it arrives
 */
export const HOLDABLE_KINDS = [...USABLE_KINDS, 'transit'];
/**
 * A balance `b`'s company `c`, batch `sb` and the batch it follows `r` (a batch made from another one takes the other's
 * expiry date and status): joined for BATCH_USABLE
 */
export const BATCH_ROOT_JOIN = sql`join companies c on c.id = b.company_id
      left join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      left join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)`;
/** On BATCH_ROOT_JOIN: no batch, or a usable one not expired on the company's own day */
export const BATCH_USABLE = sql`(r.id is null or (r.status = 'usable' and (r.expiry_date is null or r.expiry_date >= (now() at time zone c.time_zone)::date)))`;
/** The MR lines that are a job's demand (isJobDemand), on `m` the MR */
export const JOB_DEMAND = sql`(m.mr_type in ('job', 'supplementary') or (m.mr_type = 'reorder' and m.job_doc_id is not null))`;
/**
 * A job submitted to production (manufacturing-erp-flow F2: not started, in process, stopped; the Work Order since the
 * rebuild: released, running): a wrong receipt taken back can't take what it holds
 */
export const SUBMITTED = ['not_started', 'in_process', 'stopped', 'released', 'running'];
/** With the hold order by need date: a job running in production holds firm (a stopped one no longer: owner 2026-11-17); a Work Order released or running */
export const FIRM = ['not_started', 'in_process', 'released', 'running'];
/** A job stopped, completed or closed holds only the goods bought and received for it, its own (owner 2026-11-17, decision 2) */
const OWN_ONLY = ['stopped', 'completed', 'closed'];

/**
 * The order of the holds on an item at a plant (owner 2026-11-17): first_held (the default), the line held first keeps
 * its stock, as a firm reservation in ERPNext or SAP; a more urgent job takes it only by a Move hold, with a reason.
 * need_date: the jobs running in production first, then by the date the job needs it (the earlier order)
 */
export const HOLD_ORDER = 'stock.hold_order';
export const HOLD_ORDERS = ['first_held', 'need_date'] as const;
export type HoldOrder = (typeof HOLD_ORDERS)[number];

/**
 * How many days a job line holds stock from the day it first held (0, the default: until it is issued or given up).
 * After that day the line holds only its own goods, as an unreserved line; a job released or running keeps its hold. A
 * day typed on the line (Stock Reservations › Extend) goes before this
 */
export const HOLD_DAYS = 'stock.hold_days';
/** A hold ending within this many days shows under Ending soon on Stock Reservations */
export const HOLD_WARN_DAYS = 'stock.hold_warn_days';

/** The tabs of the Stock Reservations list */
export const HOLD_TABS = ['reserved', 'ending', 'expired', 'released', 'done'] as const;
export type HoldTab = (typeof HOLD_TABS)[number];

/** The lock serialising every read and write of the holds on one item at one plant (postings, approvals, a job's submit) */
const holdLock = (tenantId: string, itemId: string, plantId: string) => `stock:${tenantId}:${itemId}:${plantId}`;

/**
 * A line holding stock: an approved job line of an MR still open. On `l` the line, `m` its MR, `d` the MR's document.
 * (A stopped job's MR closed when it stopped kept its own goods: that went with the old Job Card on 2026-12-24; the new
 * Work Order brings its own rule)
 */
const HOLDING = sql`(${JOB_DEMAND} and l.decision = 'approved' and d.status in ${MR_RESERVING})`;

/**
 * The last day of a line's hold, on `l` the line, `m` its MR and `co` the MR's company: the day typed on the line, else
 * the plant's hold days (holdDaysSql) from the day it first held; null: it never ends
 */
const holdEnds = (days: SQL) => sql`coalesce(l.hold_until, case when ${days} > 0 then (coalesce(l.held_since, l.decided_at) at time zone co.time_zone)::date + ${days} end)`;
/** Past its last day on the company's own day, and its job (`job`) not released or running: such a job keeps its hold */
const holdExpired = (days: SQL) => sql`(coalesce(${holdEnds(days)} < (now() at time zone co.time_zone)::date, false) and not coalesce(job.status in ${FIRM}, false))`;

/**
 * Stock reservations for jobs, derived (never stored, so they can't drift): an item's usable stock at a plant (not of
 * an expired batch, nor of one a failed retest blocked: such stock covers no MR until a retest releases it) goes
 * to the approved, open job MR lines. Each line first gets its own goods (received for it and not yet issued from
 * them), then the rest goes down the queue: by default the line held first keeps its stock (owner 2026-11-17: firm
 * holds, as ERPNext and SAP; Move hold puts an urgent line first, with a reason); with the hold order by need date, the
 * jobs running in production first, then by the date the job needs it, as SAP / Dynamics 365 allocate by requirement
 * date. A job stopped, completed or closed holds only its own goods (owner 2026-11-17). A line not approved (pending,
 * held, rejected) reserves nothing. The rest is free. Anything that takes usable stock out (scrap, a transfer to
 * quarantine, a count difference, an issue without an MR) may take only free stock; an issue for an MR line may also
 * take that line's own reservation (as agreed for the current app on 2026-10-24).
 */
@Injectable()
export class ReservationService {
  constructor(private readonly procurement: ProcurementHooks, private readonly settings: SettingsService) {}

  /** The hold order at a plant (setting stock.hold_order) */
  async holdOrder(ctx: Ctx, plantId: string): Promise<HoldOrder> {
    return (await this.settings.get<HoldOrder>(ctx, HOLD_ORDER, { plantId })).value;
  }

  /**
   * Each plant's hold days as SQL on `m` the MR (0 where holds never end): a line's last day is then HOLD_ENDS. Read
   * once a call, whatever the number of plants
   */
  private async holdDaysSql(ctx: Ctx, plantIds: string[]) {
    const whens = [];
    for (const plantId of [...new Set(plantIds)]) {
      const days = (await this.settings.get<number>(ctx, HOLD_DAYS, { plantId })).value;
      if (days > 0) whens.push(sql`when ${plantId}::uuid then ${days}::int`);
    }
    return whens.length ? sql`(case m.plant_id ${sql.join(whens, sql` `)} else 0 end)` : sql`0`;
  }

  /**
   * Take the hold locks of these items at these plants (the one assertOutflow takes), in a fixed order so two of them never
   * wait on each other: an approval, a Job Card's demand following its card, a job's submit and a Move hold read and change
   * the holds one at a time with every posting (owner 2026-11-17)
   */
  async lockHolds(ctx: Ctx, pairs: { itemId: string; plantId: string }[]) {
    const keys = [...new Map(pairs.map((p) => [`${p.itemId}${p.plantId}`, p])).entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [, p] of keys) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${holdLock(ctx.tenantId, p.itemId, p.plantId)}, 0))`);
  }

  /**
   * What MRP planning bought for these job lines and was received (owner 2026-11-17, decision 3): each PRQ line pegged to
   * job lines (mr_line_pegs) gives what it received to them in planning's order, each never more than it still needs
   * (counting what it already took from its own goods) less what its own POs received
   */
  private async pegged(ctx: Ctx, lineIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!lineIds.length) return out;
    const res = await ctx.tx.execute<{ supply_line_id: string; demand_line_id: string; quantity: string; need: string }>(sql`
      select p.supply_line_id, p.demand_line_id, p.quantity,
        l.issued_own_qty + case when ${HOLDING} then greatest(0, coalesce(l.approved_qty, l.quantity) - l.issued_qty) else 0 end as need
      from mr_line_pegs p
      join mr_lines l on l.id = p.demand_line_id join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
      left join documents job on job.id = m.job_doc_id
      where p.supply_line_id in (select q.supply_line_id from mr_line_pegs q where q.demand_line_id in ${lineIds})
      order by p.supply_line_id, p.seq`);
    if (!res.rows.length) return out;
    const supply = [...new Set(res.rows.map((r) => r.supply_line_id))];
    const demand = [...new Set(res.rows.map((r) => r.demand_line_id))];
    const [bought, direct] = [await this.procurement.received(ctx, supply), await this.procurement.received(ctx, demand)];
    // What each job line has so far: its own POs' receipts, then what earlier PRQ lines gave it
    const got = new Map(demand.map((id) => [id, direct.get(id) ?? 0]));
    for (const s of supply) {
      let left = bought.get(s) ?? 0;
      for (const r of res.rows.filter((x) => x.supply_line_id === s)) {
        const give = Math.max(0, Math.min(left, Number(r.quantity), Number(r.need) - (got.get(r.demand_line_id) ?? 0)));
        if (give <= 0) continue;
        got.set(r.demand_line_id, (got.get(r.demand_line_id) ?? 0) + give);
        out.set(r.demand_line_id, roundTo((out.get(r.demand_line_id) ?? 0) + give, 3));
        left -= give;
      }
    }
    return out;
  }

  /**
   * Each line's own goods (owner 2026-11-17): received for it (on its own POs, and through planning's PRQs pegged to it)
   * less what of its issues came from them (issued_own_qty: an issue takes its own goods first, so one from free stock never
   * eats them)
   */
  async ownOf(ctx: Ctx, lines: { lineId: string; issuedOwn: number }[]): Promise<Map<string, number>> {
    const ids = lines.map((l) => l.lineId);
    const [received, pegged] = [await this.procurement.received(ctx, ids), await this.pegged(ctx, ids)];
    return new Map(lines.map((l) => [l.lineId, Math.max(0, roundTo((received.get(l.lineId) ?? 0) + (pegged.get(l.lineId) ?? 0) - l.issuedOwn, 3))]));
  }

  /** The own goods of MR lines, read from the lines themselves */
  async ownOfLines(ctx: Ctx, lineIds: string[]): Promise<Map<string, number>> {
    if (!lineIds.length) return new Map();
    const res = await ctx.tx.execute<{ id: string; issued_own_qty: string }>(sql`select id, issued_own_qty from mr_lines where id in ${lineIds}`);
    return this.ownOf(ctx, res.rows.map((r) => ({ lineId: r.id, issuedOwn: Number(r.issued_own_qty) })));
  }

  /**
   * Usable stock per item and plant (key `item|plant`): unrestricted, in a usable kind of location, of a batch that
   * is usable and not expired (a batch made from another one follows it: its expiry date and status are the other's)
   */
  private async onHandRows(ctx: Ctx, itemIds: string[], plantIds: string[]): Promise<Map<string, number>> {
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; q: string }>(sql`
      select b.item_id, b.plant_id, coalesce(sum(b.quantity), 0) as q
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      ${BATCH_ROOT_JOIN}
      where b.item_id in ${itemIds} and b.plant_id in ${plantIds} and b.stock_type = 'unrestricted' and b.special_stock = '' and l.kind in ${HOLDABLE_KINDS}
        and ${BATCH_USABLE}
      group by b.item_id, b.plant_id`);
    return new Map(res.rows.map((r) => [`${r.item_id}|${r.plant_id}`, Number(r.q)]));
  }

  /**
   * Every lot of the items in the company, as it stands, each saying why it can or can't be used: the same tests as usable
   * stock, kept apart so a report can name them. Summed by place, stock type and whether its batch is usable
   */
  async lotsOf(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; location_id: string; location: string; kind: string; stock_type: string; special: string; batch_ok: boolean; q: string }>(sql`
      select b.item_id, b.plant_id, l.id as location_id, l.name as location, l.kind, b.stock_type, b.special_stock as special,
        ${BATCH_USABLE} as batch_ok, sum(b.quantity) as q
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      ${BATCH_ROOT_JOIN}
      where b.company_id = ${companyId} and b.item_id in ${itemIds} and b.quantity > 0
      group by 1, 2, 3, 4, 5, 6, 7, 8 order by l.name`);
    return res.rows.map((r) => ({ itemId: r.item_id, plantId: r.plant_id, locationId: r.location_id, locationName: r.location, kind: r.kind, stockType: r.stock_type, special: r.special, batchOk: r.batch_ok, quantity: Number(r.q) }));
  }

  /** Approved open job MR lines of the items at the plants, in reservation order within each item and plant */
  private async demandRows(ctx: Ctx, itemIds: string[], plantIds: string[]) {
    // The plants whose holds go by the job's need date (setting stock.hold_order); the others: the line held first keeps it
    const byDate: string[] = [];
    for (const plantId of plantIds) if ((await this.holdOrder(ctx, plantId)) === 'need_date') byDate.push(plantId);
    const dated = byDate.length ? sql`m.plant_id in ${byDate}` : sql`false`;
    // What the line's re-order MRs cover is derived from their lines (the original line is never edited), and a job's
    // re-order line holds in its place: the job's need stays whole, on the two lines together
    const days = await this.holdDaysSql(ctx, plantIds);
    const res = await ctx.tx.execute<{ ends: string | null; expired: boolean; submitted: boolean; own_only: boolean; line_id: string; mr_id: string; item_id: string; plant_id: string; number: string; quantity: string; decision: string; approved_qty: string | null; issued_qty: string; issued_own_qty: string; reorder_cover: string; held_since: Date | null; buy_qty: string | null }>(sql`
      select l.id as line_id, m.id as mr_id, l.item_id, m.plant_id, d.number, l.quantity, l.decision, l.approved_qty, l.issued_qty, l.issued_own_qty, coalesce(cover.q, 0) as reorder_cover, l.buy_qty,
        coalesce(job.status in ${SUBMITTED}, false) as submitted, (coalesce(job.status in ${OWN_ONLY}, false) or l.hold_released_at is not null) as own_only, coalesce(l.held_since, l.decided_at) as held_since,
        ${holdEnds(days)}::text as ends, ${holdExpired(days)} as expired
      from mr_lines l
      join material_requisitions m on m.id = l.mr_id
      join documents d on d.id = m.id
      join companies co on co.id = m.company_id
      left join documents job on job.id = m.job_doc_id
      left join lateral (
        select sum(case when c.decision = 'approved' then coalesce(c.approved_qty, c.quantity) else c.quantity end) as q
        from mr_lines c join material_requisitions cm on cm.id = c.mr_id join documents cd on cd.id = cm.id
        where c.parent_line_id = l.id and cm.mr_type = 'reorder' and cd.status not in ${CLOSED_REORDER} and c.decision <> 'rejected'
      ) cover on true
      where l.item_id in ${itemIds} and m.plant_id in ${plantIds} and ${HOLDING}
      order by case when ${dated} and job.status in ${FIRM} then 0 else 1 end, case when ${dated} then m.required_by end nulls last,
        coalesce(l.held_since, l.decided_at) nulls last, m.id, l.line_no`);
    const own = await this.ownOf(ctx, res.rows.map((r) => ({ lineId: r.line_id, issuedOwn: Number(r.issued_own_qty) })));
    return res.rows.map((r) => {
      const toIssue = stillToIssue({ quantity: Number(r.quantity), decision: r.decision as never, approvedQty: r.approved_qty === null ? null : Number(r.approved_qty), issuedQty: Number(r.issued_qty), reorderedQty: Number(r.reorder_cover) });
      const mine = own.get(r.line_id) ?? 0;
      return {
        lineId: r.line_id,
        key: `${r.item_id}|${r.plant_id}`,
        mrId: r.mr_id,
        number: r.number,
        // A job submitted to production: a wrong receipt taken back can't take what it holds
        submitted: r.submitted,
        // When it first held stock (the queue's order with "first held keeps it")
        heldSince: r.held_since ? new Date(r.held_since) : null,
        // A job stopped, completed or closed (or whose MR stays open only for an RFQ or PO): only its own goods (owner 2026-11-17);
        // a line unreserved (Stock Reservation › Unreserve, 0248) too, until Reserve puts it back in the queue
        // a hold past its last day too (0369), until Extend gives it a later day
        ownOnly: r.own_only || r.expired,
        // The last day of its hold (none: it never ends) and whether that day is past
        ends: r.ends,
        expired: r.expired,
        quantity: r.own_only || r.expired ? Math.min(toIssue, mine) : toIssue,
        // What it bought and received and has not taken yet comes to it first (allocate)
        own: mine,
        // The reviewer's choice (owner 2026-11-19): the rest still to be bought is not taken from stock
        cap: stockCapOf(toIssue, r.buy_qty === null ? null : Number(r.buy_qty), mine + Number(r.issued_own_qty)),
      };
    });
  }

  /**
   * Stock Reservations (the architecture flow's stock_reservations, read from the holds: nothing is stored twice, so it
   * can't drift): every approved job line of the plants with what it needs, what was issued to it (consumed), what it
   * holds now, its own goods, and the last day of its hold. Tabs: reserved (holding), ending (its last day is near),
   * expired (past its last day), released (given up by hand), done (all issued, or its MR closed)
   */
  async holdsList(ctx: Ctx, o: { plantIds: string[]; tab?: HoldTab | null; q?: string | null; limit: number; offset: number }) {
    const none = { rows: [], total: 0, counts: Object.fromEntries(HOLD_TABS.map((t) => [t, 0])) as Record<HoldTab, number> };
    if (!o.plantIds.length) return none;
    const days = await this.holdDaysSql(ctx, o.plantIds);
    let warn = 0;
    for (const plantId of o.plantIds) warn = Math.max(warn, (await this.settings.get<number>(ctx, HOLD_WARN_DAYS, { plantId })).value);
    const today = sql`(now() at time zone co.time_zone)::date`;
    const open = sql`(d.status in ${MR_RESERVING} and coalesce(l.approved_qty, l.quantity) > l.issued_qty)`;
    const tabOf = sql`case when not ${open} then 'done' when l.hold_released_at is not null then 'released' when ${holdExpired(days)} then 'expired'
      when ${holdEnds(days)} <= ${today} + ${warn}::int and not coalesce(job.status in ${FIRM}, false) then 'ending' else 'reserved' end`;
    const q = (o.q ?? '').trim();
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const from = sql`from mr_lines l
      join material_requisitions m on m.id = l.mr_id
      join documents d on d.id = m.id
      join companies co on co.id = m.company_id
      join items i on i.id = l.item_id
      left join documents job on job.id = m.job_doc_id
      where m.plant_id in ${o.plantIds} and ${JOB_DEMAND} and l.decision = 'approved' and d.status <> 'draft'
        and ${q ? sql`(d.number ilike ${like} or job.number ilike ${like} or i.name ilike ${like})` : sql`true`}`;
    const counts = await ctx.tx.execute<{ tab: HoldTab; n: string }>(sql`select ${tabOf} as tab, count(*) as n ${from} group by 1`);
    for (const c of counts.rows) none.counts[c.tab] = Number(c.n);
    const total = o.tab ? none.counts[o.tab] : Object.values(none.counts).reduce((t, n) => t + n, 0);
    const res = await ctx.tx.execute<{
      line_id: string; mr_id: string; mr_number: string; mr_status: string; item_id: string; item_name: string; uom: string; plant_id: string; job_id: string | null; job_type: string | null;
      job_number: string | null; job_status: string | null; need: string; issued: string; held_since: Date | null; ends: string | null; typed: boolean; days_left: number | null;
      released_at: Date | null; release_reason: string | null; required_by: string | null; tab: HoldTab; firm: boolean;
    }>(sql`
      select l.id as line_id, m.id as mr_id, d.number as mr_number, d.status as mr_status, l.item_id, i.name as item_name, i.stock_uom as uom, m.plant_id,
        job.id as job_id, job.doc_type as job_type, job.number as job_number, job.status as job_status,
        coalesce(l.approved_qty, l.quantity) as need, l.issued_qty as issued, coalesce(l.held_since, l.decided_at) as held_since,
        ${holdEnds(days)}::text as ends, l.hold_until is not null as typed, ${holdEnds(days)} - ${today} as days_left,
        l.hold_released_at as released_at, l.hold_release_reason as release_reason, m.required_by::text as required_by, ${tabOf} as tab, coalesce(job.status in ${FIRM}, false) as firm
      ${from} and ${o.tab ? sql`${tabOf} = ${o.tab}` : sql`true`}
      order by case ${tabOf} when 'expired' then 0 when 'ending' then 1 when 'reserved' then 2 when 'released' then 3 else 4 end,
        ${holdEnds(days)} nulls last, coalesce(l.held_since, l.decided_at) nulls last, d.number, l.line_no
      limit ${o.limit} offset ${o.offset}`);
    const live = res.rows.filter((r) => r.tab !== 'done');
    const held = await this.allocations(ctx, [...new Set(live.map((r) => r.item_id))], [...new Set(live.map((r) => r.plant_id))]);
    const rows = res.rows.map((r) => {
      const a = r.tab === 'done' ? undefined : held.get(`${r.item_id}|${r.plant_id}`);
      const demand = a?.demands.find((x) => x.lineId === r.line_id);
      const [need, issued] = [Number(r.need), Number(r.issued)];
      const left = Math.max(0, roundTo(need - issued, 3));
      const reserved = roundTo(a?.reserved.get(r.line_id) ?? 0, 3);
      return {
        lineId: r.line_id, mrId: r.mr_id, mrNumber: r.mr_number, mrStatus: r.mr_status, itemId: r.item_id, itemName: r.item_name, uom: r.uom, plantId: r.plant_id,
        jobId: r.job_id, jobType: r.job_type, jobNumber: r.job_number, jobStatus: r.job_status, requiredBy: r.required_by,
        need, consumed: issued, left, reserved, own: demand?.own ?? 0,
        // What it no longer holds of what it still needs: given up by hand, by its last day, or by its MR closing
        released: r.tab === 'released' || r.tab === 'expired' || (r.tab === 'done' && left > 0) ? roundTo(left - reserved, 3) : 0,
        short: r.tab === 'reserved' || r.tab === 'ending' ? Math.max(0, roundTo(left - reserved, 3)) : 0,
        heldSince: r.held_since ? new Date(r.held_since).toISOString() : null, ends: r.ends, endsTyped: r.typed, daysLeft: r.days_left === null ? null : Number(r.days_left),
        releasedAt: r.released_at ? new Date(r.released_at).toISOString() : null, releaseReason: r.release_reason,
        // Its job is released or running: it keeps its hold whatever the day
        firm: r.firm,
        status: r.tab === 'done' ? (left > 0 ? 'closed' : 'consumed') : r.tab,
      };
    });
    return { rows, total, counts: none.counts };
  }

  async usableOnHand(ctx: Ctx, itemId: string, plantId: string): Promise<number> {
    return (await this.onHandRows(ctx, [itemId], [plantId])).get(`${itemId}|${plantId}`) ?? 0;
  }

  /** Approved open job MR lines of the item at the plant, in reservation order, with what each still needs */
  async demands(ctx: Ctx, itemId: string, plantId: string) {
    return (await this.demandRows(ctx, [itemId], [plantId])).map(({ key: _key, ...d }) => d);
  }

  async allocation(ctx: Ctx, itemId: string, plantId: string) {
    const onHand = await this.usableOnHand(ctx, itemId, plantId);
    const demands = await this.demands(ctx, itemId, plantId);
    const { reserved, free } = allocate(onHand, demands);
    return { onHand, reserved, free, demands };
  }

  /**
   * The allocation of every item at every plant given (key `item|plant`), with a fixed number of queries whatever the
   * number of items: the same as allocation() of each
   */
  async allocations(ctx: Ctx, itemIds: string[], plantIds: string[]) {
    const out = new Map<string, Awaited<ReturnType<ReservationService['allocation']>>>();
    if (!itemIds.length || !plantIds.length) return out;
    const onHand = await this.onHandRows(ctx, itemIds, plantIds);
    // The demand rows grouped by item and plant once (in their order), not filtered again for every pair (gap 8)
    const byKey = new Map<string, Omit<Awaited<ReturnType<ReservationService['demandRows']>>[number], 'key'>[]>();
    for (const { key, ...d } of await this.demandRows(ctx, itemIds, plantIds)) {
      const list = byKey.get(key);
      if (list) list.push(d);
      else byKey.set(key, [d]);
    }
    for (const itemId of new Set(itemIds)) {
      for (const plantId of new Set(plantIds)) {
        const key = `${itemId}|${plantId}`;
        const demands = byKey.get(key) ?? [];
        const q = onHand.get(key) ?? 0;
        const { reserved, free } = allocate(q, demands);
        out.set(key, { onHand: q, reserved, free, demands });
      }
    }
    return out;
  }

  /**
   * The lots received for these MR lines (owner 2026-11-17, a job's own lots): the batches its own POs' goods came in,
   * and those of the PRQ lines planning pegged to it (mr_line_pegs), in receipt order, each batch once
   */
  async ownLotsOf(ctx: Ctx, lineIds: string[]): Promise<Map<string, LotReceived[]>> {
    const out = new Map<string, LotReceived[]>();
    if (!lineIds.length) return out;
    const pegs = (await ctx.tx.execute<{ supply_line_id: string; demand_line_id: string }>(sql`
      select supply_line_id, demand_line_id from mr_line_pegs where demand_line_id in ${lineIds}`)).rows;
    const lots = await this.procurement.receivedLots(ctx, [...new Set([...lineIds, ...pegs.map((p) => p.supply_line_id)])]);
    for (const id of lineIds) {
      const all = [...(lots.get(id) ?? []), ...pegs.filter((p) => p.demand_line_id === id).flatMap((p) => lots.get(p.supply_line_id) ?? [])];
      if (all.length) out.set(id, inReceiptOrder(all));
    }
    // A part of a pallet moved has its own number (0375): still the same goods, right after the pallet it came from
    const batches = [...new Set([...out.values()].flatMap((l) => l.map((x) => x.batch)))].filter(Boolean);
    const parts = batches.length ? (await ctx.tx.execute<{ line_id: string; of: string; batch: string }>(sql`
      select x.id as line_id, p.batch as of, c.batch from mr_lines x join stock_batches p on p.item_id = x.item_id and p.batch in ${batches} join stock_batches c on c.parent_id = p.id
      where x.id in ${[...out.keys()]} order by c.batch`)).rows : [];
    for (const [id, list] of parts.length ? out : []) out.set(id, list.flatMap((l) => [l, ...parts.filter((p) => p.line_id === id && p.of === l.batch).map((p) => ({ ...l, batch: p.batch, quantity: 0 }))]));
    return out;
  }

  /** The lots reviewers chose for these lines (owner 2026-11-19), each line's in its order */
  async chosenLotsOf(ctx: Ctx, lineIds: string[]): Promise<Map<string, { storageLocationId: string; batch: string; quantity: number }[]>> {
    const out = new Map<string, { storageLocationId: string; batch: string; quantity: number }[]>();
    const ids = [...new Set(lineIds)];
    if (!ids.length) return out;
    const rows = await ctx.tx.select().from(mrLineLots).where(inArray(mrLineLots.lineId, ids)).orderBy(asc(mrLineLots.lineId), asc(mrLineLots.seq));
    for (const r of rows) out.set(r.lineId, [...(out.get(r.lineId) ?? []), { storageLocationId: r.storageLocationId, batch: r.batch, quantity: Number(r.quantity) }]);
    return out;
  }

  /**
   * What an issue of an item at a plant for an MR line knows of the lots (owner 2026-11-17): the line's own batches
   * while it still has own goods (received for it, not yet issued), and the batches of the other lines holding own goods
   * there (an issue takes those last: claimOrderOf). None for an issue for no MR line but the others'
   */
  async claimsFor(ctx: Ctx, itemId: string, plantId: string, lineId: string | null): Promise<LotClaims> {
    const rows = await this.demandRows(ctx, [itemId], [plantId]);
    const own = new Map(rows.map((r) => [r.lineId, { own: r.own, number: r.number }]));
    if (lineId && !own.has(lineId)) own.set(lineId, { own: (await this.ownOfLines(ctx, [lineId])).get(lineId) ?? 0, number: '' });
    const holding = [...own].filter(([, o]) => o.own > 0).map(([id]) => id);
    const lots = await this.ownLotsOf(ctx, holding);
    // The lots a reviewer chose (owner 2026-11-19): the line's own claim first; another line's taken last
    const chosen = await this.chosenLotsOf(ctx, [...own.keys(), ...(lineId ? [lineId] : [])]);
    const chosenMine = lineId ? (chosen.get(lineId) ?? []).map((l) => l.batch) : [];
    const mine = [...new Set([...chosenMine, ...(lineId && (own.get(lineId)?.own ?? 0) > 0 ? (lots.get(lineId) ?? []).map((l) => l.batch) : [])])];
    const others = new Map<string, string>();
    for (const id of holding) {
      if (id === lineId) continue;
      for (const l of lots.get(id) ?? []) if (!mine.includes(l.batch) && !others.has(l.batch)) others.set(l.batch, own.get(id)?.number ?? '');
    }
    for (const [id, list] of chosen) {
      if (id === lineId) continue;
      for (const l of list) if (!mine.includes(l.batch) && !others.has(l.batch)) others.set(l.batch, own.get(id)?.number ?? '');
    }
    return { mine, others };
  }

  /**
   * The usable lots of the items at the plants (key `item|plant`), as an issue would take them when nothing is asked
   * (MaterialIssueService: the earliest expiry first, then the oldest): the same tests as usable stock, lot by lot
   */
  async usableLots(ctx: Ctx, itemIds: string[], plantIds: string[]): Promise<Map<string, HoldLot[]>> {
    const out = new Map<string, HoldLot[]>();
    if (!itemIds.length || !plantIds.length) return out;
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; storage_location_id: string; location_name: string; batch: string; quantity: string }>(sql`
      select b.item_id, b.plant_id, b.storage_location_id, l.name as location_name, b.batch, b.quantity
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      ${BATCH_ROOT_JOIN}
      where b.item_id in ${itemIds} and b.plant_id in ${plantIds} and b.stock_type = 'unrestricted' and b.special_stock = '' and l.kind in ${HOLDABLE_KINDS} and b.quantity > 0
        and ${BATCH_USABLE}
      order by b.item_id, b.plant_id, r.expiry_date asc nulls last,
        (select min(m.moment) from stock_movements m where m.storage_location_id = b.storage_location_id and m.item_id = b.item_id and m.batch = b.batch and m.stock_type = b.stock_type and m.special_stock = b.special_stock and m.special_ref = b.special_ref and m.quantity > 0) asc nulls last,
        b.batch, b.storage_location_id`);
    for (const r of res.rows) {
      const key = `${r.item_id}|${r.plant_id}`;
      const lot = { storageLocationId: r.storage_location_id, locationName: r.location_name, batch: r.batch, quantity: Number(r.quantity) };
      const list = out.get(key);
      if (list) list.push(lot);
      else out.set(key, [lot]);
    }
    return out;
  }

  /**
   * Refuse taking `quantity` of usable stock beyond what is free (plus the MR line's own reservation, for an issue to
   * it). Serialised per item and plant, so two postings can't both take the same free stock.
   */
  async assertOutflow(ctx: Ctx, o: { itemId: string; plantId: string; quantity: number; forMrLineId?: string; forMrLineIds?: string[]; itemName: string; uom: string; receiptReversal?: boolean }) {
    await this.lockHolds(ctx, [{ itemId: o.itemId, plantId: o.plantId }]);
    const a = await this.allocation(ctx, o.itemId, o.plantId);
    // The MR lines whose own reservation this outflow may take (an issue to one; a receipt reversed: its PO's MR lines)
    const mine = [...(o.forMrLineIds ?? []), ...(o.forMrLineId ? [o.forMrLineId] : [])];
    // A wrong receipt taken back may take what a job not yet submitted holds: those goods were never really there, and
    // the job shows short again (INV-09). A job submitted to production holds firm: take it back to open first
    const soft = o.receiptReversal ? a.demands.filter((d) => !d.submitted && !mine.includes(d.lineId)).map((d) => d.lineId) : [];
    const own = [...mine, ...soft].reduce((t, id) => t + (a.reserved.get(id) ?? 0), 0);
    // Fits in what is free (or the stock is simply short, which the lot check refuses with its own message)
    if (roundTo(o.quantity - a.free - own, 3) <= 0 || roundTo(o.quantity - a.onHand, 3) > 0) return;
    const holders = a.demands.filter((d) => !mine.includes(d.lineId) && !soft.includes(d.lineId) && (a.reserved.get(d.lineId) ?? 0) > 0);
    const names = [...new Set(holders.map((d) => d.number))];
    throw new DomainError(
      `Only ${roundTo(a.free + own, 3)} ${o.uom} of ${o.itemName} can be taken here${own ? ` (this MR's ${roundTo(own, 3)} reserved + ${roundTo(a.free, 3)} free)` : ''}: ${roundTo(a.onHand - a.free - own, 3)} ${o.uom} are reserved for ${names.join(', ')}`,
      409,
    );
  }
}
