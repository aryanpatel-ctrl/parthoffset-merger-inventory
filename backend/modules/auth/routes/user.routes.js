const express = require('express');
const router = express.Router();
// Import from module-local folders (full migration)
const userController = require('../controllers/user.controller');
const { checkPermission } = require('../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const {
  createUserSchema,
  updateUserSchema,
  changePasswordSchema,
  updatePermissionsSchema,
} = require('../validators/user.validator');
const { idParamSchema } = require('../../../validators');

/**
 * User Routes
 * Base path: /admin/user
 *
 * All routes require authentication (applied at aggregator level)
 */

// Change password (self) - must be before /:id routes
router.post('/change-password',
  checkPermission('authenticated'),
  validate(changePasswordSchema),
  userController.changePassword
);

// Get users for dropdown (active users only) - must be before /:id routes
router.get('/dropdown',
  checkPermission('authenticated'),
  userController.getDropdown
);

// Create user
router.post('/',
  checkPermission('user_create'),
  validate(createUserSchema),
  userController.create
);

// Get all users
router.get('/',
  checkPermission('user_read'),
  userController.getAll
);

// Get user by ID
router.get('/:id',
  checkPermission('user_read'),
  validateParams(idParamSchema),
  userController.getById
);

// Update user
router.put('/:id',
  checkPermission('user_update'),
  validateParams(idParamSchema),
  validate(updateUserSchema),
  userController.update
);

// Partial update user
router.patch('/:id',
  checkPermission('user_update'),
  validateParams(idParamSchema),
  validate(updateUserSchema),
  userController.update
);

// Delete user (soft delete)
router.delete('/:id',
  checkPermission('user_delete'),
  validateParams(idParamSchema),
  userController.delete
);

// Reset user password (admin action)
router.post('/:id/reset-password',
  checkPermission('user_update'),
  validateParams(idParamSchema),
  userController.resetPassword
);

// Update user permissions
router.put('/:id/permissions',
  checkPermission('user_update'),
  validateParams(idParamSchema),
  validate(updatePermissionsSchema),
  userController.updatePermissions
);

// Invalidate user sessions
router.post('/:id/invalidate-sessions',
  checkPermission('user_update'),
  validateParams(idParamSchema),
  userController.invalidateSessions
);

module.exports = router;
