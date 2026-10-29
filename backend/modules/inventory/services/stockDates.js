/**
 * Calendar days of the company (India time: Asia/Kolkata = UTC+05:30, no daylight saving) for stock postings and
 * stock reports, in one place. A date typed without a time ("2026-10-21", which Joi parses as UTC midnight) names
 * that whole day in India, never one instant:
 *   dayStart / dayEnd   a report's fromDate / toDate / asOf: 00:00:00.000 and 23:59:59.999 IST of that day. Before,
 *                       toDate was read as UTC midnight, so the movements of the last day were left out
 *   postingMomentOf     the moment a stock document posts at (ERPNext posting date + time): dated today → now; an
 *                       earlier day → the end of that day (after everything else posted that day, so a back-dated
 *                       issue sees the day's receipts); a value with its own time (not midnight) keeps it
 * A value that carries its own time is kept as it is by dayStart / dayEnd (a caller that sends an instant means it).
 */
const IST = '+05:30';
const OFFSET = 330 * 60 * 1000;
const DAY = 864e5;
const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

const valid = (d) => d instanceof Date && !Number.isNaN(d.getTime());
/** "YYYY-MM-DD" of an instant in India time */
const istDayOf = (value) => new Date(new Date(value).getTime() + OFFSET).toISOString().slice(0, 10);
const todayIst = (now = new Date()) => istDayOf(now);

/** The calendar day a date-only value names ("YYYY-MM-DD", or a Date at UTC midnight / IST midnight), else null */
const calendarDayOf = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && DAY_TEXT.test(value.trim())) return value.trim();
  const d = new Date(value);
  if (!valid(d)) return null;
  if (d.getTime() % DAY === 0) return d.toISOString().slice(0, 10); // UTC midnight: how Joi reads "2026-10-21"
  if ((d.getTime() + OFFSET) % DAY === 0) return istDayOf(d); // midnight in India
  return null;
};

const startOfIstDay = (day) => new Date(`${day}T00:00:00.000${IST}`);
const endOfIstDay = (day) => new Date(`${day}T23:59:59.999${IST}`);

/** A report's "from": the start of that day in India (a value with its own time is kept); null when not given */
const dayStart = (value) => {
  const day = calendarDayOf(value);
  if (day) return startOfIstDay(day);
  const d = value ? new Date(value) : null;
  return valid(d) ? d : null;
};
/** A report's "to" / "as on": the end of that day in India (a value with its own time is kept); null when not given */
const dayEnd = (value) => {
  const day = calendarDayOf(value);
  if (day) return endOfIstDay(day);
  const d = value ? new Date(value) : null;
  return valid(d) ? d : null;
};

/**
 * The moment a stock movement dated `value` is posted at (see the header). Today (or a later day, which the
 * validators refuse anyway) is now: an ordinary posting is never placed before what was already posted today.
 */
const postingMomentOf = (value, now = new Date()) => {
  if (value === undefined || value === null || value === '') return now;
  const d = new Date(value);
  if (!valid(d)) return now;
  const day = calendarDayOf(value);
  if ((day || istDayOf(d)) >= todayIst(now)) return now;
  return day ? endOfIstDay(day) : d;
};

/** True when the moment falls on an earlier day than today (India time) */
const isBackdated = (value, now = new Date()) => !!value && valid(new Date(value)) && istDayOf(value) < todayIst(now);

module.exports = { IST, istDayOf, todayIst, calendarDayOf, dayStart, dayEnd, startOfIstDay, endOfIstDay, postingMomentOf, isBackdated };
