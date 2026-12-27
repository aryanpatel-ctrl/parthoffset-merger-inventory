import { companyTimeZone } from "../../utils/companyTime.js";
/**
 * Display formatting for document pages (UI standard §3.12). Pure functions (no React), so node smoke
 * tests can import them. Imports elsewhere use explicit ".js" paths for the same reason.
 *
 *   formatNumber(1200000)        "12,00,000"   (en-IN grouping, trailing zeros dropped: 1.000 -> "1")
 *   formatQty(1200, "Sheets")    "1,200 Sheets"
 *   formatDate("2026-10-16")     "16 Oct 2026"
 *   formatDateTime(iso)          "16 Oct 2026, 3:40 pm"
 *   timeAgo(iso)                 "3 days ago"  (mini: "3 d")
 *   plural(2, "item")            "2 items"
 */


const NUMBER = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
// In the company's own time zone (owner 2026-11-22: was a typed Asia/Kolkata); a calendar date (YYYY-MM-DD) as it is
const DATE = () => new Intl.DateTimeFormat("en-IN", { timeZone: companyTimeZone(), day: "2-digit", month: "short", year: "numeric" });
const CALENDAR = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const DATE_TIME = () => new Intl.DateTimeFormat("en-IN", {
  timeZone: companyTimeZone(), day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
});

const isBlank = (value) => value === null || value === undefined || value === "";

/** 1,20,000 / 1.5 / "" for blank or not a number */
export const formatNumber = (value) => {
  if (isBlank(value)) return "";
  const n = Number(value);
  return Number.isFinite(n) ? NUMBER.format(n) : "";
};

const MONEY = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const RATE = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Amounts: "₹1,536.52", "₹7.20" (always two decimals); blank or not a number counts as 0 */
export const formatMoney = (value) => {
  const n = Number(value);
  return `₹${MONEY.format(Number.isFinite(n) ? n : 0)}`;
};

/** Rates: "₹7.20", "₹6.9525" (two to four decimals, a rate may carry four) */
export const formatRate = (value) => {
  const n = Number(value);
  return `₹${RATE.format(Number.isFinite(n) ? n : 0)}`;
};

/** "1,200 Sheets" (unit as plain text) */
export const formatQty = (value, unit) => {
  const n = formatNumber(value);
  if (!n) return "";
  return unit ? `${n} ${unit}` : n;
};

/** "= 3,000 Sheets" for a line bought in another unit than it is stocked in (paper by the Kg); nothing otherwise */
export const inStockWords = ({ quantity, unit, stockUom, conversionFactor }) => {
  const factor = Number(conversionFactor);
  if (!stockUom || !unit || unit === stockUom || !(factor > 0) || !(Number(quantity) > 0)) return "";
  const stock = Number(quantity) * factor;
  return `= ${formatQty(stockUom === "Sheets" ? Math.round(stock) : stock, stockUom)}`;
};

const toDate = (value) => {
  if (isBlank(value)) return null;
  // A plain YYYY-MM-DD (form value) is a calendar date: read at noon UTC and shown in UTC, so no time zone moves it
  const d = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "16 Oct 2026" */
export const formatDate = (value) => {
  const d = toDate(value);
  return d ? (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? CALENDAR : DATE()).format(d) : "";
};

/** "16 Oct 2026, 3:40 pm" */
export const formatDateTime = (value) => {
  const d = toDate(value);
  return d ? DATE_TIME().format(d).replace(/\b(AM|PM)\b/, (m) => m.toLowerCase()) : "";
};

/**
 * Relative time, Frappe prettyDate style: "just now", "5 minutes ago", "yesterday", "3 days ago", "2 weeks ago".
 * mini: "now", "5 m", "3 h", "2 d", "3 w", "4 M", "1 y" (list meta).
 */
export const timeAgo = (value, { now = Date.now(), mini = false } = {}) => {
  const d = toDate(value);
  if (!d) return "";
  const seconds = Math.max(0, Math.round((now - d.getTime()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const weeks = Math.floor(days / 7);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);
  if (mini) {
    if (seconds < 60) return "now";
    if (minutes < 60) return `${minutes} m`;
    if (hours < 24) return `${hours} h`;
    if (days < 7) return `${days} d`;
    if (days < 30) return `${weeks} w`;
    if (days < 365) return `${months} M`;
    return `${years} y`;
  }
  if (seconds < 60) return "just now";
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 30) return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
  if (days < 365) return months <= 1 ? "1 month ago" : `${months} months ago`;
  return years === 1 ? "1 year ago" : `${years} years ago`;
};

/** "1 item" / "3 items" (pluralWord for irregular plurals) */
export const plural = (count, word, pluralWord) => {
  const n = Number(count) || 0;
  return `${formatNumber(n) || "0"} ${n === 1 ? word : pluralWord || `${word}s`}`;
};

/** Text without a trailing full stop (so a sentence built around it does not end in "..") */
export const withoutFullStop = (text) => String(text || "").trim().replace(/[.\s]+$/, "");
