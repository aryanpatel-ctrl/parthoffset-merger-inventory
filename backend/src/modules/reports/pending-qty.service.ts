import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { dateRangeOf, idsOf, onDates } from '../../common/list-filters';
import { pushTo } from '../../common/collections';
import { paged, Paging, parsePaging } from '../../common/paging';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { idOf } from '../../common/fields';
import { pendingOf } from '../production/domain/production-rules';
import { lostPieces } from '../production/lost-pieces-views';
import { JobSheetService } from '../production/job-sheet.service';
import {
  activeGroupsOf, ClosureEntry, matchesSearch, OrderQuantities, orderPendingOf, PendingGroup, pendingDisplayOf, pendingGroupsOf, PendingLine, PlannedEntry,
} from './domain/pending-rules';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { activeReasonsOf } from '../masters/reason-views';

/** The current app's rights for the report (any one) and for Set to 0 (the current app: Super Admin only) */
export const PENDING_READ = ['artWork_read', 'pendingQty_read', 'pendingQtyReportUpdated_read'];
export const PENDING_SET_ZERO = 'pendingQty_update';

export type PendingQtyQuery = {
  q?: string; search?: string; fromDate?: string; toDate?: string; categoryId?: string; categoryIds?: string; paperTypeId?: string; paperTypeIds?: string;
  clientId?: string; plantId?: string; showClosedHistory?: string; page?: string; limit?: string;
};

/** What the current Pending Qty page sends to Set to 0 (its reason picked from a list), or the platform's own fields */
export interface SetToZeroInput {
  jobSheetId?: string;
  orderId?: string;
  /** The current page's row: its SOB number, naming the order when no orderId is sent */
  sobNo?: string | null;
  batchId?: string | null;
  /** The current page's batch name ('-': none), when no batchId is sent */
  batchName?: string | null;
  reason?: string;
  setToZeroReason?: string;
  /** A reason that names who (Needs person, e.g. "Over Quantity Printed Mistake"): the user id */
  setToZeroReasonUser?: string | null;
  /** A reason that needs a note ("Other"): the text typed */
  setToZeroReasonText?: string | null;
  /** The pending the person saw (the current page's previousPendingQty) */
  expectedPendingQty?: number | null;
  previousPendingQty?: number | null;
}

type OrderHead = {
  id: string; number: string; order_date: string; po_no: string | null; artwork_number: string | null; quantity: number; batch_required: boolean; plant_id: string;
  company_id: string; created_at: number; client_name: string; product_name: string; product_code: string; category_name: string; paper_type_name: string | null;
  sob_id: string; sob_number: string;
};

const latestOf = (dates: Date[]): Date | null => dates.reduce<Date | null>((m, d) => (!m || d > m ? d : m), null);

/**
 * The Pending Qty report (the current app's, owner plan 2026-10-30), read from production's own documents: each order
 * with a live SOB, its quantity (or each batch's) and the Job Sheets that plan it, as a running balance with the
 * pending closed by hand (Set to 0), all with production's figures (what is left = production's remainingOf). Set to
 * 0 is production's own step (JobSheetService.closePending); this report only asks for it.
 */
@Injectable()
export class PendingQtyService {
  constructor(
    private readonly sheets: JobSheetService,
    private readonly docs: DocumentService,
  ) {}

  /** The orders the report looks at: not cancelled, with a live SOB (the document flow's booked_as), filtered */
  private async orders(ctx: Ctx, filter: { scope: DataScope; query: PendingQtyQuery; orderIds?: string[] }): Promise<OrderHead[]> {
    const q = filter.query;
    const categoryIds = [...idsOf(q.categoryIds, 'category'), ...idsOf(q.categoryId, 'category')];
    const paperTypeIds = [...idsOf(q.paperTypeIds, 'paper type'), ...idsOf(q.paperTypeId, 'paper type')];
    const clientIds = idsOf(q.clientId, 'client');
    const plantIds = idsOf(q.plantId, 'plant');
    const where: (SQL | undefined)[] = [
      sql`d.status <> 'cancelled'`,
      inScope(filter.scope, sql`o.company_id`, sql`o.plant_id`),
      categoryIds.length ? sql`o.category_id in ${categoryIds}` : undefined,
      paperTypeIds.length ? sql`o.paper_type_id in ${paperTypeIds}` : undefined,
      clientIds.length ? sql`o.client_id in ${clientIds}` : undefined,
      plantIds.length ? sql`o.plant_id in ${plantIds}` : undefined,
      filter.orderIds ? (filter.orderIds.length ? sql`o.id in ${filter.orderIds}` : sql`false`) : undefined,
      onDates(sql`o.order_date`, dateRangeOf(q)),
    ];
    const res = await ctx.tx.execute<OrderHead>(sql`
      select o.id, d.number, o.order_date::text as order_date, o.po_no, o.artwork_number, o.quantity, o.batch_required, o.plant_id, o.company_id, (extract(epoch from o.created_at) * 1000)::float8 as created_at,
             c.name as client_name, p.name as product_name, p.code as product_code, cat.name as category_name, pt.name as paper_type_name,
             sob.id as sob_id, sob.number as sob_number
      from orders_received o
      join documents d on d.id = o.id
      join clients c on c.id = o.client_id
      join products p on p.id = o.product_id
      join categories cat on cat.id = o.category_id
      left join paper_types pt on pt.id = o.paper_type_id
      join lateral (
        select sd.id, sd.number from document_links l join documents sd on sd.id = l.to_id
        where l.from_id = o.id and l.relation = 'booked_as' and sd.doc_type = 'SOB' and sd.status <> 'cancelled'
        order by sd.created_at desc limit 1
      ) sob on true
      where ${sql.join(where.filter((w): w is SQL => !!w), sql` and `)}`);
    return res.rows;
  }

  /**
   * Per order: its quantities, the Job Sheets (not cancelled) planning it (rows, or batch lines for an order in
   * batches), its Set to 0s, and each sheet's Work Orders (not cancelled)
   */
  private async figures(ctx: Ctx, orders: OrderHead[]) {
    const ids = orders.map((o) => o.id);
    const empty = { quantities: new Map<string, OrderQuantities>(), planned: new Map<string, PlannedEntry[]>(), closures: new Map<string, ClosureEntry[]>(), cards: new Map<string, string[]>() };
    if (!ids.length) return empty;
    const batches = await ctx.tx.execute<{ order_id: string; id: string; name: string; quantity: number }>(sql`
      select order_id, id, name, quantity from order_batches where order_id in ${ids} order by line_no`);
    const rows = await ctx.tx.execute<{ order_id: string; sheet_id: string; number: string; status: string; created_at: number; batch_id: string | null; production_qty: number; completed_qty: number; in_batches: boolean }>(sql`
      select r.order_id, r.sheet_id, sd.number, sd.status, (extract(epoch from sd.created_at) * 1000)::float8 as created_at, null::uuid as batch_id, r.production_qty, r.completed_qty, false as in_batches
      from job_sheet_rows r join documents sd on sd.id = r.sheet_id
      where r.order_id in ${ids} and sd.status <> 'cancelled'
      union all
      select r.order_id, r.sheet_id, sd.number, sd.status, (extract(epoch from sd.created_at) * 1000)::float8 as created_at, b.batch_id, b.production_qty, b.completed_qty, true as in_batches
      from job_sheet_batches b join job_sheet_rows r on r.id = b.row_id join documents sd on sd.id = r.sheet_id
      where r.order_id in ${ids} and sd.status <> 'cancelled' and b.batch_id is not null`);
    const closed = await ctx.tx.execute<{ id: string; order_id: string; sheet_id: string; number: string; batch_id: string | null; batch_name: string | null; order_qty: number; produced_qty: number; pending_qty: number; reason: string; closed_by: string | null; closed_by_name: string | null; closed_at: number }>(sql`
      select cl.id, cl.order_id, cl.sheet_id, sd.number, cl.batch_id, cl.batch_name, cl.order_qty, cl.produced_qty, cl.pending_qty, cl.reason, cl.closed_by, u.name as closed_by_name, (extract(epoch from cl.closed_at) * 1000)::float8 as closed_at
      from job_sheet_pending_closures cl join documents sd on sd.id = cl.sheet_id left join users u on u.id = cl.closed_by
      where cl.order_id in ${ids}`);
    const sheetIds = [...new Set([...rows.rows.map((r) => r.sheet_id), ...closed.rows.map((c) => c.sheet_id)])];
    const cards = sheetIds.length ? (await ctx.tx.execute<{ sheet_id: string; number: string }>(sql`
      select w.job_sheet_id as sheet_id, wd.number from work_orders w join documents wd on wd.id = w.id
      where w.job_sheet_id in ${sheetIds} and wd.status <> 'cancelled' and wd.number is not null
      order by wd.created_at`)).rows : [];
    const cardsOf = new Map<string, string[]>();
    for (const c of cards) pushTo(cardsOf, c.sheet_id, c.number);
    // Each order's batches, rows and Set to 0s grouped once (not filtered per order)
    const batchesOf = new Map<string, typeof batches.rows>();
    for (const b of batches.rows) pushTo(batchesOf, b.order_id, b);
    const rowsOf = new Map<string, typeof rows.rows>();
    for (const r of rows.rows) pushTo(rowsOf, r.order_id, r);
    const closedOf = new Map<string, typeof closed.rows>();
    for (const c of closed.rows) pushTo(closedOf, c.order_id, c);
    const lost = await lostPieces(ctx, ids);
    const out = empty;
    for (const o of orders) {
      out.quantities.set(o.id, { quantity: o.quantity, batchRequired: o.batch_required, batches: (batchesOf.get(o.id) ?? []).map((b) => ({ id: b.id, name: b.name, quantity: b.quantity })) });
      // An order in batches is planned per batch; one without, per row
      out.planned.set(o.id, (rowsOf.get(o.id) ?? []).filter((r) => r.in_batches === o.batch_required).map((r) => ({
        sheetId: r.sheet_id, sheetNumber: r.number, sheetStatus: r.status, sheetAt: new Date(r.created_at), jobCardNumbers: cardsOf.get(r.sheet_id) ?? [], batchId: r.batch_id,
        productionQty: r.production_qty, completedQty: r.completed_qty, lostQty: r.batch_id ? lost.ofBatch(r.sheet_id, r.batch_id) : lost.ofRow(r.sheet_id, o.id),
      })));
      out.closures.set(o.id, (closedOf.get(o.id) ?? []).map((c) => ({
        id: c.id, sheetId: c.sheet_id, sheetNumber: c.number, jobCardNumbers: cardsOf.get(c.sheet_id) ?? [], batchId: c.batch_id, batchName: c.batch_name, orderQty: c.order_qty,
        producedQty: c.produced_qty, pendingQty: c.pending_qty, reason: c.reason, closedBy: c.closed_by, closedByName: c.closed_by_name, closedAt: new Date(c.closed_at),
      })));
    }
    out.cards = cardsOf;
    return out;
  }

  /** What is still to plan of each order (production's pendingOf per batch or for the order, Set to 0s counted): for the progress report */
  async stillToPlan(ctx: Ctx, orderIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    // (Not what closed jobs lost: such an order stands at its dispatch, not back at its Job Sheet)
    for (const line of await this.stillToPlanByLine(ctx, orderIds, false)) out.set(line.orderId, (out.get(line.orderId) ?? 0) + line.left);
    return out;
  }

  /**
   * The same per line: an order without batches one line (batchId null), an order in batches one line per batch, each
   * with its quantity and what is still to plan of it (the Job Sheet form's artwork picker shows them)
   */
  async stillToPlanByLine(ctx: Ctx, orderIds: string[], withLost = true): Promise<{ orderId: string; batchId: string | null; quantity: number; left: number }[]> {
    if (!orderIds.length) return [];
    const res = await ctx.tx.execute<{ order_id: string; batch_id: string | null; quantity: number; planned: string; closed: string }>(sql`
      select o.id as order_id, null::uuid as batch_id, o.quantity,
             coalesce((select sum(greatest(r.production_qty, r.completed_qty)) from job_sheet_rows r join documents sd on sd.id = r.sheet_id
                       where r.order_id = o.id and sd.status <> 'cancelled'), 0) as planned,
             coalesce((select sum(cl.pending_qty) from job_sheet_pending_closures cl where cl.order_id = o.id and cl.batch_id is null), 0) as closed
      from orders_received o where o.id in ${orderIds} and not o.batch_required
      union all
      select b.order_id, b.id, b.quantity,
             coalesce((select sum(greatest(jb.production_qty, jb.completed_qty)) from job_sheet_batches jb join job_sheet_rows r on r.id = jb.row_id
                       join documents sd on sd.id = r.sheet_id where jb.batch_id = b.id and sd.status <> 'cancelled'), 0),
             coalesce((select sum(cl.pending_qty) from job_sheet_pending_closures cl where cl.order_id = b.order_id and cl.batch_id = b.id), 0)
      from order_batches b join orders_received o on o.id = b.order_id where b.order_id in ${orderIds} and o.batch_required`);
    const lost = new Map<string, number>();
    if (withLost) {
      const by = await lostPieces(ctx, orderIds);
      const sheets = await ctx.tx.execute<{ order_id: string; sheet_id: string; batch_id: string | null }>(sql`
        select distinct r.order_id, r.sheet_id, b.batch_id from job_sheet_rows r join documents sd on sd.id = r.sheet_id join orders_received o on o.id = r.order_id
        left join job_sheet_batches b on b.row_id = r.id and o.batch_required where r.order_id in ${orderIds} and sd.status <> 'cancelled'`);
      for (const s of sheets.rows) {
        const k = `${s.order_id}|${s.batch_id ?? ''}`;
        lost.set(k, (lost.get(k) ?? 0) + (s.batch_id ? by.ofBatch(s.sheet_id, s.batch_id) : by.ofRow(s.sheet_id, s.order_id)));
      }
    }
    return res.rows.map((r) => ({
      orderId: r.order_id, batchId: r.batch_id, quantity: Number(r.quantity),
      left: pendingOf(r.quantity, [{ productionQty: Number(r.planned), completedQty: 0, lostQty: lost.get(`${r.order_id}|${r.batch_id ?? ''}`) ?? 0 }], Number(r.closed)),
    }));
  }

  private head(o: OrderHead) {
    return {
      id: o.id, _id: o.id, orderId: o.id, orderNumber: o.number, orderNo: o.number, date: o.order_date, reportDate: o.order_date, plantId: o.plant_id,
      productName: o.product_name, productCode: o.product_code, poNo: o.po_no || '-', artworkNumber: o.artwork_number || '-', artWorkNo: o.artwork_number || '-',
      sobId: o.sob_id, sobNo: o.sob_number, clientName: o.client_name, categoryName: o.category_name, paperTypeName: o.paper_type_name || '-',
      isOrderGrouped: o.batch_required,
    };
  }

  /** One line as the current page shows it (a Job Sheet's, or a Set to 0's), with the platform's own fields */
  private line(l: PendingLine) {
    return {
      kind: l.kind, date: l.at, jobSheetId: l.jobSheetId, jobSheetNumber: l.jobSheetNumber, jobSheetStatus: l.jobSheetStatus, jobCardNumbers: l.jobCardNumbers,
      jobCardNo: l.jobSheetNumber || '-', batchId: l.batchId, batchName: l.batchName ?? '-', batchNumber: l.batchName ?? '-',
      orderQty: l.orderQty, productionQty: l.productionQty, producedQuantity: l.productionQty, closedQty: l.closedQty, pendingQuantity: l.pendingQty,
      pendingQtyDisplay: pendingDisplayOf(l.pendingQty), canClosePendingQty: l.canClose, pendingQtyManuallyClosed: l.kind === 'closed',
      setToZeroDisplayReason: l.closure?.reason ?? '', setToZeroPreviousPendingQty: l.closure ? l.closedQty : null,
      closure: l.closure,
    };
  }

  /** The searchable texts of an order (and its lines): the current page's search fields */
  private texts(o: OrderHead, groups: PendingGroup[]) {
    return [o.number, o.po_no, o.artwork_number, o.sob_number, o.product_name, o.product_code, o.client_name, o.category_name, o.paper_type_name,
      ...groups.flatMap((g) => [g.batchName, ...g.lines.flatMap((l) => [l.jobSheetNumber, ...l.jobCardNumbers])])];
  }

  /**
   * The report: the active view (orders with something left on the order or a batch, only those batches, the
   * latest activity first) or, with showClosedHistory=true, every Set to 0 with the figures it was closed on (latest
   * first). Filters: order dates, category, paper type, client, plant, a search over the current page's fields.
   * `paging`: the page asked, or every row (the download, EXPORT_PAGING)
   */
  async list(ctx: Ctx, query: PendingQtyQuery, scope: DataScope, paging: Paging = parsePaging(query)) {
    const search = String(query.q ?? query.search ?? '');
    const orders = await this.orders(ctx, { scope, query });
    const f = await this.figures(ctx, orders);
    const history = query.showClosedHistory === 'true';
    const out: { at: Date; row: Record<string, unknown> }[] = [];
    for (const o of orders) {
      const quantities = f.quantities.get(o.id) as OrderQuantities;
      const closures = f.closures.get(o.id) ?? [];
      const groups = pendingGroupsOf(quantities, f.planned.get(o.id) ?? [], closures);
      if (history) {
        for (const c of closures) {
          if (!matchesSearch([...this.texts(o, groups), c.batchName, c.sheetNumber, ...c.jobCardNumbers, c.reason], search)) continue;
          out.push({
            at: c.closedAt,
            row: {
              ...this.head(o), id: c.id, _id: c.id, closureId: c.id, jobSheetId: c.sheetId, jobSheetNumber: c.sheetNumber, jobCardNumbers: c.jobCardNumbers,
              jobCardNo: c.sheetNumber || '-', batchId: c.batchId, batchName: c.batchName ?? '-', orderQty: c.orderQty, productionQty: c.producedQty,
              producedQuantity: c.producedQty, pendingQuantity: 0, pendingQtyDisplay: '0', earlierPendingQty: c.pendingQty, earlierPendingQtyDisplay: pendingDisplayOf(c.pendingQty),
              setToZeroPreviousPendingQty: c.pendingQty, closedReason: c.reason, setToZeroDisplayReason: c.reason, pendingQtyManuallyClosed: true,
              closedBy: c.closedBy, closedByName: c.closedByName, closedAt: c.closedAt,
            },
          });
        }
        continue;
      }
      const active = activeGroupsOf(groups);
      if (!active.length || !matchesSearch(this.texts(o, active), search)) continue;
      const totals = orderPendingOf(active);
      const lines = active.flatMap((g) => g.lines);
      const closable = lines.filter((l) => l.canClose);
      out.push({
        at: latestOf([new Date(o.created_at), ...lines.map((l) => l.at)]) as Date,
        row: {
          ...this.head(o),
          jobCardNo: [...new Set(lines.map((l) => l.jobSheetNumber).filter(Boolean))].join(', ') || '-',
          totalQuantity: o.quantity, orderQty: totals.orderQty, productionQty: totals.productionQty, producedQuantity: totals.productionQty, closedQty: totals.closedQty,
          pendingQuantity: totals.pendingQty, pendingQtyDisplay: pendingDisplayOf(totals.pendingQty), pendingQtyTotal: totals.pendingQtyTotal, exceedQtyTotal: totals.exceedQtyTotal,
          canClosePendingQty: closable.length > 0,
          // Where Set to 0 goes for an order not in batches (its latest Job Sheet); per batch, on each batch's line
          jobSheetId: !o.batch_required ? (closable[0]?.jobSheetId ?? null) : null,
          groups: active.map((g) => ({ ...g, pendingQtyDisplay: pendingDisplayOf(g.pendingQty), lines: g.lines.map((l) => this.line(l)) })),
          batches: lines.map((l) => this.line(l)),
        },
      });
    }
    out.sort((a, b) => b.at.getTime() - a.at.getTime());
    return paged(out.slice(paging.offset, paging.offset + paging.limit).map((r) => r.row), out.length, paging);
  }

  /**
   * The reason a Set to 0 keeps: the platform's `reason`, or the current page's: one of the Reasons master's (kind
   * order_close; owner 2026-11-21, was a list in the code), sent by its code or its words. One that names who (Needs
   * person: "Over Quantity Printed Mistake") keeps "<words> by <user>"; one that needs a note keeps the text typed
   * ("Other": just the text, as the page showed it; another: "<words>: <text>"); any other, its words
   */
  async reasonOf(ctx: Ctx, input: SetToZeroInput): Promise<string> {
    if (typeof input.reason === 'string' && input.reason.trim()) return input.reason;
    const picked = typeof input.setToZeroReason === 'string' ? input.setToZeroReason.trim() : '';
    if (!picked) throw new DomainError('Please select a reason.', 422);
    const listed = await activeReasonsOf(ctx, 'order_close');
    const key = picked.toLowerCase();
    const reason = listed.find((r) => r.code === key || r.label.toLowerCase() === key);
    if (!reason) throw new DomainError(`The reason is one of: ${listed.map((r) => r.label).join(', ')} (Master › Reasons › Pending quantity set to 0)`, 422);
    if (reason.needsPerson) {
      if (!input.setToZeroReasonUser) throw new DomainError('Please select a user.', 422);
      const res = await ctx.tx.execute<{ name: string }>(sql`select name from users where id = ${idOf(input.setToZeroReasonUser, 'user')}`);
      if (!res.rows.length) throw new DomainError('User not found', 404);
      return `${reason.label} by ${res.rows[0].name}`;
    }
    if (reason.needsNote) {
      const text = typeof input.setToZeroReasonText === 'string' ? input.setToZeroReasonText.trim() : '';
      if (!text) throw new DomainError('Please enter a reason.', 422);
      return reason.code === 'other' ? text : `${reason.label}: ${text}`;
    }
    return reason.label;
  }

  /**
   * The order a Set to 0 is for when only the sheet and the row's SOB number are sent (the current page): the order the
   * sheet plans whose SOB has that number, or the sheet's only order; none: the current app's "Matching row not found"
   */
  private async orderOnSheet(ctx: Ctx, jobSheetId: string, sobNo: unknown): Promise<string> {
    const sob = typeof sobNo === 'string' && sobNo.trim() && sobNo.trim() !== '-' ? sobNo.trim().toLowerCase() : null;
    const res = await ctx.tx.execute<{ order_id: string; sob_number: string | null }>(sql`
      select distinct r.order_id, sd.number as sob_number from job_sheet_rows r left join documents sd on sd.id = r.sob_id where r.sheet_id = ${jobSheetId}`);
    const orders = [...new Set(res.rows.filter((r) => !sob || (r.sob_number ?? '').toLowerCase() === sob).map((r) => r.order_id))];
    if (orders.length === 1) return orders[0];
    if (!orders.length) throw new DomainError('Matching row not found in the job sheet.', 422);
    throw new DomainError('The Job Sheet plans several orders: which one? (orderId or sobNo)', 422);
  }

  /**
   * Set to 0 on the order's latest Job Sheet (production's closePending: a reason of 5 characters or more, the pending
   * the person saw still being it), with the Set to 0 right for the sheet's plant
   */
  async setToZero(ctx: Ctx, who: Principal, input: SetToZeroInput) {
    const jobSheetId = idOf(input.jobSheetId, 'Job Sheet');
    const doc = await this.docs.get(ctx, jobSheetId);
    if (doc.docType !== 'JS') throw new DomainError('Job Sheet not found', 404);
    assertCan(who, PENDING_SET_ZERO, { companyId: doc.companyId, plantId: doc.plantId }, `set pending quantities to 0 on ${doc.label}`);
    const orderId = input.orderId ? idOf(input.orderId, 'order') : await this.orderOnSheet(ctx, jobSheetId, input.sobNo);
    let batchId = input.batchId ?? null;
    const batchName = typeof input.batchName === 'string' ? input.batchName.trim() : '';
    if (!batchId && batchName && batchName !== '-') {
      const res = await ctx.tx.execute<{ id: string }>(sql`select id from order_batches where order_id = ${orderId} and lower(name) = lower(${batchName})`);
      if (!res.rows.length) throw new DomainError(`The order has no batch ${batchName}`, 422);
      batchId = res.rows[0].id;
    }
    const expected = input.expectedPendingQty ?? input.previousPendingQty;
    return this.sheets.closePending(ctx, { jobSheetId, orderId, batchId, reason: await this.reasonOf(ctx, input), expectedPendingQty: expected ?? undefined });
  }
}
