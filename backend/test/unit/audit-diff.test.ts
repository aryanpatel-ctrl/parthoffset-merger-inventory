/**
 * The history's diff (core/audit/diff.ts, Frappe's Version: changed, added, removed, row_changed): fields as the screen
 * names them, a link shown by its name, lines matched by their key, added and removed lines as one phrase each
 */
import { describe, expect, test } from 'vitest';
import { AuditSpec, diffDoc } from '../../src/core/audit/diff';

const spec: AuditSpec = {
  fields: { deliveryDate: { label: 'Delivery date' }, supplierId: { label: 'Supplier', show: 'supplierName' }, remarks: { label: 'Remarks' } },
  tables: {
    lines: {
      label: 'Items', key: (r) => String(r.lineNo), rowLabel: (r) => `line ${r.lineNo}: ${r.itemName}`,
      fields: { quantity: { label: 'Quantity' }, rate: { label: 'Rate' } },
    },
  },
};
const before = {
  deliveryDate: '2026-11-20', supplierId: 's1', supplierName: 'Gujarat Board House', remarks: null, updatedAt: 'a',
  lines: [{ lineNo: 1, itemName: 'Kraft 250 gsm', quantity: 1000, rate: 14 }, { lineNo: 2, itemName: 'Duplex 300 gsm', quantity: 500, rate: 18 }],
};

describe('diffDoc', () => {
  test('nothing followed changed: nothing (a field the spec leaves out, like updatedAt, never counts)', () => {
    expect(diffDoc(spec, before, { ...before, updatedAt: 'b' })).toEqual([]);
  });

  test('a field by its label; a link compared by its id and shown by its name', () => {
    expect(diffDoc(spec, before, { ...before, deliveryDate: '2026-11-25', supplierId: 's2', supplierName: 'Nilkanth Papers' })).toEqual([
      { field: 'deliveryDate', label: 'Delivery date', from: '2026-11-20', to: '2026-11-25' },
      { field: 'supplierId', label: 'Supplier', from: 'Gujarat Board House', to: 'Nilkanth Papers' },
    ]);
  });

  test('a line changed field by field, a line added and a line removed, each named', () => {
    const after = { ...before, lines: [{ lineNo: 1, itemName: 'Kraft 250 gsm', quantity: 1200, rate: 14.5 }, { lineNo: 3, itemName: 'Gum tape', quantity: 20, rate: null }] };
    expect(diffDoc(spec, before, after)).toEqual([
      { field: 'lines.quantity', label: 'Quantity', table: 'Items', row: 'line 1: Kraft 250 gsm', op: 'changed', from: 1000, to: 1200 },
      { field: 'lines.rate', label: 'Rate', table: 'Items', row: 'line 1: Kraft 250 gsm', op: 'changed', from: 14, to: 14.5 },
      { field: 'lines', label: 'Items', table: 'Items', row: 'line 3: Gum tape', op: 'added', from: null, to: 'Quantity 20' },
      { field: 'lines', label: 'Items', table: 'Items', row: 'line 2: Duplex 300 gsm', op: 'removed', from: 'Quantity 500, Rate 18', to: null },
    ]);
  });

  test('a line written again with the same key is the same line (no add and remove)', () => {
    const after = { ...before, lines: before.lines.map((l) => ({ ...l, id: 'new-id' })) };
    expect(diffDoc(spec, before, after)).toEqual([]);
  });
});
