const { Joi, patterns } = require('../../../validators');

/**
 * Create inventory location validation schema
 */
const createLocationSchema = Joi.object({
  locationType: Joi.string().valid('warehouse', 'receiving', 'quarantine', 'production', 'at_vendor', 'in_transit', 'scrap'),
  locationCode: Joi.string().trim().max(20).allow('', null),
  warehouse: Joi.string().trim().max(100).required(),
  zone: Joi.string().trim().max(20).allow('', null),
  rack: Joi.string().trim().max(20).allow('', null),
  shelf: Joi.string().trim().max(20).allow('', null),
  bin: Joi.string().trim().max(20).allow('', null),
  capacity: Joi.number().min(0).allow(null),
  capacityUnit: Joi.string().trim().max(20).allow('', null),
  allowedItemTypes: Joi.array().items(
    Joi.string().valid('paper', 'ink', 'films', 'packing', 'other')
  ).allow(null),
  isActive: Joi.boolean().default(true),
  status: patterns.status.default(1),
});

/**
 * Update inventory location validation schema
 */
const updateLocationSchema = Joi.object({
  locationType: Joi.string().valid('warehouse', 'receiving', 'quarantine', 'production', 'at_vendor', 'in_transit', 'scrap'),
  locationCode: Joi.string().trim().max(20).allow('', null),
  warehouse: Joi.string().trim().max(100),
  zone: Joi.string().trim().max(20).allow('', null),
  rack: Joi.string().trim().max(20).allow('', null),
  shelf: Joi.string().trim().max(20).allow('', null),
  bin: Joi.string().trim().max(20).allow('', null),
  capacity: Joi.number().min(0).allow(null),
  capacityUnit: Joi.string().trim().max(20).allow('', null),
  allowedItemTypes: Joi.array().items(
    Joi.string().valid('paper', 'ink', 'films', 'packing', 'other')
  ).allow(null),
  isActive: Joi.boolean(),
  status: patterns.status,
});

module.exports = {
  createLocationSchema,
  updateLocationSchema,
};
