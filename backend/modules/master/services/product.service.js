//product.service.js//

const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const Product = require('../models').Product;
const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
const mongoose = require('mongoose');
const logger = require('../../../core/utils/logger');
const ApiError = require('../../../core/utils/ApiError');
const Counter = require('../../../core/models/counter.model');

const categoryService = require('./category.service');

const getCategorySuffix = (categoryDoc) => {
  if (!categoryDoc) return '';
  let code = categoryDoc.code;
  if (!code && categoryDoc.name) {
    code = categoryService.generateCategoryCode(categoryDoc.name);
  } else if (!code && typeof categoryDoc === 'string') {
    code = categoryService.generateCategoryCode(categoryDoc);
  }
  if (!code) return '';
  return String(code).replace(/^PARC[\s-]+/i, '').trim().toUpperCase();
};

const getISTDateString = (date = new Date()) => {
  try {
    const d = new Date(date);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(isNaN(d.getTime()) ? new Date() : d);
  } catch (e) {
    return '';
  }
};

const getStartOfDayIST = (dateInput = new Date()) => {
  const d = new Date(dateInput);
  const validDate = isNaN(d.getTime()) ? new Date() : d;
  const istDateStr = getISTDateString(validDate);
  const [year, month, day] = istDateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, -5, -30, 0));
};

const ALLOWED_RATE_REASONS = ['Price Hike', 'GSM Change', 'Paper Change', 'Process Change', 'Other'];
const ALLOWED_GSM_REASONS = ['Client Request', 'Other'];

const buildEffectiveDateCondition = (effectiveDate) => {
  const startOfDay = getStartOfDayIST(effectiveDate || new Date());
  return {
    $or: [
      { date: { $gte: startOfDay } },
      { date: null, createdAt: { $gte: startOfDay } },
      { date: '', createdAt: { $gte: startOfDay } },
      { date: { $exists: false }, createdAt: { $gte: startOfDay } }
    ]
  };
};

const validateRateReason = (reasonStr) => {
  if (!reasonStr || typeof reasonStr !== 'string' || !reasonStr.trim()) {
    return 'Reason for Rate Change is required.';
  }
  const parts = reasonStr.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    return 'At least one reason for Rate Change must be selected.';
  }
  for (const p of parts) {
    if (p.startsWith('Other:')) {
      const otherText = p.replace(/^Other:\s*/i, '').trim();
      if (!otherText) {
        return 'Other reason description is required.';
      }
    } else if (p === 'Other') {
      return 'Other reason description is required.';
    } else if (!ALLOWED_RATE_REASONS.includes(p)) {
      return `Invalid reason: "${p}". Allowed reasons are: ${ALLOWED_RATE_REASONS.join(', ')}.`;
    }
  }
  return null;
};

const validateGsmReason = (reasonStr) => {
  if (!reasonStr || typeof reasonStr !== 'string' || !reasonStr.trim()) {
    return 'Reason for GSM Change is required.';
  }
  const trimmed = reasonStr.trim();
  if (trimmed.startsWith('Other:')) {
    const otherText = trimmed.replace(/^Other:\s*/i, '').trim();
    if (!otherText) {
      return 'Other reason description is required.';
    }
    return null;
  }
  if (trimmed === 'Other') {
    return 'Other reason description is required.';
  }
  if (!ALLOWED_GSM_REASONS.includes(trimmed)) {
    return `Invalid GSM reason: "${trimmed}". Allowed reasons are: ${ALLOWED_GSM_REASONS.join(', ')}.`;
  }
  return null;
};

/**
 * Product Service
 * Handles all product-related business logic
 */
class ProductService extends BaseService {
  constructor() {
    super(Product, 'Product', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['productName', 'artWork'],
      // Dropdown rows also carry what the Order Received / SOB forms read from the chosen product
      // (code, category, client, gsm, rate); category / client stay ids there
      dropdownSelect: '_id productCode productName category client gsm size rate status',
      dropdownSort: { productName: 1 },
      defaultPopulate: ['category', 'client', 'createdBy'],
      softDelete: true,
    });
    this._backfillDone = false;
  }

  async backfillProductClients() {
    try {
      const OrderReceived = require('../../order/models').OrderReceived;
      const unmappedProducts = await this.model.find({ client: null, status: { $ne: 2 } }).select('_id').lean();
      if (!unmappedProducts.length) return;

      for (const prod of unmappedProducts) {
        const order = await OrderReceived.findOne({
          $or: [{ product: prod._id }, { products: prod._id }],
          client: { $ne: null },
          status: { $ne: 2 }
        }).sort({ createdAt: -1 }).select('client').lean();

        if (order && order.client) {
          await this.model.updateOne({ _id: prod._id }, { $set: { client: order.client } });
        }
      }
    } catch (err) {
      logger.error('Error in backfillProductClients:', err);
    }
  }

  async backfillProductGsm() {
    try {
      const OrderReceived = require('../../order/models').OrderReceived;
      const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
      const unmappedProducts = await this.model.find({
        $or: [{ gsm: { $exists: false } }, { gsm: null }],
        status: { $ne: 2 }
      }).select('_id').lean();
      if (!unmappedProducts.length) return;

      for (const prod of unmappedProducts) {
        const order = await OrderReceived.findOne({
          $or: [{ product: prod._id }, { products: prod._id }],
          gsm: { $ne: null },
          status: { $ne: 2 }
        }).sort({ createdAt: -1 }).select('gsm').lean();

        if (order && order.gsm) {
          await this.model.updateOne({ _id: prod._id }, { $set: { gsm: order.gsm } });
        } else {
          const sob = await SalesOrderBooking.findOne({
            $or: [{ product: prod._id }, { products: prod._id }],
            gsm: { $ne: null },
            salesOrderBookingStatus: { $ne: 'deleted' }
          }).sort({ createdAt: -1 }).select('gsm').lean();

          if (sob && sob.gsm) {
            await this.model.updateOne({ _id: prod._id }, { $set: { gsm: sob.gsm } });
          }
        }
      }
    } catch (err) {
      logger.error('Error in backfillProductGsm:', err);
    }
  }

  async backfillProductRate() {
    try {
      const OrderReceived = require('../../order/models').OrderReceived;
      const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
      const unmappedProducts = await this.model.find({
        $or: [{ rate: { $exists: false } }, { rate: null }, { rate: 0 }],
        status: { $ne: 2 }
      }).select('_id').lean();
      if (!unmappedProducts.length) return;

      for (const prod of unmappedProducts) {
        const sob = await SalesOrderBooking.findOne({
          $or: [{ product: prod._id }, { products: prod._id }],
          rate: { $ne: null, $gt: 0 },
          salesOrderBookingStatus: { $ne: 'deleted' }
        }).sort({ createdAt: -1 }).select('rate').lean();

        if (sob && sob.rate !== undefined && sob.rate !== null && sob.rate > 0) {
          await this.model.updateOne({ _id: prod._id }, { $set: { rate: sob.rate } });
        } else {
          const order = await OrderReceived.findOne({
            $or: [{ product: prod._id }, { products: prod._id }],
            rate: { $ne: null, $gt: 0 },
            status: { $ne: 2 }
          }).sort({ createdAt: -1 }).select('rate').lean();

          if (order && order.rate !== undefined && order.rate !== null && order.rate > 0) {
            await this.model.updateOne({ _id: prod._id }, { $set: { rate: order.rate } });
          }
        }
      }
    } catch (err) {
      logger.error('Error in backfillProductRate:', err);
    }
  }

  async getAll(query = {}, options = {}) {
    if (!this._backfillDone) {
      this._backfillDone = true;
      // Run backfills in background without blocking API response
      Promise.all([
        this.backfillProductClients(),
        this.backfillProductGsm(),
        this.backfillProductRate(),
      ]).catch((err) => logger.error("Error in background product backfills:", err));
    }
    return super.getAll(query, options);
  }

  async generateNextProductCode(categoryId = null) {
    let expectedSuffix = '';
    if (categoryId) {
      const Category = require('../models').Category;
      const categoryDoc = await Category.findById(categoryId);
      if (categoryDoc) {
        expectedSuffix = getCategorySuffix(categoryDoc);
      }
    }

    const lastDocs = await this.model.find({ status: { $ne: 2 }, productCode: /^P(?:O)?\d{5}/i })
      .select('productCode')
      .lean();
    let maxSeq = 0;
    for (const doc of lastDocs) {
      const match = doc.productCode?.match(/^P(?:O)?(\d{5})/i);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    const nextSeq = maxSeq + 1;
    return `P${String(nextSeq).padStart(5, '0')}${expectedSuffix}`;
  }

  /**
   * Override create to check for duplicates
   */
  async create(data, userId = null) {
    if (!data.productCode || !String(data.productCode).trim()) {
      data.productCode = await this.generateNextProductCode(data.category);
    } else {
      let expectedSuffix = '';
      if (data.category) {
        const Category = require('../models').Category;
        const categoryDoc = await Category.findById(data.category);
        if (categoryDoc) {
          expectedSuffix = getCategorySuffix(categoryDoc);
        }
      }

      const codeFormat = expectedSuffix 
        ? new RegExp(`^P\\d{5}${expectedSuffix}$`, 'i') 
        : /^P\d{5}$/i;

      if (!codeFormat.test(String(data.productCode).trim())) {
        const msg = expectedSuffix 
          ? `Product ID must follow the format PXXXXX${expectedSuffix} (e.g. P00001${expectedSuffix}).`
          : `Product ID must follow the format PXXXXX (e.g. P00001).`;
        const error = ApiError.badRequest(msg);
        error.errorFields = [{ field: 'productCode', message: msg }];
        throw error;
      }

      const escapedCode = String(data.productCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ productCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, status: { $ne: 2 } });
      if (existingCode) {
        const error = ApiError.badRequest('This Product ID is already in use.');
        error.errorFields = [{ field: 'productCode', message: 'This Product ID is already in use.' }];
        throw error;
      }
    }

    if (data.productName && data.category) {
      // Escape regex special characters and trim to prevent duplicate bypass
      const escapedName = data.productName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const dupQuery = {
        productName: { $regex: new RegExp(`^${escapedName}$`, 'i') },
        category: data.category,
        status: { $ne: 2 } // Not deleted
      };
      if (data.client !== undefined) {
        dupQuery.client = data.client;
      }
      // Use regex for case-insensitive match on productName to be extra safe
      const existingProduct = await this.model.findOne(dupQuery);

      if (existingProduct) {
        const error = ApiError.badRequest('This product already exists in the selected category.\nPlease use a different product name or category.');
        error.errorFields = [{
          field: 'productName',
          message: 'This product already exists in the selected category.\nPlease use a different product name or category.'
        }];
        throw error;
      }
    }
    return super.create(data, userId);
  }

  /** Soft delete, refused while open documents still use this Product (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('Product', id);
    return super.delete(id, userId, reason);
  }

  /**
   * Find products by category
   * @param {string} categoryId - Category ID
   * @returns {Promise<Document[]>}
   */
  async findByCategory(categoryId) {
    return this.model.find({
      category: categoryId,
      status: { $ne: 2 },
    }).populate('category');
  }

  /**
   * Override update to sync changes to SalesOrderBooking when product is updated in Master
   */
  async update(id, data, userId = null, options = {}) {
    const current = await this.model.findById(id);

    if (data.productCode) {
      let expectedSuffix = '';
      const checkCategory = data.category !== undefined ? data.category : (current ? current.category : null);
      
      if (checkCategory) {
        const Category = require('../models').Category;
        const categoryDoc = await Category.findById(checkCategory);
        if (categoryDoc) {
          expectedSuffix = getCategorySuffix(categoryDoc);
        }
      }
      
      const codeFormat = expectedSuffix 
        ? new RegExp(`^P\\d{5}${expectedSuffix}$`, 'i') 
        : /^P\d{5}$/i;

      if (!codeFormat.test(String(data.productCode).trim())) {
        const msg = expectedSuffix 
          ? `Product ID must follow the format PXXXXX${expectedSuffix} (e.g. P00001${expectedSuffix}).`
          : `Product ID must follow the format PXXXXX (e.g. P00001).`;
        const error = ApiError.badRequest(msg);
        error.errorFields = [{ field: 'productCode', message: msg }];
        throw error;
      }
//hello
      const escapedCode = String(data.productCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ 
        _id: { $ne: new mongoose.Types.ObjectId(id) }, 
        productCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, 
        status: { $ne: 2 } 
      });
      if (existingCode) {
        const error = ApiError.badRequest('This Product ID is already in use.');
        error.errorFields = [{ field: 'productCode', message: 'This Product ID is already in use.' }];
        throw error;
      }
    }

    if (data.productName || data.category || data.client) {
      if (current) {
        const checkName = (data.productName !== undefined ? data.productName : current.productName) || '';
        const checkCategory = data.category !== undefined ? data.category : current.category;
        const checkClient = data.client !== undefined ? data.client : current.client;

        if (checkName && checkCategory) {
          const escapedName = checkName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const dupQuery = {
            _id: { $ne: new mongoose.Types.ObjectId(id) },
            productName: { $regex: new RegExp(`^${escapedName}$`, 'i') },
            category: checkCategory,
            status: { $ne: 2 } // Not deleted
          };
          if (checkClient !== undefined && checkClient !== null && checkClient !== '') {
            dupQuery.client = checkClient;
          }
          const existingProduct = await this.model.findOne(dupQuery);

          if (existingProduct) {
            const error = ApiError.badRequest('This product already exists in the selected category.\nPlease use a different product name or category.');
            error.errorFields = [{
              field: 'productName',
              message: 'This product already exists in the selected category.\nPlease use a different product name or category.'
            }];
            throw error;
          }
        }
      }
    }

    // Detect actual Rate / GSM changes with numerical normalization
    const oldRate = (current.rate !== null && current.rate !== undefined && current.rate !== '' && !isNaN(Number(current.rate))) ? Number(current.rate) : null;
    const newRate = (data.rate !== undefined && data.rate !== null && data.rate !== '' && !isNaN(Number(data.rate))) ? Number(data.rate) : null;
    const hasOldRate = oldRate !== null && oldRate > 0;
    const hasNewRate = newRate !== null && newRate > 0;
    const rateChanged = hasOldRate && hasNewRate && (oldRate !== newRate);

    const oldGsm = (current.gsm !== null && current.gsm !== undefined && current.gsm !== '' && !isNaN(Number(current.gsm))) ? Number(current.gsm) : null;
    const newGsm = (data.gsm !== undefined && data.gsm !== null && data.gsm !== '' && !isNaN(Number(data.gsm))) ? Number(data.gsm) : null;
    const hasOldGsm = oldGsm !== null && oldGsm > 0;
    const hasNewGsm = newGsm !== null && newGsm > 0;
    const gsmChanged = hasOldGsm && hasNewGsm && (oldGsm !== newGsm);

    if (!options?.skipReasonValidation) {
      const todayIST = getISTDateString(new Date());

      if (rateChanged) {
        const rateReasonErr = validateRateReason(data.rateChangeReason);
        if (rateReasonErr) {
          const err = ApiError.badRequest(rateReasonErr);
          err.errorFields = [{ field: 'rateChangeReason', message: rateReasonErr }];
          throw err;
        }
        if (!data.rateEffectiveDate) {
          data.rateEffectiveDate = todayIST;
        }
        const effRateDateStr = getISTDateString(data.rateEffectiveDate);
        if (effRateDateStr !== todayIST) {
          const err = ApiError.badRequest('Effective Date must be today (IST).');
          err.errorFields = [{ field: 'rateEffectiveDate', message: 'Effective Date must be today (IST).' }];
          throw err;
        }
      }

      if (gsmChanged) {
        const gsmReasonErr = validateGsmReason(data.gsmChangeReason);
        if (gsmReasonErr) {
          const err = ApiError.badRequest(gsmReasonErr);
          err.errorFields = [{ field: 'gsmChangeReason', message: gsmReasonErr }];
          throw err;
        }
        if (!data.gsmEffectiveDate) {
          data.gsmEffectiveDate = todayIST;
        }
        const effGsmDateStr = getISTDateString(data.gsmEffectiveDate);
        if (effGsmDateStr !== todayIST) {
          const err = ApiError.badRequest('Effective Date must be today (IST).');
          err.errorFields = [{ field: 'gsmEffectiveDate', message: 'Effective Date must be today (IST).' }];
          throw err;
        }
      }
    }

    if (rateChanged) {
      data.rateChangeSource = "Product Master";
      data.rateChangeRef = null;
    }

    if (gsmChanged) {
      data.gsmChangeSource = "Product Master";
      data.gsmChangeRef = null;
    }

    // If rate did not change, remove rate reason, effective date, source & ref from payload
    if (!rateChanged) {
      delete data.rateChangeReason;
      delete data.rateEffectiveDate;
      delete data.rateChangeSource;
      delete data.rateChangeRef;
    }

    // If gsm did not change, remove gsm reason, effective date, source & ref from payload
    if (!gsmChanged) {
      delete data.gsmChangeReason;
      delete data.gsmEffectiveDate;
      delete data.gsmChangeSource;
      delete data.gsmChangeRef;
    }

    const updatedProduct = await super.update(id, data, userId);

    if (updatedProduct) {
      await this.cascadeProductChanges(id, {
        rateChanged,
        newRate,
        oldRate,
        rateEffectiveDate: data.rateEffectiveDate,
        rateChangeReason: data.rateChangeReason,
        gsmChanged,
        newGsm,
        oldGsm,
        gsmEffectiveDate: data.gsmEffectiveDate,
        gsmChangeReason: data.gsmChangeReason,
        size: data.size,
      });
    }

    return updatedProduct;
  }

  /**
   * Cascade Rate and GSM changes downstream across OrderReceived, SalesOrderBooking, ArtWork, JobSheetPreparation, JobCardGenerate.
   * Scoped strictly to records dated on or after the Effective Date.
   * Reused by Product Master update, Order Received sync, and Sales Order Booking sync.
   */
  async cascadeProductChanges(productObjectIdInput, {
    rateChanged = false,
    newRate = null,
    oldRate = null,
    rateEffectiveDate = null,
    rateChangeReason = null,
    gsmChanged = false,
    newGsm = null,
    oldGsm = null,
    gsmEffectiveDate = null,
    gsmChangeReason = null,
    size = undefined,
  } = {}) {
    const productObjectId = new mongoose.Types.ObjectId(productObjectIdInput);

    const OrderReceived = require('../../order/models').OrderReceived;
    const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
    const ArtWork = require('../../production/models').ArtWork;
    const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
    const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;

    const syncTasks = [];

    // 1. GSM Sync across OrderReceived, SOB, ArtWork, JobSheetPreparation, JobCardGenerate (Dated on or after Effective Date)
    if (gsmChanged && newGsm !== null && !isNaN(newGsm)) {
      const gsmDateCondition = buildEffectiveDateCondition(gsmEffectiveDate || new Date());

      // Update qualifying OrderReceived records
      syncTasks.push(
        OrderReceived.updateMany(
          {
            $and: [
              { $or: [{ product: productObjectId }, { products: productObjectId }] },
              { status: { $ne: 2 } },
              gsmDateCondition
            ]
          },
          {
            $set: {
              gsm: newGsm,
              gsmChangeReason: gsmChangeReason || null,
              gsmEffectiveDate: gsmEffectiveDate || new Date(),
            }
          }
        ).catch((err) => logger.error('Error syncing GSM to OrderReceived:', err))
      );

      // Find qualifying SOBs so ArtWork / JobSheet / JobCard only sync for those qualifying SOBs
      try {
        const qualifyingSobs = await SalesOrderBooking.find({
          $and: [
            { $or: [{ product: productObjectId }, { products: productObjectId }] },
            { status: { $ne: 2 } },
            gsmDateCondition
          ]
        }).select('_id sobNo').lean();

        const qualifyingSobIds = (qualifyingSobs || []).map((s) => s._id);
        const qualifyingSobNos = (qualifyingSobs || []).map((s) => s.sobNo).filter(Boolean);

        if (qualifyingSobIds.length > 0) {
          syncTasks.push(
            SalesOrderBooking.updateMany(
              { _id: { $in: qualifyingSobIds } },
              {
                $set: {
                  gsm: newGsm,
                  gsmChangeReason: gsmChangeReason || null,
                  gsmEffectiveDate: gsmEffectiveDate || new Date(),
                }
              }
            ).catch((err) => logger.error('Error syncing GSM to SalesOrderBooking:', err))
          );

          // Fetch qualifying ArtWork IDs to provide fallback matching for JobSheetPreparation records
          const qualifyingArtWorks = await ArtWork.find({
            $or: [
              { salesOrderBookingId: { $in: qualifyingSobIds } },
              { sobNo: { $in: qualifyingSobNos } }
            ],
            status: { $ne: 2 }
          }).select('_id').lean();
          const qualifyingArtworkIds = (qualifyingArtWorks || []).map(a => a._id);

          syncTasks.push(
            ArtWork.updateMany(
              {
                $or: [
                  { salesOrderBookingId: { $in: qualifyingSobIds } },
                  { sobNo: { $in: qualifyingSobNos } }
                ],
                status: { $ne: 2 }
              },
              { $set: { gsm: newGsm } }
            ).catch((err) => logger.error('Error syncing GSM to ArtWork:', err)),
            JobSheetPreparation.updateMany(
              {
                $or: [
                  { 'artWorkDetails.sobNo': { $in: qualifyingSobNos } },
                  { 'artWorkDetails.artWorkId': { $in: qualifyingArtworkIds } },
                  { artWork: { $in: qualifyingArtworkIds } }
                ],
                status: { $ne: 2 }
              },
              { $set: { 'artWorkDetails.$[elem].gsm': newGsm } },
              {
                arrayFilters: [
                  {
                    $or: [
                      { 'elem.sobNo': { $in: qualifyingSobNos } },
                      { 'elem.artWorkId': { $in: qualifyingArtworkIds } },
                      { 'elem.productId': productObjectId }
                    ]
                  }
                ]
              }
            ).catch((err) => logger.error('Error syncing GSM to JobSheetPreparation:', err)),
            JobCardGenerate.updateMany(
              {
                'artWorkDetails.sobNo': { $in: qualifyingSobNos },
                status: { $ne: 2 }
              },
              { $set: { 'artWorkDetails.$[elem].gsm': newGsm } },
              { arrayFilters: [{ 'elem.sobNo': { $in: qualifyingSobNos } }] }
            ).catch((err) => logger.error('Error syncing GSM to JobCardGenerate:', err))
          );
        }
      } catch (err) {
        logger.error('Error querying qualifying SOBs for GSM cascade:', err);
      }
    }

    // 2. Rate Sync across SalesOrderBooking and OrderReceived (Dated on or after Effective Date)
    if (rateChanged && newRate !== null && !isNaN(newRate)) {
      const rateDateCondition = buildEffectiveDateCondition(rateEffectiveDate || new Date());

      syncTasks.push(
        SalesOrderBooking.updateMany(
          {
            $and: [
              { $or: [{ product: productObjectId }, { products: productObjectId }] },
              { status: { $ne: 2 } },
              rateDateCondition
            ]
          },
          {
            $set: {
              rate: newRate,
              rateChangeReason: rateChangeReason || null,
              rateEffectiveDate: rateEffectiveDate || new Date(),
            }
          }
        ).catch((err) => logger.error('Error syncing Rate to SalesOrderBooking:', err)),
        OrderReceived.updateMany(
          {
            $and: [
              { $or: [{ product: productObjectId }, { products: productObjectId }] },
              { status: { $ne: 2 } },
              rateDateCondition
            ]
          },
          {
            $set: {
              rate: newRate,
              rateChangeReason: rateChangeReason || null,
              rateEffectiveDate: rateEffectiveDate || new Date(),
            }
          }
        ).catch((err) => logger.error('Error syncing Rate to OrderReceived:', err))
      );

      // Backfill old rate to any historical records dated BEFORE effective date that have no saved rate (empty/null)
      if (oldRate !== null && oldRate !== undefined && !isNaN(Number(oldRate))) {
        syncTasks.push(
          SalesOrderBooking.updateMany(
            {
              $and: [
                { $or: [{ product: productObjectId }, { products: productObjectId }] },
                { status: { $ne: 2 } },
                { $nor: [rateDateCondition] },
                { $or: [{ rate: null }, { rate: { $exists: false } }, { rate: '' }] }
              ]
            },
            {
              $set: {
                rate: Number(oldRate),
              }
            }
          ).catch((err) => logger.error('Error backfilling old rate to SalesOrderBooking:', err)),
          OrderReceived.updateMany(
            {
              $and: [
                { $or: [{ product: productObjectId }, { products: productObjectId }] },
                { status: { $ne: 2 } },
                { $nor: [rateDateCondition] },
                { $or: [{ rate: null }, { rate: { $exists: false } }, { rate: '' }] }
              ]
            },
            {
              $set: {
                rate: Number(oldRate),
              }
            }
          ).catch((err) => logger.error('Error backfilling old rate to OrderReceived:', err))
        );
      }
    }

    if (syncTasks.length > 0) {
      try {
        await Promise.all(syncTasks);
        logger.info(`Product ${productObjectId} cascade completed -> Synced Rate/GSM across OrderReceived, SOB, ArtWork, JobSheet, JobCard.`);
      } catch (err) {
        logger.error('Error executing product cascade sync tasks:', err);
      }
    }
  }

  async getProductRateGsmHistory(query = {}) {
    const page = parseInt(query.page) || 1;
    const isAll = String(query.limit || '').toLowerCase() === 'all' || query.limit === '0' || query.all === 'true';
    const hasLimit = !isAll && query.limit !== undefined && query.limit !== null && query.limit !== '';
    const requestedLimit = hasLimit ? Math.max(1, parseInt(query.limit) || 10) : null;
    const search = query.search ? String(query.search).trim().toLowerCase() : '';
    const targetProductId = query.productId || query.product || null;

    const { AuditLog, User } = require('../../../core/models');

    // 1. Fetch Product Map and User Map for accurate name/code resolution
    const [products, users] = await Promise.all([
      this.model.find({}).select('productCode productName createdBy updatedBy').lean(),
      User.find({}).select('name username email').lean(),
    ]);

    const productMap = {};
    for (const p of products) {
      productMap[String(p._id)] = p;
    }

    const userMap = {};
    for (const u of (users || [])) {
      userMap[String(u._id)] = u.name || u.username || u.email || 'Admin';
    }

    // 2. Query AuditLog directly for Product Master changes (instant indexed query)
    const auditFilter = { moduleName: 'Product' };

    if (targetProductId && mongoose.Types.ObjectId.isValid(targetProductId)) {
      auditFilter.documentId = targetProductId;
    }

    const auditLogsQuery = AuditLog.find(auditFilter)
      .select('documentId action changedFields previousData newData userId userName createdAt')
      .sort({ createdAt: -1 });

    if (!targetProductId) {
      auditLogsQuery.limit(5000);
    }

    const auditLogs = await auditLogsQuery.lean();

    let historyList = [];

    for (const a of (auditLogs || [])) {
      const pId = String(a.documentId || '');
      const pDoc = productMap[pId];

      const oldRate = (a.previousData?.rate !== undefined && a.previousData?.rate !== null && a.previousData?.rate !== '')
        ? Number(a.previousData.rate)
        : null;
      const newRate = (a.newData?.rate !== undefined && a.newData?.rate !== null && a.newData?.rate !== '')
        ? Number(a.newData.rate)
        : null;

      const oldGsm = (a.previousData?.gsm !== undefined && a.previousData?.gsm !== null && a.previousData?.gsm !== '')
        ? Number(a.previousData.gsm)
        : null;
      const newGsm = (a.newData?.gsm !== undefined && a.newData?.gsm !== null && a.newData?.gsm !== '')
        ? Number(a.newData.gsm)
        : null;

      // Only include records where Rate or GSM actually changed from an existing value to a different new value
      const rateChanged = (oldRate !== null && newRate !== null && oldRate !== newRate);
      const gsmChanged = (oldGsm !== null && newGsm !== null && oldGsm !== newGsm);

      if (!rateChanged && !gsmChanged) continue;

      const prodCode = a.newData?.productCode || a.previousData?.productCode || pDoc?.productCode || '';
      const prodName = a.newData?.productName || a.previousData?.productName || pDoc?.productName || '';
      const codePrefix = prodCode ? `${prodCode} - ` : '';
      const prodDisp = `${codePrefix}${prodName}`.trim() || 'N/A';

      const uId = String(a.userId || '');
      const userName = a.userName || userMap[uId] || (pDoc ? (userMap[String(pDoc.updatedBy)] || userMap[String(pDoc.createdBy)]) : null) || 'Developer';

      let rateSource = null;
      let rateRef = null;
      if (rateChanged) {
        const rawRateSource = a.newData?.rateChangeSource || 'Product Master';
        if (rawRateSource === 'Order Received') {
          rateSource = 'Order Received';
          rateRef = a.newData?.rateChangeRef || null;
        } else if (rawRateSource === 'Sales Order Booking') {
          rateSource = 'Sales Order Booking';
          rateRef = a.newData?.rateChangeRef || null;
        } else {
          rateSource = 'Product Master';
          rateRef = null;
        }
      }

      let gsmSource = null;
      let gsmRef = null;
      if (gsmChanged) {
        const rawGsmSource = a.newData?.gsmChangeSource || 'Product Master';
        if (rawGsmSource === 'Order Received') {
          gsmSource = 'Order Received';
          gsmRef = a.newData?.gsmChangeRef || null;
        } else if (rawGsmSource === 'Sales Order Booking') {
          gsmSource = 'Sales Order Booking';
          gsmRef = a.newData?.gsmChangeRef || null;
        } else {
          gsmSource = 'Product Master';
          gsmRef = null;
        }
      }

      let rateReason = null;
      if (rateChanged) {
        rateReason = a.newData?.rateChangeReason || null;
      }

      let gsmReason = null;
      if (gsmChanged) {
        gsmReason = a.newData?.gsmChangeReason || null;
      }

      const rateEffectiveDate = rateChanged ? (a.newData?.rateEffectiveDate || null) : null;
      const gsmEffectiveDate = gsmChanged ? (a.newData?.gsmEffectiveDate || null) : null;

      historyList.push({
        _id: String(a._id),
        productId: pId,
        createdAt: a.createdAt || new Date(),
        productCode: prodCode,
        productName: prodDisp,
        oldRate,
        newRate,
        oldGsm,
        newGsm,
        rate: newRate !== null ? newRate : oldRate,
        gsm: newGsm !== null ? newGsm : oldGsm,
        rateChanged,
        gsmChanged,
        rateReason,
        gsmReason,
        rateEffectiveDate,
        gsmEffectiveDate,
        rateSource,
        rateRef,
        gsmSource,
        gsmRef,
        oldQuantity: null,
        quantity: null,
        qtyChanged: false,
        userName,
        source: rateSource || gsmSource || 'Product Master',
      });
    }

    const OrderReceived = require('../../order/models').OrderReceived;
    const SalesOrderBooking = require('../../order/models').SalesOrderBooking;

    let ordersForProduct = [];
    let sobsForProduct = [];
    let orderAudits = [];
    let sobAudits = [];
    const initialQtyMap = {};
    const qtyMap = {};

    if (targetProductId && mongoose.Types.ObjectId.isValid(targetProductId)) {
      const productObjId = new mongoose.Types.ObjectId(targetProductId);
      [ordersForProduct, sobsForProduct] = await Promise.all([
        OrderReceived.find({
          $or: [{ product: productObjId }, { products: productObjId }],
          status: { $ne: 2 }
        })
        .select('orderNo totalQuantity rate gsm date createdAt createdBy updatedBy')
        .lean(),
        SalesOrderBooking.find({
          $or: [{ product: productObjId }, { products: productObjId }],
          status: { $ne: 2 }
        })
        .select('sobNo totalQuantity rate gsm date createdAt createdBy updatedBy')
        .lean()
      ]);

      const orderIds = (ordersForProduct || []).map((o) => o._id).filter(Boolean);
      const sobIds = (sobsForProduct || []).map((s) => s._id).filter(Boolean);

      [orderAudits, sobAudits] = await Promise.all([
        orderIds.length > 0
          ? AuditLog.find({
              moduleName: 'OrderReceived',
              documentId: { $in: orderIds },
              action: 'UPDATE',
            })
            .select('documentId action changedFields previousData newData userId userName createdAt')
            .sort({ createdAt: 1 })
            .lean()
          : [],
        sobIds.length > 0
          ? AuditLog.find({
              moduleName: 'SalesOrderBooking',
              documentId: { $in: sobIds },
              action: 'UPDATE',
            })
            .select('documentId action changedFields previousData newData userId userName createdAt')
            .sort({ createdAt: 1 })
            .lean()
          : [],
      ]);

      const orderIdToNo = {};
      for (const o of (ordersForProduct || [])) {
        if (o._id && o.orderNo) orderIdToNo[String(o._id)] = String(o.orderNo).trim();
        if (o.orderNo && o.totalQuantity !== undefined && o.totalQuantity !== null) {
          const k = String(o.orderNo).trim();
          qtyMap[k] = Number(o.totalQuantity);
          initialQtyMap[k] = Number(o.totalQuantity);
        }
      }
      for (const s of (sobsForProduct || [])) {
        if (s._id && s.sobNo) orderIdToNo[String(s._id)] = String(s.sobNo).trim();
        if (s.sobNo && s.totalQuantity !== undefined && s.totalQuantity !== null) {
          const k = String(s.sobNo).trim();
          qtyMap[k] = Number(s.totalQuantity);
          initialQtyMap[k] = Number(s.totalQuantity);
        }
      }

      // Determine initial quantity before any edits from the earliest update audit
      for (const oa of [...(orderAudits || []), ...(sobAudits || [])].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))) {
        const docId = String(oa.documentId || '');
        const oNo = orderIdToNo[docId] || String(oa.newData?.orderNo || oa.previousData?.orderNo || oa.newData?.sobNo || oa.previousData?.sobNo || '').trim();
        if (!oNo) continue;

        const prevQty = (oa.previousData?.totalQuantity !== undefined && oa.previousData?.totalQuantity !== null && oa.previousData?.totalQuantity !== '')
          ? Number(oa.previousData.totalQuantity)
          : null;

        if (prevQty !== null && initialQtyMap[`_hasAudit_${oNo}`] === undefined) {
          initialQtyMap[oNo] = prevQty;
          initialQtyMap[`_hasAudit_${oNo}`] = true;
        }
      }
    }

    // Batch-populate order quantity for orders not yet resolved
    const orderNos = new Set();
    const sobNos = new Set();
    for (const h of historyList) {
      if (h.rateRef) {
        if (h.rateSource === 'Order Received') orderNos.add(String(h.rateRef).trim());
        else if (h.rateSource === 'Sales Order Booking') sobNos.add(String(h.rateRef).trim());
      }
      if (h.gsmRef) {
        if (h.gsmSource === 'Order Received') orderNos.add(String(h.gsmRef).trim());
        else if (h.gsmSource === 'Sales Order Booking') sobNos.add(String(h.gsmRef).trim());
      }
    }

    const unresolvedOrderNos = Array.from(orderNos).filter((no) => qtyMap[no] === undefined);
    const unresolvedSobNos = Array.from(sobNos).filter((no) => qtyMap[no] === undefined);

    if (unresolvedOrderNos.length > 0 || unresolvedSobNos.length > 0) {
      const [orderDocs, sobDocs] = await Promise.all([
        unresolvedOrderNos.length > 0
          ? OrderReceived.find({ orderNo: { $in: unresolvedOrderNos }, status: { $ne: 2 } }).select('orderNo totalQuantity').lean()
          : [],
        unresolvedSobNos.length > 0
          ? SalesOrderBooking.find({ sobNo: { $in: unresolvedSobNos }, status: { $ne: 2 } }).select('sobNo totalQuantity').lean()
          : []
      ]);
      for (const o of (orderDocs || [])) {
        if (o.orderNo && o.totalQuantity !== undefined) {
          const k = String(o.orderNo).trim();
          qtyMap[k] = o.totalQuantity;
          initialQtyMap[k] = o.totalQuantity;
        }
      }
      for (const s of (sobDocs || [])) {
        if (s.sobNo && s.totalQuantity !== undefined) {
          const k = String(s.sobNo).trim();
          qtyMap[k] = s.totalQuantity;
          initialQtyMap[k] = s.totalQuantity;
        }
      }
    }

    // Assign initial quantity onto Product creation history entries
    for (const h of historyList) {
      const rRef = h.rateRef ? String(h.rateRef).trim() : null;
      const gRef = h.gsmRef ? String(h.gsmRef).trim() : null;
      if (rRef && initialQtyMap[rRef] !== undefined) {
        h.quantity = initialQtyMap[rRef];
      } else if (gRef && initialQtyMap[gRef] !== undefined) {
        h.quantity = initialQtyMap[gRef];
      } else if (rRef && qtyMap[rRef] !== undefined) {
        h.quantity = qtyMap[rRef];
      } else if (gRef && qtyMap[gRef] !== undefined) {
        h.quantity = qtyMap[gRef];
      }
    }

    // 4. If targetProductId is provided, fetch all orders for this product to:
    // (a) Populate orders where only quantity was changed (if includeOrders=true)
    // (b) Chronologically resolve quantity for entries without direct orderRef using the product's order quantity at that time
    if (targetProductId && mongoose.Types.ObjectId.isValid(targetProductId)) {
      const includeOrders = String(query.includeOrders || '').toLowerCase() === 'true';
      const pDoc = productMap[String(targetProductId)];
      const prodCode = pDoc?.productCode || '';
      const prodName = pDoc?.productName || '';
      const codePrefix = prodCode ? `${prodCode} - ` : '';
      const prodDisp = `${codePrefix}${prodName}`.trim() || 'N/A';

      const orderIdToNo = {};
      for (const o of (ordersForProduct || [])) {
        if (o._id && o.orderNo) orderIdToNo[String(o._id)] = String(o.orderNo).trim();
      }
      for (const s of (sobsForProduct || [])) {
        if (s._id && s.sobNo) orderIdToNo[String(s._id)] = String(s.sobNo).trim();
      }

      // Quantity edits from AuditLog (only when includeOrders=true, e.g. Repeat Job modal)
      if (includeOrders) {
        const allOrderAudits = [
          ...(orderAudits || []).map((a) => ({ ...a, _sourceType: 'Order Received' })),
          ...(sobAudits || []).map((a) => ({ ...a, _sourceType: 'Sales Order Booking' })),
        ].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

        for (const oa of allOrderAudits) {
          const prevQty = (oa.previousData?.totalQuantity !== undefined && oa.previousData?.totalQuantity !== null && oa.previousData?.totalQuantity !== '')
            ? Number(oa.previousData.totalQuantity)
            : null;
          const newQty = (oa.newData?.totalQuantity !== undefined && oa.newData?.totalQuantity !== null && oa.newData?.totalQuantity !== '')
            ? Number(oa.newData.totalQuantity)
            : null;

          const isQtyChanged = (prevQty !== null && newQty !== null && prevQty !== newQty);
          if (!isQtyChanged) continue;

          const docId = String(oa.documentId || '');
          const oNo = orderIdToNo[docId] || String(oa.newData?.orderNo || oa.previousData?.orderNo || oa.newData?.sobNo || oa.previousData?.sobNo || '').trim();
          const uId = String(oa.userId || '');
          const userName = oa.userName || userMap[uId] || 'User';

          const currRate = (oa.newData?.rate !== undefined && oa.newData?.rate !== null && oa.newData?.rate !== '' && !isNaN(Number(oa.newData.rate)))
            ? Number(oa.newData.rate)
            : ((oa.previousData?.rate !== undefined && oa.previousData?.rate !== null && !isNaN(Number(oa.previousData.rate))) ? Number(oa.previousData.rate) : (pDoc?.rate !== undefined && pDoc?.rate !== null ? Number(pDoc.rate) : null));

          const currGsm = (oa.newData?.gsm !== undefined && oa.newData?.gsm !== null && oa.newData?.gsm !== '' && !isNaN(Number(oa.newData.gsm)))
            ? Number(oa.newData.gsm)
            : ((oa.previousData?.gsm !== undefined && oa.previousData?.gsm !== null && !isNaN(Number(oa.previousData.gsm))) ? Number(oa.previousData.gsm) : (pDoc?.gsm !== undefined && pDoc?.gsm !== null ? Number(pDoc.gsm) : null));

          const oTime = new Date(oa.createdAt || Date.now()).getTime();

          // Check if an entry in historyList already exists for this order at approx the same time (e.g. Rate/GSM also changed in same action)
          const matchedEntry = historyList.find(
            (h) => (String(h.rateRef || '').trim() === oNo || String(h.gsmRef || '').trim() === oNo) && Math.abs(new Date(h.createdAt).getTime() - oTime) < 30000
          );

          if (matchedEntry) {
            matchedEntry.oldQuantity = prevQty;
            matchedEntry.quantity = newQty;
            matchedEntry.qtyChanged = true;
          } else {
            historyList.push({
              _id: String(oa._id),
              productId: String(targetProductId),
              createdAt: oa.createdAt || new Date(),
              productCode: prodCode,
              productName: prodDisp,
              oldQuantity: prevQty,
              quantity: newQty,
              oldRate: null,
              newRate: currRate,
              oldGsm: null,
              newGsm: currGsm,
              rate: currRate,
              gsm: currGsm,
              rateChanged: false,
              gsmChanged: false,
              qtyChanged: true,
              rateReason: null,
              gsmReason: null,
              rateEffectiveDate: null,
              gsmEffectiveDate: null,
              rateSource: oa._sourceType,
              rateRef: oNo,
              gsmSource: oa._sourceType,
              gsmRef: oNo,
              userName,
              source: oa._sourceType,
            });
          }
        }
      }

      const existingOrderRefs = new Set();
      for (const h of historyList) {
        if (h.rateRef) existingOrderRefs.add(String(h.rateRef).trim());
        if (h.gsmRef) existingOrderRefs.add(String(h.gsmRef).trim());
      }

      // Sort all orders for product chronologically (oldest to newest) to detect genuine changes
      const sortedOrders = [...(ordersForProduct || [])].sort(
        (a, b) => new Date(a.createdAt || a.date || 0) - new Date(b.createdAt || b.date || 0)
      );

      let prevQty = null;
      let prevRate = (pDoc?.rate !== undefined && pDoc?.rate !== null && pDoc?.rate !== '') ? Number(pDoc.rate) : null;
      let prevGsm = (pDoc?.gsm !== undefined && pDoc?.gsm !== null && pDoc?.gsm !== '') ? Number(pDoc.gsm) : null;

      for (const o of sortedOrders) {
        const currQty = (o.totalQuantity !== undefined && o.totalQuantity !== null && o.totalQuantity !== '') ? Number(o.totalQuantity) : null;
        const currRate = (o.rate !== undefined && o.rate !== null && o.rate !== '' && !isNaN(Number(o.rate))) ? Number(o.rate) : null;
        const currGsm = (o.gsm !== undefined && o.gsm !== null && o.gsm !== '' && !isNaN(Number(o.gsm))) ? Number(o.gsm) : null;

        const oNo = o.orderNo ? String(o.orderNo).trim() : '';
        if (oNo && existingOrderRefs.has(oNo)) {
          // If this order already has a history entry (because Rate or GSM changed),
          // enrich that entry with oldQuantity if quantity also changed from the previous chronological order
          const existingEntry = historyList.find(
            (h) => String(h.rateRef || '').trim() === oNo || String(h.gsmRef || '').trim() === oNo
          );
          if (existingEntry && prevQty !== null && currQty !== null && currQty !== prevQty) {
            existingEntry.oldQuantity = prevQty;
            existingEntry.quantity = currQty;
            existingEntry.qtyChanged = true;
          }
          if (currQty !== null) prevQty = currQty;
          if (currRate !== null) prevRate = currRate;
          if (currGsm !== null) prevGsm = currGsm;
          continue;
        }

        // Initial baseline order
        if (prevQty === null && prevRate === null && prevGsm === null) {
          prevQty = currQty;
          prevRate = currRate;
          prevGsm = currGsm;
          continue;
        }

        // Genuine change check: quantity updated, rate updated, or GSM updated
        const isQtyChanged = (prevQty !== null && currQty !== null && currQty !== prevQty);
        const isRateChanged = (prevRate !== null && currRate !== null && currRate !== prevRate);
        const isGsmChanged = (prevGsm !== null && currGsm !== null && currGsm !== prevGsm);

        // Include if Rate or GSM changed (for both Master and Repeat Job), OR if Quantity changed and includeOrders=true
        const shouldInclude = (isRateChanged || isGsmChanged) || (includeOrders && isQtyChanged);

        if (shouldInclude) {
          const uId = String(o.createdBy || o.updatedBy || '');
          const userName = userMap[uId] || 'Developer';
          const oDate = o.createdAt || o.date || new Date();

          historyList.push({
            _id: String(o._id),
            productId: String(targetProductId),
            createdAt: oDate,
            productCode: pDoc?.productCode || '',
            productName: prodDisp,
            oldQuantity: isQtyChanged ? prevQty : null,
            quantity: currQty,
            oldRate: isRateChanged ? prevRate : null,
            newRate: currRate,
            oldGsm: isGsmChanged ? prevGsm : null,
            newGsm: currGsm,
            rate: currRate,
            gsm: currGsm,
            rateChanged: isRateChanged,
            gsmChanged: isGsmChanged,
            qtyChanged: isQtyChanged,
            rateReason: null,
            gsmReason: null,
            rateEffectiveDate: null,
            gsmEffectiveDate: null,
            rateSource: 'Order Received',
            rateRef: o.orderNo,
            gsmSource: 'Order Received',
            gsmRef: o.orderNo,
            userName,
            source: 'Order Received',
          });
        }

        if (currQty !== null) prevQty = currQty;
        if (currRate !== null) prevRate = currRate;
        if (currGsm !== null) prevGsm = currGsm;
      }

      // Build chronological list of product orders with quantity
      const chronOrders = [];
      const seenOrderIds = new Set();
      for (const o of (ordersForProduct || [])) {
        if (o.totalQuantity !== undefined && o.totalQuantity !== null) {
          chronOrders.push({
            orderNo: o.orderNo,
            totalQuantity: o.totalQuantity,
            date: o.createdAt || o.date || new Date()
          });
          if (o.orderNo) seenOrderIds.add(o.orderNo);
        }
      }
      for (const s of (sobsForProduct || [])) {
        if (s.totalQuantity !== undefined && s.totalQuantity !== null && (!s.sobNo || !seenOrderIds.has(s.sobNo))) {
          chronOrders.push({
            orderNo: s.sobNo,
            totalQuantity: s.totalQuantity,
            date: s.createdAt || s.date || new Date()
          });
        }
      }

      chronOrders.sort((a, b) => new Date(a.date) - new Date(b.date));

      // For any history entry that has no quantity (e.g. Rate/GSM changed in Product Master),
      // resolve its quantity to the order quantity that this product had at that time (most recent order on or before createdAt)
      if (chronOrders.length > 0) {
        for (const h of historyList) {
          if (h.quantity !== null && h.quantity !== undefined && h.quantity !== '') continue;

          const hTime = new Date(h.createdAt).getTime();
          let matchedOrder = null;

          for (let i = chronOrders.length - 1; i >= 0; i--) {
            const oTime = new Date(chronOrders[i].date).getTime();
            if (oTime <= hTime) {
              matchedOrder = chronOrders[i];
              break;
            }
          }

          // If change happened prior to the first order, fall back to earliest order
          if (!matchedOrder && chronOrders.length > 0) {
            matchedOrder = chronOrders[0];
          }

          if (matchedOrder && matchedOrder.totalQuantity !== undefined && matchedOrder.totalQuantity !== null) {
            h.quantity = matchedOrder.totalQuantity;
          }
        }
      }
    }

    // Sort descending by creation date
    historyList.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Filter by search query if provided
    if (search) {
      historyList = historyList.filter((item) =>
        (item.productName || '').toLowerCase().includes(search) ||
        (item.productCode || '').toLowerCase().includes(search) ||
        (item.userName || '').toLowerCase().includes(search) ||
        (item.quantity !== null && item.quantity !== undefined && String(item.quantity).toLowerCase().includes(search)) ||
        (item.oldQuantity !== null && item.oldQuantity !== undefined && String(item.oldQuantity).toLowerCase().includes(search)) ||
        (item.rateReason && String(item.rateReason).toLowerCase().includes(search)) ||
        (item.gsmReason && String(item.gsmReason).toLowerCase().includes(search)) ||
        (item.rateSource && String(item.rateSource).toLowerCase().includes(search)) ||
        (item.gsmSource && String(item.gsmSource).toLowerCase().includes(search)) ||
        (item.rateRef && String(item.rateRef).toLowerCase().includes(search)) ||
        (item.gsmRef && String(item.gsmRef).toLowerCase().includes(search)) ||
        (item.newRate !== null && String(item.newRate).toLowerCase().includes(search)) ||
        (item.oldRate !== null && String(item.oldRate).toLowerCase().includes(search)) ||
        (item.newGsm !== null && String(item.newGsm).toLowerCase().includes(search)) ||
        (item.oldGsm !== null && String(item.oldGsm).toLowerCase().includes(search))
      );
    }

    const totalDocs = historyList.length;
    const finalLimit = requestedLimit || totalDocs;
    const totalPages = finalLimit > 0 ? Math.ceil(totalDocs / finalLimit) || 1 : 1;
    const startIndex = (page - 1) * finalLimit;
    const paginatedItems = (!isAll && requestedLimit && requestedLimit < totalDocs)
      ? historyList.slice(startIndex, startIndex + finalLimit)
      : historyList;

    return {
      data: paginatedItems,
      totalDocs,
      total: totalDocs,
      limit: isAll ? totalDocs : finalLimit,
      page,
      totalPages: isAll ? 1 : totalPages,
      pagination: {
        total: totalDocs,
        totalDocuments: totalDocs,
        page,
        limit: isAll ? totalDocs : finalLimit,
        totalPages: isAll ? 1 : totalPages,
      },
      hasNextPage: !isAll && page < totalPages,
      hasPrevPage: !isAll && page > 1,
    };
  }
}

module.exports = new ProductService();
