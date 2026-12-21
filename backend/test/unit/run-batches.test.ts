import { describe, expect, test } from 'vitest';
import { fifo, lastSteps, receiptLinks, runCode, runLinks, RunFact } from '../../src/modules/manufacturing/domain/run-batches';
import type { StepFacts } from '../../src/modules/manufacturing/domain/step-flow';

const step = (id: string, seq: number, plan: { in: number; allowance?: number; out: number }, sobId: string | null = null): StepFacts => ({
  id, seq, sobId, plannedIn: plan.in, allowance: plan.allowance ?? 0, plannedOut: plan.out, good: 0, waste: 0, notAccounted: 0, final: false,
});
const run = (stepId: string, card: string, rowNo: number, at: number, good: number, waste = 0): RunFact => ({ id: `${card}/${rowNo}`, stepId, code: runCode(card, rowNo), at, good, waste, notAccounted: 0 });

describe('a batch number per run (owner 2026-12-14)', () => {
  test('its code is its card and row', () => {
    expect(runCode('OPC-2026-27-0317', 2)).toBe('OPC-2026-27-0317/2');
  });

  test('first in, first out: a demand takes the oldest supply first, across runs; what nothing covers is left out', () => {
    const out = fifo([{ code: 'A/1', quantity: 100 }, { code: 'A/2', quantity: 50 }], [{ key: 'x', quantity: 80 }, { key: 'y', quantity: 60 }, { key: 'z', quantity: 30 }]);
    expect([...out]).toEqual([
      ['x', [{ code: 'A/1', quantity: 80 }]],
      ['y', [{ code: 'A/1', quantity: 20 }, { code: 'A/2', quantity: 40 }]],
      ['z', [{ code: 'A/2', quantity: 10 }]],
    ]);
  });

  test('a step\'s runs take from the step before it in the order entered, scaled as the plan scales; die-cutting gives the UPS; the last step\'s runs go to the receipts', () => {
    // Printing 1,000 sheets → die cutting (6 up) 1,000 sheets → 6,000 pieces → packing 6,000 pieces
    const steps = [step('print', 1, { in: 1000, out: 1000 }), step('die', 2, { in: 1000, out: 6000 }), step('pack', 3, { in: 6000, out: 6000 })];
    const runs = [
      run('print', 'P', 1, 1, 600), run('print', 'P', 2, 3, 400),
      // Die cutting took 500 (490 good, 10 waste), then 500 more: the first 500 from P/1, then 100 of P/1 and 400 of P/2
      run('die', 'D', 1, 2, 490, 10), run('die', 'D', 2, 4, 500),
      // Packing: 2,940 pieces from D/1, then the next 3,000 from D/2
      run('pack', 'K', 1, 5, 2940), run('pack', 'K', 2, 6, 3000),
    ];
    const links = runLinks(steps, runs);
    expect(links.get('D/1')).toEqual([{ code: 'P/1', quantity: 500 }]);
    expect(links.get('D/2')).toEqual([{ code: 'P/1', quantity: 100 }, { code: 'P/2', quantity: 400 }]);
    expect(links.get('K/1')).toEqual([{ code: 'D/1', quantity: 2940 }]);
    expect(links.get('K/2')).toEqual([{ code: 'D/2', quantity: 3000 }]);
    expect(links.has('P/1')).toBe(false);
    expect(lastSteps(steps).map((s) => s.id)).toEqual(['pack']);
    expect([...receiptLinks(steps[2], runs, [{ key: 'PRD-1', quantity: 3000 }, { key: 'PRD-2', quantity: 2940 }])]).toEqual([
      ['PRD-1', [{ code: 'K/1', quantity: 2940 }, { code: 'K/2', quantity: 60 }]],
      ['PRD-2', [{ code: 'K/2', quantity: 2940 }]],
    ]);
  });
});
