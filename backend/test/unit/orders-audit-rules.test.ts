/** The order area's pure rules added by the 2026-11-28 audit fixes: rate decimals, a batch's oldest month, an SOB's process change lines */
import { describe, expect, test } from 'vitest';
import { processLogIds, processLogsOf } from '../../src/compat/orders/sales/sales-shapes';
import { isRate, MAX_ETC_DAYS, monthStartBack } from '../../src/modules/sales/domain/order-rules';
import { addDays, daysBetween } from '../../src/common/local-dates';

describe('isRate', () => {
  test('0 or more with at most 4 decimals', () => {
    expect([0, 12.5, 0.185, 0.1855, 6.9525].map(isRate)).toEqual([true, true, true, true, true]);
    expect([-1, 0.18555, Number.NaN, '1' as unknown, null].map(isRate)).toEqual([false, false, false, false, false]);
    expect(MAX_ETC_DAYS).toBe(365);
  });
});

describe('daysBetween (one helper for the sales code)', () => {
  test('whole days, across a month and a year, negative backwards', () => {
    expect(daysBetween('2026-11-28', '2026-12-03')).toBe(5);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-03-01', '2026-02-27')).toBe(-2);
    expect(addDays('2026-11-28', daysBetween('2026-11-28', '2027-11-28'))).toBe('2027-11-28');
  });
});

describe('monthStartBack', () => {
  test('the first day of the month n months back, across a year', () => {
    expect(monthStartBack('2026-11-28', 3)).toBe('2026-08-01');
    expect(monthStartBack('2026-02-15', 3)).toBe('2025-11-01');
    expect(monthStartBack('2026-03-31', 1)).toBe('2026-02-01');
    expect(monthStartBack('2026-03-31', 0)).toBe('2026-03-01');
  });
});

describe('processLogsOf', () => {
  const at = new Date('2026-11-20T10:00:00Z');
  const side = (o: object = {}) => ({ colors: { c: true, m: false, y: false, k: false, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, foilsDetails: [], spotUv: false, pages: null, ...o });
  const names: Record<string, string> = { g1: 'Gloss Varnish', b1: 'Perfect' };

  test('an approved SOB\'s change with its reason: its process before and after, ids by name; other entries left out', () => {
    const history = [
      { action: 'create', changes: [], reason: null, userId: null, at },
      // A change before approval: no reason, not in this history
      { action: 'update', changes: [{ field: 'sizeInMm', from: null, to: '10x10' }], reason: null, userId: null, at },
      { action: 'update', changes: [{ field: 'front', from: side(), to: side({ coatingIds: ['g1'], colors: { c: true, m: false, y: false, k: true, pantone: false } }) }, { field: 'bindingId', from: null, to: 'b1' }, { field: 'dieCut', from: false, to: true }], reason: 'Client asked', userId: 'u1', at },
      // Only a comment changed: nothing of the process
      { action: 'update', changes: [{ field: 'comment', from: null, to: 'x' }], reason: 'note', userId: 'u1', at },
    ];
    const logs = processLogsOf(history, (id) => names[id] ?? id, (u) => (u === 'u1' ? 'Het' : ''));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ reason: 'Client asked', updatedByName: 'Het', updatedAt: at.toISOString() });
    expect(logs[0].previousSelection).toEqual(expect.arrayContaining(['Front printing: C', 'Front coating: none', 'Binding: none', 'Die cut: no']));
    expect(logs[0].newSelection).toEqual(expect.arrayContaining(['Front printing: C, K', 'Front coating: Gloss Varnish', 'Binding: Perfect', 'Die cut: yes']));
    expect(processLogIds(history).sort()).toEqual(['b1', 'g1']);
  });
});
