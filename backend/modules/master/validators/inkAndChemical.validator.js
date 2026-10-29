const { Joi, patterns } = require('../../../validators');

/**
 * Create ink and chemical validation schema
 */
const createInkAndChemicalSchema = Joi.object({
  stockUom: Joi.string().trim().max(20).allow('', null),
  purchaseUoms: Joi.array().items(Joi.object({ uom: Joi.string().trim().max(20).required(), conversionFactor: Joi.number().positive().required() })).max(20),
  hsnCode: Joi.string().trim().max(8).allow('', null),
  materialName: Joi.string().trim().max(100).allow('', null),
  materialQuality: Joi.string().trim().max(100).allow('', null),
  packing: Joi.string().trim().max(100).allow('', null),
  unitSymbol: Joi.string().trim().max(20).allow('', null),
  supplierName: patterns.objectId.allow(null),
  density: Joi.string().trim().max(50).allow('', null),
  itemCode: Joi.string().trim().max(50).allow('', null),
  purchaseRate: Joi.string().trim().max(50).allow('', null),
  purchaseUnit: Joi.string().trim().max(50).allow('', null),
  purchaseRateUom: Joi.string().trim().max(20).allow('', null),
  estimatedRate: Joi.string().trim().max(50).allow('', null),
  reOrderQuantity: Joi.string().trim().max(50).allow('', null),
  minimumStockLevel: Joi.string().trim().max(50).allow('', null),
  productGroupName: Joi.string().trim().max(100).allow('', null),
  otherStockCode: Joi.string().trim().max(100).allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update ink and chemical validation schema
 */
const updateInkAndChemicalSchema = Joi.object({
  stockUom: Joi.string().trim().max(20).allow('', null),
  purchaseUoms: Joi.array().items(Joi.object({ uom: Joi.string().trim().max(20).required(), conversionFactor: Joi.number().positive().required() })).max(20),
  hsnCode: Joi.string().trim().max(8).allow('', null),
  materialName: Joi.string().trim().max(100).allow('', null),
  materialQuality: Joi.string().trim().max(100).allow('', null),
  packing: Joi.string().trim().max(100).allow('', null),
  unitSymbol: Joi.string().trim().max(20).allow('', null),
  supplierName: patterns.objectId.allow(null),
  density: Joi.string().trim().max(50).allow('', null),
  itemCode: Joi.string().trim().max(50).allow('', null),
  purchaseRate: Joi.string().trim().max(50).allow('', null),
  purchaseUnit: Joi.string().trim().max(50).allow('', null),
  purchaseRateUom: Joi.string().trim().max(20).allow('', null),
  estimatedRate: Joi.string().trim().max(50).allow('', null),
  reOrderQuantity: Joi.string().trim().max(50).allow('', null),
  minimumStockLevel: Joi.string().trim().max(50).allow('', null),
  productGroupName: Joi.string().trim().max(100).allow('', null),
  otherStockCode: Joi.string().trim().max(100).allow('', null),
  status: patterns.status,
});

module.exports = {
  createInkAndChemicalSchema,
  updateInkAndChemicalSchema,
};
