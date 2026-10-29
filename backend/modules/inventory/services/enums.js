/**
 * The inventory module's option lists and status vocabularies, as the screens need them: values with labels.
 * One source (core/config/constants.js for the values; the labels live here), served by
 * GET /admin/inventory/settings/enums so the frontend renders what the server accepts and nothing is typed twice.
 */
const C = require('../../../core/config/constants');
const { ALIASES: UOM_ALIASES, CANONICAL_UOMS } = require('./uom');

const title = (v) => String(v || '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const withLabels = (values, labels = {}) => Object.values(values).map((value) => ({ value, label: labels[value] || title(value) }));

// Labels where the plain word is not enough
const LABELS = {
  itemType: { paper: 'Paper', ink: 'Ink & chemicals', films: 'Films & plates', packing: 'Packing', other: 'Other' },
  mrStatus: { pending_approval: 'Pending approval', under_review: 'Under review', partially_fulfilled: 'Partly issued', fulfilled: 'Fully issued' },
  poStatus: { pending_approval: 'Pending approval', sent_to_vendor: 'Sent to supplier', acknowledged: 'Confirmed by supplier', supplier_rejected: 'Rejected by supplier', partially_received: 'Partly received', received: 'Received', closed: 'Closed' },
  grnStatus: { pending_qc: 'Pending QC', qc_passed: 'QC passed', qc_failed: 'QC failed', posted: 'Posted to stock' },
  issueStatus: { partially_returned: 'Partly returned' },
  rfqStatus: { partially_received: 'Quotes coming in', all_received: 'All quotes in', closed: 'Supplier selected', po_generated: 'PO created' },
  quotationReviewStatus: { pending_review: 'Pending review', selected: 'Supplier selected', sent_for_po: 'Sent for PO', returned: 'Sent back', cancelled: 'Cancelled' },
  returnStatus: { sent_to_vendor: 'Sent to supplier', replacement_pending: 'Replacement expected', replacement_received: 'Replacement received', debit_note_raised: 'Debit note raised', credit_received: 'Credit received' },
  debitNoteStatus: { partially_settled: 'Partly settled' },
  poLineStatus: { open: 'Open', partially_received: 'Partly received', received: 'Received', closed_short: 'Closed short', cancelled: 'Cancelled' },
  adjustmentReason: { damaged: 'Damaged stock', lost: 'Lost / stolen', found: 'Found / recovered', expired: 'Expired stock', correction: 'Stock correction', opening: 'Opening balance', transfer: 'Transfer between bins', audit: 'Inventory audit', other: 'Other' },
  rejectionReason: { gsm_not_matching: 'GSM not matching', size_incorrect: 'Size incorrect', physical_damage: 'Physical damage', wrong_shade: 'Wrong shade / colour', moisture_high: 'Moisture content high', poor_surface: 'Poor surface quality', wrong_brand: 'Wrong brand', expired: 'Expired', quantity_mismatch: 'Quantity mismatch', other: 'Other' },
  returnDisposition: { return_to_vendor: 'Return to supplier', scrap: 'Scrapped', rework: 'Rework', hold: 'Kept' },
};

// Values that have no home in core/config/constants.js yet
const PAYMENT_TERMS = [
  ['advance', 'Advance'], ['cod', 'Cash on delivery'], ['immediate', 'Immediate'], ['net_7', 'Net 7 days'], ['net_15', 'Net 15 days'],
  ['net_30', 'Net 30 days'], ['net_45', 'Net 45 days'], ['net_60', 'Net 60 days'], ['net_90', 'Net 90 days'],
].map(([value, label]) => ({ value, label }));
const PAYMENT_TERM_VALUES = PAYMENT_TERMS.map((o) => o.value);
/** "Net 30 days" for net_30; text that is not one of the codes (older records, supplier master) is shown as it is */
const paymentTermsLabel = (value) => PAYMENT_TERMS.find((o) => o.value === value)?.label || (value ? String(value) : '');
const REJECTION_REASON_CODES = ['gsm_not_matching', 'size_incorrect', 'physical_damage', 'wrong_shade', 'moisture_high', 'poor_surface', 'wrong_brand', 'expired', 'quantity_mismatch', 'other'];
const PO_LINE_STATUSES = ['open', 'partially_received', 'received', 'closed_short', 'cancelled'];
// Why a GRN's received quantity differs from the supplier's challan
const VARIANCE_REASON_CODES = ['transit_shortage', 'transit_damage', 'excess_supplied', 'counting_error', 'other'];
const VARIANCE_REASON_LABELS = { transit_shortage: 'Transit shortage', transit_damage: 'Transit damage', excess_supplied: 'Excess supplied', counting_error: 'Challan counting error', other: 'Other' };
// Kinds of stock adjustment (opening and audit are set by the server, never chosen on the form)
const ADJUSTMENT_TYPES = ['increase', 'decrease', 'write_off', 'correction', 'opening', 'audit'];
const ADJUSTMENT_TYPE_LABELS = { increase: 'Increase (add stock)', decrease: 'Decrease (remove stock)', write_off: 'Write off (damage / loss)', correction: 'Correction', opening: 'Opening balance', audit: 'Physical count' };
// The supplier's answer to a rejection, recorded by staff
const RETURN_DECISIONS = [['replacement', 'Send replacement goods'], ['debit_note', 'Accept a debit note']].map(([value, label]) => ({ value, label }));
// Where goods returned from a job go
const ISSUE_RETURN_TARGETS = [['stock', 'Back to stock (usable)'], ['quarantine', 'Quarantine (rejected at the machine)']].map(([value, label]) => ({ value, label }));
// Units of measure: the spellings stock is kept in (services/uom.js), the ones each item type is bought in, and the
// aliases a typed unit is read as ("kgs" -> "Kg"), so a screen shows and saves the same unit the stock row has
const UOM_LABELS = { g: 'g (gram)', ml: 'ml', m: 'm (metre)', sqm: 'sq m', Ltr: 'Ltr (litre)' };
const UNITS = CANONICAL_UOMS.map((value) => ({ value, label: UOM_LABELS[value] || value }));
const UNITS_BY_ITEM_TYPE = {
  paper: ['Sheets', 'Ream', 'Kg'],
  ink: ['Kg', 'g', 'Ltr', 'ml', 'Can', 'Drum', 'Pcs'],
  films: ['Pcs', 'Roll', 'm', 'sqm'],
  packing: ['Pcs', 'Box', 'Bag', 'Roll', 'm', 'Kg'],
  other: CANONICAL_UOMS,
};
// What a debit note claims from the supplier, and how much of an MR an issue hands over
const DEBIT_NOTE_TYPES = [['goods_return', 'Goods returned'], ['price_difference', 'Price difference'], ['quality_claim', 'Quality claim'], ['shortage', 'Shortage']].map(([value, label]) => ({ value, label }));
const RETURN_TYPES = [['rejection', 'Rejected at quality check'], ['excess', 'Excess supplied'], ['damaged_in_transit', 'Damaged in transit'], ['wrong_item', 'Wrong item']].map(([value, label]) => ({ value, label }));
const ISSUE_TYPES = [['full', 'Full'], ['partial', 'Partial']].map(([value, label]) => ({ value, label }));
// Why a Job Card needs extra material (a supplementary MR); 'reorder' is set by the server from a debit note
const SUPPLEMENTARY_REASONS = [['wastage', 'Wastage (extra sheets for make-ready / spoilage)'], ['other', 'Other extra requirement']].map(([value, label]) => ({ value, label }));
const AGING_BUCKETS = [
  { value: '0_30', label: '0–30 days', maxDays: 30 }, { value: '31_60', label: '31–60 days', maxDays: 60 }, { value: '61_90', label: '61–90 days', maxDays: 90 },
  { value: '91_180', label: '91–180 days', maxDays: 180 }, { value: 'over_180', label: 'Over 180 days', maxDays: null },
];

/** The whole catalogue (cheap to build; the route caches nothing because constants never change at run time) */
const catalogue = () => ({
  itemTypes: withLabels(C.ITEM_TYPE, LABELS.itemType),
  urgencyLevels: withLabels(C.URGENCY_LEVEL),
  transportModes: withLabels(C.TRANSPORT_MODE),
  paymentTerms: PAYMENT_TERMS,
  rejectionReasons: REJECTION_REASON_CODES.map((value) => ({ value, label: LABELS.rejectionReason[value] })),
  adjustmentReasons: withLabels(C.ADJUSTMENT_REASON, LABELS.adjustmentReason),
  returnDispositions: withLabels(C.RETURN_DISPOSITION, LABELS.returnDisposition),
  qcStatuses: withLabels(C.QC_STATUS),
  varianceReasons: VARIANCE_REASON_CODES.map((value) => ({ value, label: VARIANCE_REASON_LABELS[value] })),
  adjustmentTypes: ADJUSTMENT_TYPES.map((value) => ({ value, label: ADJUSTMENT_TYPE_LABELS[value] })),
  returnDecisions: RETURN_DECISIONS,
  issueReturnTargets: ISSUE_RETURN_TARGETS,
  supplementaryReasons: SUPPLEMENTARY_REASONS,
  units: UNITS,
  unitsByItemType: Object.fromEntries(Object.entries(UNITS_BY_ITEM_TYPE).map(([type, list]) => [type, list.map((value) => UNITS.find((u) => u.value === value))])),
  unitAliases: UOM_ALIASES,
  debitNoteTypes: DEBIT_NOTE_TYPES,
  issueTypes: ISSUE_TYPES,
  returnTypes: RETURN_TYPES,
  agingBuckets: AGING_BUCKETS,
  statuses: {
    mr: withLabels(C.MR_STATUS, LABELS.mrStatus),
    po: withLabels(C.PO_STATUS, LABELS.poStatus),
    poLine: PO_LINE_STATUSES.map((value) => ({ value, label: LABELS.poLineStatus[value] })),
    grn: withLabels(C.GRN_STATUS, LABELS.grnStatus),
    issue: withLabels(C.ISSUE_STATUS, LABELS.issueStatus),
    rfq: withLabels(C.RFQ_STATUS, LABELS.rfqStatus),
    quotationReview: withLabels(C.QUOTATION_REVIEW_STATUS, LABELS.quotationReviewStatus),
    quote: withLabels(C.QUOTE_STATUS),
    purchaseReturn: withLabels(C.PURCHASE_RETURN_STATUS, LABELS.returnStatus),
    debitNote: withLabels(C.DEBIT_NOTE_STATUS, LABELS.debitNoteStatus),
    adjustment: withLabels(C.ADJUSTMENT_STATUS),
    audit: withLabels(C.AUDIT_STATUS),
  },
});

module.exports = {
  catalogue, PAYMENT_TERMS, PAYMENT_TERM_VALUES, paymentTermsLabel, REJECTION_REASON_CODES, PO_LINE_STATUSES, AGING_BUCKETS, LABELS,
  VARIANCE_REASON_CODES, ADJUSTMENT_TYPES, RETURN_DECISIONS, ISSUE_RETURN_TARGETS, SUPPLEMENTARY_REASONS, DEBIT_NOTE_TYPES, ISSUE_TYPES, RETURN_TYPES,
};
