import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { Principal, scopesFor } from '../../core/authz/authz';
import { Ctx } from '../../db/db.service';
import { localToday } from '../inventory/domain/posting-date';
import { companiesWith, ReorderService, STOCK_READ } from '../inventory/reorder.service';
import { addDays, CHART_DAYS, PIPELINE, PROCESS_KINDS, safeTimeZone, StatusRow, STATUS_FIGURES, sumOf, tally } from './domain/dashboard-rules';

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
  constructor(private readonly reorder: ReorderService) {}

  async summary(ctx: Ctx, who: Principal, query: { tz?: string }) {
    const timeZone = safeTimeZone(query.tz);
    const today = localToday(timeZone);
    const scope = (right: string) => scopesFor(who, right);

    // Every document type's statuses, by company and plant, in one query
    const types = [...new Set([...PIPELINE.map((p) => p.docType), ...STATUS_FIGURES.map((f) => f.docType)])];
    const statusRows = (await ctx.tx.execute<StatusRow>(sql`
      select doc_type, status, company_id, plant_id, count(*)::int as n from documents where doc_type in ${types} group by 1, 2, 3, 4`)).rows;

    const pending: Record<string, number | null> = {};
    const total: Record<string, number | null> = {};
    for (const p of PIPELINE) {
      const s = scope(p.right);
      const counts = none(s) ? null : tally(statusRows, p.docType, s);
      pending[p.key] = counts ? sumOf(counts, p.pending) : null;
      total[p.key] = counts ? [...counts.entries()].filter(([st]) => st !== 'cancelled').reduce((t, [, n]) => t + n, 0) : null;
    }
    const figures: Record<string, number | null> = {};
    for (const f of STATUS_FIGURES) {
      const s = scope(f.right);
      figures[f.key] = none(s) ? null : sumOf(tally(statusRows, f.docType, s), f.statuses);
    }

    const orders = scope('orderreceivedreport_read');
    const artworkScope = scope('artWork_read');
    const artworkCounts = none(artworkScope) ? null : tally(statusRows, 'AW', artworkScope);
    const stockCompanies = companiesWith(who, [STOCK_READ]);

    return {
      timeZone,
      today,
      pending,
      total,
      ...(none(orders) ? { ordersDaily: null, categories: null, orderModes: null, topClients: null } : await this.orderCharts(ctx, orders, today)),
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

  /** Orders per day (the order's date) received and completed, the top categories and clients, the order modes */
  private async orderCharts(ctx: Ctx, scope: Scope, today: string) {
    const live = sql`d.status <> 'cancelled' and ${inScope(scope, D.company, D.plant)}`;
    const daily = (await ctx.tx.execute<{ date: string; received: number; completed: number }>(sql`
      select o.order_date::text as date, count(*)::int as received, (count(*) filter (where d.status in ('complete', 'closed')))::int as completed
      from orders_received o join documents d on d.id = o.id
      where o.order_date >= ${addDays(today, -CHART_DAYS)}::date and ${live}
      group by 1 order by 1`)).rows;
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
      ordersDaily: daily,
      categories: { labels: categories.map((c) => c.name), data: categories.map((c) => c.n) },
      orderModes: { labels: modes.map((m) => m.name), data: modes.map((m) => m.n) },
      topClients: clients.map((c) => ({ id: c.id, name: c.name, total: Number(c.total) })),
    };
  }

  /**
   * Process steps per kind (the current app's process approval stats, by the kind's own read right): complete (done,
   * approved, a tool reused), pending with us (not sent, or sent back), with the vendor (sent, viewed), responded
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
      complete: kinds.map((k) => of(k.kind, ['done', 'approved', 'reused'])),
      pending: kinds.map((k) => of(k.kind, ['pending', 'correction_required', 'rejected'])),
      withVendor: kinds.map((k) => of(k.kind, ['sent', 'viewed'])),
      responded: kinds.map((k) => of(k.kind, ['responded'])),
    };
  }

  /** POs sent and not fully received: open, overdue (delivery date passed, the company's today), on hold */
  private async purchaseOrders(ctx: Ctx, scope: Scope) {
    if (none(scope)) return null;
    const [r] = (await ctx.tx.execute<{ open: number; overdue: number; on_hold: number }>(sql`
      select count(*) filter (where not po.on_hold)::int as open,
             count(*) filter (where not po.on_hold and po.delivery_date < (now() at time zone c.time_zone)::date)::int as overdue,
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
      join documents jc on jc.id = l.to_id and jc.status = 'complete'
      where d.doc_type = 'OR' and d.status = 'complete' and ${inScope(scope, D.company, D.plant)}`)).rows;
    return { readyToDispatch: r.n, drafts };
  }
}
