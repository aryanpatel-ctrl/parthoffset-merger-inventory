//product.validator.js//
const { Joi, patterns } = require('../../../validators');

/**
 * Create product validation schema
 */
const createProductSchema = Joi.object({
  productCode: Joi.string().trim().max(30).allow('', null),
  productName: patterns.name.allow('', null),
  category: patterns.objectId.allow(null),
  gsm: Joi.number().integer().min(1).max(999).allow(null, ''),
  client: patterns.objectId.allow(null),
  size: Joi.string().trim().max(100).allow('', null),
  artWork: Joi.string().trim().max(200).allow('', null),
  rate: Joi.number().min(0).precision(2).allow(null, ''),
  rateChangeReason: Joi.string().trim().allow('', null),
  rateEffectiveDate: Joi.alternatives().try(Joi.date(), Joi.string()).allow(null, ''),
  rateChangeSource: Joi.string().valid('Product Master', 'Sales Order Booking', 'Order Received', null, '').allow(null, ''),
  rateChangeRef: Joi.string().trim().allow('', null),
  gsmChangeReason: Joi.string().trim().allow('', null),
  gsmEffectiveDate: Joi.alternatives().try(Joi.date(), Joi.string()).allow(null, ''),
  gsmChangeSource: Joi.string().valid('Product Master', 'Sales Order Booking', 'Order Received', null, '').allow(null, ''),
  gsmChangeRef: Joi.string().trim().allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update product validation schema
 */
const updateProductSchema = Joi.object({
  productCode: Joi.string().trim().max(30).allow('', null),
  productName: patterns.name.allow('', null),
  category: patterns.objectId.allow(null),
  gsm: Joi.number().integer().min(1).max(999).allow(null, ''),
  client: patterns.objectId.allow(null),
  size: Joi.string().trim().max(100).allow('', null),
  artWork: Joi.string().trim().max(200).allow('', null),
  rate: Joi.number().min(0).precision(2).allow(null, ''),
  rateChangeReason: Joi.string().trim().allow('', null),
  rateEffectiveDate: Joi.alternatives().try(Joi.date(), Joi.string()).allow(null, ''),
  rateChangeSource: Joi.string().valid('Product Master', 'Sales Order Booking', 'Order Received', null, '').allow(null, ''),
  rateChangeRef: Joi.string().trim().allow('', null),
  gsmChangeReason: Joi.string().trim().allow('', null),
  gsmEffectiveDate: Joi.alternatives().try(Joi.date(), Joi.string()).allow(null, ''),
  gsmChangeSource: Joi.string().valid('Product Master', 'Sales Order Booking', 'Order Received', null, '').allow(null, ''),
  gsmChangeRef: Joi.string().trim().allow('', null),
  status: patterns.status,
});

module.exports = {
  createProductSchema,
  updateProductSchema,
};

