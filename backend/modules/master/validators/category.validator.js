const { Joi, patterns } = require('../../../validators');

/**
 * Create category validation schema
 */
const createCategorySchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Category name is required',
  }),
  code: Joi.string().allow('', null),
  allowedPaperTypes: Joi.array().items(patterns.objectId).min(1).required().messages({
    'array.min': 'At least one paper type must be selected',
    'any.required': 'Map Paper Type is required',
  }),
  status: patterns.status.default(1),
});

/**
 * Update category validation schema
 */
const updateCategorySchema = Joi.object({
  name: patterns.name,
  code: Joi.string().allow('', null),
  allowedPaperTypes: Joi.array().items(patterns.objectId).min(1).messages({
    'array.min': 'At least one paper type must be selected',
  }),
  status: patterns.status,
});

module.exports = {
  createCategorySchema,
  updateCategorySchema,
};
