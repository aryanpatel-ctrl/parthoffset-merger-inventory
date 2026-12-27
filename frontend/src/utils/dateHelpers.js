/**
 * Date Helper Utilities
 * Centralized functions for date formatting and manipulation
 */
import { companyTimeZone } from "./companyTime.js";

/**
 * A moment's day and time in the company's time zone (not the browser's), as two-digit parts; a plain YYYY-MM-DD is
 * a calendar date and is shown as it is. null when it is no date
 */
const zoneParts = (date) => {
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [year, month, day] = date.split("-");
    return { year, month, day, hour: "00", minute: "00", second: "00" };
  }
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: companyTimeZone(), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(d);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
};

/**
 * Format date for HTML date input (YYYY-MM-DD)
 * @param {Date|String|Number} date - Date to format
 * @returns {String} Formatted date string or empty string if invalid
 *
 * @example
 * formatDateForInput(new Date("2024-03-15")) // → "2024-03-15"
 * formatDateForInput("2024-03-15T10:30:00Z") // → "2024-03-15"
 * formatDateForInput(null) // → ""
 * formatDateForInput("invalid") // → ""
 */
export const formatDateForInput = (date) => {
  if (!date) return "";

  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return "";

    // Use UTC to avoid timezone issues
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  } catch {
    return "";
  }
};

/**
 * Format date for display (DD/MM/YYYY)
 * @param {Date|String|Number} date - Date to format
 * @param {String} locale - Locale for formatting (default: "en-GB")
 * @returns {String} Formatted date string or empty string if invalid
 *
 * @example
 * formatDateForDisplay(new Date("2024-03-15")) // → "15/03/2024"
 * formatDateForDisplay("2024-03-15") // → "15/03/2024"
 * formatDateForDisplay(null) // → ""
 */
export const formatDateForDisplay = (date) => {
  if (!date) return "";

  try {
    const p = zoneParts(date);
    return p ? `${p.day}/${p.month}/${p.year}` : "";
  } catch {
    return "";
  }
};

/**
 * Format date with time for display (DD/MM/YYYY HH:MM)
 * @param {Date|String|Number} date - Date to format
 * @returns {String} Formatted datetime string or empty string if invalid
 *
 * @example
 * formatDateTimeForDisplay("2024-03-15T10:30:00Z") // → "15/03/2024 10:30"
 */
export const formatDateTimeForDisplay = (date) => {
  if (!date) return "";

  try {
    const p = zoneParts(date);
    return p ? `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}` : "";
  } catch {
    return "";
  }
};

/**
 * Format date with 24-hour time and seconds for display (DD/MM/YYYY, HH:mm:ss)
 * @param {Date|String|Number} date - Date to format
 * @returns {String} Formatted datetime string or empty string if invalid
 *
 * @example
 * formatDateTimeWithSecondsForDisplay("2026-08-06T15:51:36.000Z") // → "06/08/2026, 15:51:36"
 */
export const formatDateTimeWithSecondsForDisplay = (date) => {
  if (!date) return "";

  try {
    const p = zoneParts(date);
    return p ? `${p.day}/${p.month}/${p.year}, ${p.hour}:${p.minute}:${p.second}` : "";
  } catch {
    return "";
  }
};

/**
 * Get today's date formatted for HTML date input
 * @returns {String} Today's date in YYYY-MM-DD format
 *
 * @example
 * getTodayForInput() // → "2024-03-15" (current date)
 */
export const getTodayForInput = () => {
  return formatDateForInput(new Date());
};

/**
 * Get current datetime for datetime-local input
 * @returns {String} Current datetime in YYYY-MM-DDTHH:MM format
 *
 * @example
 * getNowForInput() // → "2024-03-15T10:30"
 */
export const getNowForInput = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");

  return `${year}-${month}-${day}T${hours}:${minutes}`;
};

/**
 * Check if date is valid
 * @param {*} date - Value to check
 * @returns {Boolean} True if valid date
 *
 * @example
 * isValidDate(new Date()) // → true
 * isValidDate("2024-03-15") // → true
 * isValidDate("invalid") // → false
 * isValidDate(null) // → false
 */
export const isValidDate = (date) => {
  if (!date) return false;

  const d = new Date(date);
  return !isNaN(d.getTime());
};

/**
 * Check if date is in the past
 * @param {Date|String} date - Date to check
 * @returns {Boolean} True if date is before today
 *
 * @example
 * isPastDate("2020-01-01") // → true
 * isPastDate("2099-12-31") // → false
 */
export const isPastDate = (date) => {
  if (!isValidDate(date)) return false;

  const d = new Date(date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return d < today;
};

/**
 * Check if date is in the future
 * @param {Date|String} date - Date to check
 * @returns {Boolean} True if date is after today
 *
 * @example
 * isFutureDate("2099-12-31") // → true
 * isFutureDate("2020-01-01") // → false
 */
export const isFutureDate = (date) => {
  if (!isValidDate(date)) return false;

  const d = new Date(date);
  const today = new Date();
  today.setHours(23, 59, 59, 999);

  return d > today;
};

/**
 * Check if date is today
 * @param {Date|String} date - Date to check
 * @returns {Boolean} True if date is today
 *
 * @example
 * isToday(new Date()) // → true
 * isToday("2020-01-01") // → false (unless today is 2020-01-01)
 */
export const isToday = (date) => {
  if (!isValidDate(date)) return false;

  const d = new Date(date);
  const today = new Date();

  return (
    d.getDate() === today.getDate() &&
    d.getMonth() === today.getMonth() &&
    d.getFullYear() === today.getFullYear()
  );
};

/**
 * Add days to a date
 * @param {Date|String} date - Starting date
 * @param {Number} days - Number of days to add (can be negative)
 * @returns {Date} New date
 *
 * @example
 * addDays("2024-03-15", 5) // → Date("2024-03-20")
 * addDays("2024-03-15", -5) // → Date("2024-03-10")
 */
export const addDays = (date, days) => {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
};

/**
 * Get difference in days between two dates
 * @param {Date|String} date1 - First date
 * @param {Date|String} date2 - Second date
 * @returns {Number} Difference in days (positive if date2 > date1)
 *
 * @example
 * getDaysDifference("2024-03-10", "2024-03-15") // → 5
 * getDaysDifference("2024-03-15", "2024-03-10") // → -5
 */
export const getDaysDifference = (date1, date2) => {
  const d1 = new Date(date1);
  const d2 = new Date(date2);

  const diffTime = d2.getTime() - d1.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  return diffDays;
};

/**
 * Format date to relative time (e.g., "2 days ago", "in 3 hours")
 * @param {Date|String} date - Date to format
 * @returns {String} Relative time string
 *
 * @example
 * formatRelativeTime(new Date(Date.now() - 3600000)) // → "1 hour ago"
 * formatRelativeTime(new Date(Date.now() + 86400000)) // → "in 1 day"
 */
export const formatRelativeTime = (date) => {
  if (!isValidDate(date)) return "";

  const now = new Date();
  const d = new Date(date);
  const diffMs = d.getTime() - now.getTime();
  const diffSecs = Math.round(diffMs / 1000);
  const diffMins = Math.round(diffSecs / 60);
  const diffHours = Math.round(diffMins / 60);
  const diffDays = Math.round(diffHours / 24);

  if (Math.abs(diffSecs) < 60) {
    return "just now";
  } else if (Math.abs(diffMins) < 60) {
    return diffMins > 0 ? `in ${diffMins} minute${diffMins > 1 ? "s" : ""}` : `${Math.abs(diffMins)} minute${Math.abs(diffMins) > 1 ? "s" : ""} ago`;
  } else if (Math.abs(diffHours) < 24) {
    return diffHours > 0 ? `in ${diffHours} hour${diffHours > 1 ? "s" : ""}` : `${Math.abs(diffHours)} hour${Math.abs(diffHours) > 1 ? "s" : ""} ago`;
  } else if (Math.abs(diffDays) < 30) {
    return diffDays > 0 ? `in ${diffDays} day${diffDays > 1 ? "s" : ""}` : `${Math.abs(diffDays)} day${Math.abs(diffDays) > 1 ? "s" : ""} ago`;
  } else {
    return formatDateForDisplay(date);
  }
};

/**
 * Parse MM/YYYY format to ISO date string
 * @param {String} monthYear - Month/Year string (e.g., "03/2024" or "2024-03")
 * @returns {String} ISO date string or empty string
 *
 * @example
 * parseMonthYear("03/2024") // → "2024-03-01"
 * parseMonthYear("2024-03") // → "2024-03-01"
 */
export const parseMonthYear = (monthYear) => {
  if (!monthYear) return "";

  let month, year;

  if (monthYear.includes("/")) {
    // MM/YYYY format
    [month, year] = monthYear.split("/");
  } else if (monthYear.includes("-")) {
    // YYYY-MM format
    [year, month] = monthYear.split("-");
  } else {
    return "";
  }

  const m = parseInt(month, 10);
  const y = parseInt(year, 10);

  if (m < 1 || m > 12 || y < 1900 || y > 2100) {
    return "";
  }

  return `${y}-${String(m).padStart(2, "0")}-01`;
};

/**
 * Format dimension/size string by ensuring spaces around the 'x' or 'X' separator
 * @param {String} sizeStr - Size string to format
 * @returns {String} Formatted size string
 *
 * @example
 * formatSize("120x450x780") // → "120 x 450 x 780"
 */
export const formatSize = (sizeStr) => {
  if (!sizeStr) return "";
  return String(sizeStr)
    .replace(/\s*([xX])\s*/g, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
};

export default {
  formatDateForInput,
  formatDateForDisplay,
  formatDateTimeForDisplay,
  formatDateTimeWithSecondsForDisplay,
  getTodayForInput,
  getNowForInput,
  isValidDate,
  isPastDate,
  isFutureDate,
  isToday,
  addDays,
  getDaysDifference,
  formatRelativeTime,
  parseMonthYear,
  formatSize,
};
