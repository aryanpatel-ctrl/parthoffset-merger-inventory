import { describe, expect, test } from 'vitest';
import { shareOut, splitByOperator } from '../../src/modules/manufacturing/domain/handover-split';

describe('a run handed over: what it gave shared by the minutes each operator ran (owner 2026-12-12)', () => {
  test('whole shares by the largest remainders, summing to the whole', () => {
    expect(shareOut(1000, [60, 30, 10])).toEqual([600, 300, 100]);
    expect(shareOut(10, [1, 1, 1])).toEqual([3, 3, 4]);
    expect(shareOut(0, [1, 2])).toEqual([0, 0]);
    expect(shareOut(5, [0, 0])).toEqual([0, 5]);
    expect(shareOut(1.5, [1, 2])).toEqual([0.5, 1]);
  });

  test('one operator: everything on the last part, as before', () => {
    expect(splitByOperator([{ operatorId: 'a', minutes: 30 }, { operatorId: 'a', minutes: 60 }], 900, [{ phase: 'running', quantity: 9 }]))
      .toEqual([{ good: 0, waste: [] }, { good: 900, waste: [{ phase: 'running', quantity: 9 }] }]);
  });

  test('two operators: each one\'s share on that one\'s last part', () => {
    const parts = [{ operatorId: 'day', minutes: 120 }, { operatorId: 'day', minutes: 120 }, { operatorId: 'night', minutes: 120 }];
    expect(splitByOperator(parts, 900, [{ phase: 'running', reasonId: 'r', quantity: 30 }])).toEqual([
      { good: 0, waste: [] },
      { good: 600, waste: [{ phase: 'running', reasonId: 'r', quantity: 20 }] },
      { good: 300, waste: [{ phase: 'running', reasonId: 'r', quantity: 10 }] },
    ]);
  });
});
