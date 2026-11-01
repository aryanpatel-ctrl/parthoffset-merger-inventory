import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Receiving rules (domain: no database), as agreed for the current app:
 *  - a GRN line never receives more than its PO line still has open (no tolerance for now); counted ≠ challan needs
 *    a variance reason
 *  - QC per line: accepted + rejected = received exactly (stock units); rejected needs a reason code ("other": a
 *    description)
 *  - a PO line's status follows what it received and what was closed short; the PO follows its lines
 */
export const VARIANCE_REASONS: Record<string, string> = {
  transit_shortage: 'Transit shortage',
  transit_damage: 'Transit damage',
  excess_supplied: 'Excess supplied',
  counting_error: 'Challan counting error',
  other: 'Other',
};

export const REJECTION_REASONS: Record<string, string> = {
  gsm_not_matching: 'GSM not matching',
  size_incorrect: 'Size incorrect',
  physical_damage: 'Physical damage',
  wrong_shade: 'Wrong shade / colour',
  moisture_high: 'Moisture content high',
  poor_surface: 'Poor surface quality',
  wrong_brand: 'Wrong brand',
  expired: 'Expired',
  quantity_mismatch: 'Quantity mismatch',
  other: 'Other',
};

const isQuantity = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A counted quantity that differs from the supplier's challan needs one of the variance reasons */
export const checkVariance = (at: string, l: { quantity: number; challanQuantity?: number | null; varianceReason?: string | null }): string | null => {
  if (l.challanQuantity === undefined || l.challanQuantity === null) return null;
  if (!(isQuantity(l.challanQuantity) && l.challanQuantity >= 0)) throw new DomainError(`${at}: the challan quantity must be 0 or more`, 422);
  if (roundTo(l.challanQuantity - l.quantity, 3) === 0) return null;
  if (!l.varianceReason) throw new DomainError(`${at}: the challan says ${l.challanQuantity}, ${l.quantity} were counted: give the reason (${Object.keys(VARIANCE_REASONS).join(', ')})`, 422);
  if (!VARIANCE_REASONS[l.varianceReason]) throw new DomainError(`${at}: the variance reason is one of: ${Object.keys(VARIANCE_REASONS).join(', ')}`, 422);
  return l.varianceReason;
};

/** A quantity in a unit counted to `decimals` places (Sheets: whole sheets) */
export const assertUnitQuantity = (at: string, q: number, uom: string, decimals: number): void => {
  if (roundTo(q, decimals) !== q) throw new DomainError(`${at}: ${q} is not a quantity of ${uom} (${decimals ? `at most ${decimals} decimals` : 'whole numbers only'})`, 422);
};

export interface QcLineInput { lineId: string; accepted?: number; rejected?: number; reason?: string; note?: string; remarks?: string }
export interface QcLineResult { accepted: number; rejected: number; reason: string | null; note: string | null; remarks: string | null }

/**
 * The inspector's result for every line, once each: accepted + rejected = received exactly (one of the two may be
 * left out: it is the rest); rejected needs a reason code
 */
export const checkQc = (lines: { id: string; lineNo: number; receivedStock: number; uom: string; decimals: number }[], input: QcLineInput[]): Map<string, QcLineResult> => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out = new Map<string, QcLineResult>();
  for (const r of input) {
    const line = byId.get(r.lineId);
    if (!line) throw new DomainError('A QC result is for a line that is not on this GRN', 422);
    const at = `Line ${line.lineNo}`;
    if (out.has(line.id)) throw new DomainError(`${at} has two QC results`, 422);
    const given = (v: unknown) => v !== undefined && v !== null;
    if (given(r.accepted) && !isQuantity(r.accepted)) throw new DomainError(`${at}: the accepted quantity must be a number`, 422);
    if (given(r.rejected) && !isQuantity(r.rejected)) throw new DomainError(`${at}: the rejected quantity must be a number`, 422);
    if (!given(r.accepted) && !given(r.rejected)) throw new DomainError(`${at}: give the accepted or the rejected quantity`, 422);
    const accepted = given(r.accepted) ? (r.accepted as number) : roundTo(line.receivedStock - (r.rejected as number), line.decimals);
    const rejected = given(r.rejected) ? (r.rejected as number) : roundTo(line.receivedStock - (r.accepted as number), line.decimals);
    if (accepted < 0 || rejected < 0) throw new DomainError(`${at}: quantities can't be negative`, 422);
    assertUnitQuantity(at, accepted, line.uom, line.decimals);
    assertUnitQuantity(at, rejected, line.uom, line.decimals);
    if (roundTo(accepted + rejected - line.receivedStock, line.decimals) !== 0) {
      throw new DomainError(`${at}: accepted (${accepted}) + rejected (${rejected}) must be the ${line.receivedStock} ${line.uom} received`, 422);
    }
    let reason: string | null = null;
    let note: string | null = r.note?.trim() || null;
    if (rejected > 0) {
      if (!r.reason || !REJECTION_REASONS[r.reason]) throw new DomainError(`${at}: choose the rejection reason (${Object.keys(REJECTION_REASONS).join(', ')})`, 422);
      if (r.reason === 'other' && !note) throw new DomainError(`${at}: describe the rejection reason`, 422);
      reason = r.reason;
    } else {
      note = null;
    }
    out.set(line.id, { accepted, rejected, reason, note, remarks: r.remarks?.trim() || null });
  }
  const missing = lines.filter((l) => !out.has(l.id));
  if (missing.length) throw new DomainError(`Every line needs its QC result (line ${missing.map((l) => l.lineNo).join(', ')} has none)`, 422);
  return out;
};

export type PoLineStatus = 'open' | 'partially_received' | 'received' | 'closed_short' | 'cancelled';

/** A PO line's status from what it received and what was closed short (the ordered quantity is never edited) */
export const poLineStatus = (l: { status: string; quantityStock: number; receivedStock: number; closedShortStock: number }): PoLineStatus => {
  if (l.status === 'cancelled') return 'cancelled';
  if (roundTo(l.receivedStock + l.closedShortStock - l.quantityStock, 3) >= 0) {
    return l.closedShortStock > 0 && roundTo(l.receivedStock - l.quantityStock, 3) < 0 ? 'closed_short' : 'received';
  }
  return l.receivedStock > 0 || l.closedShortStock > 0 ? 'partially_received' : 'open';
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
 * (ordered − closed short) × (1 + % / 100) − received − in open GRNs; 0 % is openOnLine
 */
export const openWithTolerance = (l: { quantityStock: number; receivedStock: number; closedShortStock: number }, inOpenGrns: number, percent: number): number =>
  Math.max(0, roundTo((l.quantityStock - l.closedShortStock) * (1 + (percent || 0) / 100) - l.receivedStock - inOpenGrns, 3));

/** The steps at which a PO is with the supplier (the current app's WITH_SUPPLIER: sent, partly received) */
export const WITH_SUPPLIER = ['sent', 'partially_received'];

/**
 * What a PO still waits for, per line in the line's own unit (ordered less received and closed short), as the current
 * app's delivery reminder lists it; cancelled and finished lines are left out
 */
export const stillDue = (lines: { itemName: string; status: string; quantity: number; uom: string; quantityStock: number; receivedStock: number; closedShortStock: number }[]) => lines
  .filter((l) => l.status !== 'cancelled' && l.quantityStock > 0)
  .map((l) => ({ itemName: l.itemName, quantity: roundTo((Math.max(0, l.quantityStock - l.receivedStock - l.closedShortStock) * l.quantity) / l.quantityStock, 3), uom: l.uom }))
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
