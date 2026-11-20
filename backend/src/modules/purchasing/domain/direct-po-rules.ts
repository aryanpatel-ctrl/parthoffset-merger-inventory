import { DomainError } from '../../../core/domain-error';
import { assertGstRate } from '../../../core/tax/gst-rates';
import { LineDecision } from '../../stock/domain/mr-rules';

/**
 * A direct PO (no RFQ): the buyer types the supplier, the lines and their rates (the current app's PO form, POST
 * /inventory/purchase-order, backend validators/purchaseOrder.validator.js createSchema and purchaseOrder.service.js
 * create / assertOrderableMr / assertWithinMr, owner rule 2026-10-15). Domain only: the checks and their words.
 *   - each line: a quantity more than 0 and at most 10,000,000, a rate from 0 to ₹100,000,000, GST 0–100 % (18 when
 *     not given), a discount 0–100 %
 *   - against an MR: the MR approved (not closed, not cancelled); every line one of its lines (by its id, else the
 *     same item), approved, not held, not waiting for review, sent for RFQ; and no more than the RFQ plan leaves to
 *     buy (toRfq: remaining to issue − stock − still on order − in open RFQs)
 *   - without an MR: any items, nothing to check against
 */
export const MAX_LINE_QUANTITY = 1e7;
export const MAX_RATE = 1e8;
/** GST on a purchase line when neither the line nor its item says (the purchasing.default_gst_percent setting's default) */
export const DEFAULT_GST_PERCENT = 18;
export const DEFAULT_GST = 'purchasing.default_gst_percent';

export interface DirectLineValues { quantity: number; rate: number; gstPercent: number; discountPercent: number }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** A typed line's figures, checked with the current app's words */
export const directLineValues = (line: { quantity?: unknown; rate?: unknown; gstPercent?: unknown; discountPercent?: unknown }, at: string, gstWhenEmpty: number = DEFAULT_GST_PERCENT): DirectLineValues => {
  const quantity = num(line.quantity);
  if (quantity === null) throw new DomainError(`${at}: Quantity is required`, 422);
  if (!(quantity > 0)) throw new DomainError(`${at}: Quantity must be a positive number`, 422);
  if (quantity > MAX_LINE_QUANTITY) throw new DomainError(`${at}: Quantity cannot be more than 10,000,000 on one line; check the quantity`, 422);
  const rate = num(line.rate);
  if (rate === null) throw new DomainError(`${at}: Rate is required`, 422);
  if (rate < 0) throw new DomainError(`${at}: Rate cannot be negative`, 422);
  if (rate > MAX_RATE) throw new DomainError(`${at}: Rate cannot be more than ₹100,000,000; check the rate`, 422);
  const gstPercent = line.gstPercent === undefined || line.gstPercent === null || line.gstPercent === '' ? gstWhenEmpty : num(line.gstPercent);
  if (gstPercent === null || gstPercent < 0) throw new DomainError(`${at}: GST percent cannot be negative`, 422);
  if (gstPercent > 100) throw new DomainError(`${at}: GST percent cannot exceed 100`, 422);
  assertGstRate(gstPercent, at);
  const discountPercent = line.discountPercent === undefined || line.discountPercent === null || line.discountPercent === '' ? 0 : num(line.discountPercent);
  if (discountPercent === null || discountPercent < 0) throw new DomainError(`${at}: Discount cannot be negative`, 422);
  if (discountPercent > 100) throw new DomainError(`${at}: Discount cannot exceed 100%`, 422);
  return { quantity, rate, gstPercent, discountPercent };
};

/** The MR itself may be ordered against (the current app's assertOrderableMr) */
export const mrOrderableRefusal = (mr: { number: string; status: string }): string | null => {
  if (mr.status === 'closed') return `${mr.number} is closed: nothing more is bought for it. Re-open it first, or delete this draft.`;
  if (mr.status === 'cancelled') return `${mr.number} is cancelled: nothing is bought for it.`;
  if (mr.status !== 'approved') return `${mr.number} is not approved, so nothing can be ordered against it yet`;
  return null;
};

/** Why an MR line can't be bought now (the current app's buyBlock), or null */
export const mrLineBlock = (mrNumber: string, line: { itemName: string; decision: LineDecision; decisionReason?: string | null; sentForRfqAt?: unknown }): string | null => {
  if (line.decision === 'held') return `"${line.itemName}" on ${mrNumber} is on hold${line.decisionReason ? ` (${line.decisionReason})` : ''}; it cannot be bought until the approver releases it.`;
  if (line.decision === 'rejected') return `"${line.itemName}" on ${mrNumber} was rejected by the approver; it cannot be bought.`;
  if (line.decision === 'pending') return `"${line.itemName}" on ${mrNumber} is waiting for the approver's review; it cannot be bought yet.`;
  if (!line.sentForRfqAt) return `"${line.itemName}" on ${mrNumber} is approved but not sent for RFQ yet (Inventory › Review).`;
  return null;
};

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * More than the RFQ plan leaves to buy (the current app's assertWithinMr words), or null. Quantities in the MR line's
 * stock unit; what is on order and in open RFQs is named.
 */
export const overPlanRefusal = (p: { itemName: string; mrNumber: string; unit: string; toRfq: number; onOrder: number; inRfq: number; available: number; reservesStock: boolean }, ordered: number): string | null => {
  if (ordered <= p.toRfq + 1e-4) return null;
  const parts = [];
  if (p.onOrder > 0) parts.push(`${r2(p.onOrder)} already on order`);
  if (p.inRfq > 0) parts.push(`${r2(p.inRfq)} in open RFQs`);
  if (p.reservesStock && p.available > 0) parts.push(`${r2(p.available)} in stock`);
  return `${p.itemName}: ${p.mrNumber} still needs only ${r2(p.toRfq)} ${p.unit} to be bought${parts.length ? ` (${parts.join(', ')})` : ''}; this PO orders ${r2(ordered)} ${p.unit}.`;
};
