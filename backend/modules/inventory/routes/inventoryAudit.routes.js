const express = require('express');
const router = express.Router();

// Controller
const inventoryAuditController = require('../controllers/inventoryAudit.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const inventoryAuditValidator = require('../validators/inventoryAudit.validator');

// ============================================
// INVENTORY AUDIT ROUTES
// Base path: /admin/inventory/audits
// ============================================

// Get audits pending review
router.get('/pending-review',
  checkPermission('inventoryAudit_approve'),
  inventoryAuditController.getPendingReview
);

// Get in-progress audits
router.get('/in-progress',
  checkPermission('inventoryAudit_read'),
  inventoryAuditController.getInProgress
);

// Standard CRUD
router.post('/',
  checkPermission('inventoryAudit_create'),
  validate(inventoryAuditValidator.createSchema),
  inventoryAuditController.create
);

router.get('/',
  checkPermission('inventoryAudit_read'),
  inventoryAuditController.getAll
);

router.get('/:id',
  checkPermission('inventoryAudit_read'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.getById
);

router.put('/:id',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  validate(inventoryAuditValidator.updateSchema),
  inventoryAuditController.update
);

router.delete('/:id',
  checkPermission('inventoryAudit_delete'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.remove
);

// Audit lifecycle
router.post('/:id/initialize',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.initializeAudit
);

router.post('/:id/start',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.startAudit
);

// Count recording
router.post('/:id/count/:itemIndex',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idItemIndexParamSchema),
  validate(inventoryAuditValidator.recordCountSchema),
  inventoryAuditController.recordCount
);

router.post('/:id/recount/:itemIndex',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idItemIndexParamSchema),
  validate(inventoryAuditValidator.recordRecountSchema),
  inventoryAuditController.recordRecount
);

router.post('/:id/bulk-count',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  validate(inventoryAuditValidator.bulkCountSchema),
  inventoryAuditController.bulkRecordCounts
);

// Review workflow
router.post('/:id/submit',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.submitForReview
);

router.post('/:id/complete',
  checkPermission('inventoryAudit_approve'),
  validateParams(inventoryAuditValidator.idParamSchema),
  validate(inventoryAuditValidator.completeReviewSchema),
  inventoryAuditController.completeReview
);

// Generate adjustments from variance
router.post('/:id/generate-adjustments',
  checkPermission('inventoryAudit_approve'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.generateAdjustments
);

// Get variance summary
router.get('/:id/variance-summary',
  checkPermission('inventoryAudit_read'),
  validateParams(inventoryAuditValidator.idParamSchema),
  inventoryAuditController.getVarianceSummary
);

router.post('/:id/cancel',
  checkPermission('inventoryAudit_update'),
  validateParams(inventoryAuditValidator.idParamSchema),
  validate(inventoryAuditValidator.cancelSchema),
  inventoryAuditController.cancel
);

module.exports = router;
