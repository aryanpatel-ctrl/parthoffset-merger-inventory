/**
 * Validation Rules for useFormValidation Hook
 * Each rule is a function that returns a validator function
 * Validator returns error message (string) if invalid, null if valid
 */

// ==================== BASIC RULES ====================

/**
 * Required field validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const required = (message = "This field is required") =>
  (value) => {
    if (value === null || value === undefined) return message;
    if (typeof value === "string" && value.trim() === "") return message;
    if (Array.isArray(value) && value.length === 0) return message;
    return null;
  };

/**
 * Maximum length validation
 * @param {number} max - Maximum allowed length
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const maxLength = (max, message) =>
  (value) => {
    if (!value) return null; // Skip if empty (use required() for that)
    return value.length > max
      ? (message || `Maximum ${max} characters allowed`)
      : null;
  };

/**
 * Minimum length validation
 * @param {number} min - Minimum required length
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const minLength = (min, message) =>
  (value) => {
    if (!value) return null;
    return value.length < min
      ? (message || `Minimum ${min} characters required`)
      : null;
  };

/**
 * Exact length validation
 * @param {number} length - Required exact length
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const exactLength = (length, message) =>
  (value) => {
    if (!value) return null;
    return value.length !== length
      ? (message || `Must be exactly ${length} characters`)
      : null;
  };

// ==================== FORMAT RULES ====================

/**
 * Email format validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const email = (message = "Invalid email format") =>
  (value) => {
    if (!value) return null;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return !emailRegex.test(value) ? message : null;
  };

/**
 * Phone number validation (10 digits)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const phone = (message = "Invalid phone number (10 digits required)") =>
  (value) => {
    if (!value) return null;
    const phoneRegex = /^[0-9]{10}$/;
    return !phoneRegex.test(value.replace(/\D/g, "")) ? message : null;
  };

/**
 * Mobile number validation (starts with 6-9, 10 digits)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const mobile = (message = "Invalid mobile number") =>
  (value) => {
    if (!value) return null;
    const mobileRegex = /^[6-9][0-9]{9}$/;
    return !mobileRegex.test(value.replace(/\D/g, "")) ? message : null;
  };

/**
 * URL format validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const url = (message = "Invalid URL format") =>
  (value) => {
    if (!value) return null;
    try {
      new URL(value);
      return null;
    } catch {
      return message;
    }
  };

/**
 * Custom pattern/regex validation
 * @param {RegExp} regex - Regular expression to match
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const pattern = (regex, message = "Invalid format") =>
  (value) => {
    if (!value) return null;
    return !regex.test(value) ? message : null;
  };

// ==================== NUMBER RULES ====================

/**
 * Number only validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const number = (message = "Must be a number") =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return isNaN(Number(value)) ? message : null;
  };

/**
 * Integer only validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const integer = (message = "Must be a whole number") =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return !Number.isInteger(Number(value)) ? message : null;
  };

/**
 * Positive number validation (> 0)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const positive = (message = "Must be a positive number") =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return Number(value) <= 0 ? message : null;
  };

/**
 * Positive integer (positive whole number) validation (> 0)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const positiveInteger = (message = "Must be a positive whole number") =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    const str = String(value).trim();
    if (!/^[1-9]\d*$/.test(str)) {
      return message;
    }
    return null;
  };

/**
 * Non-negative validation (>= 0)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const nonNegative = (message = "Cannot be negative") =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return Number(value) < 0 ? message : null;
  };

/**
 * Minimum value validation
 * @param {number} minVal - Minimum allowed value
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const min = (minVal, message) =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return Number(value) < minVal
      ? (message || `Minimum value is ${minVal}`)
      : null;
  };

/**
 * Maximum value validation
 * @param {number} maxVal - Maximum allowed value
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const max = (maxVal, message) =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    return Number(value) > maxVal
      ? (message || `Maximum value is ${maxVal}`)
      : null;
  };

/**
 * Value range validation
 * @param {number} minVal - Minimum allowed value
 * @param {number} maxVal - Maximum allowed value
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const range = (minVal, maxVal, message) =>
  (value) => {
    if (value === null || value === undefined || value === "") return null;
    const num = Number(value);
    return (num < minVal || num > maxVal)
      ? (message || `Must be between ${minVal} and ${maxVal}`)
      : null;
  };

// ==================== TEXT RULES ====================

/**
 * Alphanumeric only validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const alphanumeric = (message = "Only letters and numbers allowed") =>
  pattern(/^[a-zA-Z0-9]*$/, message);

/**
 * Letters only validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const lettersOnly = (message = "Only letters allowed") =>
  pattern(/^[a-zA-Z\s]*$/, message);

/**
 * No special characters validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const noSpecialChars = (message = "Special characters not allowed") =>
  pattern(/^[a-zA-Z0-9\s]*$/, message);

/**
 * No emoji validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const noEmoji = (message = "Emojis are not allowed") =>
  (value) => {
    if (!value) return null;
    const emojiRegex = /(\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/;
    return emojiRegex.test(value) ? message : null;
  };

/**
 * No whitespace validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const noWhitespace = (message = "Spaces not allowed") =>
  (value) => {
    if (!value) return null;
    return /\s/.test(value) ? message : null;
  };

// ==================== DATE RULES ====================

/**
 * Valid date validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const validDate = (message = "Invalid date") =>
  (value) => {
    if (!value) return null;
    const date = new Date(value);
    return isNaN(date.getTime()) ? message : null;
  };

/**
 * Date not in future validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const notFuture = (message = "Future dates are not allowed") =>
  (value) => {
    if (!value) return null;
    const date = new Date(value);
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    return date > today ? message : null;
  };

/**
 * Date not in past validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const notPast = (message = "Past dates are not allowed") =>
  (value) => {
    if (!value) return null;
    const date = new Date(value);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return date < today ? message : null;
  };

/**
 * Date after validation
 * @param {Date|string} minDate - Minimum date
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const dateAfter = (minDate, message) =>
  (value) => {
    if (!value) return null;
    const date = new Date(value);
    const min = new Date(minDate);
    return date <= min
      ? (message || `Date must be after ${min.toLocaleDateString()}`)
      : null;
  };

/**
 * Date before validation
 * @param {Date|string} maxDate - Maximum date
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const dateBefore = (maxDate, message) =>
  (value) => {
    if (!value) return null;
    const date = new Date(value);
    const max = new Date(maxDate);
    return date >= max
      ? (message || `Date must be before ${max.toLocaleDateString()}`)
      : null;
  };

// ==================== INDIAN SPECIFIC RULES ====================

/**
 * GST number validation (15 characters)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const gst = (message = "Invalid GST number (15 characters required)") =>
  (value) => {
    if (!value) return null;
    const gstRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
    return !gstRegex.test(value.toUpperCase()) ? message : null;
  };

/**
 * PAN number validation (10 characters)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const pan = (message = "Invalid PAN number") =>
  (value) => {
    if (!value) return null;
    const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
    return !panRegex.test(value.toUpperCase()) ? message : null;
  };

/**
 * Pincode validation (6 digits)
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const pincode = (message = "Invalid pincode (6 digits required)") =>
  (value) => {
    if (!value) return null;
    const pincodeRegex = /^[1-9][0-9]{5}$/;
    return !pincodeRegex.test(value) ? message : null;
  };

/**
 * IFSC code validation
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const ifsc = (message = "Invalid IFSC code") =>
  (value) => {
    if (!value) return null;
    const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
    return !ifscRegex.test(value.toUpperCase()) ? message : null;
  };

// ==================== ARRAY RULES ====================

/**
 * Minimum array length validation
 * @param {number} min - Minimum required items
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const minItems = (min, message) =>
  (value) => {
    if (!Array.isArray(value)) return null;
    return value.length < min
      ? (message || `At least ${min} item${min > 1 ? 's' : ''} required`)
      : null;
  };

/**
 * Maximum array length validation
 * @param {number} max - Maximum allowed items
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const maxItems = (max, message) =>
  (value) => {
    if (!Array.isArray(value)) return null;
    return value.length > max
      ? (message || `Maximum ${max} item${max > 1 ? 's' : ''} allowed`)
      : null;
  };

// ==================== CONDITIONAL RULES ====================

/**
 * Conditional validation - only validate when condition is true
 * @param {Function} condition - Function that returns true to apply rule
 * @param {Function} rule - Validation rule to apply
 * @returns {Function} Validator function
 */
export const when = (condition, rule) =>
  (value, formData) => {
    if (!condition(formData)) return null;
    return rule(value, formData);
  };

/**
 * Match another field validation
 * @param {string} fieldName - Field name to match
 * @param {string} message - Custom error message
 * @returns {Function} Validator function
 */
export const matches = (fieldName, message) =>
  (value, formData) => {
    if (!value) return null;
    return value !== formData?.[fieldName]
      ? (message || `Must match ${fieldName}`)
      : null;
  };

// ==================== UTILITY ====================

/**
 * Combine multiple rules with custom logic
 * @param {Function[]} rules - Array of rules
 * @returns {Function} Validator function that runs all rules
 */
export const compose = (...rules) =>
  (value, formData) => {
    for (const rule of rules) {
      const error = rule(value, formData);
      if (error) return error;
    }
    return null;
  };

/**
 * Custom validation function
 * @param {Function} fn - Custom validation function (value, formData) => string | null
 * @returns {Function} Validator function
 */
export const custom = (fn) => fn;

export default {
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
};
