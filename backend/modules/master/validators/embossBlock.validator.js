const { Joi, patterns } = require('../../../validators');

/**
 * Create EmbossBlock validation schema
 */
const createEmbossBlockSchema = Joi.object({
  clientName: patterns.objectId.allow(null),
  vendorName: patterns.objectId.allow(null),
  toolCode: Joi.string().trim().max(100).allow('', null),
  toolName: Joi.string().trim().max(200).allow('', null),
  totalUps: Joi.string().trim().pattern(/^[1-9]\d*$/).required().messages({
    'string.pattern.base': 'Total Ups must be a positive whole number.',
    'any.required': 'Total Ups is required.',
  }),
  jobCardNo: Joi.string().trim().max(100).allow('', null),
  ref: Joi.string().trim().max(200).allow('', null),
  remark: Joi.string().trim().max(500).allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update EmbossBlock validation schema
 */
const updateEmbossBlockSchema = Joi.object({
  clientName: patterns.objectId.allow(null),
  vendorName: patterns.objectId.allow(null),
  toolCode: Joi.string().trim().max(100).allow('', null),
  toolName: Joi.string().trim().max(200).allow('', null),
  totalUps: Joi.string().trim().pattern(/^[1-9]\d*$/).messages({
    'string.pattern.base': 'Total Ups must be a positive whole number.',
  }),
  jobCardNo: Joi.string().trim().max(100).allow('', null),
  ref: Joi.string().trim().max(200).allow('', null),
  remark: Joi.string().trim().max(500).allow('', null),
  status: patterns.status,
});

module.exports = {
  createEmbossBlockSchema,
  updateEmbossBlockSchema,
};
