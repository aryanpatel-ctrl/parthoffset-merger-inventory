/**
 * Purchase Order money: the single calculation used for every PO (manual, from an MR, from an RFQ quote),
 * done by the GST engine (gstEngine.js).
 *
 * Per line:
 *   base        = quantity × rate
 *   discount    = line discount % of base, then the PO-level discount % of what is left
 *   taxable     = base − discount
 *   GST         = the line's own GST % (0% stays 0%): CGST + SGST (half the rate each) for a supplier in our
 *                 state, IGST for another state; each tax rounded once on the PO total, lines split exactly
 *   amount      = taxable + GST (line total)
 * PO:
 *   subtotal = Σ base, discountAmount = Σ discount, taxableAmount = Σ taxable, GST = CGST + SGST + IGST
 *   charges  = freight + packing + other (entered as final amounts, GST included where it applies)
 *   total    = taxable + GST + charges
 * Every money value is rounded to paise.
 */

const { calculateDocument, round2, gstOf, DEFAULT_GST } = require('./gstEngine');

/** Our company's state (place of supply), from .env COMPANY_STATE; Gujarat by default */
const companyState = () => (process.env.COMPANY_STATE || 'Gujarat').trim().toLowerCase();

/**
 * Inter-state supply (IGST) when the supplier's state is known and differs from ours.
 * Supplier.state is stored as { name, iso2 } (older records may hold a plain string).
 */
const isInterStateSupplier = (supplier) => require('./supplierTax').taxProfileOf(supplier).isInterState;

/**
 * Calculate all PO amounts (the GST engine: CGST = SGST each at half the rate on the document total,
 * lines split exactly; see gstEngine.js).
 * @param {Object} input - { items, discountPercent, freightCharges, packingCharges, otherCharges, isInterState,
 *                           roundOff (setting round_off_gst_values) }
 * @returns {Object} { items (with amounts), subtotal, discountAmount, taxableAmount, cgstAmount, sgstAmount,
 *                     igstAmount, totalGstAmount, chargesAmount, totalAmount, freightCharges, packingCharges,
 *                     otherCharges, discountPercent, isInterState }
 */
const calculatePo = (input = {}) => {
  const { roundOff, ...money } = calculateDocument(input);
  // Lines keep only the PO line fields (gstAmount is not stored on a PO line)
  money.items = money.items.map(({ gstAmount, ...line }) => line);
  return money;
};

module.exports = { calculatePo, isInterStateSupplier, round2, gstOf, DEFAULT_GST };
