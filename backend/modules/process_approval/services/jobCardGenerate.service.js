const BaseService = require('../../../core/services').BaseService;
const JobCardGenerate = require('../models').JobCardGenerate;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const { InventoryStock, MaterialRequisition, PurchaseOrder, GRN, MaterialIssue } = require('../../inventory/models');
const { Category, PaperType, Coating } = require('../../master/models');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const ArtWork = require('../../production/models').ArtWork;
require('../../order/models');
const { escapeRegex, buildSortQuery, parseFilter } = require('../../../core/utils/queryBuilder');

// Fields a normal create / edit may not set
const PROTECTED_FIELDS = [
  'jobCardStatus', 'stockVerifiedBy', 'stockVerifiedAt', 'stockVerificationResult', 'shortfallItems',
  'mrCreated', 'materialRequisitionId',
];
const httpError = (message, statusCode) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};
/**
 * Normalise material requirement rows sent by the form, as the form's own materialRowsForApi does (its rows can be
 * blank or hold the populated item): blank rows dropped, the item's id, its name when the row has none
 */
const populatedItem = (item) => (item.item && typeof item.item === 'object' && item.item._id ? item.item : null);
const cleanShortfallItems = (items = []) => (Array.isArray(items) ? items : []).filter((item) => item && (item.item || item.required)).map((item) => ({
  itemType: item.itemType || '',
  item: populatedItem(item)?._id || item.item || null,
  itemModel: item.itemType === 'paper' ? 'Paper' : item.itemType === 'ink' ? 'InkAndChemical' : null,
  itemName: item.itemName || populatedItem(item)?.name || populatedItem(item)?.paperName || '',
  required: Number(item.required) || 0,
  available: Number(item.available) || 0,
  shortfall: Number(item.shortfall) || (Number(item.required) - Number(item.available)) || 0,
  unit: item.unit || '',
}));

class JobCardGenerateService extends BaseService {
  constructor() {
    super(JobCardGenerate, 'JobCardGenerate', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      // Text search on string fields only (getAll / _buildSearchQuery); `date` is handled by filters/sorting.
      searchFields: [
        'quality',
        'jobCardStatus',
        'artWorkDetails.paper',
        'jobCardNo.jobCardNo',
        'category.name',
        'paperType.name',
      ],
      defaultPopulate: [
        {
          path: 'jobCardNo',
          select: 'jobCardNo clientName paperType paperTypes artWork artWorkDetails',
          populate: [
            { path: 'paperType', select: 'name' },
            { path: 'paperTypes', select: 'name' },
            {
              path: 'artWork',
              select: 'artWorkNo sobNo paperType paper salesOrderBookingId',
              populate: {
                path: 'salesOrderBookingId',
                select: 'sobNo paperType orderReceivedId',
                populate: [
                  { path: 'paperType', select: 'name' },
                  {
                    path: 'orderReceivedId',
                    select: 'paperType',
                    populate: { path: 'paperType', select: 'name' }
                  }
                ]
              }
            }
          ]
        },
        { path: 'paperType', select: 'name' },
        { path: 'createdBy', select: 'name userName email' },
        { path: 'stockVerifiedBy', select: 'name userName email' },
        { path: 'shortfallItems.item' },
      ],
    });
  }

  /**
   * Get Job Card by ID with Live Sync for Artwork Status
   */
  async getById(id, options = {}) {
    const jobCard = await super.getById(id, options);

    if (jobCard && jobCard.artWorkDetails && Array.isArray(jobCard.artWorkDetails)) {
      await Promise.all(
        jobCard.artWorkDetails.map(async (art) => {
          let freshArtWork = null;

          if (art.sobNo && art.productId) {
            freshArtWork = await ArtWork.findOne({
              sobNo: art.sobNo,
              product: art.productId
            }).lean();
          }

          if (!freshArtWork && art.artWorkNo) {
            freshArtWork = await ArtWork.findOne({
              $or: [
                { artWorkNumber: art.artWorkNo },
                { artWorkNo: art.artWorkNo }
              ]
            }).lean();
          }

          if (freshArtWork) {
            art.artWorkStatus = freshArtWork.artWorkStatus || art.artWorkStatus;
            art.markAsFinalRevision = freshArtWork.correctionInformation?.markAsFinalRevision || freshArtWork.markAsFinalRevision || false;
            if (freshArtWork.sendForApproval?.status) {
              art.sendForApprovalStatus = freshArtWork.sendForApproval.status;
            }
          }

          if (!art.artWork || !art.jobType) {
            const sobData = art.sobNo ? await mongoose.model("SalesOrderBooking").findOne({ sobNo: art.sobNo }).lean() : null;
            const resolvedJobType = freshArtWork?.artWork || sobData?.artWork || art.artWork || art.jobType || "new";
            art.artWork = resolvedJobType;
            art.jobType = resolvedJobType;
          }
        })
      );
    }

    if (jobCard) {
      await this._enrichJobCardPaperTypes([jobCard]);

      const pathsToPopulate = [];
      const isUnpopulated = (ink) => {
        if (!ink) return false;
        if (typeof ink === 'string' && /^[a-f\d]{24}$/i.test(ink.trim())) return true;
        if (typeof ink === 'object' && ink._id && !ink.materialName && !ink.PANTONENAME && !ink.name) return true;
        return false;
      };

      if (jobCard.printingFrontSide?.pantoneInkCodes?.some(isUnpopulated)) {
        pathsToPopulate.push({ path: 'printingFrontSide.pantoneInkCodes', select: 'materialName PANTONENAME name unitSymbol' });
      }
      if (jobCard.printingBackSide?.pantoneInkCodes?.some(isUnpopulated)) {
        pathsToPopulate.push({ path: 'printingBackSide.pantoneInkCodes', select: 'materialName PANTONENAME name unitSymbol' });
      }
      if (jobCard.artWorkDetails && Array.isArray(jobCard.artWorkDetails)) {
        if (jobCard.artWorkDetails.some(art => Array.isArray(art.frontPantoneInkCode) && art.frontPantoneInkCode.some(isUnpopulated))) {
          pathsToPopulate.push({ path: 'artWorkDetails.frontPantoneInkCode', select: 'materialName PANTONENAME name unitSymbol' });
        }
        if (jobCard.artWorkDetails.some(art => Array.isArray(art.backPantoneInkCode) && art.backPantoneInkCode.some(isUnpopulated))) {
          pathsToPopulate.push({ path: 'artWorkDetails.backPantoneInkCode', select: 'materialName PANTONENAME name unitSymbol' });
        }
      }

      if (pathsToPopulate.length > 0) {
        if (typeof jobCard.populate === 'function') {
          await jobCard.populate(pathsToPopulate);
        } else {
          await this.model.populate(jobCard, pathsToPopulate);
        }
      }
      
    }

    return jobCard;
  }

  /**
   * Create JobCardGenerate with business logic
   */
  async create(data, userId = null) {
    // A new Job Card always starts as pending (verification / completion are separate actions)
    PROTECTED_FIELDS.forEach((field) => delete data[field]);
    data.jobCardStatus = 'pending';
    data.createdBy = userId;
    data.updatedBy = userId;

    // Sync completedProductionQty if created as complete
    if (data.jobCardStatus === 'complete') {
      if (data.artWorkDetails && Array.isArray(data.artWorkDetails)) {
        data.artWorkDetails = data.artWorkDetails.map((detail) => {
          detail.completedProductionQty = Number(detail.productionQty) || 0;
          if (detail.artWorkBatches && Array.isArray(detail.artWorkBatches)) {
            detail.artWorkBatches = detail.artWorkBatches.map((b) => ({
              ...b,
              completedProductionQty: Number(b.productionQty) || 0,
            }));
          }
          return detail;
        });
      }
    }

    // Parse productInformation if string
    if (data.productInformation && typeof data.productInformation === 'string') {
      try {
        data.productInformation = JSON.parse(data.productInformation);
      } catch (err) {
        console.log('Invalid productInformation format');
      }
    }

    // Calculate totalSheet, paperSheetQty, totalJobSheetQty, and sheetQuantity
    const baseJobSheetQty = Number(data.jobSheetQuantity) || 0;
    const cut = Number(data.paperCut) || 1;
    const waste = Number(data.wastage) || 0;

    data.totalJobSheetQty = baseJobSheetQty + waste;
    if (baseJobSheetQty > 0 || waste > 0) {
      data.totalSheet = Math.ceil((baseJobSheetQty + waste) / (cut || 1));
      data.paperSheetQty = data.totalSheet;
    }
    if (data.totalSheet && data.paperCut) {
      data.sheetQuantity = Math.ceil(Number(data.totalSheet) / Number(data.paperCut));
    }

    const result = await super.create(data, userId);

    // Update related JobSheetPreparation jobCardFlag
    if (result.jobCardNo) {
      await JobSheetPreparation.findByIdAndUpdate(result.jobCardNo, {
        jobCardFlag: 'true',
        updatedBy: userId,
      });
    }

    await this.linkSalesOrderMrs(result._id, userId);
    return result;
  }

  /**
   * MRs raised for this Job Card's SOBs before it existed become its MRs (inventory, materialRequisition.service).
   * Never blocks saving the Job Card: it is done again whenever an MR is raised or looked up for the Job Card.
   */
  async linkSalesOrderMrs(jobCardId, userId) {
    try {
      await require('../../inventory/services/materialRequisition.service').linkSalesOrderMrs(jobCardId, { userId });
    } catch (error) {
      require('../../../core/utils/logger').warn('Linking Sales Order MRs to the Job Card failed (done again later)', { jobCardId, error: error.message });
    }
  }

  /**
   * Update JobCardGenerate with business logic
   */
  async update(id, data, userId = null, { canVerifyStock = true } = {}) {
    const existingJobCard = await this.model.findOne({ _id: id, status: { $ne: 2 } }).lean();
    if (!existingJobCard) {
      const error = new Error('Job Card not found');
      error.statusCode = 404;
      throw error;
    }

    // Cancel (status 3, with a reason) or revoke a cancellation (isRevoked): only the status changes
    if (Number(data.status) === 3 || data.isRevoked) {
      return this._cancelOrRevoke(existingJobCard, data, userId);
    }

    // A Job Card Status picked on the edit form is applied through the controlled actions below
    // (verify stock / complete), after the edit itself is saved; it is checked first. The screen calls neither
    // action after an edit (it would run twice: "already complete"), only after creating a card.
    const statusChange = this._requestedStatusChange(existingJobCard, data);
    if (statusChange && statusChange.jobCardStatus !== 'complete' && !canVerifyStock) {
      throw httpError('You do not have permission to verify stock on a Job Card', 403);
    }

    // Status and stock-verification fields only change through verifyStock / setStockVerification /
    // complete; MR linkage only through "Create MR". A normal edit never touches them.
    PROTECTED_FIELDS.forEach((field) => delete data[field]);
    if (data.status !== undefined && ![0, 1].includes(Number(data.status))) {
      delete data.status; // delete is DELETE /:id, cancel is status 3 (above)
    }
    data.updatedBy = userId;

    if (existingJobCard) {
      // A normal edit never completes the card (see complete()), so snapshots are preserved
      const isBecomingComplete = false;

      // Use details from body if sent, otherwise fallback to existing doc
      const detailsToProcess = data.artWorkDetails || existingJobCard.artWorkDetails;

      if (detailsToProcess && Array.isArray(detailsToProcess)) {
        data.artWorkDetails = detailsToProcess.map((detail) => {
          const oldDetail = existingJobCard.artWorkDetails?.find(
            (od) => od.artWorkNo === detail.artWorkNo
          );

          if (isBecomingComplete) {
            // Snapshot CURRENT production quantities
            detail.completedProductionQty = Number(detail.productionQty) || 0;
            if (detail.artWorkBatches && Array.isArray(detail.artWorkBatches)) {
              detail.artWorkBatches = detail.artWorkBatches.map((b) => ({
                ...b,
                completedProductionQty: Number(b.productionQty) || 0,
              }));
            }
          } else {
            // Preserve OLD snapshots during regular edits or while pending
            detail.completedProductionQty = oldDetail?.completedProductionQty || 0;
            if (detail.artWorkBatches && Array.isArray(detail.artWorkBatches)) {
              detail.artWorkBatches = detail.artWorkBatches.map((b) => {
                const oldBatch = oldDetail?.artWorkBatches?.find(
                  (ob) => ob.batchName === b.batchName
                );
                return {
                  ...b,
                  completedProductionQty: oldBatch?.completedProductionQty || 0,
                };
              });
            }
          }
          return detail;
        });
      }
    }

    // Parse productInformation if string
    if (data.productInformation && typeof data.productInformation === 'string') {
      try {
        data.productInformation = JSON.parse(data.productInformation);
      } catch (err) {
        console.log('Invalid productInformation format');
      }
    }

    // Calculate totalSheet, paperSheetQty, totalJobSheetQty, and sheetQuantity
    const baseJobSheetQty = data.jobSheetQuantity !== undefined ? Number(data.jobSheetQuantity) : (existingJobCard ? Number(existingJobCard.jobSheetQuantity) : 0);
    const cut = data.paperCut !== undefined ? Number(data.paperCut) : (existingJobCard ? Number(existingJobCard.paperCut) : 1);
    const waste = data.wastage !== undefined ? Number(data.wastage) : (existingJobCard ? Number(existingJobCard.wastage) : 0);

    data.totalJobSheetQty = baseJobSheetQty + waste;
    if (baseJobSheetQty > 0 || waste > 0) {
      data.totalSheet = Math.ceil((baseJobSheetQty + waste) / (cut || 1));
      data.paperSheetQty = data.totalSheet;
    }
    if (data.totalSheet && (data.paperCut || (existingJobCard && existingJobCard.paperCut))) {
      const activeCut = data.paperCut || existingJobCard.paperCut;
      data.sheetQuantity = Math.ceil(Number(data.totalSheet) / Number(activeCut));
    }

    const result = await super.update(id, data, userId);

    // Update related JobSheetPreparation jobCardFlag
    if (result.jobCardNo) {
      await JobSheetPreparation.findByIdAndUpdate(result.jobCardNo, {
        jobCardFlag: 'true',
        updatedBy: userId,
      });
    }

    // Stock is deducted when material is issued (Material Issue → stock ledger), never on job card completion.
    // A draft MR is not rewritten from the Job Card: MR lines are built and checked by the inventory module.

    // SOB numbers may have been added: MRs raised for them before become this Job Card's
    await this.linkSalesOrderMrs(result._id, userId);

    if (statusChange) {
      if (statusChange.jobCardStatus === 'complete') return this.complete(id, userId);
      return this.setStockVerification(id, statusChange, userId);
    }
    return result;
  }

  /**
   * The Job Card Status change an edit asks for, checked before anything is saved.
   * Same rules as the actions: stock verification never on a completed card, complete from any status,
   * no going back to pending after verification.
   * @returns {null|{jobCardStatus, stockRemarks, shortfallItems}}
   */
  _requestedStatusChange(existingJobCard, data) {
    const requested = data.jobCardStatus;
    const current = existingJobCard.jobCardStatus;
    if (!requested || requested === current) return null;

    const verifiedStatuses = ['stock_available', 'stock_shortfall', 'complete'];
    if (['draft', 'pending'].includes(requested)) {
      if (verifiedStatuses.includes(current)) {
        throw httpError(
          `Cannot change status from "${current}" back to "${requested}". Status cannot be reverted after stock verification.`,
          400
        );
      }
      return null;
    }
    // Complete from any status (the team's rule: stock verification first is not required)
    if (requested === 'complete') return { jobCardStatus: 'complete' };
    if (['stock_available', 'stock_shortfall'].includes(requested)) {
      if (current === 'complete') throw httpError('Cannot change stock verification of a completed Job Card', 400);
      if (requested === 'stock_shortfall' && cleanShortfallItems(data.shortfallItems).length === 0) {
        throw httpError('At least one shortfall item is required when status is stock_shortfall', 400);
      }
      return { jobCardStatus: requested, stockRemarks: data.stockRemarks, shortfallItems: data.shortfallItems };
    }
    throw httpError(`Invalid Job Card Status "${requested}"`, 400);
  }

  /**
   * An open MR of this Job Card blocks deleting / cancelling it: cancel (or close) the MR first, so its
   * purchasing and stock reservation are dealt with on purpose (the ERPNext linked-document rule).
   * `target` names what is being deleted when it is not the Job Card itself (its Job Sheet).
   */
  async _assertNoActiveMrs(id, action, target = 'the Job Card') {
    const activeMrs = await MaterialRequisition.find({ jobCard: id, status: { $ne: 2 }, mrStatus: { $nin: ['cancelled', 'closed', 'fulfilled'] } })
      .select('requisitionNo mrStatus').lean();
    if (activeMrs.length) {
      throw httpError(
        `This Job Card has ${activeMrs.map((m) => `${m.requisitionNo} (${String(m.mrStatus).replace(/_/g, ' ')})`).join(', ')}. ` +
        `Cancel the MR first (or close it if material was already ordered), then ${action} ${target}.`,
        400
      );
    }
  }

  /**
   * Cancel with a reason (status 3) / revoke a cancellation (status 1 + isRevoked).
   * The job sheet's jobCardFlag follows (pending after a cancel, so a new Job Card can be made from it).
   */
  async _cancelOrRevoke(existingJobCard, data, userId) {
    const id = existingJobCard._id;
    const cancelling = Number(data.status) === 3;
    if (cancelling) await this._assertNoActiveMrs(id, 'cancel');

    // Only the status, reason and revoke flag: the stock / MR fields stay as they were
    PROTECTED_FIELDS.forEach((field) => delete data[field]);
    data.status = cancelling ? 3 : 1;
    data.updatedBy = userId;
    const result = await super.update(id, data, userId);

    // Update related JobSheetPreparation jobCardFlag
    if (result && result.jobCardNo) {
      await JobSheetPreparation.findByIdAndUpdate(result.jobCardNo, {
        jobCardFlag: cancelling ? 'pending' : 'true',
        updatedBy: userId,
      });
    }
    return result;
  }

  /**
   * Verify stock availability for all shortfall items
   * Checks InventoryStock and updates Job Card with real-time availability
   * @param {string} jobCardId - Job Card ID
   * @param {string} userId - User performing verification
   * @returns {Object} - Verification result with updated shortfall items
   */
  async verifyStock(jobCardId, userId, requestedItems) {
    const jobCard = await this.model.findOne({ _id: jobCardId, status: { $ne: 2 } });
    if (!jobCard) {
      const error = new Error('Job Card not found');
      error.statusCode = 404;
      throw error;
    }

    // Cannot verify if already complete
    if (jobCard.jobCardStatus === 'complete') {
      const error = new Error('Cannot verify stock for completed Job Card');
      error.statusCode = 400;
      throw error;
    }

    // Rows sent by the form (not saved yet) or the saved material requirement rows
    const shortfallItems = Array.isArray(requestedItems) ? cleanShortfallItems(requestedItems) : (jobCard.shortfallItems || []);
    const updatedItems = [];
    let allAvailable = true;

    for (const item of shortfallItems) {
      const updatedItem = item.toObject ? { ...item.toObject() } : { ...item };

      if (!item.required || item.required <= 0) {
        updatedItems.push(updatedItem);
        continue;
      }

      // Query InventoryStock for this item
      let stockRecords = [];

      // First try by item ObjectId
      if (item.item) {
        stockRecords = await InventoryStock.find({
          item: item.item,
          itemType: item.itemType,
          status: { $ne: 2 },
        });
      }

      // If no records found by ObjectId, try by itemName
      if (stockRecords.length === 0 && item.itemName) {
        stockRecords = await InventoryStock.find({
          itemName: { $regex: new RegExp(item.itemName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') },
          itemType: item.itemType,
          status: { $ne: 2 },
        });
      }

      // Sum available quantity across all locations
      const totalAvailable = stockRecords.reduce((sum, record) => {
        return sum + (record.availableQty || record.quantity || 0);
      }, 0);

      // Update item with real-time availability
      updatedItem.available = totalAvailable;
      updatedItem.shortfall = Math.max(0, (item.required || 0) - totalAvailable);

      // Check if this item has shortfall
      if (updatedItem.shortfall > 0) {
        allAvailable = false;
      }

      updatedItems.push(updatedItem);
    }

    // Determine new status
    const newStatus = allAvailable ? 'stock_available' : 'stock_shortfall';
    const verificationResult = allAvailable ? 'all_available' : 'partial_shortfall';

    // Update Job Card
    const updatedJobCard = await this.model.findOneAndUpdate(
      { _id: jobCardId, status: { $ne: 2 }, jobCardStatus: { $ne: 'complete' } },
      {
        shortfallItems: updatedItems,
        jobCardStatus: newStatus,
        stockVerifiedBy: userId,
        stockVerifiedAt: new Date(),
        stockVerificationResult: verificationResult,
        updatedBy: userId,
      },
      { new: true }
    ).populate([
      { path: 'stockVerifiedBy', select: 'name userName email' },
      { path: 'shortfallItems.item' },
    ]);

    if (!updatedJobCard) throw httpError('Cannot verify stock for completed Job Card', 400);

    return {
      success: true,
      message: allAvailable
        ? 'All items have sufficient stock'
        : 'Some items have insufficient stock',
      jobCardStatus: newStatus,
      stockVerificationResult: verificationResult,
      shortfallItems: updatedItems,
      stockVerifiedBy: updatedJobCard.stockVerifiedBy,
      stockVerifiedAt: updatedJobCard.stockVerifiedAt,
    };
  }

  /**
   * Manual stock verification (Store Manager): Stock Available / Stock Shortfall with the material rows.
   * One conditional update; never on a completed or deleted card.
   */
  async setStockVerification(id, { jobCardStatus, stockRemarks, shortfallItems }, userId) {
    if (!['stock_available', 'stock_shortfall'].includes(jobCardStatus)) {
      throw httpError('Invalid stock status. Must be stock_available or stock_shortfall', 400);
    }
    const items = jobCardStatus === 'stock_shortfall' ? cleanShortfallItems(shortfallItems) : [];
    if (jobCardStatus === 'stock_shortfall' && items.length === 0) {
      throw httpError('At least one shortfall item is required when status is stock_shortfall', 400);
    }
    const updated = await this.model.findOneAndUpdate(
      { _id: id, status: { $ne: 2 }, jobCardStatus: { $ne: 'complete' } },
      {
        $set: {
          jobCardStatus,
          stockVerifiedBy: userId,
          stockVerifiedAt: new Date(),
          stockRemarks: stockRemarks || '',
          shortfallItems: items,
          updatedBy: userId,
        },
      },
      { new: true }
    );
    if (!updated) {
      const current = await this.model.findOne({ _id: id, status: { $ne: 2 } }).select('jobCardStatus').lean();
      if (!current) throw httpError('Job Card not found', 404);
      throw httpError('Cannot change stock verification of a completed Job Card', 400);
    }
    return this.getById(id);
  }

  /**
   * Mark complete, as one conditional update (runs once). Stock verification first is not required: the team
   * switched that rule off (production completes a card whether or not the store verified it; material leaves stock
   * through Material Issue). Snapshots the production quantities at completion.
   */
  async complete(id, userId) {
    const jobCard = await this.model.findOne({ _id: id, status: { $ne: 2 } }).lean();
    if (!jobCard) throw httpError('Job Card not found', 404);
    if (jobCard.jobCardStatus === 'complete') throw httpError('This Job Card is already complete', 400);
    if (Number(jobCard.status) !== 1) {
      throw httpError('Only an active Job Card can be marked complete', 400);
    }
    const artWorkDetails = (jobCard.artWorkDetails || []).map((detail) => ({
      ...detail,
      completedProductionQty: Number(detail.productionQty) || 0,
      artWorkBatches: (detail.artWorkBatches || []).map((b) => ({ ...b, completedProductionQty: Number(b.productionQty) || 0 })),
    }));
    const updated = await this.model.findOneAndUpdate(
      { _id: id, status: { $ne: 2 }, jobCardStatus: jobCard.jobCardStatus },
      { $set: { jobCardStatus: 'complete', artWorkDetails, updatedBy: userId } },
      { new: true }
    );
    if (!updated) throw httpError('This Job Card changed in the meantime (already completed or changed). Reload it.', 400);
    return this.getById(id);
  }

  /**
   * Soft delete with cascading reversion to JobSheetPreparation
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const deletedJobCard = await this.model.findById(id);
    if (!deletedJobCard) {
      const error = new Error('Job Card not found.');
      error.statusCode = 404;
      throw error;
    }

    // A Job Card with an active MR cannot be deleted: cancel (or close) the MR first
    await this._assertNoActiveMrs(id, 'delete');

    // Perform soft delete first (BaseService.delete() handles logging automatically)
    const result = await super.delete(id, userId, reason);

    // Revert related JobSheetPreparation
    if (deletedJobCard.jobCardNo) {
      const relatedJobSheet = await JobSheetPreparation.findOne({
        _id: deletedJobCard.jobCardNo,
      });

      if (relatedJobSheet) {
        await JobSheetPreparation.collection.updateOne(
          { _id: relatedJobSheet._id },
          {
            $set: {
              jobSheetStatus: 'pending',
              jobCardFlag: 'pending',
              status: 1,
              updatedBy: userId,
              updatedAt: new Date(),
            },
          }
        );
      }
    }

    return result;
  }

  /**
   * Override getAll to handle custom status filtering
   * Handles both numeric status (0,1,2) and jobCardStatus values (pending, stock_available, etc.)
   */
  async getAll(query = {}, options = {}) {
    const jobCardStatusValues = ['pending', 'stock_available', 'stock_shortfall', 'complete'];
    const page = parseInt(query.page) || 1;
    const limit = parseInt(query.limit) || 10;
    const skip = (page - 1) * limit;

    // Default lists leave out deleted (2) and cancelled (3) cards; status=deleted lists every card that is not active
    const dbQuery = {
      status: { $nin: [2, 3] },
    };

    if (query.status && jobCardStatusValues.includes(query.status)) {
      dbQuery.jobCardStatus = query.status;
    } else if (query.status === 'deleted') {
      dbQuery.status = { $ne: 1 };
    } else if (query.status !== undefined && query.status !== 'all' && query.status !== '') {
      const parsedStatus = parseInt(query.status);
      if (!isNaN(parsedStatus)) {
        dbQuery.status = parsedStatus;
      }
    }

    if (query.search) {
      let searchFields = [];
      if (query.searchFields) {
        try {
          searchFields = JSON.parse(query.searchFields);
        } catch (error) {
          searchFields = [];
        }
      }

      const searchQuery = await this._buildSearchQuery(query.search, searchFields);
      if (searchQuery) {
        Object.assign(dbQuery, searchQuery);
      }
    }

    if (query.filter) {
      const filterQuery = parseFilter(query.filter);
      Object.assign(dbQuery, filterQuery);
    }

    const sort = buildSortQuery(query.sort);

    let populateFields = this.options.defaultPopulate || [];
    if (query.join) {
      const joinFields = query.join.split(',').map(f => f.trim()).filter(Boolean);
      const joinPopulate = joinFields.map(field => ({
        path: field,
        select: 'name userName email',
      }));
      const existingPaths = populateFields.map(p => typeof p === 'string' ? p : p.path);
      joinPopulate.forEach((jp) => {
        if (!existingPaths.includes(jp.path)) {
          populateFields = [...populateFields, jp];
        }
      });
    }

    if (options.populate) {
      options.populate.forEach((p) => {
        const normalized = typeof p === 'string' ? { path: p } : p;
        const alreadyExists = populateFields.some(existing => (
          (typeof existing === 'string' ? existing : existing.path) === normalized.path
        ));
        if (!alreadyExists) {
          populateFields = [...populateFields, normalized];
        }
      });
    }

    let mongoQuery = this.model
      .find(dbQuery)
      .sort(sort)
      .skip(skip)
      .limit(limit);

    populateFields.forEach((p) => {
      if (typeof p === 'string') {
        mongoQuery = mongoQuery.populate({
          path: p,
          match: { _id: { $exists: true } },
        });
      } else if (p && p.path) {
        mongoQuery = mongoQuery.populate({
          ...p,
          match: { _id: { $exists: true }, ...(p.match || {}) },
        });
      }
    });

    let data, total;
    try {
      [data, total] = await Promise.all([
        mongoQuery.lean(),
        this.model.countDocuments(dbQuery),
      ]);
    } catch (populateError) {
      console.warn('Populate failed, fetching without populate:', populateError.message);
      const fallbackQuery = this.model
        .find(dbQuery)
        .sort(sort)
        .skip(skip)
        .limit(limit);

      [data, total] = await Promise.all([
        fallbackQuery.lean(),
        this.model.countDocuments(dbQuery),
      ]);
    }

    // Live paper type from the linked SOBs
    await this._enrichJobCardPaperTypes(data);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalDocuments: total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Helper to enrich live paper type from linked SalesOrderBooking or PaperType master
   */
  async _enrichJobCardPaperTypes(dataList) {
    if (!Array.isArray(dataList) || dataList.length === 0) return;
    const sobNosToFetch = [];
    dataList.forEach(doc => {
      (doc.artWorkDetails || []).forEach(d => {
        if (d.sobNo) sobNosToFetch.push(String(d.sobNo).trim());
      });
    });

    if (sobNosToFetch.length > 0) {
      try {
        const uniqueSobNos = [...new Set(sobNosToFetch)];
        const SalesOrderBookingModel = mongoose.model('SalesOrderBooking');
        const sobs = await SalesOrderBookingModel.find({
          sobNo: { $in: uniqueSobNos },
          status: { $ne: 2 }
        })
          .select('sobNo paperType')
          .populate('paperType', 'name paperTypeName')
          .lean();

        const sobPaperMap = new Map();
        sobs.forEach(s => {
          if (s.sobNo && s.paperType) {
            sobPaperMap.set(String(s.sobNo).trim(), s.paperType);
          }
        });

        dataList.forEach(doc => {
          (doc.artWorkDetails || []).forEach(d => {
            if (d.sobNo && sobPaperMap.has(String(d.sobNo).trim())) {
              const pt = sobPaperMap.get(String(d.sobNo).trim());
              if (pt && (pt.name || pt.paperTypeName)) {
                d.paperType = pt;
                d.paper = pt.name || pt.paperTypeName;
              }
            }
          });
          if (!doc.paperType || !doc.paperType.name) {
            const firstDetailWithPt = (doc.artWorkDetails || []).find(d => d.paperType?.name);
            if (firstDetailWithPt) {
              doc.paperType = firstDetailWithPt.paperType;
            }
          }
        });
      } catch (enrichErr) {
        console.error('JobCardGenerate getAll SOB enrichment error:', enrichErr.message);
      }
    }
  }

  /**
   * Build search query for job card list, including related lookups.
   */
  async _buildSearchQuery(search, searchFields = []) {
    const term = String(search || '').trim();
    if (!term) return null;

    const fields = Array.isArray(searchFields) && searchFields.length > 0
      ? searchFields
      : this.options.searchFields;

    const regex = new RegExp(escapeRegex(term), 'i');
    const orConditions = [];

    const directSearchableFields = new Set([
      'quality',
      'jobCardStatus',
      'mill',
      'sheetSize',
      'jobSize',
      'artWorkDetails.sobNo',
      'artWorkDetails.paper',
      'artWorkDetails.artWorkNo',
    ]);

    fields.forEach((field) => {
      if (directSearchableFields.has(field)) {
        orConditions.push({ [field]: regex });
      }
    });

    const needsJobSheetLookup = fields.includes('jobCardNo') || fields.includes('jobCardNo.jobCardNo');
    const needsCategoryLookup = fields.includes('category') || fields.includes('category.name');
    const needsPaperTypeLookup = fields.includes('paperType') || fields.includes('paperType.name');

    const lookups = [];

    if (needsJobSheetLookup) {
      lookups.push(
        JobSheetPreparation.find({
          status: { $ne: 2 },
          jobCardNo: regex,
        })
          .select('_id')
          .lean()
          .then((rows) => {
            const ids = rows.map((row) => row._id).filter(Boolean);
            if (ids.length > 0) {
              orConditions.push({ jobCardNo: { $in: ids } });
            }
          })
      );
    }

    if (needsCategoryLookup) {
      lookups.push(
        Category.find({
          status: { $ne: 2 },
          name: regex,
        })
          .select('_id')
          .lean()
          .then((rows) => {
            const ids = rows.map((row) => row._id).filter(Boolean);
            if (ids.length > 0) {
              orConditions.push({ category: { $in: ids } });
            }
          })
      );
    }

    if (needsPaperTypeLookup) {
      lookups.push(
        PaperType.find({
          status: { $ne: 2 },
          name: regex,
        })
          .select('_id')
          .lean()
          .then((rows) => {
            const ids = rows.map((row) => row._id).filter(Boolean);
            if (ids.length > 0) {
              orConditions.push({ paperType: { $in: ids } });
            }
          })
      );
    }

    await Promise.all(lookups);

    if (orConditions.length === 0) {
      return null;
    }

    return { $or: orConditions };
  }

  /**
   * Get stock status counts for dashboard stats
   */
  async getStockStats() {
    const stats = await this.model.aggregate([
      { $match: { status: { $ne: 2 } } }, // Exclude deleted
      {
        $group: {
          _id: '$jobCardStatus',
          count: { $sum: 1 }
        }
      }
    ]);

    // Convert to object format
    const result = {
      all: 0,
      pending: 0,
      stock_available: 0,
      stock_shortfall: 0,
      complete: 0,
    };

    stats.forEach(stat => {
      if (stat._id && result.hasOwnProperty(stat._id)) {
        result[stat._id] = stat.count;
      }
      result.all += stat.count;
    });

    return result;
  }

  /**
   * Find by JobSheet ID
   */
  async findByJobSheetId(jobSheetId) {
    return this.model
      .find({ jobCardNo: jobSheetId, status: { $ne: 2 } })
      .sort({ createdAt: -1 });
  }

  /**
   * Find by Category
   */
  async findByCategory(categoryId) {
    return this.model
      .find({ category: categoryId, status: { $ne: 2 } })
      .sort({ createdAt: -1 });
  }

  /**
   * Get active job cards for dropdown
   * Populates jobCardNo from JobSheetPreparation to get the actual job card number string
   * Also includes customerName from JobSheetPreparation.artWorkDetails
   * @param {Object} options - Filter options
   * @param {Boolean} options.excludeWithMR - If true, exclude job cards that already have MR created
   * @returns {Promise<Array>}
   */
  async getDropdown(options = {}) {
    const { excludeWithMR = false } = options;

    // Build query - filter out job cards with MR if requested
    const query = { status: 1 };
    if (excludeWithMR) {
      query.mrCreated = { $ne: true };
    }

    const jobCards = await this.model.find(query)
      .populate('jobCardNo', 'jobCardNo artWorkDetails')
      .select('_id jobCardNo date quality jobCardStatus artWorkDetails mrCreated')
      .sort({ createdAt: -1 })
      .lean();

    // Map to return jobCardNumber and customerName for frontend compatibility
    return jobCards.map(jc => {
      // Try to get customer name from JobSheetPreparation.artWorkDetails first
      // Then fallback to JobCardGenerate.artWorkDetails
      let customerName = '';
      if (jc.jobCardNo?.artWorkDetails?.[0]?.clientName) {
        customerName = jc.jobCardNo.artWorkDetails[0].clientName;
      } else if (jc.artWorkDetails?.[0]?.clientName) {
        customerName = jc.artWorkDetails[0].clientName;
      }

      return {
        _id: jc._id,
        jobCardNumber: jc.jobCardNo?.jobCardNo || `JC-${jc._id.toString().slice(-6)}`,
        jobCardNo: jc.jobCardNo?.jobCardNo || `JC-${jc._id.toString().slice(-6)}`,
        customerName: customerName,
        date: jc.date,
        quality: jc.quality,
        jobCardStatus: jc.jobCardStatus,
        mrCreated: jc.mrCreated || false,
      };
    });
  }

  /**
   * Get full details of a Job Card including all related documents
   * MRs, POs, GRNs, Material Issues with financial info and progress tracking
   * @param {string} jobCardId - Job Card ID
   * @returns {Object} - Complete job card details with all related data
   */
  async getFullDetails(jobCardId) {
    // Get Job Card with full population
    const jobCard = await this.model.findById(jobCardId)
      .populate([
        { path: 'jobCardNo', select: 'jobCardNo clientName artWorkDetails sobId' },
        { path: 'category', select: 'name categoryName' },
        { path: 'paperType', select: 'name paperTypeName' },
        { path: 'createdBy', select: 'name userName email' },
        { path: 'updatedBy', select: 'name userName email' },
        { path: 'stockVerifiedBy', select: 'name userName email' },
        { path: 'shortfallItems.item' },
        { path: 'frontCoating', select: 'name coatingName' },
        { path: 'backCoating', select: 'name coatingName' },
        { path: 'printingFrontSide.pantoneInkCodes', select: 'inkName inkCode materialName' },
        { path: 'printingBackSide.pantoneInkCodes', select: 'inkName inkCode materialName' },
      ])
      .lean();

    if (!jobCard) {
      const error = new Error('Job Card not found');
      error.statusCode = 404;
      throw error;
    }

    // Get Material Requisitions for this Job Card
    const materialRequisitions = await MaterialRequisition.find({
      jobCard: jobCardId,
      status: { $ne: 2 }
    })
      .populate([
        { path: 'createdBy', select: 'name userName email' },
        { path: 'approvedBy', select: 'name userName email' },
        { path: 'rejectedBy', select: 'name userName email' },
        { path: 'items.item' },
      ])
      .sort({ createdAt: -1 })
      .lean();

    // Get all MR IDs for fetching related POs
    const mrIds = materialRequisitions.map(mr => mr._id);

    // Get Purchase Orders linked to these MRs
    const purchaseOrders = await PurchaseOrder.find({
      materialRequisition: { $in: mrIds },
      status: { $ne: 2 }
    })
      .populate([
        { path: 'supplier', select: 'supplierName email phone' },
        { path: 'createdBy', select: 'name userName email' },
      ])
      .sort({ createdAt: -1 })
      .lean();

    // Get all PO IDs for fetching GRNs
    const poIds = purchaseOrders.map(po => po._id);

    // Get GRNs linked to these POs
    const grns = await GRN.find({
      purchaseOrder: { $in: poIds },
      status: { $ne: 2 }
    })
      .populate([
        { path: 'supplier', select: 'supplierName' },
        { path: 'receivedBy', select: 'name userName email' },
      ])
      .sort({ createdAt: -1 })
      .lean();

    // Get Material Issues for this Job Card
    const materialIssues = await MaterialIssue.find({
      $or: [
        { jobCard: jobCardId },
        { materialRequisition: { $in: mrIds } }
      ],
      status: { $ne: 2 }
    })
      .populate([
        { path: 'issuedTo', select: 'name userName email' },
        { path: 'issuedBy', select: 'name userName email' },
      ])
      .sort({ createdAt: -1 })
      .lean();

    // Calculate financial summary
    const financials = {
      totalPOAmount: 0,
      totalPOTax: 0,
      totalPOGrandTotal: 0,
      totalGRNValue: 0,
      totalIssuedValue: 0,
      poBySupplier: {},
    };

    purchaseOrders.forEach(po => {
      const poTotal = po.totalAmount || po.grandTotal || 0;
      const poTax = po.totalGstAmount || po.totalTax || po.taxAmount || 0;
      financials.totalPOAmount += po.subtotal || po.subTotal || po.taxableAmount || 0;
      financials.totalPOTax += poTax;
      financials.totalPOGrandTotal += poTotal;

      // Group by supplier
      const supplierName = po.supplier?.supplierName || 'Unknown';
      if (!financials.poBySupplier[supplierName]) {
        financials.poBySupplier[supplierName] = { count: 0, amount: 0 };
      }
      financials.poBySupplier[supplierName].count += 1;
      financials.poBySupplier[supplierName].amount += poTotal;
    });

    grns.forEach(grn => {
      financials.totalGRNValue += grn.totalAmount || grn.totalValue || grn.subtotal || 0;
    });

    materialIssues.forEach(issue => {
      if (issue.items) {
        issue.items.forEach(item => {
          financials.totalIssuedValue += (item.issuedQty || 0) * (item.rate || 0);
        });
      }
    });

    // Calculate progress
    const progress = this._calculateProgress(jobCard, materialRequisitions, purchaseOrders, grns, materialIssues);

    // Calculate summary counts
    const totalMRItems = materialRequisitions.reduce((sum, mr) => sum + (mr.items?.length || 0), 0);
    const summary = {
      totalMRs: materialRequisitions.length,
      approvedMRs: materialRequisitions.filter(mr => ['approved', 'partially_fulfilled', 'fulfilled'].includes(mr.mrStatus)).length,
      pendingMRs: materialRequisitions.filter(mr => ['draft', 'pending_approval', 'under_review'].includes(mr.mrStatus)).length,
      totalPOs: purchaseOrders.length,
      sentPOs: purchaseOrders.filter(po => po.poStatus === 'sent').length,
      receivedPOs: purchaseOrders.filter(po => po.poStatus === 'received').length,
      totalGRNs: grns.length,
      postedGRNs: grns.filter(grn => grn.grnStatus === 'posted').length,
      totalIssues: materialIssues.length,
      issuedCount: materialIssues.filter(issue => issue.issueStatus === 'issued').length,
      draftIssues: materialIssues.filter(issue => issue.issueStatus === 'draft').length,
      shortfallItemsCount: (jobCard.shortfallItems || []).filter(item => item.shortfall > 0).length,
      totalShortfallItems: (jobCard.shortfallItems || []).length,
      totalMRItems: totalMRItems,
      // Total materials count (use MR items if no shortfall items)
      totalMaterialItems: (jobCard.shortfallItems || []).length > 0 ? (jobCard.shortfallItems || []).length : totalMRItems,
    };

    // Calculate issued quantities from Material Issues by itemName (primary matching)
    const issuedQtyByItemName = {};

    materialIssues.forEach(issue => {
      if (issue.issueStatus === 'issued' && issue.items) {
        issue.items.forEach(issueItem => {
          const issuedQty = issueItem.issuedQty || issueItem.quantity || 0;

          // Track by itemName (normalized to lowercase for case-insensitive matching)
          const itemName = (issueItem.itemName || '').toLowerCase().trim();
          if (itemName) {
            if (!issuedQtyByItemName[itemName]) {
              issuedQtyByItemName[itemName] = 0;
            }
            issuedQtyByItemName[itemName] += issuedQty;
          }
        });
      }
    });

    // Map POs to their respective MRs and update MR items with issued quantities
    const mrWithPOs = materialRequisitions.map(mr => {
      // Update MR items with issued quantities
      const updatedItems = (mr.items || []).map(mrItem => {
        // Match by itemName (case-insensitive)
        const itemName = (mrItem.itemName || '').toLowerCase().trim();
        const issuedQty = issuedQtyByItemName[itemName] || 0;

        return {
          ...mrItem,
          issuedQty: issuedQty,
          pendingQty: Math.max(0, (mrItem.quantity || 0) - issuedQty),
        };
      });

      return {
        ...mr,
        items: updatedItems,
        purchaseOrders: purchaseOrders.filter(po =>
          po.materialRequisition?.toString() === mr._id.toString()
        ).map(po => ({
          ...po,
          grns: grns.filter(grn =>
            grn.purchaseOrder?.toString() === po._id.toString()
          )
        }))
      };
    });

    return {
      jobCard,
      materialRequisitions: mrWithPOs,
      materialIssues,
      financials,
      progress,
      summary,
    };
  }

  /**
   * Calculate progress steps and percentage
   * @private
   */
  _calculateProgress(jobCard, mrs, pos, grns, issues) {
    const steps = [];

    // Step 1: Job Card Created
    steps.push({
      name: 'Job Card Created',
      status: 'complete',
      icon: 'check',
      date: jobCard.createdAt,
    });

    // Step 2: Stock Verified - check both jobCardStatus and stockVerificationResult
    const stockVerified =
      jobCard.jobCardStatus === 'stock_available' ||
      jobCard.jobCardStatus === 'complete' ||
      (jobCard.stockVerificationResult && jobCard.stockVerificationResult !== 'not_verified');
    steps.push({
      name: 'Stock Verified',
      status: stockVerified ? 'complete' : 'pending',
      icon: stockVerified ? 'check' : 'pending',
      date: jobCard.stockVerifiedAt || (stockVerified ? jobCard.updatedAt : null),
      detail: jobCard.jobCardStatus === 'stock_available' ? 'all_available' : jobCard.stockVerificationResult,
    });

    // Step 3: MR Created (only if shortfall exists or MR was created)
    const hasShortfall = (jobCard.shortfallItems || []).some(item => item.shortfall > 0);
    const mrCreated = mrs.length > 0;
    if (hasShortfall || mrCreated) {
      steps.push({
        name: 'MR Created',
        status: mrCreated ? 'complete' : 'pending',
        icon: mrCreated ? 'check' : 'pending',
        date: mrCreated ? mrs[0]?.createdAt : null,
        count: mrs.length,
      });

      // Step 4: MR Approved
      const mrApproved = mrs.some(mr => ['approved', 'partially_fulfilled', 'fulfilled'].includes(mr.mrStatus));
      steps.push({
        name: 'MR Approved',
        status: mrApproved ? 'complete' : (mrCreated ? 'pending' : 'not_started'),
        icon: mrApproved ? 'check' : (mrCreated ? 'pending' : 'empty'),
        count: mrs.filter(mr => ['approved', 'partially_fulfilled', 'fulfilled'].includes(mr.mrStatus)).length,
      });

      // Step 5: PO Created
      const poCreated = pos.length > 0;
      steps.push({
        name: 'PO Created',
        status: poCreated ? 'complete' : (mrApproved ? 'pending' : 'not_started'),
        icon: poCreated ? 'check' : (mrApproved ? 'pending' : 'empty'),
        count: pos.length,
      });

      // Step 6: Materials Received (GRN)
      const grnReceived = grns.length > 0 && grns.some(grn => grn.grnStatus === 'posted');
      steps.push({
        name: 'Materials Received',
        status: grnReceived ? 'complete' : (poCreated ? 'pending' : 'not_started'),
        icon: grnReceived ? 'check' : (poCreated ? 'pending' : 'empty'),
        count: grns.filter(grn => grn.grnStatus === 'posted').length,
      });
    }

    // Step 7: Materials Issued
    const materialIssued = issues.some(issue => issue.issueStatus === 'issued');
    steps.push({
      name: 'Materials Issued',
      status: materialIssued ? 'complete' : 'pending',
      icon: materialIssued ? 'check' : 'pending',
      count: issues.filter(issue => issue.issueStatus === 'issued').length,
    });

    // Step 8: Job Complete
    const jobComplete = jobCard.jobCardStatus === 'complete';
    steps.push({
      name: 'Job Complete',
      status: jobComplete ? 'complete' : 'pending',
      icon: jobComplete ? 'check' : 'empty',
    });

    // Calculate percentage
    const completedSteps = steps.filter(s => s.status === 'complete').length;
    const totalSteps = steps.length;
    const percentage = Math.round((completedSteps / totalSteps) * 100);

    return {
      steps,
      completedSteps,
      totalSteps,
      percentage,
    };
  }

  /**
   * Download Product-wise Process Data as Excel
   */
  async downloadProductProcessData(id, res) {
    // Get full job card details including populated Job Sheet and artworkDetails
    const jobCard = await this.model.findById(id)
      .populate([
        { path: 'jobCardNo', select: 'jobCardNo clientName artWorkDetails frontLamination backLamination' },
        { path: 'category', select: 'name categoryName' },
        { path: 'paperType', select: 'name paperTypeName' }
      ])
      .lean();

    if (!jobCard) {
      throw new Error('Job Card not found');
    }

    const jobSheetData = jobCard.jobCardNo || {};
    const artworkDetails = (jobCard.artWorkDetails && jobCard.artWorkDetails.length > 0)
      ? jobCard.artWorkDetails
      : (jobSheetData.artWorkDetails || []);

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Product-wise Process');

    // Define columns based on the product data table in Job Sheet Preparation
    worksheet.columns = [
      { header: 'Artwork No.', key: 'artworkNo', width: 15 },
      { header: 'Product Name', key: 'productName', width: 25 },
      { header: 'Paper', key: 'paper', width: 20 },
      { header: 'Box Style', key: 'boxStyle', width: 15 },
      { header: 'NVZ', key: 'nvz', width: 15 },
      { header: 'GSM', key: 'gsm', width: 10 },
      { header: 'PO No.', key: 'poNo', width: 15 },
      { header: 'Ups', key: 'ups', width: 10 },
      { header: 'Batch No.', key: 'batchNo', width: 15 },
      { header: 'Order Quantity', key: 'orderQty', width: 15 },
      { header: 'Production Quantity', key: 'productionQty', width: 20 },
      { header: 'Printing Front', key: 'printingFront', width: 15 },
      { header: 'Front Pantone ink-code', key: 'frontPantone', width: 25 },
      { header: 'Printing Back', key: 'printingBack', width: 15 },
      { header: 'Back Pantone ink-code', key: 'backPantone', width: 25 },
      { header: 'Front Coating', key: 'frontCoating', width: 20 },
      { header: 'Back Coating', key: 'backCoating', width: 20 },
      { header: 'Front Lamination', key: 'frontLamination', width: 20 },
      { header: 'Back Lamination', key: 'backLamination', width: 20 },
      { header: 'Front UV', key: 'frontUv', width: 15 },
      { header: 'Back UV', key: 'backUv', width: 15 },
      { header: 'Front Foils', key: 'frontFoils', width: 15 },
      { header: 'Back Foils', key: 'backFoils', width: 15 },
      { header: 'Die Cut', key: 'dieCut', width: 15 },
      { header: 'Emboss', key: 'emboss', width: 15 },
      { header: 'Pesting', key: 'pesting', width: 15 },
      { header: 'B2B Pesting', key: 'b2bPesting', width: 15 },
      { header: 'Window Pesting', key: 'windowPesting', width: 15 },
      { header: 'Cutting', key: 'cutting', width: 15 },
      { header: 'Folding', key: 'folding', width: 15 },
      { header: 'Binding', key: 'binding', width: 15 },
      { header: 'Artwork Status', key: 'artworkStatus', width: 15 }
    ];

    // Style headers
    worksheet.getRow(1).font = { bold: true };
    worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };

    artworkDetails.forEach(row => {
      // Create a row for the artwork or per batch if there are batches
      const populateRowData = (batchData = {}) => {
        let nvzList = [];
        if (row.nvz) {
          if (Array.isArray(row.nvz)) nvzList = [...row.nvz];
          else if (typeof row.nvz === 'string') nvzList = [row.nvz];
        }
        if (row.otherNvz) nvzList.push(row.otherNvz);

        const getNames = (arr) => Array.isArray(arr) ? arr.map(i => i.materialName || i.name || i).join(', ') : arr || '-';

        return {
          artworkNo: row.artWorkNo || '-',
          productName: row.productName || '-',
          paper: row.paper || '-',
          boxStyle: row.boxStyle || '-',
          nvz: nvzList.length > 0 ? nvzList.join(', ') : '-',
          gsm: row.gsm || '-',
          poNo: row.poNo || '-',
          ups: batchData.ups ?? row.ups ?? '-',
          batchNo: batchData.batchName || '-',
          orderQty: batchData.orderQty ?? batchData.qty ?? batchData.orderQuantity ?? row.orderQty ?? row.orderQuantity ?? row.totalQuantity ?? row.originalQty ?? '-',
          productionQty: batchData.productionQty ?? row.productionQty ?? '-',
          printingFront: row.printingFrontSide?.colors ? Object.keys(row.printingFrontSide.colors).filter(k => row.printingFrontSide.colors[k] === true).join(', ') : '-',
          frontPantone: getNames(row.printingFrontSide?.pantoneInkCodes || row.frontPantoneInkCode),
          printingBack: row.printingBackSide?.colors ? Object.keys(row.printingBackSide.colors).filter(k => row.printingBackSide.colors[k] === true).join(', ') : '-',
          backPantone: getNames(row.printingBackSide?.pantoneInkCodes || row.backPantoneInkCode),
          frontCoating: getNames(row.printingFrontSide?.frontCoating || row.frontCoating),
          backCoating: getNames(row.printingBackSide?.backCoating || row.backCoating),
          frontLamination: row.printingFrontSide?.frontLamination || row.frontLamination || jobSheetData.frontLamination || '-',
          backLamination: row.printingBackSide?.backLamination || row.backLamination || jobSheetData.backLamination || '-',
          frontUv: row.printingFrontSide?.spotUvFrontSide || row.spotUvFrontSide || '-',
          backUv: row.printingBackSide?.spotUvBackSide || row.spotUvBackSide || '-',
          frontFoils: row.printingFrontSide?.foilsFrontSide === 'yes' ? 'Yes' : 'No',
          backFoils: row.printingBackSide?.foilsBackSide === 'yes' ? 'Yes' : 'No',
          dieCut: row.dieCut || '-',
          emboss: row.emboss || '-',
          pesting: row.pesting || '-',
          b2bPesting: row.backToBackPesting || '-',
          windowPesting: row.window || '-',
          cutting: row.cutting || '-',
          folding: row.folding || '-',
          binding: row.binding || '-',
          artworkStatus: row.artWorkStatus || '-'
        };
      };

      if (Array.isArray(row.artWorkBatches) && row.artWorkBatches.length > 0) {
        row.artWorkBatches.forEach(batch => {
          worksheet.addRow(populateRowData(batch));
        });
      } else {
        worksheet.addRow(populateRowData());
      }
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=ProductWiseProcess_${jobCard.jobCardNo?.jobCardNo || jobCard._id}.xlsx`);
    
    return workbook.xlsx.write(res).then(() => {
      res.end();
    });
  }
}

module.exports = new JobCardGenerateService();
