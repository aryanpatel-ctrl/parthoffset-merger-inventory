/**
 * Landed cost (#11, #57): what an item really costs once it is in the store. Per line:
 *   taxable value
 * + its share of the document's freight / packing / other charges (in proportion to taxable value)
 * + its GST when that GST cannot be claimed back (no input tax credit: composition / unregistered supplier,
 *   or the setting gst_input_credit_available is off)
 * ÷ quantity = landed unit cost. Used to compare quotations on what they will really cost and to value the
 * stock at receipt (ERPNext "valuation" charges / Landed Cost Voucher).
 */
const round = (v, d = 6) => Math.round((Number(v) || 0) * 10 ** d) / 10 ** d;

/**
 * @param {Array<{ quantity, taxable, gst }>} lines
 * @param {{ charges?: number, includeCharges?: boolean, gstCreditable?: boolean }} options
 * @returns {Array<{ unitCost, total, chargeShare, gstInCost }>}
 */
const landedLines = (lines = [], { charges = 0, includeCharges = true, gstCreditable = true } = {}) => {
  const totalTaxable = lines.reduce((t, l) => t + (Number(l.taxable) || 0), 0);
  const totalQty = lines.reduce((t, l) => t + (Number(l.quantity) || 0), 0);
  return lines.map((l) => {
    const qty = Number(l.quantity) || 0;
    const weight = totalTaxable > 0 ? (Number(l.taxable) || 0) / totalTaxable : totalQty > 0 ? qty / totalQty : 0;
    const chargeShare = includeCharges ? (Number(charges) || 0) * weight : 0;
    const gstInCost = gstCreditable ? 0 : Number(l.gst) || 0;
    const total = (Number(l.taxable) || 0) + chargeShare + gstInCost;
    return { unitCost: qty > 0 ? round(total / qty) : 0, total: round(total, 2), chargeShare: round(chargeShare, 2), gstInCost: round(gstInCost, 2) };
  });
};

/** Landed unit cost of each line of a saved PO (its stored amounts) */
const poLandedRates = (po, { includeCharges = true, gstCreditableSetting = true } = {}) => landedLines(
  (po.items || []).map((l) => ({ quantity: l.quantity, taxable: l.taxableAmount ?? (Number(l.quantity) || 0) * (Number(l.rate) || 0), gst: (Number(l.cgstAmount) || 0) + (Number(l.sgstAmount) || 0) + (Number(l.igstAmount) || 0) })),
  { charges: po.chargesAmount ?? ((Number(po.freightCharges) || 0) + (Number(po.packingCharges) || 0) + (Number(po.otherCharges) || 0)), includeCharges, gstCreditable: gstCreditableSetting && po.itcEligible !== false }
);

// A revision being drafted / approved (not sent yet): the supplier still has the version before it
const REVISION_OPEN = ['draft', 'pending_approval', 'approved'];
const isRevisionOpen = (po) => !!po && (po.revision || 0) > 0 && REVISION_OPEN.includes(po.poStatus);
/** The revision number the supplier has now (the one in force): the last one sent */
const revisionInForce = (po) => (isRevisionOpen(po) ? (po.revision || 0) - 1 : po?.revision || 0);
const MONEY_FIELDS = ['freightCharges', 'packingCharges', 'otherCharges', 'chargesAmount', 'itcEligible', 'isInterState'];

/**
 * The money of the PO version `revision` (default: the one in force): rate, discount, taxable value and GST of each
 * line (with the quantity they were worked out on), and the charges, as that version had them; everything else (lines,
 * received quantities) as the PO is now.
 * A receipt is priced at the version the supplier had when the goods came (GRN poRevision), never at a revision
 * being prepared (its new rate is not agreed yet) nor at a later one. A PO without the version kept: as it is now.
 * Lines are matched by _id (a revision keeps its lines' ids); a line the version did not have keeps its own figures.
 */
const poVersionAt = (po, revision = null) => {
  if (!po) return po;
  const wanted = revision == null ? revisionInForce(po) : Number(revision);
  if (wanted === (po.revision || 0) && !isRevisionOpen(po)) return po;
  const kept = (po.revisions || []).find((r) => (r.revision || 0) === wanted)?.snapshot;
  if (!kept || !Array.isArray(kept.items)) return po;
  const byId = new Map(kept.items.filter((l) => l && l._id).map((l) => [String(l._id), l]));
  const LINE_MONEY = ['quantity', 'rate', 'discountPercent', 'discountAmount', 'taxableAmount', 'gstPercent', 'cgstAmount', 'sgstAmount', 'igstAmount', 'amount'];
  const items = (po.items || []).map((line) => {
    const old = line && line._id ? byId.get(String(line._id)) : null;
    if (!old) return line;
    const plain = line.toObject ? line.toObject() : line;
    // `quantity` comes with the money (taxable ÷ quantity = the rate per unit): ordered / received quantities are
    // read from the PO itself, never from this view
    const money = {};
    LINE_MONEY.forEach((f) => { if (old[f] !== undefined) money[f] = old[f]; });
    return { ...plain, ...money };
  });
  const header = {};
  MONEY_FIELDS.forEach((f) => { if (kept[f] !== undefined) header[f] = kept[f]; });
  const base = po.toObject ? po.toObject() : po;
  return { ...base, ...header, items };
};
/** Fields a PO read must select for poVersionAt */
const VERSION_FIELDS = 'revision poStatus revisions.revision revisions.snapshot.items revisions.snapshot.freightCharges revisions.snapshot.packingCharges revisions.snapshot.otherCharges revisions.snapshot.chargesAmount revisions.snapshot.itcEligible revisions.snapshot.isInterState';

module.exports = { landedLines, poLandedRates, poVersionAt, revisionInForce, VERSION_FIELDS };
