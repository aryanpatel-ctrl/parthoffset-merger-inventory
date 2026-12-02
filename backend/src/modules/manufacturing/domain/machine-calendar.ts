/**
 * A machine's calendar (manufacturing F12; ERPNext: capacity planning on the Workstation's working hours and the Holiday
 * List). Rules only, no database. Instants are epoch milliseconds; local days and times are the plant's.
 *
 * - Working time: the plant's shifts (each "HH:mm"–"HH:mm", one crossing midnight runs into the next day) on its working
 *   days (0 Sunday … 6 Saturday), less its holidays ('YYYY-MM-DD'). No shift at all: the machine works round the clock.
 * - A booking takes its minutes of working time from its start: it may span shifts and days, the gaps between them in it.
 * - A booking's Scheduled Time is its slots: one per working window it takes (ERPNext: Job Card Scheduled Time), so a
 *   break, a night or a holiday between them is not in it.
 * - A machine runs as many cards side by side as its Job Capacity (ERPNext: Workstation › Job Capacity, 1 by default):
 *   a card is booked at the first working moment at or after its earliest start where, all along its slots, fewer cards
 *   than the capacity are booked at once. When it meets a full machine, the next try is when the first of those
 *   bookings ends plus the Time Between Operations (ERPNext: clash end + mins_between_operations), 0 being 0.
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
/** A booking found: from its first slot's start to its last slot's end, and its slots */
export interface Slot { from: number; to: number; minutes: number }
export interface Found { from: number; to: number; slots: Slot[] }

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
 * The working slots `minutes` take from `start` (ERPNext: Job Card Scheduled Time, one row per working slot): one per
 * window, in order; null when they go beyond the windows
 */
export const slotsOf = (windows: Window[], start: number, minutes: number): Slot[] | null => {
  let left = Math.max(0, minutes) * MINUTE;
  const out: Slot[] = [];
  if (left <= 0) return out;
  for (const w of windows) {
    if (w.to <= start) continue;
    const from = Math.max(start, w.from);
    const to = Math.min(w.to, from + left);
    if (to > from) out.push({ from, to, minutes: Math.round(((to - from) / MINUTE) * 100) / 100 });
    left -= to - from;
    if (left <= 0) return out;
  }
  return null;
};

const meets = (b: Booking, from: number, to: number) => b.from < to && b.to > from;

/**
 * The most bookings at one moment within [from, to) (ERPNext: has_overlap's lanes): each booking a card's own piece of
 * time, a card's pieces never overlapping one another
 */
export const peakIn = (bookings: Booking[], from: number, to: number) => {
  const inside = bookings.filter((b) => meets(b, from, to));
  if (inside.length < 2) return inside.length;
  let peak = 0;
  for (const p of [from, ...inside.map((b) => b.from).filter((x) => x > from && x < to)]) {
    peak = Math.max(peak, inside.filter((b) => b.from <= p && b.to > p).length);
  }
  return peak;
};

/**
 * Where a card of `minutes` is booked on a machine with these `bookings`, no earlier than `earliest`: the first working
 * slots along which fewer than `capacity` bookings run at once (null: none within the windows). Meeting a full machine,
 * the next try is when the first of the bookings it met ends, plus `gap` milliseconds (ERPNext: the clash's end plus
 * the Time Between Operations)
 */
export const firstFree = (windows: Window[], bookings: Booking[], earliest: number, minutes: number, opts: { capacity?: number; gap?: number } = {}): Found | null => {
  const capacity = Math.max(1, Math.floor(opts.capacity ?? 1));
  const gap = Math.max(0, opts.gap ?? 0);
  let at = snap(windows, earliest);
  for (let guard = 0; at !== null && guard < 10_000; guard += 1) {
    const slots = slotsOf(windows, at, minutes);
    if (!slots) return null;
    if (!slots.length) return { from: at, to: at, slots };
    let met: Booking[] | null = null;
    for (const s of slots) {
      const near = bookings.filter((b) => meets(b, s.from, s.to));
      if (near.length >= capacity && peakIn(near, s.from, s.to) >= capacity) { met = near; break; }
    }
    if (!met) return { from: slots[0].from, to: slots[slots.length - 1].to, slots };
    const freed = Math.min(...met.map((b) => b.to));
    at = snap(windows, Math.max(freed + gap, (at as number) + 1));
  }
  return null;
};

/**
 * Each booking's lane on a machine of `capacity` (ERPNext: has_overlap puts each log in the first lane whose last end is
 * before it): 0 … capacity − 1 in order of start, a card's pieces in its one lane; beyond the capacity (booked by hand
 * over a full machine) the next lane all the same
 */
export const lanesOf = <T extends { id: string; from: number; to: number }>(bookings: T[]): Map<string, number> => {
  const spans = new Map<string, { from: number; to: number; pieces: T[] }>();
  for (const b of bookings) {
    const s = spans.get(b.id);
    if (s) { s.from = Math.min(s.from, b.from); s.to = Math.max(s.to, b.to); s.pieces.push(b); } else spans.set(b.id, { from: b.from, to: b.to, pieces: [b] });
  }
  const laneEnds: { pieces: Booking[] }[] = [];
  const out = new Map<string, number>();
  for (const [id, s] of [...spans.entries()].sort((a, b) => a[1].from - b[1].from || a[0].localeCompare(b[0]))) {
    let lane = laneEnds.findIndex((l) => !l.pieces.some((p) => s.pieces.some((q) => meets(p, q.from, q.to))));
    if (lane < 0) { laneEnds.push({ pieces: [] }); lane = laneEnds.length - 1; }
    laneEnds[lane].pieces.push(...s.pieces);
    out.set(id, lane);
  }
  return out;
};

/** A card's pieces of time as one set: its overlapping or touching pieces joined (a card counts once at any moment) */
export const unionOf = (pieces: Booking[]): Booking[] => {
  const sorted = [...pieces].filter((p) => p.to > p.from).sort((a, b) => a.from - b.from);
  const out: Booking[] = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
    else out.push({ ...p });
  }
  return out;
};

/** Working minutes between two instants (what of the span is working time) */
export const workingMinutes = (windows: Window[], from: number, to: number) =>
  Math.round(windows.reduce((t, w) => t + Math.max(0, Math.min(w.to, to) - Math.max(w.from, from)), 0) / MINUTE);

