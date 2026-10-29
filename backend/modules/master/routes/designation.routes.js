const express = require('express');
const router = express.Router();
const designationController = require('../controllers/designation.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createDesignationSchema, updateDesignationSchema } = require('../validators/designation.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const designationService = require('../services/designation.service');

/**
 * Designation Routes
 * Base path: /admin/designation
 *
 * All routes require authentication (applied at aggregator level)
 */

// Create designation
router.post('/',
  checkPermission('designation_create'),
  validate(createDesignationSchema),
  designationController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(designationService, 'Designations')
);

// Get all designations
router.get('/',
  checkPermission('authenticated'),
  designationController.getAll
);

// Get designation by ID
router.get('/:id',
  checkPermission('designation_read'),
  validateParams(idParamSchema),
  designationController.getById
);

// Update designation
router.put('/:id',
  checkPermission('designation_update'),
  validateParams(idParamSchema),
  validate(updateDesignationSchema),
  designationController.update
);

// Partial update designation
router.patch('/:id',
  checkPermission('designation_update'),
  validateParams(idParamSchema),
  validate(updateDesignationSchema),
  designationController.update
);

// Delete designation (soft delete)
router.delete('/:id',
  checkPermission('designation_delete'),
  validateParams(idParamSchema),
  designationController.delete
);

module.exports = router;
