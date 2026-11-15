/**
 * A machine's calendar (manufacturing F12; ERPNext: capacity planning on the Workstation's working hours and the Holiday
 * List). Rules only, no database. Instants are epoch milliseconds; local days and times are the plant's.
 *
 * - Working time: the plant's shifts (each "HH:mm"–"HH:mm", one crossing midnight runs into the next day) on its working
 *   days (0 Sunday … 6 Saturday), less its holidays ('YYYY-MM-DD'). No shift at all: the machine works round the clock.
 * - A booking takes its minutes of working time from its start: it may span shifts and days, the gaps between them in it.
 * - A machine runs one Operation Card at a time: a card is booked at the first working moment at or after its earliest
 *   start where its whole span meets no other booking of the machine.
 */
export interface Shift { startsAt: string; endsAt: string }
export interface Calendar {
  shifts: Shift[];
  workingDays: number[];
  holidays: string[];
  /** The instant of a local midnight ('YYYY-MM-DD'), from the plant's time zone */
  midnightOf: (day: string) => number;
}
export interface Window { from: number; to: number }
export interface Booking { from: number; to: number }

const MINUTE = 60_000;
const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};
const addDay = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const weekdayOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/** The working windows that begin on the local days from `fromDay`, `days` of them, in order */
export const windowsOf = (cal: Calendar, fromDay: string, days: number): Window[] => {
  const out: Window[] = [];
  for (let i = -1; i < days; i += 1) {
    const day = addDay(fromDay, i);
    if (!cal.workingDays.includes(weekdayOf(day)) || cal.holidays.includes(day)) continue;
    const midnight = cal.midnightOf(day);
    if (!cal.shifts.length) { out.push({ from: midnight, to: cal.midnightOf(addDay(day, 1)) }); continue; }
    for (const s of cal.shifts) {
      const a = minutesOf(s.startsAt);
      let b = minutesOf(s.endsAt);
      if (b <= a) b += 24 * 60;
      out.push({ from: midnight + a * MINUTE, to: midnight + b * MINUTE });
    }
  }
  // Touching or overlapping shifts are one window
  const sorted = out.sort((x, y) => x.from - y.from);
  const merged: Window[] = [];
  for (const w of sorted) {
    const last = merged[merged.length - 1];
    if (last && w.from <= last.to) last.to = Math.max(last.to, w.to);
    else merged.push({ ...w });
  }
  return merged;
};

/** The first working moment at or after `at` (null: none in the windows) */
export const snap = (windows: Window[], at: number): number | null => {
  for (const w of windows) {
    if (at < w.to) return Math.max(at, w.from);
  }
  return null;
};

/** Where `minutes` of working time from `start` end (null: beyond the windows) */
export const endAfter = (windows: Window[], start: number, minutes: number): number | null => {
  let left = minutes * MINUTE;
  if (left <= 0) return start;
  for (const w of windows) {
    if (w.to <= start) continue;
    const from = Math.max(start, w.from);
    const room = w.to - from;
    if (left <= room) return from + left;
    left -= room;
  }
  return null;
};

/**
 * Where a card of `minutes` is booked on a machine with these `bookings`, no earlier than `earliest`: the first span of
 * working time that meets none of them (null: none within the windows)
 */
export const firstFree = (windows: Window[], bookings: Booking[], earliest: number, minutes: number): Booking | null => {
  const taken = [...bookings].sort((a, b) => a.from - b.from);
  let at = snap(windows, earliest);
  for (let guard = 0; at !== null && guard < 10_000; guard += 1) {
    const end = endAfter(windows, at, minutes);
    if (end === null) return null;
    const clash = taken.find((b) => b.from < end && b.to > (at as number));
    if (!clash) return { from: at, to: end };
    at = snap(windows, clash.to);
  }
  return null;
};

/** Working minutes between two instants (what of the span is working time) */
export const workingMinutes = (windows: Window[], from: number, to: number) =>
  Math.round(windows.reduce((t, w) => t + Math.max(0, Math.min(w.to, to) - Math.max(w.from, from)), 0) / MINUTE);

