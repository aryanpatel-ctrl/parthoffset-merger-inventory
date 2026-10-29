const BaseService = require('../../../core/services').BaseService;
const PurchaseReturn = require('../models').PurchaseReturn;
const GRN = require('../models').GRN;
const ApiError = require('../../../core/utils/ApiError');
const { STATUS, PURCHASE_RETURN_STATUS } = require('../../../core/config/constants');

// Returns still open: not decided yet, waiting for the replacement goods, or waiting for the debit note to be settled
const PENDING_RETURN_STATUSES = [
  PURCHASE_RETURN_STATUS.DRAFT,
  PURCHASE_RETURN_STATUS.SUBMITTED,
  PURCHASE_RETURN_STATUS.SENT_TO_VENDOR,
  PURCHASE_RETURN_STATUS.ACKNOWLEDGED,
  PURCHASE_RETURN_STATUS.REPLACEMENT_PENDING,
  PURCHASE_RETURN_STATUS.DEBIT_NOTE_RAISED,
];

/**
 * Purchase Return Service
 * Handles purchase returns for rejected items from GRN
 */
class PurchaseReturnService extends BaseService {
  constructor() {
    super(PurchaseReturn, 'PurchaseReturn', {
      searchFields: ['returnNumber', 'remarks'],
      // List rows: no decision / message history or attachments; only the populated numbers and names the list reads
      listSelect: '-decisionHistory -communicationLog -attachments -replacement.grns',
      listPopulate: [
        { path: 'grn', select: 'grnNumber' },
        { path: 'purchaseOrder', select: 'poNumber' },
        { path: 'supplier', select: 'supplierName supplierCode' },
        { path: 'createdBy', select: 'name' },
      ],
      defaultPopulate: [
        { path: 'grn', select: 'grnNumber receiptDate' },
        { path: 'purchaseOrder', select: 'poNumber' },
        { path: 'supplier', select: 'supplierName supplierCode email phoneNo gstNo officeAddress' },
        { path: 'debitNote', select: 'debitNoteNumber debitNoteStatus totalAmount' },
        { path: 'createdBy', select: 'name email' },
        { path: 'submittedBy', select: 'name email' },
        { path: 'resolvedBy', select: 'name email' },
      ],
    });
  }

  /**
   * Get purchase returns by GRN
   * @param {string} grnId - GRN ID
   * @returns {Promise<Array>}
   */
  async getByGRN(grnId) {
    return PurchaseReturn.find({
      grn: grnId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get purchase returns by supplier
   * @param {string} supplierId - Supplier ID
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getBySupplier(supplierId, query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ supplier: supplierId }),
    });
  }

  /**
   * Get pending purchase returns
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPending(query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ returnStatus: { $in: PENDING_RETURN_STATUSES } }),
    });
  }

  /**
   * Get statistics for dashboard
   * @returns {Promise<Object>}
   */
  async getStats() {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [pendingCount, thisMonthCount, thisMonthValue, avgResolutionDays] = await Promise.all([
      // Pending returns count
      PurchaseReturn.countDocuments({
        returnStatus: { $in: PENDING_RETURN_STATUSES },
        status: { $ne: STATUS.DELETED },
      }),

      // Returns this month
      PurchaseReturn.countDocuments({
        createdAt: { $gte: startOfMonth },
        status: { $ne: STATUS.DELETED },
      }),

      // Value this month
      PurchaseReturn.aggregate([
        {
          $match: {
            createdAt: { $gte: startOfMonth },
            status: { $ne: STATUS.DELETED },
          },
        },
        {
          $group: {
            _id: null,
            totalValue: { $sum: '$totalAmount' },
          },
        },
      ]),

      // Average resolution days (for closed returns)
      PurchaseReturn.aggregate([
        {
          $match: {
            returnStatus: PURCHASE_RETURN_STATUS.CLOSED,
            closedAt: { $exists: true },
            status: { $ne: STATUS.DELETED },
          },
        },
        {
          $project: {
            resolutionDays: {
              $divide: [
                { $subtract: ['$closedAt', '$createdAt'] },
                1000 * 60 * 60 * 24, // Convert to days
              ],
            },
          },
        },
        {
          $group: {
            _id: null,
            avgDays: { $avg: '$resolutionDays' },
          },
        },
      ]),
    ]);

    return {
      pendingCount,
      thisMonthCount,
      thisMonthValue: thisMonthValue[0]?.totalValue || 0,
      avgResolutionDays: Math.round(avgResolutionDays[0]?.avgDays || 0),
    };
  }

  /**
   * Check if Purchase Return can be created for a GRN
   * @param {string} grnId - GRN ID
   * @returns {Promise<Object>}
   */
  async canCreateFromGRN(grnId) {
    const grn = await GRN.findById(grnId);

    if (!grn) {
      return { canCreate: false, reason: 'GRN not found' };
    }

    if (grn.grnStatus !== 'posted') {
      return { canCreate: false, reason: 'GRN must be posted first' };
    }

    if (grn.purchaseReturn) {
      return { canCreate: false, reason: 'Purchase Return already exists' };
    }

    const hasRejections = grn.items.some((item) => item.rejectedQty > 0);
    if (!hasRejections) {
      return { canCreate: false, reason: 'No rejected items in GRN' };
    }

    const rejectedItems = grn.items.filter((item) => item.rejectedQty > 0);
    const totalRejectedQty = rejectedItems.reduce((sum, item) => sum + item.rejectedQty, 0);
    const totalRejectedValue = rejectedItems.reduce(
      (sum, item) => sum + item.rejectedQty * item.rate,
      0
    );

    return {
      canCreate: true,
      rejectedItemCount: rejectedItems.length,
      totalRejectedQty,
      totalRejectedValue,
    };
  }

  /**
   * Returns come only from QC: the rejected quantity of a completed GRN (purchaseReturnFlow.createFromGrn,
   * priced by the GST engine). A manual create is refused here too, whoever calls it.
   */
  async create() {
    throw ApiError.badRequest('Purchase returns are created automatically when a GRN with rejected quantity is completed. Record the rejection in the GRN quality check.');
  }

  /** Purchase return list status buttons: documents per returnStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(PurchaseReturn, 'returnStatus');
  }
}

module.exports = new PurchaseReturnService();
