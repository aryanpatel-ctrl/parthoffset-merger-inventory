import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, not, notInArray, or, SQL, sql } from 'drizzle-orm';
import {
  codesOf, dateRangeOf, flagOf, idsOf, ListFilterQuery, localDayOf, onDates, oneOf, onLocalDays, searchOf, STATUS_ALIASES, StatusAliases, statusesOf, statusWhere,
} from '../../common/list-filters';
import { tabCountColumns, TabCounts, tabCountsOf } from '../../common/list-counts';
import { paged, Paging } from '../../common/paging';
import { Ctx } from '../../db/db.service';
import {
  debitNotes, documents, grns, materialRequisitions, plants, purchaseOrders, purchaseReturns, quotationReviews, rfqs, stockAdjustments, stockCounts, storageLocations, suppliers,
} from '../../db/schema';
import { ITEM_TYPES } from '../masters/domain/item-types';
import { inScope, ReportScope } from '../reports/report-scope';
import { ADJUSTMENT_REASONS, ADJUSTMENT_TYPES, COUNT_TYPES } from './domain/adjustment-rules';
import { MR_TYPES, URGENCIES, URGENCY_LABELS } from './domain/mr-rules';
import { heldByReviewsSql, OPEN_PO, OPEN_RFQ } from './procurement-quantities.service';
import { USABLE_KINDS } from './reservation.service';

/** What every inventory list takes: the common filters, the plant or company, and its own ids */
type Base = ListFilterQuery & { plantId?: string; companyId?: string };
export type MrListQuery = Base & { deleted?: string; mrType?: string; itemId?: string; jobDocId?: string; jobCardId?: string; reviewStatus?: string; departmentId?: string; urgency?: string };
export type RfqListQuery = Base & { deleted?: string; supplierId?: string; itemId?: string; itemType?: string; mrId?: string };
export type ReviewListQuery = Base & { rfqId?: string; supplierId?: string; mrId?: string };
export type PoListQuery = Base & { deleted?: string; supplierId?: string; itemId?: string; mrId?: string; rfqId?: string; reviewId?: string; source?: string; overdue?: string; onHold?: string };
export type GrnListQuery = Base & { supplierId?: string; poId?: string; itemId?: string; storageLocationId?: string; inQc?: string };
export type ReturnListQuery = Base & { supplierId?: string; grnId?: string; poId?: string; itemId?: string; decision?: string };
export type DebitNoteListQuery = Base & { supplierId?: string; returnId?: string; poId?: string };
export type AdjustmentListQuery = Base & { adjustmentType?: string; reasonCode?: string; itemId?: string; storageLocationId?: string; countId?: string };
export type CountListQuery = Base & { countType?: string };
/** The "Waiting to buy" list: its own ids and codes besides the common filters (dates: when the line started waiting) */
export type WaitingListQuery = Base & { itemId?: string; itemType?: string; supplierId?: string; mrId?: string; mrType?: string; jobDocId?: string; jobCardId?: string; urgency?: string; departmentId?: string };

/**
 * The current app's list buttons' words for each list's statuses (listConfigs.js: MR_VIEWS, RFQ_VIEWS, CS_VIEWS,
 * PO_VIEWS, STATUS_VIEWS), besides the report tabs' (deleted: cancelled …) and the platform's own statuses. A word that
 * is a condition of its own (an MR's Rejected, a PO's On hold) is a view of the list, below
 */
export const MR_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, partially_fulfilled: 'approved' };
export const RFQ_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, partially_received: 'awaiting', all_received: 'quotes_in' };
export const REVIEW_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, returned: 'sent_back' };
export const PO_STATUS_WORDS: StatusAliases = {
  ...STATUS_ALIASES, pending_approval: 'draft', approved: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', supplier_rejected: 'sent', partially_received: 'partly_received',
};
export const GRN_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, pending: 'sent_to_qc', pending_qc: 'sent_to_qc', posted: 'qc_done' };
export const RETURN_STATUS_WORDS: StatusAliases = {
  ...STATUS_ALIASES, not_sent: 'draft', submitted: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', disputed: 'sent', replacement: 'replacement_pending',
  debit_note: 'debit_note_raised', replacement_received: 'closed', credit_received: 'closed',
};
export const DEBIT_NOTE_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, unsettled: 'raised', draft: 'raised', sent: 'raised', accepted: 'raised' };
/** A stock count is completed (not the report tabs' complete) */
export const COUNT_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, complete: 'completed', completed: 'completed', done: 'completed' };
/** The current app's Review queue tabs (Inventory › Review, ?reviewStatus=), each MR in one of them; drafts never in it */
export const MR_REVIEW_TABS = ['pending', 'in_process', 'approved', 'rejected', 'ended', 'all'] as const;

/**
 * Each list's tabs for its counts (GET <list>/counts): the current app's list buttons (listConfigs.js MR_VIEWS,
 * RFQ_VIEWS, CS_VIEWS, PO_VIEWS, STATUS_VIEWS), in the words the list's status filter takes; each document under
 * exactly one of them. The views cut across them (a PO overdue is also sent or partly received)
 */
export const LIST_TABS = {
  mr: { tabs: ['draft', 'submitted', 'approved', 'fulfilled', 'rejected', 'closed', 'cancelled'], views: [] },
  rfq: { tabs: ['draft', 'awaiting', 'quotes_in', 'sent_for_review', 'closed', 'cancelled'], views: [] },
  quotationReview: { tabs: ['pending_review', 'selected', 'sent_for_po', 'returned', 'cancelled'], views: [] },
  po: { tabs: ['draft', 'sent', 'partly_received', 'on_hold', 'received', 'cancelled'], views: ['overdue'] },
  grn: { tabs: ['draft', 'sent_to_qc', 'qc_passed', 'qc_failed', 'qc_done', 'cancelled'], views: ['retest', 'ready'] },
  purchaseReturn: { tabs: ['not_sent', 'sent', 'replacement', 'debit_note', 'closed', 'cancelled'], views: [] },
  debitNote: { tabs: ['unsettled', 'disputed', 'settled', 'cancelled'], views: [] },
  stockAdjustment: { tabs: ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled'], views: [] },
  stockCount: { tabs: ['draft', 'in_progress', 'pending_review', 'completed', 'cancelled'], views: [] },
} as const satisfies Record<string, { tabs: readonly string[]; views: readonly string[] }>;
/** The MR Review queue's tabs counted (all: the queue's total) */
const REVIEW_TABS_COUNTED = MR_REVIEW_TABS.filter((t) => t !== 'all');

/** The MR counts: the list buttons, and the Review queue's tabs (its total: every MR in the queue) */
export type MrCounts = TabCounts & { reviewTabs: { total: number; byTab: Record<string, number> } };

/** How a PO was made, as the current PO list's "RFQ / Source" column says it without an RFQ (poSource.js) */
const PO_SOURCE_SHORT: Record<string, string> = {
  rfq: 'RFQ', old_quote: 'RFQ (quote reused)', direct: 'Direct', rate_contract: 'Rate contract', last_purchase: 'No RFQ · last purchase', supplier_master: 'No RFQ · supplier master', manual: 'No RFQ (manual)',
};
const PO_SOURCES = Object.keys(PO_SOURCE_SHORT);
const DECISIONS = ['replacement', 'debit_note', 'mixed'];

const like = (q: string) => `%${q}%`;
const total = sql<number>`count(*)::int`;
const num = (v: SQL) => sql<number>`(${v})::float8`;

/**
 * The inventory documents' lists (the current app's MR, Vendor RFQ, Quotation Review, Purchase Order, GRN / Quality
 * Check, Purchase Return, Debit Note, Stock Adjustment lists and its inventory audits): read only, worked out in the
 * database (one page and its count; nothing loaded to count), within the companies and plants the caller may read that
 * document in (`scope`, from the list's read right). Each takes the common filters (fromDate / toDate, status: one or
 * several, the current list buttons' words too, cancelled for Cancelled Records; q; page / limit), the plant or company
 * and its own ids; the same query gives the Excel export (every row, the same order).
 */
@Injectable()
export class InventoryListsService {
  /**
   * Material requisitions: made on (fromDate / toDate), status (the MR list's buttons), reviewStatus (the Review
   * queue's tabs), type, item, job, the requesting department, the urgency (one or several: normal, high, critical),
   * plant
   */
  async mrs(ctx: Ctx, query: MrListQuery, scope: ReportScope, paging: Paging) {
    const mr = materialRequisitions;
    const { common, statusOf, tabOf, jobNo, rejectedOpen, status } = this.mrConditions(query, scope);
    const where = and(common, tabOf(query.reviewStatus), statusOf(query.status));
    // The Job Card's SOBs and clients (its rows, as it was made)
    const ofCard = (field: string) => sql<string[]>`array(select distinct x->>${field} from job_cards jc, jsonb_array_elements(jc.rows) x where jc.id = ${mr.jobDocId} order by 1)`;
    const rows = await ctx.tx.select({
      id: mr.id, number: documents.number, status, stage: sql<string>`case when ${status} not in ('rejected', 'closed', 'cancelled') and ${rejectedOpen} then 'partly_rejected' else ${status} end`,
      mrType: mr.mrType, companyId: mr.companyId, plantId: mr.plantId, plantName: plants.name, jobDocId: mr.jobDocId, jobNumber: jobNo,
      sobNumbers: ofCard('sobNumber'), customers: ofCard('clientName'), items: sql<number>`(select count(*)::int from mr_lines l where l.mr_id = ${mr.id})`,
      purposeCategory: mr.purposeCategory, requiredBy: mr.requiredBy, remarks: mr.remarks, requestedByName: sql<string | null>`(select u.name from users u where u.id = ${mr.requestedBy})`,
      departmentId: mr.departmentId, departmentName: sql<string | null>`(select dp.name from departments dp where dp.id = ${mr.departmentId})`, urgency: mr.urgency,
      submittedAt: mr.submittedAt, createdAt: mr.createdAt, createdOn: localDayOf(mr.createdAt, mr.companyId),
    }).from(mr).innerJoin(documents, eq(documents.id, mr.id)).innerJoin(plants, eq(plants.id, mr.plantId)).where(where)
      .orderBy(desc(mr.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(mr).innerJoin(documents, eq(documents.id, mr.id)).where(where);
    return paged(rows.map((x) => ({ ...x, urgencyLabel: URGENCY_LABELS[x.urgency as keyof typeof URGENCY_LABELS] ?? x.urgency })), n, paging);
  }

  /**
   * The MR list's counts: its buttons (the query's review tab kept), and the Review queue's tabs (the query's status
   * kept), each as the list gives it
   */
  async mrCounts(ctx: Ctx, query: MrListQuery, scope: ReportScope): Promise<MrCounts> {
    const mr = materialRequisitions;
    const { common, statusOf, tabOf } = this.mrConditions(query, scope);
    const count = async (where: SQL | undefined, conditions: (SQL | undefined)[]) => (await ctx.tx.select(tabCountColumns(conditions)).from(mr)
      .innerJoin(documents, eq(documents.id, mr.id)).where(where))[0];
    const { tabs } = LIST_TABS.mr;
    const buttons = await count(and(common, tabOf(query.reviewStatus)), tabs.map((t) => statusOf(t)));
    const review = tabCountsOf(await count(and(common, statusOf(query.status)), [...REVIEW_TABS_COUNTED, 'all'].map((t) => tabOf(t))), [...REVIEW_TABS_COUNTED, 'all']);
    const { all, ...byTab } = review.byStatus;
    return { ...tabCountsOf(buttons, tabs), reviewTabs: { total: all, byTab } };
  }

  /** The MR list's conditions but its status and review tab, and how each status word and review tab reads */
  private mrConditions(query: MrListQuery, scope: ReportScope) {
    const mr = materialRequisitions;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const jobNo = sql<string | null>`(select jd.number from documents jd where jd.id = ${mr.jobDocId})`;
    // A rejected line the requester has not accepted yet: the MR is under Rejected ("Partly rejected") until then
    const rejectedOpen = sql`exists (select 1 from mr_lines l where l.mr_id = ${mr.id} and l.decision = 'rejected' and l.rejection_accepted_at is null)`;
    const status = documents.status;
    // The Review queue (the current app's REVIEW_SCOPES): pending: nothing decided yet; in process: some lines decided,
    // or approved with a line held or a rejection the requester has not accepted; approved: every line done; rejected;
    // ended: closed, or cancelled once submitted
    const decided = sql`exists (select 1 from mr_lines l where l.mr_id = ${mr.id} and l.decision <> 'pending')`;
    const unfinished = sql`exists (select 1 from mr_lines l where l.mr_id = ${mr.id} and (l.decision in ('held', 'pending') or (l.decision = 'rejected' and l.rejection_accepted_at is null)))`;
    const waitingReview = inArray(status, ['pending_approval', 'under_review']);
    const approvedOnce = inArray(status, ['approved', 'fulfilled']);
    const review: Record<string, SQL | undefined> = {
      pending: and(waitingReview, not(decided)),
      in_process: or(and(waitingReview, decided), and(approvedOnce, unfinished)),
      approved: and(approvedOnce, not(unfinished)),
      rejected: eq(status, 'rejected'),
      ended: or(eq(status, 'closed'), and(eq(status, 'cancelled'), sql`${mr.submittedAt} is not null`)),
    };
    review.all = or(...Object.values(review));
    const views = {
      submitted: and(inArray(status, ['pending_approval', 'under_review']), not(rejectedOpen)),
      approved: and(eq(status, 'approved'), not(rejectedOpen)),
      fulfilled: and(eq(status, 'fulfilled'), not(rejectedOpen)),
      rejected: or(eq(status, 'rejected'), and(rejectedOpen, notInArray(status, ['closed', 'cancelled']))),
    };
    const common = and(
      inScope(scope, mr.companyId, mr.plantId),
      // deleted=exclude: drafts deleted (their deletion flag) left out, as the current screens' lists (compat)
      query.deleted === 'exclude' ? sql`${mr.deletedAt} is null` : undefined,
      oneOf(mr.mrType, codesOf(query.mrType, MR_TYPES, 'The MR type')),
      oneOf(mr.jobDocId, idsOf(query.jobDocId ?? query.jobCardId, 'Job Card')),
      oneOf(mr.departmentId, idsOf(query.departmentId, 'department')),
      oneOf(mr.urgency, codesOf(query.urgency, URGENCIES, 'The urgency')),
      oneOf(mr.plantId, idsOf(query.plantId, 'plant')),
      oneOf(mr.companyId, idsOf(query.companyId, 'company')),
      itemIds.length ? sql`exists (select 1 from mr_lines l where l.mr_id = ${mr.id} and l.item_id in ${itemIds})` : undefined,
      onLocalDays(mr.createdAt, mr.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(mr.remarks, like(q)), ilike(mr.purpose, like(q)), sql`${jobNo} ilike ${like(q)}`,
        sql`exists (select 1 from mr_lines l join items i on i.id = l.item_id where l.mr_id = ${mr.id} and i.name ilike ${like(q)})`) : undefined,
    );
    return {
      common, jobNo, rejectedOpen, status,
      statusOf: (value: unknown) => statusWhere(status, statusesOf(value, MR_STATUS_WORDS), views),
      tabOf: (value: unknown) => {
        const tabs = codesOf(value, MR_REVIEW_TABS, 'The review tab');
        return tabs.length ? or(...tabs.map((tab) => review[tab])) : undefined;
      },
    };
  }

  /** RFQs: made on, status (the RFQ list's buttons: awaiting quotes, quotes in …), supplier asked, item, item type, MR, plant */
  async rfqs(ctx: Ctx, query: RfqListQuery, scope: ReportScope, paging: Paging) {
    const r = rfqs;
    const { common, statusOf, status, mrNumbers } = this.rfqConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: r.id, number: documents.number, status, companyId: r.companyId, plantId: r.plantId, plantName: plants.name, mrNumbers,
      itemTypes: sql<string[]>`array(select distinct i.item_type from rfq_lines l join items i on i.id = l.item_id where l.rfq_id = ${r.id} order by 1)`,
      items: sql<number>`(select count(*)::int from rfq_lines l where l.rfq_id = ${r.id})`,
      suppliers: sql<number>`(select count(*)::int from rfq_suppliers s where s.rfq_id = ${r.id} and s.status = 'invited')`,
      quotes: sql<number>`(select count(*)::int from rfq_suppliers s where s.rfq_id = ${r.id} and s.status = 'invited' and s.response = 'quoted')`,
      // Quoted or declined: with the quotes, the RFQ's words in the export (Partially Received / All Received)
      responses: sql<number>`(select count(*)::int from rfq_suppliers s where s.rfq_id = ${r.id} and s.status = 'invited' and s.response in ('quoted', 'declined'))`,
      quoteDeadline: r.quoteDeadline, paymentTerms: r.paymentTerms,
      reviewNumber: sql<string | null>`(select qd.number from quotation_reviews qr join documents qd on qd.id = qr.id where qr.rfq_id = ${r.id} and qd.status <> 'cancelled' order by qr.created_at desc limit 1)`,
      sentAt: r.sentAt, createdAt: r.createdAt, createdOn: localDayOf(r.createdAt, r.companyId),
    }).from(r).innerJoin(documents, eq(documents.id, r.id)).innerJoin(plants, eq(plants.id, r.plantId)).where(where)
      .orderBy(desc(r.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(r).innerJoin(documents, eq(documents.id, r.id)).where(where);
    return paged(rows.map((x) => ({ ...x, itemTypeLabels: x.itemTypes.map((t) => ITEM_TYPES[t as keyof typeof ITEM_TYPES]?.label ?? t) })), n, paging);
  }

  /** The RFQ list's counts per button, as the list gives each */
  async rfqCounts(ctx: Ctx, query: RfqListQuery, scope: ReportScope): Promise<TabCounts> {
    const { common, statusOf } = this.rfqConditions(query, scope);
    const { tabs, views } = LIST_TABS.rfq;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(rfqs).innerJoin(documents, eq(documents.id, rfqs.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The RFQ list's conditions but its status, and how each status word reads */
  private rfqConditions(query: RfqListQuery, scope: ReportScope) {
    const r = rfqs;
    const q = searchOf(query.q);
    const supplierIds = idsOf(query.supplierId, 'supplier');
    const itemIds = idsOf(query.itemId, 'item');
    const mrIds = idsOf(query.mrId, 'MR');
    const itemTypes = codesOf(query.itemType, Object.keys(ITEM_TYPES), 'The item type');
    // A supplier still asked who has not answered (quoted or declined)
    const waiting = sql`exists (select 1 from rfq_suppliers s where s.rfq_id = ${r.id} and s.status = 'invited' and s.response = 'pending')`;
    const status = documents.status;
    const mrNumbers = sql<string[]>`array(select distinct md.number from rfq_lines l join mr_lines ml on ml.id = l.mr_line_id join documents md on md.id = ml.mr_id where l.rfq_id = ${r.id} order by 1)`;
    const views = { awaiting: and(eq(status, 'sent'), waiting), quotes_in: and(eq(status, 'sent'), not(waiting)) };
    const common = and(
      inScope(scope, r.companyId, r.plantId),
      // deleted=exclude: drafts deleted (their deletion flag) left out, as the current screens' lists (compat, S5c)
      query.deleted === 'exclude' ? sql`${r.deletedAt} is null` : undefined,
      supplierIds.length ? sql`exists (select 1 from rfq_suppliers s where s.rfq_id = ${r.id} and s.supplier_id in ${supplierIds})` : undefined,
      itemIds.length ? sql`exists (select 1 from rfq_lines l where l.rfq_id = ${r.id} and l.item_id in ${itemIds})` : undefined,
      mrIds.length ? sql`exists (select 1 from rfq_lines l join mr_lines ml on ml.id = l.mr_line_id where l.rfq_id = ${r.id} and ml.mr_id in ${mrIds})` : undefined,
      itemTypes.length ? sql`exists (select 1 from rfq_lines l join items i on i.id = l.item_id where l.rfq_id = ${r.id} and i.item_type in ${itemTypes})` : undefined,
      oneOf(r.plantId, idsOf(query.plantId, 'plant')),
      oneOf(r.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(r.createdAt, r.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(r.remarks, like(q)), sql`array_to_string(${mrNumbers}, ' ') ilike ${like(q)}`,
        sql`exists (select 1 from rfq_suppliers s join suppliers sp on sp.id = s.supplier_id where s.rfq_id = ${r.id} and sp.name ilike ${like(q)})`,
        sql`exists (select 1 from rfq_lines l join items i on i.id = l.item_id where l.rfq_id = ${r.id} and i.name ilike ${like(q)})`) : undefined,
    );
    return { common, status, mrNumbers, statusOf: (value: unknown) => statusWhere(status, statusesOf(value, RFQ_STATUS_WORDS), views) };
  }

  /** Quotation reviews (CS): sent on, status (pending review, supplier selected, sent for PO, sent back, cancelled), RFQ, supplier chosen, MR, plant */
  async reviews(ctx: Ctx, query: ReviewListQuery, scope: ReportScope, paging: Paging) {
    const qr = quotationReviews;
    const { common, statusOf, status, chosen, rfqNo, mrNumbers } = this.reviewConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: qr.id, number: documents.number, status, stage: sql<string>`case when ${status} = 'pending' then (case when ${chosen} then 'supplier_selected' else 'pending_review' end) else ${status} end`,
      version: qr.version, companyId: qr.companyId, plantId: qr.plantId, rfqId: qr.rfqId, rfqNumber: rfqNo, mrNumbers,
      sentByName: sql<string | null>`(select u.name from users u where u.id = ${qr.sentBy})`, sentAt: qr.createdAt,
      suppliers: sql<number>`coalesce(jsonb_array_length(${qr.comparison}->'suppliers'), 0)`,
      lowestTotal: sql<number | null>`(select min((s->>'totalAmount')::float8) from jsonb_array_elements(${qr.comparison}->'suppliers') s)`,
      selectedSuppliers: sql<string[]>`array(select distinct sp.name from review_awards a join suppliers sp on sp.id = a.supplier_id where a.review_id = ${qr.id} order by 1)`,
      poNumbers: sql<string[]>`array(select coalesce(pd.number, 'Draft PO') from purchase_orders p join documents pd on pd.id = p.id where p.review_id = ${qr.id} order by p.created_at, pd.number)`,
      sentForPoAt: qr.sentForPoAt, createdOn: localDayOf(qr.createdAt, qr.companyId),
      // Every line some supplier quoted has its choice (as the review's own answer)
      selected: sql<boolean>`(${chosen} and not exists (select 1 from jsonb_array_elements(${qr.comparison}->'lines') x
        where jsonb_array_length(coalesce(x->'offers', '[]'::jsonb)) > 0 and not exists (select 1 from review_awards a where a.review_id = ${qr.id} and a.rfq_line_id = (x->>'rfqLineId')::uuid)))`,
    }).from(qr).innerJoin(documents, eq(documents.id, qr.id)).where(where).orderBy(desc(qr.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(qr).innerJoin(documents, eq(documents.id, qr.id)).where(where);
    return paged(rows, n, paging);
  }

  /** The quotation review list's counts per button, as the list gives each */
  async reviewCounts(ctx: Ctx, query: ReviewListQuery, scope: ReportScope): Promise<TabCounts> {
    const { common, statusOf } = this.reviewConditions(query, scope);
    const { tabs, views } = LIST_TABS.quotationReview;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(quotationReviews)
      .innerJoin(documents, eq(documents.id, quotationReviews.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The quotation review list's conditions but its status, and how each status word reads */
  private reviewConditions(query: ReviewListQuery, scope: ReportScope) {
    const qr = quotationReviews;
    const q = searchOf(query.q);
    const supplierIds = idsOf(query.supplierId, 'supplier');
    const mrIds = idsOf(query.mrId, 'MR');
    const chosen = sql`exists (select 1 from review_awards a where a.review_id = ${qr.id})`;
    const status = documents.status;
    const rfqNo = sql<string>`(select rd.number from documents rd where rd.id = ${qr.rfqId})`;
    const mrNumbers = sql<string[]>`array(select distinct md.number from rfq_lines l join mr_lines ml on ml.id = l.mr_line_id join documents md on md.id = ml.mr_id where l.rfq_id = ${qr.rfqId} order by 1)`;
    const views = { pending_review: and(eq(status, 'pending'), not(chosen)), selected: and(eq(status, 'pending'), chosen) };
    const common = and(
      inScope(scope, qr.companyId, qr.plantId),
      oneOf(qr.rfqId, idsOf(query.rfqId, 'RFQ')),
      supplierIds.length ? sql`exists (select 1 from review_awards a where a.review_id = ${qr.id} and a.supplier_id in ${supplierIds})` : undefined,
      mrIds.length ? sql`exists (select 1 from rfq_lines l join mr_lines ml on ml.id = l.mr_line_id where l.rfq_id = ${qr.rfqId} and ml.mr_id in ${mrIds})` : undefined,
      oneOf(qr.plantId, idsOf(query.plantId, 'plant')),
      oneOf(qr.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(qr.createdAt, qr.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${rfqNo} ilike ${like(q)}`, sql`array_to_string(${mrNumbers}, ' ') ilike ${like(q)}`) : undefined,
    );
    return { common, status, chosen, rfqNo, mrNumbers, statusOf: (value: unknown) => statusWhere(status, statusesOf(value, REVIEW_STATUS_WORDS), views) };
  }

  /**
   * Purchase orders: made on, status (the PO list's buttons: draft, sent, partly received, on hold, overdue, received,
   * cancelled; on hold only under On hold), supplier, item, MR, RFQ, review, how it was made, overdue, on hold, plant
   */
  async pos(ctx: Ctx, query: PoListQuery, scope: ReportScope, paging: Paging) {
    const po = purchaseOrders;
    const { common, statusOf, status, overdue, held, rfqNo, mrNumbers, supplierName } = this.poConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: po.id, number: documents.number, label: sql<string>`coalesce(${documents.number}, 'Draft PO')`, status, onHold: po.onHold,
      stage: sql<string>`case when ${held} then 'on_hold' else ${status} end`, companyId: po.companyId, plantId: po.plantId, plantName: plants.name,
      supplierId: po.supplierId, supplierName, supplierGstin: sql<string | null>`coalesce(${po.supplierSnapshot}->>'gstin', ${suppliers.gstin})`, mrNumbers,
      // The MRs it orders for, in the order of their numbers (S5c: the current list's materialRequisition with its id)
      mrIds: sql<string[]>`array(select ml.mr_id from po_lines l join mr_lines ml on ml.id = l.mr_line_id join documents md on md.id = ml.mr_id where l.po_id = ${po.id} group by ml.mr_id, md.number order by md.number)`,
      rfqId: po.rfqId, rfqNumber: rfqNo,
      source: po.source, items: sql<number>`(select count(*)::int from po_lines l where l.po_id = ${po.id})`, totalAmount: num(sql`${po.totalAmount}`), deliveryDate: po.deliveryDate,
      overdue: sql<boolean>`coalesce(${overdue}, false)`, modeOfTransport: po.modeOfTransport, sentAt: po.sentAt, createdAt: po.createdAt, createdOn: localDayOf(po.createdAt, po.companyId),
    }).from(po).innerJoin(documents, eq(documents.id, po.id)).innerJoin(suppliers, eq(suppliers.id, po.supplierId)).innerJoin(plants, eq(plants.id, po.plantId)).where(where)
      .orderBy(desc(po.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(po).innerJoin(documents, eq(documents.id, po.id)).innerJoin(suppliers, eq(suppliers.id, po.supplierId)).where(where);
    return paged(rows.map((x) => ({ ...x, rfqOrSource: x.rfqNumber ?? PO_SOURCE_SHORT[x.source] ?? 'No RFQ' })), n, paging);
  }

  /** The PO list's counts per button (on hold apart, as the list), and overdue across them */
  async poCounts(ctx: Ctx, query: PoListQuery, scope: ReportScope): Promise<TabCounts> {
    const po = purchaseOrders;
    const { common, statusOf } = this.poConditions(query, scope);
    const { tabs, views } = LIST_TABS.po;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(po).innerJoin(documents, eq(documents.id, po.id))
      .innerJoin(suppliers, eq(suppliers.id, po.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The PO list's conditions but its status, and how each status word reads */
  private poConditions(query: PoListQuery, scope: ReportScope) {
    const po = purchaseOrders;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const mrIds = idsOf(query.mrId, 'MR');
    const status = documents.status;
    const today = sql`(now() at time zone (select c.time_zone from companies c where c.id = ${po.companyId}))::date`;
    // The delivery date passed and goods are still due (the current app's ?overdue=true)
    const overdue = and(inArray(status, ['sent', 'partially_received']), sql`${po.deliveryDate} < ${today}`) as SQL;
    const held = and(eq(po.onHold, true), notInArray(status, ['cancelled', 'received', 'closed'])) as SQL;
    const rfqNo = sql<string | null>`(select rd.number from documents rd where rd.id = ${po.rfqId})`;
    const mrNumbers = sql<string[]>`array(select distinct md.number from po_lines l join mr_lines ml on ml.id = l.mr_line_id join documents md on md.id = ml.mr_id where l.po_id = ${po.id} order by 1)`;
    const supplierName = sql<string>`coalesce(${po.supplierSnapshot}->>'name', ${suppliers.name})`;
    const overdueFlag = flagOf(query.overdue, 'Overdue');
    const holdFlag = flagOf(query.onHold, 'On hold');
    const views = {
      draft: and(eq(status, 'draft'), not(held)), sent: and(eq(status, 'sent'), not(held)), partly_received: and(eq(status, 'partially_received'), not(held)),
      on_hold: held, overdue, received: inArray(status, ['received', 'closed']),
    };
    const common = and(
      inScope(scope, po.companyId, po.plantId),
      // deleted=exclude: drafts deleted (their deletion flag) left out, as the current screens' lists (compat)
      query.deleted === 'exclude' ? sql`${po.deletedAt} is null` : undefined,
      oneOf(po.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(po.rfqId, idsOf(query.rfqId, 'RFQ')),
      oneOf(po.reviewId, idsOf(query.reviewId, 'quotation review')),
      oneOf(po.source, codesOf(query.source, PO_SOURCES, 'How the PO was made (source)')),
      itemIds.length ? sql`exists (select 1 from po_lines l where l.po_id = ${po.id} and l.item_id in ${itemIds})` : undefined,
      mrIds.length ? sql`exists (select 1 from po_lines l join mr_lines ml on ml.id = l.mr_line_id where l.po_id = ${po.id} and ml.mr_id in ${mrIds})` : undefined,
      overdueFlag === undefined ? undefined : overdueFlag ? overdue : not(overdue),
      holdFlag === undefined ? undefined : holdFlag ? held : not(held),
      oneOf(po.plantId, idsOf(query.plantId, 'plant')),
      oneOf(po.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(po.createdAt, po.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${supplierName} ilike ${like(q)}`, ilike(po.remarks, like(q)), sql`${rfqNo} ilike ${like(q)}`,
        sql`array_to_string(${mrNumbers}, ' ') ilike ${like(q)}`, sql`exists (select 1 from po_lines l join items i on i.id = l.item_id where l.po_id = ${po.id} and i.name ilike ${like(q)})`) : undefined,
    );
    return { common, status, overdue, held, rfqNo, mrNumbers, supplierName, statusOf: (value: unknown) => statusWhere(status, statusesOf(value, PO_STATUS_WORDS), views) };
  }

  /**
   * GRNs (the GRN and Quality Check lists): receipt date, status (the lists' buttons: draft, sent to QC / pending QC,
   * QC done / posted, retest, cancelled), inQc (only GRNs sent to QC: the Quality Check list), supplier, PO, item,
   * store location, plant
   */
  async grns(ctx: Ctx, query: GrnListQuery, scope: ReportScope, paging: Paging) {
    const g = grns;
    const { common, statusOf, status, poNo, retest } = this.grnConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: g.id, number: documents.number, status, companyId: g.companyId, plantId: g.plantId, plantName: plants.name, poId: g.poId, poNumber: poNo, supplierId: g.supplierId,
      supplierName: suppliers.name, receiptDate: g.receiptDate, items: sql<number>`(select count(*)::int from grn_lines l where l.grn_id = ${g.id})`,
      storageLocationId: g.storageLocationId, storageLocationName: storageLocations.name, challanNo: g.challanNo, challanDate: g.challanDate, vehicleNo: g.vehicleNo,
      sentToQcAt: g.sentToQcAt, returnNumber: sql<string | null>`(select rd.number from purchase_returns pr join documents rd on rd.id = pr.id where pr.grn_id = ${g.id})`,
      retestPending: sql<boolean>`${retest}`, createdAt: g.createdAt,
    }).from(g).innerJoin(documents, eq(documents.id, g.id)).innerJoin(suppliers, eq(suppliers.id, g.supplierId)).innerJoin(plants, eq(plants.id, g.plantId))
      .innerJoin(storageLocations, eq(storageLocations.id, g.storageLocationId)).where(where)
      .orderBy(desc(g.receiptDate), desc(g.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(g).innerJoin(documents, eq(documents.id, g.id)).innerJoin(suppliers, eq(suppliers.id, g.supplierId)).where(where);
    return paged(rows, n, paging);
  }

  /** The GRN (and Quality Check: inQc=true) list's counts per button, and the retests across them */
  async grnCounts(ctx: Ctx, query: GrnListQuery, scope: ReportScope): Promise<TabCounts> {
    const g = grns;
    const { common, statusOf } = this.grnConditions(query, scope);
    const { tabs, views } = LIST_TABS.grn;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(g).innerJoin(documents, eq(documents.id, g.id))
      .innerJoin(suppliers, eq(suppliers.id, g.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The GRN list's conditions but its status, and how each status word reads */
  private grnConditions(query: GrnListQuery, scope: ReportScope) {
    const g = grns;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const status = documents.status;
    const poNo = sql<string | null>`(select pd.number from documents pd where pd.id = ${g.poId})`;
    // Rejected goods the manager sent back for a retest (Material Review), not yet retested
    const retest = sql`exists (select 1 from purchase_returns pr join purchase_return_lines prl on prl.return_id = pr.id where pr.grn_id = ${g.id} and prl.retest_stock > 0)`;
    const inQc = flagOf(query.inQc, 'In QC');
    // Ready to post (the Quality Check list's Not posted): the QC recorded, its stock posting waiting for grn_post
    const views = { retest: and(eq(status, 'qc_done'), retest), ready: sql`${status} in ('qc_passed', 'qc_failed')` };
    const common = and(
      inScope(scope, g.companyId, g.plantId),
      inQc === undefined ? undefined : inQc ? sql`${g.sentToQcAt} is not null` : sql`${g.sentToQcAt} is null`,
      oneOf(g.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(g.poId, idsOf(query.poId, 'PO')),
      oneOf(g.storageLocationId, idsOf(query.storageLocationId, 'storage location')),
      itemIds.length ? sql`exists (select 1 from grn_lines l where l.grn_id = ${g.id} and l.item_id in ${itemIds})` : undefined,
      oneOf(g.plantId, idsOf(query.plantId, 'plant')),
      oneOf(g.companyId, idsOf(query.companyId, 'company')),
      onDates(g.receiptDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${poNo} ilike ${like(q)}`, ilike(suppliers.name, like(q)), ilike(g.challanNo, like(q)), ilike(g.vehicleNo, like(q)), ilike(g.remarks, like(q))) : undefined,
    );
    return { common, status, poNo, retest, statusOf: (value: unknown) => statusWhere(status, statusesOf(value, GRN_STATUS_WORDS), views) };
  }

  /** Purchase returns: made on, status (not sent, sent, replacement expected, debit note raised, closed), supplier, GRN, PO, item, decision, plant */
  async returns(ctx: Ctx, query: ReturnListQuery, scope: ReportScope, paging: Paging) {
    const pr = purchaseReturns;
    const { common, statusOf, grnNo, poNo, dnNo } = this.returnConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: pr.id, number: documents.number, status: documents.status, companyId: pr.companyId, plantId: pr.plantId, grnId: pr.grnId, grnNumber: grnNo, poId: pr.poId, poNumber: poNo,
      supplierId: pr.supplierId, supplierName: suppliers.name, rejected: sql<number>`(select coalesce(sum(l.rejected_stock), 0)::float8 from purchase_return_lines l where l.return_id = ${pr.id})`,
      totalAmount: num(sql`${pr.totalAmount}`), decision: pr.decision, promisedDate: pr.promisedDate, debitNoteId: pr.debitNoteId, debitNoteNumber: dnNo, sentAt: pr.sentAt,
      closedAt: pr.closedAt, createdAt: pr.createdAt, createdOn: localDayOf(pr.createdAt, pr.companyId),
    }).from(pr).innerJoin(documents, eq(documents.id, pr.id)).innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(where)
      .orderBy(desc(pr.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(pr).innerJoin(documents, eq(documents.id, pr.id)).innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(where);
    return paged(rows, n, paging);
  }

  /** The purchase return list's counts per button, as the list gives each */
  async returnCounts(ctx: Ctx, query: ReturnListQuery, scope: ReportScope): Promise<TabCounts> {
    const pr = purchaseReturns;
    const { common, statusOf } = this.returnConditions(query, scope);
    const { tabs, views } = LIST_TABS.purchaseReturn;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(pr).innerJoin(documents, eq(documents.id, pr.id))
      .innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The purchase return list's conditions but its status, and how each status word reads */
  private returnConditions(query: ReturnListQuery, scope: ReportScope) {
    const pr = purchaseReturns;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const grnNo = sql<string>`(select gd.number from documents gd where gd.id = ${pr.grnId})`;
    const poNo = sql<string | null>`(select pd.number from documents pd where pd.id = ${pr.poId})`;
    const dnNo = sql<string | null>`(select dd.number from documents dd where dd.id = ${pr.debitNoteId})`;
    const common = and(
      inScope(scope, pr.companyId, pr.plantId),
      oneOf(pr.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(pr.grnId, idsOf(query.grnId, 'GRN')),
      oneOf(pr.poId, idsOf(query.poId, 'PO')),
      oneOf(pr.decision, codesOf(query.decision, DECISIONS, 'The decision')),
      itemIds.length ? sql`exists (select 1 from purchase_return_lines l where l.return_id = ${pr.id} and l.item_id in ${itemIds})` : undefined,
      oneOf(pr.plantId, idsOf(query.plantId, 'plant')),
      oneOf(pr.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(pr.createdAt, pr.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${grnNo} ilike ${like(q)}`, sql`${poNo} ilike ${like(q)}`, ilike(suppliers.name, like(q)), sql`${dnNo} ilike ${like(q)}`) : undefined,
    );
    return { common, grnNo, poNo, dnNo, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value, RETURN_STATUS_WORDS)) };
  }

  /** Debit notes: raised on, status (unsettled, settled), supplier, purchase return, PO, plant */
  async debitNotes(ctx: Ctx, query: DebitNoteListQuery, scope: ReportScope, paging: Paging) {
    const dn = debitNotes;
    const { common, statusOf, returnNo, poNo, supplierName } = this.debitNoteConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: dn.id, number: documents.number, status: documents.status, companyId: dn.companyId, plantId: dn.plantId, returnId: dn.returnId, returnNumber: returnNo, poId: dn.poId, poNumber: poNo,
      supplierId: dn.supplierId, supplierName, totalAmount: num(sql`${dn.totalAmount}`), settledAmount: sql<number>`(case when ${dn.settledAt} is null then 0 else ${dn.totalAmount} end)::float8`,
      settledAt: dn.settledAt, settlementReference: dn.settlementReference, createdAt: dn.createdAt, createdOn: localDayOf(dn.createdAt, dn.companyId),
    }).from(dn).innerJoin(documents, eq(documents.id, dn.id)).innerJoin(suppliers, eq(suppliers.id, dn.supplierId)).where(where)
      .orderBy(desc(dn.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(dn).innerJoin(documents, eq(documents.id, dn.id)).innerJoin(suppliers, eq(suppliers.id, dn.supplierId)).where(where);
    return paged(rows, n, paging);
  }

  /** The debit note list's counts per button, as the list gives each */
  async debitNoteCounts(ctx: Ctx, query: DebitNoteListQuery, scope: ReportScope): Promise<TabCounts> {
    const dn = debitNotes;
    const { common, statusOf } = this.debitNoteConditions(query, scope);
    const { tabs, views } = LIST_TABS.debitNote;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(dn).innerJoin(documents, eq(documents.id, dn.id))
      .innerJoin(suppliers, eq(suppliers.id, dn.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The debit note list's conditions but its status, and how each status word reads */
  private debitNoteConditions(query: DebitNoteListQuery, scope: ReportScope) {
    const dn = debitNotes;
    const q = searchOf(query.q);
    const returnNo = sql<string>`(select rd.number from documents rd where rd.id = ${dn.returnId})`;
    const poNo = sql<string | null>`(select pd.number from documents pd where pd.id = ${dn.poId})`;
    const supplierName = sql<string>`coalesce(${dn.supplierSnapshot}->>'name', ${suppliers.name})`;
    const common = and(
      inScope(scope, dn.companyId, dn.plantId),
      oneOf(dn.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(dn.returnId, idsOf(query.returnId, 'purchase return')),
      oneOf(dn.poId, idsOf(query.poId, 'PO')),
      oneOf(dn.plantId, idsOf(query.plantId, 'plant')),
      oneOf(dn.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(dn.createdAt, dn.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${returnNo} ilike ${like(q)}`, sql`${poNo} ilike ${like(q)}`, sql`${supplierName} ilike ${like(q)}`, ilike(dn.settlementReference, like(q))) : undefined,
    );
    return { common, returnNo, poNo, supplierName, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value, DEBIT_NOTE_STATUS_WORDS)) };
  }

  /** Stock adjustments: posting date (the list's Adjustment Date), status, type, reason, item, location, stock count, plant */
  async adjustments(ctx: Ctx, query: AdjustmentListQuery, scope: ReportScope, paging: Paging) {
    const a = stockAdjustments;
    const { common, statusOf, countNo } = this.adjustmentConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: a.id, number: documents.number, status: documents.status, companyId: a.companyId, plantId: a.plantId, plantName: plants.name, adjustmentType: a.adjustmentType,
      reasonCode: a.reasonCode, reasonText: a.reasonText, items: sql<number>`(select count(*)::int from stock_adjustment_lines l where l.adjustment_id = ${a.id})`, postingDate: a.postingDate,
      countId: a.countId, countNumber: countNo, submittedValue: num(sql`${a.submittedValue}`), postedValue: num(sql`${a.postedValue}`), createdAt: a.createdAt,
    }).from(a).innerJoin(documents, eq(documents.id, a.id)).innerJoin(plants, eq(plants.id, a.plantId)).where(where)
      .orderBy(desc(a.postingDate), desc(a.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(a).innerJoin(documents, eq(documents.id, a.id)).where(where);
    return paged(rows.map((x) => ({ ...x, typeLabel: ADJUSTMENT_TYPES[x.adjustmentType] ?? x.adjustmentType, reasonLabel: ADJUSTMENT_REASONS[x.reasonCode] ?? x.reasonCode })), n, paging);
  }

  /** The stock adjustment list's counts per status, as the list gives each */
  async adjustmentCounts(ctx: Ctx, query: AdjustmentListQuery, scope: ReportScope): Promise<TabCounts> {
    const a = stockAdjustments;
    const { common, statusOf } = this.adjustmentConditions(query, scope);
    const { tabs, views } = LIST_TABS.stockAdjustment;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(a).innerJoin(documents, eq(documents.id, a.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The stock adjustment list's conditions but its status, and how each status word reads */
  private adjustmentConditions(query: AdjustmentListQuery, scope: ReportScope) {
    const a = stockAdjustments;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const locationIds = idsOf(query.storageLocationId, 'storage location');
    const countNo = sql<string | null>`(select cd.number from documents cd where cd.id = ${a.countId})`;
    const common = and(
      inScope(scope, a.companyId, a.plantId),
      oneOf(a.adjustmentType, codesOf(query.adjustmentType, Object.keys(ADJUSTMENT_TYPES), 'The adjustment type')),
      oneOf(a.reasonCode, codesOf(query.reasonCode, Object.keys(ADJUSTMENT_REASONS), 'The reason')),
      oneOf(a.countId, idsOf(query.countId, 'stock count')),
      itemIds.length ? sql`exists (select 1 from stock_adjustment_lines l where l.adjustment_id = ${a.id} and l.item_id in ${itemIds})` : undefined,
      locationIds.length ? sql`exists (select 1 from stock_adjustment_lines l where l.adjustment_id = ${a.id} and l.storage_location_id in ${locationIds})` : undefined,
      oneOf(a.plantId, idsOf(query.plantId, 'plant')),
      oneOf(a.companyId, idsOf(query.companyId, 'company')),
      onDates(a.postingDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(a.reasonText, like(q)), ilike(a.remarks, like(q)), sql`${countNo} ilike ${like(q)}`,
        sql`exists (select 1 from stock_adjustment_lines l join items i on i.id = l.item_id where l.adjustment_id = ${a.id} and i.name ilike ${like(q)})`) : undefined,
    );
    return { common, countNo, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value)) };
  }

  /** Stock counts (the current app's inventory audits): count date, status, type, plant */
  async counts(ctx: Ctx, query: CountListQuery, scope: ReportScope, paging: Paging) {
    const sc = stockCounts;
    const { common, statusOf } = this.countConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: sc.id, number: documents.number, status: documents.status, companyId: sc.companyId, plantId: sc.plantId, plantName: plants.name, title: sc.title, countType: sc.countType,
      countDate: sc.countDate, lines: sql<number>`(select count(*)::int from stock_count_lines l where l.count_id = ${sc.id})`,
      counted: sql<number>`(select count(*)::int from stock_count_lines l where l.count_id = ${sc.id} and (l.counted is not null or l.recounted is not null))`,
      adjustmentId: sc.adjustmentId, adjustmentNumber: sql<string | null>`(select ad.number from documents ad where ad.id = ${sc.adjustmentId})`, createdAt: sc.createdAt,
    }).from(sc).innerJoin(documents, eq(documents.id, sc.id)).innerJoin(plants, eq(plants.id, sc.plantId)).where(where)
      .orderBy(desc(sc.countDate), desc(sc.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(sc).innerJoin(documents, eq(documents.id, sc.id)).where(where);
    return paged(rows.map((x) => ({ ...x, typeLabel: COUNT_TYPES[x.countType] ?? x.countType })), n, paging);
  }

  /** The stock count list's counts per status, as the list gives each */
  async countCounts(ctx: Ctx, query: CountListQuery, scope: ReportScope): Promise<TabCounts> {
    const sc = stockCounts;
    const { common, statusOf } = this.countConditions(query, scope);
    const { tabs, views } = LIST_TABS.stockCount;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(sc).innerJoin(documents, eq(documents.id, sc.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The stock count list's conditions but its status, and how each status word reads */
  private countConditions(query: CountListQuery, scope: ReportScope) {
    const sc = stockCounts;
    const q = searchOf(query.q);
    const common = and(
      inScope(scope, sc.companyId, sc.plantId),
      oneOf(sc.countType, codesOf(query.countType, Object.keys(COUNT_TYPES), 'The count type')),
      oneOf(sc.plantId, idsOf(query.plantId, 'plant')),
      oneOf(sc.companyId, idsOf(query.companyId, 'company')),
      onDates(sc.countDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(sc.title, like(q)), ilike(sc.remarks, like(q))) : undefined,
    );
    return { common, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value, COUNT_STATUS_WORDS)) };
  }

  /**
   * The approved MR lines waiting to be bought (SAP: open purchase requisitions; the current RFQ list's "Waiting to
   * buy" rows, here one per MR line): MRs approved, lines approved and sent for RFQ by the approver, with something
   * still to buy that no open RFQ asks and no open PO orders (to RFQ, the MR line's own figure: a job line what stock
   * reserved for it and free stock do not cover, an advance or re-order line all it still needs less what was received
   * for it). The figures are worked out here as the MR's (MrService.figures, ReservationService): usable stock given to
   * the job lines in their order. `filters`: the list's own and the common ones (dates: the day the line was sent for
   * RFQ, in the company's time zone)
   */
  private waiting(query: WaitingListQuery, scope: ReportScope): SQL {
    const q = searchOf(query.q);
    const supplierIds = idsOf(query.supplierId, 'supplier');
    const jobNo = sql`(select jd.number from documents jd where jd.id = m.job_doc_id)`;
    const filters = and(
      sql`d.status = 'approved' and l.decision = 'approved' and l.sent_for_rfq_at is not null`,
      inScope(scope, sql`m.company_id`, sql`m.plant_id`),
      oneOf(sql`l.item_id`, idsOf(query.itemId, 'item')),
      oneOf(sql`i.item_type`, codesOf(query.itemType, Object.keys(ITEM_TYPES), 'The item type')),
      oneOf(sql`m.id`, idsOf(query.mrId, 'MR')),
      oneOf(sql`m.mr_type`, codesOf(query.mrType, MR_TYPES, 'The MR type')),
      oneOf(sql`m.job_doc_id`, idsOf(query.jobDocId ?? query.jobCardId, 'Job Card')),
      oneOf(sql`m.urgency`, codesOf(query.urgency, URGENCIES, 'The urgency')),
      oneOf(sql`m.department_id`, idsOf(query.departmentId, 'department')),
      oneOf(sql`m.plant_id`, idsOf(query.plantId, 'plant')),
      oneOf(sql`m.company_id`, idsOf(query.companyId, 'company')),
      onLocalDays(sql`l.sent_for_rfq_at`, sql`m.company_id`, dateRangeOf(query)),
      // Supplier history: the item bought from that supplier (a PO not cancelled) or quoted by it before, in the company
      supplierIds.length ? sql`(exists (select 1 from po_lines hpl join purchase_orders hp on hp.id = hpl.po_id join documents hpd on hpd.id = hp.id
          where hpl.item_id = l.item_id and hp.company_id = m.company_id and hp.supplier_id in ${supplierIds} and hpd.status <> 'cancelled' and hpl.status <> 'cancelled')
        or exists (select 1 from quote_lines hql join quotes hq on hq.id = hql.quote_id join rfq_lines hrl on hrl.id = hql.rfq_line_id join rfqs hr on hr.id = hrl.rfq_id
          where hrl.item_id = l.item_id and hr.company_id = m.company_id and hq.supplier_id in ${supplierIds} and hq.status <> 'removed'))` : undefined,
      q ? sql`(d.number ilike ${like(q)} or i.name ilike ${like(q)} or i.code ilike ${like(q)} or l.specification ilike ${like(q)} or ${jobNo} ilike ${like(q)})` : undefined,
    ) as SQL;
    const cover = (line: SQL) => sql`coalesce((select sum(case when c.decision = 'approved' then coalesce(c.approved_qty, c.quantity) else c.quantity end)
      from mr_lines c join material_requisitions cm on cm.id = c.mr_id join documents cd on cd.id = cm.id
      where c.parent_line_id = ${line} and cm.mr_type = 'reorder' and cd.status not in ('cancelled', 'rejected') and c.decision <> 'rejected'), 0)`;
    return sql`
      with cand as (
        select l.id as mr_line_id, l.mr_id, l.line_no, l.item_id, l.specification, l.quantity, l.approved_qty, l.issued_qty, l.sent_for_rfq_at, l.parent_line_id,
          m.company_id, m.plant_id, m.mr_type, m.required_by, m.urgency, m.department_id, m.job_doc_id, m.requested_by, d.number as mr_number,
          i.code as item_code, i.name as item_name, i.item_type, i.stock_uom as uom, ${jobNo} as job_number,
          greatest(0, coalesce(l.approved_qty, l.quantity) - l.issued_qty - ${cover(sql`l.id`)}) as to_issue
        from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join items i on i.id = l.item_id
        where ${filters}
      ),
      keys as (select distinct item_id, plant_id from cand),
      onhand as (
        select b.item_id, b.plant_id, coalesce(sum(b.quantity), 0) as q
        from stock_balances b join keys k on k.item_id = b.item_id and k.plant_id = b.plant_id
        join storage_locations sl on sl.id = b.storage_location_id join companies c on c.id = b.company_id
        left join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
        left join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)
        where b.stock_type = 'unrestricted' and sl.kind in ${USABLE_KINDS}
          and (r.id is null or (r.status = 'usable' and (r.expiry_date is null or r.expiry_date >= (now() at time zone c.time_zone)::date)))
        group by b.item_id, b.plant_id
      ),
      demand as (
        select l.id as line_id, l.item_id, m.plant_id, m.required_by, l.decided_at, m.id as mr_id, l.line_no,
          greatest(0, (case when l.decision = 'approved' then coalesce(l.approved_qty, l.quantity) else l.quantity end) - l.issued_qty - ${cover(sql`l.id`)}) as q
        from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
        join keys k on k.item_id = l.item_id and k.plant_id = m.plant_id
        where m.mr_type in ('job', 'supplementary') and d.status in ('pending_approval', 'under_review', 'approved') and l.decision = 'approved'
      ),
      alloc as (
        select line_id, q, coalesce(sum(q) over (partition by item_id, plant_id order by required_by nulls last, decided_at, mr_id, line_no rows between unbounded preceding and 1 preceding), 0) as before
        from demand
      ),
      totals as (select item_id, plant_id, sum(q) as q from demand group by item_id, plant_id),
      fig as (
        select c.*, coalesce(oh.q, 0) as on_hand,
          case when c.mr_type in ('job', 'supplementary') then least(coalesce(a.q, 0), greatest(0, coalesce(oh.q, 0) - coalesce(a.before, 0))) else 0 end as reserved,
          greatest(0, coalesce(oh.q, 0) - coalesce(t.q, 0)) as free,
          coalesce((select sum(rl.quantity) from rfq_lines rl join documents rd on rd.id = rl.rfq_id where rl.mr_line_id = c.mr_line_id and rd.status in ${OPEN_RFQ}), 0) + ${heldByReviewsSql(sql`c.mr_line_id`)} as in_rfq,
          coalesce((select sum(greatest(0, pl.quantity_stock - pl.received_stock - pl.closed_short_stock)) from po_lines pl join documents pd on pd.id = pl.po_id
            where pl.mr_line_id = c.mr_line_id and pd.status in ${OPEN_PO} and pl.status not in ('cancelled', 'closed_short')), 0) as on_order,
          coalesce((select sum(pl.received_stock) from po_lines pl join documents pd on pd.id = pl.po_id where pl.mr_line_id = c.mr_line_id and pd.status <> 'cancelled' and pl.status <> 'cancelled'), 0) as received
        from cand c left join onhand oh on oh.item_id = c.item_id and oh.plant_id = c.plant_id left join alloc a on a.line_id = c.mr_line_id
        left join totals t on t.item_id = c.item_id and t.plant_id = c.plant_id
      ),
      w as (
        select f.*,
          case when f.mr_type in ('job', 'supplementary') then greatest(0, greatest(0, f.to_issue - f.reserved - f.free) - f.in_rfq - f.on_order)
            else greatest(0, f.to_issue - f.in_rfq - f.on_order - f.received) end as to_buy,
          case when f.urgency = 'critical' then 0 when f.urgency = 'high' then 1 else 2 end as urgency_rank
        from fig f
      )`;
  }

  /**
   * The "Waiting to buy" list (see waiting): one row per MR line, most urgent first (critical, high, normal), then by
   * the date it is needed (none last), then the longest waiting; its figures (stock units), the MR's department and
   * urgency, the job, and where the item was last bought (supplier, PO, rate). Filters: item, item type, supplier
   * history (supplierId: the item bought from or quoted by that supplier before), MR, MR type, job, urgency,
   * department, plant, company, dates (sent for RFQ on), q (MR number, item name or code, specification, job number)
   */
  async waitingToBuy(ctx: Ctx, query: WaitingListQuery, scope: ReportScope, paging: Paging) {
    const base = this.waiting(query, scope);
    const res = await ctx.tx.execute<Record<string, unknown>>(sql`${base}
      select w.*, p.name as plant_name, dp.name as department_name, (select u.name from users u where u.id = w.requested_by) as requested_by_name,
        ((w.sent_for_rfq_at at time zone (select c.time_zone from companies c where c.id = w.company_id))::date)::text as waiting_since,
        (select pd.number from mr_lines pl0 join documents pd on pd.id = pl0.mr_id where pl0.id = w.parent_line_id) as reorder_of,
        lp.supplier_id as last_supplier_id, lp.supplier_name as last_supplier_name, lp.po_number as last_po_number, lp.rate as last_rate, lp.uom as last_uom, (lp.at at time zone (select c.time_zone from companies c where c.id = w.company_id))::date::text as last_bought_on
      from w join plants p on p.id = w.plant_id left join departments dp on dp.id = w.department_id
      left join lateral (
        select hp.supplier_id, coalesce(hp.supplier_snapshot->>'name', sp.name) as supplier_name, hpd.number as po_number, hpl.rate, hpl.uom, coalesce(hp.sent_at, hp.created_at) as at
        from po_lines hpl join purchase_orders hp on hp.id = hpl.po_id join documents hpd on hpd.id = hp.id join suppliers sp on sp.id = hp.supplier_id
        where hpl.item_id = w.item_id and hp.company_id = w.company_id and hpd.status not in ('draft', 'cancelled') and hpl.status <> 'cancelled'
        order by coalesce(hp.sent_at, hp.created_at) desc, hpd.number desc limit 1
      ) lp on true
      where w.to_buy > 0
      order by w.urgency_rank, w.required_by nulls last, w.sent_for_rfq_at, w.mr_number, w.line_no
      limit ${paging.limit} offset ${paging.offset}`);
    const [{ n }] = (await ctx.tx.execute<{ n: number }>(sql`${base} select count(*)::int as n from w where w.to_buy > 0`)).rows;
    const num0 = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const rows = res.rows.map((r) => ({
      mrLineId: r.mr_line_id as string, mrId: r.mr_id as string, mrNumber: r.mr_number as string, mrType: r.mr_type as string, lineNo: r.line_no as number,
      companyId: r.company_id as string, plantId: r.plant_id as string, plantName: r.plant_name as string,
      itemId: r.item_id as string, itemCode: r.item_code as string, itemName: r.item_name as string, itemType: r.item_type as string,
      itemTypeLabel: ITEM_TYPES[r.item_type as keyof typeof ITEM_TYPES]?.label ?? (r.item_type as string), specification: r.specification as string, uom: r.uom as string,
      approvedQty: Number(r.approved_qty ?? r.quantity), stillToIssue: Number(r.to_issue), reserved: Number(r.reserved), free: Number(r.free), inRfq: Number(r.in_rfq),
      onOrder: Number(r.on_order), received: Number(r.received), toBuy: Number(r.to_buy),
      requiredBy: r.required_by as string | null, urgency: r.urgency as string, urgencyLabel: URGENCY_LABELS[r.urgency as keyof typeof URGENCY_LABELS] ?? (r.urgency as string),
      departmentId: r.department_id as string | null, departmentName: r.department_name as string | null, jobDocId: r.job_doc_id as string | null, jobNumber: r.job_number as string | null,
      reorderOf: r.reorder_of as string | null, requestedByName: r.requested_by_name as string | null, sentForRfqAt: r.sent_for_rfq_at, waitingSince: r.waiting_since as string,
      lastPurchase: r.last_supplier_id ? { supplierId: r.last_supplier_id as string, supplierName: r.last_supplier_name as string, poNumber: r.last_po_number as string, rate: num0(r.last_rate), uom: r.last_uom as string, on: r.last_bought_on as string } : null,
      lastSupplierName: (r.last_supplier_name as string | null) ?? null, lastRate: num0(r.last_rate),
    }));
    return paged(rows, n, paging);
  }

  /**
   * The "Waiting to buy" counts for the same filters (the RFQ page's button and badge): the lines, their MRs and items,
   * those needed before today (overdue), per urgency and per item type
   */
  async waitingToBuyCounts(ctx: Ctx, query: WaitingListQuery, scope: ReportScope) {
    const base = this.waiting(query, scope);
    const [row] = (await ctx.tx.execute<{ lines: number; mrs: number; items: number; overdue: number; critical: number; high: number; normal: number; types: Record<string, number> | null }>(sql`${base}
      select count(*)::int as lines, count(distinct mr_id)::int as mrs, count(distinct item_id)::int as items,
        count(*) filter (where required_by < (now() at time zone (select c.time_zone from companies c where c.id = w.company_id))::date)::int as overdue,
        count(*) filter (where urgency = 'critical')::int as critical, count(*) filter (where urgency = 'high')::int as high, count(*) filter (where urgency = 'normal')::int as normal,
        (select jsonb_object_agg(x.item_type, x.n) from (select item_type, count(*)::int as n from w where to_buy > 0 group by item_type) x) as types
      from w where to_buy > 0`)).rows;
    return {
      lines: row.lines, mrs: row.mrs, items: row.items, overdue: row.overdue, byUrgency: { critical: row.critical, high: row.high, normal: row.normal },
      byItemType: Object.fromEntries(Object.keys(ITEM_TYPES).map((t) => [t, row.types?.[t] ?? 0])),
    };
  }
}
