/**
 * Number Utility Functions
 * Common number formatting and parsing helpers
 *
 * Usage: import { cleanNum, formatNumber, formatCurrency } from '../utils/numberUtils';
 */

/**
 * Clean and parse number from string input
 * Handles commas, empty strings, null, undefined
 * @param {any} val - Value to clean
 * @returns {number} Cleaned number (0 if invalid)
 */
export const cleanNum = (val) => {
  if (val === undefined || val === null || val === "") return 0;
  const cleaned = String(val).replace(/,/g, "");
  return isNaN(Number(cleaned)) ? 0 : Number(cleaned);
};

/**
 * Parse number safely, returning default if invalid
 * @param {any} val - Value to parse
 * @param {number} defaultVal - Default value if invalid
 * @returns {number} Parsed number or default
 */
export const parseNum = (val, defaultVal = 0) => {
  if (val === undefined || val === null || val === "") return defaultVal;
  const num = Number(val);
  return isNaN(num) ? defaultVal : num;
};

/**
 * Format number with commas as thousands separator
 * @param {number|string} num - Number to format
 * @param {number} decimals - Number of decimal places
 * @returns {string} Formatted number string
 */
export const formatNumber = (num, decimals = 0) => {
  const cleaned = cleanNum(num);
  return cleaned.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
};

/**
 * Format number as currency (INR)
 * @param {number|string} num - Number to format
 * @returns {string} Formatted currency string
 */
export const formatCurrency = (num) => {
  const cleaned = cleanNum(num);
  return cleaned.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

/**
 * Format number as currency without symbol
 * @param {number|string} num - Number to format
 * @returns {string} Formatted number with 2 decimal places
 */
export const formatAmount = (num) => {
  const cleaned = cleanNum(num);
  return cleaned.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
};

/**
 * Round number to specified decimal places
 * @param {number|string} num - Number to round
 * @param {number} decimals - Decimal places
 * @returns {number} Rounded number
 */
export const roundTo = (num, decimals = 2) => {
  const cleaned = cleanNum(num);
  const factor = Math.pow(10, decimals);
  return Math.round(cleaned * factor) / factor;
};

/**
 * Calculate percentage
 * @param {number|string} value - Value
 * @param {number|string} total - Total
 * @returns {number} Percentage (0-100)
 */
export const calcPercentage = (value, total) => {
  const v = cleanNum(value);
  const t = cleanNum(total);
  if (t === 0) return 0;
  return roundTo((v / t) * 100, 2);
};

/**
 * Calculate value from percentage
 * @param {number|string} total - Total amount
 * @param {number|string} percentage - Percentage to calculate
 * @returns {number} Calculated value
 */
export const calcFromPercentage = (total, percentage) => {
  const t = cleanNum(total);
  const p = cleanNum(percentage);
  return roundTo((t * p) / 100, 2);
};

/**
 * Check if value is a valid number
 * @param {any} val - Value to check
 * @returns {boolean} Whether value is a valid number
 */
export const isValidNumber = (val) => {
  if (val === undefined || val === null || val === "") return false;
  return !isNaN(Number(val));
};

/**
 * Clamp number between min and max
 * @param {number} num - Number to clamp
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number} Clamped number
 */
export const clamp = (num, min, max) => {
  return Math.min(Math.max(cleanNum(num), min), max);
};

export default {
  cleanNum,
  parseNum,
  formatNumber,
  formatCurrency,
  formatAmount,
  roundTo,
  calcPercentage,
  calcFromPercentage,
  isValidNumber,
  clamp,
};
