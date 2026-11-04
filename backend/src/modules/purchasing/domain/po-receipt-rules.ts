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
 * still due, whose delivery date has passed by the company's date (the delivery day itself is not late yet). The
 * platform's PO has one delivery date (no line schedules). { dueDate, daysLate } or null
 */
export const overdueOf = (po: { status: string; onHold: boolean; deliveryDate: string | null }, stillToCome: number, today: string): { dueDate: string; daysLate: number } | null => {
  if (!WITH_SUPPLIER.includes(po.status) || po.onHold || !po.deliveryDate || stillToCome <= 0 || po.deliveryDate >= today) return null;
  return { dueDate: po.deliveryDate, daysLate: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${po.deliveryDate}T00:00:00Z`)) / 864e5) };
};
