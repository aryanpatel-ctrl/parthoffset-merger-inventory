const { Joi, patterns } = require('../../../validators');

/**
 * Create permission validation schema
 * Note: permissionName, permissionValue, moduleName, actionType are immutable after creation
 */
const createPermissionSchema = Joi.object({
  permissionName: patterns.name.required().messages({
    'any.required': 'Permission name is required',
  }),
  permissionValue: Joi.string().trim().required().messages({
    'any.required': 'Permission value is required',
  }),
  moduleName: Joi.string().trim().required().messages({
    'any.required': 'Module name is required',
  }),
  actionType: Joi.string().valid('read', 'create', 'update', 'delete').required().messages({
    'any.required': 'Action type is required',
    'any.only': 'Action type must be one of: read, create, update, delete',
  }),
  permissionCategory: Joi.string().valid('general', 'inventory').default('general').messages({
    'any.only': 'Permission category must be either general or inventory',
  }),
  description: patterns.text.allow('', null),
  isActive: patterns.boolean.default(true),
  // Legacy fields
  name: patterns.name.allow('', null),
  value: Joi.string().trim().allow('', null),
  status: patterns.status,
});

/**
 * Update permission validation schema
 * Only editable fields: description, isActive, status
 * Locked fields (permissionName, permissionValue, moduleName, actionType) cannot be updated
 */
const updatePermissionSchema = Joi.object({
  description: patterns.text.allow('', null),
  isActive: patterns.boolean,
  status: patterns.status,
  permissionCategory: Joi.forbidden(),
  // Legacy fields
  name: patterns.name.allow('', null),
  value: Joi.string().trim().allow('', null),
});

module.exports = {
  createPermissionSchema,
  updatePermissionSchema,
};
