import { describe, expect, test } from 'vitest';
import { forecastOf, ForecastOp } from '../../src/modules/manufacturing/domain/forecast-rules';

const op = (seq: number, after: number[], x: Partial<Omit<ForecastOp, 'given' | 'waiting'>> & { good?: number; qc?: number; by?: Record<string, number> } = {}): ForecastOp => ({
  seq, label: `Op ${seq}`, after, orderId: null, inQty: 1000, outQty: 1000, inUnit: 'sheets', outUnit: 'sheets', done: false, used: 0, supply: 1000, ...x,
  given: (to) => (to && x.by ? x.by[to] ?? 0 : x.good ?? 0), waiting: () => x.qc ?? 0,
});
const one = [{ orderId: 'a', ups: 4, quantity: 3800 }];

describe('what a running job will give (owner 2027-01-01)', () => {
  test('nothing run yet: nothing said', () => {
    expect(forecastOf([op(1, []), op(2, [1], { outQty: 4000, outUnit: 'pcs' })], one)).toBeNull();
  });
  test('waste at printing is carried to the pieces: short, the sheets that make it up, and where it was lost', () => {
    const f = forecastOf([op(1, [], { done: true, used: 1000, good: 850 }), op(2, [1], { outQty: 4000, outUnit: 'pcs' })], one)!;
    expect(f.orders[0]).toMatchObject({ expected: 3400, short: 400 });
    expect([f.short, f.sheets, f.at]).toEqual([400, 100, { seq: 1, label: 'Op 1', lost: 150, unit: 'sheets' }]);
  });
  test('half done: the rest at the plan\'s yield; what waits for QC counts as good; extra sheets approved make it up', () => {
    const f = (supply: number) => forecastOf([op(1, [], { used: 500, good: 300, qc: 100, supply }), op(2, [1], { outQty: 4000, outUnit: 'pcs' })], one)!;
    expect(f(1000).orders[0].expected).toBe(3600);
    expect(f(1100)).toMatchObject({ short: 0, sheets: 0 });
  });
  test('two operations before one: the smaller gives', () => {
    const f = forecastOf([op(1, [], { done: true, used: 1000, good: 990 }), op(2, [], { done: true, used: 1000, good: 900 }), op(3, [1, 2], { outQty: 4000, outUnit: 'pcs' })], one)!;
    expect(f.orders[0].expected).toBe(3600);
  });
  test('sales orders of one sheet: each its own after Blanking, the one short said', () => {
    const orders = [{ orderId: 'a', ups: 1, quantity: 950 }, { orderId: 'b', ups: 3, quantity: 2600 }];
    const f = forecastOf([
      op(1, [], { done: true, used: 1000, good: 1000 }), op(2, [1], { outQty: 4000, outUnit: 'pcs', done: true, used: 1000, good: 3600, by: { a: 900, b: 2700 } }),
      op(3, [2], { orderId: 'a', outUnit: 'pcs' }), op(4, [2], { orderId: 'b', inQty: 3000, outQty: 3000, outUnit: 'pcs' }),
    ], orders)!;
    expect(f.orders.map((o) => [o.expected, o.short])).toEqual([[900, 50], [2700, 0]]);
    expect(f.sheets).toBe(50);
  });
});
