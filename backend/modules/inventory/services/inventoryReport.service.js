const mongoose = require('mongoose');
const InventoryStock = require('../models').InventoryStock;
const InventoryTransaction = require('../models').InventoryTransaction;
const PurchaseOrder = require('../models').PurchaseOrder;
const GRN = require('../models').GRN;
const MaterialRequisition = require('../models').MaterialRequisition;
const MaterialIssue = require('../models').MaterialIssue;
const ApiError = require('../../../core/utils/ApiError');
const { paginate } = require('../../../core/utils/queryBuilder');
const { HTTP_STATUS } = require('../../../core/config/constants');
const { companyTz } = require('../../../core/utils/businessDate');
const { dayStart, dayEnd, calendarDayOf, istDayOf } = require('./stockDates');

// Ledger rows that are real movements in a period: not the opening balance rows (stock that was already there when
// the ledger started) and not cancelled pairs WITHIN the period (a cancelled row and its reversal add up to zero
// there, so counting them would show goods coming in and going out that never moved). A pair split by the period's
// edge counts on each side: a receipt on the 5th cancelled on the 10th is in on the 5th and out on the 10th, as the
// "as on" balances say (cancelledPairsWithin)
const REAL_MOVEMENT = { isOpening: { $ne: true } };

/**
 * Ids of the cancelled ledger rows whose pair (the original and its reversal) both fall in the period: left out of
 * the period's movement figures (two queries, whatever the period)
 * @param {Object} period - transactionDate condition ({ $gte, $lte })
 * @param {Object} [match] - the report's other conditions (item type, bin, ...)
 */
const cancelledPairsWithin = async (period, match = {}) => {
  const cancelled = await InventoryTransaction.find({ ...match, transactionDate: period, isCancelled: true })
    .select('_id reversalOf').lean();
  if (!cancelled.length) return [];
  const inPeriod = new Set(cancelled.map((r) => String(r._id)));
  const reversals = cancelled.filter((r) => r.reversalOf);
  const originals = cancelled.filter((r) => !r.reversalOf);
  // An original's reversal (or a reversal's original) in the period too
  const reversalsOfOriginals = originals.length
    ? await InventoryTransaction.find({ reversalOf: { $in: originals.map((r) => r._id) }, transactionDate: period }).select('_id reversalOf').lean()
    : [];
  const out = [];
  reversalsOfOriginals.forEach((r) => { out.push(r._id, r.reversalOf); });
  reversals.forEach((r) => { if (inPeriod.has(String(r.reversalOf))) out.push(r._id, r.reversalOf); });
  return [...new Set(out.map(String))].map(oid);
};
// Issues whose material left stock (consumption = issued − returned)
const CONSUMED_ISSUE_STATUSES = ['issued', 'partially_returned', 'returned'];
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const EPS = 1e-9;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

/**
 * A report's date range on calendar days in India (stockDates): fromDate = the start of that day, toDate = its END
 * (toDate used to be read as UTC midnight, so the movements of the last day were left out)
 */
const dayRange = (fromDate, toDate) => {
  const range = {};
  if (fromDate) range.$gte = dayStart(fromDate);
  if (toDate) range.$lte = dayEnd(toDate);
  return range;
};

/**
 * The lots as they stood at a moment, rebuilt from the stock ledger (ERPNext Stock Balance / Stock Ageing "as on"):
 * per stock row (item + bin + batch) its rows posted up to `at` in ledger order (transactionDate, createdAt, _id).
 *   quantity   Σ quantity;  value  Σ value with the quantity's sign (each row at the rate it was posted at)
 *   since      the first receipt since the lot was last empty (its age then); a lot whose stored first receipt is
 *              older (goods carried in by a transfer keep their age) takes that one
 *   binName    the bin's name on the lot's last row then (the name it had), else the stock row's
 * A row with an opening balance row (scripts/ledger-opening-balance.js) counts from that row on, like reconcile.
 * Stock from before the ledger with no opening row is unknown to the ledger and so not shown.
 * @param {Date} at - the end of the "as on" day
 * @param {Object} match - InventoryStock filter (item type, bin)
 * @returns {Promise<Array>} lots with quantity > 0 at that moment, with their stock row fields
 */
const lotsAsOf = async (at, match = {}) => {
  const stocks = await InventoryStock.find(match)
    .select('itemType item itemName itemCode specification batchNumber location locationName unit reorderLevel expiryDate retestDate firstInDate lastInDate createdAt status')
    .lean();
  if (!stocks.length) return [];
  const rows = await InventoryTransaction.find({ inventoryStock: { $in: stocks.map((s) => s._id) }, $or: [{ transactionDate: { $lte: at } }, { isOpening: true }] })
    .sort({ transactionDate: 1, createdAt: 1, _id: 1 })
    .select('inventoryStock quantity value transactionDate createdAt isOpening fromLocationName toLocationName')
    .lean();
  const byStock = new Map();
  rows.forEach((r) => {
    const k = String(r.inventoryStock);
    if (!byStock.has(k)) byStock.set(k, []);
    byStock.get(k).push(r);
  });
  const out = [];
  stocks.forEach((s) => {
    const own = byStock.get(String(s._id)) || [];
    const openAt = own.filter((r) => r.isOpening).reduce((m, r) => (!m || r.createdAt > m ? r.createdAt : m), null);
    let quantity = 0;
    let value = 0;
    let since = null;
    let binName = null;
    own.forEach((r) => {
      if (new Date(r.transactionDate) > at) return; // an opening row dated after the day
      if (openAt && r.createdAt < openAt) return;
      const q = Number(r.quantity) || 0;
      if (q > 0 && quantity <= EPS) since = r.transactionDate;
      quantity = r6(quantity + q);
      value += Math.sign(q) * Math.abs(Number(r.value) || 0);
      if (quantity <= EPS) since = null;
      binName = r.toLocationName || r.fromLocationName || binName;
    });
    if (quantity <= EPS) return;
    const stored = s.firstInDate || s.lastInDate || s.createdAt;
    if (stored && since && new Date(stored) < new Date(since)) since = stored;
    out.push({ ...s, quantity, value: r2(value), rate: r6(value / quantity), since: since || stored, binName: binName || s.locationName });
  });
  return out;
};

/** Group lots (live stock rows or lotsAsOf) the way the Stock Summary groups them */
const groupLots = (lots, groupBy) => {
  const groups = new Map();
  const keyOf = (l) => {
    if (groupBy === 'location') return String(l.location || '');
    if (groupBy === 'item') return `${l.itemType}|${l.itemName}`;
    if (groupBy === 'lot') return String(l._id);
    return l.itemType;
  };
  lots.forEach((l) => {
    const k = keyOf(l);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  });
  const sum = (list, f) => list.reduce((t, l) => t + (Number(l[f]) || 0), 0);
  return [...groups.values()].map((list) => {
    const first = list[0];
    const totalQuantity = r6(sum(list, 'quantity'));
    const totalValue = r2(sum(list, 'value'));
    if (groupBy === 'location') {
      return { locationId: first.location || null, locationName: first.binName || first.locationName, totalItems: list.length, totalQuantity, totalValue, itemTypes: [...new Set(list.map((l) => l.itemType))] };
    }
    if (groupBy === 'item') {
      return {
        itemName: first.itemName, itemType: first.itemType, itemCode: first.itemCode, specification: first.specification, unit: first.unit,
        totalQuantity, totalValue,
        // Value-weighted (value ÷ quantity) on the day
        avgRate: totalQuantity > EPS ? r2(totalValue / totalQuantity) : 0,
        locations: [...new Set(list.map((l) => l.binName || l.locationName).filter(Boolean))], batches: list.length,
      };
    }
    if (groupBy === 'lot') {
      return {
        stockId: first._id, itemName: first.itemName, itemType: first.itemType, itemCode: first.itemCode, batchNumber: first.batchNumber || '',
        locationId: first.location || null, locationName: first.binName || first.locationName, unit: first.unit,
        totalQuantity, rate: totalQuantity > EPS ? r6(totalValue / totalQuantity) : Number(first.rate) || 0, totalValue,
      };
    }
    return { itemType: first.itemType, totalItems: list.length, totalQuantity, totalValue, uniqueItemsCount: new Set(list.map((l) => l.itemName)).size };
  }).sort((a, b) => b.totalValue - a.totalValue);
};

/**
 * Inventory Report Service
 * Handles all inventory reporting and analytics
 */
class InventoryReportService {
  /**
   * Stock Summary Report
   * Stock levels with valuation, grouped by item type, bin (location), item or lot.
   * Without asOf: the stock NOW (the stock rows). With asOf (a calendar day): the stock at the END of that day in
   * India, worked out from the stock ledger (lotsAsOf), quantity and value per lot, then grouped. summary.asOf says
   * which (null = now).
   */
  async getStockSummary(query) {
    const {
      groupBy = 'itemType', // itemType, location, item, lot
      itemType,
      location,
      belowReorder = false,
      asOf,
      page,
      limit,
    } = query;

    if (asOf) return this.getStockSummaryAsOf({ groupBy, itemType, location, belowReorder, asOf });

    // Base match
    const matchStage = { status: { $ne: 2 } };

    if (itemType) {
      matchStage.itemType = itemType;
    }

    if (location) {
      matchStage.location = oid(location);
    }

    if (belowReorder === 'true' || belowReorder === true) {
      matchStage.$expr = { $lt: ['$quantity', '$reorderLevel'] };
    }

    let groupStage;
    let projectStage;

    switch (groupBy) {
      case 'location':
        groupStage = {
          $group: {
            _id: '$location',
            locationName: { $first: '$locationName' },
            totalItems: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            totalValue: { $sum: '$value' },
            itemTypes: { $addToSet: '$itemType' },
          },
        };
        projectStage = {
          $project: {
            _id: 0,
            locationId: '$_id',
            locationName: 1,
            totalItems: 1,
            totalQuantity: 1,
            totalValue: { $round: ['$totalValue', 2] },
            itemTypes: 1,
          },
        };
        break;

      case 'item':
        groupStage = {
          $group: {
            _id: { itemName: '$itemName', itemType: '$itemType' },
            itemCode: { $first: '$itemCode' },
            specification: { $first: '$specification' },
            unit: { $first: '$unit' },
            totalQuantity: { $sum: '$quantity' },
            totalValue: { $sum: '$value' },
            locations: { $addToSet: '$locationName' },
            batches: { $sum: 1 },
          },
        };
        projectStage = {
          $project: {
            _id: 0,
            itemName: '$_id.itemName',
            itemType: '$_id.itemType',
            itemCode: 1,
            specification: 1,
            unit: 1,
            totalQuantity: 1,
            totalValue: { $round: ['$totalValue', 2] },
            // Value-weighted, as the "as on" summary: 10 @ ₹10 + 90 @ ₹20 is ₹19, never the lots' plain average (₹15,
            // empty lots included)
            avgRate: { $round: [{ $cond: [{ $gt: ['$totalQuantity', 0] }, { $divide: ['$totalValue', '$totalQuantity'] }, 0] }, 2] },
            locations: 1,
            batches: 1,
          },
        };
        break;

      default: // itemType
        groupStage = {
          $group: {
            _id: '$itemType',
            totalItems: { $sum: 1 },
            totalQuantity: { $sum: '$quantity' },
            totalValue: { $sum: '$value' },
            uniqueItems: { $addToSet: '$itemName' },
          },
        };
        projectStage = {
          $project: {
            _id: 0,
            itemType: '$_id',
            totalItems: 1,
            totalQuantity: 1,
            totalValue: { $round: ['$totalValue', 2] },
            uniqueItemsCount: { $size: '$uniqueItems' },
          },
        };
    }

    const pipeline = groupBy === 'lot'
      ? [
        { $match: matchStage },
        {
          $project: {
            _id: 0, stockId: '$_id', itemName: 1, itemType: 1, itemCode: 1, batchNumber: 1, locationId: '$location', locationName: 1, unit: 1,
            totalQuantity: '$quantity', rate: 1, totalValue: { $round: ['$value', 2] },
          },
        },
        { $sort: { totalValue: -1 } },
      ]
      : [
        { $match: matchStage },
        groupStage,
        projectStage,
        { $sort: { totalValue: -1 } },
      ];

    // Get totals
    const totalsPipeline = [
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalItems: { $sum: 1 },
          totalQuantity: { $sum: '$quantity' },
          totalValue: { $sum: '$value' },
        },
      },
    ];

    const [data, totalsResult] = await Promise.all([
      InventoryStock.aggregate(pipeline),
      InventoryStock.aggregate(totalsPipeline),
    ]);

    const totals = totalsResult[0] || {
      totalItems: 0,
      totalQuantity: 0,
      totalValue: 0,
    };

    return {
      data,
      summary: {
        totalItems: totals.totalItems,
        totalQuantity: totals.totalQuantity,
        totalValue: Math.round(totals.totalValue * 100) / 100,
        groupBy,
        asOf: null,
        basis: 'now',
      },
    };
  }

  /** Stock Summary as on a day: the ledger at the end of that day (see getStockSummary) */
  async getStockSummaryAsOf({ groupBy, itemType, location, belowReorder, asOf }) {
    const at = dayEnd(asOf);
    if (!at) throw new ApiError('The "as on" date is not a valid date', HTTP_STATUS.BAD_REQUEST);
    const match = {};
    if (itemType) match.itemType = itemType;
    if (location) match.location = oid(location);
    let lots = await lotsAsOf(at, match);
    if (belowReorder === 'true' || belowReorder === true) lots = lots.filter((l) => l.quantity < (Number(l.reorderLevel) || 0));
    const data = groupLots(lots, groupBy);
    return {
      data,
      summary: {
        totalItems: lots.length,
        totalQuantity: r6(lots.reduce((t, l) => t + l.quantity, 0)),
        totalValue: r2(lots.reduce((t, l) => t + l.value, 0)),
        groupBy,
        asOf: calendarDayOf(asOf) || istDayOf(at),
        asAt: at,
        basis: 'ledger',
      },
    };
  }

  /**
   * Stock Movement Report
   * In/Out transactions over a date range
   */
  async getStockMovement(query) {
    const {
      fromDate,
      toDate,
      itemType,
      transactionType,
      location,
      page,
      limit,
    } = query;

    // Validate date range
    if (!fromDate || !toDate) {
      throw new ApiError('From date and to date are required', HTTP_STATUS.BAD_REQUEST);
    }

    // Whole days in India: from the start of fromDate to the END of toDate
    const matchStage = {
      transactionDate: dayRange(fromDate, toDate),
    };

    if (itemType) {
      matchStage.itemType = itemType;
    }

    if (transactionType) {
      matchStage.transactionType = transactionType;
    }

    if (location) {
      matchStage.$or = [
        { fromLocation: oid(location) },
        { toLocation: oid(location) },
      ];
    }
    // Summaries count real movements only (no opening rows, no cancelled / reversal pairs inside the period); the
    // row list below still shows every ledger row (each carries isOpening / isCancelled)
    const { transactionDate: period, ...others } = matchStage;
    const pairs = await cancelledPairsWithin(period, others);
    const movementMatch = { ...matchStage, ...REAL_MOVEMENT, ...(pairs.length ? { _id: { $nin: pairs } } : {}) };

    // Summary by transaction type (in = positive rows, out = negative rows: an adjustment can be either)
    const summaryPipeline = [
      { $match: movementMatch },
      {
        $group: {
          _id: '$transactionType',
          count: { $sum: 1 },
          totalQuantity: { $sum: '$quantity' },
          totalValue: { $sum: '$value' },
          inQuantity: { $sum: { $cond: [{ $gt: ['$quantity', 0] }, '$quantity', 0] } },
          outQuantity: { $sum: { $cond: [{ $lt: ['$quantity', 0] }, { $abs: '$quantity' }, 0] } },
        },
      },
      { $sort: { _id: 1 } },
    ];

    // Daily movement (days in the company time zone)
    const dailyPipeline = [
      { $match: movementMatch },
      {
        $group: {
          _id: {
            date: { $dateToString: { format: '%Y-%m-%d', date: '$transactionDate', timezone: companyTz() } },
            type: {
              $cond: [{ $gt: ['$quantity', 0] }, 'in', 'out'],
            },
          },
          totalQuantity: { $sum: { $abs: '$quantity' } },
          totalValue: { $sum: { $abs: '$value' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.date': 1 } },
    ];

    // Detailed transactions with pagination
    const { skip, limit: limitNum } = paginate(page, limit);

    const [summary, dailyMovement, transactions, total] = await Promise.all([
      InventoryTransaction.aggregate(summaryPipeline),
      InventoryTransaction.aggregate(dailyPipeline),
      InventoryTransaction.find(matchStage)
        .populate('inventoryStock', 'itemName itemCode')
        .populate('fromLocation', 'fullName')
        .populate('toLocation', 'fullName')
        .populate('transactionBy', 'name')
        .sort({ transactionDate: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryTransaction.countDocuments(matchStage),
    ]);

    // Totals by direction of each row (not by type: adjustments and transfers go both ways)
    const inTotal = Math.round(summary.reduce((acc, s) => acc + (s.inQuantity || 0), 0) * 1e6) / 1e6;
    const outTotal = Math.round(summary.reduce((acc, s) => acc + (s.outQuantity || 0), 0) * 1e6) / 1e6;

    return {
      summary: {
        byType: summary,
        totalIn: inTotal,
        totalOut: outTotal,
        netMovement: Math.round((inTotal - outTotal) * 1e6) / 1e6,
        excludes: 'opening balance rows and cancelled / reversal pairs',
      },
      dailyMovement,
      transactions: {
        data: transactions,
        pagination: {
          page: parseInt(page) || 1,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      },
    };
  }

  /**
   * Low Stock Alert Report
   * Items below reorder level
   */
  async getLowStockAlert(query) {
    const { itemType, location, page, limit } = query;

    const matchStage = {
      status: { $ne: 2 },
      reorderLevel: { $exists: true, $gt: 0 },
      $expr: { $lte: ['$quantity', '$reorderLevel'] },
    };

    if (itemType) {
      matchStage.itemType = itemType;
    }

    if (location) {
      matchStage.location = oid(location);
    }

    const { skip, limit: limitNum } = paginate(page, limit);

    const pipeline = [
      { $match: matchStage },
      {
        $addFields: {
          shortfall: { $subtract: ['$reorderLevel', '$quantity'] },
          shortfallPercent: {
            $multiply: [
              { $divide: [{ $subtract: ['$reorderLevel', '$quantity'] }, '$reorderLevel'] },
              100,
            ],
          },
          urgency: {
            $cond: [
              { $lte: ['$quantity', { $multiply: ['$reorderLevel', 0.25] }] },
              'critical',
              {
                $cond: [
                  { $lte: ['$quantity', { $multiply: ['$reorderLevel', 0.5] }] },
                  'high',
                  'medium',
                ],
              },
            ],
          },
        },
      },
      { $sort: { urgency: 1, shortfallPercent: -1 } },
      { $skip: skip },
      { $limit: limitNum },
      {
        $lookup: {
          from: 'inventorylocations',
          localField: 'location',
          foreignField: '_id',
          as: 'locationDetails',
        },
      },
      {
        $project: {
          stockNumber: 1,
          itemType: 1,
          itemName: 1,
          itemCode: 1,
          specification: 1,
          quantity: 1,
          reorderLevel: 1,
          minLevel: 1,
          unit: 1,
          shortfall: { $round: ['$shortfall', 2] },
          shortfallPercent: { $round: ['$shortfallPercent', 1] },
          urgency: 1,
          locationName: { $arrayElemAt: ['$locationDetails.fullName', 0] },
          rate: 1,
          lastInDate: 1,
        },
      },
    ];

    const countPipeline = [{ $match: matchStage }, { $count: 'total' }];

    const [data, countResult] = await Promise.all([
      InventoryStock.aggregate(pipeline),
      InventoryStock.aggregate(countPipeline),
    ]);

    const total = countResult[0]?.total || 0;

    // Summary by urgency
    const urgencySummary = await InventoryStock.aggregate([
      { $match: matchStage },
      {
        $addFields: {
          urgency: {
            $cond: [
              { $lte: ['$quantity', { $multiply: ['$reorderLevel', 0.25] }] },
              'critical',
              {
                $cond: [
                  { $lte: ['$quantity', { $multiply: ['$reorderLevel', 0.5] }] },
                  'high',
                  'medium',
                ],
              },
            ],
          },
        },
      },
      {
        $group: {
          _id: '$urgency',
          count: { $sum: 1 },
        },
      },
    ]);

    return {
      data,
      summary: {
        total,
        byUrgency: urgencySummary.reduce((acc, u) => {
          acc[u._id] = u.count;
          return acc;
        }, {}),
      },
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Dead Stock Report
   * Items with no movement for X days
   */
  async getDeadStock(query) {
    const {
      daysWithoutMovement = 90,
      itemType,
      location,
      page,
      limit,
    } = query;

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - parseInt(daysWithoutMovement));

    const matchStage = {
      status: { $ne: 2 },
      quantity: { $gt: 0 },
      // No issue since the cutoff; a lot never issued only when it came in before the cutoff (its first receipt,
      // else when the row was made): goods received today are not dead stock
      $or: [
        { lastOutDate: { $lt: cutoffDate } },
        { lastOutDate: null, firstInDate: { $lt: cutoffDate } },
        { lastOutDate: null, firstInDate: null, createdAt: { $lt: cutoffDate } },
      ],
    };

    if (itemType) {
      matchStage.itemType = itemType;
    }

    if (location) {
      matchStage.location = oid(location);
    }

    const { skip, limit: limitNum } = paginate(page, limit);

    const pipeline = [
      { $match: matchStage },
      {
        $addFields: {
          daysSinceLastMovement: {
            $cond: [
              { $ifNull: ['$lastOutDate', false] },
              {
                $divide: [
                  { $subtract: [new Date(), '$lastOutDate'] },
                  1000 * 60 * 60 * 24,
                ],
              },
              {
                $divide: [
                  { $subtract: [new Date(), { $ifNull: ['$firstInDate', '$createdAt'] }] },
                  1000 * 60 * 60 * 24,
                ],
              },
            ],
          },
          blockedValue: { $multiply: ['$quantity', '$rate'] },
        },
      },
      { $sort: { daysSinceLastMovement: -1 } },
      { $skip: skip },
      { $limit: limitNum },
      {
        $lookup: {
          from: 'inventorylocations',
          localField: 'location',
          foreignField: '_id',
          as: 'locationDetails',
        },
      },
      {
        $project: {
          stockNumber: 1,
          itemType: 1,
          itemName: 1,
          itemCode: 1,
          specification: 1,
          quantity: 1,
          unit: 1,
          rate: 1,
          value: 1,
          blockedValue: { $round: ['$blockedValue', 2] },
          lastInDate: 1,
          lastOutDate: 1,
          daysSinceLastMovement: { $round: ['$daysSinceLastMovement', 0] },
          locationName: { $arrayElemAt: ['$locationDetails.fullName', 0] },
          batchNumber: 1,
          expiryDate: 1,
        },
      },
    ];

    const countPipeline = [{ $match: matchStage }, { $count: 'total' }];

    const totalValuePipeline = [
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalBlockedValue: { $sum: { $multiply: ['$quantity', '$rate'] } },
          totalItems: { $sum: 1 },
          totalQuantity: { $sum: '$quantity' },
        },
      },
    ];

    const [data, countResult, totalValueResult] = await Promise.all([
      InventoryStock.aggregate(pipeline),
      InventoryStock.aggregate(countPipeline),
      InventoryStock.aggregate(totalValuePipeline),
    ]);

    const total = countResult[0]?.total || 0;
    const totals = totalValueResult[0] || {
      totalBlockedValue: 0,
      totalItems: 0,
      totalQuantity: 0,
    };

    return {
      data,
      summary: {
        totalItems: totals.totalItems,
        totalQuantity: totals.totalQuantity,
        totalBlockedValue: Math.round(totals.totalBlockedValue * 100) / 100,
        daysThreshold: parseInt(daysWithoutMovement),
      },
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Transaction History Report
   * Full audit trail with advanced filters
   */
  async getTransactionHistory(query) {
    const {
      fromDate,
      toDate,
      transactionType,
      itemType,
      itemName,
      referenceNumber,
      userId,
      page,
      limit,
    } = query;

    const matchStage = {};

    if (fromDate || toDate) {
      matchStage.transactionDate = dayRange(fromDate, toDate);
    }

    if (transactionType) {
      matchStage.transactionType = transactionType;
    }

    if (itemType) {
      matchStage.itemType = itemType;
    }

    if (itemName) {
      matchStage.itemName = { $regex: itemName, $options: 'i' };
    }

    if (referenceNumber) {
      matchStage.referenceNumber = { $regex: referenceNumber, $options: 'i' };
    }

    if (userId) {
      matchStage.transactionBy = oid(userId);
    }

    const { skip, limit: limitNum } = paginate(page, limit);

    const [transactions, total] = await Promise.all([
      InventoryTransaction.find(matchStage)
        .populate('inventoryStock', 'itemName itemCode stockNumber')
        .populate('fromLocation', 'fullName')
        .populate('toLocation', 'fullName')
        .populate('transactionBy', 'name email')
        .sort({ transactionDate: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      InventoryTransaction.countDocuments(matchStage),
    ]);

    return {
      data: transactions,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Supplier-wise Purchase Report
   * PO and GRN summary by supplier
   */
  async getSupplierPurchaseReport(query) {
    const { fromDate, toDate, page, limit } = query;
    const supplierId = query.supplierId || query.vendorId;

    // PO match
    const poMatchStage = {
      status: { $ne: 2 },
      poStatus: { $nin: ['draft', 'cancelled'] },
    };

    if (fromDate || toDate) {
      poMatchStage.createdAt = dayRange(fromDate, toDate);
    }

    if (supplierId) {
      poMatchStage.supplier = oid(supplierId);
    }

    // Supplier-wise PO summary
    const supplierPOPipeline = [
      { $match: poMatchStage },
      {
        $group: {
          _id: '$supplier',
          totalPOs: { $sum: 1 },
          totalPOValue: { $sum: '$totalAmount' },
          avgPOValue: { $avg: '$totalAmount' },
          // Open = not fully received yet (drafts and cancelled POs are already excluded above): pending approval,
          // approved, sent, confirmed, rejected by the supplier, partially received
          pendingPOs: {
            $sum: {
              $cond: [{ $ne: ['$poStatus', 'received'] }, 1, 0],
            },
          },
          completedPOs: {
            $sum: {
              $cond: [{ $eq: ['$poStatus', 'received'] }, 1, 0],
            },
          },
        },
      },
      {
        $lookup: {
          from: 'suppliers',
          localField: '_id',
          foreignField: '_id',
          as: 'supplierDetails',
        },
      },
      {
        $project: {
          _id: 0,
          supplierId: '$_id',
          supplierName: { $arrayElemAt: ['$supplierDetails.supplierName', 0] },
          supplierEmail: { $arrayElemAt: ['$supplierDetails.email', 0] },
          totalPOs: 1,
          totalPOValue: { $round: ['$totalPOValue', 2] },
          avgPOValue: { $round: ['$avgPOValue', 2] },
          pendingPOs: 1,
          completedPOs: 1,
        },
      },
      { $sort: { totalPOValue: -1 } },
    ];

    // GRN match
    const grnMatchStage = {
      status: { $ne: 2 },
      grnStatus: 'posted',
    };

    if (fromDate || toDate) {
      grnMatchStage.receiptDate = dayRange(fromDate, toDate);
    }

    if (supplierId) {
      grnMatchStage.supplier = oid(supplierId);
    }

    // Supplier-wise GRN summary
    const supplierGRNPipeline = [
      { $match: grnMatchStage },
      {
        $group: {
          _id: '$supplier',
          totalGRNs: { $sum: 1 },
          totalReceivedValue: {
            $sum: {
              $reduce: {
                input: '$items',
                initialValue: 0,
                in: { $add: ['$$value', { $ifNull: ['$$this.amount', 0] }] },
              },
            },
          },
        },
      },
      {
        $lookup: {
          from: 'suppliers',
          localField: '_id',
          foreignField: '_id',
          as: 'supplierDetails',
        },
      },
      {
        $project: {
          _id: 0,
          supplierId: '$_id',
          supplierName: { $arrayElemAt: ['$supplierDetails.supplierName', 0] },
          totalGRNs: 1,
          totalReceivedValue: { $round: ['$totalReceivedValue', 2] },
        },
      },
    ];

    const [poData, grnData] = await Promise.all([
      PurchaseOrder.aggregate(supplierPOPipeline),
      GRN.aggregate(supplierGRNPipeline),
    ]);

    // Merge PO and GRN data
    const supplierMap = new Map();

    poData.forEach((po) => {
      supplierMap.set(po.supplierId?.toString(), {
        ...po,
        totalGRNs: 0,
        totalReceivedValue: 0,
      });
    });

    grnData.forEach((grn) => {
      const key = grn.supplierId?.toString();
      if (supplierMap.has(key)) {
        const existing = supplierMap.get(key);
        existing.totalGRNs = grn.totalGRNs;
        existing.totalReceivedValue = grn.totalReceivedValue;
      } else {
        supplierMap.set(key, {
          supplierId: grn.supplierId,
          supplierName: grn.supplierName,
          totalPOs: 0,
          totalPOValue: 0,
          avgPOValue: 0,
          pendingPOs: 0,
          completedPOs: 0,
          totalGRNs: grn.totalGRNs,
          totalReceivedValue: grn.totalReceivedValue,
        });
      }
    });

    const combinedData = Array.from(supplierMap.values()).sort(
      (a, b) => b.totalPOValue - a.totalPOValue
    );

    // Calculate totals
    const totals = combinedData.reduce(
      (acc, v) => {
        acc.totalPOs += v.totalPOs;
        acc.totalPOValue += v.totalPOValue;
        acc.totalGRNs += v.totalGRNs;
        acc.totalReceivedValue += v.totalReceivedValue;
        return acc;
      },
      { totalPOs: 0, totalPOValue: 0, totalGRNs: 0, totalReceivedValue: 0 }
    );

    return {
      data: combinedData,
      summary: {
        totalVendors: combinedData.length,
        totalPOs: totals.totalPOs,
        totalPOValue: Math.round(totals.totalPOValue * 100) / 100,
        totalGRNs: totals.totalGRNs,
        totalReceivedValue: Math.round(totals.totalReceivedValue * 100) / 100,
      },
    };
  }

  /**
   * Item-wise Consumption Report
   * Material issued by item over time, net of what came back: issues that are issued, partially returned or
   * returned all count (not drafts / cancelled), each line with issued − returned.
   */
  async getConsumptionReport(query) {
    const { fromDate, toDate, itemType, department } = query;

    const matchStage = {
      status: { $ne: 2 },
      issueStatus: { $in: CONSUMED_ISSUE_STATUSES },
      docstatus: { $ne: 2 },
    };

    if (fromDate || toDate) {
      matchStage.issueDate = dayRange(fromDate, toDate);
    }

    if (department) {
      matchStage.department = oid(department);
    }

    const pipeline = [
      { $match: matchStage },
      { $unwind: '$items' },
    ];

    if (itemType) {
      pipeline.push({ $match: { 'items.itemType': itemType } });
    }

    pipeline.push(
      // In the item's STOCK unit: an issue line may be in another unit (1 Ream = 500 Sheets, conversionFactor) and its
      // rate is per stock unit (the ledger's), so quantities are converted before they are added up or valued, and
      // one item issued in Ream and in Sheets is one row
      {
        $addFields: {
          factor: { $cond: [{ $gt: ['$items.conversionFactor', 0] }, '$items.conversionFactor', 1] },
        },
      },
      {
        $addFields: {
          issuedStock: { $multiply: [{ $ifNull: ['$items.issuedQty', 0] }, '$factor'] },
          returnedStock: { $multiply: [{ $ifNull: ['$items.returnedQty', 0] }, '$factor'] },
          consumed: {
            $multiply: [{ $max: [0, { $subtract: [{ $ifNull: ['$items.issuedQty', 0] }, { $ifNull: ['$items.returnedQty', 0] }] }] }, '$factor'],
          },
        },
      },
      {
        $group: {
          _id: {
            itemName: '$items.itemName',
            itemType: '$items.itemType',
            unit: { $ifNull: ['$items.stockUom', '$items.unit'] },
          },
          totalIssued: { $sum: '$issuedStock' },
          totalReturned: { $sum: '$returnedStock' },
          totalConsumed: { $sum: '$consumed' },
          // Value of what was consumed (net of returns) at the line's issue rate (per stock unit)
          totalValue: { $sum: { $multiply: ['$consumed', { $ifNull: ['$items.rate', 0] }] } },
          issueCount: { $sum: 1 },
          avgPerIssue: { $avg: '$consumed' },
        },
      },
      {
        $project: {
          _id: 0,
          itemName: '$_id.itemName',
          itemType: '$_id.itemType',
          unit: '$_id.unit',
          totalIssued: { $round: ['$totalIssued', 2] },
          totalReturned: { $round: ['$totalReturned', 2] },
          totalConsumed: { $round: ['$totalConsumed', 2] },
          totalValue: { $round: ['$totalValue', 2] },
          issueCount: 1,
          avgPerIssue: { $round: ['$avgPerIssue', 2] },
        },
      },
      { $sort: { totalValue: -1 } }
    );

    const data = await MaterialIssue.aggregate(pipeline);

    // Calculate totals
    const totals = data.reduce(
      (acc, item) => {
        acc.totalIssued += item.totalIssued;
        acc.totalReturned += item.totalReturned;
        acc.totalConsumed += item.totalConsumed;
        acc.totalValue += item.totalValue;
        acc.totalIssues += item.issueCount;
        return acc;
      },
      { totalIssued: 0, totalReturned: 0, totalConsumed: 0, totalValue: 0, totalIssues: 0 }
    );

    return {
      data,
      summary: {
        uniqueItems: data.length,
        totalIssueTransactions: totals.totalIssues,
        totalIssuedQty: Math.round(totals.totalIssued * 100) / 100,
        totalReturnedQty: Math.round(totals.totalReturned * 100) / 100,
        totalConsumedQty: Math.round(totals.totalConsumed * 100) / 100,
        totalConsumedValue: Math.round(totals.totalValue * 100) / 100,
      },
    };
  }

  /**
   * Stock Aging (the agreed inbound standard, "Stock Aging Engine"): every lot on hand with its age since receipt,
   * in the standard buckets, with the capital it locks (quantity × rate). Age is per lot (stock row = item + bin +
   * batch), from the lot's FIRST receipt (firstInDate, kept by the stock ledger: a return from production or a
   * top-up does not make old stock young). Older rows without it: their last receipt, else their creation.
   * Flags: expired (past its expiry), retestDue (past its re-test date), held (in a quarantine / scrap / at-vendor /
   * in-transit bin) and retestSuggested (older than the stock_aging_retest_days setting and without an expiry date).
   * Held lots are listed (flagged) but kept OUT of the bucket totals, totalLots and totalValue: they are not usable
   * stock. summary.held carries their own lots / quantity / value.
   * asOf (a calendar day): the lots as they stood at the END of that day in India, rebuilt from the stock ledger
   * (lotsAsOf: quantity, value and first receipt then), aged to that moment; expiry / re-test flags against it too.
   * Without it: the lots now (summary.asOf null). The held flag and the bin type are the bin's type now.
   * @param {Object} query - itemType, location, bucket, asOf, page, limit
   */
  async getStockAging(query = {}) {
    const { itemType, location, bucket, asOf, page, limit } = query;
    const at = asOf ? dayEnd(asOf) : null;
    if (asOf && !at) throw new ApiError('The "as on" date is not a valid date', HTTP_STATUS.BAD_REQUEST);
    const match = at ? {} : { status: { $ne: 2 }, quantity: { $gt: 0 } };
    if (itemType) match.itemType = itemType;
    if (location) match.location = oid(location);
    const [rows, heldIds, retestSetting] = await Promise.all([
      at
        ? lotsAsOf(at, match)
        : InventoryStock.find(match).select('itemType itemName itemCode specification batchNumber location locationName quantity unit rate value firstInDate lastInDate createdAt expiryDate retestDate').lean(),
      require('./stockReservation.service').heldLocationIds(),
      mongoose.model('InventorySettings').findOne({ settingKey: 'stock_aging_retest_days', status: { $ne: 2 } }).select('settingValue').lean(),
    ]);
    const held = new Set(heldIds.map(String));
    // Now: the bin's name now (the bin master; the stock row keeps the name the bin had when the row was made)
    const binNow = at ? new Map() : new Map((await mongoose.model('InventoryLocation').find({ _id: { $in: [...new Set(rows.map((r) => String(r.location || '')).filter(Boolean))] } }).select('fullName').lean())
      .map((l) => [String(l._id), l.fullName]));
    const retestDays = Math.max(0, Number(retestSetting?.settingValue) || 0);
    const now = at ? at.getTime() : Date.now();
    const DAY = 864e5;
    const bucketOf = (days) => (days <= 30 ? '0_30' : days <= 60 ? '31_60' : days <= 90 ? '61_90' : days <= 180 ? '91_180' : 'over_180');
    const BUCKETS = ['0_30', '31_60', '61_90', '91_180', 'over_180'];

    const all = rows.map((r) => {
      const since = at ? r.since : r.firstInDate || r.lastInDate || r.createdAt;
      const ageDays = since ? Math.max(0, Math.floor((now - new Date(since).getTime()) / DAY)) : 0;
      const value = Math.round((Number(r.quantity) || 0) * (Number(r.rate) || 0) * 100) / 100;
      return {
        stockId: r._id,
        itemType: r.itemType,
        itemName: r.itemName,
        itemCode: r.itemCode,
        specification: r.specification,
        batchNumber: r.batchNumber,
        location: r.location,
        // As on a day: the bin's name on the lot's ledger rows then; now: the stock row's (the bin's name now)
        locationName: at ? r.binName : binNow.get(String(r.location || '')) || r.locationName,
        quantity: r.quantity,
        unit: r.unit,
        rate: r.rate || 0,
        value,
        since,
        ageDays,
        bucket: bucketOf(ageDays),
        expiryDate: r.expiryDate,
        retestDate: r.retestDate,
        // Expired from the day after its expiry date, as Material Issue and reservations count it (usable on the day)
        expired: require('./stockReservation.service').isExpired(r),
        retestDue: !!r.retestDate && new Date(r.retestDate).getTime() < now,
        retestSuggested: retestDays > 0 && !r.expiryDate && ageDays > retestDays,
        held: !!r.location && held.has(String(r.location)),
      };
    });

    const summary = Object.fromEntries(BUCKETS.map((b) => [b, { lots: 0, quantity: 0, value: 0 }]));
    const heldTotal = { lots: 0, quantity: 0, value: 0 };
    const add = (s, r) => {
      s.lots += 1;
      s.quantity = Math.round((s.quantity + (Number(r.quantity) || 0)) * 1e6) / 1e6;
      s.value = Math.round((s.value + r.value) * 100) / 100;
    };
    all.forEach((r) => add(r.held ? heldTotal : summary[r.bucket], r));
    const usable = all.filter((r) => !r.held);
    const totalValue = Math.round(usable.reduce((t, r) => t + r.value, 0) * 100) / 100;
    const flagged = { expired: all.filter((r) => r.expired).length, retestDue: all.filter((r) => r.retestDue).length, retestSuggested: all.filter((r) => r.retestSuggested).length, held: heldTotal.lots };

    const filtered = (bucket ? all.filter((r) => r.bucket === bucket) : all).sort((a, b) => b.ageDays - a.ageDays || b.value - a.value);
    const { skip, limit: limitNum } = paginate(page, limit);
    return {
      data: filtered.slice(skip, skip + limitNum),
      summary: { buckets: summary, totalLots: usable.length, totalValue, held: heldTotal, flagged, retestDays, asOf: at ? calendarDayOf(asOf) || istDayOf(at) : null, asAt: at || new Date(now), basis: at ? 'ledger' : 'now' },
      pagination: { page: parseInt(page) || 1, limit: limitNum, total: filtered.length, pages: Math.ceil(filtered.length / limitNum) },
    };
  }
}

module.exports = new InventoryReportService();
module.exports.cancelledPairsWithin = cancelledPairsWithin;
