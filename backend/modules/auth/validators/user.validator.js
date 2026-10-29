const { Joi, patterns } = require('../../../validators');

/**
 * Create user validation schema
 * Note: userName and password are auto-generated if not provided
 */
const createUserSchema = Joi.object({
  name: patterns.name.required().messages({
    'any.required': 'User name is required',
  }),
  email: patterns.email.required().messages({
    'any.required': 'Email is required',
  }),
  userName: Joi.string().trim().min(3).max(50).allow('', null),
  number: patterns.phone.allow('', null),
  department: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  designation: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  companyId: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  roles: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.object())).default([]),
  extraPermissions: Joi.array().items(Joi.string().trim()).default([]),
  revokedPermissions: Joi.array().items(Joi.string().trim()).default([]),
  profileImage: Joi.string().allow('', null),
  status: patterns.status.default(1),
  // Password is optional - will be auto-generated if not provided
  password: patterns.password.allow('', null),
}).unknown(true);

/**
 * Update user validation schema
 */
const updateUserSchema = Joi.object({
  name: patterns.name,
  email: patterns.email,
  userName: Joi.string().trim().min(3).max(50).allow('', null),
  number: patterns.phone.allow('', null),
  department: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  designation: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  companyId: Joi.alternatives().try(patterns.objectId, Joi.object()).allow(null),
  roles: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.object())),
  extraPermissions: Joi.array().items(Joi.string().trim()),
  revokedPermissions: Joi.array().items(Joi.string().trim()),
  profileImage: Joi.string().allow('', null),
  status: patterns.status,
  // Password update - if provided, will be hashed
  password: patterns.password.allow('', null),
}).unknown(true);

/**
 * Change password validation schema
 */
const changePasswordSchema = Joi.object({
  currentPassword: patterns.password.required().messages({
    'any.required': 'Current password is required',
  }),
  newPassword: patterns.password.required().messages({
    'any.required': 'New password is required',
  }),
});

/**
 * Update permissions validation schema
 */
const updatePermissionsSchema = Joi.object({
  extraPermissions: Joi.array().items(Joi.string().trim()),
  revokedPermissions: Joi.array().items(Joi.string().trim()),
});

module.exports = {
  createUserSchema,
  updateUserSchema,
  changePasswordSchema,
  updatePermissionsSchema,
};
