/**
 * "Today" in the company's time zone (COMPANY_TZ, default Asia/Kolkata), not in UTC.
 *
 * Joi's max('now') compares with the current UTC instant, so a date-only value for today
 * ("2026-10-16" = UTC midnight) is "in the future" between 00:00 and 05:30 in India.
 * Use `notAfterToday` instead: any time up to the end of today, company time, is accepted.
 *
 *   receiptDate: Joi.date().iso().custom(notAfterToday).required()
 */
const companyTz = () => process.env.COMPANY_TZ || 'Asia/Kolkata';

/** End of the current day (23:59:59.999) in the company time zone, as a Date */
const endOfToday = (now = Date.now()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: companyTz(), hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now).map((p) => [p.type, p.value])
  );
  const wallClock = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = wallClock - Math.floor(now / 1000) * 1000; // company time minus UTC
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day, 23, 59, 59, 999) - offset);
};

/** Joi custom rule: the date may not be later than today (company time); reports as date.max */
const notAfterToday = (value, helpers) => {
  const limit = endOfToday();
  if (value instanceof Date && value.getTime() > limit.getTime()) {
    return helpers.error('date.max', { limit });
  }
  return value;
};

module.exports = { endOfToday, notAfterToday, companyTz };
