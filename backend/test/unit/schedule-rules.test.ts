import { describe, expect, test } from 'vitest';
import { checkOrder, dayWarnings, daysBetween, daysOfStep, ForwardStep, isDay, lastDayOf, machineGroupOf, minutesOf, OrderedStep, planForward } from '../../src/modules/manufacturing/domain/schedule-rules';

const LABEL: Record<string, string> = { sheeting: 'Sheeting', printing: 'Printing', coating: 'Coating', foil: 'Foil', emboss: 'Emboss', die_cut: 'Die-cut', pasting: 'Pasting', stripping: 'Stripping', packing: 'Packing' };
const step = (operation: string, baselineSeq: number, over: Partial<OrderedStep> = {}): OrderedStep => ({ operation, label: LABEL[operation], side: null, passNo: 1, sobId: null, baselineSeq, ...over });
/** The usual carton: every printing, then each side's finishes */
const carton = () => [
  step('sheeting', 1), step('printing', 2, { side: 'front' }), step('printing', 3, { side: 'front', passNo: 2 }), step('printing', 4, { side: 'back' }),
  step('coating', 5, { side: 'front' }), step('foil', 6, { side: 'front' }), step('coating', 7, { side: 'back' }), step('emboss', 8), step('die_cut', 9),
  step('stripping', 10, { sobId: 'a' }), step('pasting', 11, { sobId: 'a' }), step('packing', 12, { sobId: 'a' }),
  step('stripping', 13, { sobId: 'b' }), step('packing', 14, { sobId: 'b' }),
];
const at = (...seqs: number[]) => seqs.map((n) => carton().find((s) => s.baselineSeq === n) as OrderedStep);

describe('the order of a job\'s steps', () => {
  test('the order it was released in is allowed', () => expect(() => checkOrder(carton())).not.toThrow());
  test('the planner\'s choices: front printed and coated before the back, foil before coating, one piece run before the other', () => {
    expect(() => checkOrder(at(1, 2, 3, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14))).not.toThrow();
    expect(() => checkOrder(at(1, 2, 3, 4, 6, 5, 7, 8, 9, 10, 11, 12, 13, 14))).not.toThrow();
    expect(() => checkOrder(at(1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 14, 10, 11, 12))).not.toThrow();
    // Back printed first
    expect(() => checkOrder(at(1, 4, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14))).not.toThrow();
  });
  test('refused: paper not cut first, a finish before its side is printed, a later pass first, emboss before all the printing', () => {
    expect(() => checkOrder(at(2, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14))).toThrow(/Printing \(front\) can't run before Sheeting/);
    expect(() => checkOrder(at(1, 5, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14))).toThrow(/Coating \(front\) can't run before Printing \(front\)/);
    expect(() => checkOrder(at(1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14))).toThrow(/Printing \(front, pass 2\) can't run before Printing \(front\)/);
    expect(() => checkOrder(at(1, 2, 3, 8, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14))).toThrow(/Emboss can't run before Printing \(back\)/);
  });
  test('refused: pieces before the cut, packing before its pieces\' steps', () => {
    expect(() => checkOrder(at(1, 2, 3, 4, 5, 6, 7, 8, 10, 9, 11, 12, 13, 14))).toThrow(/Stripping can't run before Die-cut/);
    expect(() => checkOrder(at(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 11, 13, 14))).toThrow(/Packing can't run before Pasting/);
    expect(() => checkOrder(at(1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 10, 11, 13, 14))).toThrow(/can't run before/);
  });
  test('a routing that finishes before it prints keeps that order free', () => {
    expect(() => checkOrder([step('coating', 1, { side: 'front' }), step('printing', 2, { side: 'front' })])).not.toThrow();
    expect(() => checkOrder([step('printing', 2, { side: 'front' }), step('coating', 1, { side: 'front' })])).not.toThrow();
  });
});

describe('the days', () => {
  const s = (label: string, liveSeq: number, plannedDay: string | null, sobId: string | null = null) => ({ operation: 'printing', label, sobId, liveSeq, plannedDay });
  test('a step before the step it waits for is said; another piece run is not its concern', () => {
    expect(dayWarnings([s('Sheeting', 1, '2026-11-10'), s('Printing', 2, '2026-11-09')])).toEqual(['Printing is planned on 2026-11-09, before Sheeting on 2026-11-10']);
    expect(dayWarnings([s('Sheeting', 1, '2026-11-09'), s('Printing', 2, '2026-11-09')])).toEqual([]);
    expect(dayWarnings([s('Sheeting', 1, null), s('Printing', 2, '2026-11-09')])).toEqual([]);
    expect(dayWarnings([s('Pasting', 1, '2026-11-12', 'a'), s('Pasting', 2, '2026-11-09', 'b')])).toEqual([]);
    expect(dayWarnings([s('Die-cut', 1, '2026-11-12'), s('Pasting', 2, '2026-11-09', 'b')])).toHaveLength(1);
  });
  test('a real day, the days between, the minutes', () => {
    expect([isDay('2026-11-30'), isDay('2026-02-30'), isDay('2026-11-3'), isDay(null), isDay(20261130)]).toEqual([true, false, false, false, false]);
    expect(daysBetween('2026-11-29', '2026-12-01')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    expect(minutesOf({ setupMinutes: '30.00', runMinutes: 45.5 })).toBe(76);
    expect(minutesOf({ setupMinutes: null, runMinutes: null })).toBe(0);
  });
});

describe('where a machine sits on the board', () => {
  const group = (operationKinds: string[], outside = false) => machineGroupOf({ operationKinds, outside }).group;
  test('in the order of the work; a job worker\'s after the plant\'s own; a machine with no operations last of those', () => {
    expect([group(['sheeting']), group(['printing']), group(['coating', 'lamination']), group(['die_cut']), group(['stripping', 'pasting']), group(['packing']), group([])])
      .toEqual(['Cutting', 'Printing', 'Sheet finishing', 'Die-cutting', 'Finishing', 'Packing', 'Other']);
    expect(group(['lamination'], true)).toBe('Job workers');
    expect(machineGroupOf({ operationKinds: ['printing'], outside: false }).rank).toBeLessThan(machineGroupOf({ operationKinds: ['packing'], outside: false }).rank);
    expect(machineGroupOf({ operationKinds: [], outside: false }).rank).toBeLessThan(machineGroupOf({ operationKinds: ['printing'], outside: true }).rank);
  });
});

describe('a long step over several days', () => {
  test('what a day does not hold runs on; a machine with no hours takes it all; nothing is lost', () => {
    expect(daysOfStep('2026-11-30', 1200, 480)).toEqual([{ day: '2026-11-30', minutes: 480 }, { day: '2026-12-01', minutes: 480 }, { day: '2026-12-02', minutes: 240 }]);
    expect(daysOfStep('2026-11-30', 480, 480)).toHaveLength(1);
    expect(daysOfStep('2026-11-30', 1200, null)).toEqual([{ day: '2026-11-30', minutes: 1200 }]);
    expect(daysOfStep('2026-11-30', 1200, 0)).toEqual([{ day: '2026-11-30', minutes: 1200 }]);
    expect(daysOfStep('2026-11-30', 0, 480)).toEqual([{ day: '2026-11-30', minutes: 0 }]);
    expect(lastDayOf('2026-11-30', 1200, 480)).toBe('2026-12-02');
    const split = daysOfStep('2026-11-30', 1234, 77);
    expect(split.reduce((t, p) => t + p.minutes, 0)).toBe(1234);
  });
  test('a step waits for the end of the one before, not its start', () => {
    const s = (label: string, liveSeq: number, plannedDay: string, endDay: string) => ({ operation: 'printing', label, sobId: null, liveSeq, plannedDay, endDay });
    expect(dayWarnings([s('Printing', 1, '2026-11-09', '2026-11-11'), s('Die-cut', 2, '2026-11-10', '2026-11-10')])).toEqual(['Die-cut is planned on 2026-11-10, before Printing ends on 2026-11-11']);
    expect(dayWarnings([s('Printing', 1, '2026-11-09', '2026-11-11'), s('Die-cut', 2, '2026-11-11', '2026-11-11')])).toEqual([]);
  });
});

describe('planned forward from a day', () => {
  const step = (id: string, minutes: number, over: Partial<ForwardStep> = {}): ForwardStep => ({ id, sobId: null, machineId: id, minutes, plannedDay: null, open: true, ...over });
  const days = (c: Map<string, string>) => Object.fromEntries(c);
  const plan = (steps: ForwardStep[], load: [string, number][] = [], hours: number | null = 480) => planForward(steps, { from: '2026-11-09', capacityOf: () => hours, load: new Map(load) });

  test('each after the one before, the next may start the day it ends', () => {
    expect(days(plan([step('a', 100), step('b', 100)]))).toEqual({ a: '2026-11-09', b: '2026-11-09' });
    expect(days(plan([step('a', 1000), step('b', 100)]))).toEqual({ a: '2026-11-09', b: '2026-11-11' });
  });
  test('a machine full that day: the first day it has room; no hours set: not limited', () => {
    expect(days(plan([step('a', 100)], [['a|2026-11-09', 400]]))).toEqual({ a: '2026-11-10' });
    expect(days(plan([step('a', 100)], [['a|2026-11-09', 300]]))).toEqual({ a: '2026-11-09' });
    expect(days(plan([step('a', 100)], [['a|2026-11-09', 900]], null))).toEqual({ a: '2026-11-09' });
  });
  test('two steps of the job on one machine take the room in turn', () => {
    expect(days(plan([step('a', 300, { machineId: 'm' }), step('b', 300, { machineId: 'm' })]))).toEqual({ a: '2026-11-09', b: '2026-11-10' });
  });
  test('a day already chosen stays and the next waits for it; a started step gets no day', () => {
    expect(days(plan([step('a', 100, { plannedDay: '2026-11-20' }), step('b', 100)]))).toEqual({ b: '2026-11-20' });
    expect(days(plan([step('a', 100, { open: false }), step('b', 100)]))).toEqual({ b: '2026-11-09' });
  });
  test('the pieces of one order wait for the sheet and their own steps, not another order\'s', () => {
    const out = plan([step('sheet', 1000), step('p1', 1000, { sobId: 'x' }), step('p2', 100, { sobId: 'y' }), step('pack1', 100, { sobId: 'x' })]);
    expect(days(out)).toEqual({ sheet: '2026-11-09', p1: '2026-11-11', p2: '2026-11-11', pack1: '2026-11-13' });
  });
  test('nothing fits in reach: the first day it could start, never lost', () => {
    const full: [string, number][] = Array.from({ length: 130 }, (_, i) => [`a|${new Date(Date.UTC(2026, 10, 9 + i)).toISOString().slice(0, 10)}`, 480]);
    expect(days(plan([step('a', 100)], full))).toEqual({ a: '2026-11-09' });
  });
});

