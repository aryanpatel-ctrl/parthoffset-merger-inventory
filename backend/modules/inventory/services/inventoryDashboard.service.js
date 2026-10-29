const mongoose = require('mongoose');
const InventoryStock = require('../models').InventoryStock;
const InventoryTransaction = require('../models').InventoryTransaction;
const MaterialRequisition = require('../models').MaterialRequisition;
const PurchaseOrder = require('../models').PurchaseOrder;
const StockAdjustment = require('../models').StockAdjustment;
const GRN = require('../models').GRN;
const MaterialIssue = require('../models').MaterialIssue;
// Manufacturing is an optional module; job work figures read as zero when it is disabled or absent
const { isModuleEnabled } = require('../../../config/modules.config');
const JobWorkChallan = isModuleEnabled('manufacturing')
  ? require('../../manufacturing/models').JobWorkChallan
  : null;
const {
  MR_STATUS,
  PO_STATUS,
  ADJUSTMENT_STATUS,
  GRN_STATUS,
} = require('../../../core/config/constants');
const { companyTz } = require('../../../core/utils/businessDate');

/** A whole number within [min, max]; the default when missing or not a number */
const clampInt = (value, def, min, max) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** Year / month / day of an instant in the company time zone */
const zonedParts = (date = new Date()) => Object.fromEntries(
  new Intl.DateTimeFormat('en-US', { timeZone: companyTz(), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)])
);

/** The UTC instant of a wall-clock time in the company time zone (e.g. midnight of the 1st, India time) */
const zonedTime = (year, month, day, hour = 0, minute = 0, second = 0, ms = 0) => {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const p = zonedParts(new Date(guess));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(guess / 1000) * 1000;
  return new Date(guess - offset);
};

/**
 * Inventory Dashboard Service
 * Handles dashboard statistics and KPIs
 */
class InventoryDashboardService {
  /**
   * Get complete dashboard data
   */
  async getDashboardData() {
    const [
      stockSummary,
      pendingApprovals,
      recentTransactions,
      lowStockCount,
      stockByCategory,
      monthlyTrend,
      todayActivity,
      grnsPendingQC,
      jobWorkInProcess,
    ] = await Promise.all([
      this.getStockSummary(),
      this.getPendingApprovals(),
      this.getRecentTransactions(10),
      this.getLowStockCount(),
      this.getStockByCategory(),
      this.getMonthlyTrend(6),
      this.getTodayActivity(),
      this.getGRNsPendingQC(),
      this.getJobWorkInProcess(),
    ]);

    return {
      stockSummary,
      pendingApprovals,
      recentTransactions,
      lowStockCount,
      stockByCategory,
      monthlyTrend,
      todayActivity,
      grnsPendingQC,
      jobWorkInProcess,
    };
  }

  /**
   * Get total stock value and counts
   */
  async getStockSummary() {
    const result = await InventoryStock.aggregate([
      { $match: { status: { $ne: 2 } } },
      {
        $group: {
          _id: null,
          totalValue: { $sum: '$value' },
          totalItems: { $sum: 1 },
          totalQuantity: { $sum: '$quantity' },
          uniqueProducts: { $addToSet: '$itemName' },
        },
      },
      {
        $project: {
          _id: 0,
          totalValue: { $round: ['$totalValue', 2] },
          totalItems: 1,
          totalQuantity: { $round: ['$totalQuantity', 2] },
          uniqueProducts: { $size: '$uniqueProducts' },
        },
      },
    ]);

    return (
      result[0] || {
        totalValue: 0,
        totalItems: 0,
        totalQuantity: 0,
        uniqueProducts: 0,
      }
    );
  }

  /**
   * Get pending approvals count by type
   */
  async getPendingApprovals() {
    const [mrCount, poCount, adjustmentCount] = await Promise.all([
      // Waiting for a decision: submitted (pending approval) or being reviewed
      MaterialRequisition.countDocuments({
        status: { $ne: 2 },
        mrStatus: { $in: [MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW] },
      }),
      PurchaseOrder.countDocuments({
        status: { $ne: 2 },
        poStatus: PO_STATUS.PENDING_APPROVAL,
      }),
      StockAdjustment.countDocuments({
        status: { $ne: 2 },
        adjustmentStatus: ADJUSTMENT_STATUS.PENDING_APPROVAL,
      }),
    ]);

    return {
      total: mrCount + poCount + adjustmentCount,
      materialRequisitions: mrCount,
      purchaseOrders: poCount,
      stockAdjustments: adjustmentCount,
    };
  }

  /**
   * Get recent inventory transactions
   */
  async getRecentTransactions(limit = 10) {
    const transactions = await InventoryTransaction.find()
      .populate('inventoryStock', 'itemName itemCode')
      .populate('transactionBy', 'name')
      .sort({ transactionDate: -1, createdAt: -1 })
      .limit(clampInt(limit, 10, 1, 50))
      .lean();

    return transactions.map((t) => ({
      isCancelled: !!t.isCancelled,
      isOpening: !!t.isOpening,
      transactionId: t.transactionId,
      type: t.transactionType,
      itemName: t.itemName || t.inventoryStock?.itemName,
      quantity: t.quantity,
      unit: t.unit,
      referenceNumber: t.referenceNumber,
      transactionDate: t.transactionDate,
      transactionBy: t.transactionBy?.name,
    }));
  }

  /**
   * Low stock items count: the items whose PROJECTED stock is at or below their reorder level (Stock › Low stock,
   * reorder.service; user decision 2026-10-26), split by how far below: critical (≤ 25 % of the level), high
   * (≤ 50 %), medium. The old per-stock-row min / reorder fields are not used for it any more (they stay on the rows;
   * scripts/add-reorder-rules-from-stock-levels.js proposes rules from them)
   */
  async getLowStockCount() {
    return require('./reorder.service').count();
  }

  /**
   * Get stock value by category (for pie chart)
   */
  async getStockByCategory() {
    const result = await InventoryStock.aggregate([
      { $match: { status: { $ne: 2 } } },
      {
        $group: {
          _id: '$itemType',
          value: { $sum: '$value' },
          quantity: { $sum: '$quantity' },
          count: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          category: '$_id',
          value: { $round: ['$value', 2] },
          quantity: { $round: ['$quantity', 2] },
          count: 1,
        },
      },
      { $sort: { value: -1 } },
    ]);

    // Calculate percentages
    const totalValue = result.reduce((sum, r) => sum + r.value, 0);
    return result.map((r) => ({
      ...r,
      percentage: totalValue > 0 ? Math.round((r.value / totalValue) * 100 * 10) / 10 : 0,
    }));
  }

  /**
   * Get monthly stock value trend: in / out per calendar month in the company time zone (COMPANY_TZ, default
   * Asia/Kolkata), real movements only (no opening balance rows, no cancelled / reversal pairs).
   */
  async getMonthlyTrend(months = 6) {
    const count = clampInt(months, 6, 1, 24);
    const tz = companyTz();
    const now = zonedParts();
    const first = new Date(Date.UTC(now.year, now.month - 1 - count, 1));
    const startDate = zonedTime(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);

    // Get monthly in/out transactions (a cancelled pair inside the window nets out and is left out; a receipt
    // cancelled after it ends counts in its month, as the movement report and the "as on" balances say)
    const pairs = await require('./inventoryReport.service').cancelledPairsWithin({ $gte: startDate });
    const transactionTrend = await InventoryTransaction.aggregate([
      {
        $match: {
          transactionDate: { $gte: startDate },
          isOpening: { $ne: true },
          ...(pairs.length ? { _id: { $nin: pairs } } : {}),
        },
      },
      {
        $group: {
          _id: {
            year: { $year: { date: '$transactionDate', timezone: tz } },
            month: { $month: { date: '$transactionDate', timezone: tz } },
          },
          totalIn: {
            $sum: {
              $cond: [{ $gt: ['$quantity', 0] }, '$quantity', 0],
            },
          },
          totalOut: {
            $sum: {
              $cond: [{ $lt: ['$quantity', 0] }, { $abs: '$quantity' }, 0],
            },
          },
          valueIn: {
            $sum: {
              $cond: [{ $gt: ['$quantity', 0] }, { $abs: '$value' }, 0],
            },
          },
          valueOut: {
            $sum: {
              $cond: [{ $lt: ['$quantity', 0] }, { $abs: '$value' }, 0],
            },
          },
          transactionCount: { $sum: 1 },
        },
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } },
      {
        $project: {
          _id: 0,
          year: '$_id.year',
          month: '$_id.month',
          monthName: {
            $arrayElemAt: [
              [
                '',
                'Jan',
                'Feb',
                'Mar',
                'Apr',
                'May',
                'Jun',
                'Jul',
                'Aug',
                'Sep',
                'Oct',
                'Nov',
                'Dec',
              ],
              '$_id.month',
            ],
          },
          totalIn: { $round: ['$totalIn', 2] },
          totalOut: { $round: ['$totalOut', 2] },
          valueIn: { $round: ['$valueIn', 2] },
          valueOut: { $round: ['$valueOut', 2] },
          transactionCount: 1,
        },
      },
    ]);

    return transactionTrend;
  }

  /**
   * Get today's activity summary
   */
  async getTodayActivity() {
    // Today in the company time zone
    const today = zonedParts();
    const todayStart = zonedTime(today.year, today.month, today.day);
    const todayEnd = zonedTime(today.year, today.month, today.day, 23, 59, 59, 999);

    const dateFilter = { $gte: todayStart, $lte: todayEnd };

    const [
      grnCount,
      issueCount,
      poCount,
      mrCount,
      transactionCount,
    ] = await Promise.all([
      GRN.countDocuments({
        status: { $ne: 2 },
        createdAt: dateFilter,
      }),
      MaterialIssue.countDocuments({
        status: { $ne: 2 },
        createdAt: dateFilter,
      }),
      PurchaseOrder.countDocuments({
        status: { $ne: 2 },
        createdAt: dateFilter,
      }),
      MaterialRequisition.countDocuments({
        status: { $ne: 2 },
        createdAt: dateFilter,
      }),
      InventoryTransaction.countDocuments({
        transactionDate: dateFilter,
        isOpening: { $ne: true },
      }),
    ]);

    return {
      date: `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`,
      grnsCreated: grnCount,
      issuesCreated: issueCount,
      posCreated: poCount,
      mrsCreated: mrCount,
      totalTransactions: transactionCount,
    };
  }

  /**
   * Get document counts overview
   */
  async getDocumentCounts() {
    const [
      mrCounts,
      poCounts,
      grnCounts,
      issueCounts,
      challanCounts,
    ] = await Promise.all([
      MaterialRequisition.aggregate([
        { $match: { status: { $ne: 2 } } },
        { $group: { _id: '$mrStatus', count: { $sum: 1 } } },
      ]),
      PurchaseOrder.aggregate([
        { $match: { status: { $ne: 2 } } },
        { $group: { _id: '$poStatus', count: { $sum: 1 } } },
      ]),
      GRN.aggregate([
        { $match: { status: { $ne: 2 } } },
        { $group: { _id: '$grnStatus', count: { $sum: 1 } } },
      ]),
      MaterialIssue.aggregate([
        { $match: { status: { $ne: 2 } } },
        { $group: { _id: '$issueStatus', count: { $sum: 1 } } },
      ]),
      !JobWorkChallan ? [] : JobWorkChallan.aggregate([
        { $match: { status: { $ne: 2 } } },
        {
          $group: {
            _id: { type: '$challanType', status: '$challanStatus' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const formatCounts = (arr) =>
      arr.reduce((acc, item) => {
        acc[item._id] = item.count;
        return acc;
      }, {});

    return {
      materialRequisitions: {
        byStatus: formatCounts(mrCounts),
        total: mrCounts.reduce((sum, m) => sum + m.count, 0),
      },
      purchaseOrders: {
        byStatus: formatCounts(poCounts),
        total: poCounts.reduce((sum, p) => sum + p.count, 0),
      },
      grns: {
        byStatus: formatCounts(grnCounts),
        total: grnCounts.reduce((sum, g) => sum + g.count, 0),
      },
      materialIssues: {
        byStatus: formatCounts(issueCounts),
        total: issueCounts.reduce((sum, i) => sum + i.count, 0),
      },
      jobWorkChallans: {
        byTypeAndStatus: challanCounts.map((c) => ({
          type: c._id.type,
          status: c._id.status,
          count: c.count,
        })),
        total: challanCounts.reduce((sum, c) => sum + c.count, 0),
      },
    };
  }

  /**
   * Get top items by value
   */
  async getTopItemsByValue(limit = 10) {
    const result = await InventoryStock.aggregate([
      { $match: { status: { $ne: 2 }, value: { $gt: 0 } } },
      {
        $group: {
          _id: '$itemName',
          itemType: { $first: '$itemType' },
          totalQuantity: { $sum: '$quantity' },
          totalValue: { $sum: '$value' },
          locations: { $sum: 1 },
        },
      },
      { $sort: { totalValue: -1 } },
      { $limit: clampInt(limit, 10, 1, 50) },
      {
        $project: {
          _id: 0,
          itemName: '$_id',
          itemType: 1,
          totalQuantity: { $round: ['$totalQuantity', 2] },
          totalValue: { $round: ['$totalValue', 2] },
          locations: 1,
        },
      },
    ]);

    return result;
  }

  /**
   * Get expiring items
   */
  async getExpiringItems(daysAhead = 30) {
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + clampInt(daysAhead, 30, 1, 365));

    const result = await InventoryStock.find({
      status: { $ne: 2 },
      expiryDate: { $exists: true, $lte: futureDate, $gte: new Date() },
      quantity: { $gt: 0 },
    })
      .select('itemName itemType quantity unit expiryDate locationName batchNumber value')
      .sort({ expiryDate: 1 })
      .limit(20)
      .lean();

    return result.map((item) => ({
      ...item,
      daysToExpiry: Math.ceil(
        (new Date(item.expiryDate) - new Date()) / (1000 * 60 * 60 * 24)
      ),
    }));
  }

  /**
   * Get GRNs pending QC count
   */
  async getGRNsPendingQC() {
    // Count GRNs that are pending QC (not yet passed/failed/posted)
    const pendingQC = await GRN.countDocuments({
      status: { $ne: 2 },
      grnStatus: GRN_STATUS.PENDING_QC,
    });

    // Count draft GRNs that need to be submitted for QC
    const draftCount = await GRN.countDocuments({
      status: { $ne: 2 },
      grnStatus: GRN_STATUS.DRAFT,
    });

    return {
      total: pendingQC,
      pendingQC,
      draft: draftCount,
    };
  }

  /**
   * Get Job Work in process count
   */
  async getJobWorkInProcess() {
    if (!JobWorkChallan) return { total: 0, outward: 0, inward: 0 };

    const result = await JobWorkChallan.aggregate([
      {
        $match: {
          status: { $ne: 2 },
          challanStatus: { $in: ['sent', 'acknowledged', 'in_progress'] },
        },
      },
      {
        $group: {
          _id: '$challanType',
          count: { $sum: 1 },
        },
      },
    ]);

    const counts = { outward: 0, inward: 0 };
    result.forEach((r) => {
      counts[r._id] = r.count;
    });

    return {
      total: counts.outward + counts.inward,
      outward: counts.outward,
      inward: counts.inward,
    };
  }
}

module.exports = new InventoryDashboardService();
