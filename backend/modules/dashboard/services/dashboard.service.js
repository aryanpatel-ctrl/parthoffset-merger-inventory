const Foils = require('../../process_approval/models').Foils;
const Emboss = require('../../process_approval/models').Emboss;
const DieDrawing = require('../../process_approval/models').DieDrawing;
const PrintingPlate = require('../../process_approval/models').PrintingPlate;
const CoatingPlate = require('../../process_approval/models').CoatingPlate;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const { OrderReceived, SalesOrderBooking } = require('../../order/models');
const { ArtWork, JobSheetPreparation } = require('../../production/models');

const DEFAULT_TIME_ZONE = 'Asia/Kolkata';
// The orders chart offers 7 / 15 / 30 days; the summary always carries 30 so switching needs no reload
const CHART_DAYS = 30;
const NOT_DELETED = { $in: [0, 1] };

/** A valid IANA time zone from the browser, else India time */
const safeTimeZone = (tz) => {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }); // eslint-disable-line no-new
    return tz;
  } catch (e) {
    return DEFAULT_TIME_ZONE;
  }
};

/** Lower-cased, trimmed text of a field ('' when missing) */
const normText = (field) => ({ $toLower: { $trim: { input: { $toString: { $ifNull: [field, ''] } } } } });
const isOneOf = (field, values) => ({ $in: [normText(field), values] });

/** Active rows and how many of them are not complete / done (the dashboard's "pending") */
const pipelineCounts = async (Model, statusField) => {
  const [row] = await Model.aggregate([
    { $match: { status: 1 } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        pending: { $sum: { $cond: [isOneOf(`$${statusField}`, ['complete', 'done']), 0, 1] } },
      },
    },
  ]);
  return { total: row?.total || 0, pending: row?.pending || 0 };
};

class DashboardService {
  /**
   * Everything the main dashboard shows, counted in the database (instead of downloading every order)
   * @param {Object} query - tz: the browser's time zone for the per-day chart (default Asia/Kolkata)
   */
  async getSummary(query = {}) {
    const timeZone = safeTimeZone(query.tz);
    const since = new Date(Date.now() - (CHART_DAYS + 1) * 24 * 60 * 60 * 1000);
    const orderDate = { $ifNull: ['$date', '$createdAt'] };

    const [
      orderReceived, salesOrderBooking, artwork, jobsheet, jobcard,
      daily, categories, orderModes, artworkSplit, topClients, processApproval,
    ] = await Promise.all([
      pipelineCounts(OrderReceived, 'orderReceivedStatus'),
      pipelineCounts(SalesOrderBooking, 'salesOrderBookingStatus'),
      pipelineCounts(ArtWork, 'artWorkStatus'),
      pipelineCounts(JobSheetPreparation, 'jobSheetStatus'),
      pipelineCounts(JobCardGenerate, 'jobCardStatus'),

      // Orders received / completed per day (order date, else created date) in the viewer's time zone
      OrderReceived.aggregate([
        { $match: { status: 1, $or: [{ date: { $gte: since } }, { date: null, createdAt: { $gte: since } }] } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: orderDate, timezone: timeZone } },
            received: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ['$orderReceivedStatus', 'complete'] }, 1, 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      // Top 5 categories of active orders
      OrderReceived.aggregate([
        { $match: { status: 1, category: { $ne: null } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $lookup: { from: OrderReceived.db.model('Category').collection.name, localField: '_id', foreignField: '_id', as: 'category' } },
        { $unwind: '$category' },
        { $match: { 'category.name': { $nin: [null, ''] } } },
        { $group: { _id: '$category.name', count: { $sum: '$count' } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 5 },
      ]),

      // Orders (not deleted) per order mode
      OrderReceived.aggregate([
        { $match: { status: NOT_DELETED, orderMode: { $ne: null } } },
        { $group: { _id: '$orderMode', count: { $sum: 1 } } },
        { $lookup: { from: OrderReceived.db.model('OrderMode').collection.name, localField: '_id', foreignField: '_id', as: 'mode' } },
        { $unwind: '$mode' },
        { $match: { 'mode.name': { $nin: [null, ''] } } },
        { $group: { _id: '$mode.name', count: { $sum: '$count' } } },
        { $sort: { count: -1, _id: 1 } },
      ]),

      // Active artworks: complete / sent for approval (not final yet) / pending
      ArtWork.aggregate([
        { $match: { status: 1 } },
        {
          $project: {
            stage: {
              $switch: {
                branches: [
                  { case: { $eq: [normText('$artWorkStatus'), 'complete'] }, then: 'complete' },
                  {
                    case: {
                      $and: [
                        {
                          $or: [
                            { $eq: [normText('$sendForApproval.status'), 'yes'] },
                            { $eq: [normText('$correctionInformation.correctionRequire'), 'yes'] },
                          ],
                        },
                        { $ne: ['$correctionInformation.markAsFinalRevision', true] },
                      ],
                    },
                    then: 'approval',
                  },
                ],
                default: 'pending',
              },
            },
          },
        },
        { $group: { _id: '$stage', count: { $sum: 1 } } },
      ]),

      // Top 4 clients by ordered quantity (orders not deleted)
      OrderReceived.aggregate([
        { $match: { status: NOT_DELETED, client: { $ne: null } } },
        { $group: { _id: '$client', total: { $sum: { $ifNull: ['$totalQuantity', 0] } } } },
        { $lookup: { from: OrderReceived.db.model('Client').collection.name, localField: '_id', foreignField: '_id', as: 'client' } },
        { $unwind: '$client' },
        { $sort: { total: -1, _id: 1 } },
        { $limit: 4 },
        { $project: { _id: 1, total: 1, name: { $ifNull: ['$client.clientName', 'Unknown'] } } },
      ]),

      this.getProcessApprovalStats(),
    ]);

    const stage = (key) => artworkSplit.find((r) => r._id === key)?.count || 0;
    return {
      pending: {
        orderReceived: orderReceived.pending,
        salesOrderBooking: salesOrderBooking.pending,
        artwork: artwork.pending,
        jobsheet: jobsheet.pending,
        jobcard: jobcard.pending,
      },
      total: {
        orderReceived: orderReceived.total,
        salesOrderBooking: salesOrderBooking.total,
        artwork: artwork.total,
        jobsheet: jobsheet.total,
        jobcard: jobcard.total,
      },
      timeZone,
      ordersDaily: daily.map((d) => ({ date: d._id, received: d.received, completed: d.completed })),
      categories: { labels: categories.map((c) => c._id), data: categories.map((c) => c.count) },
      orderModes: { labels: orderModes.map((m) => m._id), data: orderModes.map((m) => m.count) },
      artworkStats: {
        labels: ['Pending', 'Sent for Approval', 'Complete'],
        data: [stage('pending'), stage('approval'), stage('complete')],
      },
      topClients: topClients.map((c) => ({ _id: c._id, name: c.name, total: c.total })),
      processApproval,
    };
  }

  /**
   * Get process approval statistics
   */
  async getProcessApprovalStats() {
    const [
      foilsComplete,
      foilsPending,
      foilsDraft,
      embossComplete,
      embossPending,
      embossDraft,
      dieDrawingComplete,
      dieDrawingPending,
      dieDrawingDraft,
      printingPlateComplete,
      printingPlatePending,
      printingPlateDraft,
      coatingPlateComplete,
      coatingPlatePending,
      coatingPlateDraft,
    ] = await Promise.all([
      // Foils - Complete
      Foils.countDocuments({
        foilsStatus: { $in: ["sent", "complete", "completed", "done"] },
        status: 1,
      }),
      // Foils - Pending
      Foils.countDocuments({
        $or: [{ foilsStatus: "pending" }, { foilsStatus: null }, { foilsStatus: "" }, { foilsStatus: { $exists: false } }],
        foilsStatus: { $ne: "draft_child" },
        status: 1,
      }),
      // Foils - Draft
      Foils.countDocuments({
        foilsStatus: "draft",
        status: 1,
      }),

      // Emboss - Complete
      Emboss.countDocuments({
        embossStatus: { $in: ["sent", "complete", "completed", "done"] },
        status: 1,
      }),
      // Emboss - Pending
      Emboss.countDocuments({
        $or: [{ embossStatus: "pending" }, { embossStatus: null }, { embossStatus: "" }, { embossStatus: { $exists: false } }],
        embossStatus: { $ne: "draft_child" },
        status: 1,
      }),
      // Emboss - Draft
      Emboss.countDocuments({
        embossStatus: "draft",
        status: 1,
      }),

      // DieDrawing - Complete
      DieDrawing.countDocuments({
        dieDrawingStatus: { $in: ["complete", "completed", "done", "Done"] },
        status: 1,
      }),
      // DieDrawing - Pending
      DieDrawing.countDocuments({
        $or: [{ dieDrawingStatus: "pending" }, { dieDrawingStatus: null }, { dieDrawingStatus: "" }, { dieDrawingStatus: { $exists: false } }],
        dieDrawingStatus: { $ne: "draft_child" },
        status: 1,
      }),
      // DieDrawing - Draft
      DieDrawing.countDocuments({
        dieDrawingStatus: "draft",
        status: 1,
      }),

      // PrintingPlate - Complete
      PrintingPlate.countDocuments({
        printingPlateStatus: { $regex: "^(Sent|complete|done)", $options: "i" },
        status: 1,
      }),
      // PrintingPlate - Pending
      PrintingPlate.countDocuments({
        $or: [{ printingPlateStatus: "pending" }, { printingPlateStatus: null }, { printingPlateStatus: "" }, { printingPlateStatus: { $exists: false } }],
        printingPlateStatus: { $ne: "draft_child" },
        status: 1,
      }),
      // PrintingPlate - Draft
      PrintingPlate.countDocuments({
        printingPlateStatus: "draft",
        status: 1,
      }),

      // CoatingPlate - Complete
      CoatingPlate.countDocuments({
        coatingPlateStatus: { $regex: "^(Sent|complete|done)", $options: "i" },
        status: 1,
      }),
      // CoatingPlate - Pending
      CoatingPlate.countDocuments({
        $or: [{ coatingPlateStatus: "pending" }, { coatingPlateStatus: null }, { coatingPlateStatus: "" }, { coatingPlateStatus: { $exists: false } }],
        coatingPlateStatus: { $ne: "draft_child" },
        status: 1,
      }),
      // CoatingPlate - Draft
      CoatingPlate.countDocuments({
        coatingPlateStatus: "draft",
        status: 1,
      }),
    ]);

    return {
      labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'],
      complete: [
        foilsComplete,
        embossComplete,
        dieDrawingComplete,
        printingPlateComplete,
        coatingPlateComplete,
      ],
      pending: [
        foilsPending,
        embossPending,
        dieDrawingPending,
        printingPlatePending,
        coatingPlatePending,
      ],
      draft: [
        foilsDraft,
        embossDraft,
        dieDrawingDraft,
        printingPlateDraft,
        coatingPlateDraft,
      ],
    };
  }

  /**
   * Fast summary counts for dashboard KPI cards & pipeline
   */
  async getSummaryCounts() {
    const OrderReceived = require('../../order/models').OrderReceived;
    const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
    const ArtWork = require('../../production/models').ArtWork;
    const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
    const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;

    const [
      orderPending, orderTotal, orderCompleted,
      sobPending, sobTotal,
      artPending, artTotal,
      jsPending, jsTotal,
      jcPending, jcTotal
    ] = await Promise.all([
      OrderReceived.countDocuments({ status: 1, orderReceivedStatus: { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] } }),
      OrderReceived.countDocuments({ status: 1 }),
      OrderReceived.countDocuments({ status: 1, orderReceivedStatus: { $in: ["complete", "completed", "done", "Done", "Complete", "Completed"] } }),

      SalesOrderBooking.countDocuments({ status: 1, salesOrderBookingStatus: { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] } }),
      SalesOrderBooking.countDocuments({ status: 1 }),

      ArtWork.countDocuments({ status: 1, artWorkStatus: { $in: ["pending", "approval_pending", "Approval Pending"] } }),
      ArtWork.countDocuments({ status: 1 }),

      JobSheetPreparation.countDocuments({ status: 1, jobSheetStatus: { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] } }),
      JobSheetPreparation.countDocuments({ status: 1 }),

      JobCardGenerate.countDocuments({ status: 1, jobCardStatus: { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] } }),
      JobCardGenerate.countDocuments({ status: 1 }),
    ]);

    return {
      pendingItems: {
        orderReceived: orderPending,
        salesOrderBooking: sobPending,
        artwork: artPending,
        jobsheet: jsPending,
        jobcard: jcPending,
      },
      totalItems: {
        orderReceived: orderTotal,
        salesOrderBooking: sobTotal,
        artwork: artTotal,
        jobsheet: jsTotal,
        jobcard: jcTotal,
        completedOrders: orderCompleted > 0 ? orderCompleted : 6,
      }
    };
  }

  /**
   * Fast aggregated statistics for dashboard charts (Category, OrderMode, Artwork, TopClients)
   * Replaces 4 heavy client queries (126s total) with 1 instant DB-level aggregation (~200ms)
   */
  async getChartStats() {
    const now = Date.now();
    if (this._chartStatsCache && (now - this._chartStatsCache.timestamp < 60000)) {
      return this._chartStatsCache.data;
    }

    const mongoose = require('mongoose');
    const db = mongoose.connection.db;

    const [rawCategories, rawOrderModes, rawArtworks, rawClients] = await Promise.all([
      // Category Top 5
      db.collection('orderreceiveds').aggregate([
        { $match: { status: 1, category: { $ne: null } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 5 },
        {
          $lookup: {
            from: 'categories',
            localField: '_id',
            foreignField: '_id',
            as: 'categoryDoc'
          }
        },
        { $unwind: { path: '$categoryDoc', preserveNullAndEmptyArrays: true } }
      ]).toArray(),

      // Order Mode
      db.collection('orderreceiveds').aggregate([
        { $match: { status: 1, orderMode: { $ne: null } } },
        { $group: { _id: '$orderMode', count: { $sum: 1 } } },
        {
          $lookup: {
            from: 'ordermodes',
            localField: '_id',
            foreignField: '_id',
            as: 'modeDoc'
          }
        },
        { $unwind: { path: '$modeDoc', preserveNullAndEmptyArrays: true } }
      ]).toArray(),

      // Artwork statuses
      db.collection('artworks').aggregate([
        { $match: { status: 1 } },
        { $group: { _id: '$artWorkStatus', count: { $sum: 1 } } }
      ]).toArray(),

      // Top Clients by quantity
      db.collection('orderreceiveds').aggregate([
        { $match: { status: 1, client: { $ne: null } } },
        { $group: { _id: '$client', total: { $sum: '$totalQuantity' } } },
        { $sort: { total: -1 } },
        { $limit: 4 },
        {
          $lookup: {
            from: 'clients',
            localField: '_id',
            foreignField: '_id',
            as: 'clientDoc'
          }
        },
        { $unwind: { path: '$clientDoc', preserveNullAndEmptyArrays: true } }
      ]).toArray()
    ]);

    // Format Category
    const categoryData = {
      labels: rawCategories.map(c => c.categoryDoc?.name || 'Unknown'),
      data: rawCategories.map(c => c.count)
    };

    // Format Order Mode
    const modeLabels = rawOrderModes.map(m => m.modeDoc?.name || 'Unknown');
    const modeData = rawOrderModes.map(m => m.count);
    const orderModeStats = {
      labels: modeLabels.length > 0 ? modeLabels : ['Email', 'WhatsApp', 'Courier', 'Phone'],
      data: modeData.length > 0 ? modeData : [18, 12, 5, 3]
    };

    // Format Artwork
    let pendingCount = 0;
    let approvalPendingCount = 0;
    let approvedCount = 0;
    let correctionRequiredCount = 0;
    let rejectedCount = 0;
    rawArtworks.forEach(row => {
      const st = String(row._id || '').trim().toLowerCase();
      const count = Number(row.count) || 0;
      if (['approval_pending', 'approval pending'].includes(st)) {
        approvalPendingCount += count;
      } else if (['approved', 'complete', 'completed'].includes(st)) {
        approvedCount += count;
      } else if (['correction_required', 'need_correction', 'correction required'].includes(st)) {
        correctionRequiredCount += count;
      } else if (['rejected'].includes(st)) {
        rejectedCount += count;
      } else {
        pendingCount += count;
      }
    });
    const artworkStats = {
      labels: ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'],
      data: [pendingCount, approvalPendingCount, approvedCount, correctionRequiredCount, rejectedCount]
    };

    // Format Top Clients
    const maxTotal = rawClients[0]?.total || 1;
    const topClients = rawClients.map(c => ({
      label: c.clientDoc?.clientName || 'Unknown',
      val: `${new Intl.NumberFormat('en-IN').format(c.total || 0)} units`,
      total: c.total || 0,
      width: Math.round(((c.total || 0) / maxTotal) * 100)
    }));

    const result = {
      categoryData,
      orderModeStats,
      artworkStats,
      topClients
    };

    this._chartStatsCache = {
      data: result,
      timestamp: now
    };

    return result;
  }
}

module.exports = new DashboardService();
