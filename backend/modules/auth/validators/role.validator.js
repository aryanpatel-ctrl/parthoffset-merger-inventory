const { Joi, patterns } = require('../../../validators');

/**
 * Create role validation schema
 * Note: roleId is auto-generated, not required in input
 */
const createRoleSchema = Joi.object({
  roleName: patterns.name.required().messages({
    'any.required': 'Role name is required',
  }),
  permissions: Joi.array().items(Joi.string().trim()).default([]),
  status: patterns.status.default(1),
});

/**
 * Update role validation schema
 */
const updateRoleSchema = Joi.object({
  roleName: patterns.name,
  permissions: Joi.array().items(Joi.string().trim()),
  status: patterns.status,
});

module.exports = {
  createRoleSchema,
  updateRoleSchema,
};
