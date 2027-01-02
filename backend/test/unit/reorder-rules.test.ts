/**
 * Reorder levels and projected stock (no database): a rule's figures, the projected formula, what advance and re-order
 * MR lines still buy, low or not and how badly, the suggestion, the low-stock list's order.
 */
import { describe, expect, test } from 'vitest';
import { checkRuleValues, isLow, lotQty, lowStockOrder, projectedOf, severityOf, stillToBuy, suggestedQty } from '../../src/modules/stock/domain/reorder-rules';

describe('a reorder rule', () => {
  test('level and quantity above 0 in the unit\'s decimals, at most ten million; lead time 0 to 365 whole days, 7 when not given', () => {
    expect(checkRuleValues({ reorderLevel: 1000, reorderQty: 5000 }, 'Sheets', 0)).toEqual({ reorderLevel: 1000, reorderQty: 5000, leadTimeDays: 7 });
    expect(checkRuleValues({ reorderLevel: 2.5, reorderQty: 10, leadTimeDays: 0 }, 'Kg', 3)).toEqual({ reorderLevel: 2.5, reorderQty: 10, leadTimeDays: 0 });
    expect(() => checkRuleValues({ reorderLevel: 0.4, reorderQty: 10 }, 'Sheets', 0)).toThrow('The reorder level must be more than 0 Sheets');
    expect(() => checkRuleValues({ reorderLevel: 10 }, 'Sheets', 0)).toThrow('The reorder quantity must be a number of Sheets');
    expect(() => checkRuleValues({ reorderLevel: 10, reorderQty: 10_000_001 }, 'Sheets', 0)).toThrow("The reorder quantity can't be more than 1,00,00,000 Sheets");
    expect(() => checkRuleValues({ reorderLevel: 10, reorderQty: 10, leadTimeDays: 2.5 }, 'Sheets', 0)).toThrow('Lead time is a whole number of days from 0 to 365');
    expect(() => checkRuleValues({ reorderLevel: 10, reorderQty: 10, leadTimeDays: 366 }, 'Sheets', 0)).toThrow('Lead time is a whole number of days from 0 to 365');
    // Edited: what is not given stays
    expect(checkRuleValues({ reorderQty: 800 }, 'Sheets', 0, { reorderLevel: 500, reorderQty: 1000, leadTimeDays: 12 })).toEqual({ reorderLevel: 500, reorderQty: 800, leadTimeDays: 12 });
  });
});

describe('projected stock', () => {
  test('on hand + on order + in RFQ + requested − wanted; free = on hand − held; waiting is not subtracted', () => {
    expect(projectedOf({ onHand: 1000, heldForMrs: 600, onOrder: 300, late: 0, inRfq: 200, requested: 150, wanted: 900, waiting: 400 }))
      .toEqual({ onHand: 1000, heldForMrs: 600, freeNow: 400, onOrder: 300, late: 0, inRfq: 200, requested: 150, wanted: 900, waiting: 400, projected: 750 });
    expect(projectedOf({ onHand: 0, heldForMrs: 0, onOrder: 0, late: 0, inRfq: 0, requested: 0, wanted: 250.0004, waiting: 0 }).projected).toBe(-250);
  });

  test('an advance or re-order line still buys what it asks (approved: that), less its re-order cover, what is ordered and in RFQ', () => {
    const line = { quantity: 1000, decision: 'pending' as const, approvedQty: null, issuedQty: 0, reorderedQty: 0 };
    expect(stillToBuy(line, { ordered: 0, inRfq: 0 })).toBe(1000);
    // Held: still asked (it may be bought), rejected: nothing
    expect(stillToBuy({ ...line, decision: 'held' }, { ordered: 0, inRfq: 300 })).toBe(700);
    expect(stillToBuy({ ...line, decision: 'rejected' }, { ordered: 0, inRfq: 0 })).toBe(0);
    // Approved for 800, 200 of it covered by a re-order MR, 500 ordered (received or not): 100 left
    expect(stillToBuy({ ...line, decision: 'approved', approvedQty: 800, reorderedQty: 200 }, { ordered: 500, inRfq: 0 })).toBe(100);
    expect(stillToBuy({ ...line, decision: 'approved' }, { ordered: 1200, inRfq: 0 })).toBe(0);
  });
});

describe('low stock', () => {
  const rule = { reorderLevel: 1000, reorderQty: 3000 };
  test('at or below the level; critical at a quarter of it, high at half, else medium', () => {
    expect([isLow(rule, 1000), isLow(rule, 1000.5), isLow(rule, -20)]).toEqual([true, false, true]);
    expect([severityOf(rule, 250), severityOf(rule, 251), severityOf(rule, 500), severityOf(rule, 900), severityOf(rule, -5)]).toEqual(['critical', 'high', 'high', 'medium', 'critical']);
  });

  test('the reorder quantity; more when even that leaves it at or below the level; rounded up to the unit', () => {
    expect(suggestedQty(rule, 600, 0)).toBe(3000);
    // −2500 + 3000 = 500, still below 1000: the 3500 missing to the level are added
    expect(suggestedQty(rule, -2500, 0)).toBe(6500);
    expect(suggestedQty({ reorderLevel: 10, reorderQty: 2 }, 8, 0)).toBe(4);
    expect(suggestedQty({ reorderLevel: 10, reorderQty: 4 }, 5.5, 0)).toBe(9);
    expect(suggestedQty({ reorderLevel: 2.5, reorderQty: 1 }, 0.1234, 3)).toBe(3.377);
  });

  test('furthest below the level first (relative to it), then by name', () => {
    const rows = [
      { itemName: 'Ink', reorderLevel: 10, projected: 9 },
      { itemName: 'Board', reorderLevel: 1000, projected: 100 },
      { itemName: 'Art Card', reorderLevel: 1000, projected: 100 },
      { itemName: 'Film', reorderLevel: 50, projected: -10 },
    ];
    expect([...rows].sort(lowStockOrder).map((r) => r.itemName)).toEqual(['Film', 'Art Card', 'Board', 'Ink']);
  });
});

describe('one buy, by the policy\'s lot sizing', () => {
  const rule = { reorderLevel: 5, reorderQty: 20 };
  test('none set or fixed quantity: as it always was', () => {
    expect(lotQty(rule, 3, 0)).toBe(suggestedQty(rule, 3, 0));
    expect(lotQty(rule, 3, 0, { lotSizing: 'fixed_quantity', maxStock: null })).toBe(20);
  });
  test('Min-Max fills to the Max from what is projected, even from below zero', () => {
    expect(lotQty(rule, 3, 0, { lotSizing: 'min_max', maxStock: 40 })).toBe(37);
    expect(lotQty(rule, -10, 0, { lotSizing: 'min_max', maxStock: 40 })).toBe(50);
    expect(lotQty(rule, 3.2, 1, { lotSizing: 'min_max', maxStock: 40 })).toBe(36.8);
  });
  test('Min-Max with no Max found (none in force) falls back to the reorder quantity, never to nothing', () => {
    expect(lotQty(rule, 3, 0, { lotSizing: 'min_max', maxStock: null })).toBe(20);
  });
  test('lot for lot buys the gap; standing exactly on the level there is none, so the reorder quantity', () => {
    expect(lotQty(rule, 3, 0, { lotSizing: 'lot_for_lot', maxStock: null })).toBe(2);
    expect(lotQty(rule, 5, 0, { lotSizing: 'lot_for_lot', maxStock: null })).toBe(20);
  });
});
