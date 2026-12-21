import { describe, expect, test } from 'vitest';
import { backwardPlan, extraSheetsFor, inputFor } from '../../src/modules/production/domain/backward-plan';

/** The forward plan's allowance and good on an input (operations-plan.ts), to check the backward plan against */
const goodOf = (s: { wasteFixed: number; wastePct: number }, input: number) => input - Math.round(s.wasteFixed + (input * s.wastePct) / 100);

describe('the plan worked backwards from the packing target (owner 2026-12-13, the workflow PDF)', () => {
  test('a step takes the smallest input that still leaves the good asked, rounded as the forward plan rounds', () => {
    for (const s of [{ wasteFixed: 0, wastePct: 0 }, { wasteFixed: 50, wastePct: 0 }, { wasteFixed: 0, wastePct: 2 }, { wasteFixed: 120, wastePct: 3.5 }, { wasteFixed: 7, wastePct: 0.4 }]) {
      for (const good of [1, 99, 1000, 2700, 10001]) {
        const input = inputFor(s, good);
        expect(goodOf(s, input)).toBeGreaterThanOrEqual(good);
        expect(goodOf(s, input - 1)).toBeLessThan(good);
      }
    }
    expect(inputFor({ wasteFixed: 0, wastePct: 0 }, 0)).toBe(0);
    expect(inputFor({ wasteFixed: 0, wastePct: 100 }, 5)).toBe(Number.POSITIVE_INFINITY);
  });

  test('the PDF\'s carton: 10,000 packed, 4 up, the cut at 2 sheets a paper sheet: each step\'s input is the next one\'s input plus its loss; sheets become pieces at the die-cut', () => {
    const steps = [
      { seq: 1, unitIn: 'sheets', unitOut: 'sheets', plannedIn: 1400, plannedOut: 2760, wasteFixed: 10, wastePct: 0, perGood: 2 },   // sheeting (paper cut 2)
      { seq: 2, unitIn: 'sheets', unitOut: 'sheets', plannedIn: 2760, plannedOut: 2620, wasteFixed: 100, wastePct: 1.5, perGood: 1 }, // printing, 4 plates
      { seq: 3, unitIn: 'sheets', unitOut: 'pieces', plannedIn: 2620, plannedOut: 10280, wasteFixed: 20, wastePct: 1, perGood: 4 },   // die-cut, 4 up
      { seq: 4, unitIn: 'pieces', unitOut: 'pieces', plannedIn: 10280, plannedOut: 10179, wasteFixed: 0, wastePct: 1, perGood: 1 },   // pasting
      { seq: 5, unitIn: 'pieces', unitOut: 'pieces', plannedIn: 10179, plannedOut: 10179, wasteFixed: 0, wastePct: 0, perGood: 1 },   // packing
    ];
    const plan = backwardPlan(steps, 10000, 4);
    expect(plan).not.toBeNull();
    const rows = plan!.rows;
    // Packing needs 10,000; pasting gives them from 10,101 (1%); the die-cut 10,101 pieces from 2,526 good sheets (4 up),
    // so 2,572 in (20 + 1%); printing 2,572 from 2,713 (100 + 1.5%); sheeting 2,713 printing sheets from 1,357 good paper
    // sheets (cut 2), so 1,367 in (10 make-ready)
    expect(rows.map((r) => [r.needOut, r.needIn])).toEqual([[2713, 1367], [2572, 2713], [10101, 2572], [10000, 10101], [10000, 10000]]);
    // Each input feeds the step before as its output, and forward it gives at least what the next asks
    for (let i = 0; i < rows.length - 1; i += 1) expect(rows[i].needOut).toBe(rows[i + 1].needIn);
    for (const [i, s] of steps.entries()) expect(goodOf(s, rows[i].needIn) * s.perGood).toBeGreaterThanOrEqual(rows[i].needOut);
    expect(plan!.firstIn).toBe(rows[0].needIn);
    // The plan's 1,400 paper sheets are enough; a step given less than it needs is said
    expect(rows.every((r) => !r.short)).toBe(true);
    expect(backwardPlan(steps.map((s) => (s.seq === 3 ? { ...s, plannedIn: 2500 } : s)), 10000, 4)!.rows[2].short).toBe(true);
  });

  test('no die-cut step: the pieces come from the last sheet step × UPS, as the forward plan takes them', () => {
    const plan = backwardPlan([
      { seq: 1, unitIn: 'sheets', unitOut: 'sheets', plannedIn: 300, plannedOut: 290, wasteFixed: 10, wastePct: 0, perGood: 1 },
      { seq: 2, unitIn: 'pieces', unitOut: 'pieces', plannedIn: 1160, plannedOut: 1160, wasteFixed: 0, wastePct: 0, perGood: 1 },
    ], 1000, 4);
    expect(plan!.rows.map((r) => [r.needOut, r.needIn])).toEqual([[250, 260], [1000, 1000]]);
  });

  test('the Extra Sheet the planner enters: enough printing sheets for the step after the cut, and enough paper for the cut', () => {
    // 2,500 sheets on the Job Sheet, paper cut 2: printing needs 2,713, the cut 1,367 paper sheets (2,733 printing sheets' worth)
    expect(extraSheetsFor({ sheetQuantity: 2500, paperCut: 2, printingNeeded: 2713, paperNeeded: 1367 })).toBe(233);
    expect(Math.ceil((2500 + 233) / 2)).toBe(1367);
    expect(extraSheetsFor({ sheetQuantity: 2500, paperCut: 1, printingNeeded: 2400, paperNeeded: 2400 })).toBe(0);
  });
});
