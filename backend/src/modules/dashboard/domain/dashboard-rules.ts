import { addDays, DEFAULT_TIME_ZONE } from '../../../common/local-dates';
/**
 * The dashboard's figures (domain: no database): which documents in which statuses each one counts, and under which
 * read right, as the current app's Dashboard summary (pending / total per stage, the charts) and its inventory
 * dashboard (approvals waiting, GRNs in QC, low stock) have them, on the platform's own statuses.
 */
import { JOB_CARD_RUNNING } from '../../production/production-types';
import { OPEN_RFQ } from '../../purchasing/domain/open-statuses';
import { MR_IN_REVIEW } from '../../stock/domain/mr-rules';

export { DEFAULT_TIME_ZONE };
/** The orders chart offers 7 / 15 / 30 days: the summary always carries 30 (as the current app) */
export const CHART_DAYS = 30;

/**
 * The order flow's stages: pending (the current app's "not complete") and total (not cancelled). As TEAM's summary
 * counts (2026-12-21 compare): an SOB is pending until complete (waiting for approval too), an ArtWork while pending or
 * with the client (approval_pending; one sent back for correction or rejected is not counted), a Job Card until it is
 * complete
 */
export const PIPELINE = [
  { key: 'orderReceived', docType: 'OR', right: 'orderreceivedreport_read', pending: ['pending'] },
  { key: 'salesOrderBooking', docType: 'SOB', right: 'salesOrderBooking_read', pending: ['pending', 'pending_approval'] },
  { key: 'artwork', docType: 'AW', right: 'artWork_read', pending: ['pending', 'approval_pending'] },
  { key: 'jobsheet', docType: 'JS', right: 'jobSheetPreparation_read', pending: ['pending'] },
  { key: 'jobcard', docType: 'JC', right: 'jobcardgenerate_read', pending: JOB_CARD_RUNNING },
] as const;

/**
 * Counts of documents in these statuses (the inventory dashboard's and dispatch's), each within the plants where the
 * caller holds any one of its rights: a quotation review's readers and its reviewers (QR_READERS, owner decision
 * 2026-10-31: choosing the supplier is reading it)
 */
export const STATUS_FIGURES = [
  // Waiting for a decision: submitted, or held at review (the current app's PENDING_APPROVAL + UNDER_REVIEW)
  { key: 'mrWaitingForReview', docType: 'MR', rights: ['materialRequisition_read'], statuses: MR_IN_REVIEW },
  { key: 'stockAdjustmentsPendingApproval', docType: 'ADJ', rights: ['stockAdjustment_read'], statuses: ['pending_approval'] },
  { key: 'rfqsOpen', docType: 'RFQ', rights: ['rfq_read'], statuses: OPEN_RFQ },
  { key: 'rfqsDraft', docType: 'RFQ', rights: ['rfq_read'], statuses: ['draft'] },
  { key: 'rfqsWaitingForQuotes', docType: 'RFQ', rights: ['rfq_read'], statuses: ['sent'] },
  { key: 'rfqsInReview', docType: 'RFQ', rights: ['rfq_read'], statuses: ['sent_for_review'] },
  { key: 'quotationReviewsPending', docType: 'QR', rights: ['quotationReview_read', 'quotationReview_approve'], statuses: ['pending'] },
  { key: 'grnsInQc', docType: 'GRN', rights: ['grn_read'], statuses: ['sent_to_qc'] },
  { key: 'grnsDraft', docType: 'GRN', rights: ['grn_read'], statuses: ['draft'] },
  { key: 'purchaseReturnsOpen', docType: 'PRET', rights: ['purchaseReturn_read'], statuses: ['draft', 'sent', 'replacement_pending', 'debit_note_raised'] },
  { key: 'dispatchDrafts', docType: 'DSP', rights: ['dispatch_read'], statuses: ['draft'] },
] as const;

/** The process approval chart's Pending (TEAM's: a step not sent yet; a draft, or one sent back, is not counted) */
export const PROCESS_PENDING = ['pending'] as const;

/** The process approval chart's kinds done once sent to their vendor (the old team's dashboard counts them complete then) */
export const SENT_IS_DONE: ReadonlySet<string> = new Set(['foils', 'emboss', 'printing_plate', 'coating_plate']);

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

/** A date 'YYYY-MM-DD' moved by whole days: the shared one (common/local-dates) */
export { addDays };

/**
 * The home page's cards (owner 2026-11-09: what needs attention, at a glance; SAP Fiori launchpad tiles, Dynamics 365
 * workspace tiles): each one a count of work waiting somewhere, under the right that sees that work, opening the list it
 * counts. tone: red, something is late or stuck; orange, it waits for someone here; blue, it waits for someone outside
 * (a client, a vendor). A card with nothing in it is still sent (0): the screen shows it quietly
 */
export type HomeTone = 'red' | 'orange' | 'blue';
export interface HomeCardDef {
  key: string;
  group: 'Sales' | 'Planning' | 'Production' | 'Store' | 'Purchase' | 'Quality' | 'Dispatch';
  title: string;
  /** One line: what it means and what to do */
  hint: string;
  tone: HomeTone;
  /** The list it opens, and the tab of it (the list's location.state.activeTab, or a ?view=) */
  path: string;
  tab?: string;
  /** Counted from the documents' statuses: its type, statuses and the rights that may see it */
  docType?: string;
  statuses?: readonly string[];
  rights: readonly string[];
}

export const HOME_CARDS: readonly HomeCardDef[] = [
  { key: 'cpoToAccept', group: 'Sales', title: 'Customer POs to accept', hint: 'Received from the client, not yet made into Orders', tone: 'orange', path: '/admin/customer-pos', tab: 'received', docType: 'CPO', statuses: ['received'], rights: ['orderreceivedreport_read'] },
  { key: 'ordersLate', group: 'Sales', title: 'Orders past their due date', hint: 'Not dispatched, and the delivery date has passed', tone: 'red', path: '/admin/order-received', rights: ['orderreceivedreport_read'] },
  // Its title and hint say the days of the setting (dueSoonWords)
  { key: 'ordersDueSoon', group: 'Sales', title: 'Orders due soon', hint: 'Not dispatched yet, due soon', tone: 'orange', path: '/admin/order-received', rights: ['orderreceivedreport_read'] },
  { key: 'ordersToComplete', group: 'Sales', title: 'Orders to complete', hint: 'Complete the order to make its SOB', tone: 'orange', path: '/admin/order-received', tab: 'pending', docType: 'OR', statuses: ['pending'], rights: ['orderreceivedreport_read'] },
  { key: 'sobsToComplete', group: 'Sales', title: 'SOBs to complete', hint: 'Set the process and complete it to start the ArtWork', tone: 'orange', path: '/admin/sales-order-booking', docType: 'SOB', statuses: ['pending'], rights: ['salesOrderBooking_read'] },
  { key: 'sobsToApprove', group: 'Sales', title: 'SOBs to approve', hint: 'Completed SOBs waiting for your approval', tone: 'orange', path: '/admin/sales-order-booking', tab: 'pending_approval', docType: 'SOB', statuses: ['pending_approval'], rights: ['salesOrderBooking_approve'] },
  { key: 'artworksToDesign', group: 'Sales', title: 'ArtWorks to prepare', hint: 'Design and send to the client', tone: 'orange', path: '/admin/art-work', tab: 'pending', docType: 'AW', statuses: ['pending'], rights: ['artWork_read'] },
  { key: 'artworksToCorrect', group: 'Sales', title: 'ArtWorks to correct', hint: 'The client asked for changes or rejected them', tone: 'red', path: '/admin/art-work', tab: 'correction_required', docType: 'AW', statuses: ['correction_required', 'rejected'], rights: ['artWork_read'] },
  { key: 'artworksWithClient', group: 'Sales', title: 'ArtWorks with the client', hint: 'Waiting for the client\'s approval', tone: 'blue', path: '/admin/art-work', tab: 'approval_pending', docType: 'AW', statuses: ['approval_pending'], rights: ['artWork_read'] },
  { key: 'jobSheetsPending', group: 'Planning', title: 'Job Sheets to complete', hint: 'Complete the sheet to make its Job Card', tone: 'orange', path: '/admin/job-sheet-preparation', docType: 'JS', statuses: ['pending'], rights: ['jobSheetPreparation_read'] },
  { key: 'stepsWithUs', group: 'Planning', title: 'Plates and dies to send', hint: 'Not sent to the vendor yet, or sent back to us', tone: 'orange', path: '/admin/printing-plate', rights: [] },
  { key: 'stepsWithVendor', group: 'Planning', title: 'Plates and dies with vendors', hint: 'Sent, not received yet', tone: 'blue', path: '/admin/printing-plate', rights: [] },
  { key: 'requisitionsToApprove', group: 'Store', title: 'Requisitions to approve', hint: 'Extra material and purchase requisitions waiting for a decision', tone: 'orange', path: '/admin/inventory/review', rights: ['materialRequisition_approve'] },
  { key: 'issuesToConfirm', group: 'Store', title: 'Issue slips to confirm', hint: 'Saved as drafts: issue them to post the stock', tone: 'orange', path: '/admin/inventory/material-issue', docType: 'MI', statuses: ['draft'], rights: ['stock_read'] },
  { key: 'adjustmentsToApprove', group: 'Store', title: 'Stock adjustments to approve', hint: 'Count differences waiting for approval', tone: 'orange', path: '/admin/inventory/stock-adjustment', docType: 'ADJ', statuses: ['pending_approval'], rights: ['stockAdjustment_read'] },
  { key: 'lowStock', group: 'Store', title: 'Items below reorder level', hint: 'Free stock under its reorder point', tone: 'red', path: '/admin/inventory/material-requisition?view=low', rights: ['stock_read'] },
  { key: 'gateOpen', group: 'Store', title: 'Lorries at the gate', hint: 'Gate entries with no GRN yet', tone: 'orange', path: '/admin/inventory/gate-entry', docType: 'GATE', statuses: ['open'], rights: ['grn_read'] },
  { key: 'reviewsToDecide', group: 'Purchase', title: 'Quotations to decide', hint: 'Compare the quotes and choose the supplier', tone: 'orange', path: '/admin/inventory/quotation-review', docType: 'QR', statuses: ['pending'], rights: ['quotationReview_read', 'quotationReview_approve'] },
  { key: 'draftPos', group: 'Purchase', title: 'POs to send', hint: 'Draft purchase orders not sent to the supplier', tone: 'orange', path: '/admin/inventory/purchase-order', docType: 'PO', statuses: ['draft'], rights: ['purchaseOrder_read'] },
  { key: 'posOverdue', group: 'Purchase', title: 'POs overdue', hint: 'The delivery date has passed, goods not all received', tone: 'red', path: '/admin/inventory/purchase-order', rights: ['purchaseOrder_read'] },
  { key: 'rfqsWaiting', group: 'Purchase', title: 'RFQs waiting for quotes', hint: 'Sent to suppliers, quotes not all in', tone: 'blue', path: '/admin/inventory/vendor-rfq', docType: 'RFQ', statuses: ['sent'], rights: ['rfq_read'] },
  { key: 'grnsInQc', group: 'Quality', title: 'GRNs waiting for QC', hint: 'Received goods in quality inspection: not usable until checked', tone: 'orange', path: '/admin/inventory/quality-check', docType: 'GRN', statuses: ['sent_to_qc'], rights: ['grn_read'] },
  { key: 'readyToDispatch', group: 'Dispatch', title: 'Orders ready to dispatch', hint: 'Produced and not fully dispatched', tone: 'orange', path: '/admin/dispatch', rights: ['dispatch_read'] },
  { key: 'dispatchDrafts', group: 'Dispatch', title: 'Dispatches to send', hint: 'Saved as drafts', tone: 'orange', path: '/admin/dispatch', docType: 'DSP', statuses: ['draft'], rights: ['dispatch_read'] },
  // Owner 2026-12-03: a card's timer running longer than its plant's longest shift was most likely left running
  { key: 'stepsToClose', group: 'Production', title: 'Steps to close', hint: 'All their material is taken: open each and press Complete', tone: 'orange', path: '/admin/manufacturing/shop-floor', rights: ['jobcardgenerate_read'] },
  { key: 'timersLeftRunning', group: 'Production', title: 'Timers left running', hint: 'Running longer than a shift: pause or complete them with their real time', tone: 'red', path: '/admin/manufacturing/machines', rights: ['jobcardgenerate_read'] },
];

/** An order's due date: its order date and its days to deliver */
export const DUE_SOON_DAYS = 7;
/** The setting (owner 2026-11-22: was the typed 7): an order due within this many days counts as due soon on the home page */
export const DUE_SOON_SETTING = 'dashboard.due_soon_days';

/** The "due soon" card's words for the setting's days: "Orders due in 7 days", "Orders due in 1 day" */
export const dueSoonWords = (days: number): { title: string; hint: string } => {
  const span = `${days} ${days === 1 ? 'day' : 'days'}`;
  return { title: `Orders due in ${span}`, hint: `Not dispatched yet, due within ${span}` };
};
