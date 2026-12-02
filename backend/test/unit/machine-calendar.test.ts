/**
 * The machine calendar's rules (manufacturing F12; ERPNext: capacity planning): working windows from shifts, working
 * days and holidays; a booking's end across shifts; the first free span on a machine
 */
import { describe, expect, test } from 'vitest';
import { fromLocalDateTime } from '../../src/common/local-dates';
import { Calendar, endAfter, firstFree, lanesOf, slotsOf, snap, windowsOf, workingMinutes } from '../../src/modules/manufacturing/domain/machine-calendar';

const TZ = 'Asia/Kolkata';
const at = (local: string) => (fromLocalDateTime(local, TZ) as Date).getTime();
const cal = (over: Partial<Calendar> = {}): Calendar => ({
  shifts: [{ startsAt: '08:00', endsAt: '16:00' }, { startsAt: '16:00', endsAt: '00:00' }],
  workingDays: [1, 2, 3, 4, 5, 6], holidays: [],
  midnightOf: (day) => at(`${day}T00:00`),
  ...over,
});

describe('the machine calendar', () => {
  // 2026-11-16 is a Monday; 2026-11-22 a Sunday
  test('windows: touching shifts are one window; Sunday and a holiday have none; no shift is round the clock', () => {
    const w = windowsOf(cal(), '2026-11-16', 7);
    expect(w.filter((x) => x.from >= at('2026-11-16T00:00')).map((x) => [x.from, x.to])).toEqual(
      ['16', '17', '18', '19', '20', '21'].map((d) => [at(`2026-11-${d}T08:00`), at(`2026-11-${Number(d) + 1}T00:00`)]));
    expect(windowsOf(cal({ holidays: ['2026-11-17'] }), '2026-11-16', 3).some((x) => x.from === at('2026-11-17T08:00'))).toBe(false);
    expect(windowsOf(cal({ shifts: [] }), '2026-11-16', 1).find((x) => x.from === at('2026-11-16T00:00'))?.to).toBe(at('2026-11-17T00:00'));
    // A night shift runs into the next day
    expect(windowsOf(cal({ shifts: [{ startsAt: '22:00', endsAt: '06:00' }] }), '2026-11-16', 1).find((x) => x.from === at('2026-11-16T22:00'))?.to).toBe(at('2026-11-17T06:00'));
  });

  test('a booking takes working time: before a shift it starts at the shift; it runs over the night into the next day', () => {
    const w = windowsOf(cal(), '2026-11-16', 14);
    expect(snap(w, at('2026-11-16T05:00'))).toBe(at('2026-11-16T08:00'));
    expect(endAfter(w, at('2026-11-16T22:00'), 180)).toBe(at('2026-11-17T09:00'));
    // Saturday night into Monday morning (Sunday off)
    expect(endAfter(w, at('2026-11-21T23:00'), 120)).toBe(at('2026-11-23T09:00'));
    expect(workingMinutes(w, at('2026-11-16T22:00'), at('2026-11-17T09:00'))).toBe(180);
  });

  test('one card at a time: the first free span after what is booked', () => {
    const w = windowsOf(cal(), '2026-11-16', 14);
    const booked = [{ from: at('2026-11-16T08:00'), to: at('2026-11-16T12:00') }, { from: at('2026-11-16T13:00'), to: at('2026-11-16T15:00') }];
    // 90 minutes: not in the hour between them, after the second
    expect(firstFree(w, booked, at('2026-11-16T08:00'), 90)).toMatchObject({ from: at('2026-11-16T15:00'), to: at('2026-11-16T16:30') });
    // 60 minutes fits the gap
    expect(firstFree(w, booked, at('2026-11-16T08:00'), 60)).toMatchObject({ from: at('2026-11-16T12:00'), to: at('2026-11-16T13:00') });
    expect(firstFree([], booked, at('2026-11-16T08:00'), 60)).toBeNull();
  });

  // Production Planning Phase 1 (ERPNext: Job Card Scheduled Time, Workstation Job Capacity, Time Between Operations)
  test('Scheduled Time: a booking is cut into its working slots; the lunch break and the night are left out', () => {
    const w = windowsOf(cal({ shifts: [{ startsAt: '09:00', endsAt: '13:00' }, { startsAt: '14:00', endsAt: '18:00' }] }), '2026-11-16', 7);
    // 600 minutes from Monday 09:00: 09-13, 14-18, Tuesday 09-11
    expect(slotsOf(w, at('2026-11-16T09:00'), 600)?.map((x) => [x.from, x.to, x.minutes])).toEqual([
      [at('2026-11-16T09:00'), at('2026-11-16T13:00'), 240], [at('2026-11-16T14:00'), at('2026-11-16T18:00'), 240], [at('2026-11-17T09:00'), at('2026-11-17T11:00'), 120]]);
    // No 0-minute slot when it starts at a slot's end (ERPNext bug: a 0-minute row)
    expect(firstFree(w, [], at('2026-11-16T13:00'), 60)).toMatchObject({ from: at('2026-11-16T14:00'), to: at('2026-11-16T15:00') });
    // Not enough working time within the windows: null (no free slot)
    expect(slotsOf(windowsOf(cal(), '2026-11-16', 1), at('2026-11-16T08:00'), 100_000)).toBeNull();
  });

  test('Job Capacity: two jobs side by side on a capacity 2 machine, the third waits; each in its own lane', () => {
    const w = windowsOf(cal(), '2026-11-16', 7);
    const one = { from: at('2026-11-16T08:00'), to: at('2026-11-16T10:00') };
    expect(firstFree(w, [one], at('2026-11-16T08:00'), 60, { capacity: 2 })).toMatchObject({ from: at('2026-11-16T08:00') });
    const two = { from: at('2026-11-16T08:00'), to: at('2026-11-16T09:00') };
    // Full at 08:00: the next try is when the first of them ends (09:00)
    expect(firstFree(w, [one, two], at('2026-11-16T08:00'), 60, { capacity: 2 })).toMatchObject({ from: at('2026-11-16T09:00') });
    expect(firstFree(w, [one, two], at('2026-11-16T08:00'), 60, { capacity: 1 })).toMatchObject({ from: at('2026-11-16T10:00') });
    const lanes = lanesOf([{ id: 'a', ...one }, { id: 'b', ...two }, { id: 'c', from: at('2026-11-16T09:00'), to: at('2026-11-16T09:30') }]);
    expect([lanes.get('a'), lanes.get('b'), lanes.get('c')]).toEqual([0, 1, 1]);
  });

  test('Time Between Operations between two jobs on one machine: after a clash the next try is its end plus the gap; 0 is 0', () => {
    const w = windowsOf(cal(), '2026-11-16', 7);
    const busy = [{ from: at('2026-11-16T08:00'), to: at('2026-11-16T10:00') }];
    expect(firstFree(w, busy, at('2026-11-16T08:00'), 60, { gap: 15 * 60_000 })).toMatchObject({ from: at('2026-11-16T10:15') });
    expect(firstFree(w, busy, at('2026-11-16T08:00'), 60, { gap: 0 })).toMatchObject({ from: at('2026-11-16T10:00') });
  });

  test('holidays: a holiday is skipped and the day after is checked for clashes again (ERPNext double-booked here)', () => {
    const w = windowsOf(cal({ holidays: ['2026-11-17'] }), '2026-11-16', 7);
    const wed = [{ from: at('2026-11-18T08:00'), to: at('2026-11-18T09:00') }];
    // Asked on the holiday: Wednesday 08:00 is taken, so 09:00
    expect(firstFree(w, wed, at('2026-11-17T08:00'), 60)).toMatchObject({ from: at('2026-11-18T09:00') });
  });
});
