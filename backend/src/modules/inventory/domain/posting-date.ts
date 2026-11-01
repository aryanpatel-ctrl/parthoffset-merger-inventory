import { DomainError } from '../../../core/domain-error';

/**
 * Posting dates (domain), as the current app books them (user decision 2026-10-24): a movement dated today is
 * placed now; one dated an earlier day is placed at the end of that day, in the company's own time zone. A date in
 * the future is refused, and so is one in a closed stock period (SAP: posting periods, the current and the previous
 * one open; Dynamics 365: closed inventory periods).
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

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

/** The first day of the oldest open stock period: this month's, or `monthsBack` months before it */
export const openPeriodFrom = (today: string, monthsBack: number): string => {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - monthsBack, 1)).toISOString().slice(0, 10);
};

/** The posting date (today when none) and the moment the movement takes in the ledger; `openFrom`: the open periods' first day */
export const postingMoment = (postingDate: string | undefined, timeZone: string, now = new Date(), openFrom: string | null = null): { postingDate: string; moment: Date } => {
  const today = localToday(timeZone, now);
  const date = postingDate || today;
  if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new DomainError(`Posting date is a date like 2026-10-30 ("${date}")`, 422);
  if (date > today) throw new DomainError(`Stock can't be posted on a future date (${date})`, 422);
  if (openFrom && date < openFrom) throw new DomainError(`Stock can't be posted on ${date}: that stock period is closed (open from ${openFrom})`, 422);
  return { postingDate: date, moment: date === today ? now : endOfLocalDay(date, timeZone) };
};
