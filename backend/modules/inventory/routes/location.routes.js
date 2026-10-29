const express = require('express');
const router = express.Router();

// Controller
const inventoryLocationController = require('../controllers/inventoryLocation.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const { createLocationSchema, updateLocationSchema } = require('../validators/inventoryLocation.validator');
const { idParamSchema } = require('../../../validators');

// ============================================
// LOCATION ROUTES
// Base path: /admin/inventory/locations
// ============================================

// Get active locations for dropdown (no special permission needed)
router.get('/dropdown',
  checkPermission('authenticated'),
  inventoryLocationController.getActiveLocations
);

// Get locations grouped by warehouse
router.get('/grouped',
  checkPermission('inventoryLocation_read'),
  inventoryLocationController.getGroupedByWarehouse
);

// Standard CRUD for locations
router.post('/',
  checkPermission('inventoryLocation_create'),
  validate(createLocationSchema),
  inventoryLocationController.create
);

router.get('/',
  checkPermission('inventoryLocation_read'),
  inventoryLocationController.getAll
);

router.get('/:id',
  checkPermission('inventoryLocation_read'),
  validateParams(idParamSchema),
  inventoryLocationController.getById
);

router.put('/:id',
  checkPermission('inventoryLocation_update'),
  validateParams(idParamSchema),
  validate(updateLocationSchema),
  inventoryLocationController.update
);

router.patch('/:id',
  checkPermission('inventoryLocation_update'),
  validateParams(idParamSchema),
  validate(updateLocationSchema),
  inventoryLocationController.update
);

router.delete('/:id',
  checkPermission('inventoryLocation_delete'),
  validateParams(idParamSchema),
  inventoryLocationController.delete
);

// Toggle location active status
router.post('/:id/toggle-active',
  checkPermission('inventoryLocation_update'),
  validateParams(idParamSchema),
  inventoryLocationController.toggleActive
);

module.exports = router;
