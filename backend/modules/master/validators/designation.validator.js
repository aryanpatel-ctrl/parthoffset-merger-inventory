const { Joi, patterns } = require('../../../validators');

/**
 * Create designation validation schema
 */
const createDesignationSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Designation name is required',
  }),
  status: patterns.status.default(1),
});

/**
 * Update designation validation schema
 */
const updateDesignationSchema = Joi.object({
  name: patterns.name,
  status: patterns.status,
});

module.exports = {
  createDesignationSchema,
  updateDesignationSchema,
};
