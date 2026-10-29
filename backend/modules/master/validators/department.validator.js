const { Joi, patterns } = require('../../../validators');

/**
 * Create department validation schema
 */
const createDepartmentSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'Department name is required',
  }),
  status: patterns.status.default(1),
});

/**
 * Update department validation schema
 */
const updateDepartmentSchema = Joi.object({
  name: patterns.name,
  status: patterns.status,
});

module.exports = {
  createDepartmentSchema,
  updateDepartmentSchema,
};
