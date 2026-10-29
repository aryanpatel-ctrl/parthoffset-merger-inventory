const express = require('express');
const router = express.Router();

// Controller
const materialIssueController = require('../controllers/materialIssue.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const materialIssueValidator = require('../validators/materialIssue.validator');

// ============================================
// MATERIAL ISSUE ROUTES
// Base path: /admin/inventory/material-issue
// ============================================

// Get pending issues (draft)
router.get('/pending',
  checkPermission('materialIssue_read'),
  materialIssueController.getPendingIssues
);

// Get issues with pending returns
router.get('/pending-returns',
  checkPermission('materialIssue_read'),
  materialIssueController.getIssuesWithPendingReturns
);

// Get issues by Job Card
router.get('/by-job-card/:jobCardId',
  checkPermission('materialIssue_read'),
  validateParams(materialIssueValidator.jobCardIdParamSchema),
  materialIssueController.getByJobCard
);

// Get issues by MR
router.get('/by-mr/:mrId',
  checkPermission('materialIssue_read'),
  validateParams(materialIssueValidator.mrIdParamSchema),
  materialIssueController.getByMaterialRequisition
);

// Get Material Issue statistics for KPI cards
router.get('/stats',
  checkPermission('materialIssue_read'),
  materialIssueController.getStats
);

// Counts per status for the list's status buttons
router.get('/counts',
  checkPermission('materialIssue_read'),
  materialIssueController.getCounts
);

// Standard CRUD
router.post('/',
  checkPermission('materialIssue_create'),
  validate(materialIssueValidator.createSchema),
  materialIssueController.create
);

router.get('/',
  checkPermission('materialIssue_read'),
  materialIssueController.getAll
);

router.get('/:id',
  checkPermission('materialIssue_read'),
  validateParams(materialIssueValidator.idParamSchema),
  materialIssueController.getById
);

router.put('/:id',
  checkPermission('materialIssue_update'),
  validateParams(materialIssueValidator.idParamSchema),
  validate(materialIssueValidator.updateSchema),
  materialIssueController.update
);

router.delete('/:id',
  checkPermission('materialIssue_update'),
  validateParams(materialIssueValidator.idParamSchema),
  materialIssueController.remove
);

// Workflow actions
router.post('/:id/issue',
  checkPermission('materialIssue_issue'),
  validateParams(materialIssueValidator.idParamSchema),
  materialIssueController.confirmIssue
);

router.post('/:id/return',
  checkPermission('materialIssue_issue'),
  validateParams(materialIssueValidator.idParamSchema),
  validate(materialIssueValidator.returnSchema),
  materialIssueController.recordReturn
);

// Cancel one return from the floor (returnIndex = its position in the issue's returns, 0 = the first): its goods
// go out to the floor again; refused once they were used. Then the issue itself can be cancelled.
router.post('/:id/returns/:returnIndex/cancel',
  checkPermission('materialIssue_cancel'),
  validateParams(materialIssueValidator.returnIndexParamSchema),
  validate(materialIssueValidator.cancelReturnSchema),
  materialIssueController.cancelReturn
);

router.post('/:id/cancel',
  checkPermission('materialIssue_cancel'),
  validateParams(materialIssueValidator.idParamSchema),
  validate(materialIssueValidator.cancelSchema),
  materialIssueController.cancel
);

// Amend a cancelled issue (new draft <number>-1)
router.post('/:id/amend',
  checkPermission('materialIssue_create'),
  validateParams(materialIssueValidator.idParamSchema),
  materialIssueController.amend
);

module.exports = router;
