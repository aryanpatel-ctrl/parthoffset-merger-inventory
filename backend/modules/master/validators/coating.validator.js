const { Joi, patterns } = require('../../../validators');

/**
 * Create coating validation schema
 */
const createCoatingSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Coating name is required',
  }),
  status: patterns.status.default(1),
});

/**
 * Update coating validation schema
 */
const updateCoatingSchema = Joi.object({
  name: patterns.name,
  status: patterns.status,
});

module.exports = {
  createCoatingSchema,
  updateCoatingSchema,
};
