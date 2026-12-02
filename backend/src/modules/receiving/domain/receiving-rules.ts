import { GRN_REJECT_BUILT_IN } from '../../masters/domain/floor';
import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Receiving rules (domain: no database), as agreed for the current app:
 *  - a GRN line never receives more than its PO line still has open, plus its over-receipt allowance (the item's own
 *    %, else the plant's setting receiving.over_receipt_percent; report 2026-12-01 item 20); beyond it only for whoever
 *    holds overDeliveryReceipt_allow, with a reason (GrnService); counted ≠ challan needs a variance reason
 *  - QC per line: accepted + rejected = received exactly (stock units); rejected needs a reason code ("other": a
 *    description)
 * A PO line's progress (its status from what it received, what it can still receive) is purchasing's:
 * purchasing/domain/po-receipt-rules.ts
 */

/** A GRN not yet posted (a draft or at QC): what it receives is still on its way to the PO line. The one list */
export const NOT_POSTED = ['draft', 'sent_to_qc', 'qc_passed', 'qc_failed'];

/** The ten built in (masters' GRN_REJECT_BUILT_IN): a company's Reasons master (kind grn_reject) replaces them */
export const REJECTION_REASONS: Record<string, string> = GRN_REJECT_BUILT_IN;

const isQuantity = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A given quantity with a screen's float noise taken off (300.3 - 100.1 = 200.20000000000002 is 200.2); a real extra decimal stays */
const snap = (v: number | undefined, decimals: number): number | undefined => {
  if (!isQuantity(v)) return v;
  const r = roundTo(v, decimals);
  return Math.abs(r - v) < 1e-9 ? r : v;
};

/**
 * A counted quantity that differs from the supplier's challan needs one of the variance reasons: the Reasons master's
 * (kind grn_variance; owner 2026-11-21, was a list in the code), by code. `allowed`: the active ones' codes
 */
export const checkVariance = (at: string, l: { quantity: number; challanQuantity?: number | null; varianceReason?: string | null }, allowed: readonly string[]): string | null => {
  if (l.challanQuantity === undefined || l.challanQuantity === null) return null;
  if (!(isQuantity(l.challanQuantity) && l.challanQuantity >= 0)) throw new DomainError(`${at}: the challan quantity must be 0 or more`, 422);
  if (roundTo(l.challanQuantity - l.quantity, 3) === 0) return null;
  const reason = String(l.varianceReason ?? '').trim().toLowerCase();
  if (!reason) throw new DomainError(`${at}: the challan says ${l.challanQuantity}, ${l.quantity} were counted: give the reason (${allowed.join(', ')})`, 422);
  if (!allowed.includes(reason)) throw new DomainError(`${at}: the variance reason is one of: ${allowed.join(', ')}`, 422);
  return reason;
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

export interface QcLineInput {
  lineId: string; accepted?: number; rejected?: number;
  /** As the inspector gave them, in the GRN line's (the PO's) unit: these lead, the stock figures come from them */
  acceptedQuantity?: number; rejectedQuantity?: number;
  reason?: string; note?: string; remarks?: string;
}
export interface QcLineResult { accepted: number; rejected: number; acceptedQty: number; rejectedQty: number; reason: string | null; note: string | null; remarks: string | null }

/** A GRN line as its QC is checked: received in stock units, and (when bought in another unit) in its own */
export interface QcLine { id: string; lineNo: number; receivedStock: number; uom: string; decimals: number; quantity?: number; entryUom?: string; entryDecimals?: number }

/**
 * The inspector's result for every line, once each: accepted + rejected = received exactly (one of the two may be
 * left out: it is the rest); rejected needs a reason code. Given in the GRN's unit (95 Kg / 35 Kg; SAP: the order
 * unit leads), those are kept and the stock figures come from them: the rejected converted to whole stock units, the
 * accepted the rest, so the two always make up what was received; given in stock units, the GRN unit's figures come
 * from them the same way
 */
export const checkQc = (lines: QcLine[], input: QcLineInput[], reasons: { active: string[]; needsNote: Set<string> } = { active: Object.keys(REJECTION_REASONS), needsNote: new Set(['other']) }): Map<string, QcLineResult> => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const out = new Map<string, QcLineResult>();
  for (let r of input) {
    const line = byId.get(r.lineId);
    if (!line) throw new DomainError('A QC result is for a line that is not on this GRN', 422);
    const at = `Line ${line.lineNo}`;
    if (out.has(line.id)) throw new DomainError(`${at} has two QC results`, 422);
    const quantity = line.quantity ?? line.receivedStock;
    const entryUom = line.entryUom ?? line.uom;
    const entryDecimals = line.entryDecimals ?? line.decimals;
    const given = (v: unknown) => v !== undefined && v !== null;
    const inEntry = given(r.acceptedQuantity) || given(r.rejectedQuantity);
    for (const [v, what] of [[r.accepted, 'accepted'], [r.rejected, 'rejected'], [r.acceptedQuantity, 'accepted'], [r.rejectedQuantity, 'rejected']] as const) {
      if (given(v) && !isQuantity(v)) throw new DomainError(`${at}: the ${what} quantity must be a number`, 422);
    }
    r = { ...r, accepted: snap(r.accepted, line.decimals), rejected: snap(r.rejected, line.decimals), acceptedQuantity: snap(r.acceptedQuantity, entryDecimals), rejectedQuantity: snap(r.rejectedQuantity, entryDecimals) };
    let accepted: number; let rejected: number; let acceptedQty: number; let rejectedQty: number;
    if (inEntry) {
      acceptedQty = given(r.acceptedQuantity) ? (r.acceptedQuantity as number) : roundTo(quantity - (r.rejectedQuantity as number), entryDecimals);
      rejectedQty = given(r.rejectedQuantity) ? (r.rejectedQuantity as number) : roundTo(quantity - acceptedQty, entryDecimals);
      if (acceptedQty < 0 || rejectedQty < 0) throw new DomainError(`${at}: quantities can't be negative`, 422);
      assertUnitQuantity(at, acceptedQty, entryUom, entryDecimals);
      assertUnitQuantity(at, rejectedQty, entryUom, entryDecimals);
      if (roundTo(acceptedQty + rejectedQty - quantity, entryDecimals) !== 0) {
        throw new DomainError(`${at}: accepted (${acceptedQty}) + rejected (${rejectedQty}) must be the ${quantity} ${entryUom} received`, 422);
      }
      rejected = quantity > 0 ? roundTo((rejectedQty * line.receivedStock) / quantity, line.decimals) : 0;
      accepted = roundTo(line.receivedStock - rejected, line.decimals);
      if (rejectedQty > 0 && rejected <= 0) throw new DomainError(`${at}: ${rejectedQty} ${entryUom} rejected is less than one ${line.uom}`, 422);
      if (acceptedQty > 0 && accepted <= 0) throw new DomainError(`${at}: ${acceptedQty} ${entryUom} accepted is less than one ${line.uom}`, 422);
    } else {
      if (!given(r.accepted) && !given(r.rejected)) throw new DomainError(`${at}: give the accepted or the rejected quantity`, 422);
      accepted = given(r.accepted) ? (r.accepted as number) : roundTo(line.receivedStock - (r.rejected as number), line.decimals);
      rejected = given(r.rejected) ? (r.rejected as number) : roundTo(line.receivedStock - (r.accepted as number), line.decimals);
      if (accepted < 0 || rejected < 0) throw new DomainError(`${at}: quantities can't be negative`, 422);
      assertUnitQuantity(at, accepted, line.uom, line.decimals);
      assertUnitQuantity(at, rejected, line.uom, line.decimals);
      if (roundTo(accepted + rejected - line.receivedStock, line.decimals) !== 0) {
        throw new DomainError(`${at}: accepted (${accepted}) + rejected (${rejected}) must be the ${line.receivedStock} ${line.uom} received`, 422);
      }
      rejectedQty = line.receivedStock > 0 ? roundTo((quantity * rejected) / line.receivedStock, entryDecimals) : 0;
      acceptedQty = roundTo(quantity - rejectedQty, entryDecimals);
    }
    let reason: string | null = null;
    let note: string | null = r.note?.trim() || null;
    if (rejected > 0) {
      const code = typeof r.reason === 'string' ? r.reason.trim().toLowerCase() : '';
      if (!code || !reasons.active.includes(code)) throw new DomainError(`${at}: choose the rejection reason (${reasons.active.join(', ')})`, 422);
      if (reasons.needsNote.has(code) && !note) throw new DomainError(`${at}: describe the rejection reason`, 422);
      reason = code;
    } else {
      note = null;
    }
    out.set(line.id, { accepted, rejected, acceptedQty, rejectedQty, reason, note, remarks: r.remarks?.trim() || null });
  }
  const missing = lines.filter((l) => !out.has(l.id));
  if (missing.length) throw new DomainError(`Every line needs its QC result (line ${missing.map((l) => l.lineNo).join(', ')} has none)`, 422);
  return out;
};
