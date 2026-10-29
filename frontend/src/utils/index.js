/**
 * Utils Barrel Export
 * Central export for all utility functions
 *
 * Usage: import { toDisplayDate, cleanNum, extractData } from '@utils';
 */

// ============================================
// Date utilities (Original)
// ============================================
export {
  toDisplayDate,
  toStateDate,
  toDDMMYYYY,
  toYYYYMMDD,
  formatToMonthYear,
  getToday,
  getTodayDisplay,
  isValidDate,
  formatForApi,
} from './dateUtils';

// ============================================
// Date utilities (Extended - Phase 1)
// ============================================
export {
  formatDateForInput,
  formatDateForDisplay,
  formatDateTimeForDisplay,
  getTodayForInput,
  getNowForInput,
  isPastDate,
  isFutureDate,
  isToday,
  addDays,
  getDaysDifference,
  formatRelativeTime,
  parseMonthYear,
  formatSize,
} from './dateHelpers';

// ============================================
// Number utilities
// ============================================
export {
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
} from './numberUtils';

// ============================================
// Data utilities (Original)
// ============================================
export {
  normalizeId,
  extractData,
  extractPagination,
  extractItem,
  extractOptions,
  extractInkOptions,
  findById,
  resolveIds,
  deepClone,
  isEqual,
  cleanObject,
  capitalizeStatus,
  formatName,
} from './dataUtils';

// ============================================
// API utilities (Extended - Phase 1)
// ============================================
export {
  normalizeApiResponse,
  isApiSuccess,
  extractId,
  extractIds,
  getNestedValue,
  buildQueryString,
  mergeWithDefaults,
} from './apiHelpers';

// ============================================
// Default exports with all utilities grouped
// ============================================
export { default as dateUtils } from './dateUtils';
export { default as numberUtils } from './numberUtils';
export { default as dataUtils } from './dataUtils';
export { default as apiHelpers } from './apiHelpers';
export { default as dateHelpers } from './dateHelpers';

// ============================================
// Validation Rules (Phase 4)
// ============================================
export {
  // Basic
  required,
  maxLength,
  minLength,
  exactLength,
  // Format
  email,
  phone,
  mobile,
  url,
  pattern,
  // Number
  number,
  integer,
  positive,
  nonNegative,
  min,
  max,
  range,
  // Text
  alphanumeric,
  lettersOnly,
  noSpecialChars,
  noEmoji,
  noWhitespace,
  // Date
  validDate,
  notFuture,
  notPast,
  dateAfter,
  dateBefore,
  // Indian
  gst,
  pan,
  pincode,
  ifsc,
  // Array
  minItems,
  maxItems,
  // Conditional
  when,
  matches,
  // Utility
  compose,
  custom,
} from './validationRules';

export { default as validationRules } from './validationRules';

// ============================================
// Entity Validation (Phase 5 - Component Optimization)
// ============================================
export {
  VALIDATION_PATTERNS,
  validatePAN,
  validateGST,
  validateEmail,
  validatePhone,
  validatePincode,
  validateRequired,
  validatePaymentTerms,
  validateWebsite,
  validateClient,
  validateVendor,
  validateSupplier,
} from './entityValidation';

export { default as entityValidation } from './entityValidation';
