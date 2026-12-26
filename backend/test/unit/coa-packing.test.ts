/** The certificate's Packing from its shipping labels: full and partial shippers */
import { describe, expect, test } from 'vitest';
import { packingTextOf } from '../../src/modules/dispatch/domain/coa-packing';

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
