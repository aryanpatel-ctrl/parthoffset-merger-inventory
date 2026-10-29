const { round2, gstOf, priceTaxableLines } = require('./gstEngine');

/**
 * Amounts for goods sent back to the supplier, worked out from the PO line they were bought on, as it was when they
 * were received (the return is made when its GRN is posted; a PO cannot be revised while a receipt is open):
 *  - rate = the line's taxable value per unit (after the line and PO discounts), so the supplier is debited
 *    exactly what was charged
 *  - GST % of that line (0% stays 0%), IGST for an other-state supplier, otherwise CGST + SGST: the GST
 *    engine, the same calculation as the PO (each tax at its own rate, rounded once on the total)
 *  - freight / packing are not part of a return
 */
const priceLine = (qty, poLine, fallbackRate) => {
  const quantity = Number(qty) || 0;
  const perUnit = poLine && poLine.quantity > 0 && poLine.taxableAmount != null
    ? poLine.taxableAmount / poLine.quantity
    : Number(fallbackRate) || 0;
  return { rate: round2(perUnit), taxableRate: perUnit, gstPercent: gstOf(poLine?.gstPercent), amount: round2(quantity * perUnit) };
};

/**
 * @param {Array} lines - [{ qty, poLine, fallbackRate }]
 * @param {boolean} isInterState
 * @param {boolean} roundOff - setting round_off_gst_values
 * @returns {{ lines: Array<{ rate, taxableRate, gstPercent, amount, cgstAmount, sgstAmount, igstAmount }>, subtotal, cgstAmount, sgstAmount, igstAmount, totalGstAmount, totalAmount }}
 */
const priceReturn = (lines, isInterState, roundOff = false) => {
  const base = lines.map(({ qty, poLine, fallbackRate }) => priceLine(qty, poLine, fallbackRate));
  const money = priceTaxableLines(base, { isInterState: !!isInterState, roundOff });
  return {
    ...money,
    lines: money.lines.map(({ gstAmount, ...line }, i) => ({ rate: base[i].rate, taxableRate: base[i].taxableRate, ...line })),
  };
};

/**
 * Taxable value per unit a return line was received at: its own taxableRate, else (returns made before it was kept)
 * what its amount says per unit to return, else its rate. Never the PO line as it is now (a revision after receipt
 * does not change what the rejected goods cost).
 */
const receiptRateOf = (item) => {
  const own = Number(item?.taxableRate);
  if (item?.taxableRate != null && Number.isFinite(own) && own >= 0) return own;
  const qty = Number(item?.returnQty) || 0;
  if (qty > 0 && item?.amount != null && Number.isFinite(Number(item.amount))) return Number(item.amount) / qty;
  return Number(item?.rate) || 0;
};

/**
 * Keeps the receipt rate on a return line before its quantity changes (review / retest), so an older line without
 * taxableRate is not re-derived from an amount that no longer matches its quantity. Returns the rate kept.
 */
const pinReceiptRate = (item) => {
  if (item && item.taxableRate == null) item.taxableRate = receiptRateOf(item);
  return item?.taxableRate;
};

/**
 * Amounts for quantities of return lines at the figures each line stored at receipt (taxable rate, GST %): the
 * return re-priced after a review, and the debit note raised for it. Same engine and rounding as priceReturn.
 * @param {Array<{ qty, item }>} lines - item = the return line
 */
const priceStoredReturn = (lines, isInterState, roundOff = false) => {
  const base = lines.map(({ qty, item }) => {
    const perUnit = receiptRateOf(item);
    return { rate: round2(perUnit), gstPercent: gstOf(item?.gstPercent), amount: round2((Number(qty) || 0) * perUnit) };
  });
  const money = priceTaxableLines(base, { isInterState: !!isInterState, roundOff });
  return {
    ...money,
    lines: money.lines.map(({ gstAmount, ...line }, i) => ({ rate: base[i].rate, ...line })),
  };
};

module.exports = { priceReturn, priceLine, priceStoredReturn, receiptRateOf, pinReceiptRate };
