const express = require('express');
const router = express.Router();

const quotationReviewController = require('../controllers/quotationReview.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const validator = require('../validators/quotationReview.validator');
const rfqValidator = require('../validators/vendorRFQ.validator');

// ============================================
// QUOTATION REVIEW (comparative statement, CS) ROUTES
// Base path: /admin/inventory/quotation-review
// (the buyer's "Send for Quotation Review" is POST /admin/inventory/rfq/:id/send-for-review)
// ============================================

const REVIEW = 'quotationReview_approve';
// Reading: the reviewers, and whoever may read reviews
const READ = ['quotationReview_read', REVIEW];

router.get('/', checkPermission(READ), quotationReviewController.getAll);
router.get('/counts', checkPermission(READ), quotationReviewController.getCounts);
router.get('/:id', checkPermission(READ), validateParams(validator.idParamSchema), quotationReviewController.getById);

// The reviewer's decision: the RFQ's own selection, run on the CS's RFQ
router.post('/:id/select',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(rfqValidator.selectQuoteSchema),
  quotationReviewController.select
);
router.post('/:id/undo-selection',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(validator.undoSelectionSchema),
  quotationReviewController.undoSelection
);
router.post('/:id/send-for-po',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(validator.sendForPoSchema),
  quotationReviewController.sendForPo
);
router.post('/:id/send-back',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(validator.sendBackSchema),
  quotationReviewController.sendBack
);
router.post('/:id/cancel',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(validator.cancelSchema),
  quotationReviewController.cancel
);

// A PO from the CS was cancelled: its open quantity to another quotation, or released to a new RFQ
router.get('/:id/fallback-options',
  checkPermission(READ),
  validateParams(validator.idParamSchema),
  quotationReviewController.fallbackOptions
);
router.post('/:id/reaward',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(rfqValidator.reawardSchema),
  quotationReviewController.reaward
);
router.post('/:id/drop-award',
  checkPermission(REVIEW),
  validateParams(validator.idParamSchema),
  validate(rfqValidator.dropAwardSchema),
  quotationReviewController.dropAward
);

module.exports = router;
