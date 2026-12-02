import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, desc, eq, ilike, or, SQL, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import {
  codesOf, dateRangeOf, flagOf, idsOf, ListFilterQuery, localDayOf, onDates, oneOf, onLocalDays, searchOf, STATUS_ALIASES, StatusAliases, statusesOf, statusWhere,
} from '../../common/list-filters';
import { tabCountColumns, TabCounts, tabCountsOf } from '../../common/list-counts';
import { paged, Paging } from '../../common/paging';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { Ctx } from '../../db/db.service';
import { debitNotes, documents, grns, plants, purchaseReturns, storageLocations, suppliers } from '../../db/schema';

/** What every list takes: the common filters, the plant or company, and its own ids */
type Base = ListFilterQuery & { plantId?: string; companyId?: string };

const like = (q: string) => likeText(q);
const total = sql<number>`count(*)::int`;
const num = (v: SQL) => sql<number>`(${v})::float8`;

export type GrnListQuery = Base & { supplierId?: string; poId?: string; itemId?: string; storageLocationId?: string; inQc?: string };
export type ReturnListQuery = Base & { supplierId?: string; grnId?: string; poId?: string; itemId?: string; decision?: string };
export type DebitNoteListQuery = Base & { supplierId?: string; returnId?: string; poId?: string };

/**
 * The current app's list buttons' words for each list's statuses (listConfigs.js), besides the report tabs' (deleted:
 * cancelled …) and the platform's own statuses. A word that is a condition of its own (an MR's Rejected, a PO's On
 * hold) is a view of the list, below
 */
export const GRN_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, pending: 'sent_to_qc', pending_qc: 'sent_to_qc', posted: 'qc_done' };
export const RETURN_STATUS_WORDS: StatusAliases = {
  ...STATUS_ALIASES, not_sent: 'draft', submitted: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', disputed: 'sent', replacement: 'replacement_pending',
  debit_note: 'debit_note_raised', replacement_received: 'closed', credit_received: 'closed',
};
export const DEBIT_NOTE_STATUS_WORDS: StatusAliases = { ...STATUS_ALIASES, unsettled: 'raised', draft: 'raised', sent: 'raised', accepted: 'raised' };

/**
 * Each list's tabs for its counts (GET <list>/counts): the current app's list buttons (listConfigs.js), in the words
 * the list's status filter takes; each document under exactly one of them. The views cut across them
 */
export const RECEIVING_LIST_TABS = {
  grn: { tabs: ['draft', 'sent_to_qc', 'qc_passed', 'qc_failed', 'qc_done', 'cancelled'], views: ['retest', 'ready'] },
  purchaseReturn: { tabs: ['not_sent', 'sent', 'replacement', 'debit_note', 'closed', 'cancelled'], views: [] },
  debitNote: { tabs: ['unsettled', 'disputed', 'settled', 'cancelled'], views: [] },
} as const satisfies Record<string, { tabs: readonly string[]; views: readonly string[] }>;
const DECISIONS = ['replacement', 'debit_note', 'mixed'];

/**
 * The receiving documents' lists (the current app's GRN / Quality Check, Purchase Return and Debit Note lists): read only, worked out in the database (one page and its count; nothing loaded to count), within the
 * companies and plants the caller may read that document in (`scope`, from the list's read right). Each takes the
 * common filters (fromDate / toDate, status: one or several, the current list buttons' words too, cancelled for
 * Cancelled Records; q; page / limit), the plant or company and its own ids; the same query gives the Excel export
 * (every row, the same order).
 */
@Injectable()
export class ReceivingListsService {
  /**
   * GRNs (the GRN and Quality Check lists): receipt date, status (the lists' buttons: draft, sent to QC / pending QC,
   * QC done / posted, retest, cancelled), inQc (only GRNs sent to QC: the Quality Check list), supplier, PO, item,
   * store location, plant
   */
  async grns(ctx: Ctx, query: GrnListQuery, scope: DataScope, paging: Paging) {
    const g = grns;
    const { common, statusOf, status, poNo, retest } = this.grnConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: g.id, number: documents.number, status, companyId: g.companyId, plantId: g.plantId, plantName: plants.name, poId: g.poId, poNumber: poNo, supplierId: g.supplierId,
      supplierName: suppliers.name, receiptDate: g.receiptDate, items: sql<number>`(select count(*)::int from grn_lines l where l.grn_id = ${qualified(g.id)})`,
      storageLocationId: g.storageLocationId, storageLocationName: storageLocations.name, challanNo: g.challanNo, challanDate: g.challanDate, vehicleNo: g.vehicleNo,
      sentToQcAt: g.sentToQcAt, returnNumber: sql<string | null>`(select string_agg(rd.number, ', ' order by rd.number) from purchase_returns pr join documents rd on rd.id = pr.id where pr.grn_id = ${qualified(g.id)})`,
      retestPending: sql<boolean>`${retest}`, createdAt: g.createdAt,
    }).from(g).innerJoin(documents, eq(documents.id, g.id)).innerJoin(suppliers, eq(suppliers.id, g.supplierId)).innerJoin(plants, eq(plants.id, g.plantId))
      .innerJoin(storageLocations, eq(storageLocations.id, g.storageLocationId)).where(where)
      .orderBy(desc(g.receiptDate), desc(g.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(g).innerJoin(documents, eq(documents.id, g.id)).innerJoin(suppliers, eq(suppliers.id, g.supplierId)).where(where);
    return paged(rows, n, paging);
  }

  /** The GRN (and Quality Check: inQc=true) list's counts per button, and the retests across them */
  async grnCounts(ctx: Ctx, query: GrnListQuery, scope: DataScope): Promise<TabCounts> {
    const g = grns;
    const { common, statusOf } = this.grnConditions(query, scope);
    const { tabs, views } = RECEIVING_LIST_TABS.grn;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(g).innerJoin(documents, eq(documents.id, g.id))
      .innerJoin(suppliers, eq(suppliers.id, g.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The GRN list's conditions but its status, and how each status word reads */
  private grnConditions(query: GrnListQuery, scope: DataScope) {
    const g = grns;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const status = documents.status;
    // Every PO on it, the first first, comma-joined (one GRN may take several POs of the supplier)
    const poNo = sql<string | null>`(select string_agg(coalesce(pd.number, 'Draft PO'), ', ' order by (pd.id = ${qualified(g.poId)}) desc, pd.number) from documents pd
      where pd.id = ${qualified(g.poId)} or pd.id in (select pl.po_id from grn_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.grn_id = ${qualified(g.id)}))`;
    // Rejected goods the manager sent back for a retest (Material Review), not yet retested
    const retest = sql`exists (select 1 from purchase_returns pr join purchase_return_lines prl on prl.return_id = pr.id where pr.grn_id = ${qualified(g.id)} and prl.retest_stock > 0)`;
    const inQc = flagOf(query.inQc, 'In QC');
    // Ready to post (the Quality Check list's Not posted): the QC recorded, its stock posting waiting for grn_post
    const views = { retest: and(eq(status, 'qc_done'), retest), ready: sql`${status} in ('qc_passed', 'qc_failed')` };
    const common = and(
      inScope(scope, g.companyId, g.plantId),
      inQc === undefined ? undefined : inQc ? sql`${g.sentToQcAt} is not null` : sql`${g.sentToQcAt} is null`,
      oneOf(g.supplierId, idsOf(query.supplierId, 'supplier')),
      (() => {
        const poIds = idsOf(query.poId, 'PO');
        return poIds?.length ? sql`(${g.poId} in ${poIds} or exists (select 1 from grn_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.grn_id = ${qualified(g.id)} and pl.po_id in ${poIds}))` : undefined;
      })(),
      oneOf(g.storageLocationId, idsOf(query.storageLocationId, 'storage location')),
      itemIds.length ? sql`exists (select 1 from grn_lines l where l.grn_id = ${qualified(g.id)} and l.item_id in ${itemIds})` : undefined,
      oneOf(g.plantId, idsOf(query.plantId, 'plant')),
      oneOf(g.companyId, idsOf(query.companyId, 'company')),
      onDates(g.receiptDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${poNo} ilike ${like(q)}`, ilike(suppliers.name, like(q)), ilike(g.challanNo, like(q)), ilike(g.vehicleNo, like(q)), ilike(g.remarks, like(q))) : undefined,
    );
    return { common, status, poNo, retest, statusOf: (value: unknown) => statusWhere(status, statusesOf(value, GRN_STATUS_WORDS), views) };
  }

  /** Purchase returns: made on, status (not sent, sent, replacement expected, debit note raised, closed), supplier, GRN, PO, item, decision, plant */
  async returns(ctx: Ctx, query: ReturnListQuery, scope: DataScope, paging: Paging) {
    const pr = purchaseReturns;
    const { common, statusOf, grnNo, poNo, dnNo } = this.returnConditions(query, scope);
    const where = and(common, statusOf(query.status));
    const rows = await ctx.tx.select({
      id: pr.id, number: documents.number, status: documents.status, companyId: pr.companyId, plantId: pr.plantId, grnId: pr.grnId, grnNumber: grnNo, poId: pr.poId, poNumber: poNo,
      supplierId: pr.supplierId, supplierName: suppliers.name, rejected: sql<number>`(select coalesce(sum(l.rejected_stock), 0)::float8 from purchase_return_lines l where l.return_id = ${qualified(pr.id)})`,
      totalAmount: num(sql`${pr.totalAmount}`), decision: pr.decision, promisedDate: pr.promisedDate, debitNoteId: pr.debitNoteId, debitNoteNumber: dnNo, sentAt: pr.sentAt,
      closedAt: pr.closedAt, createdAt: pr.createdAt, createdOn: localDayOf(pr.createdAt, pr.companyId),
    }).from(pr).innerJoin(documents, eq(documents.id, pr.id)).innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(where)
      .orderBy(desc(pr.createdAt), desc(documents.number)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: total }).from(pr).innerJoin(documents, eq(documents.id, pr.id)).innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(where);
    return paged(rows, n, paging);
  }

  /** The purchase return list's counts per button, as the list gives each */
  async returnCounts(ctx: Ctx, query: ReturnListQuery, scope: DataScope): Promise<TabCounts> {
    const pr = purchaseReturns;
    const { common, statusOf } = this.returnConditions(query, scope);
    const { tabs, views } = RECEIVING_LIST_TABS.purchaseReturn;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(pr).innerJoin(documents, eq(documents.id, pr.id))
      .innerJoin(suppliers, eq(suppliers.id, pr.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The purchase return list's conditions but its status, and how each status word reads */
  private returnConditions(query: ReturnListQuery, scope: DataScope) {
    const pr = purchaseReturns;
    const q = searchOf(query.q);
    const itemIds = idsOf(query.itemId, 'item');
    const grnNo = sql<string>`(select gd.number from documents gd where gd.id = ${qualified(pr.grnId)})`;
    const poNo = sql<string | null>`(select pd.number from documents pd where pd.id = ${qualified(pr.poId)})`;
    const dnNo = sql<string | null>`(select dd.number from documents dd where dd.id = ${qualified(pr.debitNoteId)})`;
    const common = and(
      inScope(scope, pr.companyId, pr.plantId),
      oneOf(pr.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(pr.grnId, idsOf(query.grnId, 'GRN')),
      oneOf(pr.poId, idsOf(query.poId, 'PO')),
      oneOf(pr.decision, codesOf(query.decision, DECISIONS, 'The decision')),
      itemIds.length ? sql`exists (select 1 from purchase_return_lines l where l.return_id = ${qualified(pr.id)} and l.item_id in ${itemIds})` : undefined,
      oneOf(pr.plantId, idsOf(query.plantId, 'plant')),
      oneOf(pr.companyId, idsOf(query.companyId, 'company')),
      onLocalDays(pr.createdAt, pr.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, like(q)), sql`${grnNo} ilike ${like(q)}`, sql`${poNo} ilike ${like(q)}`, ilike(suppliers.name, like(q)), sql`${dnNo} ilike ${like(q)}`) : undefined,
    );
    return { common, grnNo, poNo, dnNo, statusOf: (value: unknown) => statusWhere(documents.status, statusesOf(value, RETURN_STATUS_WORDS)) };
  }

  /** Debit notes: raised on, status (unsettled, settled), supplier, purchase return, PO, plant */
  async debitNotes(ctx: Ctx, query: DebitNoteListQuery, scope: DataScope, paging: Paging) {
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
  async debitNoteCounts(ctx: Ctx, query: DebitNoteListQuery, scope: DataScope): Promise<TabCounts> {
    const dn = debitNotes;
    const { common, statusOf } = this.debitNoteConditions(query, scope);
    const { tabs, views } = RECEIVING_LIST_TABS.debitNote;
    const [row] = await ctx.tx.select(tabCountColumns([...tabs, ...views].map((t) => statusOf(t)))).from(dn).innerJoin(documents, eq(documents.id, dn.id))
      .innerJoin(suppliers, eq(suppliers.id, dn.supplierId)).where(common);
    return tabCountsOf(row, tabs, views);
  }

  /** The debit note list's conditions but its status, and how each status word reads */
  private debitNoteConditions(query: DebitNoteListQuery, scope: DataScope) {
    const dn = debitNotes;
    const q = searchOf(query.q);
    const returnNo = sql<string>`(select rd.number from documents rd where rd.id = ${qualified(dn.returnId)})`;
    const poNo = sql<string | null>`(select pd.number from documents pd where pd.id = ${qualified(dn.poId)})`;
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
}
