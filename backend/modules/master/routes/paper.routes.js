const express = require('express');
const router = express.Router();
const paperController = require('../controllers/paper.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createPaperSchema, updatePaperSchema } = require('../validators/paper.validator');
const { idParamSchema } = require('../../../validators');
const dropdownHandler = require('../../../core/utils/dropdownHandler');
const paperService = require('../services/paper.service');

/**
 * Paper Routes
 * Base path: /admin/paper
 *
 * All routes require authentication (applied at aggregator level)
 */

// Create paper
router.post('/',
  checkPermission('paper_create'),
  validate(createPaperSchema),
  paperController.create
);

// Light list for dropdowns: active rows (status=all adds inactive), only the fields forms read - must be before /:id
router.get('/dropdown',
  checkPermission('authenticated'),
  dropdownHandler(paperService, 'Papers')
);

// Get all papers
router.get('/',
  checkPermission('authenticated'),
  paperController.getAll
);

// Get paper by ID
router.get('/:id',
  checkPermission('paper_read'),
  validateParams(idParamSchema),
  paperController.getById
);

// Update paper
router.put('/:id',
  checkPermission('paper_update'),
  validateParams(idParamSchema),
  validate(updatePaperSchema),
  paperController.update
);

// Partial update paper
router.patch('/:id',
  checkPermission('paper_update'),
  validateParams(idParamSchema),
  validate(updatePaperSchema),
  paperController.update
);

// Delete paper (soft delete)
router.delete('/:id',
  checkPermission('paper_delete'),
  validateParams(idParamSchema),
  paperController.delete
);

module.exports = router;
