/**
 * The screens' GST engine (frontend/src/modules/inventory/utils/gstEngine.js, kept by hand) gives the same figures
 * as the server's (core/money/gst-engine.ts): BUYING-19
 */
import { describe, expect, test } from 'vitest';
import * as server from '../../src/core/money/gst-engine';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore: a plain JavaScript module of the screens
import * as screen from '../../../frontend/src/modules/inventory/utils/gstEngine.js';

const docs = [
  { items: [{ quantity: 300, rate: 92.5, gstPercent: 18 }, { quantity: 12.345, rate: 410, gstPercent: 12, discountPercent: 2.5 }], discountPercent: 1, freightCharges: 850, packingCharges: 120, otherCharges: 0, isInterState: false },
  { items: [{ quantity: 1872, rate: 6.239948, gstPercent: 5 }, { quantity: 1, rate: 0.01, gstPercent: 0 }], discountPercent: 0, freightCharges: 0, packingCharges: 0, otherCharges: 33.33, isInterState: true },
  { items: [{ quantity: 3, rate: 333.33, gstPercent: 28 }, { quantity: 7, rate: 1.005 }], discountPercent: 0, freightCharges: 0, packingCharges: 0, otherCharges: 0, isInterState: false, roundOff: true },
];

describe('GST engine: screens and server', () => {
  test('the same document comes out the same on both', () => {
    (screen as { setDefaultGst: (n: number) => void }).setDefaultGst(server.DEFAULT_GST);
    for (const d of docs) {
      expect((screen as { calculateDocument: (x: unknown) => unknown }).calculateDocument(d)).toEqual(server.calculateDocument(d as never));
    }
  });

  test('a line GST: an explicit 0 stays 0, none takes the default', () => {
    expect((screen as { gstOf: (v: unknown) => number }).gstOf(0)).toBe(server.gstOf(0));
    expect((screen as { gstOf: (v: unknown) => number }).gstOf(undefined)).toBe(server.gstOf(undefined));
  });
});
