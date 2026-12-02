import { DomainError } from '../domain-error';

/**
 * The GST rates a purchase document or an item may carry: the rate slabs (the current app's gst_rates default, the old
 * slabs and the 2025 ones). Any other figure is a typing mistake (7 for 7.5, 1.8 for 18): refused, as the current app
 * does and as a tax code does in SAP / Dynamics 365
 */
export const GST_RATES: readonly number[] = [0, 0.25, 3, 5, 12, 18, 28, 40];

/** The slabs as the forms offer them (GET /inventory/settings/enums gstRates): the one list, never typed on a screen */
export const GST_RATE_OPTIONS: readonly { value: number; label: string }[] = GST_RATES.map((value) => ({ value, label: `${value}%` }));

export const isGstRate = (n: number) => GST_RATES.some((r) => Math.abs(r - n) < 1e-9);

/** Refuse a GST % that is not a rate slab, in the current app's words ("<at>: GST 7% is not an allowed rate. Allowed: …") */
export const assertGstRate = (n: number, at: string) => {
  if (!isGstRate(n)) throw new DomainError(`${at}: GST ${n}% is not an allowed rate. Allowed: ${GST_RATES.join(', ')}%.`, 422);
};
