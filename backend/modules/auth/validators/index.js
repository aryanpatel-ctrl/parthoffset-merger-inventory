/**
 * Auth Module - Validators Index
 */

// Re-export from root validators for convenience
const { Joi, patterns, idParamSchema } = require('../../../validators');

// Module-specific validators
const userValidator = require('./user.validator');
const roleValidator = require('./role.validator');
const permissionValidator = require('./permission.validator');

module.exports = {
  // Root validator exports
  Joi,
  patterns,
  idParamSchema,
  // Module-specific validators
  userValidator,
  roleValidator,
  permissionValidator,
  // Individual schema exports for direct use
  ...userValidator,
  ...roleValidator,
  ...permissionValidator,
};
