const express = require('express');
const router = express.Router();
const categoryController = require('../controllers/category.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createCategorySchema, updateCategorySchema } = require('../validators/category.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const categoryService = require('../services/category.service');

/**
 * Category Routes
 * Base path: /admin/category
 *
 * All routes require authentication (applied at aggregator level)
 */

// Get allowed categories (for Order Received flow)
router.get('/allowed',
  checkPermission('authenticated'),
  categoryController.getAllowed
);

// Get all categories (admin - no restriction) - must be before /:id
router.get('/all',
  checkPermission('authenticated'),
  categoryController.getAll
);

// Create category
router.post('/',
  checkPermission('category_create'),
  validate(createCategorySchema),
  categoryController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(categoryService, 'Categories')
);

// Get all categories
router.get('/',
  checkPermission('authenticated'),
  categoryController.getAll
);

// Get category by ID
router.get('/:id',
  checkPermission('category_read'),
  validateParams(idParamSchema),
  categoryController.getById
);

// Update category
router.put('/:id',
  checkPermission('category_update'),
  validateParams(idParamSchema),
  validate(updateCategorySchema),
  categoryController.update
);

// Partial update category
router.patch('/:id',
  checkPermission('category_update'),
  validateParams(idParamSchema),
  validate(updateCategorySchema),
  categoryController.update
);

// Delete category (soft delete)
router.delete('/:id',
  checkPermission('category_delete'),
  validateParams(idParamSchema),
  categoryController.delete
);

module.exports = router;
