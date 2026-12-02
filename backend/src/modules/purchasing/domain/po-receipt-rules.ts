import { roundTo } from '../../../common/numbers';

/**
 * A PO's receipt progress (domain: no database), as agreed for the current app: a PO line's status follows what it
 * received and what was closed short, the PO follows its lines; what a line can still receive; what is still due and
 * whether the PO is overdue. Receiving reads them for its GRNs.
 */

export type PoLineStatus = 'open' | 'partially_received' | 'received' | 'closed_short' | 'cancelled';

/**
 * A PO line's progress: in its own (order) unit when the line keeps it (SAP: the PO history in the order unit:
 * 120 + 95 + 35 Kg is 250 Kg, whatever the sheets' rounding), else in stock units
 */
export interface LineProgress { quantityStock: number; receivedStock: number; closedShortStock: number; quantity?: number; receivedQty?: number; closedShortQty?: number }
const progressOf = (l: LineProgress) => (l.quantity !== undefined && l.receivedQty !== undefined && l.closedShortQty !== undefined
  ? { ordered: l.quantity, received: l.receivedQty, closedShort: l.closedShortQty }
  : { ordered: l.quantityStock, received: l.receivedStock, closedShort: l.closedShortStock });

/** A PO line's status from what it received and what was closed short (the ordered quantity is never edited) */
export const poLineStatus = (l: LineProgress & { status: string }): PoLineStatus => {
  if (l.status === 'cancelled') return 'cancelled';
  const p = progressOf(l);
  if (roundTo(p.received + p.closedShort - p.ordered, 3) >= 0) {
    return p.closedShort > 0 && roundTo(p.received - p.ordered, 3) < 0 ? 'closed_short' : 'received';
  }
  return p.received > 0 || p.closedShort > 0 ? 'partially_received' : 'open';
};

/** The PO's lifecycle action its lines call for now (null: none; it stays as it is) */
export const poReceiptAction = (status: string, lineStatuses: string[]): 'receive_all' | 'receive_part' | null => {
  const live = lineStatuses.filter((s) => s !== 'cancelled');
  if (!live.length) return null;
  if (live.every((s) => s === 'received' || s === 'closed_short')) return status === 'received' ? null : 'receive_all';
  if (live.some((s) => s !== 'open')) return status === 'partially_received' ? null : 'receive_part';
  return null;
};

/**
 * The action that re-opens a closed PO to the status its live lines give (ERPNext: set_status from per_received after
 * update_status('Submitted')): all received or closed short → received; something received or closed short → partly
 * received; nothing yet → sent
 */
export const poReopenAction = (liveLineStatuses: string[]): 'reopen_received' | 'reopen_receipt' | 'reopen_sent' => {
  if (liveLineStatuses.length && liveLineStatuses.every((s) => s === 'received' || s === 'closed_short')) return 'reopen_received';
  return liveLineStatuses.some((s) => s !== 'open') ? 'reopen_receipt' : 'reopen_sent';
};

/** What a PO line can still receive: ordered − received − closed short − in GRNs not yet checked */
export const openOnLine = (l: { quantityStock: number; receivedStock: number; closedShortStock: number }, inOpenGrns: number): number =>
  Math.max(0, roundTo(l.quantityStock - l.receivedStock - l.closedShortStock - inOpenGrns, 3));

/**
 * What a PO line may still receive with an over-receipt tolerance (the current app's over_receipt_tolerance_percent):
 * (ordered − closed short) × (1 + % / 100) − received − in open GRNs, in the line's own unit when it keeps it (see
 * LineProgress); 0 % is openOnLine
 */
export const openWithTolerance = (l: LineProgress, inOpenGrns: number, percent: number): number => {
  const p = progressOf(l);
  return Math.max(0, roundTo((p.ordered - p.closedShort) * (1 + (percent || 0) / 100) - p.received - inOpenGrns, 3));
};

/** The steps at which a PO is with the supplier (the current app's WITH_SUPPLIER: sent, partly received) */
export const WITH_SUPPLIER = ['sent', 'partially_received'];

/**
 * What a PO still waits for, per line in the line's own unit (ordered less received and closed short), as the current
 * app's delivery reminder lists it; cancelled and finished lines are left out
 */
export const stillDue = (lines: (LineProgress & { itemName: string; status: string; quantity: number; uom: string })[]) => lines
  .filter((l) => l.status !== 'cancelled' && l.quantityStock > 0)
  .map((l) => ({
    itemName: l.itemName, uom: l.uom,
    quantity: l.receivedQty !== undefined && l.closedShortQty !== undefined ? Math.max(0, roundTo(l.quantity - l.receivedQty - l.closedShortQty, 3))
      : roundTo((Math.max(0, l.quantityStock - l.receivedStock - l.closedShortStock) * l.quantity) / l.quantityStock, 3),
  }))
  .filter((l) => l.quantity > 0);

/**
 * Overdue (the current app's overdueOf, user decision 2026-10-24): a PO with the supplier, not on hold, with goods
 * still due, whose delivery date has passed by the company's date (the delivery day itself is not late yet). Each line
 * is due on its own date (report 2026-12-01 item 18; ERPNext: schedule_date per item), else the PO's: the PO is late
 * once a line still open is past its date, and its due date is the earliest such line's. { dueDate, daysLate } or null
 */
export const overdueOf = (
  po: { status: string; onHold: boolean; deliveryDate: string | null; lines?: { status: string; deliveryDate?: string | null }[] },
  stillToCome: number, today: string,
): { dueDate: string; daysLate: number } | null => {
  if (!WITH_SUPPLIER.includes(po.status) || po.onHold || stillToCome <= 0) return null;
  const open = (po.lines ?? []).filter((l) => l.status === 'open' || l.status === 'partially_received');
  const due = open.length ? open.map((l) => l.deliveryDate ?? po.deliveryDate).filter((d): d is string => !!d).sort()[0] ?? null : po.deliveryDate;
  if (!due || due >= today) return null;
  return { dueDate: due, daysLate: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 864e5) };
};

/**
 * A PO's status as ERPNext's Purchase Order shows it (owner 2026-12-01: the same as ERPNext, in the words on screen;
 * no billing here): Draft, Pending Approval (the approval rule's step), To Receive, Completed, On Hold, Closed,
 * Cancelled. Our lifecycle codes stay (history); how far it got is per_received, not a status
 */
export type PoStatusWord = 'Draft' | 'Pending Approval' | 'To Receive' | 'Completed' | 'On Hold' | 'Closed' | 'Cancelled';
export const poStatusWord = (status: string, onHold: boolean): PoStatusWord => {
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'closed') return 'Closed';
  if (status === 'received') return 'Completed';
  if (onHold) return 'On Hold';
  if (status === 'draft') return 'Draft';
  if (status === 'pending_approval') return 'Pending Approval';
  return 'To Receive';
};
