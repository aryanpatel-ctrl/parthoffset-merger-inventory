//orderReceived.service.js//
const BaseService = require('../../../core/services').BaseService;
const OrderReceived = require('../models').OrderReceived;
const SalesOrderBooking = require('../models').SalesOrderBooking;
const ArtWork = require('../../production/models').ArtWork;
const JobSheetPreparation = require('../../production/models').JobSheetPreparation;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const Product = require('../../master/models').Product;
const Category = require('../../master/models').Category;
const generateOrderNo = require('../../../utils/generateOrderNo');
const generateSalesOrderNo = require('../../../utils/generateSalesOrderNo');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS } = require('../../../core/config/constants');
const withTransaction = require('../../../core/utils/withTransaction');

const hasValueChanged = (val, baseline) => {
  if (baseline === undefined || baseline === null || baseline === '') return false;
  if (val === undefined || val === null || val === '') return false;
  const numVal = Number(val);
  const numBase = Number(baseline);
  if (isNaN(numVal) || isNaN(numBase)) return false;
  return numVal !== numBase;
};

class OrderReceivedService extends BaseService {
  constructor() {
    super(OrderReceived, 'OrderReceived', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['orderNo', 'poNo', 'consigneeName'],
      defaultPopulate: [
        { path: 'orderMode', select: 'name' },
        { path: 'client', select: 'name clientName gstNo mobile email' },
        { path: 'product', select: 'productName rate gsm size category' },
        { path: 'products', select: 'productName rate gsm size category' },
        { path: 'category', select: 'name' },
        { path: 'paperType', select: 'name paperTypeName' },
        { path: 'createdBy', select: 'name userName email' },
        { path: 'updatedBy', select: 'name userName email' },
      ],
    });
  }

  /**
   * Validate category exists and is active
   * @param {string} categoryId - Category ObjectId
   * @returns {Promise<Object>} - Category document
   */
  async validateCategory(categoryId) {
    if (!categoryId) {
      throw ApiError.badRequest('Category is required');
    }

    const category = await Category.findById(categoryId);
    if (!category || Number(category.status) === 2) {
      throw ApiError.badRequest('Invalid category selected');
    }

    return category;
  }

  /**
   * Validate products exist
   * @param {Array} productIds - Array of product ObjectIds
   * @returns {Promise<Array>} - Array of product documents
   */
  async validateProducts(productIds) {
    if (!productIds || productIds.length === 0) {
      throw ApiError.badRequest('At least one product is required');
    }

    const products = await Product.find({ _id: { $in: productIds } });
    if (products.length !== productIds.length) {
      throw ApiError.badRequest('One or more products not found');
    }

    return products;
  }

  /**
   * Validate artWorkNumber is unique
   * @param {string} artWorkNumber - Art Work Number to validate
   * @param {string} excludeId - ID to exclude from check (for updates)
   * @returns {Promise<void>}
   */
  async validateArtWorkNumber(artWorkNumber, excludeId = null, isRepeat = false, productId = null) {
    // Duplicate artwork number check is strictly handled in Artwork Module
    return;
  }

  async _resolvePaperType(paperType) {
    if (!paperType) return null;
    const strVal = String(paperType).trim();
    if (!strVal) return null;
    if (/^[0-9a-fA-F]{24}$/.test(strVal)) return strVal;

    try {
      const PaperType = require('../../master/models').PaperType;
      const matched = await PaperType.findOne({
        $or: [
          { name: { $regex: new RegExp('^' + strVal.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&') + '$', 'i') } },
          { paperTypeName: { $regex: new RegExp('^' + strVal.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&') + '$', 'i') } }
        ]
      });
      return matched ? matched._id : null;
    } catch (err) {
      return null;
    }
  }

  /**
   * Create OrderReceived - handles multiple products by creating separate records
   * @param {Object} data - Order data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Object>} - Created order(s)
   */
  async create(data, userId = null) {
    // Resolve paperType if string or object
    data.paperType = await this._resolvePaperType(data.paperType);
    if (!data.paperType) delete data.paperType;

    // Get product IDs from data
    const productIds = data.products || (data.product ? [data.product] : []);

    // Validate products
    await this.validateProducts(productIds);

    // Validate category
    await this.validateCategory(data.category);

    // Validate artWorkNumber uniqueness
    if (!data.artWorkNumber || data.artWorkNumber.trim() === '') {
      delete data.artWorkNumber;
    } else {
      let isRepeat = data.artWork === 'repeat' || data.orderMode === 'repeat';
      if (!isRepeat && data.orderMode) {
        try {
          const OrderMode = require('../../master/models').OrderMode;
          const omDoc = await OrderMode.findById(data.orderMode);
          if (omDoc && (omDoc.name || '').toLowerCase().includes('repeat')) {
            isRepeat = true;
          }
        } catch (err) {}
      }
      const mainProductId = productIds[0] || data.product || null;
      await this.validateArtWorkNumber(data.artWorkNumber, null, isRepeat, mainProductId);
    }

    // If multiple products, create separate records for each
    if (productIds.length > 1) {
      const createdOrders = [];

      for (const productId of productIds) {
        const orderNo = await generateOrderNo();

        const orderData = {
          ...data,
          orderNo,
          product: productId,
          products: [productId],
          orderReceivedStatus: 'pending',
          status: STATUS.ACTIVE,
          createdBy: userId,
          updatedBy: userId,
          // Assign productId to all batches
          batches: (data.batches || []).map((b) => ({
            ...b,
            productId: productId,
          })),
        };

        // Sync: ensure Master Product List has an entry for this name+category variant
        const syncedProductId = await this._syncProductVariant(orderData, userId);
        if (syncedProductId) {
          orderData.product = syncedProductId;
          orderData.products = [syncedProductId];
          orderData.batches = orderData.batches.map(b => ({ ...b, productId: syncedProductId }));
        }

        // Clean internal baseline fields before saving
        delete orderData.rateBaseline;
        delete orderData.gsmBaseline;

        // Recalculate total quantity from batches
        orderData.totalQuantity = orderData.batches.reduce(
          (sum, b) => sum + (Number(b.qty) || 0),
          0
        );

        const newOrder = await OrderReceived.create(orderData);
        createdOrders.push(newOrder);
      }

      logger.info('Multiple OrderReceived records created', {
        count: createdOrders.length,
        orderIds: createdOrders.map((o) => o._id),
        userId,
      });

      return {
        multiple: true,
        count: createdOrders.length,
        data: createdOrders[0], // Return first for compatibility
        allCreated: createdOrders,
      };
    }

    // Single product - standard create
    const orderNo = await generateOrderNo();

    const orderData = {
      ...data,
      orderNo,
      product: productIds[0],
      products: [productIds[0]],
      orderReceivedStatus: 'pending',
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
      batches: (data.batches || []).map((b) => ({
        ...b,
        productId: productIds[0],
      })),
    };

    // Sync: ensure Master Product List has an entry for this name+category variant
    const syncedProductId = await this._syncProductVariant(orderData, userId);
    if (syncedProductId) {
      orderData.product = syncedProductId;
      orderData.products = [syncedProductId];
      orderData.batches = orderData.batches.map(b => ({ ...b, productId: syncedProductId }));
    }

    // Clean internal baseline fields before saving
    delete orderData.rateBaseline;
    delete orderData.gsmBaseline;

    const order = await OrderReceived.create(orderData);

    logger.info('OrderReceived created', {
      id: order._id,
      orderNo: order.orderNo,
      userId,
    });

    return order;
  }

  /**
   * Update OrderReceived - handles status transitions and sync
   * @param {string} id - Order ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Object>} - Updated order
   */
  async update(id, data, userId = null) {
    const existingOrder = await OrderReceived.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!existingOrder) {
      throw ApiError.notFound('Order not found');
    }

    if (await this._hasConvertedJobCard(id)) {
      throw ApiError.badRequest('Order Received cannot be edited after Job Card is generated.');
    }

    if (data.paperType !== undefined) {
      data.paperType = await this._resolvePaperType(data.paperType);
      if (!data.paperType) delete data.paperType;
    }

    // Validate category if provided
    if (data.category) {
      await this.validateCategory(data.category);
    }

    // Validate products if provided
    const productIds =
      data.products ||
      (data.product ? [data.product] : null);

    if (productIds) {
      await this.validateProducts(productIds);
      // Sync product and products fields
      data.product = productIds[0];
      data.products = productIds;
    }

    // Sync: ensure Master Product List has an entry for this name+category variant
    const mergedData = {
      product: data.product || existingOrder.product,
      category: data.category || existingOrder.category,
      rate: data.rate !== undefined ? data.rate : existingOrder.rate,
      gsm: data.gsm !== undefined ? data.gsm : existingOrder.gsm,
      rateBaseline: data.rateBaseline,
      gsmBaseline: data.gsmBaseline,
      rateChangeReason: data.rateChangeReason,
      gsmChangeReason: data.gsmChangeReason,
      orderNo: existingOrder.orderNo || data.orderNo,
    };
    const syncedProductId = await this._syncProductVariant(mergedData, userId);
    if (syncedProductId && data.product && String(data.product) !== String(existingOrder.product)) {
      data.product = syncedProductId;
      data.products = [syncedProductId];
      if (data.batches) {
        data.batches = data.batches.map(b => ({ ...b, productId: syncedProductId }));
      }
    }

    // Clean internal baseline fields before updating
    delete data.rateBaseline;
    delete data.gsmBaseline;

    // Validate artWorkNumber uniqueness if changed
    if (data.artWorkNumber !== undefined) {
      if (!data.artWorkNumber || data.artWorkNumber.trim() === '') {
        data.artWorkNumber = null;
      } else if (data.artWorkNumber !== existingOrder.artWorkNumber) {
        let isRepeat = data.artWork === 'repeat' || existingOrder.artWork === 'repeat' || data.orderMode === 'repeat' || existingOrder.orderMode === 'repeat';
        if (!isRepeat) {
          const omId = data.orderMode || existingOrder.orderMode;
          if (omId) {
            try {
              const OrderMode = require('../../master/models').OrderMode;
              const omDoc = await OrderMode.findById(omId);
              if (omDoc && (omDoc.name || '').toLowerCase().includes('repeat')) {
                isRepeat = true;
              }
            } catch (err) {}
          }
        }
        const productId = data.product || existingOrder.product || null;
        await this.validateArtWorkNumber(data.artWorkNumber, id, isRepeat, productId);
      }
    }

    // The status is not a plain field: pending -> complete books the order (creates its SOB) and
    // runs once; complete -> pending is refused while the SOB exists.
    const currentStatus = existingOrder.orderReceivedStatus;
    const newStatus = data.orderReceivedStatus || undefined;

    // If batches updated, keep OrderReceived.totalQuantity consistent
    if (data.batches !== undefined) {
      const batches = Array.isArray(data.batches) ? data.batches : [];
      const isBatchRequired =
        data.isBatchRequired !== undefined ? data.isBatchRequired : existingOrder.isBatchRequired;

      // Only recompute totalQuantity from batches when batches are actually required.
      // When batches are NOT required, UI may still send an empty batches array;
      // in that case, keep the user-entered totalQuantity.
      if (String(isBatchRequired).toLowerCase() === 'true') {
        data.totalQuantity = batches.reduce((sum, b) => sum + (Number(b?.qty) || 0), 0);
      }
    }

    // Update the order
    const updateData = { ...data, updatedBy: userId };
    delete updateData._id;
    delete updateData.createdAt;
    delete updateData.createdBy;
    delete updateData.orderNo; // Never update orderNo
    delete updateData.orderReceivedStatus;
    if (updateData.status !== undefined && Number(updateData.status) === STATUS.DELETED) {
      delete updateData.status; // deleting is DELETE /:id
    }

    let updateQuery = updateData;
    if (updateData.artWorkNumber === null || updateData.artWorkNumber === '') {
      delete updateData.artWorkNumber;
      updateQuery = {
        $set: updateData,
        $unset: { artWorkNumber: "" }
      };
    }

    const result = await withTransaction(async (session) => {
      let createdSob = null;

      if (newStatus === 'complete') {
        // Claim the transition: only one request can move this order to complete
        const claimed = await OrderReceived.findOneAndUpdate(
          { _id: id, status: { $ne: STATUS.DELETED }, orderReceivedStatus: { $ne: 'complete' } },
          { $set: { orderReceivedStatus: 'complete', updatedBy: userId } },
          { new: true, session, context: { userId } }
        );
        if (claimed) {
          // Never a second SOB for the same order (e.g. complete -> pending -> complete)
          const existingSob = await SalesOrderBooking.findOne({ orderReceivedId: id, status: { $ne: STATUS.DELETED } })
            .session(session)
            .lean();
          if (!existingSob) {
            createdSob = await this._createSalesOrderBooking(existingOrder, data, userId, session);
          }
        }
      } else if (newStatus === 'pending' && currentStatus === 'complete') {
        const sob = await SalesOrderBooking.findOne({ orderReceivedId: id, status: { $ne: STATUS.DELETED } })
          .select('sobNo')
          .session(session)
          .lean();
        if (sob) {
          throw ApiError.badRequest(
            `${existingOrder.orderNo} is already booked as ${sob.sobNo}. Delete ${sob.sobNo} first to put the order back to pending.`
          );
        }
        await OrderReceived.updateOne(
          { _id: id, orderReceivedStatus: 'complete' },
          { $set: { orderReceivedStatus: 'pending' } },
          { session }
        );
      }

      // Sync updates to related SalesOrderBooking and ArtWork
      await this._syncRelatedRecords(existingOrder._id, data, session);

      const updatedOrder = await OrderReceived.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED } },
        updateQuery,
        { new: true, runValidators: true, session, context: { userId } }
      );
      return { updatedOrder, createdSob };
    });

    // The new SOB's ArtWork, once the booking is saved (a failure here is logged, the booking stays)
    if (result.createdSob) {
      await this._createArtWorkForSob(result.createdSob, data, userId);
    }

    const { updatedOrder } = result;
    logger.info('OrderReceived updated', {
      id: updatedOrder._id,
      orderNo: updatedOrder.orderNo,
      statusTransition: newStatus && currentStatus !== newStatus ? `${currentStatus} -> ${newStatus}` : 'none',
      salesOrderBookingCreated: result.createdSob ? result.createdSob.sobNo : null,
      userId,
    });

    return updatedOrder;
  }

  /**
   * Create SalesOrderBooking when OrderReceived completes
   * @private
   */
  async _createSalesOrderBooking(existingOrder, updateData, userId, session = null) {
    const productId = updateData.product || existingOrder.product;
    const productData = await Product.findById(productId).session(session);

    const categoryId = updateData.category || existingOrder.category;

    // Check if size should be copied from product
    const sizeInMm =
      productData?.category?.toString() === categoryId?.toString()
        ? productData?.size || ''
        : '';

    // Check if artWork should be copied from order or product
    const artWork =
      updateData.artWork ||
      existingOrder.artWork ||
      (productData?.category?.toString() === categoryId?.toString()
        ? productData?.artWork || ''
        : '') ||
      'new';

    const deliveryAtAddress =
      (updateData.deliveryAt || existingOrder.deliveryAt) === 'consignee'
        ? updateData.consigneeAddress || existingOrder.consigneeAddress || ''
        : updateData.deliveryAtAddress || existingOrder.deliveryAtAddress;

    const sobData = {
      orderNo: existingOrder.orderNo,
      sobNo: await generateSalesOrderNo(),
      date: updateData.date || existingOrder.date,
      orderMode: updateData.orderMode || existingOrder.orderMode,
      poNo: updateData.poNo || existingOrder.poNo,
      poDate: updateData.poDate || existingOrder.poDate,
      client: updateData.client || existingOrder.client,
      gsm: updateData.gsm || existingOrder.gsm,
      sizeInMm,
      product: productId,
      products: updateData.products || existingOrder.products || [],
      totalQuantity: updateData.totalQuantity || existingOrder.totalQuantity,
      rate: updateData.rate !== undefined ? updateData.rate : existingOrder.rate,
      paperType: updateData.paperType || existingOrder.paperType,
      category: categoryId,
      salesOrderBookingStatus: 'pending',
      orderReceivedId: existingOrder._id,
      deliveryAt: updateData.deliveryAt || existingOrder.deliveryAt,
      deliveryAtAddress,
      artWork,
      artWorkNumber: updateData.artWorkNumber || existingOrder.artWorkNumber,
      consigneeName: updateData.consigneeName || existingOrder.consigneeName,
      consigneeAddress: updateData.consigneeAddress || existingOrder.consigneeAddress,
      consigneeGst: updateData.consigneeGst || existingOrder.consigneeGst,
      isBatchRequired: updateData.isBatchRequired !== undefined ? updateData.isBatchRequired : existingOrder.isBatchRequired,
      batches: (String(updateData.isBatchRequired !== undefined ? updateData.isBatchRequired : existingOrder.isBatchRequired).toLowerCase() === 'true')
        ? (updateData.batches || existingOrder.batches || []).map((b) => ({
            ...b,
            productId: b.productId || productId,
          }))
        : [],
      extraNotes: updateData.extraNotes || existingOrder.extraNotes,
      status: STATUS.ACTIVE,
      createdBy: userId || existingOrder.createdBy,
      updatedBy: userId || existingOrder.updatedBy || existingOrder.createdBy,
    };

    const sob = new SalesOrderBooking(sobData);
    await sob.save({ session });

    logger.info('SalesOrderBooking created from OrderReceived', {
      orderReceivedId: existingOrder._id,
      salesOrderBookingId: sob._id,
      sobNo: sob.sobNo,
      userId,
    });

    // Inside a transaction the caller creates the ArtWork after the commit (the SOB is not visible before)
    if (!session) await this._createArtWorkForSob(sob, updateData, userId);

    return sob;
  }

  /**
   * Create the ArtWork of a SOB made from a completed order (errors are logged, not thrown)
   * @private
   */
  async _createArtWorkForSob(sob, updateData, userId) {
    try {
      const salesOrderBookingService = require('./salesOrderBooking.service');
      await salesOrderBookingService._createArtWork(sob, updateData, userId);
    } catch (err) {
      logger.error('Error creating ArtWork from OrderReceived completion:', err);
    }
  }

  /**
   * Sync updates to related SalesOrderBooking and ArtWork
   * @private
   */
  async _syncRelatedRecords(orderReceivedId, updateData, session = null) {
    const selectiveUpdate = {};

    // Fields that should always stay in sync once SOB/ArtWork exists
    const fieldsToSync = [
      'date',
      'orderMode',
      'poNo',
      'poDate',
      'client',
      'product',
      'products',
      'category',
      'paperType',
      'gsm',
      'deliveryAt',
      'deliveryAtAddress',
      'consigneeName',
      'consigneeAddress',
      'consigneeGst',
      'extraNotes',
      'artWork',
      'jobType',
      'artWorkNumber',
      'totalQuantity',
      'rate',
      'batches',
    ];

    fieldsToSync.forEach((field) => {
      if (updateData[field] !== undefined) {
        selectiveUpdate[field] = updateData[field];
      }
    });
    // The order quantity follows too (user decision 2026-10-23): a bigger order shows on its SOB, where "Create
    // supplementary MR" grows the Job Card and asks for the extra paper (inventory orderIncrease.service)
    const quantity = Number(updateData.totalQuantity);
    if (updateData.totalQuantity !== undefined && updateData.totalQuantity !== null && updateData.totalQuantity !== '' && Number.isFinite(quantity) && quantity > 0) {
      selectiveUpdate.totalQuantity = quantity;
    }

    // If batches were updated, always recompute totalQuantity from batches
    if (updateData.batches !== undefined) {
      const batches = Array.isArray(updateData.batches) ? updateData.batches : [];
      const isBatchRequiredProvided = updateData.isBatchRequired !== undefined;
      const isBatchRequired = updateData.isBatchRequired;

      // If isBatchRequired is explicitly false, do not recompute (keep user-entered totalQuantity).
      // Otherwise (true or not provided), recompute to keep consistency with batches edits.
      if (!isBatchRequiredProvided || String(isBatchRequired).toLowerCase() === 'true') {
        selectiveUpdate.totalQuantity = batches.reduce((sum, b) => sum + (Number(b?.qty) || 0), 0);
      }
    }

    // If only totalQuantity was changed but batches were not provided, keep it as-is
    // (some screens allow editing totalQuantity directly)

    if (Object.keys(selectiveUpdate).length === 0 && !selectiveUpdate.hasOwnProperty('artWorkNumber')) return;

    // Update SalesOrderBooking (if it exists; a deleted one is left alone)
    const sob = await SalesOrderBooking.findOne({ orderReceivedId, status: { $ne: STATUS.DELETED } }).session(session);
    if (!sob) return;

    // If product or category is updated, and the new product has a size matching the category, copy it.
    if (selectiveUpdate.product || selectiveUpdate.category) {
      const targetProductId = selectiveUpdate.product || sob.product;
      const targetCategoryId = selectiveUpdate.category || sob.category;
      if (targetProductId && targetCategoryId) {
        const productData = await Product.findById(targetProductId).session(session);
        if (productData) {
          if (productData.category?.toString() === targetCategoryId.toString()) {
            selectiveUpdate.sizeInMm = productData.size || '';
          } else {
            selectiveUpdate.sizeInMm = '';
          }
        }
      }
    }

    let updateQuery = { $set: selectiveUpdate };
    if (selectiveUpdate.artWorkNumber === null || selectiveUpdate.artWorkNumber === '') {
      delete selectiveUpdate.artWorkNumber;
      if (Object.keys(selectiveUpdate).length === 0) {
        updateQuery = { $unset: { artWorkNumber: "" } };
      } else {
        updateQuery = {
          $set: selectiveUpdate,
          $unset: { artWorkNumber: "" }
        };
      }
    }

    const updatedSob = await SalesOrderBooking.findByIdAndUpdate(
      sob._id,
      updateQuery,
      { new: true, skipAudit: true, session }
    );

    if (!updatedSob) return;

    // Keep ArtWork in sync (if it exists)
    let artWorkUpdateQuery = {};
    if (updateQuery.$set) {
      const artWorkSet = { ...updateQuery.$set };
      if (artWorkSet.artWorkNumber !== undefined) {
        artWorkSet.clientArtWorkNumber = artWorkSet.artWorkNumber;
        delete artWorkSet.artWorkNumber;
      }
      artWorkUpdateQuery.$set = artWorkSet;
    }
    if (updateQuery.$unset) {
      const artWorkUnset = { ...updateQuery.$unset };
      if (artWorkUnset.artWorkNumber !== undefined) {
        artWorkUnset.clientArtWorkNumber = "";
        delete artWorkUnset.artWorkNumber;
      }
      artWorkUpdateQuery.$unset = artWorkUnset;
    }

    if (artWorkUpdateQuery.$set && Object.keys(artWorkUpdateQuery.$set).length === 0) {
      delete artWorkUpdateQuery.$set;
    }
    if (artWorkUpdateQuery.$unset && Object.keys(artWorkUpdateQuery.$unset).length === 0) {
      delete artWorkUpdateQuery.$unset;
    }

    if (Object.keys(artWorkUpdateQuery).length > 0) {
      await ArtWork.findOneAndUpdate(
        { salesOrderBookingId: updatedSob._id, status: { $ne: STATUS.DELETED } },
        artWorkUpdateQuery,
        { skipAudit: true, session }
      );
    }

    // Also sync to any JobSheetPreparation rows that were already created for this SOB
    await this._syncJobSheetsForSob(updatedSob, selectiveUpdate, session);

    logger.debug('Synced updates to SalesOrderBooking / ArtWork / JobSheetPreparation', {
      orderReceivedId,
      salesOrderBookingId: updatedSob._id,
      syncedFields: Object.keys(selectiveUpdate),
    });
  }

  /**
   * Sync order qty + batches into JobSheetPreparation (existing job sheets)
   * - Matches by artWorkDetails.sobNo and productId (best effort)
   * - Preserves productionQty/completedProductionQty, recalculates pendingQty
   * @private
   */
  async _syncJobSheetsForSob(sob, selectiveUpdate, session = null) {
    const sobNo = sob?.sobNo;
    if (!sobNo) return;

    const sobProductId = (sob.product?._id || sob.product || '').toString();
    const newBatches = Array.isArray(sob.batches) ? sob.batches : [];

    const jobSheets = await JobSheetPreparation.find({
      status: { $ne: STATUS.DELETED },
      'artWorkDetails.sobNo': sobNo,
    }).session(session).lean();

    if (!jobSheets || jobSheets.length === 0) return;

    for (const js of jobSheets) {
      let changed = false;
      const nextDetails = (js.artWorkDetails || []).map((d) => {
        if (!d || d.sobNo !== sobNo) return d;

        // If productId exists on row, require match; otherwise best-effort update by sobNo only
        const rowProductId = (d.productId?._id || d.productId || '').toString();
        if (rowProductId && sobProductId && rowProductId !== sobProductId) return d;

        const productionQty = Number(d.productionQty || 0);
        const newOrderQty = selectiveUpdate.totalQuantity !== undefined
          ? Number(selectiveUpdate.totalQuantity || 0)
          : Number(d.orderQuantity || 0);

        const updated = { ...d };

        if (selectiveUpdate.totalQuantity !== undefined) {
          updated.orderQuantity = newOrderQty;
          updated.pendingQty = newOrderQty - productionQty;
          changed = true;
        }

        if (selectiveUpdate.batches !== undefined) {
          const existingBatches = Array.isArray(d.artWorkBatches) ? d.artWorkBatches : [];
          const existingByName = new Map(existingBatches.map((b) => [b.batchName, b]));
          const isLikelyRenameOnly =
            existingBatches.length > 0 &&
            existingBatches.length === newBatches.length;

          const synced = newBatches.map((b, idx) => {
            // Prefer exact name match. If batch names were edited (01 -> 02), fall back to index mapping
            // to avoid creating duplicate rows in JobSheetPreparation.
            const prev =
              existingByName.get(b.batchName) ||
              (isLikelyRenameOnly ? (existingBatches[idx] || {}) : {});
            const bOrder = Number(b.qty || 0);
            const bProd = Number(prev.productionQty || 0);
            return {
              batchName: b.batchName,
              orderQty: bOrder,
              productionQty: bProd,
              pendingQty: bOrder - bProd,
              completedProductionQty: Number(prev.completedProductionQty || 0),
              ups: prev.ups,
            };
          });

          // Keep any old batches not present anymore (do not delete production history),
          // but only when this isn't a straight rename-by-edit scenario.
          if (!isLikelyRenameOnly) {
            for (const prev of existingBatches) {
              if (!prev?.batchName) continue;
              if (newBatches.some((b) => b.batchName === prev.batchName)) continue;
              synced.push({
                ...prev,
                orderQty: Number(prev.orderQty || 0),
                pendingQty: Number(
                  prev.pendingQty ??
                  (Number(prev.orderQty || 0) - Number(prev.productionQty || 0))
                ),
              });
            }
          }

          updated.artWorkBatches = synced;
          changed = true;
        }

        return updated;
      });

      if (changed) {
        await JobSheetPreparation.findByIdAndUpdate(
          js._id,
          { $set: { artWorkDetails: nextDetails } },
          { new: false, skipAudit: true, session }
        );
      }
    }
  }

  async _hasConvertedJobCard(orderReceivedId) {
    const sobs = await SalesOrderBooking.find({
      orderReceivedId,
      status: { $ne: STATUS.DELETED },
    })
      .select('_id sobNo')
      .lean();

    const sobNos = (sobs || []).map((sob) => sob.sobNo).filter(Boolean);
    if (sobNos.length === 0) return false;

    const jobSheets = await JobSheetPreparation.find({
      status: { $ne: STATUS.DELETED },
      'artWorkDetails.sobNo': { $in: sobNos },
    })
      .select('_id jobCardFlag')
      .lean();

    if (!jobSheets || jobSheets.length === 0) return false;

    const convertedFlags = new Set(['true', 'done']);
    if (jobSheets.some((sheet) => convertedFlags.has(String(sheet.jobCardFlag).toLowerCase()))) {
      return true;
    }

    const jobSheetIds = jobSheets.map((sheet) => sheet._id).filter(Boolean);
    if (jobSheetIds.length === 0) return false;

    const jobCard = await JobCardGenerate.exists({
      jobCardNo: { $in: jobSheetIds },
      status: { $ne: STATUS.DELETED },
    });

    return Boolean(jobCard);
  }

  /**
   * Soft delete OrderReceived
   * @param {string} id - Order ID
   * @param {string} userId - Deleting user's ID
   * @param {string} reason - Deletion reason
   * @returns {Promise<Object>}
   */
  async delete(id, userId = null, reason = '') {
    const order = await OrderReceived.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!order) {
      throw ApiError.notFound('Order not found');
    }

    // An order that is already booked cannot disappear under its SOB
    const sob = await SalesOrderBooking.findOne({ orderReceivedId: id, status: { $ne: STATUS.DELETED } }).select('sobNo').lean();
    if (sob) {
      throw ApiError.badRequest(`${order.orderNo} is booked as ${sob.sobNo}. Delete ${sob.sobNo} first.`);
    }

    // Soft delete
    const query = OrderReceived.findByIdAndUpdate(
      id,
      {
        status: STATUS.DELETED,
        updatedBy: userId,
        cancelReason: reason,
      },
      { new: true, context: { reason, userId } }
    );
    query._context = { reason, userId };
    const deletedOrder = await query;

    logger.info('OrderReceived deleted', {
      id: deletedOrder._id,
      orderNo: deletedOrder.orderNo,
      userId,
      reason,
    });

    return deletedOrder;
  }

  /**
   * Find orders by client
   * @param {string} clientId - Client ObjectId
   * @returns {Promise<Array>}
   */
  async findByClient(clientId) {
    return OrderReceived.find({
      client: clientId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find orders by status
   * @param {string} orderStatus - Order status (pending, complete)
   * @returns {Promise<Array>}
   */
  async findByOrderStatus(orderStatus) {
    return OrderReceived.find({
      orderReceivedStatus: orderStatus,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Get pending orders count
   * @returns {Promise<number>}
   */
  async getPendingCount() {
    return OrderReceived.countDocuments({
      orderReceivedStatus: 'pending',
      status: { $ne: STATUS.DELETED },
    });
  }
  /**
   * Sync Product variant from OrderReceived → Master Product List.
   *
   * Logic:
   *  - Get productName from the selected product record
   *  - Compare records using Product Name + Category combination
   *  - Case 1: Same Category -> Reuse existing product entry.
   *  - Case 2: Different Category (or new product name) -> Create a separate new master product entry.
   *
   * Fails silently so it never blocks the OrderReceived save.
   * @private
   */
  async _syncProductVariant(orderData, userId) {
    try {
      if (!orderData.product) return null;

      const sourceProduct = await Product.findById(orderData.product);
      if (!sourceProduct || !sourceProduct.productName) return null;

      const productName = sourceProduct.productName;
      const category   = orderData.category ? String(orderData.category) : null;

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
        let needsSave = false;
        let hasGenuineChange = false;

        if (String(match.category || '') !== String(category || '')) {
          match.category = category || undefined;
          needsSave = true;
        }

        let rateChanged = false;
        let parsedRate = null;
        let rateEffectiveDate = null;
        let rateChangeReason = null;

        // Check Rate
        if (orderData.rate !== undefined && orderData.rate !== null && orderData.rate !== "" && !isNaN(Number(orderData.rate)) && Number(orderData.rate) > 0) {
          parsedRate = Number(orderData.rate);
          const oldMatchRate = (match.rate !== null && match.rate !== undefined && match.rate !== '' && !isNaN(Number(match.rate))) ? Number(match.rate) : null;
          
          const isMasterRateEmpty = (oldMatchRate === null || oldMatchRate === 0);
          const isRateModifiedByUser = orderData.rateBaseline !== undefined ? hasValueChanged(orderData.rate, orderData.rateBaseline) : false;

          if (isMasterRateEmpty) {
            // First-time fill for shell product (no history row)
            match.rate = parsedRate;
            match.rateChangeReason = undefined;
            match.rateEffectiveDate = null;
            needsSave = true;
          } else if (isRateModifiedByUser && oldMatchRate !== parsedRate) {
            // User explicitly changed rate from baseline
            match.rate = parsedRate;
            match.rateChangeReason = orderData.rateChangeReason || undefined;
            match.rateEffectiveDate = orderData.rateEffectiveDate ? new Date(orderData.rateEffectiveDate) : new Date();
            match.rateChangeSource = 'Order Received';
            match.rateChangeRef = orderData.orderNo || null;
            rateEffectiveDate = match.rateEffectiveDate;
            rateChangeReason = match.rateChangeReason;
            needsSave = true;
            hasGenuineChange = true;
            rateChanged = true;
          }
        }

        let gsmChanged = false;
        let parsedGsm = null;
        let gsmEffectiveDate = null;
        let gsmChangeReason = null;

        // Check GSM
        if (orderData.gsm !== undefined && orderData.gsm !== null && orderData.gsm !== "" && !isNaN(Number(orderData.gsm)) && Number(orderData.gsm) > 0) {
          parsedGsm = Number(orderData.gsm);
          const oldMatchGsm = (match.gsm !== null && match.gsm !== undefined && match.gsm !== '' && !isNaN(Number(match.gsm))) ? Number(match.gsm) : null;
          
          const isMasterGsmEmpty = (oldMatchGsm === null || oldMatchGsm === 0);
          const isGsmModifiedByUser = orderData.gsmBaseline !== undefined ? hasValueChanged(orderData.gsm, orderData.gsmBaseline) : false;

          if (isMasterGsmEmpty) {
            // First-time fill for shell product (no history row)
            match.gsm = parsedGsm;
            match.gsmChangeReason = undefined;
            match.gsmEffectiveDate = null;
            needsSave = true;
          } else if (isGsmModifiedByUser && oldMatchGsm !== parsedGsm) {
            // User explicitly changed GSM from baseline
            match.gsm = parsedGsm;
            match.gsmChangeReason = orderData.gsmChangeReason || undefined;
            match.gsmEffectiveDate = orderData.gsmEffectiveDate ? new Date(orderData.gsmEffectiveDate) : new Date();
            match.gsmChangeSource = 'Order Received';
            match.gsmChangeRef = orderData.orderNo || null;
            gsmEffectiveDate = match.gsmEffectiveDate;
            gsmChangeReason = match.gsmChangeReason;
            needsSave = true;
            hasGenuineChange = true;
            gsmChanged = true;
          }
        }

        if (needsSave) {
          match.updatedBy = userId;
          match.skipAudit = !hasGenuineChange; // Ensure audit log is created only for genuine user change
          await match.save();
          logger.info('OrderReceived→Product: updated matched product variant', {
            productId: match._id, productName, category, rate: match.rate, gsm: match.gsm, source: 'Order Received', ref: orderData.orderNo
          });

          // Trigger the EXACT SAME shared cascade if genuine rate or gsm change occurred
          if (hasGenuineChange && (rateChanged || gsmChanged)) {
            const productService = require('../../master/services/product.service');
            await productService.cascadeProductChanges(match._id, {
              rateChanged,
              newRate: parsedRate,
              rateEffectiveDate,
              rateChangeReason,
              gsmChanged,
              newGsm: parsedGsm,
              gsmEffectiveDate,
              gsmChangeReason,
            });
          }
        }
        return match._id;
      }

      // Case 2: Different Category (or new product name)
      // Create a separate new master product entry for this variant!
      const newProduct = new Product({
        productName,
        category: category || undefined,
        gsm:      (orderData.gsm !== undefined && orderData.gsm !== null && orderData.gsm !== '' && Number(orderData.gsm) > 0) ? Number(orderData.gsm) : undefined,
        rate:     (orderData.rate !== undefined && orderData.rate !== null && orderData.rate !== '' && Number(orderData.rate) > 0) ? Number(orderData.rate) : undefined,
        rateChangeReason: orderData.rateChangeReason || undefined,
        rateEffectiveDate: orderData.rateEffectiveDate ? new Date(orderData.rateEffectiveDate) : undefined,
        rateChangeSource: orderData.rateChangeReason ? 'Order Received' : undefined,
        rateChangeRef: orderData.rateChangeReason ? (orderData.orderNo || null) : undefined,
        gsmChangeReason: orderData.gsmChangeReason || undefined,
        gsmEffectiveDate: orderData.gsmEffectiveDate ? new Date(orderData.gsmEffectiveDate) : undefined,
        gsmChangeSource: orderData.gsmChangeReason ? 'Order Received' : undefined,
        gsmChangeRef: orderData.gsmChangeReason ? (orderData.orderNo || null) : undefined,
        status:   STATUS.ACTIVE,
        createdBy: userId,
        updatedBy: userId,
      });
      newProduct.skipAudit = true;
      await newProduct.save();

      logger.info('OrderReceived→Product: created new product variant', {
        productId: newProduct._id, productName, category, userId,
      });

      return newProduct._id;
    } catch (err) {
      // Never block OrderReceived save due to sync errors
      logger.error('OrderReceived→Product sync error (non-blocking)', { error: err.message });
      return null;
    }
  }
}

module.exports = new OrderReceivedService();
