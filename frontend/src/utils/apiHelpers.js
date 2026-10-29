/**
 * API Helper Utilities
 * Centralized functions for handling API responses and data transformations
 */

/**
 * Normalize API response to extract data
 * Handles various nested response structures:
 * - { data: { data: { data: [] } } }
 * - { data: { data: [] } }
 * - { data: [] }
 * - Direct array
 *
 * @param {Object|Array} response - API response object
 * @param {*} defaultValue - Default value if extraction fails (default: [])
 * @returns {*} Extracted data or default value
 *
 * @example
 * normalizeApiResponse({ data: { data: { data: [1,2,3] } } }) // → [1,2,3]
 * normalizeApiResponse({ data: { data: [1,2,3] } }) // → [1,2,3]
 * normalizeApiResponse({ data: [1,2,3] }) // → [1,2,3]
 * normalizeApiResponse(null) // → []
 * normalizeApiResponse({ data: { data: null } }) // → []
 */
export const normalizeApiResponse = (response, defaultValue = []) => {
  if (!response) return defaultValue;

  // Handle axios/fetch response wrapper
  const responseData = response.data !== undefined ? response.data : response;

  // Handle nested data structures
  let data = responseData;

  if (responseData?.data?.data !== undefined) {
    data = responseData.data.data;
  } else if (responseData?.data !== undefined) {
    data = responseData.data;
  }

  // If expecting array, ensure we return array
  if (Array.isArray(defaultValue)) {
    return Array.isArray(data) ? data : defaultValue;
  }

  // For object/single item responses
  return data ?? defaultValue;
};

/**
 * Check if API response indicates success
 * @param {Object} response - API response object
 * @returns {Boolean} True if response indicates success
 *
 * @example
 * isApiSuccess({ status: true, data: {} }) // → true
 * isApiSuccess({ data: { status: true } }) // → true
 * isApiSuccess({ status: false }) // → false
 */
export const isApiSuccess = (response) => {
  if (!response) return false;
  return (
    response.status === true ||
    response.data?.status === true ||
    response.success === true ||
    response.data?.success === true
  );
};

/**
 * Extract ID from object reference or return as-is if already a string
 * Commonly used when API returns populated objects but form needs just the ID
 *
 * @param {Object|String} ref - Object with _id/id property or string ID
 * @param {String} defaultValue - Default value if null/undefined (default: "")
 * @returns {String} Extracted ID or default value
 *
 * @example
 * extractId({ _id: "123", name: "Test" }) // → "123"
 * extractId({ id: "456" }) // → "456"
 * extractId("123") // → "123"
 * extractId(null) // → ""
 * extractId(undefined, "default") // → "default"
 */
export const extractId = (ref, defaultValue = "") => {
  if (!ref) return defaultValue;
  if (typeof ref === "string") return ref;
  if (typeof ref === "object") {
    return ref._id?.toString() || ref.id?.toString() || defaultValue;
  }
  return defaultValue;
};

/**
 * Extract IDs from array of references
 * @param {Array} refs - Array of objects with _id or string IDs
 * @param {Array} defaultValue - Default value if not an array (default: [])
 * @returns {Array} Array of extracted IDs
 *
 * @example
 * extractIds([{ _id: "1" }, { _id: "2" }, "3"]) // → ["1", "2", "3"]
 * extractIds([{ _id: "1", name: "A" }, { _id: "2", name: "B" }]) // → ["1", "2"]
 * extractIds(null) // → []
 * extractIds("not-array") // → []
 */
export const extractIds = (refs, defaultValue = []) => {
  if (!Array.isArray(refs)) return defaultValue;
  return refs.map((ref) => extractId(ref)).filter(Boolean);
};

/**
 * Safely get nested property from object
 * @param {Object} obj - Source object
 * @param {String} path - Dot-notation path (e.g., "user.profile.name")
 * @param {*} defaultValue - Default value if path not found
 * @returns {*} Value at path or default
 *
 * @example
 * getNestedValue({ user: { name: "John" } }, "user.name") // → "John"
 * getNestedValue({ user: null }, "user.name", "Unknown") // → "Unknown"
 */
export const getNestedValue = (obj, path, defaultValue = undefined) => {
  if (!obj || !path) return defaultValue;

  const keys = path.split(".");
  let result = obj;

  for (const key of keys) {
    if (result === null || result === undefined) {
      return defaultValue;
    }
    result = result[key];
  }

  return result ?? defaultValue;
};

/**
 * Build query string from params object
 * Filters out null, undefined, and empty string values
 *
 * @param {Object} params - Parameters object
 * @returns {String} Query string (without leading ?)
 *
 * @example
 * buildQueryString({ status: 1, limit: 10, search: "" }) // → "status=1&limit=10"
 * buildQueryString({ name: "test", active: true }) // → "name=test&active=true"
 */
export const buildQueryString = (params = {}) => {
  const filtered = Object.entries(params).filter(
    ([, value]) => value !== null && value !== undefined && value !== ""
  );
  return new URLSearchParams(Object.fromEntries(filtered)).toString();
};

/**
 * Merge API response data with form defaults
 * Useful for ensuring all form fields have values
 *
 * @param {Object} apiData - Data from API
 * @param {Object} defaults - Default form values
 * @returns {Object} Merged object with API data taking precedence
 *
 * @example
 * mergeWithDefaults(
 *   { name: "John", age: 25 },
 *   { name: "", age: 0, city: "Unknown" }
 * ) // → { name: "John", age: 25, city: "Unknown" }
 */
export const mergeWithDefaults = (apiData = {}, defaults = {}) => {
  const result = { ...defaults };

  Object.keys(apiData).forEach((key) => {
    const value = apiData[key];
    // Only override if value is not null/undefined
    if (value !== null && value !== undefined) {
      result[key] = value;
    }
  });

  return result;
};

export default {
  normalizeApiResponse,
  isApiSuccess,
  extractId,
  extractIds,
  getNestedValue,
  buildQueryString,
  mergeWithDefaults,
};
