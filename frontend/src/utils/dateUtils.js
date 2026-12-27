import { dayIn } from "./companyTime.js";
/**
 * Date Utility Functions
 * Common date conversion helpers used across form components
 *
 * Usage: import { toDisplayDate, toStateDate, formatToMonthYear } from '../utils/dateUtils';
 */

/**
 * Convert YYYY-MM-DD to DD/MM/YYYY for display
 * @param {string} dateStr - Date in YYYY-MM-DD format
 * @returns {string} Date in DD/MM/YYYY format
 */
export const toDisplayDate = (dateStr) => {
  if (!dateStr) return "";
  if (dateStr.includes("/")) return dateStr;
  const [year, month, day] = dateStr.slice(0, 10).split("-");
  if (!year || !month || !day) return "";
  return `${day}/${month}/${year}`;
};

/**
 * Alias for toDisplayDate
 */
export const toDDMMYYYY = toDisplayDate;

/**
 * Convert DD/MM/YYYY to YYYY-MM-DD for state/API
 * Also handles input mask partial values with '_' characters
 * @param {string} displayStr - Date in DD/MM/YYYY format
 * @returns {string} Date in YYYY-MM-DD format or partial input
 */
export const toStateDate = (displayStr) => {
  if (!displayStr || displayStr.replace(/[^0-9]/g, "").length === 0) return "";

  let [day, month, year] = displayStr.split("/");

  // Clamp Day to 31
  if (day && !day.includes("_")) {
    let dNum = parseInt(day, 10);
    if (dNum > 31) day = "31";
    else if (dNum === 0 && day.length === 2) day = "01";
  }

  // Clamp Month to 12
  if (month && !month.includes("_")) {
    let mNum = parseInt(month, 10);
    if (mNum > 12) month = "12";
    else if (mNum === 0 && month.length === 2) month = "01";
  }

  const reconstructed = [day, month, year].filter(Boolean).join("/");
  if (reconstructed.includes("_")) return reconstructed;

  if (!day || !month || !year) return reconstructed;
  return `${year}-${month}-${day}`;
};

/**
 * Alias for toStateDate
 */
export const toYYYYMMDD = toStateDate;

/**
 * Format date to MM/YYYY (month/year only)
 * @param {string} dateString - Date string
 * @returns {string} Date in MM/YYYY format
 */
export const formatToMonthYear = (dateString) => {
  if (!dateString) return "";
  const date = new Date(dateString);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${month}/${year}`;
};

/**
 * A moment's day in the factory's time (India), YYYY-MM-DD. toISOString gives the UTC day, which is yesterday's until 5:30 AM
 * @param {Date} [at] The moment (now)
 * @returns {string} The day
 */
// (the company's own time zone: utils/companyTime; owner 2026-11-22, was a typed Asia/Kolkata)
export const dayInIndia = (at = new Date()) => dayIn(at);

/**
 * A day plus some days, YYYY-MM-DD (an order's due day: its date plus its ETC days). The day is the factory's: a
 * YYYY-MM-DD as it is, a moment as its day in the company's time. None when the day or the days are missing
 * @param {string|Date} date The day or moment
 * @param {number|string} days Days to add (0 or none: no day)
 * @returns {string|null} The day
 */
export const dayPlus = (date, days) => {
  if (!date) return null;
  const n = Number(days);
  if (!Number.isFinite(n) || !n) return null;
  let day = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
  if (!day) {
    const at = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(at.getTime())) return null;
    day = dayIn(at);
  }
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(at) ? new Date(at + n * 864e5).toISOString().slice(0, 10) : null;
};

/**
 * Get today's date in YYYY-MM-DD format
 * @returns {string} Today's date
 */
export const getToday = () => dayInIndia();

/**
 * Get today's date in DD/MM/YYYY format
 * @returns {string} Today's date for display
 */
export const getTodayDisplay = () => {
  return toDisplayDate(getToday());
};

/**
 * Check if a date string is valid
 * @param {string} dateStr - Date string to validate
 * @returns {boolean} Whether the date is valid
 */
export const isValidDate = (dateStr) => {
  if (!dateStr) return false;
  const date = new Date(dateStr);
  return date instanceof Date && !isNaN(date);
};

/**
 * Format date for API submission
 * @param {string} dateStr - Date in any format
 * @returns {string} Date in YYYY-MM-DD format or empty string
 */
export const formatForApi = (dateStr) => {
  if (!dateStr) return "";

  // If already in YYYY-MM-DD format
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    return dateStr.slice(0, 10);
  }

  // If in DD/MM/YYYY format
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) {
    return toStateDate(dateStr);
  }

  // Try to parse as date
  const date = new Date(dateStr);
  if (isValidDate(date)) {
    return date.toISOString().split("T")[0];
  }

  return "";
};

export default {
  toDisplayDate,
  toStateDate,
  toDDMMYYYY,
  toYYYYMMDD,
  formatToMonthYear,
  getToday,
  getTodayDisplay,
  isValidDate,
  formatForApi,
};
