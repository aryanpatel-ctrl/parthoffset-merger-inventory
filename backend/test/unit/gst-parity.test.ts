/**
 * The platform's GST engine against the current app's (its modules/inventory/services/gstEngine.js, kept in test/fixtures): the same
 * documents must give exactly the same rupees and paise. 600 random documents plus the awkward cases.
 */
import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import { calculateDocument, priceTaxableLines, splitGst } from '../../src/core/money/gst-engine';

const req = createRequire(__filename);
// The current app's engine, kept in the tests as it was (the old app's folder is not on every machine)
const old = req('../fixtures/old-gst-engine.cjs');

// A small seeded generator: the same 600 documents every run (a failure can be reproduced)
let seed = 20261030;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];
const money = () => Math.round(rnd() * pick([1, 10, 1000, 100000]) * 10000) / 10000;

const randomDocument = () => ({
  items: Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => ({
    quantity: pick([1, 3, 7, 250, 1667, 2500.5, Math.round(rnd() * 100000) / 1000]),
    rate: money(),
    discountPercent: pick([undefined, 0, 2.5, 5, 12.75, 100]),
    gstPercent: pick([undefined, 0, 0.25, 3, 5, 12, 18, 28, 40]),
  })),
  discountPercent: pick([undefined, 0, 1.5, 3, 10]),
  freightCharges: pick([undefined, 0, 250, 1234.567]),
  packingCharges: pick([undefined, 0, 99.995]),
  otherCharges: pick([undefined, 0, 10.005]),
  isInterState: rnd() < 0.5,
  roundOff: rnd() < 0.3,
});

describe('the same money as the current app', () => {
  test('600 random documents: every line and total identical', () => {
    for (let i = 0; i < 600; i += 1) {
      const doc = randomDocument();
      expect(calculateDocument(doc)).toEqual(old.calculateDocument(doc));
    }
  });

  test('taxable lines (returns, debit notes) and the GST split identical', () => {
    for (let i = 0; i < 300; i += 1) {
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => ({ amount: money(), gstPercent: pick([0, 5, 12, 18, 28]) }));
      const options = { isInterState: rnd() < 0.5, roundOff: rnd() < 0.3 };
      expect(priceTaxableLines(lines, options)).toEqual(old.priceTaxableLines(lines, options));
      expect(splitGst(lines.map((l) => ({ taxable: l.amount, gstPercent: l.gstPercent })), options)).toEqual(old.splitGst(lines.map((l) => ({ taxable: l.amount, gstPercent: l.gstPercent })), options));
    }
  });

  test('the rules themselves: CGST = SGST = half; IGST full; lines add up to the total; 1.005 rounds up', () => {
    const intra = calculateDocument({ items: [{ quantity: 3, rate: 33.33, gstPercent: 18 }, { quantity: 1, rate: 0.05, gstPercent: 18 }] });
    expect(intra.cgstAmount).toBe(intra.sgstAmount);
    expect(intra.items.reduce((t, l) => t + l.cgstAmount, 0)).toBeCloseTo(intra.cgstAmount, 10);
    const inter = calculateDocument({ items: [{ quantity: 2500, rate: 9, gstPercent: 18 }], isInterState: true });
    expect([inter.igstAmount, inter.cgstAmount, inter.totalAmount]).toEqual([4050, 0, 26550]);
    expect(calculateDocument({ items: [{ quantity: 1, rate: 1.005, gstPercent: 0 }] }).taxableAmount).toBe(1.01);
  });
});
