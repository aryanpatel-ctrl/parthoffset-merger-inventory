/** What a job's steps may take and give (manufacturing F4; no database) */
import { describe, expect, test } from 'vitest';
import { availableTo, conversionOf, givenBy, minTransferRefusal, reversalRefusal, sourceOf, StepFacts, takenBy, transferableFrom } from '../../src/modules/manufacturing/domain/step-flow';

const step = (seq: number, over: Partial<StepFacts> = {}): StepFacts => ({
  id: `s${seq}`, seq, sobId: null, plannedIn: 1000, allowance: 0, plannedOut: 1000, good: 0, waste: 0, notAccounted: 0, final: false, ...over,
});
const job = { paperIssued: 550, paperSheets: 550 };

describe('the steps of a job', () => {
  test('a step converts as its plan did: sheeting by the paper cut, die-cut by the UPS, the others 1', () => {
    expect(conversionOf({ plannedIn: 550, allowance: 50, plannedOut: 1000 })).toBe(2);
    expect(conversionOf({ plannedIn: 1000, allowance: 0, plannedOut: 4000 })).toBe(4);
    expect(conversionOf({ plannedIn: 1000, allowance: 20, plannedOut: 980 })).toBe(1);
    expect(conversionOf({ plannedIn: 0, allowance: 0, plannedOut: 0 })).toBe(1);
  });

  test('the first step takes the paper issued; each next one what its source gave, and never more', () => {
    const sheeting = step(1, { plannedIn: 550, allowance: 50, plannedOut: 1000 });
    const printing = step(2, { plannedIn: 1000, allowance: 30, plannedOut: 970 });
    const steps = [sheeting, printing];
    expect(availableTo(steps, sheeting, job)).toBe(550);
    expect(availableTo(steps, printing, job)).toBe(0);
    sheeting.good = 500;
    sheeting.waste = 10;
    expect(availableTo(steps, sheeting, job)).toBe(40);
    // 500 paper sheets cut in two: 1,000 printing sheets
    expect(givenBy(sheeting)).toBe(1000);
    expect(availableTo(steps, printing, job)).toBe(1000);
    printing.good = 900;
    printing.waste = 40;
    expect(takenBy(printing)).toBe(940);
    expect(availableTo(steps, printing, job)).toBe(60);
    // Half the paper issued: half of it is there to take
    expect(availableTo([step(1, { plannedIn: 550, allowance: 50, plannedOut: 1000 })], step(1, { plannedIn: 550, allowance: 50, plannedOut: 1000 }), { paperIssued: 275, paperSheets: 550 })).toBe(275);
  });

  test('a final entry closes the step; a product\'s step takes from the sheet-level step before it, scaled as its plan was', () => {
    const separation = step(1, { plannedIn: 1000, plannedOut: 1000, good: 1000 });
    const a = step(2, { sobId: 'A', plannedIn: 2000, plannedOut: 2000 });
    const b = step(3, { sobId: 'B', plannedIn: 2000, plannedOut: 2000 });
    const aNext = step(4, { sobId: 'A', plannedIn: 2000, plannedOut: 2000 });
    const steps = [separation, a, b, aNext];
    expect(sourceOf(steps, b)?.id).toBe('s1');
    expect(sourceOf(steps, aNext)?.id).toBe('s2');
    // Two sheets per parent: each product's stream has 2,000 to take
    expect([availableTo(steps, a, job), availableTo(steps, b, job)]).toEqual([2000, 2000]);
    separation.final = true;
    expect(availableTo(steps, separation, job)).toBe(0);
  });

  test('the latest entry is reversed only while the steps it feeds took no more than it would give without it', () => {
    const printing = step(1, { plannedIn: 1000, plannedOut: 1000, good: 1000 });
    const lamination = step(2, { plannedIn: 1000, plannedOut: 1000, good: 600, waste: 10 });
    const steps = [printing, lamination];
    expect(reversalRefusal(steps, printing, 300)).toBeNull();
    expect(reversalRefusal(steps, printing, 500)).toMatch(/the next step has already taken 610, more than this step would give without it \(500\)/);
  });
});

describe('minimum transfer quantity (owner 2026-12-21, plan.txt step 3)', () => {
  // A step that gave 1,200 good of 1,000 in (plannedOut = plannedIn: one out per one in), 200 sent before
  const step = (over: Partial<StepFacts> = {}): StepFacts => ({ id: 's', seq: 10, sobId: null, plannedIn: 1000, allowance: 0, plannedOut: 1000, good: 1200, waste: 0, notAccounted: 0, final: false, transferredOut: 200, ...over });
  test('a part batch waits until the minimum is accepted; the completed step sends what is left', () => {
    expect(transferableFrom(step(), { partialTransfer: true, minTransfer: 500 })).toBe(1000);
    expect(transferableFrom(step({ good: 600 }), { partialTransfer: true, minTransfer: 500 })).toBe(0);
    expect(transferableFrom(step({ good: 600, final: true }), { partialTransfer: true, minTransfer: 500 })).toBe(400);
    expect(transferableFrom(step({ good: 600 }), { partialTransfer: true, minTransfer: null })).toBe(400);
  });
  test('the transfer itself: at least the minimum; the last batch is all that is left', () => {
    const at = { minTransfer: 500, label: 'Printing', unit: 'Sheets' };
    expect(minTransferRefusal({ final: false }, 500, 1000, at)).toBeNull();
    expect(minTransferRefusal({ final: false }, 499, 1000, at)).toBe('Printing sends at least 500 Sheets at a time (Process Master: minimum transfer quantity); its last batch, once completed, may be less');
    expect(minTransferRefusal({ final: true }, 400, 400, at)).toBeNull();
    expect(minTransferRefusal({ final: true }, 300, 400, at)).toBe('Printing sends at least 500 Sheets at a time: its last batch is all that is left (400 Sheets)');
    expect(minTransferRefusal({ final: false }, 10, 1000, { ...at, minTransfer: null })).toBeNull();
  });
});
