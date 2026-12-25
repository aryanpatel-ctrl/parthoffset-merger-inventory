/**
 * The Job Plan's rules (manufacturing step 1) against the owner's PDF "Job sheet to shop floor": its integration tests
 * 01–05 (page 37) and exception 12 (page 36), with the PDF's own numbers
 */
import { describe, expect, test } from 'vitest';
import { approvalBlockers, shareOf, calcStatusOf, glueGrams, incompleteWords, lineOf, planQuantities, PlanStep, routeProblems, stepOrder } from '../../src/modules/manufacturing/domain/job-plan-rules';
import { inkOfPlates } from '../../src/modules/production/domain/ink-rules';

const step = (seq: number, operation: string, label: string, stage: PlanStep['stage'], after: number[], more: Partial<PlanStep> = {}): PlanStep =>
  ({ seq, operation, label, stage, after, yieldPct: 100, setupLoss: 0, ...more });

/** The PDF's route: printing > vendor lamination > die cutting > pasting > packing */
const pdfRoute = (more: Partial<Record<number, Partial<PlanStep>>> = {}): PlanStep[] => [
  step(1, 'printing', 'Printing', 'sheet', [], more[1]),
  step(2, 'lamination', 'Lamination', 'sheet', [1], more[2]),
  step(3, 'die_cut', 'Die-cut', 'convert', [2], more[3]),
  step(4, 'pasting', 'Pasting', 'piece', [3], more[4]),
  step(5, 'packing', 'Packing', 'pack', [4], more[5]),
];

describe('PDF test 01 / Board', () => {
  test('target 10,000, four up, 305 sheets of combined allowance: net 2,500, gross 2,805, no extra yield deduction', () => {
    const q = planQuantities(pdfRoute({ 4: { yieldPct: 97 } }), { target: 10_000, ups: 4, paperCut: 1, allowance: 'job_sheet', grossSheets: 2_500 + 305 });
    expect(q.problems).toEqual([]);
    expect(q.netSheets).toBe(2_500);
    expect(q.printingSheets).toBe(2_805);
    expect(q.paperSheets).toBe(2_805);
    // The pasting's own 97 % yield is not deducted again on top of the combined allowance
    expect(q.steps.map((s) => [s.seq, s.inQty, s.inUnit])).toEqual([[1, 2_805, 'sheets'], [2, 2_805, 'sheets'], [3, 2_805, 'sheets'], [4, 11_220, 'pcs'], [5, 11_220, 'pcs']]);
  });

  test('paper cut 2: the board is half the printing sheets, up', () => {
    const q = planQuantities(pdfRoute(), { target: 10_000, ups: 4, paperCut: 2, allowance: 'job_sheet', grossSheets: 2_805 });
    expect(q.paperSheets).toBe(1_403);
  });

  test('allowance by the steps: backwards from the target, each input = good output ÷ yield, up, + setup once', () => {
    const q = planQuantities(pdfRoute({ 1: { setupLoss: 150 }, 3: { yieldPct: 98, setupLoss: 20 }, 4: { yieldPct: 97 } }), { target: 10_000, ups: 4, paperCut: 1, allowance: 'steps', grossSheets: 0 });
    expect(q.problems).toEqual([]);
    const by = Object.fromEntries(q.steps.map((s) => [s.seq, s]));
    expect(by[5].inQty).toBe(10_000);
    expect(by[4].inQty).toBe(10_310); // 10,000 ÷ 0.97, up
    expect(by[3].inQty).toBe(2_651); // 10,310 ÷ 4 = 2,578 sheets (up) ÷ 0.98 = 2,631 (up) + 20
    expect(by[2].inQty).toBe(2_651);
    expect(by[1].inQty).toBe(2_801); // + 150 setup
    expect(q.printingSheets).toBe(2_801);
    expect(Number.isInteger(by[3].inQty) && Number.isInteger(by[4].inQty)).toBe(true);
  });

  test('the Job Sheet\'s sheets fewer than the production needs: a problem, named', () => {
    const q = planQuantities(pdfRoute(), { target: 10_000, ups: 4, paperCut: 1, allowance: 'job_sheet', grossSheets: 2_400 });
    expect(q.problems).toEqual(['The Job Sheet\'s 2,400 sheets are fewer than the 2,500 the production needs']);
  });
});

describe('PDF test 02 / Ink', () => {
  test('1,000 sheets, 0.5 m² each, 20 % coverage on one side, 2 g a covered m²: 200 g for that colour', () => {
    const done = inkOfPlates({
      sheets: 1_000, gsm: 2, spotMinimumKg: 0,
      sides: [{ side: 'front', plates: [{ name: 'Cyan', kind: 'process', colour: 'c', coveragePct: 20, inkedSqm: 0.5 * 0.2 }] }],
      inkOf: () => ({ id: 'ink-c', name: 'Cyan' }),
    } as never);
    expect(done.lines).toHaveLength(1);
    expect(done.lines[0].quantity).toBe(0.2); // Kg
  });
});

describe('PDF test 03 / Glue', () => {
  test('10,300 pasting inputs at 0.2 g a piece: 2,060 g; the finished quantity does not stand in for the step input', () => {
    expect(glueGrams(10_300, 0.2)).toBe(2_060);
    expect(glueGrams(10_300, 0.2)).not.toBe(glueGrams(10_000, 0.2));
  });
});

describe('PDF test 04 / Routing', () => {
  test('printing before cutting and cutting before printing: refused before any operation is made', () => {
    const steps = [step(1, 'printing', 'Printing', 'sheet', [2]), step(2, 'die_cut', 'Die-cut', 'convert', [1]), step(3, 'packing', 'Packing', 'pack', [2])];
    expect(stepOrder(steps)).toBeNull();
    expect(routeProblems(steps)).toEqual(['The route goes round in a circle: Printing → Die-cut → Printing']);
  });

  test('a step after one not on the route, after itself, two last steps, sheets after pieces', () => {
    expect(routeProblems([step(1, 'printing', 'Printing', 'sheet', [9])])).toEqual(['step 1 (Printing) comes after step 9, which is not on the route']);
    expect(routeProblems([step(1, 'printing', 'Printing', 'sheet', [1])])).toEqual(['step 1 (Printing) cannot come after itself']);
    expect(routeProblems([step(1, 'printing', 'Printing', 'sheet', []), step(2, 'die_cut', 'Die-cut', 'convert', [1]), step(3, 'coating', 'Coating', 'sheet', [1])]))
      .toEqual(['The route must end in one step (now: Die-cut, Coating)']);
    expect(routeProblems([step(1, 'die_cut', 'Die-cut', 'convert', []), step(2, 'printing', 'Printing', 'sheet', [1])]))
      .toEqual(['Printing takes sheets but comes after Die-cut, which gives pcs']);
  });

  test('yield outside 0–100 %, a part setup loss (PDF page 23 Quantities)', () => {
    expect(routeProblems([step(1, 'printing', 'Printing', 'sheet', [], { yieldPct: 0, setupLoss: 1.5 })])).toEqual([
      'step 1 (Printing): the yield must be above 0 and at most 100 %',
      'step 1 (Printing): the setup loss must be a whole number, 0 or more',
    ]);
    expect(routeProblems(pdfRoute())).toEqual([]);
  });
});

describe('PDF test 05 / Incomplete and exception 12 / Missing rate', () => {
  const board = lineOf({ kind: 'board', stepSeq: 1, itemId: 'paper', itemName: 'Board 300 GSM', quantity: 2_805, unit: 'sheets', how: '' });
  const glue = lineOf({ kind: 'glue', stepSeq: 4, itemId: 'glue', itemName: 'PVA glue', quantity: null, unit: 'Kg', how: '', missing: ['no glue rate on the pasting option'] });

  test('a missing glue rate: the line is Incomplete, named, with no quantity (never 0)', () => {
    expect(glue.status).toBe('incomplete');
    expect(glue.quantity).toBeNull();
    expect(incompleteWords([board, glue])).toEqual(['Glue (PVA glue): no glue rate on the pasting option']);
    expect(calcStatusOf([board, glue])).toBe('incomplete');
  });

  test('no one may enter zero to pass the check: a 0 quantity is Incomplete too; no item is Incomplete', () => {
    expect(lineOf({ kind: 'glue', stepSeq: 4, itemId: 'glue', itemName: 'PVA glue', quantity: 0, unit: 'Kg', how: '' })).toMatchObject({ status: 'incomplete', quantity: null, missing: ['it works out to nothing: check its rate'] });
    expect(lineOf({ kind: 'coating', stepSeq: 2, itemId: null, itemName: null, quantity: 20, unit: 'Kg', how: '' })).toMatchObject({ status: 'incomplete', missing: ['no stock item is set for it'] });
  });

  test('the rate entered: Complete, and approval needs every line Complete and another approver (in house or outside is the floor\'s)', () => {
    const steps = pdfRoute();
    const quantities = planQuantities(steps, { target: 10_000, ups: 4, paperCut: 1, allowance: 'job_sheet', grossSheets: 2_805 });
    const base = { status: 'draft', revision: 1, sheetRevision: 1, steps, quantities, madeBy: 'u1', makerMayApprove: false };
    expect(approvalBlockers({ ...base, lines: [board, glue], userId: 'u1' })).toEqual([
      'Glue (PVA glue): no glue rate on the pasting option',
      'The one who made the plan cannot approve it',
    ]);
    const fixed = lineOf({ kind: 'glue', stepSeq: 4, itemId: 'glue', itemName: 'PVA glue', quantity: 2.06, unit: 'Kg', how: '' });
    const allSet = steps;
    expect(approvalBlockers({ ...base, steps: allSet, lines: [board, fixed], userId: 'u2' })).toEqual([]);
    expect(approvalBlockers({ ...base, steps: allSet, lines: [board, fixed], userId: 'u1', makerMayApprove: true })).toEqual([]);
    expect(approvalBlockers({ ...base, steps: allSet, lines: [board, fixed], userId: 'u2', sheetRevision: 2 })).toEqual(['The Job Sheet was changed (revision 2): make the plan again from it']);
    expect(approvalBlockers({ ...base, status: 'approved', steps: allSet, lines: [board, fixed], userId: 'u2' })).toEqual(['It is approved already']);
  });
});

describe('an older sheet of several products', () => {
  test('gives each product its UPS share of the pieces, up', () => {
    expect(shareOf(2_400, 1, 2)).toBe(1_200);
    expect(shareOf(2_401, 1, 2)).toBe(1_201);
    expect(shareOf(2_400, 2, 2)).toBe(2_400);
    expect(shareOf(2_400, 3, 0)).toBe(2_400);
  });
});
