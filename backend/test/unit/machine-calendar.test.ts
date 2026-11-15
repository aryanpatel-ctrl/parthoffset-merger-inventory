/**
 * The machine calendar's rules (manufacturing F12; ERPNext: capacity planning): working windows from shifts, working
 * days and holidays; a booking's end across shifts; the first free span on a machine
 */
import { describe, expect, test } from 'vitest';
import { fromLocalDateTime } from '../../src/common/local-dates';
import { Calendar, endAfter, firstFree, snap, windowsOf, workingMinutes } from '../../src/modules/manufacturing/domain/machine-calendar';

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
    expect(firstFree(w, booked, at('2026-11-16T08:00'), 90)).toEqual({ from: at('2026-11-16T15:00'), to: at('2026-11-16T16:30') });
    // 60 minutes fits the gap
    expect(firstFree(w, booked, at('2026-11-16T08:00'), 60)).toEqual({ from: at('2026-11-16T12:00'), to: at('2026-11-16T13:00') });
    expect(firstFree([], booked, at('2026-11-16T08:00'), 60)).toBeNull();
  });
});
