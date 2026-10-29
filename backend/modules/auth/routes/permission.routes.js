const express = require('express');
const router = express.Router();
// Import from module-local folders (full migration)
const permissionController = require('../controllers/permission.controller');
const { checkPermission } = require('../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createPermissionSchema, updatePermissionSchema } = require('../validators/permission.validator');
const { idParamSchema } = require('../../../validators');

/**
 * Permission Routes
 * Base path: /admin/permission
 *
 * All routes require authentication (applied at aggregator level)
 */

// Get all permissions without pagination (must be before /:id route)
// Used for role edit page where all permissions need to be displayed
router.get('/all',
  checkPermission([
    'permission_read',
    'role_read',
    'role_create',
    'role_update',
    'user_read',
    'user_create',
    'user_update',
  ]),
  permissionController.getAllWithoutPagination
);

// // Get all permissions as a flat list (must be before /:id route)
// router.get('/flat',
//   checkPermission('permission_read'),
//   permissionController.getFlat
// );

// Get permissions grouped by module (must be before /:id route)
router.get('/grouped',
  checkPermission('permission_read'),
  permissionController.getGrouped
);

// Create permission
router.post('/',
  checkPermission('permission_create'),
  validate(createPermissionSchema),
  permissionController.create
);

// Get all permissions
router.get('/',
  checkPermission('permission_read'),
  permissionController.getAll
);

// Get permission by ID
router.get('/:id',
  checkPermission('permission_read'),
  validateParams(idParamSchema),
  permissionController.getById
);

// Update permission (only editable fields)
router.put('/:id',
  checkPermission('permission_update'),
  validateParams(idParamSchema),
  validate(updatePermissionSchema),
  permissionController.update
);

// Partial update permission
router.patch('/:id',
  checkPermission('permission_update'),
  validateParams(idParamSchema),
  validate(updatePermissionSchema),
  permissionController.update
);

// Delete permission (soft delete)
router.delete('/:id',
  checkPermission('permission_delete'),
  validateParams(idParamSchema),
  permissionController.delete
);

module.exports = router;
