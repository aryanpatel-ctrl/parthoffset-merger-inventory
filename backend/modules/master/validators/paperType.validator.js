const { Joi, patterns } = require('../../../validators');

/**
 * Create paper type validation schema
 */
const createPaperTypeSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Paper type name is required',
  }),
  code: Joi.string().trim().max(50).allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update paper type validation schema
 */
const updatePaperTypeSchema = Joi.object({
  name: patterns.name,
  code: Joi.string().trim().max(50).allow('', null),
  status: patterns.status,
});

module.exports = {
  createPaperTypeSchema,
  updatePaperTypeSchema,
};
