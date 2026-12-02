/** Standard values per operation and the manufacturing baseline (no database): which figure an operation takes, the starting values valid */
import { describe, expect, test } from 'vitest';
import { REASON_KIND_LIST, reasonCodeOf, shiftTimesOf } from '../../src/modules/masters/domain/floor';
import { FIXED_REASON_KINDS } from '../../src/modules/masters/domain/fixed-reasons';
import { BUILT_IN_CATALOGUE, OPERATION_KIND_LIST, routingStepsOf } from '../../src/modules/masters/domain/operations';
import {
  BASELINE_REASONS, BASELINE_SHIFTS, ESTIMATED_STANDARDS, LISTED_REASONS, resolveFigures, standardFiguresOf, standardRoutingSteps, StandardRow,
} from '../../src/modules/masters/domain/standard-values';

const row = (over: Partial<StandardRow>): StandardRow => ({ operation: 'printing', plantId: null, source: 'factory', speedPerHour: null, makeReadyMinutes: null, makeReadyWaste: null, runningWastePct: null, ...over });

describe('the figure an operation takes', () => {
  test('the machine\'s own, else its plant\'s standard, else every plant\'s; each figure on its own; an estimate is listed', () => {
    const standards = [
      row({ speedPerHour: 7000, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1, source: 'estimate' }),
      row({ plantId: 'vapi', makeReadyWaste: 40, source: 'factory' }),
      row({ operation: 'coating', speedPerHour: 4000, source: 'estimate' }),
    ];
    // Ahmedabad's press gives its speed only: the rest are every plant's estimates
    expect(resolveFigures('printing', { speedPerHour: 9000, makeReadyMinutes: null, makeReadyWaste: null, runningWastePct: null }, 'ahd', standards)).toEqual({
      speedPerHour: 9000, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1,
      from: { speedPerHour: 'machine', makeReadyMinutes: 'standard', makeReadyWaste: 'standard', runningWastePct: 'standard' },
      estimates: ['makeReadyMinutes', 'makeReadyWaste', 'runningWastePct'],
    });
    // Vapi's own waste (the factory's) over every plant's estimate; no machine at all
    const vapi = resolveFigures('printing', null, 'vapi', standards);
    expect([vapi.makeReadyWaste, vapi.from.makeReadyWaste, vapi.estimates]).toEqual([40, 'plant standard', ['speedPerHour', 'makeReadyMinutes', 'runningWastePct']]);
    // An operation with no standard and no machine figure: nothing, nothing estimated
    expect(resolveFigures('foil', null, 'ahd', standards)).toMatchObject({ speedPerHour: null, makeReadyWaste: null, from: {}, estimates: [] });
    // A zero is a figure (no waste at sheeting), not a blank
    expect(resolveFigures('printing', { speedPerHour: null, makeReadyMinutes: null, makeReadyWaste: 0, runningWastePct: 0 }, 'ahd', standards).estimates).toEqual(['speedPerHour', 'makeReadyMinutes']);
  });
});

describe('the starting values', () => {
  test('an estimate for every operation, each within its figure\'s rules', () => {
    expect(Object.keys(ESTIMATED_STANDARDS).sort()).toEqual([...OPERATION_KIND_LIST].sort());
    for (const k of OPERATION_KIND_LIST) expect(standardFiguresOf(ESTIMATED_STANDARDS[k])).toEqual(ESTIMATED_STANDARDS[k]);
  });

  test('the standard routing: every operation in the floor\'s order, packing always, the job workers\' operations may run outside; the one machine of an operation its default', () => {
    const steps = standardRoutingSteps([
      { id: 'press', operationKinds: ['printing'], outside: false },
      { id: 'lam', operationKinds: ['lamination'], outside: false }, { id: 'lamOut', operationKinds: ['lamination'], outside: true },
      { id: 'foilOut', operationKinds: ['foil'], outside: true },
      { id: 'cutA', operationKinds: ['sheeting', 'guillotine'], outside: false }, { id: 'cutB', operationKinds: ['sheeting', 'guillotine'], outside: false },
      // A job worker's printing (not an operation that goes outside): never the default
      { id: 'printOut', operationKinds: ['printing', 'coating'], outside: true },
    ], BUILT_IN_CATALOGUE);
    // The routing's own rules accept it
    expect(routingStepsOf(steps, BUILT_IN_CATALOGUE).map((s) => s.operation)).toEqual(OPERATION_KIND_LIST);
    const of = (op: string) => steps.find((s) => s.operation === op);
    expect(steps.filter((s) => s.required).map((s) => s.operation)).toEqual(['packing']);
    expect(steps.filter((s) => s.mayRunOutside).map((s) => s.operation)).toEqual(['lamination', 'foil', 'die_cut', 'die_cut_emboss']);
    // Printing: the one inside press; lamination: the inside one over the job worker's; foil: only the job worker's;
    // sheeting: two cutters, so none (the planner asks); coating: only a job worker's printing machine, never outside
    expect([of('printing')?.workCentreId, of('lamination')?.workCentreId, of('foil')?.workCentreId, of('sheeting')?.workCentreId, of('coating')?.workCentreId])
      .toEqual(['press', 'lam', 'foilOut', null, null]);
  });

  test('the reasons: valid codes, once per kind, an Other needing a note in every kind; the shifts valid, the night one past midnight', () => {
    for (const r of BASELINE_REASONS) expect(reasonCodeOf(r.code)).toBe(r.code);
    const keys = BASELINE_REASONS.map((r) => `${r.kind} ${r.code}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const kind of new Set(BASELINE_REASONS.map((r) => r.kind))) expect(BASELINE_REASONS.find((r) => r.kind === kind && r.code === 'OTHER')?.needsNote).toBe(true);
    // The lists that were in the code (owner 2026-11-21): valid codes once per kind, every kind but grn_reject's (its own
    // ten) listed, each with an Other; a note needed where the code asked for one (a stock adjustment's and a GRN
    // difference's Other never did)
    for (const r of LISTED_REASONS) expect(reasonCodeOf(r.code)).toBe(r.code);
    const listed = LISTED_REASONS.map((r) => `${r.kind} ${r.code}`);
    expect(new Set(listed).size).toBe(listed.length);
    // The kinds that are a list of values, not reasons (an employee's role, a mode of transport): no Other that asks a
    // note, each starting with the list the code had (payment terms are Master › Payment Terms since 0216)
    // (a machine's plate type and an offset die's type too, 0215)
    const valueLists = ['floor_role', 'transport_mode', 'plate_type', 'die_type'];
    expect(valueLists.map((k) => LISTED_REASONS.filter((r) => r.kind === k).map((r) => r.code.toLowerCase()))).toEqual([
      ['operator', 'assistant', 'helper', 'supervisor'], ['road', 'rail', 'air', 'sea', 'courier', 'other'], ['ctp', 'ps'], ['flat', 'rotary'],
    ]);
    expect(LISTED_REASONS.filter((r) => (r.kind as string) === 'payment_term')).toEqual([]);
    expect(LISTED_REASONS.filter((r) => valueLists.includes(r.kind) && r.needsNote)).toEqual([]);
    // The platform's steps (the return lists, audit 2026-11-30): exactly their codes, no note, in the code's order
    for (const [kind, fixed] of Object.entries(FIXED_REASON_KINDS)) {
      expect([kind, LISTED_REASONS.filter((r) => r.kind === kind).map((r) => r.code.toLowerCase())]).toEqual([kind, [...fixed.codes]]);
      expect(LISTED_REASONS.filter((r) => r.kind === kind && r.needsNote)).toEqual([]);
    }
    for (const kind of REASON_KIND_LIST.filter((k) => !BASELINE_REASONS.some((r) => r.kind === k) && k !== 'grn_reject' && !valueLists.includes(k) && !(k in FIXED_REASON_KINDS))) {
      expect([kind, LISTED_REASONS.find((r) => r.kind === kind && r.code === 'OTHER')?.needsNote]).toEqual([kind, !['stock_adjustment', 'grn_variance'].includes(kind)]);
    }
    expect(BASELINE_SHIFTS.map((s) => shiftTimesOf(s.startsAt, s.endsAt))).toMatchObject([{ startsAt: '08:00', endsAt: '20:00' }, { startsAt: '20:00', endsAt: '08:00' }]);
  });
});
