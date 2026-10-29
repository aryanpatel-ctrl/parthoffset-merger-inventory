const mongoose = require('mongoose');
const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');
const { STATUS } = require('../config/constants');

const { parsePagination, buildPaginationResponse } = require('../utils/pagination');
const { buildSearchQuery, buildSortQuery, sanitizeFilter, schemaHasPath, escapeRegex } = require('../utils/queryBuilder');
// Dropdowns load every active master row at once; this only guards against a runaway collection
const DROPDOWN_MAX_LIMIT = 5000;
// Revoked / cancelled-with-reason rows (process approval documents): hidden from lists like deleted ones
const STATUS_REVOKED = 3;
// Note: createDeleteLog removed - audit logging now handled automatically by auditPlugin

// ============================================
// Request-side helpers (what a client may ask a list for)
// ============================================

// Fields of a user that never leave the server: never searched, selected, sorted or populated from a request
const SECRET_FIELDS = new Set(['password', 'refreshtoken', 'resettoken', 'resettokenexpiration', 'tokenversion']);
const isSecretPath = (path) => String(path || '')
  .split('.')
  .some((segment) => SECRET_FIELDS.has(segment.replace(/^[+-]/, '').toLowerCase()));
// A populated user brings only what the screens show (name, user name, e-mail …), never the secrets above
const USER_PUBLIC_SELECT = 'name userName email firstName lastName username profileImage department designation status';
const SECRET_EXCLUSION = ['-password', '-refreshToken', '-resetToken', '-resetTokenExpiration', '-tokenVersion'];
// A plain field name (dotted paths allowed): no operators, no "+field" (which would force a hidden field in)
const PLAIN_FIELD = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
const MAX_REQUEST_FIELDS = 50;

/** JSON from a query parameter (Express may or may not have decoded it already), or undefined */
const parseJsonParam = (raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch (e) {
    try {
      return JSON.parse(decodeURIComponent(raw));
    } catch (e2) {
      return undefined;
    }
  }
};

/** The SchemaType at a (dotted) path, walking into sub-document arrays; null when the schema has no such path */
const schemaPathOf = (schema, key) => {
  if (!schema || !key) return null;
  const direct = schema.path(key);
  if (direct) return direct;
  const parts = String(key).split('.');
  for (let i = 1; i < parts.length; i += 1) {
    const head = schema.path(parts.slice(0, i).join('.'));
    if (head && head.schema) return schemaPathOf(head.schema, parts.slice(i).join('.'));
    if (head) return null;
  }
  return null;
};

/** A model given as a name or a model, or null */
const modelFrom = (ref) => {
  let value = ref;
  if (typeof value === 'function' && !value.modelName) {
    try {
      value = value();
    } catch (e) {
      return null;
    }
  }
  if (value && typeof value === 'function' && value.modelName) return value;
  if (typeof value === 'string' && mongoose.models[value]) return mongoose.models[value];
  return null;
};

/** The model a path references (ref: 'User', [{ ref }], ref: () => 'X'), or null */
const refModelOf = (schema, key) => {
  const schemaPath = schemaPathOf(schema, key);
  if (!schemaPath) return null;
  return modelFrom(
    schemaPath.options?.ref
    || schemaPath.caster?.options?.ref
    || (Array.isArray(schemaPath.options?.type) ? schemaPath.options.type[0]?.ref : undefined)
  );
};

/** Split a projection string into its fields */
const selectFieldsOf = (select) => {
  if (!select || typeof select !== 'string') return [];
  return select.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
};

/**
 * The projection a populate may use: secrets never come back. A populated User gets USER_PUBLIC_SELECT unless an
 * inclusion list is given (the secrets are removed from it); any other target keeps its projection, with the
 * secrets excluded when it is not an inclusion list (harmless where those fields do not exist).
 */
const guardPopulateSelect = (select, refModel) => {
  const isUser = refModel?.modelName === 'User';
  if (select && typeof select === 'object' && !Array.isArray(select)) {
    const entries = Object.entries(select).filter(([k]) => !isSecretPath(k));
    const inclusion = entries.some(([k, v]) => k !== '_id' && (v === 1 || v === true));
    if (inclusion) return Object.fromEntries(entries);
    if (isUser) return USER_PUBLIC_SELECT;
    return { ...Object.fromEntries(entries), password: 0, refreshToken: 0, resetToken: 0, resetTokenExpiration: 0, tokenVersion: 0 };
  }
  const fields = selectFieldsOf(select).filter((f) => !isSecretPath(f));
  const forced = fields.filter((f) => f.startsWith('+'));
  const inclusion = fields.filter((f) => !f.startsWith('-') && !f.startsWith('+'));
  if (inclusion.length) return [...inclusion, ...forced].join(' ');
  if (isUser) return USER_PUBLIC_SELECT;
  const exclusion = fields.filter((f) => f.startsWith('-'));
  return [...exclusion, ...SECRET_EXCLUSION, ...forced].join(' ');
};

/** Populate input (string "a b", "a,b", array, object, or a mix) as a flat list of { path, ... } objects */
const toPopulateList = (input) => {
  if (!input) return [];
  if (typeof input === 'string') {
    return input.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean).map((path) => ({ path }));
  }
  if (Array.isArray(input)) return input.flatMap(toPopulateList);
  if (typeof input === 'object' && typeof input.path === 'string') {
    // { path: 'a b' } is two paths with the same options
    const paths = input.path.split(/\s+/).filter(Boolean);
    return paths.length > 1 ? paths.map((path) => ({ ...input, path })) : [input];
  }
  return [];
};

/**
 * One populate spec made safe. Service specs (trusted) keep every option, only their projection is guarded.
 * Request specs keep only path / select / populate: the path must exist on the schema, the projection is plain
 * field names, never secrets, and no `model`, `match`, `options` … from a client.
 */
const sanitizePopulateSpec = (spec, schema, fromRequest, depth = 0) => {
  if (!spec || typeof spec.path !== 'string' || !spec.path || depth > 4) return null;
  const { path } = spec;
  if (fromRequest) {
    if (!PLAIN_FIELD.test(path) || isSecretPath(path)) return null;
    if (schema && !schemaHasPath(schema, path)) return null;
  }
  const refModel = (!fromRequest && spec.model ? modelFrom(spec.model) : null) || (schema ? refModelOf(schema, path) : null);
  const out = fromRequest ? { path } : { ...spec };
  const requestedSelect = fromRequest
    ? selectFieldsOf(typeof spec.select === 'string' ? spec.select : '').filter((f) => PLAIN_FIELD.test(f)).join(' ') || undefined
    : spec.select;
  out.select = guardPopulateSelect(requestedSelect, refModel);
  if (spec.populate) {
    const nested = toPopulateList(spec.populate)
      .slice(0, MAX_REQUEST_FIELDS)
      .map((child) => sanitizePopulateSpec(child, refModel ? refModel.schema : null, fromRequest, depth + 1))
      .filter(Boolean);
    if (nested.length) out.populate = nested;
    else delete out.populate;
  }
  return out;
};

/** Add a query part without overwriting what is there (a second $or / same key goes into $and) */
const mergeClause = (target, clause) => {
  if (!clause || typeof clause !== 'object') return;
  Object.entries(clause).forEach(([key, value]) => {
    if (target[key] === undefined) target[key] = value;
    else if (key === '$and') target.$and = [...target.$and, ...value];
    else target.$and = [...(target.$and || []), { [key]: value }];
  });
};

/**
 * Date conditions for a search text on a date field: DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD (that day) or a year
 */
const buildDatePatternFilters = (field, needle) => {
  const toInt = (s) => {
    const n = parseInt(s, 10);
    return Number.isNaN(n) ? null : n;
  };
  const dayRange = (y, m, d) => {
    const start = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
    const end = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
    return Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ? null : { [field]: { $gte: start, $lte: end } };
  };
  const result = [];
  const parts = needle.split(/[-/]/).filter(Boolean);
  if (parts.length === 3) {
    // DD/MM/YYYY or DD-MM-YYYY
    const d = toInt(parts[0]);
    const m = toInt(parts[1]);
    const y = toInt(parts[2]);
    if (d && m && y && y > 1970 && d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      const range = dayRange(y, m, d);
      if (range) result.push(range);
    }
    // YYYY-MM-DD or YYYY/MM/DD
    const yyyy = toInt(parts[0]);
    const mm = toInt(parts[1]);
    const dd = toInt(parts[2]);
    if (yyyy && mm && dd && yyyy > 1970 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const range = dayRange(yyyy, mm, dd);
      if (range) result.push(range);
    }
  }
  // A year ("2024"): that whole year
  if (parts.length === 1 && /^\d+$/.test(needle)) {
    const year = toInt(needle);
    if (year && year > 1970 && year < 3000) {
      result.push({ [field]: { $gte: new Date(Date.UTC(year, 0, 1)), $lte: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)) } });
    }
  }
  return result;
};

/** Condition for one search text on one field, by the field's type (null when the text cannot match that type) */
const fieldSearchClause = (schema, field, needle) => {
  const instance = schemaPathOf(schema, field)?.instance;
  if (instance === 'Date') {
    const patterns = buildDatePatternFilters(field, needle);
    return patterns.length ? { $or: patterns } : null;
  }
  if (instance === 'Number') {
    const num = Number(needle);
    return Number.isFinite(num) ? { [field]: num } : null;
  }
  if (instance === 'ObjectId' || instance === 'ObjectID') {
    return mongoose.Types.ObjectId.isValid(needle) ? { [field]: new mongoose.Types.ObjectId(needle) } : null;
  }
  return { [field]: { $regex: escapeRegex(needle), $options: 'i' } };
};

/**
 * Base service class with common CRUD operations
 * Extend this class for entity-specific services
 */
class BaseService {
  /**
   * @param {Model} model - Mongoose model
   * @param {string} modelName - Model name for logging/messages
   * @param {Object} options - Service options
   */
  constructor(model, modelName, options = {}) {
    this.model = model;
    this.modelName = modelName;
    this.options = {
      searchFields: options.searchFields || ['name'],
      // Number fields matched exactly when the search text is a number (e.g. Paper GSM "300")
      numericSearchFields: options.numericSearchFields || [],
      // Dropdown (search-as-you-type) only: extra text fields searched word by word, and filler words ignored
      dropdownSearchFields: options.dropdownSearchFields || [],
      searchStopWords: options.searchStopWords || [],
      // [widthField, lengthField]: "23x36" in a dropdown search matches that exact size (either order)
      dropdownSizeFields: options.dropdownSizeFields || [],
      defaultPopulate: options.defaultPopulate || [],
      softDelete: options.softDelete !== false,
      // List (getAll) only: projection and populate for the rows; getById keeps the full defaultPopulate
      listSelect: options.listSelect || null,
      listPopulate: options.listPopulate || null,
      // GET /<master>/dropdown: the few fields the dropdowns read, sorted by `dropdownSort`
      dropdownSelect: options.dropdownSelect || null,
      dropdownSort: options.dropdownSort || null,
      dropdownPopulate: options.dropdownPopulate || [],
      // Optional: the only fields ?filter= may use (default: any field of the schema)
      filterableFields: options.filterableFields || null,
      // Soft-deleted rows reachable through the request: the list page's "Deleted" tab (?status=deleted /
      // ?status=2) and opening a deleted record read-only. Off unless the service turns it on: otherwise deleted
      // rows never come back to a client and a deleted document is "not found".
      showDeleted: options.showDeleted === true,
    };
  }

  /**
   * Filter that leaves out soft-deleted (2) and revoked (3) rows. { $in: [0, 1] } can use the { status, updatedAt }
   * index, { $nin } cannot; it is only used when every row has a status (the schema requires it or defaults it),
   * because { $in } would drop rows without one.
   */
  notDeletedFilter() {
    if (this._notDeleted) return this._notDeleted;
    const path = this.model.schema.path('status');
    const alwaysSet = !!path && path.instance === 'Number' &&
      (!!path.isRequired || path.defaultValue !== undefined);
    this._notDeleted = alwaysSet
      ? { $in: [STATUS.INACTIVE, STATUS.ACTIVE] }
      : { $nin: [STATUS.DELETED, STATUS_REVOKED] };
    return this._notDeleted;
  }

  /**
   * The `status` condition of a list. Default: not deleted / revoked. ?status=0 / 1 / 3: only that status.
   * Deleted rows (?status=2; ?status=deleted = everything not active) only when the service allows it
   * (options.showDeleted) or the calling service asks for them (getAll options.includeDeleted).
   * @returns {*} the condition for `status`, or undefined for none
   */
  listStatusFilter(status, options = {}) {
    const notDeleted = this.options.softDelete ? this.notDeletedFilter() : undefined;
    if (status === undefined || status === null || status === '' || status === 'all') return notDeleted;
    const deletedVisible = this.options.showDeleted === true || options.includeDeleted === true;
    if (String(status).trim().toLowerCase() === 'deleted') {
      return !this.options.softDelete || deletedVisible ? { $ne: STATUS.ACTIVE } : notDeleted;
    }
    const parsed = parseInt(status, 10);
    if (Number.isNaN(parsed)) return notDeleted;
    if (!this.options.softDelete) return parsed;
    if (parsed === STATUS.DELETED) return deletedVisible ? STATUS.DELETED : notDeleted;
    return parsed;
  }

  /**
   * Populate specs made safe (see sanitizePopulateSpec). Service specs keep their options; request specs
   * (fromRequest) are reduced to path / select / populate on known fields. Duplicate paths: the first wins.
   */
  safePopulate(input, { fromRequest = false } = {}) {
    const seen = new Set();
    const list = toPopulateList(input);
    return (fromRequest ? list.slice(0, MAX_REQUEST_FIELDS) : list)
      .map((spec) => sanitizePopulateSpec(spec, this.model.schema, fromRequest))
      .filter((spec) => {
        if (!spec || seen.has(spec.path)) return false;
        seen.add(spec.path);
        return true;
      });
  }

  /** ?select= from a client ("a,b c"): plain field names of this schema, never a secret; null when none */
  clientSelect(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const fields = raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
      .filter((f) => PLAIN_FIELD.test(f) && !isSecretPath(f) && (f === '_id' || schemaHasPath(this.model.schema, f)))
      .slice(0, MAX_REQUEST_FIELDS);
    return fields.length ? fields.join(' ') : null;
  }

  /** ?sort= made safe: plain field names (never a secret) with 1 / -1 */
  safeSort(raw) {
    const sort = buildSortQuery(raw);
    const safe = {};
    if (sort && typeof sort === 'object') {
      Object.entries(sort).forEach(([key, dir]) => {
        if (!PLAIN_FIELD.test(key) || isSecretPath(key)) return;
        const word = String(dir).toLowerCase();
        if (Number(dir) === 1 || word === 'asc' || word === 'ascending') safe[key] = 1;
        else if (Number(dir) === -1 || word === 'desc' || word === 'descending') safe[key] = -1;
      });
    }
    return Object.keys(safe).length ? safe : { updatedAt: -1, createdAt: -1 };
  }

  /** ?searchFields= (JSON list from the list pages): the fields a search may look in, never a secret */
  requestedSearchFields(raw) {
    const list = typeof raw === 'string' ? parseJsonParam(raw) : raw;
    if (!Array.isArray(list)) return [];
    return [...new Set(list)]
      .filter((f) => typeof f === 'string' && PLAIN_FIELD.test(f) && !isSecretPath(f))
      .slice(0, MAX_REQUEST_FIELDS);
  }

  /**
   * Search in the fields the list page names. Own fields match by type (text contains, number / id / date exact);
   * a field of a referenced document (e.g. product.productName) is looked up in that collection first and
   * matched by id, so paging and populate stay in MongoDB. Returns the condition, or null when no field applies.
   */
  async smartSearchFilter(search, fields, options = {}) {
    const needle = String(search || '').trim();
    if (!needle || !fields.length) return null;
    const { schema } = this.model;
    const maxScan = options.maxSearchScan || 5000;

    const clauses = [];
    const nestedGroups = new Map(); // first part (e.g. "product") → { model, fields: [...] }
    fields.forEach((field) => {
      const parts = field.split('.');
      const refModel = parts.length > 1 ? refModelOf(schema, parts[0]) : null;
      if (refModel) {
        if (!nestedGroups.has(parts[0])) nestedGroups.set(parts[0], { model: refModel, fields: [] });
        nestedGroups.get(parts[0]).fields.push(parts.slice(1).join('.'));
        return;
      }
      if (!schemaHasPath(schema, field)) return;
      const clause = fieldSearchClause(schema, field, needle);
      if (clause) clauses.push(clause);
    });

    for (const [firstPart, group] of nestedGroups.entries()) {
      const or = group.fields
        .filter((f) => schemaHasPath(group.model.schema, f))
        .map((f) => fieldSearchClause(group.model.schema, f, needle))
        .filter(Boolean);
      if (!or.length) continue; // eslint-disable-line no-continue
      try {
        // eslint-disable-next-line no-await-in-loop
        const ids = (await group.model.find({ $or: or }).select({ _id: 1 }).limit(maxScan).lean()).map((d) => d._id);
        clauses.push({ [firstPart]: { $in: ids } });
      } catch (err) {
        logger.warn(`Smart search: referenced model lookup failed for path="${firstPart}"`, { error: err.message });
      }
    }

    if (!clauses.length) return null;
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
  }

  /** { $or } matching the search text in searchFields (and numericSearchFields when it is a number), or null */
  searchFilter(search) {
    const text = String(search || '').trim();
    const query = buildSearchQuery(text, this.options.searchFields);
    if (!query) return null;
    const num = Number(text);
    if (text !== '' && Number.isFinite(num)) {
      this.options.numericSearchFields.forEach((field) => query.$or.push({ [field]: num }));
    }
    return query;
  }

  /**
   * Word-by-word search for dropdowns (what people type is the option label, e.g. "maplitho 70" or
   * "70 gsm 23x36"): EVERY word must match at least one field — searchFields + dropdownSearchFields as
   * text (anywhere, any case), numericSearchFields as an exact number. Filler words (searchStopWords, e.g.
   * "gsm") are ignored and sizes like 23x36 / 23×36 are split into two words. Returns null for no words.
   */
  wordSearchFilter(search) {
    const stop = new Set(this.options.searchStopWords.map((w) => String(w).toLowerCase()));
    let text = String(search || '').toLowerCase();
    const clauses = [];
    // "23x36" / "23 × 36" on a model with size fields: that exact width and length, in either order
    const [widthField, lengthField] = this.options.dropdownSizeFields;
    if (widthField && lengthField) {
      const exact = (n) => ({ $regex: `^\\s*${escapeRegex(n)}(\\.0*)?\\s*$`, $options: 'i' });
      text = text.replace(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/g, (m, a, b) => {
        clauses.push({ $or: [
          { [widthField]: exact(a), [lengthField]: exact(b) },
          { [widthField]: exact(b), [lengthField]: exact(a) },
        ] });
        return ' ';
      });
    }
    const words = text
      .replace(/(\d)\s*[x×*]\s*(\d)/g, '$1 $2')
      .split(/[\s,/–-]+/)
      .map((w) => w.trim())
      .filter((w) => w && !stop.has(w));
    if (!words.length && !clauses.length) return null;
    const textFields = [...new Set([...this.options.searchFields, ...this.options.dropdownSearchFields])];
    words.forEach((word) => {
      const or = textFields.map((field) => ({ [field]: { $regex: escapeRegex(word), $options: 'i' } }));
      const num = Number(word);
      if (Number.isFinite(num)) this.options.numericSearchFields.forEach((field) => or.push({ [field]: num }));
      clauses.push({ $or: or });
    });
    return clauses.length === 1 ? clauses[0] : { $and: clauses };
  }

  /**
   * Light list for dropdowns: only the fields in `dropdownSelect`, no count, no pagination.
   * @param {Object} query - status: 1 (default, active only) | 'all' (active + inactive) | 0;
   *                         limit: optional cap (max DROPDOWN_MAX_LIMIT);
   *                         search: optional text (searchFields, as the list endpoint) for search-as-you-type;
   *                         ids: optional comma list of _ids (a selected value's label)
   * @param {Object} extraFilter - fixed conditions a service adds (e.g. allowed categories)
   * @returns {Promise<Array>}
   */
  async getDropdown(query = {}, extraFilter = {}) {
    const filter = { ...extraFilter };
    if (query.status === 'all') filter.status = { $in: [STATUS.INACTIVE, STATUS.ACTIVE] };
    else if (String(query.status) === '0') filter.status = STATUS.INACTIVE;
    else filter.status = STATUS.ACTIVE;
    if (query.search) Object.assign(filter, this.wordSearchFilter(query.search) || {});
    if (query.ids) {
      const ids = String(query.ids).split(',').map((v) => v.trim()).filter((v) => mongoose.Types.ObjectId.isValid(v));
      filter._id = { $in: ids };
    }

    const requested = parseInt(query.limit, 10);
    const limit = Number.isFinite(requested) && requested > 0
      ? Math.min(requested, DROPDOWN_MAX_LIMIT)
      : DROPDOWN_MAX_LIMIT;

    let mongoQuery = this.model.find(filter)
      .select(this.options.dropdownSelect || '_id name status')
      .sort(this.options.dropdownSort || { name: 1 })
      .limit(limit);
    this.safePopulate(this.options.dropdownPopulate || []).forEach((p) => {
      mongoQuery = mongoQuery.populate(p);
    });
    return mongoQuery.lean();
  }

  /**
   * Create new document
   * @param {Object} data - Document data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  async create(data, userId = null) {
    const docData = {
      ...data,
      status: STATUS.ACTIVE,
    };

    if (userId) {
      docData.createdBy = userId;
      docData.updatedBy = userId;
    }

    const doc = await this.model.create(docData);

    logger.info(`${this.modelName} created`, {
      id: doc._id,
      userId,
    });

    return doc;
  }

  /**
   * Get all documents with pagination, search, filter
   * @param {Object} rawQuery - Request query: page, limit, status, search, searchFields, filter, sort, join,
   *                            populate (JSON; "[]" = none), select
   * @param {Object} options - From the service, never the request: populate, select, where, includeDeleted,
   *                           maxSearchScan
   * @returns {Promise<Object>} { data, pagination }
   */
  async getAll(rawQuery = {}, options = {}) {
    // A repeated parameter (?sort=a&sort=b) arrives as an array: the first value counts
    const query = { ...rawQuery };
    ['page', 'limit', 'status', 'search', 'filter', 'sort', 'join', 'select', 'populate'].forEach((key) => {
      if (Array.isArray(query[key])) query[key] = query[key][0];
      if (query[key] !== undefined && query[key] !== null && typeof query[key] === 'object') delete query[key];
    });
    if (query.searchFields && typeof query.searchFields === 'object' && !Array.isArray(query.searchFields)) {
      delete query.searchFields;
    }
    const { page, limit, skip } = parsePagination(query);

    // Status: not deleted / revoked unless asked for (listStatusFilter)
    const dbQuery = {};
    const statusFilter = this.listStatusFilter(query.status, options);
    if (statusFilter !== undefined) dbQuery.status = statusFilter;

    // Search: in the fields the list page names (?searchFields=["no","product.productName"]), else the service's
    if (query.search) {
      const requestedFields = this.requestedSearchFields(query.searchFields);
      let searchQuery = null;
      if (requestedFields.length) {
        try {
          searchQuery = await this.smartSearchFilter(query.search, requestedFields, options);
        } catch (err) {
          logger.warn('Smart search failed, falling back to the service search fields', { error: err.message });
        }
      }
      mergeClause(dbQuery, searchQuery || this.searchFilter(query.search));
    }

    // Handle filter: only known fields with plain values or comparison operators (never `status`, never
    // server-side expressions). A service may narrow the fields with options.filterableFields.
    if (query.filter) {
      const parsed = parseJsonParam(query.filter);
      const allowed = Array.isArray(this.options.filterableFields) ? new Set(this.options.filterableFields) : null;
      // Never a secret (password hash, tokens): a range filter on it plus the list's total would read the hash
      // character by character (review finding 2026-10-29); ?sort= is refused the same way in safeSort
      const isAllowedKey = (key) => !isSecretPath(key) && (allowed ? allowed.has(key) : schemaHasPath(this.model.schema, key));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        mergeClause(dbQuery, sanitizeFilter(parsed, isAllowedKey));
      }
    }

    // A condition the service itself adds (never from the request), so it is not run through the request
    // sanitizer: e.g. the categories an order may use, matched by a server-side pattern
    if (options.where && Object.keys(options.where).length) {
      dbQuery.$and = [...(dbQuery.$and || []), options.where];
    }

    // Build sort
    const sort = this.safeSort(query.sort);

    // Populate: the service's (options.populate), else the list page's ?populate= (JSON list; "[]" = none),
    // else listPopulate / defaultPopulate. A populated user never brings his password or tokens.
    let populate;
    const requestedPopulate = options.populate ? undefined : parseJsonParam(query.populate);
    if (options.populate) {
      populate = this.safePopulate(options.populate);
    } else if (requestedPopulate && typeof requestedPopulate === 'object') {
      populate = this.safePopulate(requestedPopulate, { fromRequest: true });
    } else {
      populate = this.safePopulate(this.options.listPopulate || this.options.defaultPopulate || []);
    }

    // Handle join query parameter (e.g., ?join=createdBy or ?join=createdBy,updatedBy): a path the service
    // populates by default keeps that populate; any other reference of the schema is populated (guarded)
    if (query.join) {
      const configured = toPopulateList([...(this.options.listPopulate || []), ...(this.options.defaultPopulate || [])]);
      const existingPaths = new Set(populate.map((p) => p.path));
      String(query.join).split(',').map((f) => f.trim()).filter(Boolean).slice(0, MAX_REQUEST_FIELDS).forEach((field) => {
        if (existingPaths.has(field)) return;
        const match = configured.find((p) => p.path === field);
        const [spec] = match ? this.safePopulate([match]) : this.safePopulate([{ path: field }], { fromRequest: true });
        if (spec) {
          populate.push(spec);
          existingPaths.add(spec.path);
        }
      });
    }

    // Execute query (standard path)
    let mongoQuery = this.model.find(dbQuery).sort(sort).skip(skip).limit(limit);

    populate.forEach((p) => {
      mongoQuery = mongoQuery.populate({
        ...p,
        match: { _id: { $exists: true }, ...(p.match || {}) },
      });
    });

    // Projection: the service's, else the list page's ?select= (known fields, never secrets), else listSelect
    const select = options.select || this.clientSelect(query.select) || this.options.listSelect;
    if (select) {
      mongoQuery = mongoQuery.select(select);
    }

    // Get data and count - with fallback for populate errors
    let data;
    let total;
    try {
      [data, total] = await Promise.all([mongoQuery.lean(), this.model.countDocuments(dbQuery)]);
    } catch (populateError) {
      // If populate fails (invalid ObjectId references), try without populate
      logger.warn(`${this.modelName} list: populate failed, returning rows without populated fields`, {
        error: populateError.message,
      });
      let fallbackQuery = this.model.find(dbQuery).sort(sort).skip(skip).limit(limit);
      if (select) fallbackQuery = fallbackQuery.select(select);

      [data, total] = await Promise.all([fallbackQuery.lean(), this.model.countDocuments(dbQuery)]);
    }

    await this._hydratePlateLogs(data);

    return {
      data,
      pagination: buildPaginationResponse(total, page, limit),
    };
  }

  /**
   * Get document by ID
   * @param {string} id - Document ID
   * @param {Object} options - populate, select; includeDeleted (a deleted record, read-only); strictActive
   *                           (never a deleted one)
   * @returns {Promise<Document>}
   */
  async getById(id, options = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }
    let query = this.model.findById(id);

    this.safePopulate(options.populate || this.options.defaultPopulate || []).forEach((p) => {
      query = query.populate(p);
    });

    if (options.select) {
      query = query.select(options.select);
    }

    const doc = await query;

    if (!doc) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }

    // A soft-deleted record is "not found", unless the service shows deleted records read-only for audit and
    // history (options.showDeleted, or the caller's includeDeleted); strictActive always refuses it
    if (this.options.softDelete && doc.status === STATUS.DELETED) {
      const viewable = (this.options.showDeleted === true || options.includeDeleted === true) && !options.strictActive;
      if (!viewable) throw ApiError.notFound(`${this.modelName} not found`);
    }

    await this._hydratePlateLogs(doc);
    return doc;
  }

  /**
   * Hydrate missing or generic performedByName in plateLogs array using stored performedBy ObjectId
   */
  async _hydratePlateLogs(doc) {
    if (!doc) return doc;
    if (Array.isArray(doc)) {
      await Promise.all(doc.map((d) => this._hydratePlateLogs(d)));
      return doc;
    }
    const plateLogs = doc.plateLogs || (doc._doc && doc._doc.plateLogs);
    if (!plateLogs || !Array.isArray(plateLogs) || plateLogs.length === 0) {
      return doc;
    }
    let modified = false;
    try {
      const User = mongoose.model('User');
      for (const log of plateLogs) {
        if ((!log.performedByName || log.performedByName === 'User') && log.performedBy) {
          // eslint-disable-next-line no-await-in-loop
          const userDoc = await User.findById(log.performedBy).select('name userName firstName lastName username');
          if (userDoc) {
            const foundName = userDoc.name || userDoc.userName || `${userDoc.firstName || ''} ${userDoc.lastName || ''}`.trim() || userDoc.username;
            if (foundName) {
              log.performedByName = foundName;
              if (log._doc) log._doc.performedByName = foundName;
              modified = true;
            }
          }
        }
      }
      if (modified) {
        const plainLogs = plateLogs.map((l) => (l.toObject ? l.toObject() : { ...l }));
        await this.model.findByIdAndUpdate(doc._id, { $set: { plateLogs: plainLogs } });
      }
    } catch (e) {
      // ignore lookup error
    }
    return doc;
  }

  /**
   * Update document by ID
   * @param {string} id - Document ID ("<id>__sub_<n>" rows of a list resolve to <id>)
   * @param {Object} data - Update data; _editReasons / editReasons / reasonForEdit…: logged on plateLogs
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Document>}
   */
  async update(id, data, userId = null) {
    const cleanTargetId = typeof id === 'string' ? id.split('__sub_')[0].trim() : String(id || '').trim();
    if (!cleanTargetId || !mongoose.Types.ObjectId.isValid(cleanTargetId)) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }
    const updateData = { ...data };

    if (userId) {
      updateData.updatedBy = userId;
    }

    // Remove fields that shouldn't be updated directly via top-level $set
    delete updateData._id;
    delete updateData.createdAt;
    delete updateData.createdBy;
    delete updateData.plateLogs;
    // The version the client loaded (the validate middleware keeps it for the optimistic-concurrency check) is
    // never written back: the server owns the version
    delete updateData.__v;
    if (updateData.$set) {
      delete updateData.$set.plateLogs;
      delete updateData.$set.__v;
    }

    // Handle editReasons audit trail logging if provided
    const editReasons = updateData._editReasons || updateData.editReasons || updateData.reasonForEditing || updateData.reasonForEdit || updateData.editReason;
    delete updateData._editReasons;
    delete updateData.editReasons;

    let reasonsStr = null;
    let pushLogEntry = null;

    if (editReasons && (Array.isArray(editReasons) ? editReasons.length > 0 : String(editReasons).trim())) {
      reasonsStr = Array.isArray(editReasons) ? editReasons.join(', ') : String(editReasons);

      let userName = 'User';
      let userRole = 'User';

      let actualUserId = userId;
      if (typeof userId === 'object' && userId !== null) {
        if (userId.name) userName = userId.name;
        actualUserId = userId._id || userId.id || userId;
      }

      if (actualUserId) {
        try {
          const User = mongoose.model('User');
          const userDoc = await User.findById(actualUserId);
          if (userDoc) {
            userName = userDoc.name || userDoc.userName || `${userDoc.firstName || ''} ${userDoc.lastName || ''}`.trim() || userDoc.username || userName;
            userRole = userDoc.roles?.[0]?.roleName || userDoc.role || 'User';
          }
        } catch (e) {
          // ignore lookup error
        }
      }

      pushLogEntry = {
        action: 'Record Re-opened for Edit',
        performedBy: actualUserId,
        performedByName: userName,
        performedByRole: userRole,
        comments: reasonsStr,
        timestamp: new Date(),
      };
    }

    // If model supports plateLogs, include the push in the main update query atomically
    if (pushLogEntry && this.model.schema.path('plateLogs')) {
      updateData.$push = updateData.$push || {};
      updateData.$push.plateLogs = pushLogEntry;
    }

    const normalizeComment = (c) => {
      if (!c) return '';
      if (Array.isArray(c)) return c.map((s) => String(s).trim()).filter(Boolean).join(', ').toLowerCase();
      return String(c).split(',').map((s) => s.trim()).filter(Boolean).join(', ').toLowerCase();
    };
    // The same reasons were logged by this edit a moment ago (the list page saves them before the form does)
    const alreadyLogged = (doc) => {
      const targetNorm = normalizeComment(reasonsStr);
      return (doc.plateLogs || []).some((log) => {
        if (log.action !== 'Record Re-opened for Edit') return false;
        if (normalizeComment(log.comments) !== targetNorm) return false;
        if (log.timestamp) {
          return Math.abs(Date.now() - new Date(log.timestamp).getTime()) < 10000;
        }
        return false;
      });
    };

    if (Object.keys(updateData).length === 0) {
      let doc = await this.model.findById(cleanTargetId);
      if (!doc) {
        throw ApiError.notFound(`${this.modelName} not found`);
      }
      if (pushLogEntry && !alreadyLogged(doc)) {
        doc = await this.model.findByIdAndUpdate(
          cleanTargetId,
          { $push: { plateLogs: pushLogEntry } },
          { new: true, skipAudit: true }
        );
      }
      return doc;
    }

    let doc;
    try {
      const queryOptions = { new: true, runValidators: true, reason: reasonsStr, userId, context: { userId, reason: reasonsStr } };
      doc = await this.model.findByIdAndUpdate(cleanTargetId, updateData, queryOptions);
    } catch (updateErr) {
      if (updateErr.name === 'ValidationError' || updateErr.name === 'CastError') {
        // Saved again without the schema validators (records that no longer pass them): logged so it is seen
        logger.warn(`${this.modelName} update: validation failed, saved without validators`, {
          id: cleanTargetId,
          error: updateErr.message,
        });
        const queryOptionsNoVal = { new: true, runValidators: false, reason: reasonsStr, userId, context: { userId, reason: reasonsStr } };
        doc = await this.model.findByIdAndUpdate(cleanTargetId, updateData, queryOptionsNoVal);
      } else {
        throw updateErr;
      }
    }

    if (!doc) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }
    if (pushLogEntry && !alreadyLogged(doc)) {
      doc = await this.model.findByIdAndUpdate(
        cleanTargetId,
        { $push: { plateLogs: pushLogEntry } },
        { new: true }
      );
    }

    logger.info(`${this.modelName} updated`, {
      id: doc._id,
      userId,
    });

    await this._hydratePlateLogs(doc);
    return doc;
  }

  /**
   * Soft delete document by ID: logged as a cancel with its reason, which is also kept on cancelReason
   * @param {string} id - Document ID
   * @param {string} userId - Deleting user's ID
   * @param {string} reason - Deletion reason
   * @returns {Promise<Document>}
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    let doc;

    if (this.options.softDelete) {
      const context = { reason, userId, action: 'CANCEL', isCancel: true };
      const query = this.model.findByIdAndUpdate(
        id,
        {
          status: STATUS.DELETED,
          cancelReason: reason,
          ...(userId && { updatedBy: userId }),
        },
        {
          new: true,
          context, // Pass reason and cancel flag to audit plugin
        }
      );
      query._context = context; // Ensure it's not stripped by mongoose options
      doc = await query;
    } else {
      const query = this.model.findByIdAndDelete(id, {
        context: { reason, userId }, // Pass reason to audit plugin
      });
      query._context = { reason, userId };
      doc = await query;
    }

    if (!doc) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }

    // Note: Audit logging handled automatically by auditPlugin

    logger.info(`${this.modelName} deleted`, {
      id: doc._id,
      userId,
      reason,
      softDelete: this.options.softDelete,
    });

    return doc;
  }

  /**
   * Hard delete document (permanent)
   * @param {string} id - Document ID
   * @param {string} userId - Deleting user's ID
   * @param {string} reason - Deletion reason
   * @returns {Promise<Document>}
   */
  async hardDelete(id, userId = null, reason = 'Permanent deletion') {
    const query = this.model.findByIdAndDelete(id, {
      context: { reason, userId }, // Pass reason to audit plugin
    });
    query._context = { reason, userId };
    const doc = await query;

    if (!doc) {
      throw ApiError.notFound(`${this.modelName} not found`);
    }

    // Note: Audit logging handled automatically by auditPlugin

    logger.warn(`${this.modelName} permanently deleted`, { id, reason });

    return doc;
  }

  /**
   * Check if document exists
   * @param {Object} query - Query object
   * @returns {Promise<boolean>}
   */
  async exists(query) {
    const result = await this.model.exists(query);
    return !!result;
  }

  /**
   * Count documents matching query
   * @param {Object} query - Query object
   * @returns {Promise<number>}
   */
  async count(query = {}) {
    return this.model.countDocuments(query);
  }

  /**
   * Find one document matching query
   * @param {Object} query - Query object
   * @param {Object} options - Query options
   * @returns {Promise<Document|null>}
   */
  async findOne(query, options = {}) {
    let mongoQuery = this.model.findOne(query);

    if (options.populate) {
      this.safePopulate(options.populate).forEach((p) => {
        mongoQuery = mongoQuery.populate(p);
      });
    }

    if (options.select) {
      mongoQuery = mongoQuery.select(options.select);
    }

    return mongoQuery;
  }
}

module.exports = BaseService;
module.exports.isSecretPath = isSecretPath;
