import { describe, expect, test } from 'vitest';
import { countWhy, fanOut, FanStep, leftAfter, openingOf, perUnit, setupTakes, splitByUps, unionSeconds, wastedIn, workedSeconds } from '../../src/modules/manufacturing/domain/sheet-flow-rules';

/** The shop floor's sheet flow (owner 2026-12-28) */
const S = 'sheets'; const P = 'pcs';
const step = (seq: number, operation: string, inUnit: string, outUnit: string, inQty: number, outQty: number, after = seq > 1 ? [seq - 1] : []): FanStep => ({ seq, operation, after, inQty, inUnit, outQty, outUnit });
const route = [step(1, 'printing', S, S, 940, 940), step(2, 'die_cut', S, S, 940, 940), step(3, 'blanking', S, P, 940, 3760), step(4, 'pasting', P, P, 3760, 3760), step(5, 'packing', P, P, 3760, 3760)];
const orders = [{ orderId: 'a', ups: 2 }, { orderId: 'b', ups: 1 }, { orderId: 'c', ups: 1 }];

describe('one operation a sales order after Blanking', () => {
  test('its share by UPS, each after its own step before it', () => {
    const ops = fanOut(route, orders, () => true);
    expect(ops.map((o) => [o.seq, o.planSeq, o.operation, o.orderId, o.inQty, o.after])).toEqual([
      [1, 1, 'printing', null, 940, []], [2, 2, 'die_cut', null, 940, [1]], [3, 3, 'blanking', null, 940, [2]],
      [4, 4, 'pasting', 'a', 1880, [3]], [5, 4, 'pasting', 'b', 940, [3]], [6, 4, 'pasting', 'c', 940, [3]],
      [7, 5, 'packing', 'a', 1880, [4]], [8, 5, 'packing', 'b', 940, [5]], [9, 5, 'packing', 'c', 940, [6]],
    ]);
  });
  test('only the orders that ask a step do it; the others go to the next one from Blanking', () => {
    const ops = fanOut(route, orders, (o, op) => op !== 'pasting' || o === 'b');
    expect(ops.slice(3).map((o) => [o.seq, o.operation, o.orderId, o.after])).toEqual([[4, 'pasting', 'b', [3]], [5, 'packing', 'a', [3]], [6, 'packing', 'b', [4]], [7, 'packing', 'c', [3]]]);
  });
  test('one order keeps the plan\'s numbers; a route that makes no pieces is not parted', () => {
    expect(fanOut(route, [orders[0]], () => true).map((o) => [o.seq, o.inQty])).toEqual(route.map((s) => [s.seq, s.inQty]));
    expect(fanOut(route.slice(0, 2), orders, () => true).every((o) => o.orderId === null)).toBe(true);
  });
});

describe('Make Ready and the count', () => {
  test('a setup takes scrap, then sorting, then good; an earlier process\'s scrap takes nothing of what runs (owner 2026-12-31)', () => {
    expect([setupTakes({ good: 9, sorting: 1, scrap: 1 }), setupTakes({ good: 9, sorting: 1, scrap: 0 }), setupTakes({ good: 9, sorting: 0, scrap: 0 })]).toEqual(['scrap', 'sorting', 'good']);
    const printing = [{ category: 'good' as const, quantity: 20, again: true }];
    expect([leftAfter({ good: 1000, sorting: 0, scrap: 0 }, printing), wastedIn(printing)]).toEqual([{ good: 980, sorting: 0, scrap: 20 }, 0]);
    const uv = [{ category: 'sorting' as const, quantity: 20, again: false }, { category: 'scrap' as const, quantity: 20, again: false }];
    expect([leftAfter({ good: 900, sorting: 80, scrap: 20 }, uv), wastedIn(uv)]).toEqual([{ good: 900, sorting: 60, scrap: 0 }, 40]);
    const die = [{ category: 'scrap' as const, quantity: 5, again: false, fromSeq: 3 }];
    expect([leftAfter({ good: 920, sorting: 20, scrap: 0 }, die), wastedIn(die)]).toEqual([{ good: 920, sorting: 20, scrap: 0 }, 0]);
  });
  test('what is gone comes off the good first; what is issued on top is good', () => {
    expect(openingOf({ good: 900, sorting: 80, scrap: 20 }, 1000)).toEqual({ good: 900, sorting: 80, scrap: 20 });
    expect(openingOf({ good: 900, sorting: 80, scrap: 20 }, 50)).toEqual({ good: 0, sorting: 30, scrap: 20 });
    expect(openingOf({ good: 900, sorting: 80, scrap: 20 }, 1010)).toEqual({ good: 910, sorting: 80, scrap: 20 });
  });
  test('a count makes exactly what went in', () => {
    expect(countWhy({ good: 900, sorting: 80, scrap: 20, waste: 0 }, 1000, S)).toBeNull();
    expect(countWhy({ good: 900, sorting: 80, scrap: 0, waste: 0 }, 1000, S)).toBe('the count makes 980, it must make 1000 sheets: 20 missing');
    expect(countWhy({ good: 990, sorting: 20, scrap: 0, waste: 0 }, 1000, S, 'SO')).toBe('SO: the count makes 1010, it must make 1000 sheets: 10 too many');
  });
  test('one in gives: a sheet its UPS, a paper sheet its cut', () => {
    const f = { ups: 4, paperCut: 2 };
    expect([perUnit({ inUnit: 'paper sheets', outUnit: S }, f), perUnit({ inUnit: S, outUnit: S }, f), perUnit({ inUnit: S, outUnit: P }, f), perUnit({ inUnit: 'paper sheets', outUnit: P }, f)]).toEqual([2, 1, 4, 8]);
    expect(splitByUps(orders, [0, 0, 0], 3760)).toEqual([1880, 940, 940]);
  });
});

test('worked time is without the pauses that fall in it', () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 28, 9, m));
  expect(workedSeconds([{ from: at(0), to: at(30) }], [{ from: at(10), to: at(15) }, { from: at(40), to: at(50) }], at(59))).toEqual({ worked: 1500, paused: 300 });
  // Still running, and paused now
  expect(workedSeconds([{ from: at(0), to: null }], [{ from: at(20), to: null }], at(30))).toEqual({ worked: 1200, paused: 600 });
});

describe('the time a machine was there for (owner 2027-01-01)', () => {
  test('spans that overlap count once, one inside another adds nothing, an empty one is left out', () => {
    expect(unionSeconds([])).toBe(0);
    expect(unionSeconds([[5000, 9000], [0, 6000], [1000, 2000], [20000, 21000], [30000, 30000]])).toBe(10);
  });
});
