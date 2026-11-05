import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, desc, eq, ilike, inArray, not, notInArray, or, SQL, sql } from 'drizzle-orm';
import {
  codesOf, dateRangeOf, flagOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, searchOf, STATUS_ALIASES, StatusAliases, statusesOf, statusWhere,
} from '../../common/list-filters';
import { tabCountColumns, TabCounts, tabCountsOf } from '../../common/list-counts';
import { paged, Paging } from '../../common/paging';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { Ctx } from '../../db/db.service';
import { documents, plants, purchaseOrders, quotationReviews, rfqs, suppliers } from '../../db/schema';
import { ITEM_TYPES, PURCHASED_ITEM_TYPES } from '../masters/domain/item-types';
import { MR_TYPES, URGENCIES, URGENCY_LABELS } from '../stock/domain/mr-rules';
import { USABLE_KINDS } from '../stock/reservation.service';
import { heldByReviewsSql, OPEN_PO, OPEN_RFQ } from './procurement-quantities.service';

/** What every list takes: the common filters, the plant or company, and its own ids */
type Base = ListFilterQuery & { plantId?: string; companyId?: string };

const like = (q: string) => likeText(q);
const total = sql<number>`count(*)::int`;
const num = (v: SQL) => sql<number>`(${v})::float8`;

export type RfqListQuery = Base & { deleted?: string; supplierId?: string; itemId?: string; itemType?: string; mrId?: string };
export type ReviewListQuery = Base & { rfqId?: string; supplierId?: string; mrId?: string };
export type PoListQuery = Base & { deleted?: string; supplierId?: string; itemId?: string; mrId?: string; rfqId?: string; reviewId?: string; source?: string; overdue?: string; onHold?: string };
/** The "Waiting to buy" list: its own ids and codes besides the common filters (dates: when the line started waiting) */
export type WaitingListQuery = Base & { itemId?: string; itemType?: string; supplierId?: string; mrId?: string; mrType?: string; jobDocId?: string; jobCardId?: string; urgency?: string; departmentId?: string };

/**
 * The current app's list buttons' words for each list's statuses (listConfigs.js), besides the report tabs' (deleted:
 * cancelled …) and the platform's own statuses. A word that is a condition of its own (an MR's Rejected, a PO's On
 * hold) is a view of the list, below
 */
export const RFQ_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, partially_received: 'awaiting', all_received: 'quotes_in' };
export const REVIEW_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, returned: 'sent_back' };
export const PO_STATUS_WORDS: StatusAliases = {
  ...STATUS_ALIASES, pending_approval: 'draft', approved: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', supplier_rejected: 'sent', partially_received: 'partly_received',
};

/**
 * Each list's tabs for its counts (GET <list>/counts): the current app's list buttons (listConfigs.js), in the words
 * the list's status filter takes; each document under exactly one of them. The views cut across them
 */
export const PURCHASING_LIST_TABS = {
  rfq: { tabs: ['draft', 'awaiting', 'quotes_in', 'sent_for_review', 'closed', 'cancelled'], views: [] },
  quotationReview: { tabs: ['pending_review', 'selected', 'sent_for_po', 'returned', 'cancelled'], views: [] },
  po: { tabs: ['draft', 'sent', 'partly_received', 'on_hold', 'received', 'cancelled'], views: ['overdue'] },
} as const satisfies Record<string, { tabs: readonly string[]; views: readonly string[] }>;

/** How a PO was made, as the current PO list's "RFQ / Source" column says it without an RFQ (poSource.js) */
const PO_SOURCE_SHORT: Record<string, string> = {
  rfq: 'RFQ', old_quote: 'RFQ (quote reused)', direct: 'Direct', rate_contract: 'Rate contract', last_purchase: 'No RFQ · last purchase', supplier_master: 'No RFQ · supplier master', manual: 'No RFQ (manual)',
};
const PO_SOURCES = Object.keys(PO_SOURCE_SHORT);

/**
 * The purchasing documents' lists (the current app's Vendor RFQ list with its Waiting to buy view, Quotation Review and Purchase Order lists): read only, worked out in the database (one page and its count; nothing loaded to count), within the
 * companies and plants the caller may read that document in (`scope`, from the list's read right). Each takes the
 * common filters (fromDate / toDate, status: one or several, the current list buttons' words too, cancelled for
 * Cancelled Records; q; page / limit), the plant or company and its own ids; the same query gives the Excel export
 * (every row, the same order).
 */
@Injectable()
export class PurchasingListsService {
  /** RFQs: made on, status (the RFQ list's buttons: awaiting quotes, quotes in …), supplier asked, item, item type, MR, plant */
  async rfqs(ctx: Ctx, query: RfqListQuery, scope: DataScope, paging: Paging) {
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
  async rfqCounts(ctx: Ctx, query: RfqListQuery, scope: DataScope): Promise<TabCounts> {
    const { common, statusOf } = this.rfqConditions(query, scope);
    const { tabs, views } = PURCHASING_LIST_TABS.rfq;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(rfqs).innerJoin(documents, eq(documents.id, rfqs.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The RFQ list's conditions but its status, and how each status word reads */
  private rfqConditions(query: RfqListQuery, scope: DataScope) {
    const r = rfqs;
    const q = searchOf(query.q);
    const supplierIds = idsOf(query.supplierId, 'supplier');
    const itemIds = idsOf(query.itemId, 'item');
    const mrIds = idsOf(query.mrId, 'MR');
    const itemTypes = codesOf(query.itemType, [...PURCHASED_ITEM_TYPES], 'The item type');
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
  async reviews(ctx: Ctx, query: ReviewListQuery, scope: DataScope, paging: Paging) {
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
  async reviewCounts(ctx: Ctx, query: ReviewListQuery, scope: DataScope): Promise<TabCounts> {
    const { common, statusOf } = this.reviewConditions(query, scope);
    const { tabs, views } = PURCHASING_LIST_TABS.quotationReview;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(quotationReviews)
      .innerJoin(documents, eq(documents.id, quotationReviews.id)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The quotation review list's conditions but its status, and how each status word reads */
  private reviewConditions(query: ReviewListQuery, scope: DataScope) {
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
  async pos(ctx: Ctx, query: PoListQuery, scope: DataScope, paging: Paging) {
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
  async poCounts(ctx: Ctx, query: PoListQuery, scope: DataScope): Promise<TabCounts> {
    const po = purchaseOrders;
    const { common, statusOf } = this.poConditions(query, scope);
    const { tabs, views } = PURCHASING_LIST_TABS.po;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(po).innerJoin(documents, eq(documents.id, po.id))
      .innerJoin(suppliers, eq(suppliers.id, po.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The PO list's conditions but its status, and how each status word reads */
  private poConditions(query: PoListQuery, scope: DataScope) {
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
   * The approved MR lines waiting to be bought (SAP: open purchase requisitions; the current RFQ list's "Waiting to
   * buy" rows, here one per MR line): MRs approved, lines approved and sent for RFQ by the approver, with something
   * still to buy that no open RFQ asks and no open PO orders (to RFQ, the MR line's own figure: a job line what stock
   * reserved for it and free stock do not cover, an advance or re-order line all it still needs less what was received
   * for it). The figures are worked out here as the MR's (MrService.figures, ReservationService): usable stock given to
   * the job lines in their order. `filters`: the list's own and the common ones (dates: the day the line was sent for
   * RFQ, in the company's time zone)
   */
  private waiting(query: WaitingListQuery, scope: DataScope): SQL {
    const q = searchOf(query.q);
    const supplierIds = idsOf(query.supplierId, 'supplier');
    const jobNo = sql`(select jd.number from documents jd where jd.id = m.job_doc_id)`;
    const filters = and(
      sql`d.status = 'approved' and l.decision = 'approved' and l.sent_for_rfq_at is not null`,
      inScope(scope, sql`m.company_id`, sql`m.plant_id`),
      oneOf(sql`l.item_id`, idsOf(query.itemId, 'item')),
      oneOf(sql`i.item_type`, codesOf(query.itemType, [...PURCHASED_ITEM_TYPES], 'The item type')),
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
          i.code as item_code, i.name as item_name, i.item_type, i.stock_section, i.stock_uom as uom, ${jobNo} as job_number,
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
        where b.stock_type = 'unrestricted' and b.special_stock = '' and sl.kind in ${USABLE_KINDS}
          and (r.id is null or (r.status = 'usable' and (r.expiry_date is null or r.expiry_date >= (now() at time zone c.time_zone)::date)))
        group by b.item_id, b.plant_id
      ),
      demand as (
        select l.id as line_id, l.item_id, m.plant_id, m.required_by, l.decided_at, m.id as mr_id, l.line_no,
          greatest(0, (case when l.decision = 'approved' then coalesce(l.approved_qty, l.quantity) else l.quantity end) - l.issued_qty - ${cover(sql`l.id`)}) as q
        from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id
        join keys k on k.item_id = l.item_id and k.plant_id = m.plant_id
        where (m.mr_type in ('job', 'supplementary') or (m.mr_type = 'reorder' and m.job_doc_id is not null)) and d.status in ('pending_approval', 'under_review', 'approved') and l.decision = 'approved'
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
          case when f.mr_type in ('job', 'supplementary') and f.stock_section = 'floor' then 0
            when f.mr_type in ('job', 'supplementary') then greatest(0, greatest(0, f.to_issue - f.reserved - f.free) - f.in_rfq - f.on_order)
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
  async waitingToBuy(ctx: Ctx, query: WaitingListQuery, scope: DataScope, paging: Paging) {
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
  async waitingToBuyCounts(ctx: Ctx, query: WaitingListQuery, scope: DataScope) {
    const base = this.waiting(query, scope);
    const [row] = (await ctx.tx.execute<{ lines: number; mrs: number; items: number; overdue: number; critical: number; high: number; normal: number; types: Record<string, number> | null }>(sql`${base}
      select count(*)::int as lines, count(distinct mr_id)::int as mrs, count(distinct item_id)::int as items,
        count(*) filter (where required_by < (now() at time zone (select c.time_zone from companies c where c.id = w.company_id))::date)::int as overdue,
        count(*) filter (where urgency = 'critical')::int as critical, count(*) filter (where urgency = 'high')::int as high, count(*) filter (where urgency = 'normal')::int as normal,
        (select jsonb_object_agg(x.item_type, x.n) from (select item_type, count(*)::int as n from w where to_buy > 0 group by item_type) x) as types
      from w where to_buy > 0`)).rows;
    return {
      lines: row.lines, mrs: row.mrs, items: row.items, overdue: row.overdue, byUrgency: { critical: row.critical, high: row.high, normal: row.normal },
      byItemType: Object.fromEntries([...PURCHASED_ITEM_TYPES].map((t) => [t, row.types?.[t] ?? 0])),
    };
  }
}
