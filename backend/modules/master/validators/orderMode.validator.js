const { Joi, patterns } = require('../../../validators');

/**
 * Create order mode validation schema
 */
const createOrderModeSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Order mode name is required',
  }),
  status: patterns.status.default(1),
});

/**
 * Update order mode validation schema
 */
const updateOrderModeSchema = Joi.object({
  name: patterns.name,
  status: patterns.status,
});

module.exports = {
  createOrderModeSchema,
  updateOrderModeSchema,
};
