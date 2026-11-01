/**
 * GST and document money engine: the ONE place where line amounts, GST and totals are worked out (quotes, POs,
 * purchase returns, debit notes). A line-for-line port of the current app's main:backend/modules/inventory/services/
 * gstEngine.js, and checked against it (test/unit/gst-parity.test.ts), so every rupee and paisa comes out the same.
 *
 * GST the ERPNext + India Compliance way:
 *   - CGST and SGST are two separate taxes, each at HALF the GST rate on the same taxable value; IGST is the full
 *     rate. Supplier in our state: CGST + SGST only; another state: IGST only (never mixed).
 *   - Each tax is summed over the lines unrounded and rounded ONCE on the document total, so CGST always equals SGST
 *     and the totals match the supplier's invoice.
 *   - Per-line split by error diffusion (each line = rounded running total − previous rounded running total), so the
 *     lines always add up exactly to the document total.
 *   - Optional "round off GST values" (CGST Act s.170): each tax total to whole rupees; the difference goes on the
 *     line with the largest tax.
 * All arithmetic in paise (integers), so floating-point noise can't creep in.
 */
export const DEFAULT_GST = 18;

export const toNumber = (value: unknown, fallback = 0): number => {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** Value in paise, rounded half up; toFixed first so 1.005 × 100 = 100.49999… still counts as 100.5 */
export const toPaise = (value: unknown): number => {
  const n = Number(value) || 0;
  return Math.round(Number((n * 100).toFixed(6)));
};

export const round2 = (value: unknown): number => toPaise(value) / 100;
const fromPaise = (paise: number): number => Math.round(paise) / 100;

/** GST % of a line: an explicit 0 stays 0; only a missing value falls back to 18; limited to 0–100 */
export const gstOf = (value: unknown): number => {
  const n = toNumber(value, Number.NaN);
  if (Number.isNaN(n)) return DEFAULT_GST;
  return Math.min(Math.max(n, 0), 100);
};

export interface GstOptions { isInterState?: boolean; roundOff?: boolean }
type Head = 'cgst' | 'sgst' | 'igst';

/** GST for a set of lines (taxable values) */
export const splitGst = (lines: { taxable: number; gstPercent?: number | null }[], options: GstOptions = {}) => {
  const inter = !!options.isInterState;
  const heads: Head[] = inter ? ['igst'] : ['cgst', 'sgst'];
  const rateOf = (line: { gstPercent?: number | null }) => (inter ? gstOf(line.gstPercent) : gstOf(line.gstPercent) / 2);
  const result = lines.map(() => ({ cgst: 0, sgst: 0, igst: 0 }));
  const totals = { cgst: 0, sgst: 0, igst: 0 };
  for (const head of heads) {
    let running = 0; // unrounded, in paise
    let previous = 0; // rounded running total, in paise
    let largest = -1;
    lines.forEach((line, i) => {
      running += (toPaise(line.taxable) * rateOf(line)) / 100;
      const rounded = Math.round(running + 1e-9);
      result[i][head] = rounded - previous;
      previous = rounded;
      if (largest === -1 || result[i][head] > result[largest][head]) largest = i;
    });
    let total = previous;
    if (options.roundOff && largest !== -1) {
      const whole = Math.round(total / 100) * 100;
      result[largest][head] += whole - total;
      total = whole;
    }
    totals[head] = total;
  }
  return {
    lines: result.map((r) => ({ cgst: fromPaise(r.cgst), sgst: fromPaise(r.sgst), igst: fromPaise(r.igst), gst: fromPaise(r.cgst + r.sgst + r.igst) })),
    cgst: fromPaise(totals.cgst),
    sgst: fromPaise(totals.sgst),
    igst: fromPaise(totals.igst),
    total: fromPaise(totals.cgst + totals.sgst + totals.igst),
  };
};

export interface DocumentInput<T> extends GstOptions {
  items: (T & { quantity?: unknown; rate?: unknown; discountPercent?: unknown; gstPercent?: unknown })[];
  discountPercent?: unknown;
  freightCharges?: unknown;
  packingCharges?: unknown;
  otherCharges?: unknown;
}

/**
 * Amounts of a whole document (PO, supplier quote). Per line: base = quantity × rate; discount = the line's
 * discount % of base, then the document discount % of what is left; taxable = base − discount (paise); GST from
 * splitGst; amount = taxable + GST. Document: subtotal, discount, taxable, CGST / SGST / IGST, charges (freight +
 * packing + other, entered as final amounts), total = taxable + GST + charges.
 */
export const calculateDocument = <T extends object>(input: DocumentInput<T>) => {
  const headerDiscount = Math.min(Math.max(toNumber(input.discountPercent), 0), 100);
  let sub = 0;
  let disc = 0;
  let taxablePaise = 0;
  const priced = (input.items || []).map((item) => {
    const quantity = Math.max(toNumber(item.quantity), 0);
    const rate = Math.max(toNumber(item.rate), 0);
    const lineDiscountPct = Math.min(Math.max(toNumber(item.discountPercent), 0), 100);
    const base = quantity * rate;
    const lineDiscount = (base * lineDiscountPct) / 100;
    const afterLine = base - lineDiscount;
    const docDiscount = (afterLine * headerDiscount) / 100;
    const taxable = toPaise(afterLine - docDiscount);
    sub += base;
    disc += lineDiscount + docDiscount;
    taxablePaise += taxable;
    return { item, quantity, rate, discountPercent: lineDiscountPct, gstPercent: gstOf(item.gstPercent), taxable };
  });
  const gst = splitGst(priced.map((p) => ({ taxable: fromPaise(p.taxable), gstPercent: p.gstPercent })), { isInterState: input.isInterState, roundOff: input.roundOff });
  const items = priced.map((p, i) => {
    const g = gst.lines[i];
    return {
      ...p.item, quantity: p.quantity, rate: p.rate, gstPercent: p.gstPercent, discountPercent: p.discountPercent,
      taxableAmount: fromPaise(p.taxable), cgstAmount: g.cgst, sgstAmount: g.sgst, igstAmount: g.igst, gstAmount: g.gst,
      amount: fromPaise(p.taxable + toPaise(g.gst)),
    };
  });
  const freight = round2(Math.max(toNumber(input.freightCharges), 0));
  const packing = round2(Math.max(toNumber(input.packingCharges), 0));
  const other = round2(Math.max(toNumber(input.otherCharges), 0));
  const chargesPaise = toPaise(freight) + toPaise(packing) + toPaise(other);
  const gstPaise = toPaise(gst.total);
  return {
    items,
    discountPercent: headerDiscount,
    subtotal: round2(sub),
    discountAmount: round2(disc),
    taxableAmount: fromPaise(taxablePaise),
    cgstAmount: gst.cgst,
    sgstAmount: gst.sgst,
    igstAmount: gst.igst,
    totalGstAmount: gst.total,
    freightCharges: freight,
    packingCharges: packing,
    otherCharges: other,
    chargesAmount: fromPaise(chargesPaise),
    totalAmount: fromPaise(taxablePaise + gstPaise + chargesPaise),
    isInterState: !!input.isInterState,
    roundOff: !!input.roundOff,
  };
};

/** Lines already priced at a taxable value (purchase return / debit note: debited at the PO line's taxable value) */
export const priceTaxableLines = (lines: { amount: number; gstPercent?: number | null }[], options: GstOptions = {}) => {
  const taxable = lines.map((l) => toPaise(l.amount));
  const gst = splitGst(lines.map((l, i) => ({ taxable: fromPaise(taxable[i]), gstPercent: l.gstPercent })), options);
  const subtotal = taxable.reduce((s, v) => s + v, 0);
  return {
    lines: lines.map((l, i) => ({
      amount: fromPaise(taxable[i]), gstPercent: gstOf(l.gstPercent), cgstAmount: gst.lines[i].cgst, sgstAmount: gst.lines[i].sgst,
      igstAmount: gst.lines[i].igst, gstAmount: gst.lines[i].gst,
    })),
    subtotal: fromPaise(subtotal),
    cgstAmount: gst.cgst,
    sgstAmount: gst.sgst,
    igstAmount: gst.igst,
    totalGstAmount: gst.total,
    totalAmount: fromPaise(subtotal + toPaise(gst.total)),
  };
};
