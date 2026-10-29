const express = require('express');
const router = express.Router();

// Controller
const stockAdjustmentController = require('../controllers/stockAdjustment.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const stockAdjustmentValidator = require('../validators/stockAdjustment.validator');

/**
 * Whether the user also holds `permission` (the route rule: checkPermission), kept on req.mayPost without refusing.
 * The service decides with it once it has read the adjustment's status in its own transaction: a status read here
 * could change before the service reads it (posted by someone else in between).
 */
const noteRight = (permission) => (req, res, next) => checkPermission(permission)(req, res, (error) => {
  req.mayPost = !error;
  next();
});

// ============================================
// STOCK ADJUSTMENT ROUTES
// Base path: /admin/inventory/adjustments
// ============================================

// Get pending approvals
router.get('/pending-approvals',
  checkPermission('stockAdjustment_approve'),
  stockAdjustmentController.getPendingApprovals
);

// Get summary by reason code
router.get('/summary-by-reason',
  checkPermission('stockAdjustment_read'),
  stockAdjustmentController.getSummaryByReason
);

// Get adjustments by audit
router.get('/by-audit/:auditId',
  checkPermission('stockAdjustment_read'),
  validateParams(stockAdjustmentValidator.auditIdParamSchema),
  stockAdjustmentController.getByAudit
);

// Standard CRUD
router.post('/',
  checkPermission('stockAdjustment_create'),
  validate(stockAdjustmentValidator.createSchema),
  stockAdjustmentController.create
);

router.get('/',
  checkPermission('stockAdjustment_read'),
  stockAdjustmentController.getAll
);

// Counts per status for the list's status buttons
router.get('/counts',
  checkPermission('stockAdjustment_read'),
  stockAdjustmentController.getCounts
);

router.get('/:id',
  checkPermission('stockAdjustment_read'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.getById
);

router.put('/:id',
  checkPermission('stockAdjustment_update'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  validate(stockAdjustmentValidator.updateSchema),
  stockAdjustmentController.update
);

router.delete('/:id',
  checkPermission('stockAdjustment_delete'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.remove
);

// Workflow actions
router.post('/:id/submit',
  checkPermission('stockAdjustment_update'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.submitForApproval
);

router.post('/:id/approve',
  checkPermission('stockAdjustment_approve'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.approve
);

router.post('/:id/reject',
  checkPermission('stockAdjustment_approve'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  validate(stockAdjustmentValidator.rejectSchema),
  stockAdjustmentController.reject
);

router.post('/:id/post',
  checkPermission('stockAdjustment_post'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.postToInventory
);

// Cancel: before posting needs stockAdjustment_update; a posted one (its stock movements are reversed) also
// needs stockAdjustment_post, checked by the service on the status it reads in its transaction
router.post('/:id/cancel',
  checkPermission('stockAdjustment_update'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  validate(stockAdjustmentValidator.cancelSchema),
  noteRight('stockAdjustment_post'),
  stockAdjustmentController.cancel
);

// Amend a cancelled adjustment (new draft <number>-1)
router.post('/:id/amend',
  checkPermission('stockAdjustment_create'),
  validateParams(stockAdjustmentValidator.idParamSchema),
  stockAdjustmentController.amend
);

module.exports = router;
