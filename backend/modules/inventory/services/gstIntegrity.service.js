const mongoose = require('mongoose');
const { calculateDocument, round2 } = require('./gstEngine');

/**
 * GST integrity check (read-only): every PO, supplier quote, purchase return and debit note is checked
 * against the GST rules, and POs / quotes are priced again by the GST engine and compared with what is stored.
 *
 * Problems found per document:
 *   mixed           CGST/SGST on an other-state document, or IGST on a same-state one
 *   unequal         CGST and SGST differ (they are the same rate on the same value, so must be equal)
 *   lines_vs_total  the lines' tax does not add up to the document's tax
 *   total           taxable + GST (+ charges) is not the document total
 *   old_rounding    priced again, the GST differs by 1-2 paise: made by the earlier "total / 2" rule
 *                   (not an error to correct: the document was already sent / agreed)
 *   recalc          priced again, the GST differs by more than 2 paise: a real difference to look at
 * Nothing is ever written.
 */

const EPS = 0.005;
const near = (a, b, tol = EPS) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= tol;
const sum = (lines, key) => round2((lines || []).reduce((s, l) => s + (Number(l[key]) || 0), 0));

/** Rule checks shared by all documents with CGST / SGST / IGST on the header and the lines */
const taxRuleProblems = (doc, lines, { isInterState, totalOf }) => {
  const problems = [];
  const cgst = Number(doc.cgstAmount) || 0;
  const sgst = Number(doc.sgstAmount) || 0;
  const igst = Number(doc.igstAmount) || 0;
  const lineIgst = sum(lines, 'igstAmount');
  const lineCs = sum(lines, 'cgstAmount') + sum(lines, 'sgstAmount');
  if (isInterState ? cgst + sgst + lineCs > 0 : igst + lineIgst > 0) {
    problems.push({ code: 'mixed', detail: isInterState ? `other-state document with CGST/SGST ${round2(cgst + sgst)}` : `same-state document with IGST ${igst}` });
  }
  if (!near(cgst, sgst)) problems.push({ code: 'unequal', detail: `CGST ${cgst} vs SGST ${sgst}` });
  ['cgstAmount', 'sgstAmount', 'igstAmount'].forEach((key) => {
    if (!near(sum(lines, key), doc[key])) problems.push({ code: 'lines_vs_total', detail: `${key}: lines ${sum(lines, key)} vs document ${round2(doc[key] || 0)}` });
  });
  if (!near(totalOf(doc), doc.totalAmount)) problems.push({ code: 'total', detail: `parts add up to ${round2(totalOf(doc))}, total is ${round2(doc.totalAmount || 0)}` });
  return problems;
};

/** Priced again by the engine: 1-2 paise = the earlier rounding rule, more = a real difference */
const recalcProblem = (storedGst, freshGst) => {
  const diff = round2(Math.abs((Number(storedGst) || 0) - (Number(freshGst) || 0)));
  if (diff <= EPS) return null;
  return { code: diff <= 0.02 ? 'old_rounding' : 'recalc', detail: `GST stored ${round2(storedGst || 0)}, engine ${round2(freshGst)} (difference ${diff})` };
};

const checkPurchaseOrders = async () => {
  const pos = await mongoose.model('PurchaseOrder').find({ status: { $ne: 2 } })
    .select('poNumber poStatus isInterState roundOff discountPercent freightCharges packingCharges otherCharges items taxableAmount cgstAmount sgstAmount igstAmount totalGstAmount chargesAmount totalAmount')
    .lean();
  return pos.map((po) => {
    const problems = taxRuleProblems(po, po.items, {
      isInterState: !!po.isInterState,
      totalOf: (d) => (Number(d.taxableAmount) || 0) + (Number(d.totalGstAmount) || 0) + (Number(d.chargesAmount) || 0),
    });
    // Priced again the way it was priced: with the round-off choice stored on the PO (a PO from before it was stored
    // has none and is priced without round-off, as before)
    const fresh = calculateDocument({ ...po, isInterState: !!po.isInterState, roundOff: !!po.roundOff });
    const recalc = recalcProblem(po.totalGstAmount, fresh.totalGstAmount);
    if (recalc) problems.push(recalc);
    return { type: 'PO', number: po.poNumber, status: po.poStatus, problems };
  });
};

const checkQuotes = async () => {
  const quotes = await mongoose.model('VendorQuote').find({ status: { $ne: 2 } })
    .select('quoteNumber quoteStatus isInterState items freightCharges packingCharges otherCharges subtotal totalGst grandTotal taxBasis.roundOff')
    .lean();
  return quotes.map((q) => {
    const problems = [];
    const charges = (Number(q.freightCharges) || 0) + (Number(q.packingCharges) || 0) + (Number(q.otherCharges) || 0);
    if (!near((Number(q.subtotal) || 0) + (Number(q.totalGst) || 0) + charges, q.grandTotal)) {
      problems.push({ code: 'total', detail: `parts add up to ${round2((q.subtotal || 0) + (q.totalGst || 0) + charges)}, grand total is ${round2(q.grandTotal || 0)}` });
    }
    // Priced again the way it was priced: with the round-off choice frozen in its tax basis (as the PO's above; a
    // quote from before the basis has none and is priced without round-off)
    const fresh = calculateDocument({
      items: (q.items || []).map((i) => ({ quantity: i.isAvailable === false ? 0 : i.quotedQty, rate: i.rate, gstPercent: i.gstPercent })),
      isInterState: !!q.isInterState,
      roundOff: !!q.taxBasis?.roundOff,
    });
    const recalc = recalcProblem(q.totalGst, fresh.totalGstAmount);
    if (recalc) problems.push(recalc);
    return { type: 'Quote', number: q.quoteNumber, status: q.quoteStatus, problems };
  });
};

const checkReturnsAndNotes = async () => {
  const fields = 'cgstAmount sgstAmount igstAmount totalGstAmount subtotal totalAmount isInterState items.cgstAmount items.sgstAmount items.igstAmount';
  const [returns, notes] = await Promise.all([
    mongoose.model('PurchaseReturn').find({ status: { $ne: 2 } }).select(`returnNumber returnStatus ${fields}`).lean(),
    mongoose.model('DebitNote').find({ status: { $ne: 2 } }).select(`debitNoteNumber debitNoteStatus ${fields}`).lean(),
  ]);
  const check = (type, number, status, doc) => ({
    type,
    number,
    status,
    problems: taxRuleProblems(doc, doc.items, {
      // Older records: IGST on the document means other-state
      isInterState: !!doc.isInterState || (Number(doc.igstAmount) || 0) > 0,
      totalOf: (d) => (Number(d.subtotal) || 0) + (Number(d.totalGstAmount) || 0),
    }),
  });
  return [
    ...returns.map((r) => check('Return', r.returnNumber, r.returnStatus, r)),
    ...notes.map((n) => check('Debit note', n.debitNoteNumber, n.debitNoteStatus, n)),
  ];
};

/**
 * Run every check (uses the current mongoose connection).
 * @returns {Promise<{ checked: number, withProblems: Array, counts: Object }>}
 */
const checkAll = async () => {
  const results = (await Promise.all([checkPurchaseOrders(), checkQuotes(), checkReturnsAndNotes()])).flat();
  const withProblems = results.filter((r) => r.problems.length);
  const counts = {};
  withProblems.forEach((r) => r.problems.forEach((p) => { counts[p.code] = (counts[p.code] || 0) + 1; }));
  return { checked: results.length, withProblems, counts };
};

module.exports = { checkAll };
