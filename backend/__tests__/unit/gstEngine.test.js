/**
 * GST engine (modules/inventory/services/gstEngine.js): the one money calculation of POs, quotes, purchase
 * returns and debit notes, and the generated copies the screens and supplier pages use.
 */
const fs = require('fs');
const vm = require('vm');
const { splitGst, calculateDocument, priceTaxableLines, round2, gstOf } = require('../../modules/inventory/services/gstEngine');
const { calculatePo } = require('../../modules/inventory/services/poCalc');
const { priceReturn } = require('../../modules/inventory/services/returnCalc');
const sync = require('../../scripts/sync-gst-engine');

const line = (taxable, gstPercent = 18) => ({ taxable, gstPercent });

describe('CGST and SGST (same state)', () => {
  test('each is half the rate on the value, so they are always equal (303.30 at 18% -> 27.30 + 27.30)', () => {
    const r = splitGst([line(303.3)]);
    expect(r).toMatchObject({ cgst: 27.3, sgst: 27.3, igst: 0, total: 54.6 });
  });

  test('rounded once on the document total, not per line (3 x 10.05 -> 2.71 each, not 2.73 / 2.70)', () => {
    const r = splitGst([line(10.05), line(10.05), line(10.05)]);
    expect(r.cgst).toBe(2.71);
    expect(r.sgst).toBe(2.71);
  });

  test('lines add up exactly to the document total (error diffusion)', () => {
    const lines = [line(10.05), line(10.05), line(10.05), line(99.99, 12), line(0.33, 5)];
    const r = splitGst(lines);
    ['cgst', 'sgst'].forEach((k) => expect(round2(r.lines.reduce((s, l) => s + l[k], 0))).toBe(r[k]));
    r.lines.forEach((l) => expect(l.cgst).toBe(l.sgst));
  });

  test('CGST equals SGST for any values', () => {
    for (let i = 1; i < 400; i += 1) {
      const r = splitGst([line(i * 1.37), line(i * 0.71, 12), line(i * 3.03, 5)]);
      expect(r.cgst).toBe(r.sgst);
    }
  });
});

describe('IGST (other state)', () => {
  test('full rate, no CGST / SGST', () => {
    const r = splitGst([line(303.3)], { isInterState: true });
    expect(r).toMatchObject({ cgst: 0, sgst: 0, igst: 54.59, total: 54.59 });
  });
});

describe('GST %', () => {
  test('0% stays 0%, a missing rate is 18%, out of range is limited to 0-100', () => {
    expect(gstOf(0)).toBe(0);
    expect(gstOf('')).toBe(18);
    expect(gstOf(undefined)).toBe(18);
    expect(gstOf(150)).toBe(100);
    expect(gstOf(-5)).toBe(0);
    expect(splitGst([line(1000, 0)]).total).toBe(0);
  });
});

describe('rounding', () => {
  test('paise without floating-point surprises (1.005 -> 1.01, 2.675 -> 2.68)', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
  });

  test('round off GST values: each total to whole rupees, difference on the largest line', () => {
    const r = splitGst([line(1234.5), line(99.99, 12)], { roundOff: true });
    expect(r).toMatchObject({ cgst: 117, sgst: 117, total: 234 });
    expect(round2(r.lines.reduce((s, l) => s + l.cgst, 0))).toBe(117);
  });
});

describe('documents', () => {
  test('PO: discounts, GST, charges and total', () => {
    const po = calculatePo({
      items: [{ quantity: 100, rate: 10.5, discountPercent: 10, gstPercent: 18 }, { quantity: 3, rate: 99.99, gstPercent: 12 }],
      discountPercent: 5,
      freightCharges: 250,
    });
    expect(po.taxableAmount).toBe(round2(po.items[0].taxableAmount + po.items[1].taxableAmount));
    expect(po.cgstAmount).toBe(po.sgstAmount);
    expect(po.totalAmount).toBe(round2(po.taxableAmount + po.totalGstAmount + po.chargesAmount));
    po.items.forEach((l) => expect(l.amount).toBe(round2(l.taxableAmount + l.cgstAmount + l.sgstAmount + l.igstAmount)));
    expect(po.items[0].gstAmount).toBeUndefined();
  });

  test('purchase return / debit note: same engine, same rule', () => {
    const poLine = { quantity: 1000, taxableAmount: 2750, gstPercent: 18 };
    const ret = priceReturn([{ qty: 400, poLine }], false);
    expect(ret).toMatchObject({ subtotal: 1100, cgstAmount: 99, sgstAmount: 99, totalAmount: 1298 });
    expect(ret.lines[0].rate).toBe(2.75);
    const notes = priceTaxableLines([{ amount: 303.3, gstPercent: 18 }]);
    expect(notes).toMatchObject({ cgstAmount: 27.3, sgstAmount: 27.3, totalAmount: 357.9 });
  });

  test('quote and PO from it come out the same', () => {
    const items = [{ quantity: 37, rate: 182.55, gstPercent: 18 }, { quantity: 500, rate: 21.07, gstPercent: 12 }];
    expect(calculateDocument({ items }).totalAmount).toBe(calculatePo({ items }).totalAmount);
  });
});

describe('generated copies (screens and supplier pages)', () => {
  test('are up to date with the engine (run node backend/scripts/sync-gst-engine.js after a change)', () => {
    expect(sync.stale()).toEqual([]);
  });

  test('the supplier-page copy gives the same numbers as the server', () => {
    const window = {};
    vm.runInNewContext(fs.readFileSync(sync.TARGETS.browser, 'utf8'), { window });
    const input = { items: [{ quantity: 3, rate: 10.05, gstPercent: 18 }, { quantity: 7, rate: 99.99, gstPercent: 12 }], freightCharges: 99.5 };
    expect(window.GstEngine.calculateDocument(input)).toEqual(calculateDocument(input));
  });
});
