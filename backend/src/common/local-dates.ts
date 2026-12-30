/** Local dates in a company's time zone (masters.time_zone, India: Asia/Kolkata): today there, and the end of a day there */

/**
 * The time zone a company starts with (the masters.time_zone setting's and the companies.time_zone column's default),
 * and the one used only where no company's zone can be read (owner 2026-11-22: typed in one place, not in every file)
 */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

/** Today's date in the time zone, 'YYYY-MM-DD' */
export const localToday = (timeZone: string, now = new Date()): string => {
  let day = DAY_IN.get(timeZone);
  if (!day) DAY_IN.set(timeZone, day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return day.format(now);
};
/** One formatter a time zone, kept: making one is slow, and a list asks the day of every row */
const DAY_IN = new Map<string, Intl.DateTimeFormat>();

/** The zone's offset from UTC at an instant, in minutes (India: +330) */
const offsetMinutes = (timeZone: string, at: Date): number => {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0;
};

/** The last millisecond of a local date (23:59:59.999 there) */
export const endOfLocalDay = (localDate: string, timeZone: string): Date => {
  const [y, mo, d] = localDate.split('-').map(Number);
  const naive = Date.UTC(y, mo - 1, d, 23, 59, 59, 999);
  return new Date(naive - offsetMinutes(timeZone, new Date(naive)) * 60000);
};

/** 'YYYY-MM-DD' plus `days` */
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** The days from one 'YYYY-MM-DD' to another (negative when `to` is earlier) */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

/** A local date and time there ('YYYY-MM-DDTHH:mm', as a datetime-local field gives it) as its instant; null when it isn't one */
export const fromLocalDateTime = (local: string, timeZone: string): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0));
  const n = new Date(Date.UTC(y, mo - 1, d, h, mi, s || 0));
  // A day or time that does not exist (30 February, 25:00) is none
  if (n.getUTCFullYear() !== y || n.getUTCMonth() !== mo - 1 || n.getUTCDate() !== d || n.getUTCHours() !== h || n.getUTCMinutes() !== mi) return null;
  return new Date(n.getTime() - offsetMinutes(timeZone, n) * 60000);
};

/** An instant as the local date and time there, 'YYYY-MM-DDTHH:mm' */
export const toLocalDateTime = (at: Date, timeZone: string): string => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
