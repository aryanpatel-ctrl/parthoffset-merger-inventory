import { roundTo } from '../../../common/numbers';

/**
 * Landed cost (domain), as the current app values stock at receipt (its #57; SAP: planned delivery costs into the
 * moving average at goods receipt; Ind AS 2: transport is part of the cost of purchase). Per line:
 *   taxable value
 * + its share of the document's freight / packing / other charges (in proportion to taxable value; by quantity when
 *   nothing has a taxable value)
 * + its GST when that GST can't be claimed back (no input tax credit)
 * ÷ quantity = the landed unit cost
 */
export const landedLines = (
  lines: { quantity: number; taxable: number; gst: number }[],
  { charges = 0, includeCharges = true, gstCreditable = true }: { charges?: number; includeCharges?: boolean; gstCreditable?: boolean } = {},
): { unitCost: number; total: number; chargeShare: number; gstInCost: number }[] => {
  const totalTaxable = lines.reduce((t, l) => t + l.taxable, 0);
  const totalQty = lines.reduce((t, l) => t + l.quantity, 0);
  return lines.map((l) => {
    const weight = totalTaxable > 0 ? l.taxable / totalTaxable : totalQty > 0 ? l.quantity / totalQty : 0;
    const chargeShare = includeCharges ? charges * weight : 0;
    const gstInCost = gstCreditable ? 0 : l.gst;
    const total = l.taxable + chargeShare + gstInCost;
    return { unitCost: l.quantity > 0 ? roundTo(total / l.quantity, 6) : 0, total: roundTo(total, 2), chargeShare: roundTo(chargeShare, 2), gstInCost: roundTo(gstInCost, 2) };
  });
};

/**
 * The part of a document's charges (freight, packing, other) that belongs to some of its goods, e.g. rejected goods
 * debited back to the supplier (owner decision 2026-10-31): each line's share as landedLines gives it (by taxable
 * value; by quantity when nothing has a taxable value), for the part of the line taken (`taken[i]` of `lines[i]`, in
 * the unit of its quantity, at most all of it); rounded once, to paise. No GST is added: the goods carry their own GST
 * back, the GST landed cost keeps when it can't be claimed back among it
 */
export const chargesOn = (lines: { quantity: number; taxable: number }[], charges: number, taken: number[]): number => {
  if (!(charges > 0)) return 0;
  const totalTaxable = lines.reduce((t, l) => t + l.taxable, 0);
  const totalQty = lines.reduce((t, l) => t + l.quantity, 0);
  let share = 0;
  lines.forEach((l, i) => {
    const part = taken[i] ?? 0;
    if (!(part > 0) || !(l.quantity > 0)) return;
    const weight = totalTaxable > 0 ? l.taxable / totalTaxable : totalQty > 0 ? l.quantity / totalQty : 0;
    share += charges * weight * Math.min(1, part / l.quantity);
  });
  return roundTo(share, 2);
};

/**
 * Only a registered or SEZ supplier charges GST (and its GST is claimed back); a composition or unregistered supplier
 * may not charge it, an overseas one bills none (IGST is paid at customs), as the current app's tax profile
 */
export const chargesGst = (gstRegistrationType: string | null | undefined): boolean => ['registered', 'sez'].includes(gstRegistrationType ?? 'registered');

/** GST is claimed back (input tax credit) from a registered or SEZ supplier; not from composition, unregistered or overseas ones */
export const itcEligible = (gstRegistrationType: string | null | undefined): boolean => ['registered', 'sez'].includes(gstRegistrationType ?? 'registered');
