const mongoose = require('mongoose');
const withTransaction = require('../../../core/utils/withTransaction');
const BaseService = require('../../../core/services').BaseService;
const ApiError = require('../../../core/utils/ApiError');
const JobSheetPreparation = require('../models').JobSheetPreparation;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const ArtWork = require('../models').ArtWork;
const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
const DieDrawing = require('../../process_approval/models').DieDrawing;
const PrintingPlate = require('../../process_approval/models').PrintingPlate;
const CoatingPlate = require('../../process_approval/models').CoatingPlate;
const Foils = require('../../process_approval/models').Foils;
const Emboss = require('../../process_approval/models').Emboss;
const Category = require('../../master/models').Category;
const { STATUS } = require('../../../core/config/constants');

// Cancelled with a reason: the process-approval cancel (foils / emboss services "3 means cancelled")
const CANCELLED = 3;

class JobSheetPreparationService extends BaseService {
  constructor() {
    super(JobSheetPreparation, 'JobSheetPreparation', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: [
        'jobCardNo',
        'artWorkDetails.clientName',
        'artWorkDetails.productName',
        'artWorkDetails.artWorkNo',
        'artWorkDetails.artWorkNumber',
        'artWorkDetails.sobNo',
        'artWorkDetails.paper',
        'jobSheetStatus',
        'category.name',
        'paperType.name'
      ],
      defaultPopulate: [
        { path: 'createdBy', select: 'name userName email' },
        { path: 'category', select: 'name' },
        { path: 'paperType', select: 'name' },
        {
          path: 'artWork',
           select: 'artWorkNo sobNo poNo artWorkStatus correctionInformation markAsFinalRevision sendForApproval salesOrderBookingId pendingQty batches orderQuantity totalQuantity paperType paper',
          populate: [
            {
              path: 'salesOrderBookingId',
              select: 'sobNo poNo paperType orderReceivedId',
              populate: [
                { path: 'paperType', select: 'name' },
                {
                  path: 'orderReceivedId',
                  select: 'paperType',
                  populate: { path: 'paperType', select: 'name' }
                }
              ]
            },
            { path: 'paperType', select: 'name' }
          ]
        },
        {
          path: 'artWorkDetails.artWorkId',
          select: 'artWorkNo artWorkNumber sobNo poNo salesOrderBookingId',
          populate: { path: 'salesOrderBookingId', select: 'sobNo poNo artWorkNumber' }
        },
      ],
    });
  }
 
  /**
   * Create JobSheetPreparation with business logic
   */
  async create(data, userId = null) {
    if (data.jobCardNo) {
      data.jobCardNo = String(data.jobCardNo).trim();
      const existing = await this.model.findOne({
        jobCardNo: { $regex: new RegExp(`^${data.jobCardNo}$`, 'i') },
        status: { $ne: 2 }
      });
      if (existing) {
        throw ApiError.badRequest('A Job Card with this number already exists.');
      }
    }
 
    // Set defaults
    data.createdBy = userId;
    data.updatedBy = userId;
    data.jobSheetStatus = data.jobSheetStatus || 'pending';
    data.jobCardFlag = 'pending';
    data.status = 1;
 
    this._validateBackImageForBackProcesses(data);
 
    // Sync completedProductionQty if created as complete
    if (data.jobSheetStatus === 'complete') {
      if (!data.completedAt) {
        data.completedAt = new Date();
      }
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
 
    const createdDoc = await super.create(data, userId);
    try {
      require('../../reports/services/reports.service').clearPendingCache();
    } catch (err) {
      // ignore
    }
    return createdDoc;
  }
 
  /**
   * Get a complete JobSheetPreparation snapshot for edit/view mode.
   */
  async getById(id) {
    const doc = await this.model.findById(id).populate([
      { path: 'createdBy', select: 'name userName email' },
      { path: 'updatedBy', select: 'name userName email' },
      { path: 'category' },
      { path: 'paperType' },
      { path: 'paperTypes' },
      {
        path: 'artWork',
        populate: [
          {
            path: 'salesOrderBookingId',
            populate: [
              { path: 'client' },
              { path: 'product' },
              { path: 'paperType' },
              { path: 'frontCoating' },
              { path: 'backCoating' },
              { path: 'printingFrontSide.pantoneInkCodes' },
              { path: 'printingBackSide.pantoneInkCodes' },
              { path: 'orderReceivedId' },
            ],
          },
          { path: 'product' },
          { path: 'client' },
          { path: 'paperType' },
          { path: 'category' },
        ],
      },
      { path: 'artWorkDetails.artWorkId' },
      { path: 'artWorkDetails.frontPantoneInkCode' },
      { path: 'artWorkDetails.backPantoneInkCode' },
      { path: 'artWorkDetails.frontCoating' },
      { path: 'artWorkDetails.backCoating' },
    ]);
 
    if (!doc) {
      throw ApiError.notFound('JobSheetPreparation not found');
    }
 
    return doc;
  }
 
  /**
   * Update JobSheetPreparation with business logic
   */
  async update(id, data, userId = null) {
    if (data.jobCardNo) {
      data.jobCardNo = String(data.jobCardNo).trim();
      const existing = await this.model.findOne({
        _id: { $ne: id },
        jobCardNo: { $regex: new RegExp(`^${data.jobCardNo}$`, 'i') },
        status: { $ne: 2 }
      });
      if (existing) {
        throw ApiError.badRequest('A Job Card with this number already exists.');
      }
    }
 
    data.updatedBy = userId;
 
    const existingJobSheet = await this.model.findById(id).lean();
    if (!existingJobSheet) {
      const error = new Error('Job Sheet not found.');
      error.statusCode = 404;
      throw error;
    }
 
    this._validateBackImageForBackProcesses({
      ...existingJobSheet,
      ...data,
      artWorkDetails: data.artWorkDetails !== undefined
        ? data.artWorkDetails
        : existingJobSheet.artWorkDetails,
    });
 
    // Check transition: NEW status is complete AND OLD status was not complete
    const isBecomingComplete =
      data.jobSheetStatus === 'complete' &&
      existingJobSheet.jobSheetStatus !== 'complete';
 
    // Use details from body if sent, otherwise fallback to existing doc
    const detailsToProcess = data.artWorkDetails || existingJobSheet.artWorkDetails;
 
    if (detailsToProcess && Array.isArray(detailsToProcess)) {
      data.artWorkDetails = detailsToProcess.map((detail) => {
        const oldDetail = existingJobSheet.artWorkDetails?.find(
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
 
    if (isBecomingComplete && !data.completedAt) {
      data.completedAt = new Date();
    }

    // STRICT: Job Sheet can only be marked "complete" if all Artworks are "ready"
    if (data.jobSheetStatus === 'complete') {
      await this._validateAllArtworksReady(existingJobSheet.artWork);
    }
 
    // If status is changed to pending, ensure status is 1 (active)
    if (data.jobSheetStatus === 'pending') {
      data.status = 1;
    }
 
    const updatedJobSheet = await super.update(id, data, userId);
 
    // Helper to get current artWork IDs
    const getCurrentArtWorkIds = (jobSheet) => {
      let ids = (jobSheet.artWork || []).map((artId) => {
        if (!artId) return null;
        return typeof artId === 'object' && artId._id ? artId._id.toString() : artId.toString();
      }).filter(Boolean);
 
      if (ids.length === 0 && jobSheet.artWorkDetails && Array.isArray(jobSheet.artWorkDetails)) {
        ids = jobSheet.artWorkDetails
          .map((detail) => {
            if (!detail || !detail.artWorkId) return null;
            if (typeof detail.artWorkId === 'object' && detail.artWorkId._id) {
              return detail.artWorkId._id.toString();
            }
            return detail.artWorkId.toString();
          })
          .filter(Boolean);
      }
      return ids;
    };
 
    // Sync Foils process approval if previously sent or newly sent
    const isFoilsSent = data.isFoilsSent !== undefined ? data.isFoilsSent : existingJobSheet.isFoilsSent;
    if (isFoilsSent) {
      // 1. Sync added/updated artworks
      await this._sendFoilsOrEmboss(updatedJobSheet, 'foils', updatedJobSheet._id, userId);
 
      // 2. Cancel (with the reason, never delete) the Foils records of artworks no longer in this Job Sheet: they keep
      // their history like every other record (2026-10-29, problem 3: they were hard-deleted)
      const currentArtWorkIds = getCurrentArtWorkIds(updatedJobSheet);
      const existingFoils = await Foils.find({ jobCardNo: updatedJobSheet._id, status: { $nin: [STATUS.DELETED, CANCELLED] } });

      for (const foil of existingFoils) {
        if (foil.artWorkId) {
          const foilArtId = typeof foil.artWorkId === 'object' && foil.artWorkId._id ? foil.artWorkId._id.toString() : foil.artWorkId.toString();
          if (!currentArtWorkIds.includes(foilArtId)) {
            const reason = `Artwork removed from Job Sheet ${updatedJobSheet.jobCardNo}`;
            await Foils.findByIdAndUpdate(
              foil._id,
              { status: CANCELLED, foilsStatus: 'cancelled', cancelReason: reason, updatedBy: userId },
              { context: { reason, userId, action: 'CANCEL', isCancel: true } }
            );
          }
        }
      }
    }
 
    // Sync Emboss process approval if previously sent or newly sent
    const isEmbossSent = data.isEmbossSent !== undefined ? data.isEmbossSent : existingJobSheet.isEmbossSent;
    if (isEmbossSent) {
      // 1. Sync added/updated artworks
      await this._sendFoilsOrEmboss(updatedJobSheet, 'emboss', updatedJobSheet._id, userId);
 
      // 2. Cancel (with the reason, never delete) the Emboss records of artworks no longer in this Job Sheet (as Foils)
      const currentArtWorkIds = getCurrentArtWorkIds(updatedJobSheet);
      const existingEmboss = await Emboss.find({ jobCardNo: updatedJobSheet._id, status: { $nin: [STATUS.DELETED, CANCELLED] } });

      for (const embossRecord of existingEmboss) {
        if (embossRecord.artWorkId) {
          const embossArtId = typeof embossRecord.artWorkId === 'object' && embossRecord.artWorkId._id ? embossRecord.artWorkId._id.toString() : embossRecord.artWorkId.toString();
          if (!currentArtWorkIds.includes(embossArtId)) {
            const reason = `Artwork removed from Job Sheet ${updatedJobSheet.jobCardNo}`;
            await Emboss.findByIdAndUpdate(
              embossRecord._id,
              { status: CANCELLED, embossStatus: 'cancelled', cancelReason: reason, updatedBy: userId },
              { context: { reason, userId, action: 'CANCEL', isCancel: true } }
            );
          }
        }
      }
    }
 
    // Sync Coating Plate if previously sent
    const isCoatingPlateSent = data.isCoatingPlateSent !== undefined ? data.isCoatingPlateSent : existingJobSheet.isCoatingPlateSent;
    if (isCoatingPlateSent) {
      const coatingIds = [];
      (updatedJobSheet.artWorkDetails || []).forEach((detail) => {
        if (detail.frontCoating && Array.isArray(detail.frontCoating)) {
          detail.frontCoating.forEach(id => id && coatingIds.push(id.toString()));
        }
        if (detail.backCoating && Array.isArray(detail.backCoating)) {
          detail.backCoating.forEach(id => id && coatingIds.push(id.toString()));
        }
      });
 
      const uniqueCoatingIds = [...new Set(coatingIds)].filter(id => mongoose.Types.ObjectId.isValid(id));
      let hasDripOff = false;
 
      if (uniqueCoatingIds.length > 0) {
        const Coating = require('../../master/models').Coating;
        const coatings = await Coating.find({
          _id: { $in: uniqueCoatingIds },
          status: { $ne: 2 }
        }).lean();
 
        hasDripOff = coatings.some(c => {
          const name = (c.name || c.coatingName || '').toLowerCase().replace(/\s+/g, '');
          return name === 'dripoff' || name === 'drip-off';
        });
      }
 
      if (!hasDripOff) {
        await CoatingPlate.findOneAndUpdate(
          { jobCardNo: updatedJobSheet._id, status: { $ne: 2 } },
          { status: 2, updatedBy: userId }
        );
        await this.model.findByIdAndUpdate(updatedJobSheet._id, { isCoatingPlateSent: false });
        updatedJobSheet.isCoatingPlateSent = false;
      }
    }
 
    // Sync Die Drawing if previously sent
    const isDieDrawingSent = data.isDieDrawingSent !== undefined ? data.isDieDrawingSent : existingJobSheet.isDieDrawingSent;
    if (isDieDrawingSent) {
      await DieDrawing.findOneAndUpdate(
        { jobCardNo: updatedJobSheet._id, status: { $ne: STATUS.DELETED } },
        {
          $setOnInsert: {
            sendingDate: new Date(),
          },
          $set: {
            designer: updatedJobSheet.designer,
            mode: 'auto',
            status: 1,
            updatedBy: userId,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    }
 
    // Sync Printing Plate if previously sent
    const isPrintingPlateSent = data.isPrintingPlateSent !== undefined ? data.isPrintingPlateSent : existingJobSheet.isPrintingPlateSent;
    if (isPrintingPlateSent) {
      const frontAgg = this._aggregatePrintingSide(updatedJobSheet.artWorkDetails || [], 'front');
      const backAgg = this._aggregatePrintingSide(updatedJobSheet.artWorkDetails || [], 'back');
 
      await PrintingPlate.findOneAndUpdate(
        { jobCardNo: updatedJobSheet._id },
        {
          $set: {
            designerName: updatedJobSheet.designer,
            printingPlateMachine: updatedJobSheet.machineName,
            jobPaperSize: updatedJobSheet.jobPaperSize,
            printingFrontSide: {
              colors: frontAgg.colors,
              pantoneInkCodes: frontAgg.pantoneInkCodes.map(id => mongoose.Types.ObjectId.isValid(id) ? id : (id?._id || id)),
            },
            printingBackSide: {
              colors: backAgg.colors,
              pantoneInkCodes: backAgg.pantoneInkCodes.map(id => mongoose.Types.ObjectId.isValid(id) ? id : (id?._id || id)),
            },
            updatedBy: userId,
          }
        },
        { upsert: true, new: true }
      );
    }
 
    // Sync Coating Plate if previously sent (and still active)
    if (isCoatingPlateSent && updatedJobSheet.isCoatingPlateSent !== false) {
      await CoatingPlate.findOneAndUpdate(
        { jobCardNo: updatedJobSheet._id, status: { $ne: 2 } },
        {
          $set: {
            designerName: updatedJobSheet.designer,
            coatingPlateMachine: updatedJobSheet.machineName,
            updatedBy: userId,
          }
        }
      );
    }
 
    try {
      require('../../reports/services/reports.service').clearPendingCache();
    } catch (err) {
      // ignore
    }
 
    return updatedJobSheet;
  }
 
  _hasBackProcessValue(value) {
    if (value === null || value === undefined) return false;
    if (Array.isArray(value)) return value.some((item) => this._hasBackProcessValue(item));
 
    if (typeof value === 'object') {
      const name = value.name || value.coatingName || value.materialName || value.PANTONENAME;
      if (name !== undefined) return this._hasBackProcessValue(name);
      return Object.keys(value).length > 0;
    }
 
    const normalized = String(value).trim().toLowerCase();
    return !['', '-', 'no', 'notselected', 'not selected', 'none', 'false'].includes(normalized);
  }
 
  _hasPrintingBackProcess(printingBackSide) {
    if (!printingBackSide) return false;
 
    const colors = printingBackSide.colors || {};
    const hasSelectedColor = ['c', 'm', 'y', 'k', 'pantone'].some(
      (key) => colors[key] === true || colors[key] === 'true'
    );
 
    return hasSelectedColor || this._hasBackProcessValue(printingBackSide.pantoneInkCodes);
  }
 
  _hasAnyBackProcess(jobSheet) {
    const hasBackProcess = (item = {}) => (
      this._hasPrintingBackProcess(item.printingBackSide) ||
      this._hasBackProcessValue(item.backPantoneInkCode) ||
      this._hasBackProcessValue(item.backCoating) ||
      this._hasBackProcessValue(item.backFoils) ||
      this._hasBackProcessValue(item.backFoilsDetails) ||
      this._hasBackProcessValue(item.backLamination) ||
      this._hasBackProcessValue(item.backUv)
    );
 
    if (hasBackProcess(jobSheet)) return true;
 
    return (jobSheet.artWorkDetails || []).some((detail) => hasBackProcess(detail));
  }
 
  _validateBackImageForBackProcesses(jobSheet) {
    // Back image validation disabled per user request
  }
 
  /**
   * Soft delete with cascading reversion
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const deletedJobSheet = await this.model.findById(id);
    if (!deletedJobSheet) {
      const error = new Error('Job Sheet not found.');
      error.statusCode = 404;
      throw error;
    }
 
    // Perform soft delete first (BaseService.delete() handles logging automatically)
    const result = await super.delete(id, userId, reason);
 
    // Revert related entities
    await this._revertRelatedEntities(deletedJobSheet, userId);
 
    return result;
  }
 
  /**
   * Create Job Card from Job Sheet
   */
  async createJobCard(jobSheetId, userId) {
    const jobSheet = await this.model.findById(jobSheetId);
 
    if (!jobSheet) {
      const error = new Error('Job Sheet not found.');
      error.statusCode = 404;
      throw error;
    }
 
    // Check if already deleted
    if (jobSheet.status === 2) {
      const error = new Error('Cannot create Job Card for deleted Job Sheet.');
      error.statusCode = 400;
      throw error;
    }
 
    // Check if Job Sheet is complete
    const isJobSheetComplete = ['complete', 'completed'].includes(jobSheet.jobSheetStatus?.toLowerCase());
 
    // Validate all artworks are ready
    const freshArtworks = await ArtWork.find({
      _id: { $in: jobSheet.artWork },
    })
      .select(
        'artWorkStatus correctionInformation.markAsFinalRevision markAsFinalRevision sendForApproval.status'
      )
      .lean();
 
    const areAllArtworksReady = this._checkArtworksReady(freshArtworks);
 
    if (!isJobSheetComplete || !areAllArtworksReady) {
      const artworkMsg = areAllArtworksReady
        ? 'Ready'
        : 'Not Ready (all artworks must be approved)';
      const error = new Error(
        `Cannot create Job Card. Job Sheet is ${isJobSheetComplete ? 'Complete' : 'Pending'
        } and Artworks are ${artworkMsg}.`
      );
      error.statusCode = 400;
      throw error;
    }
 
    // Check if job card already created
    if (
      jobSheet.jobCardFlag === 'done' ||
      jobSheet.jobCardFlag === 'true' ||
      jobSheet.jobCardFlag === true
    ) {
      const error = new Error('Job Card already created for this Job Sheet.');
      error.statusCode = 400;
      throw error;
    }
 
    const jobCardNo = jobSheet._id;
 
    // Build artWorkDetails with fresh data
    const artWorkDetails = await Promise.all(
      jobSheet.artWorkDetails.map(async (art) => {
        const sobData = await SalesOrderBooking.findOne({
          sobNo: art.sobNo,
        }).lean();
 
        // Try multiple ways to find the artwork
        let freshArtWork = null;
 
        // Method 1: Find by sobNo and productId
        if (art.sobNo && art.productId) {
          freshArtWork = await ArtWork.findOne({
            sobNo: art.sobNo,
            product: art.productId
          }).lean();
        }
 
        // Method 2: Find by artWorkNumber (new field) or artWorkNo (old field)
        if (!freshArtWork && art.artWorkNo) {
          freshArtWork = await ArtWork.findOne({
            $or: [
              { artWorkNumber: art.artWorkNo },
              { artWorkNo: art.artWorkNo }
            ]
          }).lean();
        }
 
        const otherNvz = String(freshArtWork?.otherNvz || art.otherNvz || '').trim();
        const freshNvz = Array.isArray(freshArtWork?.nvz) ? freshArtWork.nvz : [];
        const savedNvz = Array.isArray(art.nvz) ? art.nvz : (art.nvz ? String(art.nvz).split(',') : []);
        const nvzSource = freshNvz.length > 0 ? freshNvz : savedNvz;
        const nvz = (Array.isArray(nvzSource) ? nvzSource : String(nvzSource).split(','))
          .map((value) => String(value || '').trim())
          .filter(Boolean)
          .map((value) => value.toLowerCase() === 'other' ? otherNvz : value)
          .filter((value) => Boolean(value) && value.toLowerCase() !== 'no');
 
        const prodId = art.productId || freshArtWork?.product || sobData?.product;
        let freshProduct = null;
        if (prodId) {
          const Product = require('../../master/models').Product;
          freshProduct = await Product.findById(prodId).select('gsm').lean();
        }
        const productGsm = freshProduct?.gsm || null;

        return {
          ...art.toObject(),
          gsm: productGsm || art.gsm || freshArtWork?.gsm || sobData?.gsm || null,
          artWorkStatus: freshArtWork?.artWorkStatus || art.artWorkStatus,
          artWork: freshArtWork?.artWork || sobData?.artWork || art.artWork || "new",
          jobType: freshArtWork?.artWork || sobData?.artWork || art.artWork || "new",
          markAsFinalRevision:
            freshArtWork?.correctionInformation?.markAsFinalRevision || false,
          pesting: sobData?.pesting ?? null,
          backToBackPesting: sobData?.backToBackPesting ?? null,
          windowPesting: sobData?.windowPesting ?? null,
          boxStyle: sobData?.boxStyle || art.boxStyle || null,
          nvz,
          otherNvz,
        };
      })
    );
 
    // Aggregate CMYK + pantone flags from all artWorkDetail rows
    const printingFrontSide = this._aggregatePrintingSide(artWorkDetails, 'front');
    const printingBackSide = this._aggregatePrintingSide(artWorkDetails, 'back');
 
    // Derive GSM from artWorkDetails (JobSheetPreparation stores gsm per-artwork row, not at top-level)
    // Use the first numeric GSM value found (model expects Number type)
    const derivedGsmRaw = (jobSheet.artWorkDetails || [])
      .map(d => d.gsm)
      .find(v => v !== null && v !== undefined && String(v).trim() !== '' && String(v).trim() !== '-');
    const derivedGsm = derivedGsmRaw !== undefined ? Number(derivedGsmRaw) : (jobSheet.gsm ? Number(jobSheet.gsm) : undefined);
 
    // jobSize = Sheet Size (inch) — comes from jobPaperSize at creation time
    // (JobSheetPreparation stores the paper size as jobPaperSize; jobSize is filled later via Update form)
    const derivedJobSize = jobSheet.jobSize || jobSheet.jobPaperSize || undefined;
 
    // Calculate sheet quantities
    const baseJobSheetQty = Number(jobSheet.jobSheetQuantity) || 0;
    const cut = Number(jobSheet.paperCut) || 1;
    const waste = Number(jobSheet.wastage) || 0;
    const calculatedTotalJobSheetQty = baseJobSheetQty + waste;
    const calculatedTotalSheet = baseJobSheetQty > 0 ? Math.ceil(baseJobSheetQty / (cut || 1)) + waste : undefined;
 
    // Create the Job Card once: claim the sheet's jobCardFlag and create a NEW card in one
    // transaction. An active card is never overwritten and a deleted one is never revived; after a
    // cancel (status 3, the sheet's flag back to pending) a new card is made and the cancelled one stays.
    const jobCard = await withTransaction(async (session) => {
      const claimed = await this.model.findOneAndUpdate(
        { _id: jobSheetId, status: { $ne: 2 }, jobCardFlag: { $nin: ['done', 'true'] } },
        { $set: { jobCardFlag: 'true', updatedBy: userId, updatedAt: new Date() } },
        { new: true, session }
      );
      if (!claimed) {
        const error = new Error('Job Card already created for this Job Sheet.');
        error.statusCode = 400;
        throw error;
      }

      const existing = await JobCardGenerate.findOne({ jobCardNo, status: { $nin: [2, 3] } })
        .select('_id')
        .session(session)
        .lean();
      if (existing) {
        const error = new Error('A Job Card already exists for this Job Sheet.');
        error.statusCode = 400;
        throw error;
      }

      const [created] = await JobCardGenerate.create([{
        jobCardNo,
        category: jobSheet.category,
        date: new Date(),
        jobCardNumber: jobCardNo.toString(),
        sheetSize: jobSheet.jobPaperSize,
        paperType: jobSheet.paperType,
        gsm: derivedGsm,
        quality: jobSheet.quality,
        mill: jobSheet.mill,
        jobSheetQuantity: jobSheet.jobSheetQuantity,
        wastage: jobSheet.wastage,
        jobSize: derivedJobSize,
        totalSheet: calculatedTotalSheet || jobSheet.totalSheet,
        paperSheetQty: calculatedTotalSheet,
        totalJobSheetQty: calculatedTotalJobSheetQty,
        paperCut: jobSheet.paperCut,
        trimWaste: jobSheet.trimWaste,
        sheetQuantity: jobSheet.sheetQuantity,
        frontColours: jobSheet.frontColours,
        backColours: jobSheet.backColours,
        printingFrontSide,
        printingBackSide,
        frontFoils: jobSheet.frontFoils || jobSheet.foils,
        frontFoilsDetails: jobSheet.frontFoilsDetails,
        backFoils: jobSheet.backFoils,
        backFoilsDetails: jobSheet.backFoilsDetails,
        frontUv: jobSheet.frontUv || jobSheet.spotUV,
        backUv: jobSheet.backUv,
        emboss: jobSheet.emboss,
        dieCut: jobSheet.dieCut,
        dieCutEmboss: jobSheet.dieCutEmboss,
        cutting: jobSheet.cutting,
        folding: jobSheet.folding,
        binding: jobSheet.binding,
        nvz: jobSheet.nvz,
        pesting: jobSheet.pesting,
        backToBackPesting: jobSheet.backToBackPesting,
        windowPesting: jobSheet.windowPesting || jobSheet.window,
        frontLamination: jobSheet.frontLamination,
        backLamination: jobSheet.backLamination,
        processDetails: jobSheet.processDetails,
        productInformation: jobSheet.productInformation,
        status: 1,
        jobCardStatus: 'pending',
        createdBy: userId,
        updatedBy: userId,
        artWorkDetails,
        extraNotes: jobSheet.extraNotes,
        poDate: jobSheet.poDate,
      }], { session });
      return created;
    });
 
    return {
      jobCard,
      jobSheetId,
      jobCardNo: jobCardNo.toString(),
    };
  }
 
  /**
   * Send to Process Approval
   */
  async sendToProcessApproval(jobSheetId, processType, userId) {
    const jobSheet = await this.model.findById(jobSheetId);
 
    if (!jobSheet) {
      const error = new Error('Job Sheet not found.');
      error.statusCode = 404;
      throw error;
    }
 
    const jobCardNo = jobSheet._id;
    const jobPaperSize = jobSheet.jobPaperSize;
    let updateField = '';
 
    if (processType === 'die-drawing') {
      await DieDrawing.findOneAndUpdate(
        { jobCardNo, status: { $ne: STATUS.DELETED } },
        {
          $setOnInsert: {
            reference: null,
            sendingDate: new Date(),
          },
          $set: {
            jobCardNo,
            designer: jobSheet.designer,
            mode: 'auto',
            status: STATUS.ACTIVE,
            createdBy: userId,
            updatedBy: userId,
          },
        },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      );
      updateField = 'isDieDrawingSent';
    } else if (processType === 'printing-plate') {
      await PrintingPlate.findOneAndUpdate(
        { jobCardNo, status: { $ne: STATUS.DELETED } },
        {
          jobCardNo,
          designerName: jobSheet.designer,
          plateType: 'Printing Plate',
          printingPlateMachine: jobSheet.machineName,
          jobPaperSize,
          status: STATUS.ACTIVE,
          createdBy: userId,
          updatedBy: userId,
        },
        { upsert: true, new: true, runValidators: true }
      );
      updateField = 'isPrintingPlateSent';
    } else if (processType === 'coating-plate') {
      await CoatingPlate.findOneAndUpdate(
        { jobCardNo, status: { $ne: STATUS.DELETED } },
        {
          jobCardNo,
          designerName: jobSheet.designer,
          plateType: 'Coating Plate',
          coatingPlateMachine: jobSheet.machineName,
          jobPaperSize,
          status: STATUS.ACTIVE,
          createdBy: userId,
          updatedBy: userId,
        },
        { upsert: true, new: true, runValidators: true }
      );
      updateField = 'isCoatingPlateSent';
    } else if (processType === 'foils' || processType === 'emboss') {
      await this._sendFoilsOrEmboss(jobSheet, processType, jobCardNo, userId);
      updateField = processType === 'foils' ? 'isFoilsSent' : 'isEmbossSent';
    } else {
      const error = new Error('Invalid process type.');
      error.statusCode = 400;
      throw error;
    }
 
    if (updateField) {
      await this.model.findByIdAndUpdate(jobSheetId, { [updateField]: true });
    }
 
    return { processType, updateField };
  }
 
  /**
   * Validate all artworks are ready (complete and approved if required)
   */
  async _validateAllArtworksReady(artWorkIds) {
    const freshArtworks = await ArtWork.find({
      _id: { $in: artWorkIds },
    })
      .select(
        'artWorkStatus correctionInformation.markAsFinalRevision correctionInformation.correctionRequire markAsFinalRevision'
      )
      .lean();
 
    const areAllArtworksReady = this._checkArtworksReady(freshArtworks);
 
    if (!areAllArtworksReady) {
      const error = new Error('all artworks must be approved');
      error.statusCode = 400;
      throw error;
    }
  }
 
  /**
   * Check if artworks are ready
   */
  _checkArtworksReady(freshArtworks) {
    return (
      freshArtworks.length > 0 &&
      freshArtworks.every((aw) => {
        const status = aw.artWorkStatus?.toLowerCase();
        const isComplete = ['approved', 'complete', 'completed'].includes(status);
        const isCorrectionRequired =
          aw.correctionInformation?.correctionRequire === 'yes';
        const isFinal =
          aw.correctionInformation?.markAsFinalRevision === true ||
          aw.markAsFinalRevision === true ||
          ['approved', 'complete', 'completed'].includes(status);
 
        return isComplete && (isCorrectionRequired ? isFinal : true);
      })
    );
  }
 
  /**
   * Aggregate printing side colors from artWorkDetails
   */
  _aggregatePrintingSide(artWorkDetails, side) {
    const colors = { c: false, m: false, y: false, k: false, pantone: false };
    const pantoneInkCodes = [];
    const sideKey = side === 'front' ? 'printingFrontSide' : 'printingBackSide';
    const inkKey = side === 'front' ? 'frontPantoneInkCode' : 'backPantoneInkCode';
 
    artWorkDetails.forEach((aw) => {
      const sideColors = aw[sideKey]?.colors || {};
      if (sideColors.c) colors.c = true;
      if (sideColors.m) colors.m = true;
      if (sideColors.y) colors.y = true;
      if (sideColors.k) colors.k = true;
      if (sideColors.pantone) colors.pantone = true;
 
      (aw[inkKey] || []).forEach((ink) => {
        const id = ink?._id?.toString() || ink?.toString();
        if (
          id &&
          !pantoneInkCodes.find((i) => (i?._id?.toString() || i?.toString()) === id)
        ) {
          pantoneInkCodes.push(ink);
        }
      });
    });
 
    return { colors, pantoneInkCodes };
  }
 
  /**
   * Send Foils or Emboss to process approval
   */
  async _sendFoilsOrEmboss(jobSheet, processType, jobCardNo, userId) {
    const artWorkIds = jobSheet.artWork || [];
    const artworkList = [];
 
    if (artWorkIds.length === 0 && jobSheet.artWorkDetails && Array.isArray(jobSheet.artWorkDetails)) {
      for (const art of jobSheet.artWorkDetails) {
        const sobData = await SalesOrderBooking.findOne({ sobNo: art.sobNo }).lean();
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
        if (freshArtWork && sobData) {
          artworkList.push({ freshArtWork, sobData });
        }
      }
    } else {
      for (const artWorkId of artWorkIds) {
        const freshArtWork = await ArtWork.findById(artWorkId)
          .populate('salesOrderBookingId')
          .lean();
 
        if (!freshArtWork) continue;
 
        let sobData = freshArtWork.salesOrderBookingId;
        if (!sobData && freshArtWork.sobNo) {
          sobData = await SalesOrderBooking.findOne({ sobNo: freshArtWork.sobNo }).lean();
        }
 
        if (sobData) {
          artworkList.push({ freshArtWork, sobData });
        }
      }
    }
 
    let primaryRecord = null;
    const allIds = [];
 
    for (let i = 0; i < artworkList.length; i++) {
      const { freshArtWork, sobData } = artworkList[i];
      const isPrimary = (primaryRecord === null);
      const record = await this._createFoilsOrEmbossRecord(processType, freshArtWork, sobData, jobCardNo, userId, !isPrimary);
      if (record) {
        if (!primaryRecord) {
          primaryRecord = record;
        }
        allIds.push(record._id);
      }
    }
 
    if (primaryRecord && allIds.length > 1) {
      const Model = processType === 'foils' ? Foils : Emboss;
      const selectField = processType === 'foils' ? 'selectedFoilIds' : 'selectedEmbossIds';
      const secondField = processType === 'foils' ? 'secondaryFoilIds' : 'secondaryEmbossIds';
      const secondaryIds = allIds.slice(1);
      await Model.findByIdAndUpdate(primaryRecord._id, {
        $set: {
          [selectField]: allIds,
          [secondField]: secondaryIds
        }
      }, { skipAudit: true });
    }
  }
 
  /**
   * Helper to create Foils or Emboss record
   */
  async _createFoilsOrEmbossRecord(processType, freshArtWork, sobData, jobCardNo, userId, skipAudit = false) {
    if (processType === 'foils') {
      const foilsFront = sobData?.foilsFrontSide === 'yes' || freshArtWork?.foilsFrontSide === 'yes' || freshArtWork?.foilsFront === true;
      const foilsBack = sobData?.foilsBackSide === 'yes' || freshArtWork?.foilsBackSide === 'yes' || freshArtWork?.foilsBack === true;
      const hasFoils = foilsFront || foilsBack || sobData?.foils === 'yes' || freshArtWork?.foils === 'yes';
 
      if (hasFoils) {
        const doc = await Foils.findOneAndUpdate(
          { artWorkId: freshArtWork._id, status: { $nin: [STATUS.DELETED, CANCELLED] } },
          {
            // What the Job Sheet and its SOB decide: on every save
            $set: {
              artWorkId: freshArtWork._id,
              jobCardNo: jobCardNo,
              productId: freshArtWork.product || freshArtWork.productId || sobData?.product || sobData?.productId,
              foilsFront: foilsFront,
              foilsBack: foilsBack,
              updatedBy: userId,
              foilsColorFront: Array.isArray(sobData?.foilsFrontSideDetails) ? sobData.foilsFrontSideDetails.join(', ') : (sobData?.foilsFrontSideDetails || ''),
              foilsColorBack: Array.isArray(sobData?.foilsBackSideDetails) ? sobData.foilsBackSideDetails.join(', ') : (sobData?.foilsBackSideDetails || ''),
              selectedFoilIds: [],
              secondaryFoilIds: [],
            },
            // A new record starts clean; what the foils team entered later is never reset by a Job Sheet save
            // (2026-10-29, problem 3: every save set it back to pending / mode new with empty descriptions)
            $setOnInsert: {
              sendForBlockMaking: false,
              foilsStatus: 'pending',
              plateStatus: 'Not Sent',
              date: new Date(),
              status: STATUS.ACTIVE,
              userId: userId,
              createdBy: userId,
              reference: null,
              referenceId: null,
              referenceFront: null,
              referenceBack: null,
              modeFront: 'new',
              modeBack: 'new',
              foilsImage: null,
              items: [],
              vendorId: null,
              vendorName: null,
              designerId: null,
              designerName: null,
              plateFileUrl: null,
              plateSize: null,
              requirements: '',
              sendFoilToVendor: 'No',
              foilsFrontDesc: '',
              foilsBackDesc: '',
              notes: '',
              extraNotes: '',
              comments: '',
              plateLogs: [],
              sendPlate: 'No',
              emailRecipients: {},
              ups: null,
              upsFoilsFront: null,
              upsFoilsBack: null,
            },
          },
          { upsert: true, new: true, skipAudit, forceCreateAudit: !skipAudit }
        );
        return doc;
      }
    } else if (processType === 'emboss') {
      const hasEmboss = (sobData?.emboss && sobData.emboss !== 'no' && sobData.emboss !== '') ||
                        (freshArtWork?.emboss && freshArtWork.emboss !== 'no' && freshArtWork.emboss !== '') ||
                        (Array.isArray(sobData?.embossType) && sobData.embossType.length > 0) ||
                        (Array.isArray(freshArtWork?.embossType) && freshArtWork.embossType.length > 0);
 
      if (hasEmboss) {
        const doc = await Emboss.findOneAndUpdate(
          { artWorkId: freshArtWork._id, status: { $nin: [STATUS.DELETED, CANCELLED] } },
          {
            // What the Job Sheet decides: on every save
            $set: {
              artWorkId: freshArtWork._id,
              jobCardNo: jobCardNo,
              productId: freshArtWork.product || freshArtWork.productId || sobData?.product || sobData?.productId,
              updatedBy: userId,
              selectedEmbossIds: [],
              secondaryEmbossIds: [],
            },
            // A new record starts clean; what the emboss team entered later is never reset by a Job Sheet save (as Foils)
            $setOnInsert: {
              sendForBlockMaking: false,
              embossStatus: 'pending',
              plateStatus: 'Not Sent',
              date: new Date(),
              status: STATUS.ACTIVE,
              userId: userId,
              createdBy: userId,
              reference: null,
              mode: 'new',
              embossImage: null,
              items: [],
              vendorId: null,
              vendorName: null,
              designerId: null,
              designerName: null,
              plateFileUrl: null,
              plateSize: null,
              requirements: '',
              plateRequirements: '',
              sendEmbossToVendor: 'No',
              embossDesc: '',
              notes: '',
              extraNotes: '',
              comments: '',
              plateLogs: [],
              sendPlate: 'No',
              emailRecipients: {},
              ups: null,
              upsEmboss: null,
            },
          },
          { upsert: true, new: true, skipAudit, forceCreateAudit: !skipAudit }
        );
        return doc;
      }
    }
    return null;
  }
 
  /**
   * Soft delete with cascading reversion
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const deletedJobSheet = await this.model.findById(id);
    if (!deletedJobSheet || deletedJobSheet.status === STATUS.DELETED) {
      const error = new Error('Job Sheet not found.');
      error.statusCode = 404;
      throw error;
    }

    // Deleting the sheet deletes its Job Cards (below), so the Job Card's own rule applies first: not while one of
    // them has an open MR (2026-10-29, problem 4: the sheet's delete skipped it, and that MR could still be submitted)
    const jobCardService = require('../../process_approval/services/jobCardGenerate.service');
    const cards = await JobCardGenerate.find({ jobCardNo: deletedJobSheet._id, status: { $ne: STATUS.DELETED } }).select('_id').lean();
    for (const card of cards) {
      // eslint-disable-next-line no-await-in-loop
      await jobCardService._assertNoActiveMrs(card._id, 'delete', 'the Job Sheet');
    }

    // Perform soft delete first (BaseService.delete() handles logging automatically)
    const result = await super.delete(id, userId, reason);

    // Revert related entities (Artwork, JobCard, etc.)
    await this._revertRelatedEntities(deletedJobSheet, userId);
 
    return result;
  }
 
  /**
   * Revert related entities on delete
   */
  async _revertRelatedEntities(deletedJobSheet, userId) {
    const deletedId = deletedJobSheet._id;
 
    // Collect SOB numbers and Artwork IDs
    const sobNos = new Set();
    if (deletedJobSheet.artWorkDetails) {
      deletedJobSheet.artWorkDetails.forEach((d) => {
        if (d.sobNo) sobNos.add(d.sobNo);
      });
    }
    if (deletedJobSheet.sobNo) sobNos.add(deletedJobSheet.sobNo);
 
    const artworkIds = deletedJobSheet.artWork || [];
    const sobNosArray = Array.from(sobNos);
 
    // Bump updatedAt for ArtWorks by IDs to bubble them to the top of listings
    if (artworkIds.length > 0) {
      const ids = artworkIds
        .map((id) => {
          try {
            return typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id;
          } catch (e) {
            return null;
          }
        })
        .filter(Boolean);
 
      await ArtWork.collection.updateMany(
        { _id: { $in: ids } },
        {
          $set: {
            updatedBy: userId,
            updatedAt: new Date(),
          },
        }
      );
    }
 
    // Bump updatedAt for ArtWorks by SOB numbers
    if (sobNosArray.length > 0) {
      const sobFilters = sobNosArray.map((no) => ({
        sobNo: { $regex: new RegExp(`^${no}$`, 'i') },
      }));
      await ArtWork.collection.updateMany(
        { $or: sobFilters },
        {
          $set: {
            updatedBy: userId,
            updatedAt: new Date(),
          },
        }
      );
 
      // Deep SOB lookup
      for (const sobNo of sobNosArray) {
        const sob = await SalesOrderBooking.findOne({
          sobNo: { $regex: new RegExp(`^${sobNo}$`, 'i') },
        }).lean();
        if (sob) {
          await ArtWork.collection.updateMany(
            { salesOrderBookingId: sob._id },
            {
              $set: {
                updatedBy: userId,
                updatedAt: new Date(),
              },
            }
          );
        }
      }
    }
 
    // Revert related JobCards
    const relatedJobCards = await JobCardGenerate.find({ jobCardNo: deletedId });
    if (relatedJobCards.length > 0) {
      await Promise.all(
        relatedJobCards.map((card) =>
          JobCardGenerate.findByIdAndUpdate(card._id, {
            status: 2,
            jobCardFlag: 'pending',
            updatedBy: userId,
            updatedAt: new Date(),
          }, { skipAudit: true })
        )
      );
    }
 
    // Revert DieDrawing, PrintingPlate, CoatingPlate, Foils, Emboss
    const [dieDrawings, printingPlates, coatingPlates, foilsRecords, embossRecords] = await Promise.all([
      DieDrawing.find({ jobCardNo: deletedId }),
      PrintingPlate.find({ jobCardNo: deletedId }),
      CoatingPlate.find({ jobCardNo: deletedId }),
      Foils.find({ jobCardNo: deletedId }),
      Emboss.find({ jobCardNo: deletedId }),
    ]);
 
    await Promise.all([
      ...dieDrawings.map((item) =>
        DieDrawing.findByIdAndUpdate(item._id, {
          status: 2,
          updatedBy: userId,
          updatedAt: new Date(),
        }, { skipAudit: true })
      ),
      ...printingPlates.map((item) =>
        PrintingPlate.findByIdAndUpdate(item._id, {
          status: 2,
          updatedBy: userId,
          updatedAt: new Date(),
        }, { skipAudit: true })
      ),
      ...coatingPlates.map((item) =>
        CoatingPlate.findByIdAndUpdate(item._id, {
          status: 2,
          updatedBy: userId,
          updatedAt: new Date(),
        }, { skipAudit: true })
      ),
      ...foilsRecords.map((item) =>
        Foils.findByIdAndUpdate(item._id, {
          status: 2,
          updatedBy: userId,
          updatedAt: new Date(),
        }, { skipAudit: true })
      ),
      ...embossRecords.map((item) =>
        Emboss.findByIdAndUpdate(item._id, {
          status: 2,
          updatedBy: userId,
          updatedAt: new Date(),
        }, { skipAudit: true })
        
      ),
    ]);
  }
}
 
module.exports = new JobSheetPreparationService();