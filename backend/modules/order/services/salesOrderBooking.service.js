//salesorderbooking.service.js
const BaseService = require('../../../core/services').BaseService;
const SalesOrderBooking = require('../models').SalesOrderBooking;
const ArtWork = require('../../production/models').ArtWork;
const OrderReceived = require('../models').OrderReceived;
const Product = require('../../master/models').Product;
const generateArtWorkNo = require('../../../utils/generateArtWorkNo');
const generateSalesOrderNo = require('../../../utils/generateSalesOrderNo');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS } = require('../../../core/config/constants');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const withTransaction = require('../../../core/utils/withTransaction');

/**
 * A Job Sheet / Job Card row belongs to this SOB when it carries its SOB number. The artwork number only for an old
 * row with no SOB number: a repeat order shares the artwork number, so matching on it also changed the other order's
 * rows (2026-10-29, problem 2: editing order Y's SOB changed order X's Job Sheet and Job Card).
 */
const rowOfSob = (detail, sob) => (detail.sobNo
  ? detail.sobNo === sob.sobNo
  : !!sob.artWorkNumber && detail.artWorkNo === sob.artWorkNumber);
const rowsOfSobFilter = (sob) => ({
  $or: [
    { 'artWorkDetails.sobNo': sob.sobNo },
    ...(sob.artWorkNumber ? [{ artWorkDetails: { $elemMatch: { artWorkNo: sob.artWorkNumber, sobNo: { $in: [null, ''] } } } }] : []),
  ],
});

/** A Job Sheet's sheets, as the Job Sheet form works them out: total production (batches when there are) ÷ total UPS */
const jobSheetSheets = (details = []) => {
  let ups = 0;
  let production = 0;
  details.forEach((row) => {
    ups += Number(row.ups || 0);
    if (Array.isArray(row.artWorkBatches) && row.artWorkBatches.length > 0) {
      row.artWorkBatches.forEach((b) => { production += Number(b.productionQty || 0); });
    } else {
      production += Number(row.productionQty || 0);
    }
  });
  return ups > 0 && production > 0 ? Math.ceil(production / ups) : null;
};
// Note: createDeleteLog removed - audit logging now handled automatically by auditPlugin
 
class SalesOrderBookingService extends BaseService {
  constructor() {
    super(SalesOrderBooking, 'SalesOrderBooking', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['sobNo', 'orderNo', 'poNo', 'consigneeName'],
      defaultPopulate: [
        { path: 'orderMode', select: 'name' },
        { path: 'client', select: 'name clientName gstNo mobile email' },
        { path: 'product', select: 'productName rate gsm size category' },
        { path: 'products', select: 'productName rate gsm size category' },
        { path: 'category', select: 'name' },
        { path: 'paperType', select: 'name paperTypeName' },
        { path: 'frontCoating', select: 'name' },
        { path: 'backCoating', select: 'name' },
        { path: 'printingFrontSide.pantoneInkCodes', select: 'name code' },
        { path: 'printingBackSide.pantoneInkCodes', select: 'name code' },
        { path: 'orderReceivedId', select: 'orderNo orderReceivedStatus paperType category client product', populate: { path: 'createdBy', select: 'name userName email' } },
        { path: 'createdBy', select: 'name userName email' },
        { path: 'updatedBy', select: 'name userName email' },
      ],
    });
  }

  /**
   * Get all SalesOrderBooking with pagination and multi-SOB search support
   * @param {Object} query - Query parameters
   * @param {Object} options - Additional options
   * @returns {Promise<Object>}
   */
  async getAll(query = {}, options = {}) {
    const rawSearch = typeof query.search === 'string' ? query.search.trim() : '';

    // If search contains comma OR explicitly starts with "sob" (e.g. "sob 1921", "SOB-1921", "sob1921", "1234, 2345")
    const isExplicitSobSearch = /^sob[\s\-_]*\d+/i.test(rawSearch);
    const hasComma = rawSearch.includes(',');

    if (rawSearch && (hasComma || isExplicitSobSearch)) {
      const tokens = hasComma
        ? rawSearch
            .split(',')
            .map((s) => s.trim())
            .filter((s) => Boolean(s) && !/^(?:sob)[\s\-_]*$/i.test(s))
        : [rawSearch];

      if (tokens.length > 0) {
        const sobOrClauses = [];
        for (const token of tokens) {
          const isSobToken = /^sob[\s\-_]*\d+/i.test(token);
          const digitsOnly = token.replace(/\D+/g, '');

          if (isSobToken && digitsOnly) {
            // User explicitly wrote SOB at start (e.g. "sob 1921", "SOB-1921") -> ONLY search sobNo!
            sobOrClauses.push({
              sobNo: { $regex: `SOB[-\\s]?0*${digitsOnly}\\b`, $options: 'i' },
            });
          } else if (digitsOnly) {
            // User did NOT write sob at start (e.g. "1921") -> search sobNo, orderNo, poNo
            sobOrClauses.push({
              sobNo: { $regex: `SOB[-\\s]?0*${digitsOnly}\\b`, $options: 'i' },
            });
            sobOrClauses.push({
              orderNo: { $regex: `OR[-\\s]?0*${digitsOnly}\\b`, $options: 'i' },
            });
            sobOrClauses.push({
              poNo: { $regex: escapeRegex(token), $options: 'i' },
            });
          } else {
            // General token fallback
            const escaped = escapeRegex(token);
            sobOrClauses.push({ sobNo: { $regex: escaped, $options: 'i' } });
            sobOrClauses.push({ orderNo: { $regex: escaped, $options: 'i' } });
            sobOrClauses.push({ poNo: { $regex: escaped, $options: 'i' } });
          }
        }

        if (sobOrClauses.length > 0) {
          let existingFilter = {};
          if (query.filter) {
            try {
              existingFilter = typeof query.filter === 'string'
                ? JSON.parse(decodeURIComponent(query.filter))
                : query.filter;
            } catch (_) {
              try {
                existingFilter = JSON.parse(query.filter);
              } catch (_) {
                existingFilter = {};
              }
            }
          }

          const andArray = Array.isArray(existingFilter.$and)
            ? [...existingFilter.$and]
            : Object.keys(existingFilter).length > 0
            ? [existingFilter]
            : [];

          andArray.push({ $or: sobOrClauses });

          const modifiedQuery = {
            ...query,
            filter: JSON.stringify({ $and: andArray }),
          };
          delete modifiedQuery.search;
          delete modifiedQuery.searchFields;

          return super.getAll(modifiedQuery, options);
        }
      } else {
        // Incomplete prefix like "SOB-" or bare comma while typing
        const modifiedQuery = { ...query };
        delete modifiedQuery.search;
        delete modifiedQuery.searchFields;
        return super.getAll(modifiedQuery, options);
      }
    }

    return super.getAll(query, options);
  }
 
  /**
   * Validate artWorkNumber is unique across SOB and Artwork modules
   * @param {string} artWorkNumber - Art Work Number to validate
   * @param {string} excludeSobId - SOB ID to exclude (for updates)
   * @returns {Promise<void>}
   */
  async validateArtWorkNumber(artWorkNumber, excludeSobId = null, isRepeat = false) {
    // Duplicate artwork number check is strictly handled in Artwork Module
    return;
  }
 
  /**
   * Create SalesOrderBooking
   * @param {Object} data - Order data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Object>}
   */
  async create(data, userId = null) {
    if (data.artWorkNumber && data.artWorkNumber.trim() !== '') {
      data.artWorkNumber = data.artWorkNumber.trim().toUpperCase();
      const isRepeat = data.artWork === 'repeat' || data.orderMode === 'repeat';
      await this.validateArtWorkNumber(data.artWorkNumber, null, isRepeat);
    }
 
    const sobData = {
      ...data,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };
 
    // Set default status if not provided
    if (!sobData.salesOrderBookingStatus) {
      sobData.salesOrderBookingStatus = 'pending';
    } else if (sobData.salesOrderBookingStatus === 'complete' && !sobData.completedAt) {
      sobData.completedAt = new Date();
    }

    if (!sobData.sobNo) {
      sobData.sobNo = await generateSalesOrderNo();
    }

    if ((sobData.rate === undefined || sobData.rate === null || sobData.rate === '') && sobData.orderReceivedId) {
      const orderReceivedDoc = await OrderReceived.findById(sobData.orderReceivedId);
      if (orderReceivedDoc && orderReceivedDoc.rate !== undefined && orderReceivedDoc.rate !== null && orderReceivedDoc.rate !== '') {
        sobData.rate = orderReceivedDoc.rate;
      }
      if (!sobData.artWork && orderReceivedDoc?.artWork) {
        sobData.artWork = orderReceivedDoc.artWork;
      }
    }
    if ((sobData.rate === undefined || sobData.rate === null || sobData.rate === '') && sobData.product) {
      const prodDoc = await Product.findById(sobData.product);
      if (prodDoc && prodDoc.rate !== undefined && prodDoc.rate !== null && prodDoc.rate !== '') {
        sobData.rate = prodDoc.rate;
      }
    }
 
    // Sync: ensure Master Product List has an entry for this name+size+category variant
    const syncedProductId = await this._syncProductVariant(sobData, userId);
    if (syncedProductId) {
      sobData.product = syncedProductId;
    }
 
    const sob = await SalesOrderBooking.create(sobData);
 
    logger.info('SalesOrderBooking created', {
      id: sob._id,
      sobNo: sob.sobNo,
      userId,
    });
 
    return sob;
  }
 
  /**
   * Update SalesOrderBooking - handles status transitions
   * @param {string} id - SOB ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Object>}
   */
  async update(id, data, userId = null) {
    const existingSob = await SalesOrderBooking.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!existingSob) {
      throw ApiError.notFound('Sales Order Booking not found');
    }

    // Validate uniqueness of artWorkNumber globally only if artWorkNumber actually changed
    if (data.artWorkNumber !== undefined) {
      const newNum = (data.artWorkNumber || '').trim();
      const oldNum = (existingSob.artWorkNumber || '').trim();
      if (newNum !== '' && newNum.toUpperCase() !== oldNum.toUpperCase()) {
        data.artWorkNumber = newNum.toUpperCase();
        const isRepeat = data.artWork === 'repeat' || existingSob.artWork === 'repeat' || data.orderMode === 'repeat' || existingSob.orderMode === 'repeat';
        await this.validateArtWorkNumber(data.artWorkNumber, id, isRepeat);
      }
    }

    // The status is not a plain field: pending -> complete creates the ArtWork and runs once;
    // complete -> pending is refused while the ArtWork exists.
    const currentStatus = existingSob.salesOrderBookingStatus;
    const newStatus = data.salesOrderBookingStatus || undefined;
    // Refused before anything else is changed (checked again inside the transaction)
    if (newStatus === 'pending' && currentStatus === 'complete') {
      const artWork = await ArtWork.findOne({ salesOrderBookingId: id, status: { $ne: STATUS.DELETED } }).select('artWorkNo').lean();
      if (artWork) {
        throw ApiError.badRequest(
          `${existingSob.sobNo} already has ArtWork ${artWork.artWorkNo}. Delete ${artWork.artWorkNo} first to put the booking back to pending.`
        );
      }
    }

    const isRateModifiedInSob = (data.rate !== undefined && data.rate !== null && data.rate !== "" && (existingSob.rate === undefined || existingSob.rate === null || Number(data.rate) !== Number(existingSob.rate)));
    const isGsmModifiedInSob = (data.gsm !== undefined && data.gsm !== null && data.gsm !== "" && (existingSob.gsm === undefined || existingSob.gsm === null || Number(data.gsm) !== Number(existingSob.gsm)));

    // Sync: ensure Master Product List has an entry for this name+size+category variant
    const mergedData = {
      product: existingSob.product,
      sizeInMm: existingSob.sizeInMm,
      category: existingSob.category,
      ...data,
      isRateModifiedInSob,
      isGsmModifiedInSob,
      isUpdateOperation: true,
    };
    const syncedProductId = await this._syncProductVariant(mergedData, userId);

    // Update linked Master Product's rate or gsm ONLY if genuinely modified in this SOB update
    if (isRateModifiedInSob && data.rate !== undefined && data.rate !== null && data.rate !== "" && !isNaN(Number(data.rate)) && Number(data.rate) > 0) {
      const prodIdToUpdate = syncedProductId || data.product || existingSob.product;
      if (prodIdToUpdate) {
        const pDoc = await Product.findById(prodIdToUpdate);
        if (pDoc) {
          const oldPRate = (pDoc.rate !== null && pDoc.rate !== undefined && pDoc.rate !== '' && !isNaN(Number(pDoc.rate))) ? Number(pDoc.rate) : null;
          const parsedNewRate = Number(data.rate);
          const isMasterRateEmpty = (oldPRate === null || oldPRate === 0);
          if (isMasterRateEmpty || oldPRate !== parsedNewRate) {
            pDoc.rate = parsedNewRate;
            pDoc.rateChangeReason = isMasterRateEmpty ? undefined : (data.rateChangeReason || undefined);
            pDoc.rateEffectiveDate = null;
            pDoc.rateChangeSource = isMasterRateEmpty ? undefined : 'Sales Order Booking';
            pDoc.rateChangeRef = isMasterRateEmpty ? undefined : (existingSob.sobNo || data.sobNo || null);
            pDoc.updatedBy = userId;
            pDoc.skipAudit = false;
            await pDoc.save();
          }
        }
      }
    }
    if (isGsmModifiedInSob && data.gsm !== undefined && data.gsm !== null && data.gsm !== "" && !isNaN(Number(data.gsm)) && Number(data.gsm) > 0) {
      const prodIdToUpdate = syncedProductId || data.product || existingSob.product;
      if (prodIdToUpdate) {
        const pDoc = await Product.findById(prodIdToUpdate);
        if (pDoc) {
          const oldPGsm = (pDoc.gsm !== null && pDoc.gsm !== undefined && pDoc.gsm !== '' && !isNaN(Number(pDoc.gsm))) ? Number(pDoc.gsm) : null;
          const parsedNewGsm = Number(data.gsm);
          const isMasterGsmEmpty = (oldPGsm === null || oldPGsm === 0);
          if (isMasterGsmEmpty || oldPGsm !== parsedNewGsm) {
            pDoc.gsm = parsedNewGsm;
            pDoc.gsmChangeReason = isMasterGsmEmpty ? undefined : (data.gsmChangeReason || undefined);
            pDoc.gsmEffectiveDate = null;
            pDoc.gsmChangeSource = isMasterGsmEmpty ? undefined : 'Sales Order Booking';
            pDoc.gsmChangeRef = isMasterGsmEmpty ? undefined : (existingSob.sobNo || data.sobNo || null);
            pDoc.updatedBy = userId;
            pDoc.skipAudit = false;
            await pDoc.save();
          }
        }
      }
    }

    // Update the SOB
    const updateData = { ...data, updatedBy: userId };

    if (newStatus === 'complete' && (!existingSob.completedAt || currentStatus !== 'complete')) {
      updateData.completedAt = existingSob.completedAt || new Date();
    }

    if (syncedProductId && data.product && String(data.product) !== String(existingSob.product)) {
      updateData.product = syncedProductId;
    }

    delete updateData._id;
    delete updateData.createdAt;
    delete updateData.createdBy;
    delete updateData.sobNo; // Never update sobNo
    delete updateData.orderNo; // Never update orderNo
    delete updateData.orderReceivedId; // Link to the order never changes
    delete updateData.salesOrderBookingStatus;
    if (updateData.status !== undefined && Number(updateData.status) === STATUS.DELETED) {
      delete updateData.status; // deleting is DELETE /:id
    }

    const result = await withTransaction(async (session) => {
      let createdArtWork = null;

      if (newStatus === 'complete') {
        const claimed = await SalesOrderBooking.findOneAndUpdate(
          { _id: id, status: { $ne: STATUS.DELETED }, salesOrderBookingStatus: { $ne: 'complete' } },
          { $set: { salesOrderBookingStatus: 'complete', updatedBy: userId } },
          { new: true, session, context: { userId } }
        );
        if (claimed) {
          // Never a second ArtWork for the same SOB (_createArtWork returns the existing one)
          createdArtWork = await this._createArtWork(existingSob, data, userId, session);
        }
      } else if (newStatus === 'pending' && currentStatus === 'complete') {
        const artWork = await ArtWork.findOne({ salesOrderBookingId: id, status: { $ne: STATUS.DELETED } })
          .select('artWorkNo')
          .session(session)
          .lean();
        if (artWork) {
          throw ApiError.badRequest(
            `${existingSob.sobNo} already has ArtWork ${artWork.artWorkNo}. Delete ${artWork.artWorkNo} first to put the booking back to pending.`
          );
        }
        await SalesOrderBooking.updateOne(
          { _id: id, salesOrderBookingStatus: 'complete' },
          { $set: { salesOrderBookingStatus: 'pending' } },
          { session }
        );
      }

      // Always sync updates to the existing ArtWork
      await this._syncToArtWork(existingSob._id, data, session);

      const updatedSob = await SalesOrderBooking.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED } },
        updateData,
        { new: true, runValidators: true, session, context: { userId } }
      );
      return { updatedSob, createdArtWork };
    });

    // Then JobSheetPreparation and JobCardGenerate (best effort: each logs its own errors)
    await this._syncToJobSheet(existingSob._id, data);
    await this._syncToJobCard(existingSob._id, data);

    const { updatedSob } = result;
    logger.info('SalesOrderBooking updated', {
      id: updatedSob._id,
      sobNo: updatedSob.sobNo,
      statusTransition: newStatus && currentStatus !== newStatus ? `${currentStatus} -> ${newStatus}` : 'none',
      artWorkCreated: result.createdArtWork ? result.createdArtWork.artWorkNo : null,
      userId,
    });
 
    return updatedSob;
  }
 
  /**
   * Create ArtWork when SalesOrderBooking completes
   * @private
   */
  async _createArtWork(existingSob, updateData, userId, session = null) {
    // Prevent duplicate ArtWork creation for the same SOB
    const existingArtWork = await ArtWork.findOne({
      salesOrderBookingId: existingSob._id,
      status: { $ne: STATUS.DELETED }
    }).session(session);
 
    if (existingArtWork) {
      logger.info('ArtWork already exists for SalesOrderBooking, syncing updateData and skipping duplicate creation', {
        salesOrderBookingId: existingSob._id,
        artWorkId: existingArtWork._id,
      });
      if (updateData && Object.keys(updateData).length > 0) {
        await this._syncToArtWork(existingSob._id, updateData, session);
      }
      return existingArtWork;
    }
 
    const artWorkData = {
      artWorkNo: await generateArtWorkNo(),
      sobNo: existingSob.sobNo,
      date: existingSob.date,
      orderMode: existingSob.orderMode,
      poNo: existingSob.poNo,
      poDate: existingSob.poDate,
      client: existingSob.client,
      product: existingSob.product,
      category: existingSob.category,
      paperType: existingSob.paperType,
      gsm: existingSob.gsm,
      totalQuantity: existingSob.totalQuantity,
      artWork: existingSob.artWork,
      artWorkNumber: updateData.artWorkNumber || existingSob.artWorkNumber || "",
      clientArtWorkNumber: "",
      batches: existingSob.batches,
      extraNotes: updateData.extraNotes || existingSob.extraNotes,
      artWorkStatus: 'pending',
      salesOrderBookingId: existingSob._id,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    const artWork = new ArtWork(artWorkData);
    await artWork.save({ session });

    logger.info('ArtWork created from SalesOrderBooking', {
      salesOrderBookingId: existingSob._id,
      artWorkId: artWork._id,
      artWorkNo: artWork.artWorkNo,
      userId,
    });
 
    return artWork;
  }
 
  /**
   * Sync updates to existing ArtWork
   * @private
   */
  async _syncToArtWork(sobId, updateData, session = null) {
    const fieldsToSync = [
      'extraNotes', 'poDate', 'artWork', 'jobType', 'artWorkNumber',
      'client', 'product', 'products', 'category', 'paperType', 'gsm', 'totalQuantity', 'batches',
      'poNo', 'orderMode', 'sobNo', 'rate', 'sizeInMm', 'referenceId',
      'printingFrontSide', 'printingBackSide', 'frontCoating', 'backCoating',
      'frontLamination', 'backLamination', 'foilsFrontSide', 'foilsBackSide',
      'spotUvFrontSide', 'spotUvBackSide', 'foilsFrontSideDetails',
      'emboss', 'dieCut', 'pasting', 'boxStyle', 'processSide', 'backToBackPesting', 'windowPesting'
    ];
    const syncUpdate = {};
 
    fieldsToSync.forEach((field) => {
      if (updateData[field] !== undefined) {
        syncUpdate[field] = updateData[field];
      }
    });
 
    if (Object.keys(syncUpdate).length > 0) {
      const result = await ArtWork.findOneAndUpdate(
        { salesOrderBookingId: sobId, status: { $ne: STATUS.DELETED } },
        { $set: syncUpdate },
        { new: true, skipAudit: true, session }
      );
 
      if (result) {
        logger.debug('Synced updates to ArtWork', {
          salesOrderBookingId: sobId,
          artWorkId: result._id,
          syncedFields: Object.keys(syncUpdate),
        });
      }
    }
  }

  /**
   * Sync updates to existing JobSheetPreparation documents
   * @private
   */
  async _syncToJobSheet(sobId, updateData) {
    try {
      const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
      const sob = await SalesOrderBooking.findById(sobId);
      if (!sob) return;

      const jobSheets = await JobSheetPreparation.find({ ...rowsOfSobFilter(sob), status: { $ne: 2 } });

      if (!jobSheets || jobSheets.length === 0) return;

      for (const js of jobSheets) {
        let updated = false;
        if (Array.isArray(js.artWorkDetails)) {
          js.artWorkDetails = js.artWorkDetails.map((detail) => {
            if (rowOfSob(detail, sob)) {
              updated = true;
              return {
                ...detail.toObject(),
                ...(updateData.printingFrontSide !== undefined && { printingFrontSide: updateData.printingFrontSide }),
                ...(updateData.printingFrontSide?.pantoneInkCodes !== undefined && { frontPantoneInkCode: updateData.printingFrontSide.pantoneInkCodes }),
                ...(updateData.printingBackSide !== undefined && { printingBackSide: updateData.printingBackSide }),
                ...(updateData.printingBackSide?.pantoneInkCodes !== undefined && { backPantoneInkCode: updateData.printingBackSide.pantoneInkCodes }),
                ...(updateData.frontCoating !== undefined && { frontCoating: updateData.frontCoating }),
                ...(updateData.backCoating !== undefined && { backCoating: updateData.backCoating }),
                ...(updateData.frontLamination !== undefined && { frontLamination: updateData.frontLamination }),
                ...(updateData.backLamination !== undefined && { backLamination: updateData.backLamination }),
                ...(updateData.spotUvFrontSide !== undefined && { frontUv: updateData.spotUvFrontSide }),
                ...(updateData.spotUvBackSide !== undefined && { backUv: updateData.spotUvBackSide }),
                ...(updateData.foilsFrontSide !== undefined && { frontFoils: updateData.foilsFrontSide }),
                ...(updateData.foilsFrontSideDetails !== undefined && { frontFoilsDetails: updateData.foilsFrontSideDetails }),
                ...(updateData.foilsBackSide !== undefined && { backFoils: updateData.foilsBackSide }),
                ...(updateData.foilsBackSideDetails !== undefined && { backFoilsDetails: updateData.foilsBackSideDetails }),
                ...(updateData.emboss !== undefined && { emboss: updateData.emboss }),
                ...(updateData.dieCut !== undefined && { dieCut: updateData.dieCut }),
                ...(updateData.pasting !== undefined && { pesting: updateData.pasting }),
                ...(updateData.binding !== undefined && { binding: updateData.binding }),
                ...(updateData.backToBackPesting !== undefined && { backToBackPesting: updateData.backToBackPesting }),
                ...(updateData.windowPesting !== undefined && { windowPesting: updateData.windowPesting }),
                ...(updateData.poNo !== undefined && { poNo: updateData.poNo }),
                ...(updateData.gsm !== undefined && { gsm: updateData.gsm }),
              };
            }
            return detail;
          });
        }
        if (updated) {
          await js.save({ skipAudit: true });
        }
      }
    } catch (err) {
      logger.error('Error syncing SOB updates to JobSheetPreparation:', err);
    }
  }

  /**
   * Sync updates to existing JobCardGenerate documents
   * @private
   */
  async _syncToJobCard(sobId, updateData) {
    try {
      const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
      const sob = await SalesOrderBooking.findById(sobId);
      if (!sob) return;

      const jobCards = await JobCardGenerate.find({ ...rowsOfSobFilter(sob), status: { $ne: 2 } });

      if (!jobCards || jobCards.length === 0) return;

      for (const jc of jobCards) {
        let updated = false;
        if (Array.isArray(jc.artWorkDetails)) {
          jc.artWorkDetails = jc.artWorkDetails.map((detail) => {
            if (rowOfSob(detail, sob)) {
              updated = true;
              return {
                ...detail.toObject(),
                ...(updateData.printingFrontSide !== undefined && { printingFrontSide: updateData.printingFrontSide }),
                ...(updateData.printingFrontSide?.pantoneInkCodes !== undefined && { frontPantoneInkCode: updateData.printingFrontSide.pantoneInkCodes }),
                ...(updateData.printingBackSide !== undefined && { printingBackSide: updateData.printingBackSide }),
                ...(updateData.printingBackSide?.pantoneInkCodes !== undefined && { backPantoneInkCode: updateData.printingBackSide.pantoneInkCodes }),
                ...(updateData.frontCoating !== undefined && { frontCoating: updateData.frontCoating }),
                ...(updateData.backCoating !== undefined && { backCoating: updateData.backCoating }),
                ...(updateData.frontLamination !== undefined && { frontLamination: updateData.frontLamination }),
                ...(updateData.backLamination !== undefined && { backLamination: updateData.backLamination }),
                ...(updateData.spotUvFrontSide !== undefined && { frontUv: updateData.spotUvFrontSide }),
                ...(updateData.spotUvBackSide !== undefined && { backUv: updateData.spotUvBackSide }),
                ...(updateData.foilsFrontSide !== undefined && { frontFoils: updateData.foilsFrontSide }),
                ...(updateData.foilsFrontSideDetails !== undefined && { frontFoilsDetails: updateData.foilsFrontSideDetails }),
                ...(updateData.foilsBackSide !== undefined && { backFoils: updateData.foilsBackSide }),
                ...(updateData.foilsBackSideDetails !== undefined && { backFoilsDetails: updateData.foilsBackSideDetails }),
                ...(updateData.emboss !== undefined && { emboss: updateData.emboss }),
                ...(updateData.dieCut !== undefined && { dieCut: updateData.dieCut }),
                ...(updateData.pasting !== undefined && { pesting: updateData.pasting }),
                ...(updateData.binding !== undefined && { binding: updateData.binding }),
                ...(updateData.backToBackPesting !== undefined && { backToBackPesting: updateData.backToBackPesting }),
                ...(updateData.windowPesting !== undefined && { windowPesting: updateData.windowPesting }),
                ...(updateData.poNo !== undefined && { poNo: updateData.poNo }),
                ...(updateData.gsm !== undefined && { gsm: updateData.gsm }),
              };
            }
            return detail;
          });
        }
        if (updated) {
          await jc.save({ skipAudit: true });
        }
      }
    } catch (err) {
      logger.error('Error syncing SOB updates to JobCardGenerate:', err);
    }
  }
 
  /**
   * Soft delete SalesOrderBooking
   * Reverts related OrderReceived status to "pending"
   * @param {string} id - SOB ID
   * @param {string} userId - Deleting user's ID
   * @param {string} reason - Deletion reason
   * @returns {Promise<Object>}
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const sob = await SalesOrderBooking.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!sob) {
      throw ApiError.notFound('Sales Order Booking not found');
    }

    // A booking that already has its ArtWork cannot be deleted (the ArtWork, job sheets and job cards
    // would be left without a booking). Delete the ArtWork first.
    const artWork = await ArtWork.findOne({ salesOrderBookingId: id, status: { $ne: STATUS.DELETED } }).select('artWorkNo').lean();
    if (artWork) {
      throw ApiError.badRequest(`${sob.sobNo} has ArtWork ${artWork.artWorkNo}. Delete ${artWork.artWorkNo} first.`);
    }

    const deletedSob = await withTransaction(async (session) => {
      // Soft delete the SOB (once)
      const query = SalesOrderBooking.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED } },
        {
          status: STATUS.DELETED,
          cancelReason: reason,
          updatedBy: userId,
        },
        { new: true, session, context: { reason, userId } }
      );
      query._context = { reason, userId };
      const deleted = await query;
      if (!deleted) throw ApiError.notFound('Sales Order Booking not found');

      // Revert related OrderReceived status to "pending"
      if (sob.orderReceivedId) {
        await OrderReceived.updateOne(
          { _id: sob.orderReceivedId },
          { $set: { orderReceivedStatus: 'pending', updatedBy: userId } },
          { session, skipAudit: true }
        );
      }
      return deleted;
    });

    if (sob.orderReceivedId) {
      logger.info('OrderReceived status reverted to pending', {
        orderReceivedId: sob.orderReceivedId,
        reason: 'SalesOrderBooking deleted',
      });
    }
 
    logger.info('SalesOrderBooking deleted', {
      id: deletedSob._id,
      sobNo: deletedSob.sobNo,
      orderReceivedId: sob.orderReceivedId,
      userId,
      reason,
    });
 
    // Note: Audit logging handled automatically by auditPlugin
 
    return deletedSob;
  }

  /**
   * Resolve historical product rate in effect on a given order date from Product AuditLog.
   * @param {string|ObjectId} productId - Product ObjectId
   * @param {Date|string} orderDate - Order date to resolve rate for
   * @returns {Promise<number|null>}
   */
  async resolveHistoricalRate(productId, orderDate) {
    if (!productId) return null;
    try {
      const { AuditLog } = require('../../../core/models');

      const parseDateSafely = (dateInput) => {
        if (!dateInput) return new Date();
        if (dateInput instanceof Date && !isNaN(dateInput.getTime())) return dateInput;
        if (typeof dateInput === 'string') {
          const trimmed = dateInput.trim();
          const ddmmyyyy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
          if (ddmmyyyy) {
            const [, day, month, year] = ddmmyyyy;
            return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
          }
        }
        const d = new Date(dateInput);
        return isNaN(d.getTime()) ? new Date() : d;
      };

      const targetDate = parseDateSafely(orderDate);

      // Find all AuditLogs for this product where rate was changed
      const logs = await AuditLog.find({
        moduleName: 'Product',
        documentId: productId,
        action: 'UPDATE',
        changedFields: 'rate'
      }).sort({ createdAt: 1 }).lean();

      if (!logs || logs.length === 0) {
        const prod = await Product.findById(productId).select('rate').lean();
        return (prod && prod.rate !== undefined && prod.rate !== null && prod.rate !== '' && !isNaN(Number(prod.rate)))
          ? Number(prod.rate)
          : null;
      }

      // Check each rate change in chronological order
      // Find the first change whose effective date (or createdAt) is after targetDate
      for (const log of logs) {
        const effDate = log.newData?.rateEffectiveDate
          ? parseDateSafely(log.newData.rateEffectiveDate)
          : parseDateSafely(log.createdAt);

        if (effDate > targetDate) {
          // The rate in effect before this change was previousData.rate
          if (log.previousData?.rate !== undefined && log.previousData?.rate !== null && log.previousData?.rate !== '' && !isNaN(Number(log.previousData.rate))) {
            return Number(log.previousData.rate);
          }
        }
      }

      // If targetDate is after all recorded changes, the current product rate applies
      const prod = await Product.findById(productId).select('rate').lean();
      return (prod && prod.rate !== undefined && prod.rate !== null && prod.rate !== '' && !isNaN(Number(prod.rate)))
        ? Number(prod.rate)
        : null;
    } catch (err) {
      logger.error('Error resolving historical rate for SOB:', err);
      return null;
    }
  }

  /**
   * Get SOB by ID with historical rate resolution for legacy orders without stored rate.
   * @param {string} id - Document ID
   * @param {Object} options - Query options
   * @returns {Promise<Document>}
   */
  async getById(id, options = {}) {
    const sob = await super.getById(id, options);
    if (!sob) return sob;

    // Resolve rate for legacy/unpopulated records
    if (sob.rate === undefined || sob.rate === null || sob.rate === '' || isNaN(Number(sob.rate))) {
      let resolvedRate = null;
      if (sob.orderReceivedId && typeof sob.orderReceivedId === 'object' && sob.orderReceivedId.rate !== undefined && sob.orderReceivedId.rate !== null && sob.orderReceivedId.rate !== '' && !isNaN(Number(sob.orderReceivedId.rate))) {
        resolvedRate = Number(sob.orderReceivedId.rate);
      } else if (sob.product) {
        const prodId = sob.product?._id || sob.product;
        const orderDate = sob.date || sob.createdAt || new Date();
        resolvedRate = await this.resolveHistoricalRate(prodId, orderDate);
      }

      if (resolvedRate !== null && !isNaN(resolvedRate)) {
        sob.rate = resolvedRate;
        await SalesOrderBooking.updateOne({ _id: sob._id }, { $set: { rate: resolvedRate } }).catch((err) => {
          logger.warn('Failed to backfill resolved historical rate to SOB:', err.message);
        });
      }
    }

    return sob;
  }
 
  /**
   * Find SOB by order received ID
   * @param {string} orderReceivedId - OrderReceived ObjectId
   * @returns {Promise<Object>}
   */
  async findByOrderReceivedId(orderReceivedId) {
    return SalesOrderBooking.findOne({
      orderReceivedId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }
 
  /**
   * Find SOBs by client
   * @param {string} clientId - Client ObjectId
   * @returns {Promise<Array>}
   */
  async findByClient(clientId) {
    return SalesOrderBooking.find({
      client: clientId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }
 
  /**
   * Find SOBs by status
   * @param {string} sobStatus - SOB status (pending, complete)
   * @returns {Promise<Array>}
   */
  async findByStatus(sobStatus) {
    return SalesOrderBooking.find({
      salesOrderBookingStatus: sobStatus,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }
 
  /**
   * Get pending SOBs count
   * @returns {Promise<number>}
   */
  async getPendingCount() {
    return SalesOrderBooking.countDocuments({
      salesOrderBookingStatus: 'pending',
      status: { $ne: STATUS.DELETED },
    });
  }
 
  /**
   * Get SOB with full details including related records
   * @param {string} id - SOB ID
   * @returns {Promise<Object>}
   */
  async getWithRelated(id) {
    const sob = await SalesOrderBooking.findById(id)
      .populate(this.options.defaultPopulate);
 
    if (!sob) {
      throw ApiError.notFound('Sales Order Booking not found');
    }
 
    // Get related ArtWork if exists
    const artWork = await ArtWork.findOne({
      salesOrderBookingId: id,
      status: { $ne: STATUS.DELETED },
    });
 
    return {
      salesOrderBooking: sob,
      artWork,
    };
  }
 
  /**
   * Sync Product variant from SOB → Master Product List.
   *
   * Logic:
   *  - Get productName from the selected product record
   *  - Compare records using Product Name + Size + Category combination
   *  - Case 1: Same Size + Same Category -> Reuse existing product entry, update size spacing.
   *  - Case 2: Different Size or Category (or new product name) -> Create a separate new master product entry.
   *
   * Fails silently so it never blocks the SOB save.
   * @private
   */
  async _syncProductVariant(sobData, userId) {
    try {
      if (!sobData.product) return null;
 
      const sourceProduct = await Product.findById(sobData.product);
      if (!sourceProduct || !sourceProduct.productName) return null;
 
      const productName = sourceProduct.productName;
      const size       = sobData.sizeInMm ? String(sobData.sizeInMm).trim() : null;
      const category   = sobData.category  ? String(sobData.category)        : null;
 
      // Helper to normalize sizes for comparison (removes all whitespaces and lowercases)
      const normSize = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
 
      // Find all products with the same name (case-insensitive exact match)
      const existingProducts = await Product.find({
        productName: { $regex: new RegExp('^' + productName.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&') + '$', 'i') },
        status: STATUS.ACTIVE
      });
 
      // Find if one of these existing products matches the exact same Category
      let match = existingProducts.find(p =>
        String(p.category || '') === String(category || '')
      );
 
      // If no exact category match, check if there's an empty shell product (created by frontend CreatableSelect)
      if (!match) {
        match = existingProducts.find(p => !p.category);
      }
 
      if (match) {
        // Case 1: Same Category OR Empty Shell -> Reuse existing product entry.
        // Only fill empty fields for shell products - DO NOT overwrite master product values!
        let needsSave = false;
        if (!match.size && size) {
          match.size = size;
          needsSave = true;
        }
        if (!match.category && category) {
          match.category = category;
          needsSave = true;
        }

        if (sobData.rate !== undefined && sobData.rate !== null && sobData.rate !== "" && !isNaN(Number(sobData.rate)) && Number(sobData.rate) > 0) {
          const parsedRate = Number(sobData.rate);
          const oldMatchRate = (match.rate !== null && match.rate !== undefined && match.rate !== '' && !isNaN(Number(match.rate))) ? Number(match.rate) : null;
          const isMasterRateEmpty = (oldMatchRate === null || oldMatchRate === 0);
          if (isMasterRateEmpty) {
            match.rate = parsedRate;
            needsSave = true;
          }
        }
        if (sobData.gsm !== undefined && sobData.gsm !== null && sobData.gsm !== "" && !isNaN(Number(sobData.gsm)) && Number(sobData.gsm) > 0) {
          const parsedGsm = Number(sobData.gsm);
          const oldMatchGsm = (match.gsm !== null && match.gsm !== undefined && match.gsm !== '' && !isNaN(Number(match.gsm))) ? Number(match.gsm) : null;
          const isMasterGsmEmpty = (oldMatchGsm === null || oldMatchGsm === 0);
          if (isMasterGsmEmpty) {
            match.gsm = parsedGsm;
            needsSave = true;
          }
        }
        if (needsSave) {
          match.updatedBy = userId;
          match.skipAudit = true;
          await match.save();
          logger.info('SOB→Product: filled empty shell product variant', {
            productId: match._id, productName, size, category, rate: match.rate, gsm: match.gsm, source: 'Sales Order Booking', ref: sobData.sobNo
          });
        }
        return match._id;
      }

      // Case 2: Different Size or Different Category (or new product name)
      // Create a separate new master product entry for this variant!
      const newProduct = new Product({
        productName,
        size:     size     || undefined,
        category: category || undefined,
        rate:     (sobData.rate !== undefined && sobData.rate !== null && sobData.rate !== '' && Number(sobData.rate) > 0) ? Number(sobData.rate) : undefined,
        rateChangeReason: sobData.rateChangeReason || undefined,
        gsm:      (sobData.gsm !== undefined && sobData.gsm !== null && sobData.gsm !== '' && Number(sobData.gsm) > 0) ? Number(sobData.gsm) : undefined,
        gsmChangeReason: sobData.gsmChangeReason || undefined,
        status:   STATUS.ACTIVE,
        createdBy: userId,
        updatedBy: userId,
      });
      newProduct.skipAudit = true; // <-- Prevent secondary audit log
      await newProduct.save();
 
      logger.info('SOB→Product: created new product variant', {
        productId: newProduct._id, productName, size, category, userId,
      });
 
      return newProduct._id;
    } catch (err) {
      // Never block SOB save due to sync errors
      logger.error('SOB→Product sync error (non-blocking)', { error: err.message });
      return null;
    }
  }
 

  /**
   * Update Quantity of SalesOrderBooking and cascade updates to OrderReceived, ArtWork, and JobSheetPreparation
   * @param {string} id - SOB ID
   * @param {Object} payload - { newQuantity, batches, reason, remark }
   * @param {string} userId - SuperAdmin User ID
   * @returns {Promise<Object>}
   */
  async updateQuantity(id, payload, userId = null) {
    const { newQuantity, batches: newBatchesPayload, reason, remark } = payload;

    const parsedNewQty = Number(newQuantity);
    if (isNaN(parsedNewQty) || parsedNewQty <= 0) {
      throw ApiError.badRequest('Valid positive new quantity is required');
    }

    const sob = await SalesOrderBooking.findById(id);
    if (!sob) {
      throw ApiError.notFound('Sales Order Booking not found');
    }

    const previousQuantity = sob.totalQuantity || 0;

    // Get user details for logging
    let updatedByName = "SuperAdmin";
    if (userId) {
      try {
        const User = require('../../../core/models').User;
        const userDoc = await User.findById(userId);
        if (userDoc) {
          updatedByName = userDoc.name || userDoc.username || userDoc.email || "SuperAdmin";
        }
      } catch (err) {
        logger.warn('Failed to fetch user name for quantity log', err);
      }
    }

    // Helper for date parsing
    const parseFlexibleDate = (val) => {
      if (!val) return null;
      if (val instanceof Date) return val;
      if (typeof val === 'string' && /^\d{2}\/\d{4}$/.test(val.trim())) {
        const [m, y] = val.trim().split('/').map(Number);
        return new Date(Date.UTC(y, m - 1, 1));
      }
      const d = new Date(val);
      return isNaN(d.getTime()) ? null : d;
    };

    // Build batch breakdown log if batches exist
    const batchBreakdown = [];
    let updatedBatches = sob.batches ? [...sob.batches.map(b => b.toObject ? b.toObject() : b)] : [];

    if (Array.isArray(newBatchesPayload) && newBatchesPayload.length > 0) {
      // Track removed batches
      (sob.batches || []).forEach((existingBatch, eIdx) => {
        const stillExists = newBatchesPayload.some((b, bIdx) =>
          (b._id && existingBatch._id && String(b._id) === String(existingBatch._id)) ||
          (b.batchName && existingBatch.batchName && b.batchName.trim() !== '' && b.batchName.trim() === existingBatch.batchName.trim()) ||
          (eIdx === bIdx)
        );
        if (!stillExists) {
          batchBreakdown.push({
            batchId: String(existingBatch._id || existingBatch.batchName || ''),
            batchName: existingBatch.batchName || '',
            previousQty: existingBatch.qty || 0,
            newQty: 0,
            action: 'removed'
          });
        }
      });

      updatedBatches = newBatchesPayload.map((bPayload, idx) => {
        const existingBatch = (sob.batches || []).find((e, eIdx) =>
          (e._id && bPayload._id && String(e._id) === String(bPayload._id)) ||
          (e.batchName && bPayload.batchName && bPayload.batchName.trim() !== '' && e.batchName.trim() === bPayload.batchName.trim()) ||
          (eIdx === idx)
        );
        const prevQty = existingBatch ? (existingBatch.qty || 0) : 0;
        const nextQty = Number(bPayload.qty || 0);

        const mfgDate = parseFlexibleDate(bPayload.mfgDate) || (existingBatch ? existingBatch.mfgDate : null);
        const expDate = parseFlexibleDate(bPayload.expDate) || (existingBatch ? existingBatch.expDate : null);

        const resolvedBatchName = bPayload.batchName !== undefined && bPayload.batchName !== null
          ? bPayload.batchName
          : (existingBatch ? (existingBatch.batchName ?? '') : '');

        batchBreakdown.push({
          batchId: String(bPayload._id || existingBatch?._id || resolvedBatchName || ''),
          batchName: resolvedBatchName,
          previousQty: prevQty,
          newQty: nextQty,
          action: !existingBatch ? 'added' : (prevQty !== nextQty ? 'updated' : 'unchanged')
        });

        return {
          ...(existingBatch ? (existingBatch.toObject ? existingBatch.toObject() : existingBatch) : {}),
          batchName: resolvedBatchName,
          qty: nextQty,
          mfgDate: mfgDate || undefined,
          expDate: expDate || undefined
        };
      });
    } else if (updatedBatches.length === 1) {
      // Single batch: update batch qty to match new totalQuantity
      const prevQty = updatedBatches[0].qty || 0;
      updatedBatches[0].qty = parsedNewQty;
      batchBreakdown.push({
        batchId: String(updatedBatches[0]._id || updatedBatches[0].batchName || ''),
        batchName: updatedBatches[0].batchName !== undefined && updatedBatches[0].batchName !== null ? updatedBatches[0].batchName : '',
        previousQty: prevQty,
        newQty: parsedNewQty
      });
    }

    const logEntry = {
      previousQuantity,
      newQuantity: parsedNewQty,
      batchBreakdown,
      reason: reason || 'SuperAdmin Quantity Update',
      remark: remark || '',
      updatedBy: userId,
      updatedByName,
      updatedAt: new Date()
    };

    // 1. Update SOB
    sob.totalQuantity = parsedNewQty;
    sob.batches = updatedBatches;
    if (updatedBatches.length > 0) {
      sob.noOfBatches = updatedBatches.length;
      sob.isBatchRequired = "yes";
    }
    if (!sob.quantityLogs) sob.quantityLogs = [];
    sob.quantityLogs.push(logEntry);
    sob.updatedBy = userId;

    await sob.save();

    // 2. Cascade update to OrderReceived
    if (sob.orderReceivedId) {
      try {
        const orderReceivedDoc = await OrderReceived.findById(sob.orderReceivedId);
        if (orderReceivedDoc) {
          orderReceivedDoc.totalQuantity = parsedNewQty;

          if (updatedBatches && updatedBatches.length > 0) {
            orderReceivedDoc.batches = updatedBatches.map(b => ({
              batchName: b.batchName,
              qty: Number(b.qty),
              mfgDate: b.mfgDate,
              expDate: b.expDate
            }));
            orderReceivedDoc.noOfBatches = updatedBatches.length;
            orderReceivedDoc.isBatchRequired = "true";
          }

          orderReceivedDoc.updatedBy = userId;
          await orderReceivedDoc.save();
          logger.info('OrderReceived totalQuantity & batches updated via SOB updateQuantity', {
            orderReceivedId: sob.orderReceivedId,
            newQuantity: parsedNewQty
          });
        }
      } catch (err) {
        logger.error('Failed to sync totalQuantity & batches to OrderReceived', err);
      }
    }

    // 3. Cascade update to ArtWork
    try {
      // This SOB's own ArtWork: by the SOB's id, then its number; by artwork number only an old ArtWork linked to no
      // SOB. One findOne over all three returned another order's ArtWork on a repeat order (same artwork number).
      const notDeleted = { status: { $ne: STATUS.DELETED } };
      const artworkDoc = await ArtWork.findOne({ salesOrderBookingId: sob._id, ...notDeleted })
        || await ArtWork.findOne({ sobNo: sob.sobNo, ...notDeleted })
        || (sob.artWorkNumber
          ? await ArtWork.findOne({ artWorkNumber: sob.artWorkNumber, salesOrderBookingId: null, sobNo: { $in: [null, ''] }, ...notDeleted })
          : null);
      if (artworkDoc) {
        artworkDoc.totalQuantity = parsedNewQty;
        if (updatedBatches.length > 0) {
          artworkDoc.batches = updatedBatches.map(b => ({
            batchName: b.batchName,
            qty: Number(b.qty),
            mfgDate: b.mfgDate,
            expDate: b.expDate
          }));
        }
        artworkDoc.updatedBy = userId;
        await artworkDoc.save();
        logger.info('ArtWork updated via SOB updateQuantity', {
          artWorkId: artworkDoc._id,
          newQuantity: parsedNewQty
        });
      }
    } catch (err) {
      logger.error('Failed to sync quantity to ArtWork', err);
    }

    // 4. Cascade update to JobSheetPreparation
    try {
      const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
      const jobSheets = await JobSheetPreparation.find({
        status: { $ne: 2 },
        $or: [
          { sobNo: sob.sobNo },
          { 'artWorkDetails.sobNo': sob.sobNo }
        ]
      });

      for (const js of jobSheets) {
        let isModified = false;
        const sheetsBefore = jobSheetSheets(js.artWorkDetails);
        if (js.artWorkDetails && Array.isArray(js.artWorkDetails)) {
          js.artWorkDetails.forEach(detail => {
            if (detail.sobNo === sob.sobNo) {
              const prevDetailOrderQty = detail.orderQuantity || previousQuantity;
              detail.orderQuantity = parsedNewQty;

              const isComplete = String(js.jobSheetStatus || "").toLowerCase() === "complete" ||
                                 String(js.status || "").toLowerCase() === "complete" ||
                                 String(js.status) === "1";
              const isDetailPlanned = isComplete || (Number(detail.productionQty) > 0 && detail.productionQty !== prevDetailOrderQty);

              if (!isDetailPlanned && (!detail.productionQty || detail.productionQty === prevDetailOrderQty)) {
                detail.productionQty = parsedNewQty;
              }
              detail.pendingQty = (detail.productionQty || 0) - parsedNewQty;

              if (updatedBatches.length > 0 && Array.isArray(detail.artWorkBatches)) {
                const newJsBatches = updatedBatches.map((b, idx) => {
                  const existingJsBatch = detail.artWorkBatches.find(jsB =>
                    (jsB.batchId && b._id && String(jsB.batchId) === String(b._id)) ||
                    (jsB.batchName && b.batchName && jsB.batchName.trim() === b.batchName.trim())
                  ) || detail.artWorkBatches[idx];

                  const nextQ = Number(b.qty);
                  if (existingJsBatch) {
                    const prevBatchOrderQty = existingJsBatch.orderQty || 0;
                    const isBatchPlanned = isComplete || (Number(existingJsBatch.productionQty) > 0 && existingJsBatch.productionQty !== prevBatchOrderQty);
                    const prodQ = isBatchPlanned ? existingJsBatch.productionQty : nextQ;
                    return {
                      ...(existingJsBatch.toObject ? existingJsBatch.toObject() : existingJsBatch),
                      batchName: b.batchName,
                      orderQty: nextQ,
                      productionQty: prodQ,
                      pendingQty: (prodQ || 0) - nextQ,
                      mfgDate: b.mfgDate,
                      expDate: b.expDate
                    };
                  } else {
                    const prodQ = isComplete ? 0 : nextQ;
                    return {
                      batchName: b.batchName,
                      batchId: b._id || null,
                      orderQty: nextQ,
                      productionQty: prodQ,
                      pendingQty: (prodQ || 0) - nextQ,
                      completedProductionQty: 0,
                      mfgDate: b.mfgDate,
                      expDate: b.expDate
                    };
                  }
                });
                detail.artWorkBatches = newJsBatches;
              }

              isModified = true;
            }
          });
        }
        // The Job Sheet Quantity is a number of SHEETS (production ÷ UPS), never the carton count: it follows only when
        // a row's production changed above. A planned sheet keeps its production, and its pendingQty shows what is
        // still to plan. (2026-10-29, problem 1: the new carton count was written here, so a Job Card made from the
        // sheet and its MR asked for 16,000 sheets of paper for 16,000 cartons at 6 UPS)
        const sheetsAfter = jobSheetSheets(js.artWorkDetails);
        if (js.jobSheetQuantity && sheetsAfter && sheetsAfter !== sheetsBefore) {
          js.jobSheetQuantity = String(sheetsAfter);
          isModified = true;
        }

        if (isModified) {
          js.updatedBy = userId;
          await js.save();
          logger.info('JobSheetPreparation updated via SOB updateQuantity', {
            jobSheetId: js._id,
            newQuantity: parsedNewQty,
            jobSheetQuantity: js.jobSheetQuantity
          });
        }
      }
    } catch (err) {
      logger.error('Failed to sync quantity to JobSheetPreparation', err);
    }

    return sob;
  }
}

module.exports = new SalesOrderBookingService();