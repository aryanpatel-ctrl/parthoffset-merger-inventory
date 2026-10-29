const { Joi, patterns } = require('../../../validators');

/**
 * Adjust stock validation schema
 */
const adjustStockSchema = Joi.object({
  stockId: patterns.objectId.required(),
  newQuantity: Joi.number().min(0).required(),
  reason: Joi.string().trim().max(500).required(),
});

/**
 * Update stock levels validation schema
 */
const updateLevelsSchema = Joi.object({
  minLevel: Joi.number().min(0).allow(null),
  maxLevel: Joi.number().min(0).allow(null),
  reorderLevel: Joi.number().min(0).allow(null),
});

/**
 * Add stock validation schema (used internally)
 */
const addStockSchema = Joi.object({
  itemType: Joi.string().valid('paper', 'ink', 'films', 'packing', 'other').required(),
  item: patterns.objectId,
  itemModel: Joi.string().valid('Paper', 'InkAndChemical'),
  itemCode: Joi.string().trim().max(50).allow('', null),
  itemName: Joi.string().trim().max(200).required(),
  specification: Joi.string().trim().max(200).allow('', null),
  location: patterns.objectId.allow(null),
  batchNumber: Joi.string().trim().max(50).allow('', null),
  quantity: Joi.number().min(0).required(),
  unit: Joi.string().trim().max(20).required(),
  rate: Joi.number().min(0).allow(null),
  transactionType: Joi.string().valid('grn', 'return', 'adjustment', 'job_work_in', 'opening'),
  referenceType: Joi.string(),
  referenceId: patterns.objectId,
  referenceNumber: Joi.string().trim().max(50),
  remarks: Joi.string().trim().max(500).allow('', null),
});

/**
 * Deduct stock validation schema (used internally)
 */
const deductStockSchema = Joi.object({
  stockId: patterns.objectId.required(),
  quantity: Joi.number().positive().required(),
  transactionType: Joi.string().valid('issue', 'adjustment', 'job_work_out'),
  referenceType: Joi.string(),
  referenceId: patterns.objectId,
  referenceNumber: Joi.string().trim().max(50),
  remarks: Joi.string().trim().max(500).allow('', null),
});

module.exports = {
  adjustStockSchema,
  updateLevelsSchema,
  addStockSchema,
  deductStockSchema,
};
