// The current app's GST engine as it was (its backend/modules/inventory/services/gstEngine.js, commit eb6e5cc3 of 2026-10-17),
// kept here so test/unit/gst-parity.test.ts compares against it without the old app's folder (gone since the 2026-12-22
// cleanup, and never on the CI machines). Never edited: it is the reference.
/**
 * GST and document money engine: the ONE place where line amounts, GST and totals are worked out.
 * Every PO, supplier quote, purchase return and debit note uses it, on the server and (through generated
 * copies) on the screens and the supplier pages, so a number can never come out differently in two places.
 *
 * Copies are generated from this file by `node backend/scripts/sync-gst-engine.js`:
 *   frontend/src/modules/inventory/utils/gstEngine.js   (ES module for the React screens)
 *   backend/public/shared/gst-engine.js                 (browser global for the supplier pages)
 * Edit only this file, then run the script; the test checks the copies are up to date.
 * Keep it plain ES5-style JavaScript with no require / import, so it runs unchanged everywhere.
 *
 * GST the ERPNext + India Compliance way (erpnext/controllers/taxes_and_totals.py):
 *   - CGST and SGST are two separate taxes, each at HALF the GST rate on the same taxable value; IGST is
 *     the full rate. Supplier in our state: CGST + SGST only; other state: IGST only (never mixed).
 *   - Each tax is summed over the lines unrounded and rounded ONCE on the document total (not per line),
 *     so CGST always equals SGST and the totals match the supplier's invoice (Tally / ERP style).
 *   - The per-line split uses error diffusion (each line = rounded running total - previous rounded
 *     running total), so the lines always add up exactly to the document total.
 *   - Optional "round off GST values" (setting round_off_gst_values, CGST Act s.170): each tax total is
 *     rounded to whole rupees; the difference goes on the line with the largest tax.
 * All arithmetic is in paise (integers) so floating-point noise cannot creep in.
 */

var DEFAULT_GST = 18;

function toNumber(value, fallback) {
  if (fallback === undefined) fallback = 0;
  if (value === '' || value === null || value === undefined) return fallback;
  var n = Number(value);
  return isFinite(n) ? n : fallback;
}

/** Value in paise, rounded half up; toFixed first so 1.005 x 100 = 100.49999... still counts as 100.5 */
function toPaise(value) {
  var n = Number(value) || 0;
  return Math.round(Number((n * 100).toFixed(6)));
}

/** Round to paise */
function round2(value) {
  return toPaise(value) / 100;
}

function fromPaise(paise) {
  return Math.round(paise) / 100;
}

/** GST % of a line: an explicit 0 stays 0; only a missing value falls back to 18; limited to 0-100 */
function gstOf(value) {
  var n = toNumber(value, null);
  if (n === null) return DEFAULT_GST;
  return Math.min(Math.max(n, 0), 100);
}

/**
 * GST for a set of lines.
 * @param {Array<{ taxable: number, gstPercent: number }>} lines
 * @param {{ isInterState?: boolean, roundOff?: boolean }} options
 * @returns {{ lines: Array<{ cgst, sgst, igst, gst }>, cgst, sgst, igst, total }}
 */
function splitGst(lines, options) {
  var opts = options || {};
  var inter = !!opts.isInterState;
  var list = lines || [];
  // Rate of each tax per line: CGST = SGST = half the GST rate; IGST = the full rate
  var heads = inter ? ['igst'] : ['cgst', 'sgst'];
  var rateOf = function (line) {
    var gst = gstOf(line.gstPercent);
    return inter ? gst : gst / 2;
  };
  var result = list.map(function () { return { cgst: 0, sgst: 0, igst: 0, gst: 0 }; });
  var totals = { cgst: 0, sgst: 0, igst: 0 };

  heads.forEach(function (head) {
    var running = 0; // unrounded, in paise
    var previous = 0; // rounded running total, in paise
    var largest = -1;
    list.forEach(function (line, i) {
      running += (toPaise(line.taxable) * rateOf(line)) / 100;
      var rounded = Math.round(running + 1e-9);
      result[i][head] = rounded - previous;
      previous = rounded;
      if (largest === -1 || result[i][head] > result[largest][head]) largest = i;
    });
    var total = previous;
    if (opts.roundOff && largest !== -1) {
      // Whole rupees on the document total; the difference goes on the line with the largest tax
      var whole = Math.round(total / 100) * 100;
      result[largest][head] += whole - total;
      total = whole;
    }
    totals[head] = total;
  });

  return {
    lines: result.map(function (r) {
      return { cgst: fromPaise(r.cgst), sgst: fromPaise(r.sgst), igst: fromPaise(r.igst), gst: fromPaise(r.cgst + r.sgst + r.igst) };
    }),
    cgst: fromPaise(totals.cgst),
    sgst: fromPaise(totals.sgst),
    igst: fromPaise(totals.igst),
    total: fromPaise(totals.cgst + totals.sgst + totals.igst),
  };
}

/**
 * Amounts of a whole document (PO, supplier quote).
 * Per line: base = quantity x rate; discount = line discount % of base, then the document discount % of
 * what is left; taxable = base - discount (paise); GST from splitGst; amount = taxable + GST.
 * Document: subtotal, discount, taxable, CGST / SGST / IGST, charges (freight + packing + other, entered
 * as final amounts), total = taxable + GST + charges.
 * @param {Object} input - { items: [{ quantity, rate, discountPercent, gstPercent, ... }], discountPercent,
 *                           freightCharges, packingCharges, otherCharges, isInterState, roundOff }
 */
function calculateDocument(input) {
  var data = input || {};
  var items = data.items || [];
  var headerDiscount = Math.min(Math.max(toNumber(data.discountPercent), 0), 100);
  var sub = 0;
  var disc = 0;
  var taxablePaise = 0;

  var priced = items.map(function (item) {
    var quantity = Math.max(toNumber(item.quantity), 0);
    var rate = Math.max(toNumber(item.rate), 0);
    var lineDiscountPct = Math.min(Math.max(toNumber(item.discountPercent), 0), 100);
    var base = quantity * rate;
    var lineDiscount = (base * lineDiscountPct) / 100;
    var afterLine = base - lineDiscount;
    var docDiscount = (afterLine * headerDiscount) / 100;
    var taxable = toPaise(afterLine - docDiscount);
    sub += base;
    disc += lineDiscount + docDiscount;
    taxablePaise += taxable;
    return { item: item, quantity: quantity, rate: rate, discountPercent: lineDiscountPct, gstPercent: gstOf(item.gstPercent), taxable: taxable };
  });

  var gst = splitGst(priced.map(function (p) { return { taxable: fromPaise(p.taxable), gstPercent: p.gstPercent }; }),
    { isInterState: data.isInterState, roundOff: data.roundOff });

  var lines = priced.map(function (p, i) {
    var g = gst.lines[i];
    var line = {};
    for (var key in p.item) {
      if (Object.prototype.hasOwnProperty.call(p.item, key)) line[key] = p.item[key];
    }
    line.quantity = p.quantity;
    line.rate = p.rate;
    line.gstPercent = p.gstPercent;
    line.discountPercent = p.discountPercent;
    line.taxableAmount = fromPaise(p.taxable);
    line.cgstAmount = g.cgst;
    line.sgstAmount = g.sgst;
    line.igstAmount = g.igst;
    line.gstAmount = g.gst;
    line.amount = fromPaise(p.taxable + toPaise(g.gst));
    return line;
  });

  var freight = round2(Math.max(toNumber(data.freightCharges), 0));
  var packing = round2(Math.max(toNumber(data.packingCharges), 0));
  var other = round2(Math.max(toNumber(data.otherCharges), 0));
  var chargesPaise = toPaise(freight) + toPaise(packing) + toPaise(other);
  var gstPaise = toPaise(gst.total);

  return {
    items: lines,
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
    isInterState: !!data.isInterState,
    roundOff: !!data.roundOff,
  };
}

/**
 * Amounts of lines already priced at a taxable value (purchase return / debit note: the goods are
 * debited at the PO line's taxable value per unit).
 * @param {Array<{ amount: number, gstPercent: number }>} lines - amount = taxable value of the line
 * @param {{ isInterState?: boolean, roundOff?: boolean }} options
 */
function priceTaxableLines(lines, options) {
  var list = lines || [];
  var taxable = list.map(function (l) { return toPaise(l.amount); });
  var gst = splitGst(list.map(function (l, i) { return { taxable: fromPaise(taxable[i]), gstPercent: l.gstPercent }; }), options);
  var subtotal = taxable.reduce(function (s, v) { return s + v; }, 0);
  return {
    lines: list.map(function (l, i) {
      return {
        amount: fromPaise(taxable[i]),
        gstPercent: gstOf(l.gstPercent),
        cgstAmount: gst.lines[i].cgst,
        sgstAmount: gst.lines[i].sgst,
        igstAmount: gst.lines[i].igst,
        gstAmount: gst.lines[i].gst,
      };
    }),
    subtotal: fromPaise(subtotal),
    cgstAmount: gst.cgst,
    sgstAmount: gst.sgst,
    igstAmount: gst.igst,
    totalGstAmount: gst.total,
    totalAmount: fromPaise(subtotal + toPaise(gst.total)),
  };
}

module.exports = { DEFAULT_GST, toNumber, round2, gstOf, splitGst, calculateDocument, priceTaxableLines };
