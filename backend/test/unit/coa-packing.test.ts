/** The certificate's Packing from its shipping labels: full and partial shippers */
import { describe, expect, test } from 'vitest';
import { looseLabelsFor, packingTextOf } from '../../src/modules/dispatch/domain/coa-packing';

const label = (packing: string | null, nos: number | null, bundle: number | null, quantity: number | null) => ({ packing, nos, bundle, quantity });

describe('packingTextOf', () => {
  test('full shippers and the partial one, labels of one packing and size together', () => {
    expect(packingTextOf([label('Corrugated Box', 50, 10, 1500), label('corrugated box', 50, 10, 620)])).toBe('Corrugated Box\n4 full Shipper(s) (500 pcs each) + 1 partial Shipper (120 pcs)');
    expect(packingTextOf([label(null, 50, 10, 1000)])).toBe('2 full Shipper(s) (500 pcs each)');
    expect(packingTextOf([label('Box', 50, 10, 120)])).toBe('Box\n1 partial Shipper (120 pcs)');
  });
  test('another shipper size is said on its own; nos and bundle written in the packing are not said twice', () => {
    expect(packingTextOf([label('50 Nos x 10 Bundle', 50, 10, 500), label('Box', 100, 10, 1000)])).toBe('1 full Shipper(s) (500 pcs each)\nBox\n1 full Shipper(s) (1000 pcs each)');
  });
  test('nothing known: empty, or only the packing', () => {
    expect(packingTextOf([])).toBe('');
    expect(packingTextOf([label('-', null, null, 500)])).toBe('');
    expect(packingTextOf([label('Box', null, null, 500)])).toBe('Box');
  });
});

describe('looseLabelsFor: labels made without a challan', () => {
  const loose = (quantity: number, nos = 50, bundle = 10, packing = 'Box') => ({ packing, nos, bundle, quantity, boxes: Math.ceil(quantity / (nos * bundle)) });
  const pieces = (x: { quantity: number | null }[] | null) => x?.map((l) => l.quantity) ?? null;
  test('the one of exactly its pieces, also with other challans of other pieces', () => {
    expect(pieces(looseLabelsFor([loose(1200), loose(1000)], 1000, [1200]))).toEqual([1000]);
    expect(pieces(looseLabelsFor([loose(1200), loose(1000)], 1200, [1000]))).toEqual([1200]);
  });
  test('two challans of the same pieces: a label for each, packed alike; else not told', () => {
    expect(looseLabelsFor([loose(1000)], 1000, [1000])).toBeNull();
    expect(pieces(looseLabelsFor([loose(1000), loose(1000)], 1000, [1000]))).toEqual([1000]);
    expect(looseLabelsFor([loose(1000), loose(1000, 100, 10)], 1000, [1000])).toBeNull();
  });
  test('several labels adding up to the only challan; never when another waits or they do not add up', () => {
    expect(pieces(looseLabelsFor([loose(600), loose(400)], 1000, []))).toEqual([600, 400]);
    expect(looseLabelsFor([loose(600), loose(400)], 1000, [500])).toBeNull();
    expect(looseLabelsFor([loose(600)], 1000, [])).toBeNull();
    expect(looseLabelsFor([], 1000, [])).toBeNull();
  });
});
