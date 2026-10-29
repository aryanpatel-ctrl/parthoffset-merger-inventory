const { Joi, patterns } = require('../../../validators');

/**
 * Create binding validation schema
 */
const createBindingSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update binding validation schema
 */
const updateBindingSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status,
});

module.exports = {
  createBindingSchema,
  updateBindingSchema,
};
