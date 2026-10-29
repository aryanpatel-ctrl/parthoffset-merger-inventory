const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const JobWorkChallan = require('../models').JobWorkChallan;
const MaterialIssue = require('../../inventory/models').MaterialIssue;
const InventoryStock = require('../../inventory/models').InventoryStock;
const { postStockMovement } = require('../../inventory/services/stockLedger.service');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS, CHALLAN_STATUS, TRANSACTION_TYPE } = require('../../../core/config/constants');
const withTransaction = require('../../../core/utils/withTransaction');

/**
 * Job Work Challan Service
 * Handles outward and inward job work challans
 */
class JobWorkChallanService extends BaseService {
  constructor() {
    super(JobWorkChallan, 'JobWorkChallan', {
      searchFields: ['challanNumber', 'process', 'remarks'],
      defaultPopulate: [
        { path: 'vendor', select: 'vendorName email phone address' },
        { path: 'jobCard', select: 'jobCardNo date quality', populate: { path: 'jobCardNo', select: 'jobCardNo' } },
        { path: 'outwardChallanRef', select: 'challanNumber challanDate vendor' },
        { path: 'sentBy', select: 'name email' },
        { path: 'receivedBy', select: 'name email' },
        { path: 'createdBy', select: 'name email' },
      ],
    });
  }

  /**
   * Create outward challan (send to vendor)
   * @param {Object} data - Challan data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  async createOutward(data, userId) {
    const challanNumber = await JobWorkChallan.generateChallanNumber('outward');

    const challanData = {
      ...data,
      challanNumber,
      challanType: 'outward',
      challanStatus: CHALLAN_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    const challan = await JobWorkChallan.create(challanData);

    logger.info('Outward Job Work Challan created', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      vendor: challan.vendor,
      userId,
    });

    return challan;
  }

  /**
   * Create inward challan (receive from vendor)
   * @param {Object} data - Challan data (must include outwardChallanRef)
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  async createInward(data, userId) {
    // Validate outward challan reference
    if (!data.outwardChallanRef) {
      throw ApiError.badRequest('Outward challan reference is required for inward challan');
    }

    const outwardChallan = await JobWorkChallan.findById(data.outwardChallanRef);
    if (!outwardChallan) {
      throw ApiError.notFound('Outward challan not found');
    }

    if (outwardChallan.challanType !== 'outward') {
      throw ApiError.badRequest('Referenced challan is not an outward challan');
    }

    const validStatuses = ['sent', 'acknowledged', 'in_process', 'ready'];
    if (!validStatuses.includes(outwardChallan.challanStatus)) {
      throw ApiError.badRequest(
        `Cannot create inward for outward challan in '${outwardChallan.challanStatus}' status`
      );
    }

    const challanNumber = await JobWorkChallan.generateChallanNumber('inward');

    // Pre-populate items from outward challan if not provided
    let items = data.items;
    if (!items || items.length === 0) {
      items = outwardChallan.items.map((item) => ({
        itemType: item.itemType,
        itemName: item.itemName,
        specification: item.specification,
        batchNumber: item.batchNumber,
        sentQty: item.sentQty,
        unit: item.unit,
        inventoryStock: item.inventoryStock,
        rate: item.rate,
      }));
    }

    const challanData = {
      ...data,
      challanNumber,
      challanType: 'inward',
      vendor: outwardChallan.vendor,
      jobCard: outwardChallan.jobCard,
      process: outwardChallan.process,
      items,
      challanStatus: CHALLAN_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    const challan = await JobWorkChallan.create(challanData);

    // Link inward to outward
    outwardChallan.inwardChallans.push(challan._id);
    outwardChallan.updatedBy = userId;
    await outwardChallan.save();

    logger.info('Inward Job Work Challan created', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      outwardRef: outwardChallan.challanNumber,
      userId,
    });

    return challan;
  }

  /**
   * Send outward challan - uses reservation system for job card linked challans
   * - WITH jobCard & materialIssue: Uses reservation system (proper flow)
   * - WITHOUT jobCard: Direct stock deduction (backward compatible)
   *
   * @param {string} id - Challan ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async sendOutward(id, userId) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const challan = await JobWorkChallan.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);

      if (!challan) {
        throw ApiError.notFound('Job Work Challan not found');
      }

      if (challan.challanType !== 'outward') {
        throw ApiError.badRequest('This is not an outward challan');
      }

      if (challan.challanStatus !== CHALLAN_STATUS.DRAFT) {
        throw ApiError.badRequest(
          `Cannot send challan in '${challan.challanStatus}' status`
        );
      }

      if (!challan.items || challan.items.length === 0) {
        throw ApiError.badRequest('Cannot send challan without items');
      }

      // Get vendor info for logging
      const Vendor = require('../../master/models').Vendor;
      const vendor = await Vendor.findById(challan.vendor).session(session);
      const vendorName = vendor?.vendorName || 'Unknown Vendor';

      const transactionIds = [];
      const inventoryStockService = require('../../inventory/services/inventoryStock.service');

      // Determine if we're using reservation system or direct deduction
      const useReservationSystem = !!challan.jobCard;

      // Process each item
      for (let i = 0; i < challan.items.length; i++) {
        const item = challan.items[i];
        if (item.sentQty <= 0) continue;

        if (useReservationSystem && item.materialIssueRef && item.materialIssueItemIndex !== undefined) {
          // JOB WORK FLOW: Use reservation system
          // Get the material issue to find the stock reference
          const materialIssue = await MaterialIssue.findById(item.materialIssueRef).session(session);

          if (!materialIssue) {
            throw ApiError.badRequest(`Material Issue not found for item: ${item.itemName}`);
          }

          const miItem = materialIssue.items[item.materialIssueItemIndex];
          if (!miItem) {
            throw ApiError.badRequest(`Invalid material issue item index for: ${item.itemName}`);
          }

          // Validate available quantity
          const availableQty = (miItem.issuedQty || 0) - (miItem.returnedQty || 0) - (miItem.sentToJobWorkQty || 0);
          if (item.sentQty > availableQty) {
            throw ApiError.badRequest(
              `Cannot send ${item.sentQty} of ${item.itemName}. Available from Material Issue: ${availableQty}`
            );
          }

          // Get stock reference from material issue item
          const stockId = miItem.inventoryStock || item.inventoryStock;
          if (!stockId) {
            logger.warn(`No stock reference for item: ${item.itemName}`, { challanId: challan._id });
            continue;
          }

          // Release reservation and deduct stock
          await inventoryStockService.releaseAndDeductForJobWork({
            stockId,
            jobCardId: challan.jobCard,
            challanId: challan._id,
            challanNumber: challan.challanNumber,
            lineKey: `line-${i}`,
            quantity: item.sentQty,
            vendorId: challan.vendor,
            vendorName,
          }, userId, session);

          // Update material issue: track sent qty (inside this transaction)
          await this._addSentToJobWorkQty(
            materialIssue,
            item.materialIssueItemIndex,
            item.sentQty,
            userId,
            session
          );

          // Store stock reference in challan item for inward processing
          challan.items[i].inventoryStock = stockId;

          logger.info(`[JOB WORK SEND] Sent ${item.sentQty} ${item.unit} from reservation`, {
            challanNumber: challan.challanNumber,
            itemName: item.itemName,
            stockId,
          });

        } else if (item.inventoryStock) {
          // DIRECT FLOW (backward compatible): stock out through the ledger (only free stock can go)
          const stockExists = await InventoryStock.exists({ _id: item.inventoryStock, status: { $ne: STATUS.DELETED } }).session(session);
          if (stockExists) {
            const { stock, transaction } = await postStockMovement(
              {
                stockId: item.inventoryStock,
                itemName: item.itemName,
                qty: -item.sentQty,
                transactionType: TRANSACTION_TYPE.JOB_WORK_OUT,
                referenceType: 'JobWorkChallan',
                referenceId: challan._id,
                referenceNumber: challan.challanNumber,
                idempotencyKey: `JobWorkChallan:${challan._id}:out:line-${i}`,
                userId,
                remarks: `Job Work Outward ${challan.challanNumber} - Sent to ${vendorName} for ${challan.process}`,
              },
              session
            );

            transactionIds.push(transaction._id);

            logger.info(`[JOB WORK SEND] Direct deduct ${item.sentQty} ${item.unit}`, {
              challanNumber: challan.challanNumber,
              itemName: item.itemName,
              stockId: stock._id,
            });
          }
        }
      }

      // Update challan status
      challan.challanStatus = CHALLAN_STATUS.SENT;
      challan.sentAt = new Date();
      challan.sentBy = userId;
      if (transactionIds.length > 0) {
        challan.inventoryTransactions = transactionIds;
      }
      challan.updatedBy = userId;
      await challan.save({ session });

      await session.commitTransaction();

      logger.info('Outward challan sent', {
        id: challan._id,
        challanNumber: challan.challanNumber,
        useReservationSystem,
        vendorName,
        itemCount: challan.items.length,
        userId,
      });

      return challan;
    } catch (error) {
      await session.abortTransaction();
      logger.error('Failed to send outward challan', {
        id,
        error: error.message,
      });
      throw error;
    } finally {
      session.endSession();
    }
  }

  /**
   * Same as materialIssueService.updateSentToJobWorkQty, but on the loaded issue and inside the
   * caller's transaction (so the challan, stock and issue commit or abort together).
   * @private
   */
  async _addSentToJobWorkQty(issue, itemIndex, sentQty, userId, session) {
    const item = issue.items[itemIndex];
    if (!item) {
      throw ApiError.badRequest(`Invalid item index: ${itemIndex}`);
    }
    const currentSent = item.sentToJobWorkQty || 0;
    const issuedQty = item.issuedQty || 0;
    const returnedQty = item.returnedQty || 0;
    const availableQty = issuedQty - returnedQty - currentSent;
    if (sentQty > availableQty) {
      throw ApiError.badRequest(
        `Cannot send ${sentQty}. Available: ${availableQty} (Issued: ${issuedQty}, Returned: ${returnedQty}, Already Sent: ${currentSent})`
      );
    }
    const newTotalSent = currentSent + sentQty;
    item.sentToJobWorkQty = newTotalSent;
    if (newTotalSent >= issuedQty - returnedQty) {
      item.reservationStatus = 'fully_sent';
    } else if (newTotalSent > 0) {
      item.reservationStatus = 'partially_sent';
    }
    issue.updatedBy = userId;
    await issue.save({ session });
  }

  /**
   * Edit a challan: drafts only (after sending / receiving the stock has moved). The status and
   * workflow fields are never changed here.
   */
  async update(id, data, userId) {
    const updateData = { ...data, updatedBy: userId };
    [
      '_id', 'createdAt', 'createdBy', 'challanNumber', 'challanType', 'challanStatus', 'status',
      'outwardChallanRef', 'inwardChallans', 'inventoryTransactions', 'sentAt', 'sentBy', 'receivedAt',
      'receivedBy', 'closedAt', 'closedBy', 'vendorAcknowledgedAt',
    ].forEach((field) => delete updateData[field]);

    const updated = await JobWorkChallan.findOneAndUpdate(
      { _id: id, status: { $ne: STATUS.DELETED }, challanStatus: CHALLAN_STATUS.DRAFT },
      { $set: updateData },
      { new: true, runValidators: true }
    );
    if (updated) return updated;

    const current = await JobWorkChallan.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('challanNumber challanStatus').lean();
    if (!current) throw ApiError.notFound('Job Work Challan not found');
    throw ApiError.badRequest(`Only draft challans can be edited. ${current.challanNumber} is ${current.challanStatus}.`);
  }

  /**
   * Delete a challan: drafts only. A sent / received challan moved stock and stays on record
   * (cancel is also drafts only).
   */
  async delete(id, userId, reason = 'No reason provided') {
    const challan = await JobWorkChallan.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('challanNumber challanStatus challanType outwardChallanRef inwardChallans').lean();
    if (!challan) throw ApiError.notFound('Job Work Challan not found');
    if (challan.challanStatus !== CHALLAN_STATUS.DRAFT) {
      throw ApiError.badRequest(`${challan.challanNumber} is ${challan.challanStatus}; only draft challans can be deleted.`);
    }

    const deleted = await withTransaction(async (session) => {
      const doc = await JobWorkChallan.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED }, challanStatus: CHALLAN_STATUS.DRAFT },
        { $set: { status: STATUS.DELETED, updatedBy: userId } },
        { new: true, session, context: { reason, userId } }
      );
      if (!doc) throw ApiError.badRequest(`${challan.challanNumber} is no longer a draft; it cannot be deleted.`);
      // A draft inward is unlinked from its outward challan
      if (challan.challanType === 'inward' && challan.outwardChallanRef) {
        await JobWorkChallan.updateOne(
          { _id: challan.outwardChallanRef },
          { $pull: { inwardChallans: doc._id } },
          { session }
        );
      }
      return doc;
    });

    logger.info('Job Work Challan deleted', { id, challanNumber: challan.challanNumber, userId, reason });
    return deleted;
  }

  /**
   * Acknowledge outward challan by vendor
   * @param {string} id - Challan ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async acknowledgeOutward(id, userId) {
    const challan = await this.getById(id);

    if (challan.challanType !== 'outward') {
      throw ApiError.badRequest('This is not an outward challan');
    }

    if (challan.challanStatus !== CHALLAN_STATUS.SENT) {
      throw ApiError.badRequest(
        `Cannot acknowledge challan in '${challan.challanStatus}' status`
      );
    }

    challan.challanStatus = CHALLAN_STATUS.ACKNOWLEDGED;
    challan.vendorAcknowledgedAt = new Date();
    challan.updatedBy = userId;
    await challan.save();

    logger.info('Outward challan acknowledged', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      userId,
    });

    return challan;
  }

  /**
   * Update outward challan status (in_process, ready)
   * @param {string} id - Challan ID
   * @param {string} newStatus - New status
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async updateOutwardStatus(id, newStatus, userId) {
    const challan = await this.getById(id);

    if (challan.challanType !== 'outward') {
      throw ApiError.badRequest('This is not an outward challan');
    }

    const validTransitions = {
      [CHALLAN_STATUS.ACKNOWLEDGED]: [CHALLAN_STATUS.IN_PROCESS],
      [CHALLAN_STATUS.IN_PROCESS]: [CHALLAN_STATUS.READY],
    };

    if (!validTransitions[challan.challanStatus]?.includes(newStatus)) {
      throw ApiError.badRequest(
        `Cannot transition from '${challan.challanStatus}' to '${newStatus}'`
      );
    }

    challan.challanStatus = newStatus;
    challan.updatedBy = userId;
    await challan.save();

    logger.info('Outward challan status updated', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      newStatus,
      userId,
    });

    return challan;
  }

  /**
   * Receive inward challan - adds good qty back to inventory with auto-wastage calculation
   * @param {string} id - Challan ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async receiveInward(id, userId) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const challan = await JobWorkChallan.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);

      if (!challan) {
        throw ApiError.notFound('Job Work Challan not found');
      }

      if (challan.challanType !== 'inward') {
        throw ApiError.badRequest('This is not an inward challan');
      }

      if (challan.challanStatus !== CHALLAN_STATUS.DRAFT) {
        throw ApiError.badRequest(
          `Cannot receive challan in '${challan.challanStatus}' status`
        );
      }

      // Get outward challan for sent quantities (for wastage calculation)
      let outwardChallan = null;
      if (challan.outwardChallanRef) {
        outwardChallan = await JobWorkChallan.findById(challan.outwardChallanRef).session(session);
      }

      const transactionIds = [];
      const inventoryStockService = require('../../inventory/services/inventoryStock.service');
      const useReservationSystem = !!challan.jobCard;

      // Track totals for auto-calculation
      let totalSentQty = 0;
      let totalReceivedQty = 0;
      let totalGoodQty = 0;
      let totalRejectedQty = 0;
      let totalShortageQty = 0;
      let totalWastageQty = 0;

      // Process each item - add good qty back to stock with auto-calculations
      for (let i = 0; i < challan.items.length; i++) {
        const item = challan.items[i];
        const goodQty = item.goodQty || 0;
        const receivedQty = item.receivedQty || 0;
        const rejectedQty = item.rejectedQty || 0;

        // Get sent qty from outward challan or item itself
        let sentQty = item.sentQty || 0;
        if (outwardChallan && outwardChallan.items[i]) {
          sentQty = outwardChallan.items[i].sentQty || sentQty;
        }

        // AUTO-CALCULATE: Shortage
        const shortageQty = Math.max(0, sentQty - receivedQty);
        challan.items[i].shortageQty = shortageQty;

        // AUTO-CALCULATE: Wastage (total loss = sent - good received)
        const wastageQty = Math.max(0, sentQty - goodQty);
        challan.items[i].wastageQty = wastageQty;

        // AUTO-CALCULATE: Wastage percent
        const wastagePercent = sentQty > 0 ? ((wastageQty / sentQty) * 100) : 0;
        challan.items[i].wastagePercent = parseFloat(wastagePercent.toFixed(2));

        // Determine wastage reason
        if (shortageQty > 0 && rejectedQty > 0) {
          challan.items[i].wastageReason = 'shortage';
        } else if (rejectedQty > 0) {
          challan.items[i].wastageReason = 'rejection';
        } else if (wastageQty > 0) {
          challan.items[i].wastageReason = 'process_loss';
        }

        // Update totals
        totalSentQty += sentQty;
        totalReceivedQty += receivedQty;
        totalGoodQty += goodQty;
        totalRejectedQty += rejectedQty;
        totalShortageQty += shortageQty;
        totalWastageQty += wastageQty;

        if (goodQty <= 0) continue;

        // Get stock reference
        let stockId = item.inventoryStock;
        if (!stockId && outwardChallan && outwardChallan.items[i]) {
          stockId = outwardChallan.items[i].inventoryStock;
        }

        if (!stockId) {
          logger.warn(`No stock reference for inward item: ${item.itemName}`, { challanId: challan._id });
          continue;
        }

        if (useReservationSystem) {
          // JOB WORK FLOW: Use the new stock service method
          await inventoryStockService.addFromJobWorkInward({
            stockId,
            challanId: challan._id,
            challanNumber: challan.challanNumber,
            lineKey: `line-${i}`,
            goodQty,
            rejectedQty,
            shortageQty,
            vendorId: challan.vendor,
          }, userId, session);

          logger.info(`[JOB WORK RECEIVE] Added ${goodQty} ${item.unit} back to stock`, {
            challanNumber: challan.challanNumber,
            itemName: item.itemName,
            wastageQty,
            wastagePercent: challan.items[i].wastagePercent,
          });

        } else {
          // DIRECT FLOW (backward compatible): good qty back in through the ledger, at the row's current rate
          const stockExists = await InventoryStock.exists({ _id: stockId, status: { $ne: STATUS.DELETED } }).session(session);
          if (stockExists) {
            const { transaction } = await postStockMovement(
              {
                stockId,
                itemName: item.itemName,
                qty: goodQty,
                transactionType: TRANSACTION_TYPE.JOB_WORK_IN,
                referenceType: 'JobWorkChallan',
                referenceId: challan._id,
                referenceNumber: challan.challanNumber,
                idempotencyKey: `JobWorkChallan:${challan._id}:in:line-${i}`,
                userId,
                remarks: `Job Work Inward ${challan.challanNumber} - Received from vendor after ${challan.process}. Wastage: ${wastageQty} (${challan.items[i].wastagePercent}%)`,
              },
              session
            );

            transactionIds.push(transaction._id);
          }
        }
      }

      // Update challan totals (auto-calculated)
      challan.totalWastageQty = totalWastageQty;
      challan.totalShortageQty = totalShortageQty;
      challan.overallWastagePercent = totalSentQty > 0
        ? parseFloat(((totalWastageQty / totalSentQty) * 100).toFixed(2))
        : 0;

      // Update challan status
      challan.challanStatus = CHALLAN_STATUS.RECEIVED;
      challan.receivedAt = new Date();
      challan.receivedBy = userId;
      challan.actualReturnDate = new Date();
      if (transactionIds.length > 0) {
        challan.inventoryTransactions = transactionIds;
      }
      challan.updatedBy = userId;
      await challan.save({ session });

      // Update outward challan status if fully received
      if (outwardChallan) {
        // Update received qty on outward items
        for (let i = 0; i < outwardChallan.items.length; i++) {
          if (challan.items[i]) {
            outwardChallan.items[i].receivedQty =
              (outwardChallan.items[i].receivedQty || 0) + (challan.items[i].goodQty || 0);
          }
        }

        if (outwardChallan.isFullyReceived) {
          outwardChallan.challanStatus = CHALLAN_STATUS.CLOSED;
          outwardChallan.closedAt = new Date();
        }
        outwardChallan.updatedBy = userId;
        await outwardChallan.save({ session });
      }

      await session.commitTransaction();

      logger.info('Inward challan received - stock added with wastage tracking', {
        id: challan._id,
        challanNumber: challan.challanNumber,
        totalGoodQty,
        totalWastageQty,
        overallWastagePercent: challan.overallWastagePercent,
        transactionsCreated: transactionIds.length,
        userId,
      });

      return challan;
    } catch (error) {
      await session.abortTransaction();
      logger.error('Failed to receive inward challan', {
        id,
        error: error.message,
      });
      throw error;
    } finally {
      session.endSession();
    }
  }

  /**
   * Close inward challan
   * @param {string} id - Challan ID
   * @param {string} userId - User ID
   * @returns {Promise<Document>}
   */
  async closeInward(id, userId) {
    const challan = await this.getById(id);

    if (challan.challanType !== 'inward') {
      throw ApiError.badRequest('This is not an inward challan');
    }

    if (challan.challanStatus !== CHALLAN_STATUS.RECEIVED) {
      throw ApiError.badRequest(
        `Cannot close challan in '${challan.challanStatus}' status`
      );
    }

    challan.challanStatus = CHALLAN_STATUS.CLOSED;
    challan.closedAt = new Date();
    challan.closedBy = userId;
    challan.updatedBy = userId;
    await challan.save();

    logger.info('Inward challan closed', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      userId,
    });

    return challan;
  }

  /**
   * Cancel challan (draft only)
   * @param {string} id - Challan ID
   * @param {string} userId - User ID
   * @param {string} reason - Cancellation reason
   * @returns {Promise<Document>}
   */
  async cancel(id, userId, reason) {
    const challan = await this.getById(id);

    if (challan.challanStatus !== CHALLAN_STATUS.DRAFT) {
      throw ApiError.badRequest(
        `Cannot cancel challan in '${challan.challanStatus}' status. Only draft challans can be cancelled.`
      );
    }

    challan.challanStatus = CHALLAN_STATUS.CANCELLED;
    challan.remarks = reason ? `Cancelled: ${reason}` : challan.remarks;
    challan.updatedBy = userId;
    await challan.save();

    logger.info('Job Work Challan cancelled', {
      id: challan._id,
      challanNumber: challan.challanNumber,
      cancelledBy: userId,
    });

    return challan;
  }

  /**
   * Get challans by vendor
   * @param {string} vendorId - Vendor ID
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getByVendor(vendorId, query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ vendor: vendorId }),
    });
  }

  /**
   * Get challans by Job Card
   * @param {string} jobCardId - Job Card ID
   * @returns {Promise<Array>}
   */
  async getByJobCard(jobCardId) {
    return JobWorkChallan.find({
      jobCard: jobCardId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get pending outward challans
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPendingOutward(query = {}) {
    const pendingStatuses = [CHALLAN_STATUS.SENT, CHALLAN_STATUS.ACKNOWLEDGED, CHALLAN_STATUS.IN_PROCESS, CHALLAN_STATUS.READY];
    return this.getAll({
      ...query,
      filter: JSON.stringify({ challanType: 'outward', challanStatus: { $in: pendingStatuses } }),
    });
  }

  /**
   * Get outward challans ready for inward
   * @param {string} vendorId - Optional vendor filter
   * @returns {Promise<Array>}
   */
  async getReadyForInward(vendorId = null) {
    const query = {
      challanType: 'outward',
      challanStatus: { $in: [CHALLAN_STATUS.SENT, CHALLAN_STATUS.ACKNOWLEDGED, CHALLAN_STATUS.IN_PROCESS, CHALLAN_STATUS.READY] },
      status: { $ne: STATUS.DELETED },
    };

    if (vendorId) {
      query.vendor = vendorId;
    }

    return JobWorkChallan.find(query)
      .select('_id challanNumber vendor process challanDate expectedReturnDate items challanStatus')
      .populate('vendor', 'vendorName')
      .sort({ expectedReturnDate: 1 });
  }

  // =====================================================================
  // JOB WORK AVAILABILITY METHODS (Phase 4)
  // These methods help frontend get available items from Material Issue
  // =====================================================================

  /**
   * Get available items for job work outward from a job card
   * Returns all material issues for the job card with items that can still be sent
   *
   * @param {string} jobCardId - Job Card ID
   * @returns {Array} Material issues with available items
   */
  async getAvailableItemsForOutward(jobCardId) {
    const materialIssueService = require('../../inventory/services/materialIssue.service');
    return materialIssueService.getByJobCardWithAvailability(jobCardId);
  }

  /**
   * Validate outward challan items against available quantities from Material Issue
   * Returns array of validation errors (empty if valid)
   *
   * @param {Document} challan - Job Work Challan document
   * @returns {Array} Validation errors
   */
  async validateOutwardItems(challan) {
    if (!challan.jobCard) {
      // No job card - skip validation (direct flow)
      return [];
    }

    const materialIssueService = require('../../inventory/services/materialIssue.service');
    const errors = [];

    for (let i = 0; i < challan.items.length; i++) {
      const item = challan.items[i];

      if (!item.materialIssueRef) {
        // Item doesn't have material issue reference - skip validation
        continue;
      }

      if (item.materialIssueItemIndex === undefined) {
        errors.push(`Item ${i + 1} (${item.itemName}): Material issue item index is required`);
        continue;
      }

      // Get available items from material issue
      const availableItems = await materialIssueService.getItemsAvailableForJobWork(item.materialIssueRef);

      const availableItem = availableItems.find(
        a => a.itemIndex === item.materialIssueItemIndex
      );

      if (!availableItem) {
        errors.push(`Item ${i + 1} (${item.itemName}): Not available in material issue or already fully sent`);
        continue;
      }

      if (item.sentQty > availableItem.availableQty) {
        errors.push(
          `Item ${i + 1} (${item.itemName}): Cannot send ${item.sentQty}. ` +
          `Available from Material Issue: ${availableItem.availableQty} ${item.unit}`
        );
      }
    }

    return errors;
  }

  /**
   * Get all material issues for a job card that have available items
   * Convenience method for frontend dropdown
   *
   * @param {string} jobCardId - Job Card ID
   * @returns {Array} List of material issues with summary
   */
  async getMaterialIssuesForJobCard(jobCardId) {
    const issues = await MaterialIssue.find({
      jobCard: jobCardId,
      issueStatus: { $in: ['issued', 'partially_returned'] },
      status: { $ne: 2 },
    }).select('_id issueNumber issueDate items issueStatus').sort({ issueDate: 1 });

    return issues.map(issue => {
      const availableItems = issue.items.filter(item => {
        const available = (item.issuedQty || 0) - (item.returnedQty || 0) - (item.sentToJobWorkQty || 0);
        return available > 0;
      });

      return {
        materialIssueId: issue._id,
        issueNumber: issue.issueNumber,
        issueDate: issue.issueDate,
        issueStatus: issue.issueStatus,
        totalItems: issue.items.length,
        availableItemsCount: availableItems.length,
        hasAvailableItems: availableItems.length > 0,
      };
    }).filter(issue => issue.hasAvailableItems);
  }

  /**
   * Get Job Cards that have available items for Job Work Outward
   * Only returns Job Cards that:
   * 1. Have stock verified (jobCardStatus: 'stock_available' or 'stock_shortfall')
   * 2. Have confirmed Material Issues (issueStatus: 'issued' or 'partially_returned')
   * 3. Have items that haven't been fully sent to job work yet
   *
   * @returns {Array} List of job cards with available items count
   */
  async getJobCardsWithAvailableItems() {
    // Find all Material Issues that are confirmed and have items
    // Also filter by Job Card stock status (must be verified)
    const issues = await MaterialIssue.find({
      jobCard: { $ne: null },
      issueStatus: { $in: ['issued', 'partially_returned'] },
      status: { $ne: 2 },
    })
      .populate({
        path: 'jobCard',
        select: 'jobCardNo date quality artWorkDetails jobCardStatus',
        // Only get Job Cards with verified stock
        match: { jobCardStatus: { $in: ['stock_available', 'stock_shortfall'] } },
        // Populate the nested jobCardNo reference to get actual job card number
        populate: {
          path: 'jobCardNo',
          select: 'jobCardNo',
        },
      })
      .select('jobCard items issueNumber')
      .lean();

    // Group by job card and calculate available items
    const jobCardMap = new Map();

    for (const issue of issues) {
      // Skip if jobCard was filtered out by match condition
      if (!issue.jobCard) continue;

      const jobCardId = issue.jobCard._id.toString();

      // Calculate available items for this issue
      const availableItems = (issue.items || []).filter(item => {
        const available = (item.issuedQty || 0) - (item.returnedQty || 0) - (item.sentToJobWorkQty || 0);
        return available > 0;
      });

      if (availableItems.length === 0) continue;

      // Get job card number - handle nested structure
      // Structure: JobCardGenerate.jobCardNo -> JobSheetPreparation.jobCardNo (string)
      let jobCardNumber = 'N/A';
      const jcNo = issue.jobCard.jobCardNo;
      if (typeof jcNo === 'object' && jcNo?.jobCardNo) {
        // Nested: populated JobSheetPreparation reference
        jobCardNumber = jcNo.jobCardNo;
      } else if (typeof jcNo === 'string') {
        // Direct string value
        jobCardNumber = jcNo;
      } else if (jcNo) {
        // ObjectId not populated - use as string
        jobCardNumber = jcNo.toString();
      }

      // Add or update job card in map
      if (jobCardMap.has(jobCardId)) {
        const existing = jobCardMap.get(jobCardId);
        existing.availableItemsCount += availableItems.length;
        existing.materialIssueCount += 1;
      } else {
        jobCardMap.set(jobCardId, {
          _id: issue.jobCard._id,
          jobCardNumber,
          date: issue.jobCard.date,
          quality: issue.jobCard.quality,
          artWorkDetails: issue.jobCard.artWorkDetails,
          jobCardStatus: issue.jobCard.jobCardStatus,
          availableItemsCount: availableItems.length,
          materialIssueCount: 1,
        });
      }
    }

    // Convert map to array and sort by date (newest first)
    return Array.from(jobCardMap.values()).sort((a, b) => {
      return new Date(b.date || 0) - new Date(a.date || 0);
    });
  }
}

module.exports = new JobWorkChallanService();
