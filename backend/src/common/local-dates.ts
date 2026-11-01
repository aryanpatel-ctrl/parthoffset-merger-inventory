/** Local dates in a company's time zone (masters.time_zone, India: Asia/Kolkata): today there, and the end of a day there */

/** Today's date in the time zone, 'YYYY-MM-DD' */
export const localToday = (timeZone: string, now = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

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
