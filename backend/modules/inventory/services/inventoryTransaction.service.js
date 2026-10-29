const InventoryTransaction = require('../models/inventoryTransaction.model');
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { STATUS } = require('../../../core/config/constants');

// Page size is capped: a list request can never ask for the whole ledger at once
const MAX_LIMIT = 100;
const pageOf = (page) => Math.max(1, parseInt(page, 10) || 1);
const limitOf = (limit, def) => Math.min(MAX_LIMIT, Math.max(1, parseInt(limit, 10) || def));
// Sort only by these fields (a "-" in front = newest / largest first)
const SORTABLE = ['transactionDate', 'createdAt', 'transactionId', 'quantity', 'value', 'transactionType', 'itemName'];
const sortOf = (sort) => {
  // Ledger order (createdAt) by default, newest first; a list's "-updatedAt" default means the same
  const text = String(sort || '-createdAt').trim();
  const field = text.replace(/^-/, '');
  return SORTABLE.includes(field) ? { [field]: text.startsWith('-') ? -1 : 1, _id: -1 } : { createdAt: -1, _id: -1 };
};
const dateOf = (value, name) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw ApiError.badRequest(`${name} is not a valid date`);
  return date;
};
const { escapeRegex } = require('./shared');
const { dayStart, dayEnd, todayIst, startOfIstDay } = require('./stockDates');
const { parseFilter, sanitizeFilter, schemaHasPath } = require('../../../core/utils/queryBuilder');

// The bin a row moved in or out of: the list's "Bin" column filters on either side's name
const VIRTUAL_PATHS = { locationName: ['fromLocationName', 'toLocationName'] };
const LOCATION_SELECT = 'fullName locationCode';
const IST = '+05:30';

/** Every plain clause of a (possibly nested) {$and: [...]} filter, as the list sends it ({$and: [pre, {$and: [...]}]}) */
const clausesOf = (filter, depth = 0) => {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter) || depth > 4) return [];
  const out = [];
  const plain = {};
  Object.entries(filter).forEach(([key, value]) => {
    if (key === '$and' && Array.isArray(value)) value.slice(0, 50).forEach((part) => out.push(...clausesOf(part, depth + 1)));
    else plain[key] = value;
  });
  Object.entries(plain).forEach(([key, value]) => out.push({ [key]: value }));
  return out;
};

/**
 * A date column typed as text ("2026-10-19" or "2026-10") means that day / month (India time), not one instant:
 * eq / contains / startsWith on transactionDate / postingDate become a range; anything else on a date is left to
 * sanitizeFilter (gte / lte with a date string still work).
 */
const dateClause = (key, value) => {
  const text = typeof value === 'string' ? value
    : value && typeof value === 'object' && typeof (value.$eq ?? value.$regex) === 'string' ? String(value.$eq ?? value.$regex).replace(/^\^/, '') : null;
  const match = text && /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text.trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const from = new Date(`${y}-${m}-${d || '01'}T00:00:00.000${IST}`);
  if (Number.isNaN(from.getTime())) return null;
  const to = new Date(from);
  if (d) to.setUTCDate(to.getUTCDate() + 1);
  else to.setUTCMonth(to.getUTCMonth() + 1);
  return { [key]: { $gte: from, $lt: to } };
};

/**
 * The list's column filters (?filter=<JSON>), made safe: only real ledger fields (plus the Bin name), comparison
 * operators with plain values (sanitizeFilter: no $where / $expr / $function), never the soft-delete status.
 */
const columnFilters = (raw) => {
  const parsed = typeof raw === 'string' ? parseFilter(raw) : raw;
  const isAllowedKey = (key) => schemaHasPath(InventoryTransaction.schema, key);
  // "Starts with" arrives as ^text: keep the anchor, escape the text (sanitizeFilter escapes the whole pattern)
  const safeOf = (key, value) => {
    const anchored = value && typeof value === 'object' && typeof value.$regex === 'string' && value.$regex.startsWith('^');
    const safe = sanitizeFilter({ [key]: anchored ? { ...value, $regex: value.$regex.slice(1) } : value }, isAllowedKey);
    if (anchored && safe[key] && safe[key].$regex !== undefined) safe[key].$regex = `^${safe[key].$regex}`;
    return safe;
  };
  const parts = [];
  clausesOf(parsed).forEach((clause) => {
    const [key, value] = Object.entries(clause)[0];
    if (typeof key !== 'string' || key.startsWith('$')) return;
    if (VIRTUAL_PATHS[key]) {
      const sides = VIRTUAL_PATHS[key]
        .map((path) => safeOf(path, value))
        .filter((part) => Object.keys(part).length);
      // "is not X" must hold on both sides; any other test on either side
      const negative = value && typeof value === 'object' && (value.$ne !== undefined || value.$nin !== undefined);
      if (sides.length) parts.push(negative ? { $and: sides } : { $or: sides });
      return;
    }
    const path = isAllowedKey(key) ? InventoryTransaction.schema.path(key) : null;
    if (path && path.instance === 'Date') {
      const range = dateClause(key, value);
      if (range) { parts.push(range); return; }
      if (value && typeof value === 'object' && value.$regex !== undefined) return; // text search on a date: nothing to match
    }
    const safe = safeOf(key, value);
    if (Object.keys(safe).length) parts.push(safe);
  });
  return parts;
};

/**
 * Inventory Transaction Service
 * Handles business logic for inventory transaction audit log
 */

/**
 * Get all transactions with pagination and filters
 */
const getAll = async (query = {}) => {
  const {
    sort = '-createdAt',
    search,
    transactionType,
    itemType,
    fromDate,
    toDate,
    inventoryStock,
    location,
    batchNumber,
  } = query;

  const filter = {};
  const and = [];

  // Search by transactionId, itemName, referenceNumber
  if (search) {
    const pattern = escapeRegex(search);
    filter.$or = [
      { transactionId: { $regex: pattern, $options: 'i' } },
      { itemName: { $regex: pattern, $options: 'i' } },
      { referenceNumber: { $regex: pattern, $options: 'i' } },
    ];
  }

  // Filter by transaction type
  if (transactionType) {
    filter.transactionType = transactionType;
  }

  // Filter by item type
  if (itemType) {
    filter.itemType = itemType;
  }

  // One stock row (item + bin + batch), one bin (in or out of it), one batch
  if (inventoryStock) {
    if (!mongoose.isValidObjectId(inventoryStock)) throw ApiError.badRequest('Invalid stock id');
    filter.inventoryStock = inventoryStock;
  }
  if (location) {
    if (!mongoose.isValidObjectId(location)) throw ApiError.badRequest('Invalid location id');
    and.push({ $or: [{ location }, { fromLocation: location }, { toLocation: location }] });
  }
  if (batchNumber && typeof batchNumber === 'string') filter.batchNumber = batchNumber.trim();

  // What happened (movementType; older entries only have transactionType), the document kind, hide cancelled
  if (query.movementType && typeof query.movementType === 'string') {
    const types = query.movementType.split(',').map((t) => t.trim()).filter(Boolean);
    and.push({ $or: [{ movementType: { $in: types } }, { movementType: null, transactionType: { $in: types } }] });
  }
  if (query.referenceType && typeof query.referenceType === 'string') {
    const kinds = query.referenceType === 'GRN' ? ['GRN', 'GoodsReceiptNote'] : query.referenceType.split(',').map((t) => t.trim());
    and.push({ referenceType: { $in: kinds } });
  }
  if (query.cancelled === 'hide') and.push({ isCancelled: { $ne: true } });
  // One item (Stock Balance item page): all its lots, by master or by type + name
  if (query.itemRef && typeof query.itemRef === 'string') {
    const [type, ...rest] = decodeURIComponent(query.itemRef).split('/');
    const ref = rest.join('/');
    const rowFilter = mongoose.isValidObjectId(ref) ? { item: ref } : { item: null, itemType: type, itemName: { $regex: `^${escapeRegex(ref.replace(/^~/, ''))}$`, $options: 'i' } };
    const lots = await mongoose.model('InventoryStock').find(rowFilter).select('_id').lean();
    and.push({ inventoryStock: { $in: lots.map((l) => l._id) } });
  }

  // The list's column filters
  if (query.filter) and.push(...columnFilters(query.filter));
  if (and.length) filter.$and = and;

  // Filter by date range
  if (fromDate || toDate) {
    filter.transactionDate = {};
    // Whole days in India (stockDates): a date without a time runs from the start of fromDate to the END of toDate
    if (fromDate) {
      dateOf(fromDate, 'From date');
      filter.transactionDate.$gte = dayStart(fromDate);
    }
    if (toDate) {
      dateOf(toDate, 'To date');
      filter.transactionDate.$lte = dayEnd(toDate);
    }
  }

  const page = pageOf(query.page);
  const limit = limitOf(query.limit, 10);
  const skip = (page - 1) * limit;

  const [transactions, total] = await Promise.all([
    InventoryTransaction.find(filter)
      .populate('transactionBy', 'name email')
      .populate('inventoryStock', 'itemName itemCode')
      .populate('location', LOCATION_SELECT)
      .populate('fromLocation', LOCATION_SELECT)
      .populate('toLocation', LOCATION_SELECT)
      .sort(sortOf(sort))
      .skip(skip)
      .limit(limit)
      .lean(),
    InventoryTransaction.countDocuments(filter),
  ]);

  return {
    // Bin balance after each entry, signed value, item page, reversal pair (ledgerView)
    data: await require('./ledgerView').enrich(transactions),
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  };
};

/**
 * Get transaction by ID
 */
const getById = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw ApiError.badRequest('Invalid transaction id');
  const transaction = await InventoryTransaction.findById(id)
    .populate('transactionBy', 'name email')
    .populate('inventoryStock', 'itemName itemCode itemType')
    .populate('location', LOCATION_SELECT)
    .populate('fromLocation', LOCATION_SELECT)
    .populate('toLocation', LOCATION_SELECT)
    .lean();

  if (!transaction) {
    throw ApiError.notFound('Transaction not found');
  }

  return transaction;
};

/**
 * Get transactions by item (stock)
 */
const getByItem = async (stockId, query = {}) => {
  if (!mongoose.isValidObjectId(stockId)) throw ApiError.badRequest('Invalid stock id');
  const page = pageOf(query.page);
  const limit = limitOf(query.limit, 20);
  const skip = (page - 1) * limit;

  const [transactions, total] = await Promise.all([
    InventoryTransaction.find({ inventoryStock: stockId })
      .populate('transactionBy', 'name')
      .sort('-transactionDate')
      .skip(skip)
      .limit(parseInt(limit))
      .lean(),
    InventoryTransaction.countDocuments({ inventoryStock: stockId }),
  ]);

  return {
    data: transactions,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  };
};

/**
 * Get transaction stats
 */
const getStats = async () => {
  // Today and this month in India (the server clock may run in UTC)
  const day = todayIst();
  const today = startOfIstDay(day);
  const thisMonth = startOfIstDay(`${day.slice(0, 7)}-01`);

  const [
    total,
    todayCount,
    thisMonthCount,
    byType,
  ] = await Promise.all([
    InventoryTransaction.countDocuments(),
    InventoryTransaction.countDocuments({ transactionDate: { $gte: today } }),
    InventoryTransaction.countDocuments({ transactionDate: { $gte: thisMonth } }),
    InventoryTransaction.aggregate([
      {
        $group: {
          _id: '$transactionType',
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  // Convert byType array to object
  const typeStats = {};
  byType.forEach((item) => {
    typeStats[item._id] = item.count;
  });

  return {
    total,
    todayCount,
    thisMonthCount,
    grn: typeStats.grn || 0,
    issue: typeStats.issue || 0,
    return: typeStats.return || 0,
    adjustment: typeStats.adjustment || 0,
    jobWorkOut: typeStats.job_work_out || 0,
    jobWorkIn: typeStats.job_work_in || 0,
    transfer: typeStats.transfer || 0,
  };
};

module.exports = {
  columnFilters,
  getAll,
  getById,
  getByItem,
  getStats,
};
