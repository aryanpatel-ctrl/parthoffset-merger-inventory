import { describe, expect, test } from 'vitest';
import { availableTo, givenBy, StepFacts } from '../../src/modules/manufacturing/domain/step-flow';

/**
 * Owner 2026-12-03: five processes A to E in a chain. A is given 1,000 sheets and gives 980 good (20 waste); B's input
 * is then 980 and it gives 900 good (80 waste); and so on: each step's input is exactly what the step before gave
 * good, never more, whatever it planned, entered at once or in parts.
 */
const step = (seq: number, plannedIn: number, plannedOut = plannedIn): StepFacts => ({
  id: `S${seq}`, seq, sobId: null, plannedIn, allowance: 0, plannedOut, good: 0, waste: 0, notAccounted: 0, final: false,
});
const enter = (s: StepFacts, good: number, waste: number, final = false) => { s.good += good; s.waste += waste; s.final = s.final || final; };
const job = { paperIssued: 1000, paperSheets: 1000 };

describe('a chain of five steps: each takes what the one before gave good', () => {
  test('A 1000 → 980 + 20; B 980 → 900 + 80; C 900 → 870 + 30; D 870 → 860 + 10; E 860 → 860', () => {
    const [A, B, C, D, E] = [1, 2, 3, 4, 5].map((n) => step(n, 1000));
    const steps = [A, B, C, D, E];
    expect([availableTo(steps, A, job), availableTo(steps, B, job)]).toEqual([1000, 0]);
    enter(A, 980, 20, true);
    expect([availableTo(steps, A, job), givenBy(A), availableTo(steps, B, job), availableTo(steps, C, job)]).toEqual([0, 980, 980, 0]);
    enter(B, 900, 80, true);
    expect([givenBy(B), availableTo(steps, C, job)]).toEqual([900, 900]);
    enter(C, 870, 30, true);
    expect(availableTo(steps, D, job)).toBe(870);
    enter(D, 860, 10, true);
    expect(availableTo(steps, E, job)).toBe(860);
    enter(E, 860, 0, true);
    expect(steps.map((s) => [s.good, s.waste])).toEqual([[980, 20], [900, 80], [870, 30], [860, 10], [860, 0]]);
    // In: each step's good + waste is exactly what the one before gave (A: the 1,000 issued)
    expect(steps.map((s) => s.good + s.waste)).toEqual([1000, 980, 900, 870, 860]);
  });

  test('in parts: B takes what A gave so far, never more; the rest when A gives it', () => {
    const [A, B, C] = [1, 2, 3].map((n) => step(n, 1000));
    const steps = [A, B, C];
    enter(A, 500, 10);
    expect(availableTo(steps, B, job)).toBe(500);
    enter(B, 450, 50);
    expect([availableTo(steps, B, job), availableTo(steps, C, job)]).toEqual([0, 450]);
    enter(A, 480, 10, true);
    expect(availableTo(steps, B, job)).toBe(480);
    enter(B, 470, 10, true);
    expect([B.good, B.waste, availableTo(steps, C, job)]).toEqual([920, 60, 920]);
  });

  test('where sheets become pieces (die-cut at 8 UPS), the next step takes the pieces: 900 sheets good give 7,200 pieces', () => {
    const A = step(1, 1000);
    const die = step(2, 1000, 8000);
    const paste = step(3, 8000);
    const steps = [A, die, paste];
    enter(A, 980, 20, true);
    expect(availableTo(steps, die, job)).toBe(980);
    enter(die, 900, 80, true);
    expect([givenBy(die), availableTo(steps, paste, job)]).toEqual([7200, 7200]);
  });

  test('a step held for its quality check gives the next nothing until it is accepted', () => {
    const [A, B] = [1, 2].map((n) => step(n, 1000));
    enter(A, 980, 20, true);
    A.held = true;
    expect(availableTo([A, B], B, job)).toBe(0);
    A.held = false;
    expect(availableTo([A, B], B, job)).toBe(980);
  });
});
