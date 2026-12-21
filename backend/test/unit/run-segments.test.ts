import { describe, expect, test } from 'vitest';
import { runParts } from '../../src/modules/manufacturing/domain/run-segments';

const TZ = 'Asia/Kolkata';
const SHIFTS = [{ id: 'day', startsAt: '08:00:00', endsAt: '20:00:00' }, { id: 'night', startsAt: '20:00:00', endsAt: '08:00:00' }];
const ist = (s: string) => new Date(`${s}:00+05:30`);
const view = (parts: ReturnType<typeof runParts>) => parts.map((p) => [p.date, p.shiftId, p.minutes]);

describe('a card\'s run split by date and shift (owner 2026-12-03)', () => {
  test('started 2 Dec 15:05, completed 3 Dec 14:30: 2 Dec Day 4 h 55, 2 Dec Night 4 h, 3 Dec Night 8 h, 3 Dec Day 6 h 30', () => {
    const parts = runParts([{ from: ist('2026-12-02T15:05'), to: ist('2026-12-03T14:30') }], SHIFTS, TZ);
    expect(view(parts)).toEqual([['2026-12-02', 'day', 295], ['2026-12-02', 'night', 240], ['2026-12-03', 'night', 480], ['2026-12-03', 'day', 390]]);
    expect(parts.map((p) => [p.from.toISOString(), p.to.toISOString()])).toEqual([
      [ist('2026-12-02T15:05').toISOString(), ist('2026-12-02T20:00').toISOString()],
      [ist('2026-12-02T20:00').toISOString(), ist('2026-12-03T00:00').toISOString()],
      [ist('2026-12-03T00:00').toISOString(), ist('2026-12-03T08:00').toISOString()],
      [ist('2026-12-03T08:00').toISOString(), ist('2026-12-03T14:30').toISOString()],
    ]);
    expect(parts.reduce((t, p) => t + p.minutes, 0)).toBe(1405);
  });

  test('the owner\'s example: Night 22-06, Morning 06-14, Evening 14-22; 2 Dec 22:00 to 3 Dec 17:00 is 2 + 6 + 8 + 3 hours', () => {
    const three = [{ id: 'night', startsAt: '22:00:00', endsAt: '06:00:00' }, { id: 'morning', startsAt: '06:00:00', endsAt: '14:00:00' }, { id: 'evening', startsAt: '14:00:00', endsAt: '22:00:00' }];
    const parts = runParts([{ from: ist('2026-12-02T22:00'), to: ist('2026-12-03T17:00') }], three, TZ);
    expect(view(parts)).toEqual([['2026-12-02', 'night', 120], ['2026-12-03', 'night', 360], ['2026-12-03', 'morning', 480], ['2026-12-03', 'evening', 180]]);
  });

  test('a handover to another operator mid-shift: a part of its own for each', () => {
    const parts = runParts([
      { from: ist('2026-12-03T09:00'), to: ist('2026-12-03T11:00'), operatorId: 'ramesh' },
      { from: ist('2026-12-03T11:00'), to: ist('2026-12-03T13:00'), operatorId: 'suresh' },
    ], SHIFTS, TZ);
    expect(parts.map((p) => [p.date, p.shiftId, p.minutes, p.operatorId])).toEqual([['2026-12-03', 'day', 120, 'ramesh'], ['2026-12-03', 'day', 120, 'suresh']]);
  });

  test('within one shift: one part; two runs of one shift (a pause between) are one part with their minutes summed', () => {
    expect(view(runParts([{ from: ist('2026-12-03T09:00'), to: ist('2026-12-03T11:30') }], SHIFTS, TZ))).toEqual([['2026-12-03', 'day', 150]]);
    const two = runParts([{ from: ist('2026-12-03T09:00'), to: ist('2026-12-03T10:00') }, { from: ist('2026-12-03T10:30'), to: ist('2026-12-03T11:00') }], SHIFTS, TZ);
    expect(view(two)).toEqual([['2026-12-03', 'day', 90]]);
    // Its runs counted (owner 2026-12-04: "09:01 → 11:13 (6 min)" said as 3 runs, paused in between); one run cut at a shift change is still one
    expect([two[0].runs, runParts([{ from: ist('2026-12-03T09:00'), to: ist('2026-12-03T11:30') }], SHIFTS, TZ)[0].runs]).toEqual([2, 1]);
    expect(runParts([{ from: ist('2026-12-03T18:00'), to: ist('2026-12-03T21:00') }], SHIFTS, TZ).map((p) => p.runs)).toEqual([1, 1]);
  });

  test('a night run after midnight is its calendar date\'s', () => {
    expect(view(runParts([{ from: ist('2026-12-03T02:00'), to: ist('2026-12-03T09:00') }], SHIFTS, TZ))).toEqual([['2026-12-03', 'night', 360], ['2026-12-03', 'day', 60]]);
  });

  test('no shifts set up: cut at midnight', () => {
    expect(view(runParts([{ from: ist('2026-12-02T22:00'), to: ist('2026-12-03T03:00') }], [], TZ))).toEqual([['2026-12-02', null, 120], ['2026-12-03', null, 180]]);
  });

  test('a gap between shifts is its own part with no shift', () => {
    const shifts = [{ id: 'a', startsAt: '09:00:00', endsAt: '17:00:00' }];
    expect(view(runParts([{ from: ist('2026-12-03T16:00'), to: ist('2026-12-03T18:00') }], shifts, TZ))).toEqual([['2026-12-03', 'a', 60], ['2026-12-03', null, 60]]);
  });
});
