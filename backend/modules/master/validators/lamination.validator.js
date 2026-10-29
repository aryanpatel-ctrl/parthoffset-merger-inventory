const { Joi, patterns } = require('../../../validators');

/**
 * Create lamination validation schema
 */
const createLaminationSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update lamination validation schema
 */
const updateLaminationSchema = Joi.object({
  name: patterns.name.allow('', null),
  status: patterns.status,
});

module.exports = {
  createLaminationSchema,
  updateLaminationSchema,
};
