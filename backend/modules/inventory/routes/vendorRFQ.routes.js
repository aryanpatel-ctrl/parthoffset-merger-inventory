const express = require('express');
const router = express.Router();

// Controller
const vendorRFQController = require('../controllers/vendorRFQ.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const vendorRFQValidator = require('../validators/vendorRFQ.validator');

// ============================================
// VENDOR RFQ ROUTES
// Base path: /admin/inventory/rfq
// ============================================

// Get pending RFQs (waiting for quotes)
// Approved MRs that still need an RFQ (Ready for RFQ tab)
router.get('/ready-for-rfq',
  checkPermission('vendorRFQ_read'),
  vendorRFQController.getReadyForRfq
);

router.get('/pending',
  checkPermission('vendorRFQ_read'),
  vendorRFQController.getPendingRFQs
);

// Get RFQs by supplier
router.get('/by-supplier/:supplierId',
  checkPermission('vendorRFQ_read'),
  validateParams(vendorRFQValidator.supplierIdParamSchema),
  vendorRFQController.getBySupplier
);

// Get quote by ID
router.get('/quote/:quoteId',
  checkPermission('vendorRFQ_read'),
  validateParams(vendorRFQValidator.quoteIdParamSchema),
  vendorRFQController.getQuoteById
);

// Download an attachment of a supplier quotation (never served from the public /uploads folder)
router.get('/quote/:quoteId/attachments/:attachmentId',
  checkPermission('vendorRFQ_read'),
  validateParams(vendorRFQValidator.quoteAttachmentParamSchema),
  vendorRFQController.downloadQuoteAttachment
);

// Update quote
router.put('/quote/:quoteId',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.quoteIdParamSchema),
  validate(vendorRFQValidator.updateQuoteSchema),
  vendorRFQController.updateQuote
);

// Can the server email suppliers right now (SMTP + public link address)?
router.get('/email-status',
  checkPermission('vendorRFQ_read'),
  vendorRFQController.getEmailStatus
);

// Get RFQ statistics for KPI cards
router.get('/stats',
  checkPermission('vendorRFQ_read'),
  vendorRFQController.getStats
);

// Standard CRUD
router.post('/',
  checkPermission('vendorRFQ_create'),
  validate(vendorRFQValidator.createSchema),
  vendorRFQController.create
);

router.get('/',
  checkPermission('vendorRFQ_read'),
  vendorRFQController.getAll
);

router.get('/:id',
  checkPermission('vendorRFQ_read'),
  validateParams(vendorRFQValidator.idParamSchema),
  vendorRFQController.getById
);

router.put('/:id',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.updateSchema),
  vendorRFQController.update
);

router.delete('/:id',
  checkPermission('vendorRFQ_delete'),
  validateParams(vendorRFQValidator.idParamSchema),
  vendorRFQController.remove
);

// RFQ workflow
router.post('/:id/send',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.sendToSuppliersSchema),
  vendorRFQController.sendToSuppliers
);

// Supplier communication
router.post('/:id/remind',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.remindSchema),
  vendorRFQController.sendReminders
);

router.patch('/:id/deadline',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.deadlineSchema),
  vendorRFQController.changeDeadline
);

router.post('/:id/suppliers',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.addSuppliersSchema),
  vendorRFQController.addSuppliers
);

router.post('/:id/suppliers/:entryId/withdraw',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  validate(vendorRFQValidator.withdrawSupplierSchema),
  vendorRFQController.withdrawSupplier
);

router.post('/:id/suppliers/:entryId/whatsapp',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  vendorRFQController.sendWhatsAppInvitation
);

router.post('/:id/suppliers/:entryId/resend',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  vendorRFQController.resendInvitation
);

router.get('/:id/suppliers/:entryId/link',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  vendorRFQController.getSupplierLink
);

router.post('/:id/suppliers/:entryId/regenerate-link',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  validate(vendorRFQValidator.regenerateLinkSchema),
  vendorRFQController.regenerateSupplierLink
);

router.post('/:id/quote',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.recordQuoteSchema),
  vendorRFQController.recordQuote
);

// Quotation Review (user decision 2026-10-25): the buyer sends the compared quotations to the reviewer, who selects
// the supplier on the CS (/quotation-review/:id/select) and sends it for PO
router.post('/:id/send-for-review',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(require('../validators/quotationReview.validator').sendForReviewSchema),
  require('../controllers/quotationReview.controller').sendForReview
);

// Select vendor and generate PO (refused while quotation_review_required is on: the CS does it)
router.post('/:id/select-quote',
  checkPermission('vendorRFQ_approve'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.selectQuoteSchema),
  vendorRFQController.selectQuote
);

// Undo the supplier selection before any PO is made (user request 2026-10-23)
router.post('/:id/undo-selection',
  checkPermission('vendorRFQ_approve'),
  validateParams(vendorRFQValidator.idParamSchema),
  vendorRFQController.undoSelection
);

// L2 fallback: a cancelled PO's open award goes to another supplier of the same RFQ
router.get('/:id/fallback-options',
  checkPermission(['vendorRFQ_read', 'vendorRFQ_approve']),
  validateParams(vendorRFQValidator.idParamSchema),
  vendorRFQController.fallbackOptions
);
router.post('/:id/reaward',
  checkPermission('vendorRFQ_approve'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.reawardSchema),
  vendorRFQController.reaward
);

// Option 3B: nothing on this RFQ can take the open quantity - release it so the MR can go to a new RFQ
router.post('/:id/drop-award',
  checkPermission('vendorRFQ_approve'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.dropAwardSchema),
  vendorRFQController.dropAward
);

// Quotation validity (#12): ask the supplier to extend, record an extension, reopen for revision
// Remove a recorded quotation (before a supplier is selected): its supplier is back to "waiting for quote"
router.post('/:id/quotes/:quoteId/remove',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.rfqQuoteParamSchema),
  validate(vendorRFQValidator.removeQuoteSchema),
  vendorRFQController.removeQuote
);
router.post('/:id/quotes/:quoteId/request-extension',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.rfqQuoteParamSchema),
  validate(vendorRFQValidator.requestExtensionSchema),
  vendorRFQController.requestExtension
);
router.post('/:id/quotes/:quoteId/extend',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.rfqQuoteParamSchema),
  validate(vendorRFQValidator.extendQuoteSchema),
  vendorRFQController.extendQuoteValidity
);
router.post('/:id/suppliers/:entryId/reopen',
  checkPermission('vendorRFQ_update'),
  validateParams(vendorRFQValidator.supplierEntryParamSchema),
  validate(vendorRFQValidator.reopenSupplierSchema),
  vendorRFQController.reopenSupplier
);

router.post('/:id/generate-po',
  checkPermission('vendorRFQ_approve'),
  validateParams(vendorRFQValidator.idParamSchema),
  vendorRFQController.generatePurchaseOrder
);

router.post('/:id/cancel',
  checkPermission('vendorRFQ_cancel'),
  validateParams(vendorRFQValidator.idParamSchema),
  validate(vendorRFQValidator.cancelSchema),
  vendorRFQController.cancel
);

module.exports = router;
