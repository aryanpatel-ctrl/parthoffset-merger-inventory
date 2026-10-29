const { Joi, patterns } = require('../../../validators');

/**
 * Create pesting validation schema
 */
const createPestingSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update pesting validation schema
 */
const updatePestingSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status,
});

module.exports = {
  createPestingSchema,
  updatePestingSchema,
};
