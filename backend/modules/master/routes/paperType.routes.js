const express = require('express');
const router = express.Router();
const paperTypeController = require('../controllers/paperType.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createPaperTypeSchema, updatePaperTypeSchema } = require('../validators/paperType.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const paperTypeService = require('../services/paperType.service');

/**
 * PaperType Routes
 * Base path: /admin/paper-type
 *
 * All routes require authentication (applied at aggregator level)
 */

// Create paper type
router.post('/',
  checkPermission('paperType_create'),
  validate(createPaperTypeSchema),
  paperTypeController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(paperTypeService, 'Paper types')
);

// Get all paper types
router.get('/',
  checkPermission('authenticated'),
  paperTypeController.getAll
);

// Get paper type by ID
router.get('/:id',
  checkPermission('paperType_read'),
  validateParams(idParamSchema),
  paperTypeController.getById
);

// Update paper type
router.put('/:id',
  checkPermission('paperType_update'),
  validateParams(idParamSchema),
  validate(updatePaperTypeSchema),
  paperTypeController.update
);

// Partial update paper type
router.patch('/:id',
  checkPermission('paperType_update'),
  validateParams(idParamSchema),
  validate(updatePaperTypeSchema),
  paperTypeController.update
);

// Delete paper type (soft delete)
router.delete('/:id',
  checkPermission('paperType_delete'),
  validateParams(idParamSchema),
  paperTypeController.delete
);

module.exports = router;
