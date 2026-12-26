import { DISPLAY_WORDS } from '../../../common/display-words';
import { GST_RATE_OPTIONS } from '../../../core/tax/gst-rates';
import { ITEM_TYPES, PURCHASED_ITEM_TYPES } from '../../../modules/masters/domain/item-types';
import type { UnitBook } from '../../../modules/masters/domain/units';
import { ADJUSTMENT_TYPES } from '../../../modules/stock/domain/adjustment-rules';
import { URGENCIES, URGENCY_LABELS } from '../../../modules/stock/domain/mr-rules';
import { REJECTION_REASONS } from '../../../modules/receiving/domain/receiving-rules';
import { TRANSFER_PURPOSES } from '../../../modules/stock/stock-transfer.service';
import { agingBucketsOf } from '../../../modules/reports/domain/stock-report-rules';
import { BUYING_TYPES, LOT_SIZINGS, REVIEW_METHODS } from '../../../modules/stock/domain/planning-policy-rules';
import { PROCESS_FORMS } from '../../../modules/masters/categories.service';
import { NEEDS_GSTIN } from '../../../modules/masters/domain/parties';

/**
 * GET /inventory/settings/enums: the option lists the current forms render (backend services/enums.js catalogue),
 * so a form offers what the server accepts. The VALUES come from the platform's own lists wherever it has one (item
 * types, adjustment types, urgencies, GST slabs, aging buckets): a value the platform would refuse is never offered. The LABELS are the current app's words
 *  (display data); the reasons and the return lists are the Reasons master's and the units Master › Units' (the settings controller adds them); a platform value it has no word for keeps the platform's. The statuses
 * (in the current app's codes, which the compat layer answers in) are the current app's fixed words.
 */
type Option = { value: string; label: string };
const opts = (pairs: [string, string][]): Option[] => pairs.map(([value, label]) => ({ value, label }));
const labelled = (values: readonly string[], words: Record<string, string>, fallback: Record<string, string> = {}): Option[] =>
  values.map((value) => ({ value, label: words[value] ?? fallback[value] ?? value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) }));

/** The current app's words for the values the platform also has (enums.js LABELS and its lists' labels) */
const WORDS = {
  // The one display-words map's (common/display-words.ts), so the forms and the downloads say the same
  itemType: DISPLAY_WORDS.itemType as Record<string, string>,
  adjustmentType: DISPLAY_WORDS.adjustmentType as Record<string, string>,
  transferPurpose: { putaway: 'Putaway (receiving bin → storage)', transfer: 'Transfer between bins', release_from_quarantine: 'Release from quarantine', scrap: 'Scrap (write off)', send_to_vendor: 'Send to vendor (tool blanks)' } as Record<string, string>,
  // A planning policy's choices (the rest read as their codes: Common stock, Periodic …)
  planning: { job_specific: 'Job-specific', lot_for_lot: 'Lot for lot (only the gap)', min_max: 'Min-Max (fill to the Max)' } as Record<string, string>,
};

/**
 * The unit boxes' lists, from the company's units (Master › Units): the active ones with their words; per item type
 * the ones offered for it (other: every one; a type none is offered for is left out, so the form shows them all); and
 * every spelling a unit is known by (its code in lower case and its other spellings) to its code, inactive ones too, as
 * the current app's enums.js unitAliases
 */
export const unitEnums = (book: UnitBook) => {
  const active = book.all.filter((u) => u.active);
  const units: Option[] = active.map((u) => ({ value: u.code, label: u.label }));
  const forType = (type: string) => active.filter((u) => u.itemTypes.includes(type)).map((u) => ({ value: u.code, label: u.label }));
  return {
    units,
    unitsByItemType: {
      ...Object.fromEntries(PURCHASED_ITEM_TYPES.filter((t) => t !== 'other').map((t) => [t, forType(t)] as const).filter(([, list]) => list.length)),
      other: units,
    },
    unitAliases: Object.fromEntries(book.all.flatMap((u) => [[u.code.toLowerCase(), u.code], ...u.aliases.map((a) => [a, u.code])])),
  };
};

/**
 * The current app's status codes and words (the compat layer answers its documents in these codes). The words are
 * the screens' status registry's (frontend shared/doc/statusRegistry.js), so a filter and a pill say the same
 */
const STATUSES = {
  mr: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['under_review', 'In review'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['partially_fulfilled', 'Partly issued'], ['fulfilled', 'Fulfilled'], ['cancelled', 'Cancelled'], ['closed', 'Closed']]),
  po: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['approved', 'Approved'], ['sent_to_vendor', 'Sent to supplier'], ['acknowledged', 'Confirmed by supplier'], ['supplier_rejected', 'Supplier rejected'], ['partially_received', 'Partly received'], ['received', 'Received'], ['closed', 'Closed'], ['cancelled', 'Cancelled']]),
  poLine: opts([['open', 'Open'], ['partially_received', 'Partly received'], ['received', 'Received'], ['closed_short', 'Closed short'], ['cancelled', 'Cancelled']]),
  grn: opts([['draft', 'Draft'], ['pending_qc', 'Pending QC'], ['qc_passed', 'QC done'], ['qc_failed', 'QC failed'], ['posted', 'Posted'], ['cancelled', 'Cancelled']]),
  issue: opts([['draft', 'Draft'], ['issued', 'Issued'], ['partially_returned', 'Partly returned'], ['returned', 'Returned'], ['cancelled', 'Cancelled']]),
  rfq: opts([['draft', 'Draft'], ['sent', 'Sent'], ['partially_received', 'Quotes coming in'], ['all_received', 'All quotes in'], ['closed', 'Supplier selected'], ['po_generated', 'Sent for PO'], ['cancelled', 'Cancelled']]),
  quotationReview: opts([['pending_review', 'Pending review'], ['selected', 'Supplier selected'], ['sent_for_po', 'Sent for PO'], ['returned', 'Sent back'], ['cancelled', 'Cancelled']]),
  quote: opts([['pending', 'Pending'], ['received', 'Received'], ['selected', 'Selected'], ['rejected', 'Rejected'], ['expired', 'Expired']]),
  purchaseReturn: opts([['draft', 'Not sent'], ['submitted', 'Submitted'], ['sent_to_vendor', 'Sent to supplier'], ['acknowledged', 'Acknowledged'], ['credit_received', 'Credit received'], ['replacement_received', 'Replacement received'], ['replacement_pending', 'Replacement expected'], ['debit_note_raised', 'Debit note raised'], ['closed', 'Closed'], ['cancelled', 'Cancelled'], ['disputed', 'Disputed']]),
  debitNote: opts([['draft', 'Draft'], ['sent', 'Sent'], ['accepted', 'Accepted'], ['partially_settled', 'Partly settled'], ['settled', 'Settled'], ['disputed', 'Disputed'], ['cancelled', 'Cancelled']]),
  adjustment: opts([['draft', 'Draft'], ['pending_approval', 'Pending approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['posted', 'Posted'], ['cancelled', 'Cancelled']]),
  audit: opts([['draft', 'Draft'], ['in_progress', 'In progress'], ['pending_review', 'Pending review'], ['completed', 'Completed'], ['cancelled', 'Cancelled']]),
};

export const inventoryEnums = () => {
  return {
    itemTypes: labelled([...PURCHASED_ITEM_TYPES], WORDS.itemType, Object.fromEntries(Object.entries(ITEM_TYPES).map(([k, v]) => [k, v.label]))),
    urgencyLevels: labelled(URGENCIES, URGENCY_LABELS as Record<string, string>),
    // Modes of transport and payment terms are the Reasons master's: the settings controller adds them
    rejectionReasons: labelled(Object.keys(REJECTION_REASONS), REJECTION_REASONS),
    adjustmentTypes: labelled(Object.keys(ADJUSTMENT_TYPES), WORDS.adjustmentType, ADJUSTMENT_TYPES),
    transferPurposes: labelled(TRANSFER_PURPOSES, WORDS.transferPurpose),
    // The units are Master › Units' (unitEnums) and the return lists (dispositions, QC results, decisions, return
    // targets, issue / return / debit note types) Master › Reasons' (fixedOptionsOf): the settings controller adds them
    // The starting buckets; the enums route sends the tenant's own (setting reports.stock_aging_limits)
    agingBuckets: agingBucketsOf().map((b) => ({ value: b.key, label: b.label, maxDays: b.maxDays })),
    statuses: STATUSES,
    // The GST rate slabs, the only rates a line takes: the platform's one list (core/tax/gst-rates), in { value, label }
    gstRates: GST_RATE_OPTIONS,
    // The GST registrations that must have a GST No (the supplier form checks the same list the server does)
    gstNeededFor: [...NEEDS_GSTIN],
    // The Planning Policy page's choices and a category's process forms (the pages keep no copies of their own)
    buyingTypes: labelled(BUYING_TYPES, WORDS.planning),
    lotSizings: labelled(LOT_SIZINGS, WORDS.planning),
    reviewMethods: labelled(REVIEW_METHODS, WORDS.planning),
    processForms: opts(Object.entries(PROCESS_FORMS)),
  };
};
