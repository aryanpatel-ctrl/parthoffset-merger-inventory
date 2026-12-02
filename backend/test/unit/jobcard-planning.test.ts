/**
 * Job Card and Production Planning rules fixed after the 2026-11-23 audit (pure, no database): a typed material keeps
 * the process chosen for it through the calculation, named as the factory names its processes; the one rule that says
 * which process a material line goes to (materialStepOf)
 */
import { describe, expect, test } from 'vitest';
import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
import { calculateJob, CalcInput } from '../../src/modules/production/domain/job-calculation';
import { materialStepOf } from '../../src/modules/production/domain/plan-steps';

const input = (over: Partial<CalcInput> = {}): CalcInput => ({
  paper: { itemId: 'paper', name: 'FBB 350 GSM' }, paperSheets: 300, printingSheets: 330, kinds: BUILT_IN_CATALOGUE,
  rows: [{ rowId: 'r1', sobId: 's1', orderNumber: 'OR-1', productName: 'Box', ups: 4, productionQty: 1000, piecesPerPack: null, separatedWidthIn: null, separatedLengthIn: null }],
  steps: [{ operation: 'printing', sobId: null, plannedIn: 330 }, { operation: 'pasting', sobId: 's1', plannedIn: 1000 }, { operation: 'packing', sobId: 's1', plannedIn: 1000 }],
  entered: [],
  ink: [{ itemId: 'black', itemName: 'Black Ink', quantity: 0.11, for: ['Black'] }],
  ...over,
});

describe('a typed material keeps its process (audit JOBCARD-PLANNING-14)', () => {
  test('the process chosen for a typed line is on its calculation line, with its label; none chosen stays none', () => {
    const d = calculateJob(input({ entered: [
      { itemId: 'strap', itemName: 'Strapping', quantity: 3, uom: 'Nos', remark: null, operation: 'packing' },
      { itemId: 'glue', itemName: 'Glue', quantity: 2, uom: 'Kg', remark: null },
    ] }));
    expect(d.lines.filter((l) => l.method === 'entered').map((l) => [l.itemId, l.operation, l.operationLabel])).toEqual([['strap', 'packing', 'Packing'], ['glue', null, null]]);
  });

  test('the paper and inks are named by the tenant\'s catalogue (a renamed printing is said as renamed)', () => {
    const renamed = Object.assign(Object.create(BUILT_IN_CATALOGUE), { label: (code: string) => (code === 'printing' ? 'Offset printing' : BUILT_IN_CATALOGUE.label(code)) }) as typeof BUILT_IN_CATALOGUE;
    const d = calculateJob(input({ kinds: renamed }));
    expect(d.lines.filter((l) => l.operation === 'printing').map((l) => l.operationLabel)).toEqual(['Offset printing', 'Offset printing']);
  });
});

describe('which process a material line goes to: one rule for readiness, the plan page and the material box (audit JOBCARD-PLANNING-18)', () => {
  const ops = ['printing', 'lamination', 'pasting', 'packing'] as const;
  test('chosen and on the job: that one; else the first that takes its type, a typed one skipping printing\'s calculated inks', () => {
    expect(materialStepOf({ itemType: 'other', operation: 'packing', from: 'entered' }, [...ops], BUILT_IN_CATALOGUE)).toBe('packing');
    expect(materialStepOf({ itemType: 'paper', operation: null, from: 'calculated' }, [...ops], BUILT_IN_CATALOGUE)).toBe('printing');
    expect(materialStepOf({ itemType: 'ink', operation: null, from: 'calculated' }, [...ops], BUILT_IN_CATALOGUE)).toBe('printing');
    expect(materialStepOf({ itemType: 'ink', operation: null, from: 'entered' }, [...ops], BUILT_IN_CATALOGUE)).not.toBe('printing');
  });
});
