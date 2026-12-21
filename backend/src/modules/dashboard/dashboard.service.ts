import { SettingsService } from '../../core/settings/settings.service';
import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { Principal, scopesFor } from '../../core/authz/authz';
import { Ctx } from '../../db/db.service';
import { localToday } from '../../common/local-dates';
import { companiesWith, ReorderService, STOCK_READ } from '../stock/reorder.service';
import { addDays, anyScope, CHART_DAYS, DUE_SOON_DAYS, DUE_SOON_SETTING, dueSoonWords, HOME_CARDS, HomeTone, PIPELINE, PROCESS_KINDS, PROCESS_PENDING, safeTimeZone, SENT_IS_DONE, StatusRow, STATUS_FIGURES, sumOf, tally } from './domain/dashboard-rules';
import { MR_IN_REVIEW } from '../stock/domain/mr-rules';

type Scope = ReturnType<typeof scopesFor>;

/** No grant of the right anywhere: the figure is left out (null) */
const none = (scope: Scope) => scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length;

/** A row's company / plant within the scope (a company grant covers its plants, a plant grant that plant) */
const inScope = (scope: Scope, company: SQL, plant: SQL) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${company} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${plant} in ${scope.plantIds}` : sql`false`})`);
const D = { company: sql.raw('d.company_id'), plant: sql.raw('d.plant_id') };

/**
 * The main dashboard (the current app's Dashboard summary and its inventory dashboard's counts), read-only on the
 * platform's own data: every figure is counted in the database (one query each; the documents' status index), within
 * the plants the caller may read that kind of document in (scopesFor of its read right), and left out (null) where
 * the caller holds no such right. Never writes (the controller runs it in a read-only transaction).
 */
@Injectable()
export class DashboardService {
  constructor(private readonly reorder: ReorderService, private readonly settings: SettingsService) {}

  /** Every document type's statuses, by company and plant, in one query */
  private async statusRows(ctx: Ctx, types: readonly string[]) {
    return (await ctx.tx.execute<StatusRow>(sql`
      select doc_type, status, company_id, plant_id, count(*)::int as n from documents where doc_type in ${[...new Set(types)]} group by 1, 2, 3, 4`)).rows;
  }

  /** The order flow's pending and total per stage (total: not cancelled), each null without its read right */
  private pipeline(rows: StatusRow[], who: Principal) {
    const pending: Record<string, number | null> = {};
    const total: Record<string, number | null> = {};
    for (const p of PIPELINE) {
      const s = scopesFor(who, p.right);
      const counts = none(s) ? null : tally(rows, p.docType, s);
      pending[p.key] = counts ? sumOf(counts, p.pending) : null;
      total[p.key] = counts ? [...counts.entries()].filter(([st]) => st !== 'cancelled').reduce((t, [, n]) => t + n, 0) : null;
    }
    return { pending, total };
  }

  /** The ArtWorks (not cancelled) per status, null without the right */
  private artworkCounts(rows: StatusRow[], who: Principal) {
    const s = scopesFor(who, 'artWork_read');
    return none(s) ? null : tally(rows, 'AW', s);
  }

  /** The tenant's day (setting masters.time_zone), as the rest of the platform: not the viewer's machine zone */
  private async timeZone(ctx: Ctx) {
    return safeTimeZone((await this.settings.get<string>(ctx, 'masters.time_zone')).value);
  }

  // query.tz (the browser's zone) is no longer read: "today" is the tenant's day
  async summary(ctx: Ctx, who: Principal, _query: { tz?: string } = {}) {
    const timeZone = await this.timeZone(ctx);
    const today = localToday(timeZone);
    const scope = (right: string) => scopesFor(who, right);

    const statusRows = await this.statusRows(ctx, [...PIPELINE.map((p) => p.docType), ...STATUS_FIGURES.map((f) => f.docType)]);
    const { pending, total } = this.pipeline(statusRows, who);
    const figures: Record<string, number | null> = {};
    for (const f of STATUS_FIGURES) {
      const s = anyScope(f.rights.map(scope));
      figures[f.key] = none(s) ? null : sumOf(tally(statusRows, f.docType, s), f.statuses);
    }

    const orders = scope('orderreceivedreport_read');
    const artworkCounts = this.artworkCounts(statusRows, who);
    const stockCompanies = companiesWith(who, [STOCK_READ]);

    return {
      timeZone,
      today,
      pending,
      total,
      ...(none(orders) ? { ordersDaily: null, categories: null, orderModes: null, topClients: null } : { ordersDaily: await this.ordersDaily(ctx, orders, today), ...await this.orderCharts(ctx, orders) }),
      artworkStats: artworkCounts ? { labels: ['Pending', 'Sent for Approval', 'Complete'], data: [sumOf(artworkCounts, ['pending']), sumOf(artworkCounts, ['approval_pending', 'correction_required', 'rejected']), sumOf(artworkCounts, ['approved'])] } : null,
      processApproval: await this.processSteps(ctx, who),
      inventory: {
        mrWaitingForReview: figures.mrWaitingForReview,
        stockAdjustmentsPendingApproval: figures.stockAdjustmentsPendingApproval,
        rfqs: figures.rfqsOpen === null ? null : { open: figures.rfqsOpen, draft: figures.rfqsDraft, waitingForQuotes: figures.rfqsWaitingForQuotes, inQuotationReview: figures.rfqsInReview },
        quotationReviewsPending: figures.quotationReviewsPending,
        purchaseOrders: await this.purchaseOrders(ctx, scope('purchaseOrder_read')),
        grns: figures.grnsInQc === null ? null : { inQc: figures.grnsInQc, draft: figures.grnsDraft },
        purchaseReturnsOpen: figures.purchaseReturnsOpen,
        lowStock: stockCompanies !== 'all' && !stockCompanies.length ? null : await this.reorder.count(ctx, stockCompanies),
      },
      dispatch: await this.dispatch(ctx, scope('dispatch_read'), figures.dispatchDrafts),
    };
  }

  /** Orders per day (the order's date) received and completed (complete, or closed once dispatched) */
  private async ordersDaily(ctx: Ctx, scope: Scope, today: string) {
    return (await ctx.tx.execute<{ date: string; received: number; completed: number }>(sql`
      select o.order_date::text as date, count(*)::int as received, (count(*) filter (where d.status in ('complete', 'closed')))::int as completed
      from orders_received o join documents d on d.id = o.id
      where o.order_date >= ${addDays(today, -CHART_DAYS)}::date and d.status <> 'cancelled' and ${inScope(scope, D.company, D.plant)}
      group by 1 order by 1`)).rows;
  }

  /** The top categories and clients, the order modes (orders not cancelled) */
  private async orderCharts(ctx: Ctx, scope: Scope) {
    const live = sql`d.status <> 'cancelled' and ${inScope(scope, D.company, D.plant)}`;
    const categories = (await ctx.tx.execute<{ name: string; n: number }>(sql`
      select c.name, count(*)::int as n from orders_received o join documents d on d.id = o.id join categories c on c.id = o.category_id
      where ${live} group by c.name order by n desc, c.name limit 5`)).rows;
    const modes = (await ctx.tx.execute<{ name: string; n: number }>(sql`
      select m.name, count(*)::int as n from orders_received o join documents d on d.id = o.id join order_modes m on m.id = o.order_mode_id
      where ${live} group by m.name order by n desc, m.name`)).rows;
    const clients = (await ctx.tx.execute<{ id: string; name: string; total: string }>(sql`
      select c.id, c.name, sum(o.quantity)::bigint as total from orders_received o join documents d on d.id = o.id join clients c on c.id = o.client_id
      where ${live} group by c.id, c.name order by total desc, c.name limit 4`)).rows;
    return {
      categories: { labels: categories.map((c) => c.name), data: categories.map((c) => c.n) },
      orderModes: { labels: modes.map((m) => m.name), data: modes.map((m) => m.n) },
      topClients: clients.map((c) => ({ id: c.id, name: c.name, total: Number(c.total) })),
    };
  }

  /**
   * Process steps per kind (the current app's process approval stats, by the kind's own read right): complete (done,
   * approved, a tool reused), pending (not sent yet, as TEAM's), with the vendor (sent, viewed), responded, and
   * saved as a draft by the foils / emboss team (not sent; apart from pending, as the current app counts them)
   */
  private async processSteps(ctx: Ctx, who: Principal) {
    const kinds = PROCESS_KINDS.map((k) => ({ ...k, scope: scopesFor(who, `${k.right}_read`) }));
    const readable = kinds.filter((k) => !none(k.scope));
    if (!readable.length) return null;
    const allowed = sql.join(readable.map((k) => sql`(ps.kind = ${k.kind} and ${inScope(k.scope, D.company, D.plant)})`), sql` or `);
    const rows = (await ctx.tx.execute<{ kind: string; status: string; n: number }>(sql`
      select ps.kind, d.status, count(*)::int as n from process_steps ps join documents d on d.id = ps.id where ${allowed} group by 1, 2`)).rows;
    const of = (kind: string, statuses: string[]) => (readable.some((k) => k.kind === kind) ? rows.filter((r) => r.kind === kind && statuses.includes(r.status)).reduce((t, r) => t + r.n, 0) : null);
    return {
      labels: kinds.map((k) => k.label),
      // Foils, Emboss and the plates go to their vendor and are done there: the old team's dashboard counts them complete
      // once sent (its "N Sent"; owner 2026-12-21 for the plates); a die drawing once done / approved / reused. A plate
      // sent and not yet received is still on Home's "Plates and dies with vendors"
      complete: kinds.map((k) => of(k.kind, SENT_IS_DONE.has(k.kind) ? ['done', 'approved', 'reused', 'sent', 'viewed', 'responded'] : ['done', 'approved', 'reused'])),
      pending: kinds.map((k) => of(k.kind, [...PROCESS_PENDING])),
      withVendor: kinds.map((k) => of(k.kind, ['sent', 'viewed'])),
      responded: kinds.map((k) => of(k.kind, ['responded'])),
      draft: kinds.map((k) => of(k.kind, ['draft'])),
    };
  }

  /**
   * The current app's /dashboard/summary-counts (the pipeline cards): pending and total per stage as in the summary,
   * and the orders completed (complete, or closed once dispatched); null without the right
   */
  async summaryCounts(ctx: Ctx, who: Principal) {
    const rows = await this.statusRows(ctx, PIPELINE.map((p) => p.docType));
    const { pending, total } = this.pipeline(rows, who);
    const orders = scopesFor(who, 'orderreceivedreport_read');
    return { pendingItems: pending, totalItems: { ...total, completedOrders: none(orders) ? null : sumOf(tally(rows, 'OR', orders), ['complete', 'closed']) } };
  }

  /**
   * The current app's /dashboard/chart-stats: the top categories, the order modes, the ArtWorks in its five statuses
   * and the top clients with their bar (its width against the first's); null without the right. No sample figures
   * when there is nothing (the current app shows made-up order modes then)
   */
  async chartStats(ctx: Ctx, who: Principal) {
    const orders = scopesFor(who, 'orderreceivedreport_read');
    const charts = none(orders) ? null : await this.orderCharts(ctx, orders);
    const today = localToday(await this.timeZone(ctx));
    const artworks = this.artworkCounts(await this.statusRows(ctx, ['AW']), who);
    const top = charts?.topClients ?? [];
    const widest = top[0]?.total || 1;
    return {
      categoryData: charts?.categories ?? null,
      orderModeStats: charts?.orderModes ?? null,
      artworkStats: artworks ? {
        labels: ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'],
        data: ['pending', 'approval_pending', 'approved', 'correction_required', 'rejected'].map((st) => sumOf(artworks, [st])),
      } : null,
      topClients: charts ? top.map((c) => ({ id: c.id, label: c.name, val: `${new Intl.NumberFormat('en-IN').format(c.total)} units`, total: c.total, width: Math.round((c.total / widest) * 100) })) : null,
      // The home page's dashboard (owner 2026-12-03): orders per day (30 days) and, per month, pieces ordered and produced
      ordersDaily: none(orders) ? null : await this.ordersDaily(ctx, orders, today),
      monthly: none(orders) ? null : await this.monthly(ctx, orders, today),
    };
  }

  /**
   * The last six months, each: the pieces ordered (the orders' quantities by their order date) and the pieces produced
   * (production receipts posted, by their receipt date)
   */
  private async monthly(ctx: Ctx, scope: Scope, today: string) {
    const rows = (await ctx.tx.execute<{ month: string; ordered: string; produced: string }>(sql`
      with months as (select to_char(m, 'YYYY-MM') as month from generate_series(date_trunc('month', ${today}::date) - interval '5 months', date_trunc('month', ${today}::date), interval '1 month') m)
      select months.month,
        (select coalesce(sum(o.quantity), 0) from orders_received o join documents d on d.id = o.id
          where to_char(o.order_date, 'YYYY-MM') = months.month and d.status <> 'cancelled' and ${inScope(scope, D.company, D.plant)}) as ordered,
        (select coalesce(sum(l.quantity), 0) from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id
          where to_char(r.receipt_date, 'YYYY-MM') = months.month and d.status not in ('cancelled', 'draft') and ${inScope(scope, D.company, D.plant)}) as produced
      from months order by months.month`)).rows;
    return rows.map((r) => ({ month: r.month, ordered: Number(r.ordered), produced: Number(r.produced) }));
  }

  /**
   * The current app's /dashboard/process-approval-stats: the summary's process steps per kind, with its draft row (foils
   * and emboss steps saved as a draft; the other kinds have none: 0 for each kind the caller may read)
   */
  async processApprovalStats(ctx: Ctx, who: Principal) {
    return this.processSteps(ctx, who);
  }

  /** POs sent and not fully received: open, overdue (delivery date passed, the company's today), on hold */
  private async purchaseOrders(ctx: Ctx, scope: Scope) {
    if (none(scope)) return null;
    const [r] = (await ctx.tx.execute<{ open: number; overdue: number; on_hold: number }>(sql`
      select count(*) filter (where not po.on_hold)::int as open,
             count(*) filter (where not po.on_hold and exists (select 1 from po_lines ol where ol.po_id = po.id and ol.status in ('open', 'partially_received')
               and coalesce(ol.delivery_date, po.delivery_date) < (now() at time zone c.time_zone)::date))::int as overdue,
             count(*) filter (where po.on_hold)::int as on_hold
      from purchase_orders po join documents d on d.id = po.id join companies c on c.id = d.company_id
      where d.doc_type = 'PO' and d.status in ('sent', 'partially_received') and ${inScope(scope, D.company, D.plant)}`)).rows;
    return { open: r.open, overdue: r.overdue, onHold: r.on_hold };
  }

  /**
   * Orders ready to dispatch (the current app's Pending Dispatch: a complete Job Card, the order not fully dispatched)
   * and dispatches saved as drafts
   */
  private async dispatch(ctx: Ctx, scope: Scope, drafts: number | null) {
    if (none(scope)) return null;
    const [r] = (await ctx.tx.execute<{ n: number }>(sql`
      select count(distinct d.id)::int as n
      from documents d
      join sales_order_bookings s on s.order_id = d.id
      join document_links l on l.from_id = s.id and l.relation = 'produced_as'
      join documents jc on jc.id = l.to_id and jc.status in ('completed', 'closed')
      where d.doc_type = 'OR' and d.status = 'complete' and ${inScope(scope, D.company, D.plant)}`)).rows;
    return { readyToDispatch: r.n, drafts };
  }

  /**
   * The home page (owner 2026-11-09): what needs attention, each card a count of waiting work under the right that sees
   * it (HOME_CARDS), opening the list it counts. A card the caller has no right for is left out; one with nothing in it
   * comes with 0. Every count in the database, one query for the statuses and one for each figure that needs its own
   */
  async home(ctx: Ctx, who: Principal, _query: { tz?: string } = {}) {
    const timeZone = await this.timeZone(ctx);
    const today = localToday(timeZone);
    const scopeOf = (rights: readonly string[]) => anyScope(rights.map((r) => scopesFor(who, r)));
    const types = HOME_CARDS.flatMap((c) => (c.docType ? [c.docType] : []));
    const rows = await this.statusRows(ctx, [...types, 'MR', 'PRQ']);
    const counts: Record<string, number | null> = {};
    for (const c of HOME_CARDS) {
      if (!c.docType || !c.statuses) continue;
      const s = scopeOf(c.rights);
      counts[c.key] = none(s) ? null : sumOf(tally(rows, c.docType, s), c.statuses);
    }
    // Requisitions waiting for a decision: extra material requests and purchase requisitions alike
    const approver = scopeOf(['materialRequisition_approve']);
    counts.requisitionsToApprove = none(approver) ? null : sumOf(tally(rows, 'MR', approver), MR_IN_REVIEW) + sumOf(tally(rows, 'PRQ', approver), MR_IN_REVIEW);

    const orders = scopeOf(['orderreceivedreport_read']);
    const dueDays = (await this.settings.get<number>(ctx, DUE_SOON_SETTING)).value ?? DUE_SOON_DAYS;
    if (!none(orders)) {
      // Not dispatched yet (pending, or complete with its SOB made), due by its order date and days to deliver
      const [r] = (await ctx.tx.execute<{ late: number; soon: number }>(sql`
        select count(*) filter (where o.order_date + o.etc_days < ${today}::date)::int as late,
               count(*) filter (where o.order_date + o.etc_days >= ${today}::date and o.order_date + o.etc_days <= ${addDays(today, dueDays)}::date)::int as soon
        from orders_received o join documents d on d.id = o.id
        where d.doc_type = 'OR' and d.status in ('pending', 'complete') and ${inScope(orders, D.company, D.plant)}`)).rows;
      counts.ordersLate = r.late;
      counts.ordersDueSoon = r.soon;
    } else { counts.ordersLate = null; counts.ordersDueSoon = null; }

    // Plates, dies and blocks: each kind under its own read right; the list opened is the first kind with work waiting
    const steps = await this.processSteps(ctx, who);
    const total = (list: (number | null)[] | undefined) => (list ? list.reduce<number>((t, n) => t + (n ?? 0), 0) : null);
    counts.stepsWithUs = steps ? total(steps.pending) : null;
    counts.stepsWithVendor = steps ? total(steps.withVendor.map((n, i) => (n === null ? null : n + (steps.responded[i] ?? 0)))) : null;
    const stepPath = (list: (number | null)[] | undefined) => {
      const i = list?.findIndex((n) => (n ?? 0) > 0) ?? -1;
      return `/admin/${(PROCESS_KINDS[i >= 0 ? i : 3]?.kind ?? 'printing_plate').replace(/_/g, '-')}`;
    };

    const stock = companiesWith(who, [STOCK_READ]);
    counts.lowStock = stock !== 'all' && !stock.length ? null : (await this.reorder.count(ctx, stock)).total;

    const po = await this.purchaseOrders(ctx, scopeOf(['purchaseOrder_read']));
    counts.posOverdue = po ? po.overdue : null;
    const dispatch = await this.dispatch(ctx, scopeOf(['dispatch_read']), null);
    counts.readyToDispatch = dispatch ? dispatch.readyToDispatch : null;
    // Timers left running (owner 2026-12-03): a card's run longer than its plant's longest shift
    const floor = scopeOf(['jobcardgenerate_read']);
    counts.timersLeftRunning = none(floor) ? null : Number((await ctx.tx.execute<{ n: number }>(sql`
      select count(*)::int as n from operation_card_timers t join operation_cards c on c.id = t.opc_id join documents d on d.id = c.id
      where t.ended_at is null and d.status not in ('completed', 'cancelled')
        and now() - t.started_at > coalesce((select max(s.ends_at - s.starts_at + case when s.ends_at <= s.starts_at then interval '1 day' else interval '0' end)
          from shifts s where s.plant_id = c.plant_id and s.status = 1), interval '1 day')
        and ${inScope(floor, D.company, D.plant)}`)).rows[0].n);

    // Steps waiting to be closed (owner 2026-12-04: nothing left stuck): a step in progress, not running, that took all it was
    // planned to take, or all its finished step before gave: only its Complete closes it (the card page says so)
    counts.stepsToClose = none(floor) ? null : Number((await ctx.tx.execute<{ n: number }>(sql`
      with live as (
        select o.id, o.seq, o.sob_id, o.submission_id, o.planned_in::numeric as planned_in, o.company_id, o.plant_id,
          coalesce((select sum(r.good + r.waste + r.not_accounted) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null), 0) as taken
        from operation_cards o join documents d on d.id = o.id join documents jd on jd.id = o.card_id
        join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
        where o.kind = 'step' and d.status = 'work_in_progress' and jd.status = 'in_process' and not o.outside
          and not exists (select 1 from operation_card_timers t where t.opc_id = o.id and (t.ended_at is null or t.row_id is null))
      ), src as (
        select l.*, (select p.id from operation_cards p where p.submission_id = l.submission_id and p.kind = 'step' and p.seq < l.seq and (p.sob_id is null or p.sob_id = l.sob_id) order by p.seq desc limit 1) as source_id
        from live l
      )
      select count(*)::int as n from src c where ${inScope(floor, sql`c.company_id`, sql`c.plant_id`)} and (
        (c.planned_in > 0 and c.taken >= c.planned_in - 0.001)
        or exists (select 1 from operation_cards p join documents pd on pd.id = p.id where p.id = c.source_id and pd.status = 'completed'
          and c.taken > 0 and c.taken >= (select coalesce(sum(r.good), 0) from operation_card_rows r where r.card_id = p.id and r.reversed_at is null)
            * (case when p.planned_in - p.allowance > 0 and p.planned_out > 0 then p.planned_out / (p.planned_in - p.allowance) else 1 end)
            * (case when p.planned_out > 0 then c.planned_in / p.planned_out else 1 end) - 0.001))`)).rows[0].n);

    const out: { key: string; group: string; title: string; hint: string; tone: HomeTone; count: number; path: string; tab: string | null }[] = [];
    for (const c of HOME_CARDS) {
      const n = counts[c.key];
      if (n === null || n === undefined) continue;
      const path = c.key === 'stepsWithUs' ? stepPath(steps?.pending) : c.key === 'stepsWithVendor' ? stepPath(steps?.withVendor) : c.path;
      // "Due soon" says the days of its setting
      const words = c.key === 'ordersDueSoon' ? dueSoonWords(dueDays) : { title: c.title, hint: c.hint };
      out.push({ key: c.key, group: c.group, ...words, tone: c.tone, count: n, path, tab: c.tab ?? null });
    }
    return { timeZone, today, cards: out };
  }
}
