const mongoose = require('mongoose');

/**
 * Escape regex special characters
 * @param {string} str - String to escape
 * @returns {string} Escaped string
 */
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Build search query for text fields
 * @param {string} search - Search term
 * @param {Array<string>} fields - Fields to search in
 * @returns {Object} MongoDB query object
 */
const buildSearchQuery = (search, fields) => {
  if (!search || !fields || fields.length === 0) {
    return null;
  }

  const escapedSearch = escapeRegex(search);
  const searchQueries = fields.map((field) => ({
    [field]: { $regex: escapedSearch, $options: 'i' },
  }));

  return { $or: searchQueries };
};

/**
 * Build sort object from query string
 * @param {string} sortString - Sort string (e.g., "-createdAt,name")
 * @returns {Object} MongoDB sort object
 */
const buildSortQuery = (sortString) => {
  if (!sortString) {
    return { updatedAt: -1, createdAt: -1 };
  }

  if (typeof sortString === 'object') {
    if (Array.isArray(sortString)) {
      const sort = {};
      sortString.forEach((field) => {
        if (typeof field === 'string') {
          if (field.startsWith('-')) {
            sort[field.substring(1)] = -1;
          } else {
            sort[field] = 1;
          }
        }
      });
      return Object.keys(sort).length ? sort : { updatedAt: -1, createdAt: -1 };
    }
    return sortString;
  }

  if (typeof sortString !== 'string') {
    return { updatedAt: -1, createdAt: -1 };
  }

  if (sortString.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(sortString);
      if (typeof parsed === 'object' && parsed !== null) {
        return parsed;
      }
    } catch (_) {}
  }

  const sortFields = sortString.split(',');
  const sort = {};

  sortFields.forEach((field) => {
    const trimmed = field.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('-')) {
      sort[trimmed.substring(1)] = -1;
    } else {
      sort[trimmed] = 1;
    }
  });

  return Object.keys(sort).length ? sort : { updatedAt: -1, createdAt: -1 };
};

/**
 * Recursively converts object structures containing $regex into native RegExp instances
 */
const convertRegexObjects = (obj) => {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(convertRegexObjects);

  const result = {};
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if (val.$regex !== undefined) {
        result[key] = new RegExp(val.$regex, val.$options || '');
      } else {
        result[key] = convertRegexObjects(val);
      }
    } else {
      result[key] = val;
    }
  }
  return result;
};

/**
 * Parse filter object from query string
 * @param {string} filterString - JSON filter string
 * @returns {Object} Parsed filter object
 */
const parseFilter = (filterString) => {
  if (!filterString) {
    return {};
  }

  try {
    const parsed = JSON.parse(decodeURIComponent(filterString));
    return convertRegexObjects(parsed);
  } catch (e) {
    return {};
  }
};

/**
 * Validate and convert to ObjectId
 * @param {string} id - ID string
 * @returns {ObjectId|null} ObjectId or null if invalid
 */
const toObjectId = (id) => {
  if (mongoose.Types.ObjectId.isValid(id)) {
    return new mongoose.Types.ObjectId(id);
  }
  return null;
};

/**
 * Calculate pagination skip and limit
 * @param {number|string} page - Page number (1-based)
 * @param {number|string} limit - Items per page
 * @returns {Object} { skip, limit }
 */
const paginate = (page = 1, limit = 10) => {
  const pageNum = Math.max(1, parseInt(page) || 1);
  const limitNum = Math.max(1, Math.min(parseInt(limit) || 10, 100));
  const skip = (pageNum - 1) * limitNum;

  return { skip, limit: limitNum };
};

module.exports = {
  escapeRegex,
  buildSearchQuery,
  buildSortQuery,
  parseFilter,
  toObjectId,
  paginate,
};
