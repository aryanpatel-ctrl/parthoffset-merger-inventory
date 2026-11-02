import { ITEM_TYPES, PURCHASED_ITEM_TYPES } from '../../../modules/masters/domain/item-types';
import { UNITS } from '../../../modules/masters/domain/units';
import { ADJUSTMENT_REASONS, ADJUSTMENT_TYPES } from '../../../modules/stock/domain/adjustment-rules';
import { URGENCIES, URGENCY_LABELS } from '../../../modules/stock/domain/mr-rules';
import { PAYMENT_TERMS } from '../../../modules/purchasing/domain/payment-terms';
import { REJECTION_REASONS, VARIANCE_REASONS } from '../../../modules/receiving/domain/receiving-rules';
import { TRANSPORT_MODES } from '../../../modules/purchasing/po.service';
import { AGING_BUCKETS } from '../../../modules/reports/domain/stock-report-rules';

/**
 * GET /inventory/settings/enums: the option lists the current forms render (backend services/enums.js catalogue),
 * so a form offers what the server accepts. The VALUES come from the platform's own lists wherever it has one (item
 * types, units, adjustment types and reasons, payment terms, QC rejection and variance reasons, urgencies, transport
 * modes, aging buckets): a value the platform would refuse is never offered. The LABELS are the current app's words
 * (display data); a platform value it has no word for keeps the platform's. Lists the platform has no counterpart of
 * (statuses in the current app's codes, which the compat layer answers in; dispositions, decisions, return targets,
 * types) are the current app's fixed words.
 */
type Option = { value: string; label: string };
const opts = (pairs: [string, string][]): Option[] => pairs.map(([value, label]) => ({ value, label }));
const labelled = (values: readonly string[], words: Record<string, string>, fallback: Record<string, string> = {}): Option[] =>
  values.map((value) => ({ value, label: words[value] ?? fallback[value] ?? value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) }));

/** The current app's words for the values the platform also has (enums.js LABELS and its lists' labels) */
const WORDS = {
  itemType: { paper: 'Paper', ink: 'Ink & chemicals', films: 'Films & plates', packing: 'Packing', other: 'Other' } as Record<string, string>,
  adjustmentType: { increase: 'Increase (add stock)', decrease: 'Decrease (remove stock)', write_off: 'Write off (damage / loss)', correction: 'Correction', opening: 'Opening balance', audit: 'Physical count' } as Record<string, string>,
  adjustmentReason: { damaged: 'Damaged stock', lost: 'Lost / stolen', found: 'Found / recovered', expired: 'Expired stock', correction: 'Stock correction', opening: 'Opening balance', transfer: 'Transfer between bins', audit: 'Inventory audit', other: 'Other' } as Record<string, string>,
  transportMode: { road: 'Road', rail: 'Rail', air: 'Air', sea: 'Sea', courier: 'Courier', other: 'Other' } as Record<string, string>,
  unit: { g: 'g (gram)', Ltr: 'Ltr (litre)', Mtr: 'Mtr (metre)', Sqm: 'sq m' } as Record<string, string>,
  agingBucket: { '0_30': '0–30 days', '31_60': '31–60 days', '61_90': '61–90 days', '91_180': '91–180 days', over_180: 'Over 180 days' } as Record<string, string>,
};
const AGING_MAX_DAYS: Record<string, number | null> = { '0_30': 30, '31_60': 60, '61_90': 90, '91_180': 180, over_180: null };

/** The current app's units per item type, in the platform's spelling (m → Mtr, sqm → Sqm); units it has not, left out */
const UNITS_BY_ITEM_TYPE: Record<string, string[]> = {
  paper: ['Sheets', 'Ream', 'Kg'],
  ink: ['Kg', 'g', 'Ltr', 'ml', 'Pcs'],
  films: ['Pcs', 'Roll', 'Mtr', 'Sqm'],
  packing: ['Pcs', 'Box', 'Roll', 'Mtr', 'Kg'],
};
/** The current app's unit aliases (enums.js unitAliases) to the platform's units */
const UNIT_ALIASES: Record<string, string> = {
  sheets: 'Sheets', sheet: 'Sheets', sht: 'Sheets', shts: 'Sheets', kg: 'Kg', kgs: 'Kg', kilogram: 'Kg', kilograms: 'Kg', g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g',
  pcs: 'Pcs', pc: 'Pcs', piece: 'Pcs', pieces: 'Pcs', nos: 'Nos', no: 'Nos', unit: 'Pcs', units: 'Pcs', each: 'Pcs', ltr: 'Ltr', l: 'Ltr', litre: 'Ltr', liter: 'Ltr', litres: 'Ltr', liters: 'Ltr',
  ml: 'ml', ream: 'Ream', reams: 'Ream', box: 'Box', boxes: 'Box', roll: 'Roll', rolls: 'Roll', m: 'Mtr', mtr: 'Mtr', meter: 'Mtr', metre: 'Mtr', meters: 'Mtr', metres: 'Mtr',
  sqm: 'Sqm', pkt: 'Pkt', packet: 'Pkt', set: 'Set',
};

/** The current app's status codes and words (the compat layer answers its documents in these codes) */
const STATUSES = {
  mr: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['under_review', 'Under review'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['partially_fulfilled', 'Partly issued'], ['fulfilled', 'Fully issued'], ['cancelled', 'Cancelled'], ['closed', 'Closed']]),
  po: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['approved', 'Approved'], ['sent_to_vendor', 'Sent to supplier'], ['acknowledged', 'Confirmed by supplier'], ['supplier_rejected', 'Rejected by supplier'], ['partially_received', 'Partly received'], ['received', 'Received'], ['closed', 'Closed'], ['cancelled', 'Cancelled']]),
  poLine: opts([['open', 'Open'], ['partially_received', 'Partly received'], ['received', 'Received'], ['closed_short', 'Closed short'], ['cancelled', 'Cancelled']]),
  grn: opts([['draft', 'Draft'], ['pending_qc', 'Pending QC'], ['qc_passed', 'QC passed'], ['qc_failed', 'QC failed'], ['posted', 'Posted to stock'], ['cancelled', 'Cancelled']]),
  issue: opts([['draft', 'Draft'], ['issued', 'Issued'], ['partially_returned', 'Partly returned'], ['returned', 'Returned'], ['cancelled', 'Cancelled']]),
  rfq: opts([['draft', 'Draft'], ['sent', 'Sent'], ['partially_received', 'Quotes coming in'], ['all_received', 'All quotes in'], ['closed', 'Supplier selected'], ['po_generated', 'PO created'], ['cancelled', 'Cancelled']]),
  quotationReview: opts([['pending_review', 'Pending review'], ['selected', 'Supplier selected'], ['sent_for_po', 'Sent for PO'], ['returned', 'Sent back'], ['cancelled', 'Cancelled']]),
  quote: opts([['pending', 'Pending'], ['received', 'Received'], ['selected', 'Selected'], ['rejected', 'Rejected'], ['expired', 'Expired']]),
  purchaseReturn: opts([['draft', 'Draft'], ['submitted', 'Submitted'], ['sent_to_vendor', 'Sent to supplier'], ['acknowledged', 'Acknowledged'], ['credit_received', 'Credit received'], ['replacement_received', 'Replacement received'], ['replacement_pending', 'Replacement expected'], ['debit_note_raised', 'Debit note raised'], ['closed', 'Closed'], ['cancelled', 'Cancelled'], ['disputed', 'Disputed']]),
  debitNote: opts([['draft', 'Draft'], ['sent', 'Sent'], ['accepted', 'Accepted'], ['partially_settled', 'Partly settled'], ['settled', 'Settled'], ['disputed', 'Disputed'], ['cancelled', 'Cancelled']]),
  adjustment: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['posted', 'Posted'], ['cancelled', 'Cancelled']]),
  audit: opts([['draft', 'Draft'], ['in_progress', 'In progress'], ['pending_review', 'Pending review'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]),
};

/** The current app's GST rate list (gstSettings DEFAULT_GST_RATES): the rates the forms offer; the platform takes any 0–100 */
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];

export const inventoryEnums = () => {
  const units = labelled(Object.keys(UNITS), WORDS.unit);
  const unitOf = (u: string) => units.find((x) => x.value === u) as Option;
  return {
    itemTypes: labelled([...PURCHASED_ITEM_TYPES], WORDS.itemType, Object.fromEntries(Object.entries(ITEM_TYPES).map(([k, v]) => [k, v.label]))),
    urgencyLevels: labelled(URGENCIES, URGENCY_LABELS as Record<string, string>),
    transportModes: labelled(TRANSPORT_MODES, WORDS.transportMode),
    paymentTerms: PAYMENT_TERMS,
    rejectionReasons: labelled(Object.keys(REJECTION_REASONS), REJECTION_REASONS),
    // Adjustments by hand: a stock count's ("audit") is made by its count, never typed (adjustment-rules.ts)
    adjustmentReasons: labelled(Object.keys(ADJUSTMENT_REASONS), WORDS.adjustmentReason, ADJUSTMENT_REASONS),
    returnDispositions: opts([['return_to_vendor', 'Return to supplier'], ['scrap', 'Scrapped'], ['rework', 'Rework'], ['hold', 'Kept']]),
    qcStatuses: opts([['pending', 'Pending'], ['passed', 'Passed'], ['failed', 'Failed'], ['partial', 'Partial']]),
    varianceReasons: labelled(Object.keys(VARIANCE_REASONS), VARIANCE_REASONS),
    adjustmentTypes: labelled(Object.keys(ADJUSTMENT_TYPES), WORDS.adjustmentType, ADJUSTMENT_TYPES),
    returnDecisions: opts([['replacement', 'Send replacement goods'], ['debit_note', 'Accept a debit note']]),
    issueReturnTargets: opts([['stock', 'Back to stock (usable)'], ['quarantine', 'Quarantine (rejected at the machine)']]),
    supplementaryReasons: opts([['wastage', 'Wastage (extra sheets for make-ready / spoilage)'], ['other', 'Other extra requirement']]),
    units,
    unitsByItemType: { ...Object.fromEntries(Object.entries(UNITS_BY_ITEM_TYPE).map(([type, list]) => [type, list.filter((u) => UNITS[u]).map(unitOf)])), other: units },
    unitAliases: Object.fromEntries(Object.entries(UNIT_ALIASES).filter(([, u]) => UNITS[u])),
    debitNoteTypes: opts([['goods_return', 'Goods returned'], ['price_difference', 'Price difference'], ['quality_claim', 'Quality claim'], ['shortage', 'Shortage']]),
    issueTypes: opts([['full', 'Full'], ['partial', 'Partial']]),
    returnTypes: opts([['rejection', 'Rejected at quality check'], ['excess', 'Excess supplied'], ['damaged_in_transit', 'Damaged in transit'], ['wrong_item', 'Wrong item']]),
    agingBuckets: AGING_BUCKETS.map((value) => ({ value, label: WORDS.agingBucket[value] ?? value, maxDays: AGING_MAX_DAYS[value] ?? null })),
    statuses: STATUSES,
    gstRates: GST_RATES,
  };
};
