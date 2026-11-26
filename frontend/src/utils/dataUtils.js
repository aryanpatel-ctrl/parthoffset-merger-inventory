import { coatingNeedsPlate } from "../shared/processOptionRules";
/**
 * Data Utility Functions
 * Common data manipulation helpers for API responses and form data
 *
 * Usage: import { extractData, normalizeId, extractOptions } from '../utils/dataUtils';
 */

/**
 * Normalize MongoDB ID from various formats
 * Handles objects with _id, id, or string IDs
 * @param {any} id - ID to normalize
 * @returns {string|null} Normalized ID string or null
 */
export const normalizeId = (id) => {
  if (!id) return null;
  if (typeof id === "object" && id !== null) {
    if (id._id) return String(id._id);
    if (id.id) return String(id.id);
    if (id.materialName) return String(id.materialName);
    if (id.PANTONENAME) return String(id.PANTONENAME);
    if (id.name) return String(id.name);
  }
  return id ? String(id) : null;
};

/**
 * Extract data array from API response
 * Handles various response formats: { data: { data: [...] } }, { data: [...] }, [...]
 * @param {object} response - API response object
 * @returns {array} Extracted data array
 */
export const extractData = (response) => {
  if (!response) return [];

  // Direct array
  if (Array.isArray(response)) return response;

  // response.data.data.data (paginated)
  if (response.data?.data?.data && Array.isArray(response.data.data.data)) {
    return response.data.data.data;
  }

  // response.data.data (non-paginated)
  if (response.data?.data && Array.isArray(response.data.data)) {
    return response.data.data;
  }

  // response.data (direct)
  if (response.data && Array.isArray(response.data)) {
    return response.data;
  }

  return [];
};

/**
 * Extract pagination info from API response
 * @param {object} response - API response object
 * @returns {object} Pagination info { page, limit, total, totalPages }
 */
export const extractPagination = (response) => {
  const defaultPagination = { page: 1, limit: 10, total: 0, totalPages: 1 };

  if (!response?.data?.data?.pagination) return defaultPagination;

  return {
    ...defaultPagination,
    ...response.data.data.pagination,
  };
};

/**
 * Extract single item from API response
 * @param {object} response - API response object
 * @returns {object|null} Extracted item or null
 */
export const extractItem = (response) => {
  if (!response) return null;

  // response.data.data (single item)
  if (response.data?.data && !Array.isArray(response.data.data)) {
    return response.data.data;
  }

  // response.data (direct)
  if (response.data && !Array.isArray(response.data)) {
    return response.data;
  }

  return null;
};

/**
 * Convert data array to select options
 * @param {array} data - Array of items
 * @param {string} valueKey - Key for option value (default: '_id')
 * @param {string} labelKey - Key for option label (default: 'name')
 * @returns {array} Array of { value, label } objects
 */
export const extractOptions = (data, valueKey = '_id', labelKey = 'name') => {
  if (!Array.isArray(data)) return [];

  return data.map(item => ({
    value: item[valueKey] || item._id || item.id,
    label: item[labelKey] || item.name || item.title || 'Unknown',
  }));
};

/**
 * Convert ink/chemical data to select options
 * @param {array} data - Array of ink/chemical items
 * @returns {array} Array of { value, label } objects
 */
export const extractInkOptions = (data) => {
  if (!Array.isArray(data)) return [];

  return data.map(item => ({
    value: item._id || item.id,
    label: item.materialName || item.PANTONENAME || item.name || 'Unknown',
  }));
};

/**
 * Find item by ID in array
 * @param {array} items - Array of items
 * @param {string} id - ID to find
 * @returns {object|undefined} Found item or undefined
 */
export const findById = (items, id) => {
  if (!Array.isArray(items) || !id) return undefined;
  const normalizedId = normalizeId(id);
  return items.find(item => normalizeId(item) === normalizedId);
};

/**
 * Resolve array of IDs to full objects
 * @param {array} ids - Array of IDs or objects
 * @param {array} items - Array of full items to lookup from
 * @param {string} nameKey - Key for fallback name (default: 'materialName')
 * @returns {array} Array of resolved objects
 */
export const resolveIds = (ids = [], items = [], nameKey = 'materialName') => {
  if (!Array.isArray(ids)) return [];

  const isMongoId = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val.trim());

  return ids
    .map((id) => {
      if (!id) return null;

      // Already a populated object with a name
      if (typeof id === "object" && id !== null && (id[nameKey] || id.name)) {
        return id;
      }

      // Find in items array
      const targetId = normalizeId(id);
      const item = items.find((i) => normalizeId(i) === targetId);

      if (item) return item;

      // Fallback to string name only if it's NOT a raw MongoDB ObjectId
      const idStr = String(id).trim();
      if (idStr !== "" && !isMongoId(idStr)) {
        return { [nameKey]: idStr };
      }

      return null;
    })
    .filter(Boolean);
};

/**
 * Deep clone an object
 * @param {object} obj - Object to clone
 * @returns {object} Cloned object
 */
export const deepClone = (obj) => {
  if (obj === null || typeof obj !== 'object') return obj;
  return JSON.parse(JSON.stringify(obj));
};

/**
 * Check if two values are deeply equal
 * @param {any} a - First value
 * @param {any} b - Second value
 * @returns {boolean} Whether values are equal
 */
export const isEqual = (a, b) => {
  return JSON.stringify(a) === JSON.stringify(b);
};

/**
 * Remove empty/null/undefined values from object
 * @param {object} obj - Object to clean
 * @returns {object} Cleaned object
 */
export const cleanObject = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;

  return Object.entries(obj).reduce((acc, [key, value]) => {
    if (value !== null && value !== undefined && value !== '') {
      acc[key] = value;
    }
    return acc;
  }, {});
};

/**
 * Capitalize first letter of a status string
 * @param {string} status - Status string to capitalize
 * @returns {string} Capitalized status string
 */
export const capitalizeStatus = (status) => {
  if (status === null || status === undefined) return "-";
  let s = String(status).trim();
  if (!s) return "-";

  // Check known numeric statuses
  if (s === "0") return "Inactive";
  if (s === "1") return "Active";
  if (s === "2") return "Deleted";

  // Format string (e.g. stock_available -> Stock Available)
  s = s.replace(/[_-]/g, " ");
  return s
    .split(/\s+/)
    .map(word => {
      if (!word) return "";
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
};

/**
 * Format a name string: Capitalize first letter of each word and lowercase the rest.
 * e.g. "bhoomi chudasama" -> "Bhoomi Chudasama", "BHOOMI" -> "Bhoomi"
 * @param {string} str
 * @returns {string}
 */
export const formatName = (str) => {
  if (!str || typeof str !== "string") return str || "";
  // A letter right after an apostrophe stays small: Plant's, O'neil (not Plant'S)
  return str.replace(/(?<!['\u2019])\b([a-zA-Z])([a-zA-Z]*)\b/g, (match, first, rest) => {
    return first.toUpperCase() + rest.toLowerCase();
  });
};

export const getSobIdDisplay = (jobSheet) => {
  if (!jobSheet) return "-";
  const sobIds = [];

  // Check in artWorkDetails
  (jobSheet.artWorkDetails || []).forEach((detail) => {
    if (detail?.sobNo) sobIds.push(detail.sobNo);
  });

  // Check in artWork
  (jobSheet.artWork || []).forEach((art) => {
    if (art?.sobNo) sobIds.push(art.sobNo);
    if (art?.salesOrderBookingId?.sobNo) sobIds.push(art.salesOrderBookingId.sobNo);
  });

  // Check in productInformation
  (jobSheet.productInformation || []).forEach((info) => {
    if (info?.soNumber) sobIds.push(info.soNumber);
  });

  return [...new Set(sobIds.map((val) => String(val).trim()).filter(Boolean))].join(", ") || "-";
};

export const getSobIdDisplayForDieDrawing = (jobSheet) => {
  if (!jobSheet) return "-";
  const sobIds = [];

  // Check in artWorkDetails only where dieCut is "yes"
  (jobSheet.artWorkDetails || []).forEach((detail) => {
    if (detail?.sobNo && String(detail?.dieCut).toLowerCase() === "yes") {
      sobIds.push(detail.sobNo);
    }
  });

  return [...new Set(sobIds.map((val) => String(val).trim()).filter(Boolean))].join(", ") || "-";
};

/** The SOBs of a Job Sheet whose coating needs its own plate (the Coating master's setting: pass its coatings) */
export const getCoatingPlateSobIdDisplay = (jobSheet, coatings = []) => {
  if (!jobSheet) return "-";
  const sobIds = [];

  const isDripOff = (c) => coatingNeedsPlate(coatings, c);

  // Check in artWorkDetails
  (jobSheet.artWorkDetails || []).forEach((detail) => {
    const hasFrontDripOff = (detail.frontCoating || []).some(isDripOff);
    const hasBackDripOff = (detail.backCoating || []).some(isDripOff);
    if (hasFrontDripOff || hasBackDripOff) {
      if (detail?.sobNo) sobIds.push(detail.sobNo);
    }
  });

  return [...new Set(sobIds.map((val) => String(val).trim()).filter(Boolean))].join(", ") || "-";
};

export default {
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
  getSobIdDisplay,
  getSobIdDisplayForDieDrawing,
  getCoatingPlateSobIdDisplay,
};

