import { DomainError } from '../../../core/domain-error';
import { endOfLocalDay, localToday } from '../../../common/local-dates';

/**
 * Posting dates (domain), as the current app books them (user decision 2026-10-24): a movement dated today is
 * placed now; one dated an earlier day is placed at the end of that day, in the company's own time zone. A date in
 * the future is refused, and so is one in a closed stock period (SAP: posting periods, the current and the previous
 * one open; Dynamics 365: closed inventory periods).
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The first day of the oldest open stock period: this month's, or `monthsBack` months before it */
export const openPeriodFrom = (today: string, monthsBack: number): string => {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 - monthsBack, 1)).toISOString().slice(0, 10);
};

const dayShift = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * ERPNext's Stock Settings: the first day not frozen, from Stock Frozen Up To (that day and before are frozen) and Freeze
 * Stocks Older Than (Days) (a date that many days old or older is frozen; 0: none); null: nothing is frozen
 */
export const frozenFrom = (today: string, upto: string | null, days: number): { openFrom: string | null } => {
  const afterUpto = upto ? dayShift(upto, 1) : null;
  const byDays = days > 0 ? dayShift(today, -days + 1) : null;
  const openFrom = afterUpto && byDays ? (afterUpto > byDays ? afterUpto : byDays) : afterUpto ?? byDays;
  return { openFrom };
};

/** Why a posting date is frozen, in ERPNext's words (null: it is not) */
export const frozenWhy = (date: string, f: { upto: string | null; days: number; today: string }): string | null => {
  if (f.upto && date <= f.upto) return `Stock transactions on or before ${f.upto} are frozen (Stock Frozen Up To)`;
  if (f.days > 0 && dayShift(date, f.days) <= f.today) return `Stock transactions ${f.days} days old or older are frozen (Freeze Stocks Older Than ${f.days} days)`;
  return null;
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
