const mongoose = require('mongoose');

/**
 * Escape regex special characters
 * @param {string} str - String to escape
 * @returns {string} Escaped string
 */
const escapeRegex = (str) => {
  if (!str) return '';
  return String(str)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
};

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

// Operators a client may use inside ?filter= (comparison only: no $where, $expr, $function, $jsonSchema …)
const FILTER_OPERATORS = new Set(['$in', '$nin', '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$exists', '$regex', '$options']);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Whether a (dotted) path exists on a schema, walking into sub-document arrays ("items.qty") */
const schemaHasPath = (schema, key) => {
  if (!schema || !key) return false;
  if (schema.path(key)) return true;
  const parts = String(key).split('.');
  for (let i = 1; i < parts.length; i += 1) {
    const head = schema.path(parts.slice(0, i).join('.'));
    if (head) {
      if (head.schema) return schemaHasPath(head.schema, parts.slice(i).join('.'));
      return head.instance === 'Mixed';
    }
  }
  return false;
};

/**
 * Keep only what a client may filter on: known fields (never `status`, the soft-delete flag the server owns),
 * scalar values, lists, or comparison operators with scalar values. Anything else is dropped, so a filter can
 * neither read deleted documents nor run server-side expressions.
 * @param {Object} filter - parsed ?filter= JSON
 * @param {(key: string) => boolean} isAllowedKey
 * @returns {Object} safe query part
 */
const sanitizeFilter = (filter, isAllowedKey, depth = 0) => {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) return {};
  const out = {};
  Object.entries(filter).forEach(([key, value]) => {
    // The lists send their column filters as {$and: [preFilters, {$and: [...]}]}: a group of clauses is kept, each
    // clause sanitized by these same rules (an empty clause is dropped, never "match everything"); no other operator
    if ((key === '$and' || key === '$or') && depth < 4 && Array.isArray(value) && value.length <= 50) {
      const clauses = value.map((clause) => sanitizeFilter(clause, isAllowedKey, depth + 1)).filter((c) => Object.keys(c).length);
      if (clauses.length) out[key] = clauses;
      return;
    }
    if (typeof key !== 'string' || key.startsWith('$') || key === 'status' || key.includes('\0')) return;
    if (!isAllowedKey(key)) return;
    if (isScalar(value)) {
      out[key] = value;
      return;
    }
    if (Array.isArray(value)) {
      if (value.length && value.length <= 500 && value.every(isScalar)) out[key] = { $in: value };
      return;
    }
    if (typeof value !== 'object') return;
    const ops = sanitizeOps(value instanceof RegExp ? { $regex: value.source, $options: value.flags } : value);
    if (Object.keys(ops).length) out[key] = ops;
  });
  return out;
};

/**
 * A client's $regex as a safe pattern: the text is always escaped (never a client-written pattern: ReDoS), only these
 * shapes keep their meaning: "^text" (starts with), "text$", "^text$" (exact; the text may arrive escaped already) and
 * "^(A|B|C)" (one of these words, e.g. the plate lists' "^(Sent|complete|done)")
 */
const safeRegex = (pattern) => {
  const unescape = (s) => s.replace(/\\(.)/g, '$1');
  let body = pattern;
  let start = '';
  let end = '';
  if (body.startsWith('^')) { start = '^'; body = body.slice(1); }
  if (body.endsWith('$') && !body.endsWith('\\$')) { end = '$'; body = body.slice(0, -1); }
  const words = body.match(/^\(([^()]*\|[^()]*)\)$/);
  if (words) return `${start}(${words[1].split('|').map((w) => escapeRegex(unescape(w))).join('|')})${end}`;
  return `${start}${escapeRegex(unescape(body))}${end}`;
};

/** The operators of one field's condition, by the same rules ($not holds a $regex or a $size, e.g. "not empty") */
const sanitizeOps = (value, inNot = false) => {
  const ops = {};
  Object.entries(value).forEach(([op, v]) => {
    if (op === '$not') {
      if (inNot || !v || typeof v !== 'object') return;
      const inner = sanitizeOps(v instanceof RegExp ? { $regex: v.source, $options: v.flags } : v, true);
      if (inner.$regex !== undefined || inner.$size !== undefined) ops.$not = inner;
      return;
    }
    if (op === '$size') {
      if (Number.isInteger(v) && v >= 0) ops.$size = v;
      return;
    }
    if (!FILTER_OPERATORS.has(op)) return;
    if (op === '$in' || op === '$nin') {
      if (Array.isArray(v) && v.length <= 500 && v.every(isScalar)) ops[op] = v;
    } else if (op === '$regex') {
      if (typeof v === 'string' && v.length <= 200) ops.$regex = safeRegex(v);
    } else if (op === '$options') {
      if (typeof v === 'string' && /^[imsx]{0,4}$/.test(v)) ops.$options = v;
    } else if (op === '$exists') {
      ops.$exists = !!v;
    } else if (isScalar(v)) {
      ops[op] = v;
    }
  });
  if (ops.$options && ops.$regex === undefined) delete ops.$options;
  return ops;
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
  sanitizeFilter,
  schemaHasPath,
  toObjectId,
  paginate,
};
