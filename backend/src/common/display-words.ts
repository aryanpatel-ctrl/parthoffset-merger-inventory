/**
 * One display-words map (owner decision 2026-10-31): the platform's status and name values written in the current
 * app's words. Every Excel export writes these (integration/excel/list-export.ts, the reports' downloads), and the
 * compatibility layer will answer with the same words. Pure: no database, no clock.
 *
 * How the words were taken from the current app:
 *  - the value the current app keeps for the same state (a PO sent is its sent_to_vendor, a GRN sent to QC its
 *    pending_qc, an open Job Card its pending), written the way its downloads write a status (reports.service.js
 *    _getDisplayStatus: each word capitalised), small words in lower case and abbreviations as they are written:
 *    the owner's examples "Sent to Vendor", "Pending Review", "Returned", "Advance Purchase", "Partially Received",
 *    "All Received" (titleWords)
 *  - where its download writes something else, that: a Foils / Emboss step that went out is "Sent", a printing or
 *    coating plate sent is "Sent 2" (its second sending), a die drawing is "Pending" until it is complete
 *  - where the current app keeps no such value, its screen's word: a PO on hold, an RFQ sent for quotation review, an
 *    MR with a rejected line waiting (its pill "Partly rejected"), a process step's plate status ("Vendor Response
 *    Received"), the aging buckets ("0–30 days")
 *  - a value of the platform's own (a stock type, a message status): its plain words, as above
 * A value not in a set is written by titleWords, as the current downloads write any status.
 */

/** Words kept in lower case inside a title (not first): "Sent to Vendor", "Sent for Quotation Review" */
const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to']);
/** Abbreviations written as they are: "Pending QC", "Sent for PO" */
const ABBREVIATIONS = new Map(['PO', 'QC', 'RFQ', 'MR', 'GRN', 'GST', 'SOB', 'CS'].map((a) => [a.toLowerCase(), a]));

/** A stored value as words: 'sent_to_vendor' → "Sent to Vendor", 'pending_qc' → "Pending QC", 'PENDING' → "Pending" */
export const titleWords = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) return '';
  return value.trim().split(/[_\s]+/).filter(Boolean).map((w, i) => {
    const lower = w.toLowerCase();
    const abbreviation = ABBREVIATIONS.get(lower);
    if (abbreviation) return abbreviation;
    if (i > 0 && SMALL.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(' ');
};

/**
 * The word sets: for each kind of value, each platform value and its word. The comment on a set names the current
 * app's values the words come from
 */
export const DISPLAY_WORDS = {
  // Orders received (orderReceivedStatus: pending, complete); closed (fully dispatched) is the platform's own
  order: { pending: 'Pending', complete: 'Complete', closed: 'Closed', cancelled: 'Cancelled' },
  // Sales order bookings (salesOrderBookingStatus)
  sob: { pending: 'Pending', pending_approval: 'Pending Approval', complete: 'Complete', cancelled: 'Cancelled' },
  // ArtWorks (artWorkStatus)
  artwork: { pending: 'Pending', approval_pending: 'Approval Pending', approved: 'Approved', correction_required: 'Correction Required', rejected: 'Rejected', cancelled: 'Cancelled' },
  // Job Sheets (jobSheetStatus; its download writes Complete / Pending)
  jobSheet: { pending: 'Pending', complete: 'Complete', cancelled: 'Cancelled' },
  // Job Cards (jobCardStatus; manufacturing-erp-flow.md F2–F5)
  jobCard: { open: 'Open', not_started: 'Not started', in_process: 'In process', stopped: 'Stopped', completed: 'Completed', closed: 'Closed', cancelled: 'Cancelled' },
  // A process step as its screens show it (plateStatus: Not Sent, Sent to Vendor, Viewed, Vendor Response Received …)
  // The die drawing's type (owner decision 2026-10-31: auto / manual)
  dieDrawingType: { auto: 'Auto', manual: 'Manual' },
  processStep: {
    pending: 'Not Sent', draft: 'Not Sent', sent: 'Sent to Vendor', viewed: 'Viewed', responded: 'Vendor Response Received', correction_required: 'Need Corrections',
    rejected: 'Rejected', approved: 'Approved', done: 'Done', reused: 'Reused', cancelled: 'Cancelled',
  },
  // MRs (mrStatus); partly_rejected: the list's stage for a rejected line waiting for the requester (its pill)
  mr: {
    draft: 'Draft', pending_approval: 'Pending Approval', under_review: 'Under Review', approved: 'Approved', rejected: 'Rejected', fulfilled: 'Fulfilled', closed: 'Closed',
    cancelled: 'Cancelled', partly_rejected: 'Partly Rejected',
  },
  // Where an MR's need comes from (origin job_card / advance_purchase, mrType supplementary, isReorder: "Re-order")
  mrType: { job: 'Job Card', advance: 'Advance Purchase', supplementary: 'Supplementary', reorder: 'Re-order' },
  // Why an advance purchase is bought ahead (purpose.category)
  mrPurpose: { price_increase: 'Price Increase', bulk_discount: 'Bulk Discount', safety_stock: 'Safety Stock', long_lead_time: 'Long Lead Time', reorder_level: 'Reorder Level', other: 'Other' },
  // The MR Review queue's tabs (its review words)
  mrReview: { pending: 'Pending Review', in_process: 'In Process', approved: 'Approved', rejected: 'Rejected', ended: 'Ended' },
  // RFQs (rfqStatus); a sent RFQ's words come from its quotes (rfqWord); closed: its review sent for PO (po_generated)
  rfq: { draft: 'Draft', sent: 'Sent', sent_for_review: 'Sent for Quotation Review', closed: 'PO Generated', cancelled: 'Cancelled' },
  // Quotation reviews (status: pending_review, selected, sent_for_po, returned, cancelled), by the list's stage
  quotationReview: { pending: 'Pending Review', pending_review: 'Pending Review', supplier_selected: 'Selected', sent_for_po: 'Sent for PO', sent_back: 'Returned', cancelled: 'Cancelled' },
  // POs (poStatus; on hold is a flag there, "On hold" on its pill), by the list's stage
  po: {
    draft: 'Draft', pending_approval: 'Pending Approval', approved: 'Approved', sent: 'Sent to Vendor', partially_received: 'Partially Received', received: 'Received', closed: 'Closed', cancelled: 'Cancelled', on_hold: 'On Hold',
  },
  // GRNs (grnStatus: pending_qc; a QC posted is Posted, one waiting for its stock posting QC Passed / QC Failed)
  grn: { draft: 'Draft', sent_to_qc: 'Pending QC', qc_passed: 'QC Passed', qc_failed: 'QC Failed', qc_done: 'Posted', cancelled: 'Cancelled' },
  // Purchase returns (returnStatus)
  purchaseReturn: { draft: 'Draft', sent: 'Sent to Vendor', replacement_pending: 'Replacement Pending', debit_note_raised: 'Debit Note Raised', closed: 'Closed', cancelled: 'Cancelled' },
  // The supplier's decision on a return (decision.type); mixed: some lines each way (the platform's)
  returnDecision: { replacement: 'Replacement', debit_note: 'Debit Note', mixed: 'Mixed' },
  // Debit notes: raised and not settled is the list's "Unsettled" (the current app's draft / sent / accepted / disputed)
  debitNote: { raised: 'Unsettled', disputed: 'Disputed', settled: 'Settled', cancelled: 'Cancelled' },
  // Stock adjustments (adjustmentStatus)
  stockAdjustment: { draft: 'Draft', pending_approval: 'Pending Approval', approved: 'Approved', rejected: 'Rejected', posted: 'Posted', cancelled: 'Cancelled' },
  // Stock counts, the current app's inventory audits (auditStatus)
  stockCount: { draft: 'Draft', in_progress: 'In Progress', pending_review: 'Pending Review', completed: 'Completed', cancelled: 'Cancelled' },
  // Item types, as the current app's screens name them (enums.js LABELS.itemType)
  itemType: { paper: 'Paper', ink: 'Ink & chemicals', films: 'Films & plates', packing: 'Packing', other: 'Other' },
  // Stock adjustments' types and reasons, as the current app's form names them (enums.js ADJUSTMENT_TYPE_LABELS,
  // LABELS.adjustmentReason); audit: made by a stock count (its "Physical count")
  adjustmentType: {
    increase: 'Increase (add stock)', decrease: 'Decrease (remove stock)', write_off: 'Write off (damage / loss)', correction: 'Correction', opening: 'Opening balance',
    audit: 'Physical count',
  },
  adjustmentReason: {
    damaged: 'Damaged stock', lost: 'Lost / stolen', found: 'Found / recovered', expired: 'Expired stock', correction: 'Stock correction', opening: 'Opening balance',
    transfer: 'Transfer between bins', audit: 'Inventory audit', other: 'Other',
  },
  // The stock ledger's stock types (the platform's: usable, in quality inspection, blocked)
  stockType: { unrestricted: 'Unrestricted', quality: 'Quality Inspection', blocked: 'Blocked' },
  // Stock aging buckets (the current app's agingBuckets)
  agingBucket: { '0_30': '0–30 days', '31_60': '31–60 days', '61_90': '61–90 days', '91_180': '91–180 days', over_180: 'Over 180 days' },
  // The message log (the platform's): a message's status, its channel, WhatsApp's delivery report
  message: { queued: 'Queued', sent: 'Sent', failed: 'Failed', skipped: 'Not Sent' },
  messageChannel: { email: 'Email', whatsapp: 'WhatsApp' },
  messageDelivery: { sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed' },
} as const satisfies Record<string, Record<string, string>>;

export type WordSet = keyof typeof DISPLAY_WORDS;

/** A value in its set's words ('' when empty); a value the set does not have, as the current downloads write it */
export const displayWord = (set: WordSet, value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) return '';
  const words: Readonly<Record<string, string>> = DISPLAY_WORDS[set];
  return Object.prototype.hasOwnProperty.call(words, value) ? words[value] : titleWords(value);
};

/**
 * An RFQ's words: a sent one as its quotes stand, as the current app works out its status from the responses
 * (rfqStatusFromResponses): no quote yet "Sent", every supplier still asked quoted or declined "All Received", else
 * "Partially Received". suppliers: those still asked; quotes: those that quoted; responses: those that quoted or declined
 */
export const rfqWord = (row: { status?: unknown; suppliers?: unknown; quotes?: unknown; responses?: unknown }): string => {
  if (row.status !== 'sent') return displayWord('rfq', row.status);
  const quotes = Number(row.quotes) || 0;
  if (quotes === 0) return DISPLAY_WORDS.rfq.sent;
  return (Number(row.responses) || 0) >= (Number(row.suppliers) || 0) ? 'All Received' : 'Partially Received';
};

/**
 * A process step in its kind's report download (the current app's five): every kind "Pending" before it goes out;
 * a printing or coating plate that went out "Sent <n>" (its n-th sending, as printingPlateStatus), complete when done;
 * a die drawing "Pending" until it is approved or done ("Complete"), as dieDrawingStatus; Foils and Emboss that went
 * out "Sent", done too (foilsStatus complete: its download's "Sent"); reused and cancelled in their words
 */
export const processStepReportWord = (row: { kind?: unknown; status?: unknown; currentRound?: unknown }): string => {
  const status = typeof row.status === 'string' ? row.status : '';
  if (!status) return '';
  if (status === 'pending') return 'Pending';
  if (status === 'reused' || status === 'cancelled') return displayWord('processStep', status);
  const out = ['sent', 'viewed', 'responded', 'correction_required', 'rejected'].includes(status);
  switch (row.kind) {
    case 'printing_plate':
    case 'coating_plate': {
      if (status === 'done' || status === 'approved') return 'Complete';
      const n = Math.floor(Number(row.currentRound) || 0);
      return out ? (n > 0 ? `Sent ${n}` : 'Sent') : displayWord('processStep', status);
    }
    case 'die_drawing':
      return status === 'done' || status === 'approved' ? 'Complete' : out ? 'Pending' : displayWord('processStep', status);
    case 'foils':
    case 'emboss':
      return out || status === 'done' || status === 'approved' ? 'Sent' : displayWord('processStep', status);
    default:
      return displayWord('processStep', status);
  }
};

/** How an export column's status is put in words: a word set, or a rule that reads more of the row (an RFQ's quotes, a step's kind) */
export type RowWords = WordSet | 'rfqProgress' | 'processStepReport';

/** The words of a row's value (row[field]) for an export column; a list of values, each in its words, comma-separated */
export const rowWord = (words: RowWords, row: Record<string, unknown>, field: string): string => {
  if (words === 'rfqProgress') return rfqWord({ ...row, status: row[field] });
  if (words === 'processStepReport') return processStepReportWord({ ...row, status: row[field] });
  const value = row[field];
  if (Array.isArray(value)) return value.map((v) => displayWord(words, v)).filter(Boolean).join(', ');
  return displayWord(words, value);
};
