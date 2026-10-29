const { Joi, patterns } = require('../../../validators');

const alphanumericPattern = /^[A-Za-z0-9\s]*$/;

/**
 * Create paper validation schema
 */
const createPaperSchema = Joi.object({
  stockUom: Joi.string().trim().max(20).allow('', null),
  purchaseUoms: Joi.array().items(Joi.object({ uom: Joi.string().trim().max(20).required(), conversionFactor: Joi.number().positive().required() })).max(20),
  hsnCode: Joi.string().trim().max(8).allow('', null),
  quality: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  gsm: Joi.number().integer().min(0).max(999).allow(null),
  mill: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  finish: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  sizeWidth: Joi.string().trim().max(50).allow('', null),
  sizeLength: Joi.string().trim().max(50).allow('', null),
  caliper: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  packing: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  unitPerPacking: Joi.string().trim().max(50).allow('', null),
  purchaseRate: Joi.string().trim().max(50).allow('', null),
  purchaseRateType: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  purchaseRateUom: Joi.string().trim().max(20).allow('', null),
  rateToCharge: Joi.string().trim().max(50).allow('', null),
  otherStockCode: Joi.string().trim().max(100).allow('', null),
  reOrderQty: Joi.string().trim().max(50).allow('', null),
  isStandardPaper: Joi.string().trim().max(10).allow('', null),
  minimumStockLevel: Joi.string().trim().max(50).allow('', null),
  productGroupName: Joi.string().trim().max(100).allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update paper validation schema
 */
const updatePaperSchema = Joi.object({
  stockUom: Joi.string().trim().max(20).allow('', null),
  purchaseUoms: Joi.array().items(Joi.object({ uom: Joi.string().trim().max(20).required(), conversionFactor: Joi.number().positive().required() })).max(20),
  hsnCode: Joi.string().trim().max(8).allow('', null),
  quality: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  gsm: Joi.number().integer().min(0).max(999).allow(null),
  mill: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  finish: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  sizeWidth: Joi.string().trim().max(50).allow('', null),
  sizeLength: Joi.string().trim().max(50).allow('', null),
  caliper: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  packing: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  unitPerPacking: Joi.string().trim().max(50).allow('', null),
  purchaseRate: Joi.string().trim().max(50).allow('', null),
  purchaseRateType: Joi.string().trim().max(50).pattern(alphanumericPattern).allow('', null),
  purchaseRateUom: Joi.string().trim().max(20).allow('', null),
  rateToCharge: Joi.string().trim().max(50).allow('', null),
  otherStockCode: Joi.string().trim().max(100).allow('', null),
  reOrderQty: Joi.string().trim().max(50).allow('', null),
  isStandardPaper: Joi.string().trim().max(10).allow('', null),
  minimumStockLevel: Joi.string().trim().max(50).allow('', null),
  productGroupName: Joi.string().trim().max(100).allow('', null),
  status: patterns.status,
});

module.exports = {
  createPaperSchema,
  updatePaperSchema,
};
