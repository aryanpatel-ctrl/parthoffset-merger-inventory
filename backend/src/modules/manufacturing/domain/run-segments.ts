import { addDays, fromLocalDateTime, toLocalDateTime } from '../../../common/local-dates';

/**
 * A card's runs on its machine split by date and shift (owner 2026-12-03: "how many hours on the other date, how many
 * today, from which hour to which hour, worked out by itself"). Rules only, no database.
 *
 * - Each run is cut where a shift ends and at midnight (a night shift's hours before midnight are that date's, its
 *   hours after it the next date's: the calendar date of each part); time between shifts is its own part, no shift.
 * - The parts of one date, shift and operator (two runs in one shift) are one part: from the first start to the last
 *   end, its minutes the sum of its runs. A handover to another operator starts a part of its own.
 * - With no shifts set up at all, a run is cut at midnight.
 */
export interface ShiftTimes { id: string; startsAt: string; endsAt: string }
export interface RunPart { date: string; shiftId: string | null; from: Date; to: Date; minutes: number; operatorId?: string | null; runs?: number }

const hm = (t: string) => t.slice(0, 5);
const at = (date: string, time: string, timeZone: string) => fromLocalDateTime(`${date}T${hm(time)}`, timeZone) as Date;

/** The part of the day `t` falls in: its date and shift, and where it ends */
const partAt = (t: Date, shifts: ShiftTimes[], timeZone: string): { date: string; shiftId: string | null; end: Date } => {
  const local = toLocalDateTime(t, timeZone);
  const day = local.slice(0, 10);
  const now = local.slice(11, 16);
  const midnight = at(addDays(day, 1), '00:00', timeZone);
  const earlier = (a: Date, b: Date) => (a.getTime() < b.getTime() ? a : b);
  for (const s of shifts) {
    const start = hm(s.startsAt);
    const end = hm(s.endsAt);
    if (start < end) {
      if (now >= start && now < end) return { date: day, shiftId: s.id, end: earlier(at(day, end, timeZone), midnight) };
    } else {
      // A night shift: until midnight on its first date, from midnight to its end on the next
      if (now >= start) return { date: day, shiftId: s.id, end: midnight };
      if (now < end) return { date: day, shiftId: s.id, end: at(day, end, timeZone) };
    }
  }
  // Between shifts (or none set up): until the next shift starts, at midnight at the latest
  const next = shifts.map((s) => at(day, s.startsAt, timeZone)).filter((d) => d.getTime() > t.getTime()).sort((a, b) => a.getTime() - b.getTime())[0];
  return { date: day, shiftId: null, end: next && next.getTime() < midnight.getTime() ? next : midnight };
};

/** One run's parts */
export const splitRun = (from: Date, to: Date, shifts: ShiftTimes[], timeZone: string): RunPart[] => {
  const parts: RunPart[] = [];
  let t = from;
  for (let guard = 0; t.getTime() < to.getTime() && guard < 1000; guard += 1) {
    const p = partAt(t, shifts, timeZone);
    // A boundary not after t (a run starting on the very minute a shift ends) moves on a minute
    const end = new Date(Math.min(to.getTime(), Math.max(p.end.getTime(), t.getTime() + 60_000)));
    parts.push({ date: p.date, shiftId: p.shiftId, from: t, to: end, minutes: (end.getTime() - t.getTime()) / 60_000 });
    t = end;
  }
  if (!parts.length) {
    const p = partAt(from, shifts, timeZone);
    parts.push({ date: p.date, shiftId: p.shiftId, from, to, minutes: Math.max(0, (to.getTime() - from.getTime()) / 60_000) });
  }
  return parts;
};

/** All the runs' parts, in order, those of one date and shift as one; minutes rounded */
export const runParts = (runs: { from: Date; to: Date; operatorId?: string | null }[], shifts: ShiftTimes[], timeZone: string): RunPart[] => {
  const out: RunPart[] = [];
  for (const r of [...runs].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    for (const p0 of splitRun(r.from, r.to, shifts, timeZone)) {
      const p = { ...p0, operatorId: r.operatorId ?? null, runs: 1 };
      const last = out[out.length - 1];
      if (last && last.date === p.date && last.shiftId === p.shiftId && (last.operatorId ?? null) === p.operatorId) {
        // Another run in the same date, shift and operator (paused in between): one part, its runs counted
        if (last.to.getTime() !== p.from.getTime()) last.runs = (last.runs ?? 1) + 1;
        last.to = p.to;
        last.minutes += p.minutes;
      } else out.push({ ...p });
    }
  }
  return out.map((p) => ({ ...p, minutes: Math.round(p.minutes) }));
};
