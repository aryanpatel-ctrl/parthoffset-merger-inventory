/**
 * The dashboard's figures (domain: no database): which documents in which statuses each one counts, and under which
 * read right, as the current app's Dashboard summary (pending / total per stage, the charts) and its inventory
 * dashboard (approvals waiting, GRNs in QC, low stock) have them, on the platform's own statuses.
 */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';
/** The orders chart offers 7 / 15 / 30 days: the summary always carries 30 (as the current app) */
export const CHART_DAYS = 30;

/**
 * The order flow's stages: pending (the current app's "not complete") and total (not cancelled). An ArtWork is
 * pending until approved, a Job Card until it is complete
 */
export const PIPELINE = [
  { key: 'orderReceived', docType: 'OR', right: 'orderreceivedreport_read', pending: ['pending'] },
  { key: 'salesOrderBooking', docType: 'SOB', right: 'salesOrderBooking_read', pending: ['pending'] },
  { key: 'artwork', docType: 'AW', right: 'artWork_read', pending: ['pending', 'approval_pending', 'correction_required', 'rejected'] },
  { key: 'jobsheet', docType: 'JS', right: 'jobSheetPreparation_read', pending: ['pending'] },
  { key: 'jobcard', docType: 'JC', right: 'jobcardgenerate_read', pending: ['open', 'released', 'in_production', 'produced'] },
] as const;

/**
 * Counts of documents in these statuses (the inventory dashboard's and dispatch's), each within the plants where the
 * caller holds any one of its rights: a quotation review's readers and its reviewers (QR_READERS, owner decision
 * 2026-10-31: choosing the supplier is reading it)
 */
export const STATUS_FIGURES = [
  // Waiting for a decision: submitted, or held at review (the current app's PENDING_APPROVAL + UNDER_REVIEW)
  { key: 'mrWaitingForReview', docType: 'MR', rights: ['materialRequisition_read'], statuses: ['pending_approval', 'under_review'] },
  { key: 'stockAdjustmentsPendingApproval', docType: 'ADJ', rights: ['stockAdjustment_read'], statuses: ['pending_approval'] },
  { key: 'rfqsOpen', docType: 'RFQ', rights: ['rfq_read'], statuses: ['draft', 'sent', 'sent_for_review'] },
  { key: 'rfqsDraft', docType: 'RFQ', rights: ['rfq_read'], statuses: ['draft'] },
  { key: 'rfqsWaitingForQuotes', docType: 'RFQ', rights: ['rfq_read'], statuses: ['sent'] },
  { key: 'rfqsInReview', docType: 'RFQ', rights: ['rfq_read'], statuses: ['sent_for_review'] },
  { key: 'quotationReviewsPending', docType: 'QR', rights: ['quotationReview_read', 'quotationReview_approve'], statuses: ['pending'] },
  { key: 'grnsInQc', docType: 'GRN', rights: ['grn_read'], statuses: ['sent_to_qc'] },
  { key: 'grnsDraft', docType: 'GRN', rights: ['grn_read'], statuses: ['draft'] },
  { key: 'purchaseReturnsOpen', docType: 'PRET', rights: ['purchaseReturn_read'], statuses: ['draft', 'sent', 'replacement_pending', 'debit_note_raised'] },
  { key: 'dispatchDrafts', docType: 'DSP', rights: ['dispatch_read'], statuses: ['draft'] },
] as const;

/** The current app's process approval chart, in its order, each kind under its own read right */
export const PROCESS_KINDS = [
  { kind: 'foils', label: 'Foils', right: 'foils' },
  { kind: 'emboss', label: 'Emboss', right: 'emboss' },
  { kind: 'die_drawing', label: 'Die Drawing', right: 'dieDrawing' },
  { kind: 'printing_plate', label: 'Print Plate', right: 'printingPlate' },
  { kind: 'coating_plate', label: 'Coating Plate', right: 'coatingPlate' },
] as const;

export type StatusRow = { doc_type: string; status: string; company_id: string; plant_id: string | null; n: number };
type Scope = 'all' | { companyIds: string[]; plantIds: string[] };

/** Where any one of several rights is held: the scopes of each, together */
export const anyScope = (scopes: Scope[]): Scope => {
  if (scopes.includes('all')) return 'all';
  const held = scopes as { companyIds: string[]; plantIds: string[] }[];
  return { companyIds: [...new Set(held.flatMap((x) => x.companyIds))], plantIds: [...new Set(held.flatMap((x) => x.plantIds))] };
};

/** One document type's count per status, within a scope (a company grant covers its plants, a plant grant that plant) */
export const tally = (rows: StatusRow[], docType: string, scope: Scope): Map<string, number> => {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.doc_type !== docType) continue;
    if (scope !== 'all' && !scope.companyIds.includes(r.company_id) && !(r.plant_id && scope.plantIds.includes(r.plant_id))) continue;
    out.set(r.status, (out.get(r.status) ?? 0) + Number(r.n));
  }
  return out;
};

export const sumOf = (counts: Map<string, number>, statuses: readonly string[]): number => statuses.reduce((t, s) => t + (counts.get(s) ?? 0), 0);

/** A valid IANA time zone (the browser's), else India time, as the current app */
export const safeTimeZone = (tz: unknown): string => {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
};

/** A date 'YYYY-MM-DD' moved by whole days */
export const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
