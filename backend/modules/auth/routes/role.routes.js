const express = require('express');
const router = express.Router();
// Import from module-local folders (full migration)
const roleController = require('../controllers/role.controller');
const { checkPermission } = require('../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createRoleSchema, updateRoleSchema } = require('../validators/role.validator');
const { idParamSchema, Joi } = require('../../../validators');

/**
 * Role Routes
 * Base path: /admin/role
 *
 * All routes require authentication (applied at aggregator level)
 */

// Permissions array schema for add/remove operations
const permissionsBodySchema = Joi.object({
  permissions: Joi.array().items(Joi.string().trim()).required(),
});

// Create role
router.post('/',
  checkPermission('role_create'),
  validate(createRoleSchema),
  roleController.create
);

// Get all roles
router.get('/',
  checkPermission('role_read'),
  roleController.getAll
);

// Get role by ID
router.get('/:id',
  checkPermission('role_read'),
  validateParams(idParamSchema),
  roleController.getById
);

// Update role
router.put('/:id',
  checkPermission('role_update'),
  validateParams(idParamSchema),
  validate(updateRoleSchema),
  roleController.update
);

// Partial update role
router.patch('/:id',
  checkPermission('role_update'),
  validateParams(idParamSchema),
  validate(updateRoleSchema),
  roleController.update
);

// Delete role (soft delete)
router.delete('/:id',
  checkPermission('role_delete'),
  validateParams(idParamSchema),
  roleController.delete
);

// Get role permissions
router.get('/:id/permissions',
  checkPermission('role_read'),
  validateParams(idParamSchema),
  roleController.getPermissions
);

// Add permissions to role
router.post('/:id/permissions',
  checkPermission('role_update'),
  validateParams(idParamSchema),
  validate(permissionsBodySchema),
  roleController.addPermissions
);

// Remove permissions from role
router.delete('/:id/permissions',
  checkPermission('role_update'),
  validateParams(idParamSchema),
  validate(permissionsBodySchema),
  roleController.removePermissions
);

module.exports = router;
