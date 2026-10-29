const express = require('express');
const router = express.Router();

// Controller
const grnController = require('../controllers/grn.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const grnValidator = require('../validators/grn.validator');

// Quality check (complete / reset / skip) is its own right, grn_qc (user decision 2026-10-24: the receiver is not the
// inspector). Roles set up before grn_qc existed keep QC through grn_update until scripts/add-grn-qc-permission.js
// has given grn_qc to the inspector roles; whoever received a GRN passes its QC only with the own right grn_qcOwn
// ("QC own receipt", grn.service assertNotReceiver).
const QC_RIGHT = ['grn_qc', 'grn_update'];
// Changing what was received (draft GRN) or deleting the draft is the receiver's job: grn_update AND grn_create
const receiverRight = [checkPermission('grn_update'), checkPermission('grn_create')];
/**
 * Whether the user also holds `permission` (the route rule: checkPermission), kept on req.mayPost without refusing.
 * The service decides with it once it has read the GRN's status in its own transaction: a status read here could
 * change before the service reads it (posted by someone else in between).
 */
const noteRight = (permission) => (req, res, next) => checkPermission(permission)(req, res, (error) => {
  req.mayPost = !error;
  next();
});

// ============================================
// GOODS RECEIPT NOTE (GRN) ROUTES
// Base path: /admin/inventory/grn
// ============================================

// Get GRNs pending QC
router.get('/pending-qc',
  checkPermission('grn_read'),
  grnController.getPendingQC
);

// Get GRNs ready to post
router.get('/ready-to-post',
  checkPermission('grn_read'),
  grnController.getReadyToPost
);

// Get GRNs by PO
router.get('/by-po/:poId',
  checkPermission('grn_read'),
  validateParams(grnValidator.poIdParamSchema),
  grnController.getByPurchaseOrder
);

// Get GRNs by supplier
router.get('/by-supplier/:supplierId',
  checkPermission('grn_read'),
  validateParams(grnValidator.supplierIdParamSchema),
  grnController.getBySupplier
);

// Get GRN statistics for KPI cards
router.get('/stats',
  checkPermission('grn_read'),
  grnController.getStats
);

// Counts per status for the GRN and Quality Check list buttons
router.get('/counts',
  checkPermission('grn_read'),
  grnController.getCounts
);

// Standard CRUD
router.post('/',
  checkPermission('grn_create'),
  validate(grnValidator.createSchema),
  grnController.create
);

router.get('/',
  checkPermission('grn_read'),
  grnController.getAll
);

router.get('/:id',
  checkPermission('grn_read'),
  validateParams(grnValidator.idParamSchema),
  grnController.getById
);

router.put('/:id',
  checkPermission('grn_update'),
  // (draft: also grn_create, checked by the service with a clear message; pending QC: attachments only)
  validateParams(grnValidator.idParamSchema),
  validate(grnValidator.updateSchema),
  grnController.update
);

router.delete('/:id',
  ...receiverRight,
  validateParams(grnValidator.idParamSchema),
  grnController.remove
);

// QC workflow
router.post('/:id/submit-qc',
  checkPermission('grn_update'),
  validateParams(grnValidator.idParamSchema),
  grnController.submitForQC
);

router.post('/:id/complete-qc',
  checkPermission(QC_RIGHT),
  validateParams(grnValidator.idParamSchema),
  validate(grnValidator.completeQCSchema),
  grnController.completeQualityCheck
);

router.post('/:id/skip-qc',
  checkPermission(QC_RIGHT),
  validateParams(grnValidator.idParamSchema),
  grnController.skipQC
);

// Post to inventory - CRITICAL
router.post('/:id/post',
  checkPermission('grn_post'),
  validateParams(grnValidator.idParamSchema),
  grnController.postToInventory
);

// Cancel: before posting needs grn_update; a posted GRN (its stock is taken back out) also needs grn_post, checked by
// the service on the status it reads in its transaction
router.post('/:id/cancel',
  checkPermission('grn_update'),
  validateParams(grnValidator.idParamSchema),
  validate(grnValidator.cancelSchema),
  noteRight('grn_post'),
  grnController.cancel
);

// Amend a cancelled GRN (new draft <number>-1 for the cancelled quantities)
router.post('/:id/amend',
  checkPermission('grn_create'),
  validateParams(grnValidator.idParamSchema),
  grnController.amend
);

// Reset QC - Revert from qc_passed/qc_failed back to pending_qc
router.post('/:id/reset-qc',
  checkPermission(QC_RIGHT),
  validateParams(grnValidator.idParamSchema),
  grnController.resetQC
);

module.exports = router;
