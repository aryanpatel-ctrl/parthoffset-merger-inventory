const express = require('express');
const router = express.Router();

// Controller
const debitNoteController = require('../controllers/debitNote.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const debitNoteValidator = require('../validators/debitNote.validator');

// ============================================
// DEBIT NOTE ROUTES
// Base path: /admin/inventory/debit-note
// ============================================

// Get pending notes
router.get(
  '/pending',
  checkPermission('debitNote_read'),
  debitNoteController.getPending
);

// Get statistics
router.get(
  '/stats',
  checkPermission('debitNote_read'),
  debitNoteController.getStats
);

// Counts per status for the list's status buttons
router.get(
  '/counts',
  checkPermission('debitNote_read'),
  debitNoteController.getCounts
);

// Get notes by vendor
router.get(
  '/by-vendor/:vendorId',
  checkPermission('debitNote_read'),
  validateParams(debitNoteValidator.vendorIdParamSchema),
  debitNoteController.getByVendor
);

// Get note by purchase return
router.get(
  '/by-purchase-return/:prId',
  checkPermission('debitNote_read'),
  validateParams(debitNoteValidator.prIdParamSchema),
  debitNoteController.getByPurchaseReturn
);

// Standard CRUD
router.get(
  '/',
  checkPermission('debitNote_read'),
  debitNoteController.getAll
);

router.get(
  '/:id',
  checkPermission('debitNote_read'),
  validateParams(debitNoteValidator.idParamSchema),
  debitNoteController.getById
);

// Manual creation is refused (debit notes come from purchase returns); kept so old clients get a clear message
router.post(
  '/',
  checkPermission('debitNote_create'),
  debitNoteController.create
);

router.put(
  '/:id',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  validate(debitNoteValidator.updateSchema),
  debitNoteController.update
);

router.delete(
  '/:id',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  debitNoteController.remove
);

// Workflow actions
router.post(
  '/:id/send',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  debitNoteController.send
);

router.post(
  '/:id/accept',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  debitNoteController.accept
);

router.post(
  '/:id/settle',
  checkPermission('debitNote_settle'),
  validateParams(debitNoteValidator.idParamSchema),
  validate(debitNoteValidator.settleSchema),
  debitNoteController.settle
);

router.post(
  '/:id/dispute',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  validate(debitNoteValidator.disputeSchema),
  debitNoteController.dispute
);

// Settle a dispute: { action: 'accept' | 'cancel', reason } (cancel reopens its purchase return)
router.post(
  '/:id/resolve-dispute',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  validate(debitNoteValidator.resolveDisputeSchema),
  debitNoteController.resolveDispute
);

router.post(
  '/:id/cancel',
  checkPermission('debitNote_update'),
  validateParams(debitNoteValidator.idParamSchema),
  validate(debitNoteValidator.cancelSchema),
  debitNoteController.cancel
);

module.exports = router;
