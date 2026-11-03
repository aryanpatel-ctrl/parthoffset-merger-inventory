import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Receiving rules (domain: no database), as agreed for the current app:
 *  - a GRN line never receives more than its PO line still has open (no tolerance for now); counted ≠ challan needs
 *    a variance reason
 *  - QC per line: accepted + rejected = received exactly (stock units); rejected needs a reason code ("other": a
 *    description)
 * A PO line's progress (its status from what it received, what it can still receive) is purchasing's:
 * purchasing/domain/po-receipt-rules.ts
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

/**
 * A delivery bought in another unit and counted in stock units (owner 2026-11-03: paper bought by the Kg, its sheets
 * counted; SAP / D365: catch weight): optional; above 0, in the stock unit's decimals, and within the tolerance of
 * what the weight gives (a count further off is a typing mistake). Null: not counted (the weight's figure stands)
 */
export const checkCount = (at: string, l: { counted?: number | null; expected: number; boughtIn: string; stockUom: string; decimals: number; tolerancePercent: number }): number | null => {
  if (l.counted === undefined || l.counted === null) return null;
  if (l.boughtIn === l.stockUom) throw new DomainError(`${at}: it is bought in ${l.stockUom}, the unit it is stocked in: the quantity received is the count`, 422);
  if (!(isQuantity(l.counted) && l.counted > 0)) throw new DomainError(`${at}: the ${l.stockUom} counted must be more than 0`, 422);
  assertUnitQuantity(at, l.counted, l.stockUom, l.decimals);
  const offPercent = l.expected > 0 ? Math.abs(l.counted - l.expected) / l.expected * 100 : 100;
  if (roundTo(offPercent, 2) > l.tolerancePercent) {
    throw new DomainError(`${at}: ${l.counted} ${l.stockUom} counted is ${roundTo(offPercent, 1)}% off the ${l.expected} ${l.stockUom} the weight gives (${l.tolerancePercent}% allowed): check the count`, 422);
  }
  return l.counted;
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
