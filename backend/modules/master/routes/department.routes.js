const express = require('express');
const router = express.Router();
const departmentController = require('../controllers/department.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createDepartmentSchema, updateDepartmentSchema } = require('../validators/department.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const departmentService = require('../services/department.service');

/**
 * Department Routes
 * Base path: /admin/department
 *
 * All routes require authentication (applied at aggregator level)
 */

// Create department
router.post('/',
  checkPermission('department_create'),
  validate(createDepartmentSchema),
  departmentController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(departmentService, 'Departments')
);

// Get all departments
router.get('/',
  checkPermission('authenticated'),
  departmentController.getAll
);

// Get department by ID
router.get('/:id',
  checkPermission('department_read'),
  validateParams(idParamSchema),
  departmentController.getById
);

// Update department
router.put('/:id',
  checkPermission('department_update'),
  validateParams(idParamSchema),
  validate(updateDepartmentSchema),
  departmentController.update
);

// Partial update department
router.patch('/:id',
  checkPermission('department_update'),
  validateParams(idParamSchema),
  validate(updateDepartmentSchema),
  departmentController.update
);

// Delete department (soft delete)
router.delete('/:id',
  checkPermission('department_delete'),
  validateParams(idParamSchema),
  departmentController.delete
);

module.exports = router;
