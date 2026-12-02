/**
 * The company's own time zone (owner 2026-11-22: the screens typed "Asia/Kolkata", "+05:30" and " IST"): the
 * company record's (companies.time_zone, sent with GET /inventory/settings/company and set here as soon as the app
 * shell loads it); until then the browser's own. Every "today", day boundary and time label goes through it.
 *
 *   companyTimeZone()         "Asia/Kolkata"
 *   dayIn(at?)                "2026-11-22" (that moment's day in the company's zone)
 *   dayNumber(at)             whole days since 1970 for that moment's day in the zone (compare days)
 *   endOfDayIn("2026-11-22")  the last millisecond of that day in the zone
 *   startOfDayIn("2026-11-22") the first millisecond of that day in the zone
 *   zoneLabel()               "IST"
 */
let zone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

const valid = (z) => {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

export const setCompanyTimeZone = (z) => {
  if (typeof z === "string" && z.trim() && valid(z.trim())) zone = z.trim();
};

export const companyTimeZone = () => zone;

/** A moment's day in the company's zone, YYYY-MM-DD */
export const dayIn = (at = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at instanceof Date ? at : new Date(at));

/** Whole days since 1970 of that moment's day in the company's zone */
export const dayNumber = (at) => {
  const [y, m, d] = dayIn(at).split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 864e5);
};

/** The zone's offset from UTC at a moment, in minutes (+330 for India) */
const offsetMinutes = (at) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
};

/** The last millisecond of a day (YYYY-MM-DD) in the company's zone, as epoch milliseconds */
export const endOfDayIn = (day) => {
  const [y, m, d] = String(day).slice(0, 10).split("-").map(Number);
  const utcEnd = Date.UTC(y, m - 1, d, 23, 59, 59, 999);
  return utcEnd - offsetMinutes(new Date(utcEnd)) * 60000;
};

/** The first millisecond of a day (YYYY-MM-DD) in the company's zone: one after the day before ends */
export const startOfDayIn = (day) => {
  const [y, m, d] = String(day).slice(0, 10).split("-").map(Number);
  return endOfDayIn(new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)) + 1;
};

/** The zone's short name ("IST"), for times shown with it */
export const zoneLabel = () => {
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: zone, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value || zone;
  } catch {
    return zone;
  }
};
