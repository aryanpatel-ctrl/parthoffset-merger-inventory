const { Joi, patterns } = require('../../../validators');

/**
 * Create offset die validation schema
 */
const createOffsetDieSchema = Joi.object({
  clientName: patterns.objectId.allow(null),
  toolCode: Joi.string().trim().max(100).allow('', null),
  toolName: Joi.string().trim().max(100).allow('', null),
  vendorName: patterns.objectId.allow(null),
  totalUps: Joi.string().trim().pattern(/^[1-9]\d*$/).required().messages({
    'string.pattern.base': 'Total Ups must be a positive whole number.',
    'any.required': 'Total Ups is required.',
  }),
  jobCardNo: Joi.string().trim().max(50).allow('', null),
  dieType: Joi.string().trim().max(50).allow('', null),
  remark: patterns.text.allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update offset die validation schema
 */
const updateOffsetDieSchema = Joi.object({
  clientName: patterns.objectId.allow(null),
  toolCode: Joi.string().trim().max(100).allow('', null),
  toolName: Joi.string().trim().max(100).allow('', null),
  vendorName: patterns.objectId.allow(null),
  totalUps: Joi.string().trim().pattern(/^[1-9]\d*$/).messages({
    'string.pattern.base': 'Total Ups must be a positive whole number.',
  }),
  jobCardNo: Joi.string().trim().max(50).allow('', null),
  dieType: Joi.string().trim().max(50).allow('', null),
  remark: patterns.text.allow('', null),
  status: patterns.status,
});

module.exports = {
  createOffsetDieSchema,
  updateOffsetDieSchema,
};
