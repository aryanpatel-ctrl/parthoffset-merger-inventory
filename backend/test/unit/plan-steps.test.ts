/** A Job Card's own operations (Production Planning, owner 2026-11-19), no database: copied, reordered, checked */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
import { CardStep, checkOrder, copiedSteps, reordered, rowStepsOf } from '../../src/modules/production/domain/plan-steps';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};
const step = (seq: number, operation: string, extra: Partial<CardStep> = {}): CardStep => ({
  id: `s${seq}`, seq, operation, sobId: null, required: false, added: false, mayRunOutside: false, machineId: null, operatorId: null, toolIds: [], ...extra,
});
const routing = (...ops: string[]) => ({ steps: ops.map((operation, i) => ({ seq: i + 1, operation, required: operation === 'packing', workCentreId: null, mayRunOutside: false })) });

describe('the card\'s own steps', () => {
  test('copied: the first row\'s sheet steps, then each product\'s pieces\' steps from its own routing, numbered in that order', () => {
    const steps = copiedSteps([
      { sobId: 'A', routing: routing('sheeting', 'printing', 'die_cut', 'stripping', 'packing') },
      { sobId: 'B', routing: routing('sheeting', 'printing', 'lamination', 'die_cut', 'pasting', 'packing') },
      { sobId: 'A', routing: routing('printing') },
    ], BUILT_IN_CATALOGUE);
    expect(steps.map((s) => [s.seq, s.operation, s.sobId, s.required])).toEqual([
      [1, 'sheeting', null, false], [2, 'printing', null, false], [3, 'die_cut', null, false],
      [4, 'stripping', 'A', false], [5, 'packing', 'A', true], [6, 'pasting', 'B', false], [7, 'packing', 'B', true],
    ]);
    expect(copiedSteps([{ sobId: 'A', routing: null }], BUILT_IN_CATALOGUE)).toEqual([]);
    // A row reads the sheet's steps and its own product's; an added step is always planned
    const own = [...steps.slice(0, 3), { ...steps[3], added: true }, ...steps.slice(4)];
    expect(rowStepsOf(own, 'A').map((s) => [s.operation, s.required])).toEqual([['sheeting', false], ['printing', false], ['die_cut', false], ['stripping', true], ['packing', true]]);
  });

  test('reordered: the listed steps in the planner\'s order, each with the steps that don\'t run which followed it; an added step not listed is removed', () => {
    const before = [step(1, 'sheeting'), step(2, 'printing'), step(3, 'coating'), step(4, 'lamination'), step(5, 'spot_uv', { added: true }), step(6, 'die_cut'), step(7, 'packing', { sobId: 'A' })];
    // Coating doesn't run on this job (hidden); lamination moved before printing's hidden follower stays behind printing
    const listed = [before[0], before[3], before[1], before[5], before[6]];
    expect(reordered(before, listed).map((s) => [s.seq, s.operation])).toEqual([[1, 'sheeting'], [2, 'lamination'], [3, 'printing'], [4, 'coating'], [5, 'die_cut'], [6, 'packing']]);
    // A hidden step before the first listed one stays first
    const hiddenFirst = [step(1, 'sheeting'), step(2, 'printing'), step(3, 'packing', { sobId: 'A' })];
    expect(reordered(hiddenFirst, [hiddenFirst[1], hiddenFirst[2]]).map((s) => s.operation)).toEqual(['sheeting', 'printing', 'packing']);
  });

  test('checked as a routing is, for the sheet with each product; a step in the wrong group refused; the product named when there are several', () => {
    const kinds = BUILT_IN_CATALOGUE;
    const sobs = [{ sobId: 'A', label: 'Kesar box (SOB-1)' }, { sobId: 'B', label: 'Ghee box (SOB-2)' }];
    const ok = [step(1, 'sheeting'), step(2, 'printing'), step(3, 'die_cut'), step(4, 'pasting', { sobId: 'A' }), step(5, 'packing', { sobId: 'A' }), step(6, 'packing', { sobId: 'B' })];
    expect(refusal(() => checkOrder(ok, sobs, kinds))).toBeNull();
    expect(refusal(() => checkOrder([step(1, 'printing'), step(2, 'sheeting'), step(3, 'packing', { sobId: 'A' })], [sobs[0]], kinds))).toMatch(/^Sheeting can't come after Printing/);
    expect(refusal(() => checkOrder([step(1, 'printing'), step(2, 'packing', { sobId: 'B' }), step(3, 'packing', { sobId: 'B' })], sobs, kinds))).toBe('Ghee box (SOB-2): Packing runs once on a job: it is in the routing twice');
    expect(refusal(() => checkOrder([step(1, 'pasting')], sobs, kinds))).toBe('Pasting runs on the pieces: it is a product\'s step, not the sheet\'s');
    expect(refusal(() => checkOrder([step(1, 'printing', { sobId: 'A' })], sobs, kinds))).toBe('Printing runs on the sheet: it is the sheet\'s step, not a product\'s');
    expect(refusal(() => checkOrder([step(1, 'printing'), step(2, 'stripping', { sobId: 'A' })], [sobs[0]], kinds))).toBe('Stripping comes after a die-cut: add the die-cut before it');
  });
});
