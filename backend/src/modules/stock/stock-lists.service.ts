import { Injectable } from '@nestjs/common';
import { MR_STATUS_WORDS as MR_ERP_WORDS } from './domain/mr-status-word';
import { reasonCodeSql, reasonLabelSql, reasonsOf } from '../masters/reason-views';
import { likeText } from '../../common/like';
import { and, desc, eq, ilike, inArray, not, notInArray, or, SQL, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import {
  codesOf, dateRangeOf, idsOf, ListFilterQuery, localDayOf, onDates, oneOf, onLocalDays, searchOf, STATUS_ALIASES, StatusAliases, statusesOf, statusWhere,
} from '../../common/list-filters';
import { tabCountColumns, TabCounts, tabCountsOf } from '../../common/list-counts';
import { paged, Paging } from '../../common/paging';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { Ctx } from '../../db/db.service';
import { documents, materialRequisitions, plants, stockAdjustments, stockCounts } from '../../db/schema';
import { ADJUSTMENT_TYPES, COUNT_TYPES, typeOfPurpose } from './domain/adjustment-rules';
import { MR_IN_REVIEW, MR_TYPES, URGENCIES, URGENCY_LABELS } from './domain/mr-rules';
import { MrJobHooks } from './mr-job-hooks';

/** What every list takes: the common filters, the plant or company, and its own ids */
type Base = ListFilterQuery & { plantId?: string; companyId?: string };

const like = (q: string) => likeText(q);
const total = sql<number>`count(*)::int`;
const num = (v: SQL) => sql<number>`(${v})::float8`;

export type MrListQuery = { allKinds?: boolean | string; kinds?: string } & Base & { deleted?: string; mrType?: string; itemId?: string; jobDocId?: string; jobCardId?: string; reviewStatus?: string; departmentId?: string; urgency?: string;
  /** ERPNext's status word (Pending, Partially Ordered, Ordered, Partially Received, Received, Issued …; one or several, comma-separated) */
  statusWord?: string };
export type AdjustmentListQuery = Base & { adjustmentType?: string; reasonCode?: string; itemId?: string; storageLocationId?: string; countId?: string };
export type CountListQuery = Base & { countType?: string };

/**
 * The current app's list buttons' words for each list's statuses (listConfigs.js), besides the report tabs' (deleted:
 * cancelled …) and the platform's own statuses. A word that is a condition of its own (an MR's Rejected, a PO's On
 * hold) is a view of the list, below
 */
export const MR_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, partially_fulfilled: 'approved' };
/** A stock count is completed (not the report tabs' complete) */
export const COUNT_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, complete: 'completed', completed: 'completed', done: 'completed' };
/** The current app's Review queue tabs (Inventory › Review, ?reviewStatus=), each MR in one of them; drafts never in it */
export const MR_REVIEW_TABS = ['pending', 'in_process', 'approved', 'rejected', 'ended', 'all'] as const;

/**
 * Each list's tabs for its counts (GET <list>/counts): the current app's list buttons (listConfigs.js), in the words
 * the list's status filter takes; each document under exactly one of them. The views cut across them
 */
export const STOCK_LIST_TABS = {
  mr: { tabs: ['draft', 'submitted', 'approved', 'fulfilled', 'rejected', 'closed', 'cancelled'], views: [] },
  stockAdjustment: { tabs: ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled'], views: [] },
  stockCount: { tabs: ['draft', 'in_progress', 'pending_review', 'completed', 'cancelled'], views: [] },
} as const satisfies Record<string, { tabs: readonly string[]; views: readonly string[] }>;
/** The MR Review queue's tabs counted (all: the queue's total) */
const REVIEW_TABS_COUNTED = MR_REVIEW_TABS.filter((t) => t !== 'all');

/** The MR counts: the list buttons, and the Review queue's tabs (its total: every MR in the queue) */
export type MrCounts = TabCounts & { reviewTabs: { total: number; byTab: Record<string, number> } };

/**
 * The stock documents' lists (the current app's MR list and Review queue, Stock Adjustment list and its inventory audits): read only, worked out in the database (one page and its count; nothing loaded to count), within the
 * companies and plants the caller may read that document in (`scope`, from the list's read right). Each takes the
 * common filters (fromDate / toDate, status: one or several, the current list buttons' words too, cancelled for
 * Cancelled Records; q; page / limit), the plant or company and its own ids; the same query gives the Excel export
 * (every row, the same order).
 */

/** An MR's ERPNext word (domain/mr-status-word.ts mrStatusWord) in SQL, for the lists that show and filter on it (alias: the material_requisitions row and its status) */
export const mrStatusWordSql = (r: { status: SQL | unknown; perOrdered: unknown; perReceived: unknown; perIssued: unknown }): SQL<string> => sql<string>`case
  when ${r.status} = 'draft' then 'Draft' when ${r.status} = 'pending_approval' then 'Pending Approval' when ${r.status} = 'under_review' then 'In Review'
  when ${r.status} = 'rejected' then 'Rejected' when ${r.status} = 'sent_back' then 'Sent Back' when ${r.status} = 'closed' then 'Stopped' when ${r.status} = 'cancelled' then 'Cancelled'
  when ${r.perIssued} >= 100 then 'Issued' when ${r.perIssued} > 0 then 'Partially Issued'
  when ${r.perOrdered} > 0 and ${r.perOrdered} < 100 then 'Partially Ordered'
  when ${r.perReceived} > 0 and ${r.perReceived} < 100 then 'Partially Received'
  when ${r.perReceived} >= 100 then 'Received' when ${r.perOrdered} >= 100 then 'Ordered' else 'Pending' end`;


@Injectable()
export class StockListsService {
  constructor(private readonly jobs: MrJobHooks) {}

  /**
   * Material requisitions: made on (fromDate / toDate), status (the MR list's buttons), reviewStatus (the Review
   * queue's tabs), type, item, job, the requesting department, the urgency (one or several: normal, high, critical),
   * plant
   */
  async mrs(ctx: Ctx, query: MrListQuery, scope: DataScope, paging: Paging) {
    const mr = materialRequisitions;
    const { common, statusOf, tabOf, jobNo, rejectedOpen, status } = this.mrConditions(query, scope);
    const where = and(common, tabOf(query.reviewStatus), statusOf(query.status));
    const rows = await ctx.tx.select({
      id: mr.id, number: documents.number, status, stage: sql<string>`case when ${status} not in ('rejected', 'closed', 'cancelled') and ${rejectedOpen} then 'partly_rejected' else ${status} end`,
      mrType: mr.mrType, companyId: mr.companyId, plantId: mr.plantId, plantName: plants.name, jobDocId: mr.jobDocId, jobNumber: jobNo,
      jobDocType: sql<string | null>`(select jd.doc_type from documents jd where jd.id = ${qualified(mr.jobDocId)})`, items: sql<number>`(select count(*)::int from mr_lines l where l.mr_id = ${qualified(mr.id)})`,
      purposeCategory: reasonCodeSql(mr.purposeReasonId), requiredBy: mr.requiredBy, remarks: mr.remarks, requestedByName: sql<string | null>`(select u.name from users u where u.id = ${qualified(mr.requestedBy)})`,
      departmentId: mr.departmentId, departmentName: sql<string | null>`(select dp.name from departments dp where dp.id = ${qualified(mr.departmentId)})`, urgency: mr.urgency,
      submittedAt: mr.submittedAt, createdAt: mr.createdAt, createdOn: localDayOf(mr.createdAt, mr.companyId),
      perOrdered: sql<number>`${mr.perOrdered}::float`, perReceived: sql<number>`${mr.perReceived}::float`, perIssued: sql<number>`${mr.perIssued}::float`,
      statusWord: mrStatusWordSql({ status, perOrdered: mr.perOrdered, perReceived: mr.perReceived, perIssued: mr.perIssued }),
    }).from(mr).innerJoin(documents, eq(documents.id, mr.id)).innerJoin(plants, eq(plants.id, mr.plantId)).where(where)
      .orderBy(desc(mr.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(mr).innerJoin(documents, eq(documents.id, mr.id)).where(where);
    // The job's SOBs and customers, from the job's own module (MrJobHooks: a Job Card's rows as it was made)
    const jobs = await this.jobs.describe(ctx, rows.flatMap((x) => (x.jobDocId && x.jobDocType ? [{ id: x.jobDocId, docType: x.jobDocType }] : [])));
    return paged(rows.map(({ jobDocType: _type, ...x }) => {
      const job = x.jobDocId ? jobs.get(x.jobDocId) : undefined;
      return { ...x, sobNumbers: job?.sobNumbers ?? [], customers: job?.customers ?? [], urgencyLabel: URGENCY_LABELS[x.urgency as keyof typeof URGENCY_LABELS] ?? x.urgency };
    }), n, paging);
  }

  /**
   * The MR list's counts: its buttons (the query's review tab kept), and the Review queue's tabs (the query's status
   * kept), each as the list gives it
   */
  async mrCounts(ctx: Ctx, query: MrListQuery, scope: DataScope): Promise<MrCounts> {
    const mr = materialRequisitions;
    const { common, statusOf, tabOf } = this.mrConditions(query, scope);
    const count = async (where: SQL | undefined, conditions: (SQL | undefined)[]) => (await ctx.tx.select(tabCountColumns(conditions)).from(mr)
      .innerJoin(documents, eq(documents.id, mr.id)).where(where))[0];
    const { tabs } = STOCK_LIST_TABS.mr;
    const buttons = await count(and(common, tabOf(query.reviewStatus)), tabs.map((t) => statusOf(t)));
    const review = tabCountsOf(await count(and(common, statusOf(query.status)), [...REVIEW_TABS_COUNTED, 'all'].map((t) => tabOf(t))), [...REVIEW_TABS_COUNTED, 'all']);
    const { all, ...byTab } = review.byStatus;
    return { ...tabCountsOf(buttons, tabs), reviewTabs: { total: all, byTab } };
  }

  /** The MR list's conditions but its status and review tab, and how each status word and review tab reads */
  private mrConditions(query: MrListQuery, scope: DataScope) {
    const mr = materialRequisitions;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    // The MR list is one list (owner 2026-11-11): every MR made directly and every Job Card's MR (its demand, made by the
    // Job Card's Create MR); purchase requisitions (kinds: prq) are a view of their own. Inventory › Review (kinds: review)
    // takes them all, item by item. Pickers that issue or order ask for every kind (allKinds)
    const kinds = query.allKinds ? undefined : inArray(documents.docType, query.kinds === 'review' ? ['MR', 'PRQ', 'JMD'] : query.kinds === 'prq' ? ['PRQ'] : ['MR', 'JMD']);
    const jobNo = sql<string | null>`(select jd.number from documents jd where jd.id = ${qualified(mr.jobDocId)})`;
    // A rejected line the requester has not accepted yet: the MR is under Rejected ("Partly rejected") until then
    const rejectedOpen = sql`exists (select 1 from mr_lines l where l.mr_id = ${qualified(mr.id)} and l.decision = 'rejected' and l.rejection_accepted_at is null)`;
    const status = documents.status;
    // The Review queue (the current app's REVIEW_SCOPES): pending: nothing decided yet; in process: some lines decided,
    // or approved with a line held or a rejection the requester has not accepted; approved: every line done; rejected;
    // ended: closed, or cancelled once submitted
    const decided = sql`exists (select 1 from mr_lines l where l.mr_id = ${qualified(mr.id)} and l.decision <> 'pending')`;
    // A Job Card's approved line its Job Card now asks more of (owner 2026-11-23: the MR stays approved, the extra waits)
    const unfinished = sql`exists (select 1 from mr_lines l where l.mr_id = ${qualified(mr.id)} and (l.decision in ('held', 'pending') or (l.decision = 'rejected' and l.rejection_accepted_at is null)
      or (${qualified(mr.systemDemand)} and l.decision = 'approved' and l.quantity > coalesce(l.approved_qty, 0) + 0.0005 and coalesce(l.decision_reason, '') not like 'Extra rejected:%' and coalesce(l.decision_reason, '') not like 'Approved less:%')))`;
    const waitingReview = inArray(status, MR_IN_REVIEW);
    const approvedOnce = inArray(status, ['approved', 'fulfilled']);
    const review: Record<string, SQL | undefined> = {
      pending: and(waitingReview, not(decided)),
      in_process: or(and(waitingReview, decided), and(approvedOnce, unfinished)),
      approved: and(approvedOnce, not(unfinished)),
      // A Job Card's MR sent back at its review waits under Rejected until its Job Card is corrected
      rejected: or(eq(status, 'rejected'), eq(status, 'sent_back')),
      ended: or(eq(status, 'closed'), and(eq(status, 'cancelled'), sql`${mr.submittedAt} is not null`)),
    };
    review.all = or(...Object.values(review));
    const views = {
      submitted: and(waitingReview, not(rejectedOpen)),
      approved: and(eq(status, 'approved'), not(rejectedOpen)),
      fulfilled: and(eq(status, 'fulfilled'), not(rejectedOpen)),
      rejected: or(eq(status, 'rejected'), and(rejectedOpen, notInArray(status, ['closed', 'cancelled']))),
    };
    const common = and(
      kinds,
      inScope(scope, mr.companyId, mr.plantId),
      // deleted=exclude: drafts deleted (their deletion flag) left out, as the current screens' lists (compat)
      query.deleted === 'exclude' ? sql`${mr.deletedAt} is null` : undefined,
      oneOf(mr.mrType, codesOf(query.mrType, MR_TYPES, 'The MR type')),
      oneOf(mr.jobDocId, idsOf(query.jobDocId ?? query.jobCardId, 'Job Card')),
      oneOf(mr.departmentId, idsOf(query.departmentId, 'department')),
      oneOf(mr.urgency, codesOf(query.urgency, URGENCIES, 'The urgency')),
      (() => {
        // Any letter case: "Partially Ordered", "partially ordered"
        const words = codesOf(query.statusWord, MR_ERP_WORDS.map((w) => w.toLowerCase()), 'The status');
        return words.length ? inArray(sql`lower(${mrStatusWordSql({ status: documents.status, perOrdered: mr.perOrdered, perReceived: mr.perReceived, perIssued: mr.perIssued })})`, words) : undefined;
      })(),
      oneOf(mr.plantId, idsOf(query.plantId, 'plant')),
      oneOf(mr.companyId, idsOf(query.companyId, 'company')),
      itemIds.length ? sql`exists (select 1 from mr_lines l where l.mr_id = ${qualified(mr.id)} and l.item_id in ${itemIds})` : undefined,
      onLocalDays(mr.createdAt, mr.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(mr.remarks, like(q)), ilike(mr.purpose, like(q)), sql`${jobNo} ilike ${like(q)}`,
        sql`exists (select 1 from mr_lines l join items i on i.id = l.item_id where l.mr_id = ${qualified(mr.id)} and i.name ilike ${like(q)})`) : undefined,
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

  /** Stock adjustments: posting date (the list's Adjustment Date), status, type, reason, item, location, stock count, plant */
  async adjustments(ctx: Ctx, query: AdjustmentListQuery, scope: DataScope, paging: Paging) {
    const a = stockAdjustments;
    const reasonList = await reasonsOf(ctx, 'stock_adjustment');
    const { common, statusOf, countNo } = this.adjustmentConditions(query, scope, reasonList.map((r) => r.code));
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: a.id, number: documents.number, status: documents.status, companyId: a.companyId, plantId: a.plantId, plantName: plants.name, purpose: a.purpose,
      reasonCode: reasonCodeSql(a.reasonId), reasonLabel: reasonLabelSql(a.reasonId), reasonText: a.reasonText, items: sql<number>`(select count(*)::int from stock_adjustment_lines l where l.adjustment_id = ${qualified(a.id)})`, postingDate: a.postingDate,
      countId: a.countId, countNumber: countNo, submittedValue: num(sql`${a.submittedValue}`), postedValue: num(sql`${a.postedValue}`), createdAt: a.createdAt,
    }).from(a).innerJoin(documents, eq(documents.id, a.id)).innerJoin(plants, eq(plants.id, a.plantId)).where(where)
      .orderBy(desc(a.postingDate), desc(a.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(a).innerJoin(documents, eq(documents.id, a.id)).where(where);
    return paged(rows.map((x) => { const adjustmentType = typeOfPurpose(x.purpose, !!x.countId); return { ...x, adjustmentType, typeLabel: ADJUSTMENT_TYPES[adjustmentType] ?? adjustmentType }; }), n, paging);
  }

  /** The stock adjustment list's counts per status, as the list gives each */
  async adjustmentCounts(ctx: Ctx, query: AdjustmentListQuery, scope: DataScope): Promise<TabCounts> {
    const a = stockAdjustments;
    const { common, statusOf } = this.adjustmentConditions(query, scope, (await reasonsOf(ctx, 'stock_adjustment')).map((r) => r.code));
    const { tabs, views } = STOCK_LIST_TABS.stockAdjustment;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(a).innerJoin(documents, eq(documents.id, a.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The stock adjustment list's conditions but its status, and how each status word reads */
  private adjustmentConditions(query: AdjustmentListQuery, scope: DataScope, reasonCodes: string[]) {
    const a = stockAdjustments;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const locationIds = idsOf(query.storageLocationId, 'storage location');
    const countNo = sql<string | null>`(select cd.number from documents cd where cd.id = ${qualified(a.countId)})`;
    const kinds = codesOf(query.adjustmentType, Object.keys(ADJUSTMENT_TYPES), 'The Stock Reconciliation\'s purpose');
    const kindOf = (t: string) => (t === 'opening' ? eq(a.purpose, 'opening_stock') : t === 'audit' ? sql`${a.countId} is not null` : and(eq(a.purpose, 'stock_reconciliation'), sql`${a.countId} is null`));
    const common = and(
      inScope(scope, a.companyId, a.plantId),
      // The kinds the screens name (ERPNext's purpose, and a stock count's): opening, correction, audit
      kinds.length ? or(...kinds.map(kindOf)) : undefined,
      oneOf(reasonCodeSql(a.reasonId), codesOf(query.reasonCode, reasonCodes, 'The reason')),
      oneOf(a.countId, idsOf(query.countId, 'stock count')),
      itemIds.length ? sql`exists (select 1 from stock_adjustment_lines l where l.adjustment_id = ${qualified(a.id)} and l.item_id in ${itemIds})` : undefined,
      locationIds.length ? sql`exists (select 1 from stock_adjustment_lines l where l.adjustment_id = ${qualified(a.id)} and l.storage_location_id in ${locationIds})` : undefined,
      oneOf(a.plantId, idsOf(query.plantId, 'plant')),
      oneOf(a.companyId, idsOf(query.companyId, 'company')),
      onDates(a.postingDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), ilike(a.reasonText, like(q)), ilike(a.remarks, like(q)), sql`${countNo} ilike ${like(q)}`,
        sql`exists (select 1 from stock_adjustment_lines l join items i on i.id = l.item_id where l.adjustment_id = ${qualified(a.id)} and i.name ilike ${like(q)})`) : undefined,
    );
    return { common, countNo, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value)) };
  }

  /** Stock counts (the current app's inventory audits): count date, status, type, plant */
  async counts(ctx: Ctx, query: CountListQuery, scope: DataScope, paging: Paging) {
    const sc = stockCounts;
    const { common, statusOf } = this.countConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: sc.id, number: documents.number, status: documents.status, companyId: sc.companyId, plantId: sc.plantId, plantName: plants.name, title: sc.title, countType: sc.countType,
      countDate: sc.countDate, lines: sql<number>`(select count(*)::int from stock_count_lines l where l.count_id = ${qualified(sc.id)})`,
      counted: sql<number>`(select count(*)::int from stock_count_lines l where l.count_id = ${qualified(sc.id)} and (l.counted is not null or l.recounted is not null))`,
      adjustmentId: sc.adjustmentId, adjustmentNumber: sql<string | null>`(select ad.number from documents ad where ad.id = ${qualified(sc.adjustmentId)})`, createdAt: sc.createdAt,
    }).from(sc).innerJoin(documents, eq(documents.id, sc.id)).innerJoin(plants, eq(plants.id, sc.plantId)).where(where)
      .orderBy(desc(sc.countDate), desc(sc.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(sc).innerJoin(documents, eq(documents.id, sc.id)).where(where);
    return paged(rows.map((x) => ({ ...x, typeLabel: COUNT_TYPES[x.countType] ?? x.countType })), n, paging);
  }

  /** The stock count list's counts per status, as the list gives each */
  async countCounts(ctx: Ctx, query: CountListQuery, scope: DataScope): Promise<TabCounts> {
    const sc = stockCounts;
    const { common, statusOf } = this.countConditions(query, scope);
    const { tabs, views } = STOCK_LIST_TABS.stockCount;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(sc).innerJoin(documents, eq(documents.id, sc.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The stock count list's conditions but its status, and how each status word reads */
  private countConditions(query: CountListQuery, scope: DataScope) {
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
}
