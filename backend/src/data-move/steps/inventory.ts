import { pushTo } from '../../common/collections';
import { sql } from 'drizzle-orm';
import {
  approvalDecisions, approvalRequests, debitNoteLines, debitNotes, grnInspectionLines, grnInspections, grnLines, grns, materialDocuments, materialRequisitions,
  mrLines, poLines, poVersions, purchaseOrders, purchaseReturnLines, purchaseReturns, quoteLines, quotes, quotationReviews, reviewAwards, rfqLines, rfqs, rfqSuppliers,
  reasons, stockAdjustmentLines, stockAdjustments, stockCountLines, stockCounts, stockEntries, stockEntryDetails,
} from '../../db/schema';
import { startingReasonsOf } from '../../modules/masters/reason-views';
import { stateCodeOf } from '../../core/tax/gstin';
import { Doc, dateOf, dec, localDay, num, optNum, round, text } from '../core';
import { Builder, isDeleted, Move, Step } from '../context';
import { itemOf, knownItem, stockQty, unitName } from './items-suppliers';
import { cardPaper } from './order-flow';
import { nameKey } from './org-people';

/**
 * Inventory documents (rules mr.*, rfq.*, quote.*, review.*, po.*, grn.*, return.*, debit_note.*, adjustment.*,
 * count.* in docs/data-move-rules.md): each with its number, its status mapped to the platform's lifecycle (a status
 * no map has stops the move), its dates and who did what, its lines in the item's stock unit and as entered, and its
 * document flow. Stock itself is moved once, as the opening stock (steps/stock.ts): the postings these documents made
 * in the current app are in it.
 */

// ---- Reasons: the current app kept them by code (an MR's purpose, a GRN QC's reject, an adjustment's); the platform
// keeps the Reasons master's row by id (audit 2026-11-23, SCHEMA-08)

/** The kinds the moved documents name: their starting lists are written first (the settings step) */
export const MOVED_REASON_KINDS = ['stock_adjustment', 'mr_purpose', 'mr_supplementary', 'grn_reject'] as const;
type MovedReasonKind = (typeof MOVED_REASON_KINDS)[number];
const reasonKey = (m: Move, kind: MovedReasonKind, code: string) => m.id('reason', `${kind}|${code.trim().toUpperCase()}`);

/** The starting lists of the kinds the documents name, as the company's own Reasons master */
export const startingReasonRows = (m: Move): Record<string, unknown>[] => MOVED_REASON_KINDS.flatMap((kind) => startingReasonsOf(kind).map((r) => ({
  id: reasonKey(m, kind, r.code), tenantId: m.tenantId, kind, code: r.code, label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson === true,
  appliesTo: r.appliesTo ?? [], status: 1, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive,
})));

/** A code a document kept: its reason's id; one beyond the starting list is added with the code as its words (noted, as SAP adds a missing check-table value) */
const addedReasons = new WeakMap<Move, Set<string>>();
const movedReason = (m: Move, b: Builder, kind: MovedReasonKind, code: string): string => {
  const id = reasonKey(m, kind, code);
  const added = addedReasons.get(m) ?? new Set<string>();
  addedReasons.set(m, added);
  if (!added.has(id) && !startingReasonsOf(kind).some((r) => r.code.toUpperCase() === code.trim().toUpperCase())) {
    added.add(id);
    b.row(reasons, { id, tenantId: m.tenantId, kind, code: code.trim().toUpperCase(), label: code.trim(), needsNote: false, status: 1, createdAt: m.cfg.goLive, updatedAt: m.cfg.goLive });
    b.note(`Reason ${code.trim()} (${kind}) is not on the platform's starting list: added to Master › Reasons with its code as its words`);
  }
  return id;
};

// ---- Status maps (the current app's → the platform's); a status not listed stops the move
export const MR_STATUS: Record<string, string> = {
  draft: 'draft', pending_approval: 'pending_approval', under_review: 'under_review', approved: 'approved', rejected: 'rejected',
  // The platform has no "partly issued" status: an approved MR whose lines keep what was issued
  partially_fulfilled: 'approved', fulfilled: 'fulfilled', cancelled: 'cancelled', closed: 'closed',
};
export const RFQ_STATUS: Record<string, string> = {
  draft: 'draft', sent: 'sent', partially_received: 'sent', all_received: 'sent', po_generated: 'closed', closed: 'closed', cancelled: 'cancelled',
};
export const REVIEW_STATUS: Record<string, string> = { pending_review: 'pending', selected: 'pending', sent_for_po: 'sent_for_po', returned: 'sent_back', cancelled: 'cancelled' };
export const PO_STATUS: Record<string, string> = {
  // No PO approval on the platform: a PO waiting for (or given) approval is not sent yet: a draft
  draft: 'draft', pending_approval: 'draft', approved: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent',
  partially_received: 'partially_received', received: 'received', closed: 'closed', cancelled: 'cancelled',
};
export const GRN_STATUS: Record<string, string> = { draft: 'draft', pending_qc: 'sent_to_qc', qc_passed: 'qc_passed', qc_failed: 'qc_failed', posted: 'qc_done', cancelled: 'cancelled' };
export const RETURN_STATUS: Record<string, string> = {
  draft: 'draft', submitted: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', replacement_pending: 'replacement_pending', replacement_received: 'replacement_pending',
  debit_note_raised: 'debit_note_raised', credit_received: 'debit_note_raised', closed: 'closed', cancelled: 'closed',
};
export const DEBIT_NOTE_STATUS: Record<string, string> = { draft: 'raised', sent: 'raised', accepted: 'raised', partially_settled: 'raised', disputed: 'disputed', settled: 'settled', cancelled: 'cancelled' };
export const ADJUSTMENT_STATUS: Record<string, string> = { draft: 'draft', pending_approval: 'pending_approval', approved: 'approved', rejected: 'rejected', posted: 'posted', cancelled: 'cancelled' };
export const COUNT_STATUS: Record<string, string> = { draft: 'draft', in_progress: 'in_progress', pending_review: 'pending_review', completed: 'completed', cancelled: 'cancelled' };
const LINE_DECISION: Record<string, string> = { approved: 'approved', rejected: 'rejected', hold: 'held', pending: 'pending' };

const MR_STEPS = [{ label: 'Review', permission: 'materialRequisition_approve' }];
const ADJ_STEPS = [{ label: 'Approve', permission: 'stockAdjustment_approve' }];
const STE_STEPS = [{ label: 'Approve', permission: 'stockEntry_approve' }];
/**
 * The current app's adjustment types that are ERPNext Stock Entries on the platform (0232): an increase a Material
 * Receipt, a decrease or write-off a Material Issue; the rest (correction, opening, audit) are Stock Reconciliations
 */
export const ADJUSTMENT_TO_ENTRY: Record<string, 'material_receipt' | 'material_issue'> = { increase: 'material_receipt', decrease: 'material_issue', write_off: 'material_issue' };
/** A Stock Entry's status from the adjustment's (posted is ERPNext's submitted) */
export const entryStatusOf = (status: string) => (status === 'posted' ? 'submitted' : status);

/** A draft the current app deleted: the platform keeps it as a draft with its deletion flag (S5a: MR and PO) */
export const deletedDraft = (d: Doc, statusField: string): boolean => isDeleted(d) && String(d[statusField] ?? 'draft') === 'draft';

/** The amendment a document is (the current app's Amend: amendedFrom), as the platform's flow: the old one → amended_as → it */
const amendedFrom = (m: Move, coll: string, d: Doc, what: string) => (d.amendedFrom ? [{ id: m.ref(coll, d.amendedFrom, `${what}: the document it amends`), relation: 'amended_as' }] : []);

/** The status a document moves with; a deleted one (status 2) is cancelled (or closed, where the platform has no cancel) */
export const mapStatus = (m: Move, rule: string, map: Record<string, string>, value: unknown, d: Doc, what: string, deleted?: string): string | null => {
  if (isDeleted(d)) {
    if (deleted) return deleted;
    m.problems.stop(rule, `${what} was deleted in the current app and the platform's ${rule.split('.')[0]} has no cancelled status`);
    return null;
  }
  const s = map[String(value ?? '')];
  if (!s) m.problems.stop(rule, `${what}: status "${value}" has no platform status (no rule maps it)`);
  return s ?? null;
};

const qtyIn = (v: unknown) => dec(num(v), 3);
const day = (v: unknown) => localDay(dateOf(v));
export const isQuarantine = (m: Move, locationId: unknown) => m.src.byId('inventorylocations', locationId)?.locationType === 'quarantine';
const stockTypeAt = (m: Move, locationId: unknown) => (isQuarantine(m, locationId) ? 'blocked' : 'unrestricted');

/** The MR's requesting department (owner's rule, 2026-10-31): its Department; else the older text by name or id; none: none */
const departmentOf = (m: Move, mr: Doc, what: string): string | null => {
  if (mr.department) return m.ref('departments', mr.department, `${what}'s department`);
  const t = text(mr.requestingDepartment);
  if (!t) return null;
  const byId = m.src.byId('departments', t);
  if (byId) return m.id('departments', byId._id);
  const found = m.src.all('departments').filter((d) => nameKey(d.name) === nameKey(t));
  if (found.length === 1) return m.id('departments', found[0]._id);
  const added = m.addedDepartments.get(t.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim());
  if (added) return added;
  m.problems.stop('mr.department', `${what}: its requesting department "${t}" is not a department of the current app (${found.length ? 'two have that name' : 'add it as a Department, e.g. Production for the Job Card MRs, or say which one it is'})`);
  return null;
};

/** One approval request (and its decision) for a document that went through approval in the current app */
const approval = (b: Builder, m: Move, o: { docId: string; key: string; steps: unknown[]; status: 'pending' | 'approved' | 'rejected'; submittedBy: string | null; at: Date | null; decidedBy?: string | null; decidedAt?: Date | null; comment?: string | null; amount?: number | null }) => {
  const id = m.id('approval', `${o.key}:request`);
  b.row(approvalRequests, {
    id, tenantId: m.tenantId, docId: o.docId, ruleId: null, amount: o.amount === undefined || o.amount === null ? null : dec(o.amount, 2), steps: o.steps,
    currentStep: 0, status: o.status, submittedBy: o.submittedBy, createdAt: o.at ?? m.cfg.goLive, decidedAt: o.status === 'pending' ? null : (o.decidedAt ?? o.at ?? m.cfg.goLive),
  });
  if (o.status !== 'pending' && o.decidedBy) {
    b.row(approvalDecisions, { id: m.id('approval', `${o.key}:decision`), tenantId: m.tenantId, requestId: id, step: 0, decision: o.status === 'approved' ? 'approve' : 'reject', comment: o.comment ?? null, userId: o.decidedBy, at: o.decidedAt ?? m.cfg.goLive });
  }
};

// ---- Material requisitions
const mrStep: Step = {
  type: 'mr',
  label: 'Material requisitions (MR) and their lines',
  plan: (m) => {
    const b = m.builder('mr', 'Material requisitions (MR) and their lines');
    const lineRows: Record<string, unknown>[] = [];
    const reorderLines: { row: Record<string, unknown>; mr: Doc; what: string }[] = [];
    for (const mr of m.src.all('materialrequisitions')) {
      b.read += 1;
      const at = `MR ${mr.requisitionNo} (${mr._id})`;
      const deletedMr = deletedDraft(mr, 'mrStatus');
      const status = deletedMr ? 'draft' : mapStatus(m, 'mr.status', MR_STATUS, mr.mrStatus, mr, at, 'cancelled');
      if (!status) continue;
      const id = m.id('materialrequisitions', mr._id);
      // Job Cards are not moved (manufacturing is built again, 2026-12-24): a job MR keeps its type, with no job document
      const jobDocId = null;
      const mrType = mr.isReorder ? 'reorder' : mr.mrType === 'supplementary' ? 'supplementary' : mr.jobCard ? 'job' : 'advance';
      const urgency = ['normal', 'high', 'critical'].includes(String(mr.urgencyLevel ?? 'normal')) ? String(mr.urgencyLevel ?? 'normal') : null;
      if (!urgency) m.problems.stop('mr.urgency', `${at}: urgency "${mr.urgencyLevel}" is not normal, high or critical`);
      const requestedBy = m.user(mr.requestedBy, `${at} (requested by)`);
      const createdBy = m.user(mr.createdBy ?? mr.requestedBy, `${at} (created by)`);
      const seen = new Set<string>();
      const mine: { row: Record<string, unknown>; lineKey: unknown }[] = [];
      const decided = ['approved', 'rejected', 'partially_fulfilled', 'fulfilled', 'closed'].includes(String(mr.mrStatus)) || (status === 'cancelled' && !!mr.approvedAt);
      (mr.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        // A paper line named by a text that says no GSM ("FBB") on a Job Card's MR: the card's paper (what a Job Card
        // MR asks; lead decision 2026-11-03 on the UAT data)
        const card = !line.item && line.itemType === 'paper' && mr.jobCard ? m.src.byId('jobcardgenerates', mr.jobCard) : undefined;
        const sheet = card ? m.src.byId('jobsheetpreparations', card.jobCardNo) : undefined;
        const cardItem = card && sheet && !knownItem(m, line) ? cardPaper(m, card, sheet) : null;
        if (cardItem && typeof cardItem !== 'string') m.problems.note(`${lat}: paper "${line.itemName}" says no GSM: the Job Card's paper ${cardItem.name}`);
        // A paper named only by its quality ("FBB") on an MR without a Job Card: no item tells it: the line is not
        // moved, noted (lead decision 2026-11-03 on the UAT data)
        if (!line.item && line.itemType === 'paper' && !cardItem && !knownItem(m, line)) { m.problems.note(`${lat}: paper "${line.itemName}" says no GSM and the MR has no Job Card: line not moved`); return; }
        const item = cardItem && typeof cardItem !== 'string' ? { id: cardItem.id, stockUom: 'Sheets', type: 'paper', name: cardItem.name } : itemOf(m, line, lat);
        if (!item) return;
        const q = stockQty(m, line, num(line.quantity), lat, item);
        if (!q) return;
        const spec = text(line.specification) ?? '';
        const k = `${item.id}|${spec.toLowerCase()}`;
        if (seen.has(k)) { m.problems.stop('mr.lines', `${lat}: the same item and specification is on the MR twice (the platform keeps one line per item and specification)`); return; }
        seen.add(k);
        const r = line.review ?? {};
        // A line without a decision on a decided MR counts in full, as the current app counts it (rule mr.lines)
        const decision = r.decision ? LINE_DECISION[r.decision] : decided ? (status === 'rejected' ? 'rejected' : 'approved') : 'pending';
        if (!decision) { m.problems.stop('mr.lines', `${lat}: review decision "${r.decision}" has no platform decision`); return; }
        const approvedQty = decision === 'approved' ? (r.approvedQty !== undefined && r.approvedQty !== null ? num(r.approvedQty) * q.factor : q.stock) : null;
        const lineKey = line._id ?? `${mr._id}:${i}`;
        const row = {
          id: m.id('materialrequisitions.items', lineKey), tenantId: m.tenantId, mrId: id, lineNo: i + 1, itemId: item.id, specification: spec,
          quantity: dec(q.stock, 3), entryQuantity: qtyIn(line.quantity), entryUom: q.uom, hsnCode: text(line.hsnCode), decision,
          approvedQty: approvedQty === null ? null : dec(approvedQty, 3), decisionReason: text(r.reason),
          decidedBy: decision === 'pending' ? null : m.user(r.by ?? (decided ? (mr.approvedBy ?? mr.rejectedBy) : null), `${lat} (decided by)`),
          decidedAt: decision === 'pending' ? null : dateOf(r.at ?? (decided ? (mr.approvedAt ?? mr.rejectedAt) : null)),
          rejectionAcceptedBy: r.rejectionAccepted ? m.user(r.acceptedBy, `${lat} (rejection accepted by)`) : null, rejectionAcceptedAt: r.rejectionAccepted ? dateOf(r.acceptedAt) : null,
          atReview: line.stockAtReview ? { ...line.stockAtReview, movedFrom: 'the current app (its figures as it froze them)' } : null,
          issuedQty: dec(num(line.issuedQty) * q.factor, 3), parentLineId: null as string | null, sentForRfqAt: dateOf(line.rfqSentAt),
          // Firm holds (owner 2026-11-17, migration 0147): an approved line holds from its decision; what was issued is taken
          // as from its own goods first, the current app's rule (its own goods left: received − issued)
          heldSince: decision === 'approved' ? dateOf(r.at ?? (decided ? mr.approvedAt : null)) : null,
          issuedOwnQty: dec(num(line.issuedQty) * q.factor, 3),
        };
        mine.push({ row, lineKey });
        if (mrType === 'reorder') reorderLines.push({ row, mr, what: lat });
      });
      // None of its lines could be moved (papers no item tells): an empty MR is not moved, listed (rule mr.lines)
      if ((mr.items ?? []).length && !mine.length) {
        m.skip('materialrequisitions', mr._id, `${at}: none of its ${(mr.items ?? []).length} line(s) could be moved`);
        continue;
      }
      b.doc({
        id, docType: 'MR', number: mr.requisitionNo, status, createdBy, createdAt: mr.createdAt, updatedAt: mr.updatedAt,
        source: { collection: 'materialrequisitions', id: String(mr._id), status: isDeleted(mr) ? 'deleted' : String(mr.mrStatus) },
        from: [
          ...(jobDocId ? [{ id: jobDocId, relation: mrType === 'supplementary' ? 'supplemented_by' : 'material_for' }] : []),
          ...(mr.isReorder && mr.parentRequisition ? [{ id: m.ref('materialrequisitions', mr.parentRequisition, `${at}'s original MR`), relation: 'reordered_as' }] : []),
          ...amendedFrom(m, 'materialrequisitions', mr, at),
        ],
      });
      b.row(materialRequisitions, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, mrType, jobDocId,
        purposeReasonId: text(mr.purpose?.category) ? movedReason(m, b, mrType === 'supplementary' ? 'mr_supplementary' : 'mr_purpose', text(mr.purpose?.category) as string) : null, purpose: text(mr.purpose?.text) ?? text(mr.supplementaryReason?.text),
        requiredBy: day(mr.requiredDate), remarks: text(mr.remarks), requestedBy, departmentId: departmentOf(m, mr, at), urgency: urgency ?? 'normal',
        submittedAt: dateOf(mr.submittedAt), createdAt: mr.createdAt ?? m.cfg.goLive, updatedAt: mr.updatedAt ?? mr.createdAt ?? m.cfg.goLive,
        deletedAt: deletedMr ? (dateOf(mr.deletedAt) ?? dateOf(mr.updatedAt) ?? m.cfg.goLive) : null, deletedBy: deletedMr ? m.user(mr.deletedBy ?? mr.updatedBy, `${at} (deleted by)`) : null,
      });
      for (const { row, lineKey } of mine) {
        lineRows.push(row);
        b.map('materialrequisitions.items', lineKey, 'mr_lines', String(row.id));
      }
      // The approval the platform's review continues from (rule mr.approval)
      const submitter = m.user(mr.requestedBy, `${at} (submitted by)`);
      if (['pending_approval', 'under_review'].includes(status)) approval(b, m, { docId: id, key: `mr:${mr._id}`, steps: MR_STEPS, status: 'pending', submittedBy: submitter, at: dateOf(mr.submittedAt) });
      else if (mr.approvedAt || mr.rejectedAt) {
        const approved = !!mr.approvedAt && status !== 'rejected';
        approval(b, m, {
          docId: id, key: `mr:${mr._id}`, steps: MR_STEPS, status: approved ? 'approved' : 'rejected', submittedBy: submitter, at: dateOf(mr.submittedAt),
          decidedBy: m.user(approved ? mr.approvedBy : mr.rejectedBy, `${at} (decided by)`), decidedAt: dateOf(approved ? mr.approvedAt : mr.rejectedAt),
          comment: text(approved ? mr.approvalComment : mr.rejectionReason),
        });
      }
    }
    // A re-order line points at the original MR's line of the same item and specification (rule mr.reorder)
    for (const r of reorderLines) {
      const parent = m.src.byId('materialrequisitions', r.mr.parentRequisition);
      if (!parent) { m.problems.stop('mr.reorder', `${r.what}: a re-order MR names no original MR`); continue; }
      const candidates = (parent.items ?? []).map((l: Doc, i: number) => ({ l, i })).filter(({ l }: { l: Doc }) => {
        const a = itemOf(m, l, `${r.what} (original line)`);
        return a && a.id === r.row.itemId && (text(l.specification) ?? '') === r.row.specification;
      });
      if (candidates.length !== 1) { m.problems.stop('mr.reorder', `${r.what}: ${candidates.length ? 'two' : 'no'} lines of the original MR ${parent.requisitionNo} have its item and specification`); continue; }
      r.row.parentLineId = m.id('materialrequisitions.items', candidates[0].l._id ?? `${parent._id}:${candidates[0].i}`);
    }
    // Lines that re-order others after the ones they re-order (the parent key is in the same table)
    lineRows.sort((a, x) => (a.parentLineId ? 1 : 0) - (x.parentLineId ? 1 : 0));
    b.rows(mrLines, lineRows);
    b.note(`${m.src.count('materialrequisitions')} MRs, ${lineRows.length} lines`);
    return b.build();
  },
};

// ---- RFQs, quotes, quotation reviews
const quoteSource = (v: unknown) => (['vendor_link', 'supplier_link', 'portal', 'link'].includes(String(v)) ? 'supplier_link' : 'buyer');

/** An RFQ line's platform id and units, by the current app's line _id (or RFQ id:index) */
const rfqLineIndex = (m: Move) => {
  const out = new Map<string, { id: string; itemId: string; factor: number; uom: string }>();
  for (const rfq of m.src.all('vendorrfqs')) {
    (rfq.items ?? []).forEach((line: Doc, i: number) => {
      const key = String(line._id ?? `${rfq._id}:${i}`);
      const uom = unitName(line.unit) ?? '';
      out.set(key, { id: m.id('vendorrfqs.items', key), itemId: '', factor: Number(line.conversionFactor) > 0 ? Number(line.conversionFactor) : 1, uom });
    });
  }
  return out;
};

const rfqStep: Step = {
  type: 'rfq',
  label: 'RFQs, quotes and quotation reviews',
  plan: (m) => {
    const b = m.builder('rfq', 'RFQs, quotes and quotation reviews');
    const reviewsByRfq = new Map<string, Doc[]>();
    for (const r of m.src.all('quotationreviews')) pushTo(reviewsByRfq, String(r.vendorRFQ), r);
    const rfqRows: Record<string, unknown>[] = []; const rfqLineRows: Record<string, unknown>[] = []; const supplierRows: Record<string, unknown>[] = [];
    const quoteRows: Record<string, unknown>[] = []; const quoteLineRows: Record<string, unknown>[] = []; const awardRows: Record<string, unknown>[] = [];
    const reviews: { rfqId: string; row: Record<string, unknown> }[] = [];
    const rfqLineOf = rfqLineIndex(m);
    for (const rfq of m.src.all('vendorrfqs')) {
      b.read += 1;
      const at = `RFQ ${rfq.rfqNumber} (${rfq._id})`;
      const id = m.id('vendorrfqs', rfq._id);
      const pending = (reviewsByRfq.get(String(rfq._id)) ?? []).some((r) => ['pending_review', 'selected'].includes(String(r.status)) && !r.sentForPoAt && !isDeleted(r));
      let status = mapStatus(m, 'rfq.status', RFQ_STATUS, rfq.rfqStatus, rfq, at, 'cancelled');
      if (!status) continue;
      // An RFQ its reviewer is deciding on is in quotation review (rule rfq.status)
      if (pending && status === 'sent') status = 'sent_for_review';
      const sentAt = (rfq.suppliers ?? []).map((s: Doc) => dateOf(s.sentAt)).filter(Boolean).sort((a: Date, x: Date) => a.getTime() - x.getTime())[0] ?? null;
      if (status !== 'draft' && !text(rfq.paymentTerms)) m.problems.stop('rfq.terms', `${at}: a sent RFQ needs its payment terms`);
      const mrIds = [...new Set((rfq.materialRequisitions?.length ? rfq.materialRequisitions : [rfq.materialRequisition]).filter(Boolean).map(String))];
      b.doc({
        id, docType: 'RFQ', number: rfq.rfqNumber, status, createdBy: m.user(rfq.createdBy, `${at} (created by)`), createdAt: rfq.createdAt, updatedAt: rfq.updatedAt,
        source: { collection: 'vendorrfqs', id: String(rfq._id), status: isDeleted(rfq) ? 'deleted' : String(rfq.rfqStatus) },
        from: mrIds.map((mrId) => ({ id: m.ref('materialrequisitions', mrId, `${at}'s MR`), relation: 'quoted_in' })),
      });
      rfqRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, paymentTerms: text(rfq.paymentTerms), deliveryTerms: text(rfq.deliveryTerms), quoteDeadline: day(rfq.validUntil),
        validityDays: optNum(rfq.quotationValidity), remarks: text(rfq.remarks) ?? text(rfq.specialInstructions), sentAt, sentBy: sentAt ? m.user(rfq.createdBy, `${at} (sent by)`) : null,
        createdAt: rfq.createdAt ?? m.cfg.goLive, updatedAt: rfq.updatedAt ?? rfq.createdAt ?? m.cfg.goLive,
      });
      (rfq.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        if (!line.mrItemId) { m.problems.stop('rfq.lines', `${lat}: it names no MR line (the platform's RFQ lines come from MR lines)`); return; }
        const item = itemOf(m, line, lat);
        if (!item) return;
        const q = stockQty(m, line, num(line.quantity), lat, item);
        if (!q) return;
        const key = String(line._id ?? `${rfq._id}:${i}`);
        const rl = rfqLineOf.get(key)!;
        rl.itemId = item.id; rl.uom = q.uom;
        rfqLineRows.push({ id: rl.id, tenantId: m.tenantId, rfqId: id, lineNo: i + 1, mrLineId: m.id('materialrequisitions.items', line.mrItemId), itemId: item.id, specification: text(line.specification) ?? '', quantity: dec(q.stock, 3), askedUom: q.uom });
        b.map('vendorrfqs.items', key, 'rfq_lines', rl.id);
      });
      for (const s of rfq.suppliers ?? []) {
        const supplierId = m.ref('suppliers', s.supplier, `${at}'s supplier`);
        if (!supplierId) continue;
        const withdrawn = s.responseStatus === 'withdrawn';
        const response = withdrawn ? 'pending' : ['pending', 'quoted', 'declined'].includes(String(s.responseStatus ?? 'pending')) ? String(s.responseStatus ?? 'pending') : null;
        if (!response) { m.problems.stop('rfq.suppliers', `${at}: supplier answer "${s.responseStatus}"`); continue; }
        supplierRows.push({ tenantId: m.tenantId, rfqId: id, supplierId, status: withdrawn ? 'withdrawn' : 'invited', response, declineReason: text(s.declineReason), withdrawnReason: withdrawn ? (text(s.withdrawnReason) ?? 'Withdrawn in the current app') : null, invitedAt: dateOf(s.sentAt) ?? rfq.createdAt ?? m.cfg.goLive });
      }
      if (['sent', 'sent_for_review'].includes(status)) b.note(`${at}: still open: its suppliers' quote links are not moved (the platform keeps only its own links' hashes); send them again from the platform (rule rfq.links)`);
    }
    b.rows(rfqs, rfqRows); b.rows(rfqLines, rfqLineRows); b.rows(rfqSuppliers, supplierRows, [rfqSuppliers.rfqId, rfqSuppliers.supplierId]);

    // Quotes: each of the current app's quotations (revised in place there) is one QT document with one revision row
    const currentPer = new Set<string>();
    for (const qt of m.src.all('vendorquotes')) {
      b.read += 1;
      const at = `Quote ${qt.quoteNumber} (${qt._id})`;
      const rfq = m.src.byId('vendorrfqs', qt.vendorRFQ);
      if (!rfq) { m.problems.stop('reference.dangling', `${at} names RFQ ${qt.vendorRFQ}, which the current app does not have`); continue; }
      const supplierId = m.ref('suppliers', qt.supplier, `${at}'s supplier`);
      if (!supplierId) continue;
      const id = m.id('vendorquotes', qt._id);
      const removed = isDeleted(qt);
      if (!['pending', 'received', 'selected', 'rejected', 'expired'].includes(String(qt.quoteStatus))) { m.problems.stop('quote.status', `${at}: status "${qt.quoteStatus}"`); continue; }
      if (!removed) {
        const k = `${qt.vendorRFQ}|${qt.supplier}`;
        if (currentPer.has(k)) { m.problems.stop('quote.one_current', `${at}: a second current quote of its supplier on ${rfq.rfqNumber} (the platform keeps one, with its revisions)`); continue; }
        currentPer.add(k);
      }
      const rfqId = m.id('vendorrfqs', rfq._id);
      b.doc({ id, docType: 'QT', number: qt.quoteNumber, status: removed ? 'removed' : 'current', createdBy: m.user(qt.createdBy, `${at} (created by)`), createdAt: qt.createdAt, updatedAt: qt.updatedAt, source: { collection: 'vendorquotes', id: String(qt._id), status: removed ? 'deleted' : String(qt.quoteStatus) }, from: [{ id: rfqId, relation: 'quoted_as' }] });
      const gst = num(qt.totalGst);
      const inter = qt.isInterState ?? qt.taxBasis?.isInterState;
      if (inter === undefined || inter === null) { m.problems.stop('quote.gst', `${at}: it does not say whether the supply is inter-state`); continue; }
      // The current app keeps a quote's GST as one figure: CGST and SGST are its halves (rule quote.gst)
      const cgst = inter ? 0 : round(gst / 2, 2);
      const charges = num(qt.freightCharges) + num(qt.packingCharges) + num(qt.otherCharges);
      quoteRows.push({
        id, tenantId: m.tenantId, docId: id, rfqId, supplierId, revision: Math.max(1, num(qt.revision) + 1), status: removed ? 'removed' : 'current',
        validUntil: day(qt.validUntil) ?? day(qt.quoteDate) ?? localDay(m.cfg.goLive), paymentTerms: text(qt.paymentTerms) ?? text(rfq.paymentTerms) ?? 'as_agreed', isInterState: !!inter,
        discountPercent: '0', freightCharges: dec(num(qt.freightCharges), 2), packingCharges: dec(num(qt.packingCharges), 2), otherCharges: dec(num(qt.otherCharges), 2),
        taxableAmount: dec(num(qt.subtotal), 2), cgstAmount: dec(cgst, 2), sgstAmount: dec(inter ? 0 : round(gst - cgst, 2), 2), igstAmount: dec(inter ? gst : 0, 2), totalAmount: dec(num(qt.grandTotal), 2),
        gstCreditable: qt.taxBasis?.gstCreditable ?? qt.itcEligible ?? true, landedAmount: dec(qt.landedTotal !== undefined ? num(qt.landedTotal) : num(qt.subtotal) + charges, 2),
        source: quoteSource(qt.submittedVia), linkId: null, contactName: null, removedReason: removed ? (text(qt.rejectionReason) ?? 'Removed in the current app') : null,
        createdBy: m.user(qt.createdBy, `${at} (created by)`), createdAt: qt.createdAt ?? m.cfg.goLive,
      });
      for (const line of qt.items ?? []) {
        // A line the supplier marked not available is no quote line (rule quote.lines)
        if (line.isAvailable === false) continue;
        const key = String(line.rfqItemId ?? (rfq.items?.[line.rfqItemIndex]?._id ?? `${rfq._id}:${line.rfqItemIndex}`));
        const rl = rfqLineOf.get(key);
        if (!rl) { m.problems.stop('quote.lines', `${at}: its line for ${line.itemName} names no line of ${rfq.rfqNumber}`); continue; }
        const uom = unitName(line.unit) ?? rl.uom;
        if (uom !== rl.uom) { m.problems.stop('quote.lines', `${at}: ${line.itemName} quoted in ${uom}, the RFQ asks in ${rl.uom}`); continue; }
        const quantity = num(line.quotedQty ?? line.requestedQty);
        quoteLineRows.push({
          id: m.id('vendorquotes.items', line._id ?? `${qt._id}:${line.rfqItemIndex}`), tenantId: m.tenantId, quoteId: id, rfqLineId: rl.id, quantity: dec(quantity, 3), uom, rate: dec(num(line.rate), 4),
          discountPercent: dec(num(line.discountPercent), 2), gstPercent: dec(num(line.gstPercent), 2), deliveryDays: optNum(line.deliveryDays), taxableAmount: dec(num(line.amount), 2),
          gstAmount: dec(num(line.gstAmount), 2), amount: dec(num(line.totalAmount), 2), landedAmount: dec(line.landedUnitCost !== undefined ? num(line.landedUnitCost) * quantity : num(line.amount), 2),
        });
      }
    }
    b.rows(quotes, quoteRows); b.rows(quoteLines, quoteLineRows);

    // Quotation reviews: registered here, their comparison made by the platform from the moved quotes (rule review.comparison)
    for (const qr of m.src.all('quotationreviews')) {
      b.read += 1;
      const at = `Quotation review ${qr.csNumber} (${qr._id})`;
      const rfq = m.src.byId('vendorrfqs', qr.vendorRFQ);
      if (!rfq) { m.problems.stop('reference.dangling', `${at} names RFQ ${qr.vendorRFQ}, which the current app does not have`); continue; }
      let status = mapStatus(m, 'review.status', REVIEW_STATUS, qr.status, qr, at, 'cancelled');
      if (!status) continue;
      // Reopened by the current app when its PO was cancelled: the platform gives the need back to the MR instead (rule review.reopened)
      if (status === 'pending' && qr.sentForPoAt) { status = 'sent_for_po'; b.note(`${at}: pending again in the current app after its PO was cancelled: moved as sent for PO (the need is back on the MR)`); }
      const id = m.id('quotationreviews', qr._id);
      const rfqId = m.id('vendorrfqs', rfq._id);
      b.doc({ id, docType: 'QR', number: qr.csNumber, status, createdBy: m.user(qr.createdBy ?? qr.sentBy, `${at} (created by)`), createdAt: qr.createdAt, updatedAt: qr.updatedAt, source: { collection: 'quotationreviews', id: String(qr._id), status: isDeleted(qr) ? 'deleted' : String(qr.status) }, from: [{ id: rfqId, relation: 'reviewed_in' }] });
      reviews.push({ rfqId, row: { id, tenantId: m.tenantId, rfqId, companyId: m.companyId, plantId: m.plantId, version: Math.max(1, num(qr.version)), sentBy: m.user(qr.sentBy, `${at} (sent by)`), sentForPoAt: status === 'sent_for_po' ? dateOf(qr.sentForPoAt) : null, sentForPoBy: status === 'sent_for_po' ? m.user(qr.sentForPoBy, `${at} (sent for PO by)`) : null, createdAt: dateOf(qr.sentAt) ?? qr.createdAt ?? m.cfg.goLive } });
      if (num(qr.version) > 1) b.note(`${at}: version ${qr.version}; its earlier versions (the current app's snapshots) are not moved as versions, their remarks are in its history (rule review.versions)`);
      // The reviewer's choices: the RFQ's awards, on its latest review
      const latest = [...(reviewsByRfq.get(String(rfq._id)) ?? [])].sort((a, x) => num(x.version) - num(a.version) || (dateOf(x.createdAt)?.getTime() ?? 0) - (dateOf(a.createdAt)?.getTime() ?? 0))[0];
      if (latest && String(latest._id) === String(qr._id)) {
        for (const a of rfq.awards ?? []) {
          const rl = rfqLineOf.get(String(rfq.items?.[a.rfqItemIndex]?._id ?? `${rfq._id}:${a.rfqItemIndex}`));
          if (!rl) { m.problems.stop('review.awards', `${at}: an award names RFQ line ${a.rfqItemIndex}, which it does not have`); continue; }
          const quoteId = m.ref('vendorquotes', a.quote, `${at}'s award`);
          const supplierId = m.ref('suppliers', a.supplier, `${at}'s award`);
          if (!quoteId || !supplierId) continue;
          awardRows.push({ id: m.id('vendorrfqs.awards', `${rfq._id}:${a.rfqItemIndex}:${a.supplier}`), tenantId: m.tenantId, reviewId: id, rfqLineId: rl.id, quoteId, supplierId, quantity: dec(num(a.awardedQty ?? a.quantity) * rl.factor, 3), awardedBy: m.user(qr.selectedBy ?? rfq.selectedBy, `${at} (awarded by)`), awardedAt: dateOf(a.awardedAt) ?? dateOf(qr.selectedAt) ?? m.cfg.goLive });
        }
      }
    }
    b.run('quotation reviews: their comparison, made by the platform', async (tx, tenantId) => {
      for (const r of reviews) {
        const comparison = await m.platform().comparison(tx, tenantId, r.rfqId);
        await tx.insert(quotationReviews).values({ ...r.row, comparison }).onConflictDoNothing({ target: quotationReviews.id });
      }
    });
    b.rows(reviewAwards, awardRows);
    return b.build();
  },
};

// ---- Purchase orders
const poStep: Step = {
  type: 'po',
  label: 'Purchase orders (PO) and their lines',
  plan: (m) => {
    const b = m.builder('po', 'Purchase orders (PO) and their lines');
    const poRows: Record<string, unknown>[] = []; const lineRows: Record<string, unknown>[] = []; const versions: Record<string, unknown>[] = [];
    for (const po of m.src.all('purchaseorders')) {
      b.read += 1;
      const at = `PO ${po.poNumber ?? '(draft)'} (${po._id})`;
      if (po.poStatus === 'supplier_rejected' && !isDeleted(po)) { m.problems.stop('po.status', `${at}: refused by its supplier in the current app (the platform has no such status): cancel it there, or send it again, before the move`); continue; }
      const deletedPo = deletedDraft(po, 'poStatus');
      const status = deletedPo ? 'draft' : mapStatus(m, 'po.status', PO_STATUS, po.poStatus, po, at, 'cancelled');
      if (!status) continue;
      const id = m.id('purchaseorders', po._id);
      const supplierId = m.ref('suppliers', po.supplier, `${at}'s supplier`);
      if (!supplierId) continue;
      const kind = text(po.source?.kind) ?? (po.quotationReview ? 'rfq' : 'manual');
      if (!['rfq', 'old_quote', 'rate_contract', 'last_purchase', 'supplier_master', 'manual'].includes(kind)) { m.problems.stop('po.source', `${at}: source "${kind}"`); continue; }
      const sourceQuote = po.sourceQuote ? m.src.byId('vendorquotes', po.sourceQuote) : null;
      if (kind === 'old_quote' && !sourceQuote) { m.problems.stop('po.source', `${at}: made from an earlier quote it does not name`); continue; }
      const reviewId = po.quotationReview ? m.ref('quotationreviews', po.quotationReview, `${at}'s quotation review`) : null;
      const number = text(po.poNumber);
      if (status !== 'draft' && !number) { m.problems.stop('po.number', `${at}: a ${po.poStatus} PO without its number`); continue; }
      const mrFrom = (po.materialRequisitions ?? []).map((x: string) => ({ id: m.ref('materialrequisitions', x, `${at}'s MR`), relation: 'ordered_as' }));
      const from = [...(kind === 'old_quote' && sourceQuote ? [{ id: m.id('vendorquotes', sourceQuote._id), relation: 'ordered_as' }, ...mrFrom] : reviewId ? [{ id: reviewId, relation: 'ordered_as' }] : mrFrom), ...amendedFrom(m, 'purchaseorders', po, at)];
      b.doc({ id, docType: 'PO', number, status, createdBy: m.user(po.createdBy, `${at} (created by)`), createdAt: po.createdAt, updatedAt: po.updatedAt, source: { collection: 'purchaseorders', id: String(po._id), status: isDeleted(po) ? 'deleted' : String(po.poStatus) }, from });
      const sup = m.src.byId('suppliers', po.supplier) ?? {};
      const snap = po.supplierSnapshot;
      const gstin = text(snap?.gstNo ?? po.supplierGstNo);
      let stateCode: string | null = null;
      try { stateCode = gstin ? stateCodeOf(gstin) : null; } catch { stateCode = null; }
      // Frozen when it was sent: the current app's own snapshot (rule po.snapshots)
      const supplierSnapshot = status === 'draft' ? null : { name: text(snap?.name) ?? sup.supplierName ?? null, code: sup.supplierCode ?? null, gstin, stateCode, address: text(snap?.address ?? po.supplierAddress), email: text(snap?.email), phone: text(po.contactPhone) ?? text(sup.phoneNo), movedFrom: 'the current app (frozen when it was sent)' };
      const companySnapshot = status === 'draft' || !po.companySnapshot ? null : { name: text(po.companySnapshot.name), legalName: null, gstin: text(po.companySnapshot.gstin), movedFrom: 'the current app (frozen when it was sent)' };
      const hold = po.hold ?? {};
      const held = !!hold.active && !['cancelled', 'received', 'closed'].includes(status);
      poRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, supplierId, source: kind, reviewId, rfqId: po.linkedRfq ? m.ref('vendorrfqs', po.linkedRfq, `${at}'s RFQ`) : null,
        sourceQuoteId: kind === 'old_quote' && sourceQuote ? m.id('vendorquotes', sourceQuote._id) : null, sourceRef: kind === 'old_quote' && sourceQuote ? sourceQuote.quoteNumber : null,
        sourceReason: kind === 'old_quote' ? (text(po.source?.reason) ?? null) : null, paymentTerms: text(po.paymentTerms) ?? 'as_agreed', termsLocked: !!po.sourceQuote,
        deliveryDate: day(po.expectedDeliveryDate), modeOfTransport: text(po.modeOfTransport), remarks: text(po.remarks), isInterState: !!po.isInterState, discountPercent: dec(num(po.discountPercent), 2),
        freightCharges: dec(num(po.freightCharges), 2), packingCharges: dec(num(po.packingCharges), 2), otherCharges: dec(num(po.otherCharges), 2), taxableAmount: dec(num(po.taxableAmount ?? po.subtotal), 2),
        cgstAmount: dec(num(po.cgstAmount), 2), sgstAmount: dec(num(po.sgstAmount), 2), igstAmount: dec(num(po.igstAmount), 2), totalAmount: dec(num(po.totalAmount), 2),
        supplierSnapshot, companySnapshot, sentAt: status === 'draft' ? null : dateOf(po.sentToVendorAt ?? po.submittedAt), sentVia: status === 'draft' ? null : text(po.sentVia),
        onHold: held, holdReason: held ? text(hold.reason) : null, heldAt: held ? dateOf(hold.at) : null, heldBy: held ? m.user(hold.by, `${at} (held by)`) : null,
        createdBy: m.user(po.createdBy, `${at} (created by)`), createdAt: po.createdAt ?? m.cfg.goLive, updatedAt: po.updatedAt ?? po.createdAt ?? m.cfg.goLive,
        deletedAt: deletedPo ? (dateOf(po.deletedAt) ?? dateOf(po.updatedAt) ?? m.cfg.goLive) : null, deletedBy: deletedPo ? m.user(po.deletedBy ?? po.updatedBy, `${at} (deleted by)`) : null,
        revision: Math.max(0, num(po.revision)), revisionOpen: false, revisionReason: num(po.revision) > 0 ? text(po.revisionReason) : null,
      });
      // The versions sent (rule po.versions): each earlier revision as the current app froze it, then the current one
      if (status !== 'draft') {
        const versionRows = (po.revisions ?? []).map((v: Doc) => ({
          id: m.id('purchaseorders.revisions', `${po._id}:${v.revision}`), tenantId: m.tenantId, poId: id, revision: num(v.revision), reason: text(v.replacedReason),
          head: { movedFrom: 'the current app (its snapshot of that version)', number: v.snapshot?.poNumber ?? po.poNumber, paymentTerms: v.snapshot?.paymentTerms ?? null, deliveryDate: day(v.snapshot?.expectedDeliveryDate),
            taxableAmount: optNum(v.snapshot?.taxableAmount), cgstAmount: optNum(v.snapshot?.cgstAmount), sgstAmount: optNum(v.snapshot?.sgstAmount), igstAmount: optNum(v.snapshot?.igstAmount), totalAmount: optNum(v.totalAmount ?? v.snapshot?.totalAmount) },
          lines: ((v.snapshot?.items ?? []) as Doc[]).map((l, i) => ({ lineNo: i + 1, itemName: l.itemName, quantity: optNum(l.quantity), uom: unitName(l.unit), rate: optNum(l.rate), gstPercent: optNum(l.gstPercent), taxableAmount: optNum(l.taxableAmount), amount: optNum(l.amount) })),
          sentVia: text(v.snapshot?.sentVia), sentBy: m.user(v.snapshot?.updatedBy ?? po.createdBy, `${at} revision ${v.revision} (sent by)`), sentAt: dateOf(v.sentToVendorAt) ?? dateOf(v.replacedAt) ?? po.createdAt ?? m.cfg.goLive,
        }));
        versionRows.push({
          id: m.id('purchaseorders.revisions', `${po._id}:${num(po.revision)}`), tenantId: m.tenantId, poId: id, revision: num(po.revision), reason: num(po.revision) > 0 ? text(po.revisionReason) : null,
          head: { movedFrom: 'the current app (the PO as it stands)', number: po.poNumber, paymentTerms: text(po.paymentTerms), deliveryDate: day(po.expectedDeliveryDate), taxableAmount: num(po.taxableAmount ?? po.subtotal), cgstAmount: num(po.cgstAmount), sgstAmount: num(po.sgstAmount), igstAmount: num(po.igstAmount), totalAmount: num(po.totalAmount) },
          lines: ((po.items ?? []) as Doc[]).map((l, i) => ({ lineNo: i + 1, itemName: l.itemName, quantity: num(l.quantity), uom: unitName(l.unit), rate: num(l.rate), gstPercent: num(l.gstPercent), taxableAmount: num(l.taxableAmount), amount: num(l.amount) })),
          sentVia: text(po.sentVia), sentBy: m.user(po.updatedBy ?? po.createdBy, `${at} (sent by)`), sentAt: dateOf(po.sentToVendorAt ?? po.submittedAt) ?? po.createdAt ?? m.cfg.goLive,
        });
        const seenRev = new Set<number>();
        versions.push(...versionRows.filter((v: { revision: number }) => (seenRev.has(v.revision) ? false : (seenRev.add(v.revision), true))));
      }
      (po.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        const item = itemOf(m, line, lat);
        if (!item) return;
        const q = stockQty(m, line, num(line.quantity), lat, item);
        if (!q) return;
        const received = num(line.receivedQty) * q.factor;
        const closedShort = num(line.shortClosedQty) * q.factor;
        const lineStatus = status === 'cancelled' ? 'cancelled' : received >= q.stock - 1e-9 ? 'received' : closedShort > 0 && received + closedShort >= q.stock - 1e-9 ? 'closed_short' : received > 0 ? 'partially_received' : 'open';
        const key = line._id ?? `${po._id}:${i}`;
        const lineId = m.id('purchaseorders.items', key);
        lineRows.push({
          id: lineId, tenantId: m.tenantId, poId: id, lineNo: i + 1, itemId: item.id, mrLineId: line.mrItemId ? m.id('materialrequisitions.items', line.mrItemId) : null, rfqLineId: line.rfqItemId ? m.id('vendorrfqs.items', line.rfqItemId) : null,
          quantity: qtyIn(line.quantity), uom: q.uom, quantityStock: dec(q.stock, 3), factor: dec(q.factor > 0 ? q.factor : 1, 6), rate: dec(num(line.rate), 4), rateLocked: !!po.sourceQuote, discountPercent: dec(num(line.discountPercent), 2), gstPercent: dec(num(line.gstPercent), 2),
          taxableAmount: dec(num(line.taxableAmount), 2), gstAmount: dec(num(line.cgstAmount) + num(line.sgstAmount) + num(line.igstAmount), 2), amount: dec(num(line.amount), 2),
          receivedStock: dec(received, 3), closedShortStock: dec(closedShort, 3), status: lineStatus,
          // In the line's own unit as the current app keeps them (the PO history in the order unit, rule po.order_unit)
          receivedQty: dec(num(line.receivedQty), 3), closedShortQty: dec(num(line.shortClosedQty), 3),
        });
        b.map('purchaseorders.items', key, 'po_lines', lineId);
      });
    }
    b.rows(purchaseOrders, poRows); b.rows(poLines, lineRows); b.rows(poVersions, versions);
    return b.build();
  },
};

// ---- GRNs, QC, purchase returns, debit notes
/** A material document for a posting the current app made: no lines (its stock is in the opening stock) */
export const historicalPosting = (b: Builder, m: Move, key: string, number: string, referenceDocId: string, at: Date | null, userId: string | null, reason: string): string => {
  const id = m.id('historical_posting', key);
  b.doc({ id, docType: 'MATDOC', number, status: 'posted', createdBy: userId, createdAt: at, updatedAt: at, source: { collection: 'inventorytransactions', id: key, status: 'posted' }, from: [{ id: referenceDocId, relation: 'posted_as' }] });
  b.row(materialDocuments, { id, tenantId: m.tenantId, companyId: m.companyId, postingDate: localDay(at ?? m.cfg.goLive), moment: at ?? m.cfg.goLive, referenceDocId, idempotencyKey: `data-move:${key}`, reason, userId, createdAt: at ?? m.cfg.goLive });
  return id;
};

/** Per GRN line (by the current app's line _id): what a return and the opening stock need of it */
export interface GrnLineInfo { id: string; factor: number; location: string; batch: string; quarantineLoc: string | null; poLineId: string; itemId: string; stockUom: string; uom: string; quarantineBatch: string }

export const grnLineIndex = (m: Move): Map<string, GrnLineInfo> => {
  const out = new Map<string, GrnLineInfo>();
  const quarantine = m.src.all('inventorylocations').filter((l) => l.locationType === 'quarantine').sort((a, x) => String(a.locationCode).localeCompare(String(x.locationCode)));
  for (const grn of m.src.all('grns')) {
    const txns = m.src.all('inventorytransactions').filter((t) => String(t.referenceId) === String(grn._id) && t.movementType === 'to_quarantine');
    (grn.items ?? []).forEach((line: Doc, i: number) => {
      const key = String(line._id ?? `${grn._id}:${i}`);
      const location = String(line.storageLocation ?? grn.receivingWarehouse ?? '');
      const qb = text(line.quarantineBatch) ?? `QC-${grn.grnNumber}`;
      const t = txns.find((x) => String(x.batchNumber) === qb);
      const ql = t ? String(t.toLocation ?? t.location) : quarantine[0] ? String(quarantine[0]._id) : null;
      const it = itemOf(m, line, `GRN ${grn.grnNumber} line ${i + 1}`);
      out.set(key, {
        id: m.id('grns.items', key), factor: Number(line.conversionFactor) > 0 ? Number(line.conversionFactor) : 1, location: m.id('inventorylocations', location),
        batch: text(line.batchNumber) ?? String(grn.grnNumber), quarantineLoc: ql, poLineId: m.id('purchaseorders.items', line.poItemId ?? `${grn.purchaseOrder}:${line.poItemIndex}`),
        itemId: it?.id ?? '', stockUom: it?.stockUom ?? '', uom: unitName(line.unit) ?? it?.stockUom ?? '', quarantineBatch: qb,
      });
    });
  }
  return out;
};

const receivingStep: Step = {
  type: 'receiving',
  label: 'GRNs with their QC, purchase returns and debit notes',
  plan: (m) => {
    const b = m.builder('receiving', 'GRNs with their QC, purchase returns and debit notes');
    const info = grnLineIndex(m);
    const grnRows: Record<string, unknown>[] = []; const grnLineRows: Record<string, unknown>[] = []; const inspRows: Record<string, unknown>[] = []; const inspLineRows: Record<string, unknown>[] = [];
    // The QCs in the order they were recorded (their sequence orders the replacement rule)
    const grnList = [...m.src.all('grns')].sort((a, x) => (dateOf(a.qualityCheckDate ?? a.createdAt)?.getTime() ?? 0) - (dateOf(x.qualityCheckDate ?? x.createdAt)?.getTime() ?? 0));
    for (const grn of grnList) {
      b.read += 1;
      const at = `GRN ${grn.grnNumber} (${grn._id})`;
      const status = mapStatus(m, 'grn.status', GRN_STATUS, grn.grnStatus, grn, at, 'cancelled');
      if (!status) continue;
      const id = m.id('grns', grn._id);
      const poId = m.ref('purchaseorders', grn.purchaseOrder, `${at}'s PO`);
      const supplierId = m.ref('suppliers', grn.supplier, `${at}'s supplier`);
      if (!poId || !supplierId) continue;
      const locations = [...new Set((grn.items ?? []).map((l: Doc) => String(l.storageLocation ?? grn.receivingWarehouse ?? '')).filter(Boolean))];
      if (locations.length !== 1) { m.problems.stop('grn.location', `${at}: its lines are put at ${locations.length ? 'several' : 'no'} storage locations (the platform's GRN has one)`); continue; }
      const storageLocationId = m.ref('inventorylocations', locations[0], `${at}'s storage location`);
      if (!storageLocationId) continue;
      const qcDone = status === 'qc_done';
      // QC recorded, not posted yet (qc_passed / qc_failed): its goods wait in quality stock as on the platform (rule grn.qc_recorded)
      const qcRecorded = status === 'qc_passed' || status === 'qc_failed';
      const waiting = status === 'sent_to_qc' || qcRecorded;
      const postingId = qcDone ? m.id('historical_posting', `${grn._id}:qc`) : null;
      const gateEntryId = grn.gateEntry ? m.ref('gateentries', grn.gateEntry, `${at}'s gate entry`) : null;
      b.doc({ id, docType: 'GRN', number: grn.grnNumber, status, createdBy: m.user(grn.createdBy, `${at} (created by)`), createdAt: grn.createdAt, updatedAt: grn.updatedAt, source: { collection: 'grns', id: String(grn._id), status: isDeleted(grn) ? 'deleted' : String(grn.grnStatus) }, from: [{ id: poId, relation: 'received_as' }, ...(gateEntryId ? [{ id: gateEntryId, relation: 'received_as' }] : []), ...amendedFrom(m, 'grns', grn, at)] });
      grnRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, poId, supplierId, storageLocationId, receiptDate: day(grn.receiptDate) ?? day(grn.createdAt), challanNo: text(grn.challanNumber), challanDate: day(grn.challanDate),
        vehicleNo: text(grn.vehicleNumber), lrNo: text(grn.lrNumber), remarks: text(grn.remarks), createdBy: m.user(grn.createdBy, `${at} (created by)`),
        sentToQcAt: waiting || qcDone ? dateOf(grn.qcSubmittedAt ?? grn.createdAt) : null, sentToQcBy: waiting || qcDone ? m.user(grn.qcSubmittedBy ?? grn.createdBy, `${at} (sent to QC by)`) : null,
        // A GRN waiting for QC or its posting: its receipt into quality stock is posted at the move (steps/stock.ts), so its QC, post or cancel works
        receiptDocId: waiting ? m.id('grn_receipt', String(grn._id)) : null, reversalDocId: null, gateEntryId,
        postedDocId: postingId, postedAt: qcDone ? dateOf(grn.postedAt ?? grn.qualityCheckDate) : null, postedBy: qcDone ? m.user(grn.postedBy ?? grn.qualityCheckedBy, `${at} (posted by)`) : null, qcRound: 1,
        createdAt: grn.createdAt ?? m.cfg.goLive, updatedAt: grn.updatedAt ?? grn.createdAt ?? m.cfg.goLive,
      });
      const lines: { line: Doc; i: number; g: GrnLineInfo }[] = [];
      (grn.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        const item = itemOf(m, line, lat);
        if (!item) return;
        const q = stockQty(m, line, num(line.receivedQty), lat, item);
        if (!q) return;
        const key = String(line._id ?? `${grn._id}:${i}`);
        const g = info.get(key)!;
        grnLineRows.push({
          id: g.id, tenantId: m.tenantId, grnId: id, lineNo: i + 1, poLineId: g.poLineId, itemId: item.id, quantity: qtyIn(line.receivedQty), uom: q.uom, receivedStock: dec(q.stock, 3),
          challanQuantity: optNum(line.challanQty) === null ? null : qtyIn(line.challanQty), varianceReason: text(line.varianceReason), varianceNote: null, supplierBatch: text(line.batchNumber) ?? '', batch: g.batch,
          expiryDate: day(line.expiryDate), expiryFrom: line.expiryDate ? 'supplier' : null,
        });
        b.map('grns.items', key, 'grn_lines', g.id);
        lines.push({ line, i, g });
      });
      if (qcDone || qcRecorded) {
        // The QC as the current app recorded it (accepted + rejected = received, rule grn.qc)
        const txns = m.src.all('inventorytransactions').filter((t) => String(t.referenceId) === String(grn._id) && t.referenceType === 'GRN' && !String(t.referenceNumber ?? '').startsWith('PR-'));
        const ids = txns.map((t) => String(t.transactionId)).sort();
        const docId = qcDone ? historicalPosting(b, m, `${grn._id}:qc`, ids[0] ?? `${grn.grnNumber}-QC`, id, dateOf(grn.postedAt ?? grn.qualityCheckDate), m.user(grn.postedBy ?? grn.qualityCheckedBy, `${at} (posted by)`),
          `Posted in the current app (${ids.join(', ') || 'no transaction id'}): its stock is in the opening stock of the move`) : null;
        const inspId = m.id('grn_inspection', String(grn._id));
        const rejectLoc = lines.find(({ line }) => num(line.rejectedQty) > 0)?.g.quarantineLoc ?? null;
        inspRows.push({ id: inspId, tenantId: m.tenantId, grnId: id, inspectedBy: m.user(grn.qualityCheckedBy, `${at} (inspected by)`), inspectedOn: day(grn.qualityCheckDate) ?? day(grn.postedAt) ?? day(grn.createdAt), notes: text(grn.qualityCheckNotes), rejectLocationId: rejectLoc ? m.id('inventorylocations', rejectLoc) : null, materialDocId: docId, createdAt: dateOf(grn.qualityCheckDate) ?? grn.createdAt ?? m.cfg.goLive });
        for (const { line, i, g } of lines) {
          const received = num(line.receivedQty); const accepted = num(line.acceptedQty); const rejected = num(line.rejectedQty);
          if (num(line.sampleDestroyedQty) > 0 || Math.abs(accepted + rejected - received) > 1e-6) { m.problems.stop('grn.qc', `${at} line ${i + 1}: accepted ${accepted} + rejected ${rejected} is not the ${received} received${num(line.sampleDestroyedQty) ? ` (${line.sampleDestroyedQty} destroyed as samples)` : ''}`); continue; }
          inspLineRows.push({ id: m.id('grn_inspection.lines', String(line._id ?? `${grn._id}:${i}`)), tenantId: m.tenantId, inspectionId: inspId, grnLineId: g.id, acceptedStock: dec(accepted * g.factor, 3), rejectedStock: dec(rejected * g.factor, 3), acceptedQty: dec(accepted, 3), rejectedQty: dec(rejected, 3), rejectionReasonId: rejected > 0 ? movedReason(m, b, 'grn_reject', text(line.rejectionReasonCode) ?? text(line.rejectionReason) ?? 'other') : null, rejectionNote: rejected > 0 ? text(line.rejectionReason) : null, remarks: text(line.qcRemarks) });
        }
      }
    }
    b.rows(grns, grnRows); b.rows(grnLines, grnLineRows); b.rows(grnInspections, inspRows); b.rows(grnInspectionLines, inspLineRows);

    // Purchase returns (only from a GRN's QC)
    const prRows: Record<string, unknown>[] = []; const prLineRows: Record<string, unknown>[] = [];
    const prOf = new Map<string, { id: string; lines: (Doc & { lineId: string; g: GrnLineInfo })[] }>();
    for (const pr of m.src.all('purchasereturns')) {
      b.read += 1;
      const at = `Purchase return ${pr.returnNumber} (${pr._id})`;
      let status = mapStatus(m, 'return.status', RETURN_STATUS, pr.returnStatus, pr, at, 'closed');
      if (!status) continue;
      if (pr.closedAt && status !== 'draft') status = 'closed';
      const grn = m.src.byId('grns', pr.grn);
      if (!grn) { m.problems.stop('return.grn', `${at}: it names no GRN the current app has (the platform's returns come from a GRN's QC)`); continue; }
      const id = m.id('purchasereturns', pr._id);
      const grnId = m.id('grns', grn._id);
      const poId = m.ref('purchaseorders', pr.purchaseOrder, `${at}'s PO`);
      const supplierId = m.ref('suppliers', pr.supplier, `${at}'s supplier`);
      if (!poId || !supplierId) continue;
      const d = pr.decision ?? {};
      const decisionType = d.type === 'replacement' ? 'replacement' : d.type === 'debit_note' ? 'debit_note' : null;
      b.doc({ id, docType: 'PRET', number: pr.returnNumber, status, createdBy: m.user(pr.createdBy, `${at} (created by)`), createdAt: pr.createdAt, updatedAt: pr.updatedAt, source: { collection: 'purchasereturns', id: String(pr._id), status: isDeleted(pr) ? 'deleted' : String(pr.returnStatus) }, from: [{ id: grnId, relation: 'rejected_goods' }] });
      // A re-order MR it raised (rule return.reorder): the flow return → MR
      if (pr.urgentRequisition && m.src.byId('materialrequisitions', pr.urgentRequisition)) b.link(id, m.id('materialrequisitions', pr.urgentRequisition), 'reordered_as');
      prRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, grnId, poId, supplierId, raisedSeq: 0, isInterState: !!pr.isInterState,
        taxableAmount: dec(num(pr.subtotal), 2), cgstAmount: dec(num(pr.cgstAmount), 2), sgstAmount: dec(num(pr.sgstAmount), 2), igstAmount: dec(num(pr.igstAmount), 2), totalAmount: dec(num(pr.totalAmount), 2),
        sentAt: dateOf(pr.sentToVendorAt), sentBy: pr.sentToVendorAt ? m.user(pr.sentToVendorBy, `${at} (sent by)`) : null, sentVia: pr.sentToVendorAt ? (pr.emailStatus === 'sent' ? 'email' : 'manual') : null,
        decision: decisionType, decisionAt: decisionType ? dateOf(d.at) : null, decisionBy: decisionType ? m.user(d.by, `${at} (decision recorded by)`) : null, decisionRemarks: text(pr.resolutionRemarks),
        promisedDate: day(d.promisedDate), debitNoteId: pr.debitNote ? m.ref('debitnotes', pr.debitNote, `${at}'s debit note`) : null,
        dispatchDate: day(pr.dispatchDate), dispatchChallanNo: text(pr.dispatchChallanNo), dispatchVehicleNo: text(pr.vehicleNumber), dispatchLrNo: text(pr.lrNumber), dispatchDocId: null,
        dispatchedBy: null, closedAt: status === 'closed' ? (dateOf(pr.closedAt) ?? dateOf(pr.cancelledAt) ?? dateOf(pr.updatedAt)) : null,
        closeReason: status === 'closed' && (pr.returnStatus === 'cancelled' || isDeleted(pr)) ? `Cancelled in the current app: ${text(pr.cancellationReason) ?? '(no reason given)'}` : null,
        createdBy: m.user(pr.createdBy, `${at} (created by)`), createdAt: pr.createdAt ?? m.cfg.goLive, updatedAt: pr.updatedAt ?? pr.createdAt ?? m.cfg.goLive,
      });
      if (pr.dispatchDate) historicalPosting(b, m, `${pr._id}:dispatch`, `${pr.returnNumber}-OUT`, id, dateOf(pr.dispatchDate), m.user(pr.updatedBy ?? pr.createdBy, `${at} (dispatched by)`), 'The goods sent back in the current app: that stock is already out of the opening stock of the move');
      const debited: (Doc & { lineId: string; g: GrnLineInfo })[] = [];
      (pr.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        const g = info.get(String(line.grnItemId ?? `${grn._id}:${line.grnItemIndex}`));
        if (!g) { m.problems.stop('return.lines', `${lat}: it names a GRN line that is not moved`); return; }
        const f = g.factor;
        const lineId = m.id('purchasereturns.items', line._id ?? `${pr._id}:${i}`);
        prLineRows.push({
          id: lineId, tenantId: m.tenantId, returnId: id, lineNo: i + 1, grnLineId: g.id, poLineId: g.poLineId, itemId: g.itemId, rejectedStock: dec(num(line.rejectedQty) * f, 3),
          rejectedQty: dec(num(line.rejectedQty), 3), settledQty: dec(num(line.keptQty) + num(line.shortClosedQty) + num(line.scrapClosedQty), 3),
          rejectionReasonId: movedReason(m, b, 'grn_reject', text(line.rejectionReasonCode) ?? text(line.rejectionReason) ?? 'other'), keptStock: dec(num(line.keptQty) * f, 3), retestStock: dec(num(line.retestQty) * f, 3), retestPassedStock: '0',
          scrappedStock: dec(num(line.scrappedQty) * f, 3), returnedStock: dec(pr.dispatchDate ? num(line.returnQty) * f : 0, 3), debitedStock: dec(num(line.shortClosedQty) * f, 3),
          scrapClosedStock: dec(num(line.scrapClosedQty) * f, 3), unitValue: dec(num(line.taxableRate ?? line.rate) / f, 6), gstPercent: dec(num(line.gstPercent), 2),
          blockedLocationId: g.quarantineLoc ? m.id('inventorylocations', g.quarantineLoc) : g.location, blockedBatch: g.quarantineBatch, keepLocationId: g.location, keepBatch: g.batch,
        });
        if (num(line.shortClosedQty) > 0) debited.push({ ...line, lineId, g });
      });
      prOf.set(String(pr._id), { id, lines: debited });
    }
    b.rows(purchaseReturns, prRows); b.rows(purchaseReturnLines, prLineRows);
    // The QC that raised each return (its sequence: the replacement rule's order)
    b.run('purchase returns: the QC that raised them', async (tx) => {
      await tx.execute(sql`update purchase_returns pr set raised_seq = gi.seq from grn_inspections gi where gi.grn_id = pr.grn_id and pr.raised_seq = 0`);
    });

    // Debit notes: only from a purchase return (no manual debit notes)
    const dnRows: Record<string, unknown>[] = []; const dnLineRows: Record<string, unknown>[] = [];
    for (const dn of m.src.all('debitnotes')) {
      b.read += 1;
      const at = `Debit note ${dn.debitNoteNumber} (${dn._id})`;
      const status = mapStatus(m, 'debit_note.status', DEBIT_NOTE_STATUS, dn.debitNoteStatus, dn, at);
      if (!status) continue;
      const pr = prOf.get(String(dn.purchaseReturn));
      if (!pr) { m.problems.stop('debit_note.return', `${at}: it was not raised by a purchase return (the platform has no manual debit notes)`); continue; }
      const id = m.id('debitnotes', dn._id);
      const supplierId = m.ref('suppliers', dn.supplier, `${at}'s supplier`);
      const poId = m.ref('purchaseorders', dn.purchaseOrder, `${at}'s PO`);
      if (!supplierId || !poId) continue;
      const snap = dn.supplierSnapshot ?? {};
      b.doc({ id, docType: 'DN', number: dn.debitNoteNumber, status, createdBy: m.user(dn.createdBy, `${at} (created by)`), createdAt: dn.createdAt, updatedAt: dn.updatedAt, source: { collection: 'debitnotes', id: String(dn._id), status: String(dn.debitNoteStatus) }, from: [{ id: pr.id, relation: 'debited_as' }] });
      dnRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, returnId: pr.id, poId, supplierId, isInterState: !!dn.isInterState, taxableAmount: dec(num(dn.subtotal), 2),
        cgstAmount: dec(num(dn.cgstAmount), 2), sgstAmount: dec(num(dn.sgstAmount), 2), igstAmount: dec(num(dn.igstAmount), 2), totalAmount: dec(num(dn.totalAmount), 2),
        supplierSnapshot: { name: text(snap.name), gstin: text(snap.gstNo), address: text(snap.address), email: text(snap.email), movedFrom: 'the current app (as on the day it was raised)' },
        settledAt: status === 'settled' ? dateOf(dn.settledDate ?? dn.updatedAt) : null, settledBy: status === 'settled' ? m.user(dn.settledBy, `${at} (settled by)`) : null,
        settlementReference: status === 'settled' ? text(dn.settledAgainst) : null, settlementRemarks: status === 'settled' ? text(dn.settlementRemarks) : null,
        // A dispute the supplier raised (rule debit_note.dispute): its reason as the current app noted it
        disputeReason: status === 'disputed' ? (text(dn.disputeReason) ?? text(dn.remarks) ?? 'Disputed by the supplier in the current app') : null, disputedAt: status === 'disputed' ? dateOf(dn.disputedAt ?? dn.updatedAt) : null,
        disputedBy: status === 'disputed' ? m.user(dn.disputedBy ?? dn.updatedBy, `${at} (dispute recorded by)`) : null, cancelledAt: status === 'cancelled' ? dateOf(dn.cancelledAt ?? dn.updatedAt) : null,
        createdBy: m.user(dn.createdBy, `${at} (created by)`), createdAt: dn.createdAt ?? m.cfg.goLive,
      });
      if (dn.debitNoteStatus === 'partially_settled') b.note(`${at}: partly settled in the current app: moved as raised (the platform settles a debit note once)`);
      // Its lines: the return's debited lines in order, then the rest as charges (rule debit_note.lines)
      const items: Doc[] = dn.items ?? [];
      if (items.length < pr.lines.length) m.problems.stop('debit_note.lines', `${at}: ${pr.lines.length} return lines were debited, it has ${items.length} lines`);
      items.forEach((line, i) => {
        const g = pr.lines[i];
        const base = { id: m.id('debitnotes.items', line._id ?? `${dn._id}:${i}`), tenantId: m.tenantId, debitNoteId: id, lineNo: i + 1, taxableAmount: dec(num(line.amount), 2), gstPercent: dec(num(line.gstPercent), 2), cgstAmount: dec(num(line.cgstAmount), 2), sgstAmount: dec(num(line.sgstAmount), 2), igstAmount: dec(num(line.igstAmount), 2), amount: dec(num(line.amount) + num(line.cgstAmount) + num(line.sgstAmount) + num(line.igstAmount), 2) };
        if (g) {
          if (Math.abs(num(line.quantity) - num(g.shortClosedQty)) > 1e-6) m.problems.stop('debit_note.lines', `${at} line ${i + 1}: ${line.quantity} debited, its return line closed ${g.shortClosedQty} short`);
          dnLineRows.push({ ...base, kind: 'goods', description: text(line.description), returnLineId: g.lineId, poLineId: g.g.poLineId, itemId: g.g.itemId, quantity: dec(num(line.quantity), 3), quantityStock: dec(num(line.quantity) * g.g.factor, 3), uom: g.g.uom || g.g.stockUom || 'Nos', unitValue: dec(num(line.rate), 6) });
        } else {
          dnLineRows.push({ ...base, kind: 'charges', description: text(line.description) ?? 'Freight and charges on rejected goods', returnLineId: null, poLineId: null, itemId: null, quantity: '1', uom: null, unitValue: dec(num(line.amount), 6) });
        }
      });
    }
    b.rows(debitNotes, dnRows); b.rows(debitNoteLines, dnLineRows);
    return b.build();
  },
};

// ---- Stock adjustments and counts
const adjustmentStep: Step = {
  type: 'adjustments',
  label: 'Stock counts and stock adjustments',
  plan: (m) => {
    const b = m.builder('adjustments', 'Stock counts and stock adjustments');
    const countRows: Record<string, unknown>[] = []; const countLineRows: Record<string, unknown>[] = [];
    for (const au of m.src.all('inventoryaudits')) {
      b.read += 1;
      const at = `Stock count ${au.auditNumber} (${au._id})`;
      const status = mapStatus(m, 'count.status', COUNT_STATUS, au.auditStatus, au, at, 'cancelled');
      if (!status) continue;
      const id = m.id('inventoryaudits', au._id);
      const countType = String(au.auditType ?? 'full');
      if (!['full', 'partial', 'cycle', 'spot'].includes(countType)) { m.problems.stop('count.type', `${at}: count type "${au.auditType}"`); continue; }
      const done = ['pending_review', 'completed'].includes(status);
      b.doc({ id, docType: 'AUD', number: au.auditNumber, status, createdBy: m.user(au.createdBy, `${at} (created by)`), createdAt: au.createdAt, updatedAt: au.updatedAt, source: { collection: 'inventoryaudits', id: String(au._id), status: isDeleted(au) ? 'deleted' : String(au.auditStatus) } });
      countRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, title: text(au.auditTitle) ?? au.auditNumber, countType, countDate: day(au.auditDate) ?? day(au.createdAt),
        locationIds: (au.locations ?? []).map((l: unknown) => m.ref('inventorylocations', l, `${at}'s location`)).filter(Boolean), itemTypes: au.itemTypes ?? [], remarks: text(au.remarks),
        createdBy: m.user(au.createdBy, `${at} (created by)`), startedAt: status === 'draft' ? null : dateOf(au.startDate ?? au.createdAt), startedBy: status === 'draft' ? null : m.user(au.conductedBy ?? au.createdBy, `${at} (started by)`),
        submittedAt: done ? dateOf(au.endDate ?? au.updatedAt) : null, submittedBy: done ? m.user(au.conductedBy ?? au.createdBy, `${at} (submitted by)`) : null,
        completedAt: status === 'completed' ? dateOf(au.reviewedAt ?? au.updatedAt) : null, completedBy: status === 'completed' ? m.user(au.reviewedBy ?? au.supervisedBy ?? au.createdBy, `${at} (completed by)`) : null,
        reviewRemarks: text(au.reviewRemarks), adjustmentId: null, createdAt: au.createdAt ?? m.cfg.goLive, updatedAt: au.updatedAt ?? au.createdAt ?? m.cfg.goLive,
      });
      const seen = new Set<string>();
      (au.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        const item = itemOf(m, line, lat);
        const loc = m.ref('inventorylocations', line.location, `${lat}'s location`);
        if (!item || !loc) return;
        const batch = text(line.batchNumber) ?? '';
        const stockType = stockTypeAt(m, line.location);
        const k = `${loc}|${item.id}|${batch}|${stockType}`;
        if (seen.has(k)) { m.problems.stop('count.lines', `${lat}: the same lot is on the count twice`); return; }
        seen.add(k);
        const counted = line.countStatus === 'pending' ? null : optNum(line.physicalQty);
        countLineRows.push({
          id: m.id('inventoryaudits.items', line._id ?? `${au._id}:${i}`), tenantId: m.tenantId, countId: id, lineNo: i + 1, itemId: item.id, storageLocationId: loc, batch, stockType, bookAtStart: qtyIn(line.systemQty),
          counted: counted === null ? null : dec(counted, 3), bookAtCount: counted === null ? null : qtyIn(line.systemQtyAtCount ?? line.systemQty),
          countedBy: counted === null ? null : m.user(line.countedBy, `${lat} (counted by)`), countedAt: counted === null ? null : dateOf(line.countedAt), recounted: optNum(line.recountQty) === null ? null : qtyIn(line.recountQty),
          bookAtRecount: optNum(line.recountQty) === null ? null : qtyIn(line.systemQtyAtRecount ?? line.systemQty), recountedBy: line.recountedBy ? m.user(line.recountedBy, `${lat} (recounted by)`) : null, recountedAt: dateOf(line.recountedAt), remarks: text(line.remarks),
        });
      });
    }
    b.rows(stockCounts, countRows); b.rows(stockCountLines, countLineRows);

    const adjRows: Record<string, unknown>[] = []; const adjLineRows: Record<string, unknown>[] = [];
    const entryRows: Record<string, unknown>[] = []; const entryLineRows: Record<string, unknown>[] = [];
    const countOfAdjustment = new Map<string, string>();
    for (const au of m.src.all('inventoryaudits')) for (const a of au.adjustmentIds ?? []) countOfAdjustment.set(String(a), String(au._id));
    for (const adj of m.src.all('stockadjustments')) {
      b.read += 1;
      const at = `Stock adjustment ${adj.adjustmentNumber} (${adj._id})`;
      const status = mapStatus(m, 'adjustment.status', ADJUSTMENT_STATUS, adj.adjustmentStatus, adj, at, 'cancelled');
      if (!status) continue;
      const id = m.id('stockadjustments', adj._id);
      const auditId = adj.inventoryAudit ? String(adj.inventoryAudit) : countOfAdjustment.get(String(adj._id)) ?? null;
      const countId = auditId ? m.ref('inventoryaudits', auditId, `${at}'s stock count`) : null;
      const type = String(adj.adjustmentType ?? '');
      if (!['increase', 'decrease', 'write_off', 'correction', 'opening', 'audit'].includes(type)) { m.problems.stop('adjustment.type', `${at}: type "${type}"`); continue; }
      const reasonCode = String(adj.reasonCode ?? '');
      if (!['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'].includes(reasonCode)) { m.problems.stop('adjustment.reason', `${at}: reason "${reasonCode}"`); continue; }
      // An increase or decrease: a Stock Entry (Material Receipt / Issue); the rest: a Stock Reconciliation
      const entryPurpose = ADJUSTMENT_TO_ENTRY[type] ?? null;
      b.doc({ id, docType: entryPurpose ? 'STE' : 'ADJ', number: adj.adjustmentNumber, status: entryPurpose ? entryStatusOf(status) : status, createdBy: m.user(adj.createdBy, `${at} (created by)`), createdAt: adj.createdAt, updatedAt: adj.updatedAt, source: { collection: 'stockadjustments', id: String(adj._id), status: isDeleted(adj) ? 'deleted' : String(adj.adjustmentStatus) }, from: countId ? [{ id: countId, relation: 'adjusted_by' }] : [] });
      const posted = status === 'posted';
      const submitted = ['pending_approval', 'approved', 'rejected', 'posted'].includes(status) || (status === 'cancelled' && !!adj.approvedAt);
      const head = {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, reasonId: movedReason(m, b, 'stock_adjustment', reasonCode), reasonText: text(adj.reasonDescription), remarks: text(adj.remarks), postingDate: day(adj.adjustmentDate) ?? day(adj.createdAt),
        countId, submittedValue: submitted ? dec(num(adj.totalValue), 2) : null, postedValue: posted ? dec(num(adj.totalValue), 2) : null, createdBy: m.user(adj.createdBy, `${at} (created by)`),
        submittedBy: submitted ? m.user(adj.createdBy, `${at} (submitted by)`) : null, submittedAt: submitted ? dateOf(adj.createdAt) : null,
        postedBy: posted ? m.user(adj.postedBy, `${at} (posted by)`) : null, postedAt: posted ? dateOf(adj.postedAt) : null,
        // Its posting is in the opening stock: none named here, so the platform never reverses what it did not post (rule adjustment.posted)
        postingDocId: null, reversalDocId: null, createdAt: adj.createdAt ?? m.cfg.goLive, updatedAt: adj.updatedAt ?? adj.createdAt ?? m.cfg.goLive,
      };
      if (entryPurpose) {
        const { countId: _count, ...entry } = head;
        const value = num(adj.totalValue);
        entryRows.push({
          ...entry, purpose: entryPurpose, totalIncomingValue: entryPurpose === 'material_receipt' ? dec(value, 2) : null, totalOutgoingValue: entryPurpose === 'material_issue' ? dec(value, 2) : null,
          valueDifference: dec(entryPurpose === 'material_receipt' ? value : -value, 2),
        });
      } else adjRows.push({ ...head, purpose: type === 'opening' ? 'opening_stock' : 'stock_reconciliation' });
      if (posted) historicalPosting(b, m, `${adj._id}:post`, `${adj.adjustmentNumber}-POST`, id, dateOf(adj.postedAt), m.user(adj.postedBy, `${at} (posted by)`), 'Posted in the current app: its stock is in the opening stock of the move');
      if (submitted) {
        const approved = status !== 'rejected' && status !== 'pending_approval';
        const decidedBy = approved ? adj.approvedBy : adj.rejectedBy;
        approval(b, m, {
          docId: id, key: `adj:${adj._id}`, steps: entryPurpose ? STE_STEPS : ADJ_STEPS, status: status === 'pending_approval' ? 'pending' : approved ? 'approved' : 'rejected', submittedBy: m.user(adj.createdBy, `${at} (submitted by)`), at: dateOf(adj.createdAt),
          decidedBy: decidedBy ? m.user(decidedBy, `${at} (decided by)`) : null, decidedAt: dateOf(approved ? adj.approvedAt : adj.rejectedAt), comment: text(adj.rejectionReason), amount: num(adj.totalValue),
        });
      }
      const seen = new Set<string>();
      (adj.items ?? []).forEach((line: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${line.itemName})`;
        const item = itemOf(m, line, lat);
        const loc = m.ref('inventorylocations', line.location, `${lat}'s location`);
        if (!item || !loc) return;
        const q = stockQty(m, line, num(line.adjustmentQty), lat, item);
        if (!q) return;
        if (q.stock === 0) { b.note(`${lat}: adjusts nothing (0): not moved`); return; }
        const batch = text(line.batchNumber) ?? '';
        const stockType = stockTypeAt(m, line.location);
        const k = `${loc}|${item.id}|${batch}|${stockType}`;
        if (seen.has(k)) { m.problems.stop('adjustment.lines', `${lat}: the same lot is on the adjustment twice`); return; }
        seen.add(k);
        const lineId = m.id('stockadjustments.items', line._id ?? `${adj._id}:${i}`);
        if (entryPurpose) {
          // ERPNext's Stock Entry Detail: into its place (a receipt) or out of it (an issue), as entered and in the stock unit
          const qty = Math.abs(num(line.adjustmentQty));
          const perStock = optNum(line.rate) === null ? null : num(line.rate) / q.factor;
          entryLineRows.push({
            id: lineId, tenantId: m.tenantId, entryId: id, lineNo: i + 1, itemId: item.id,
            sourceStorageLocationId: entryPurpose === 'material_issue' ? loc : null, targetStorageLocationId: entryPurpose === 'material_receipt' ? loc : null,
            batch, stockType, qty: dec(qty || Math.abs(q.stock), 3), uom: q.uom, transferQty: dec(Math.abs(q.stock), 3),
            basicRate: perStock === null ? null : dec((perStock * Math.abs(q.stock)) / (qty || Math.abs(q.stock)), 6), remarks: text(line.remarks), expiryDate: day(line.expiryDate),
            amount: dec(Math.abs(num(line.value)), 4), valuationRate: dec(num(line.rate) / q.factor, 6),
          });
          return;
        }
        adjLineRows.push({
          id: lineId, tenantId: m.tenantId, adjustmentId: id, lineNo: i + 1, itemId: item.id, storageLocationId: loc, batch, stockType,
          quantity: dec(q.stock, 3), entryQuantity: qtyIn(line.adjustmentQty), entryUom: q.uom, givenRate: optNum(line.rate) === null ? null : dec(num(line.rate) / q.factor, 6), remarks: text(line.remarks),
          countLineId: null, systemQty: dec(num(line.systemQty) * q.factor, 3), rate: dec(num(line.rate) / q.factor, 6), value: dec(Math.abs(num(line.value)), 2), expiryDate: day(line.expiryDate),
          amountDifference: dec(Math.sign(q.stock) * Math.abs(num(line.value)), 2),
          postedValue: posted ? dec(Math.sign(q.stock) * Math.abs(num(line.value)), 4) : null, lotBefore: posted ? dec(num(line.systemQty) * q.factor, 3) : null, lotAfter: posted ? dec(num(line.newQty) * q.factor, 3) : null,
        });
      });
    }
    b.rows(stockAdjustments, adjRows); b.rows(stockAdjustmentLines, adjLineRows);
    // The increases and decreases as Stock Entries of the standard Material Receipt / Issue type (made for the tenant
    // when it has none: standard_stock_entry_type, 0233)
    b.run('stock entries: the moved increases and decreases', async (tx) => {
      if (!entryRows.length) return;
      const typeOf = new Map<string, string>();
      for (const purpose of ['material_receipt', 'material_issue']) {
        const res = await tx.execute(sql`select standard_stock_entry_type(${m.tenantId}::uuid, ${purpose}) as id`);
        typeOf.set(purpose, (res.rows[0] as { id: string }).id);
      }
      await tx.insert(stockEntries).values(entryRows.map((r) => ({ ...r, stockEntryTypeId: typeOf.get(r.purpose as string) }))).onConflictDoNothing({ target: stockEntries.id });
      if (entryLineRows.length) await tx.insert(stockEntryDetails).values(entryLineRows).onConflictDoNothing({ target: stockEntryDetails.id });
    });
    // A completed count names the adjustment made from it
    b.run('stock counts: their adjustment', async (tx) => {
      await tx.execute(sql`update stock_counts c set adjustment_id = a.id from stock_adjustments a where a.count_id = c.id and c.adjustment_id is null`);
    });
    return b.build();
  },
};

export const inventorySteps: Step[] = [mrStep, rfqStep, poStep, receivingStep, adjustmentStep];
