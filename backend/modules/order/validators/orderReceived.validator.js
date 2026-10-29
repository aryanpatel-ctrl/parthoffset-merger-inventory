//orderReceived.validator.js//
const { Joi, patterns } = require('../../../validators');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC

/**
 * Batch schema for order batches
 */
const batchSchema = Joi.object({
  batchName: Joi.string().trim().max(100).allow('', null),
  productId: patterns.objectId.allow(null),
  qty: Joi.number().integer().min(0).allow('', null),
  mfgDate: Joi.date().allow('', null),
  expDate: Joi.date().allow('', null),
  duration: Joi.string().trim().max(50).allow('', null),
}).unknown(true);

const poDateValidator = (value, helpers) => {
  if (!value) return value;
  const threeMonthsAgo = new Date();
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  threeMonthsAgo.setHours(0, 0, 0, 0);
  if (value < threeMonthsAgo) {
    return helpers.message('PO Date cannot be older than 3 months');
  }
  return value;
};

/**
 * Custom validator: Order Date must be within the last 6 days (inclusive of today)
 * and not a future date.
 */
const orderDateValidator = (value, helpers) => {
  if (!value) return value;
  const now = new Date();
  // Today end-of-day (23:59:59) - future check
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);
  // 6 days ago start-of-day (00:00:00)
  const sixDaysAgo = new Date();
  sixDaysAgo.setDate(now.getDate() - 6);
  sixDaysAgo.setHours(0, 0, 0, 0);
  if (value > todayEnd) {
    return helpers.message('Future dates are not allowed.');
  }
  if (value < sixDaysAgo) {
    return helpers.message('Order Date must be within the last 6 days from the current date.');
  }
  return value;
};

/**
 * Custom validator: If order status is complete, require artwork number and check batch integrity.
 */
const orderReceivedCompleteValidator = (value, helpers) => {
  if (value.orderReceivedStatus === 'complete') {
    if (String(value.isBatchRequired).toLowerCase() === 'true') {
      if (!value.batches || value.batches.length === 0) {
        return helpers.message('At least one batch is required when batches are enabled');
      }
      for (let i = 0; i < value.batches.length; i++) {
        const batch = value.batches[i];
        if (value.batchCreationMode !== 'manual') {
          if (!batch.batchName || batch.batchName.trim() === '') {
            return helpers.message(`Batch [${i + 1}] name is required`);
          }
          if (!batch.mfgDate) {
            return helpers.message(`Batch [${i + 1}] Mfg Date is required`);
          }
          if (!batch.expDate) {
            return helpers.message(`Batch [${i + 1}] Exp Date is required`);
          }
        }
        if (batch.qty === undefined || batch.qty === null || Number(batch.qty) <= 0) {
          return helpers.message(`Batch [${i + 1}] quantity must be greater than 0`);
        }
      }
    }
  }
  return value;
};


/**
 * Create OrderReceived validation schema
 */
/**
 * Create OrderReceived validation schema
 */
const createOrderReceivedSchema = Joi.object({
  // Date fields
  // "Today" is the company's day (IST), not the server's UTC day: notAfterToday replaces max('now')
  date: Joi.date().custom(notAfterToday).custom(orderDateValidator).allow('', null)
    .messages({ 'date.max': 'Future dates are not allowed.' }),
  poDate: Joi.date().custom(notAfterToday).custom(poDateValidator).allow('', null)
    .messages({ 'date.max': 'PO Date cannot be in the future' }),

  // References
  orderMode: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  client: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  product: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  products: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.string())).allow('', null),
  category: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  paperType: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),

  // Order details
  poNo: Joi.string().trim().max(100).allow('', null),
  gsm: Joi.number().min(0).allow('', null),
  gsmBaseline: Joi.number().min(0).allow('', null),
  gsmChangeReason: Joi.string().trim().max(500).allow('', null),
  gsmEffectiveDate: Joi.date().allow('', null),
  noOfBatches: Joi.number().integer().min(0).allow('', null),
  batches: Joi.array().items(batchSchema).default([]),
  totalQuantity: Joi.number().integer().min(0).allow('', null),
  rate: Joi.number().min(0).allow('', null),
  rateBaseline: Joi.number().min(0).allow('', null),
  rateChangeReason: Joi.string().trim().max(500).allow('', null),
  rateEffectiveDate: Joi.date().allow('', null),

  // Delivery info
  deliveryAt: Joi.string().trim().max(200).allow('', null),
  deliveryAtAddress: Joi.string().trim().max(500).allow('', null),

  // Consignee info
  consigneeName: Joi.string().trim().max(200).allow('', null),
  consigneeAddress: Joi.string().trim().max(500).allow('', null),
  consigneeGst: Joi.string().trim().max(20).allow('', null),

  // Other fields
  extraNotes: Joi.string().trim().max(1000).allow('', null),
  
  isBatchRequired: Joi.string().trim().allow('', null),
  batchCreationMode: Joi.string().trim().valid('auto', 'manual').allow('', null),
  artWork: Joi.string().trim().allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),
  etc: Joi.number().integer().min(1).max(99).default(15).allow('', null),

  // Status - system managed, but allow override for special cases
  orderReceivedStatus: Joi.string().valid('pending', 'complete').allow('', null),
  status: patterns.status.default(1),
}).unknown(true).custom(orderReceivedCompleteValidator);

/**
 * Update OrderReceived validation schema
 */
const updateOrderReceivedSchema = Joi.object({
  // Date fields
  // No 6-day / 3-month window on edit (older orders stay editable); only a future date is refused
  date: Joi.date().custom(notAfterToday).allow('', null)
    .messages({ 'date.max': 'Date cannot be in the future' }),
  poDate: Joi.date().custom(notAfterToday).allow('', null)
    .messages({ 'date.max': 'PO Date cannot be in the future' }),

  // References
  orderMode: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  client: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  product: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  products: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.string())).allow('', null),
  category: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),
  paperType: Joi.alternatives().try(patterns.objectId, Joi.string()).allow('', null),

  // Order details
  poNo: Joi.string().trim().max(100).allow('', null),
  gsm: Joi.number().min(0).allow('', null),
  gsmBaseline: Joi.number().min(0).allow('', null),
  gsmChangeReason: Joi.string().trim().max(500).allow('', null),
  gsmEffectiveDate: Joi.date().allow('', null),
  noOfBatches: Joi.number().integer().min(0).allow('', null),
  batches: Joi.array().items(batchSchema).allow('', null),
  totalQuantity: Joi.number().integer().min(0).allow('', null),
  rate: Joi.number().min(0).allow('', null),
  rateBaseline: Joi.number().min(0).allow('', null),
  rateChangeReason: Joi.string().trim().max(500).allow('', null),
  rateEffectiveDate: Joi.date().allow('', null),

  // Delivery info
  deliveryAt: Joi.string().trim().max(200).allow('', null),
  deliveryAtAddress: Joi.string().trim().max(500).allow('', null),

  // Consignee info
  consigneeName: Joi.string().trim().max(200).allow('', null),
  consigneeAddress: Joi.string().trim().max(500).allow('', null),
  consigneeGst: Joi.string().trim().max(20).allow('', null),

  // Other fields
  extraNotes: Joi.string().trim().max(1000).allow('', null),
  isBatchRequired: Joi.string().trim().allow('', null),
  batchCreationMode: Joi.string().trim().valid('auto', 'manual').allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),
  etc: Joi.number().integer().min(1).max(99).allow('', null),

  orderReceivedStatus: Joi.string().valid('pending', 'complete').allow('', null),
  status: patterns.status,
}).unknown(true).custom(orderReceivedCompleteValidator);

module.exports = {
  createOrderReceivedSchema,
  updateOrderReceivedSchema,
  batchSchema,
};
