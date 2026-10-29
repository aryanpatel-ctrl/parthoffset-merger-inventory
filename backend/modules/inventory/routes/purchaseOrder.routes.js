const express = require('express');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const router = express.Router();

// Controller
const purchaseOrderController = require('../controllers/purchaseOrder.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const poValidator = require('../validators/purchaseOrder.validator');

// ============================================
// PURCHASE ORDER ROUTES
// Base path: /admin/inventory/purchase-order
// ============================================

// A PO straight from an approved MR: its lines still to buy, in the item's locked purchase unit, with the master's
// rate and the last purchase rate
router.get('/prefill/:mrId',
  checkPermission('purchaseOrder_create'),
  asyncHandler(async (req, res) => {
    const itemType = typeof req.query.itemType === 'string' && /^[a-z]{2,20}$/.test(req.query.itemType) ? req.query.itemType : undefined;
    const data = await require('../services/purchasePricing.service').prefillFromMr(req.params.mrId, { itemType });
    res.json(ApiResponse.success('PO lines for the MR', data));
  })
);

// "Create PO" on a waiting row of the RFQ list: one click makes a draft PO for that MR / item type (supplier, rates and
// delivery date chosen by the server; the buyer checks and submits it on the PO page)
// (user decision 2026-10-25: the button first shows the draft unsaved; /from-mr/preview saves nothing, and Confirm
// posts /from-mr with the preview's fingerprint: refused 409 when the draft would now be different, 400 when the
// fingerprint is missing or malformed (createDraftFromMr): nothing is created without that check)
const draftInput = (body = {}) => {
  const { materialRequisition, itemType, expected } = body;
  if (typeof materialRequisition !== 'string' || !/^[0-9a-fA-F]{24}$/.test(materialRequisition)) throw require('../../../core/utils/ApiError').badRequest('Choose the material requisition');
  const type = typeof itemType === 'string' && /^[a-z]{2,20}$/.test(itemType) ? itemType : undefined;
  return { materialRequisition, itemType: type, expected: typeof expected === 'string' && /^[0-9a-f]{16}$/.test(expected) ? expected : null };
};
router.post('/from-mr/preview',
  checkPermission('purchaseOrder_create'),
  asyncHandler(async (req, res) => {
    const { po, supplierName, supplierReason, fingerprint } = await require('../services/purchaseOrder.service').createDraftFromMr(draftInput(req.body), req.user._id, { preview: true });
    return res.json(ApiResponse.success(`Draft PO for ${supplierName} (${supplierReason}), not saved yet`, { po, supplierName, supplierReason, fingerprint }));
  })
);
router.post('/from-mr',
  checkPermission('purchaseOrder_create'),
  asyncHandler(async (req, res) => {
    const { po, supplierName, supplierReason } = await require('../services/purchaseOrder.service').createDraftFromMr(draftInput(req.body), req.user._id);
    return res.status(201).json(ApiResponse.success(`Draft PO created for ${supplierName} (${supplierReason}). It gets its PO number when submitted.`, po));
  })
);

// Re-order after a debit note: a draft PO from one of the old RFQ's other quotes (no new RFQ; the old RFQ is not edited)
router.post('/from-old-quote',
  checkPermission('purchaseOrder_create'),
  asyncHandler(async (req, res) => {
    const { materialRequisition, quoteId } = req.body || {};
    const isId = (v) => typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v);
    if (!isId(materialRequisition) || !isId(quoteId)) throw require('../../../core/utils/ApiError').badRequest('Choose the re-order MR and the quotation');
    const po = await require('../services/purchaseOrder.service').createFromOldQuote({ materialRequisition, quoteId }, req.user._id);
    return res.status(201).json(ApiResponse.success('Draft PO created from the earlier quotation. It gets its PO number when submitted.', po));
  })
);

// Get dropdown for GRN creation
router.get('/dropdown-for-grn',
  checkPermission('purchaseOrder_read'),
  purchaseOrderController.getDropdownForGRN
);

// Get pending approvals
router.get('/pending-approvals',
  checkPermission('purchaseOrder_approve'),
  purchaseOrderController.getPendingApprovals
);

// Get POs pending receipt
router.get('/pending-receipt',
  checkPermission('purchaseOrder_read'),
  purchaseOrderController.getPendingReceipt
);

// Get POs by supplier
router.get('/by-supplier/:supplierId',
  checkPermission('purchaseOrder_read'),
  validateParams(poValidator.supplierIdParamSchema),
  purchaseOrderController.getBySupplier
);

// Get PO statistics for KPI cards
router.get('/stats',
  checkPermission('purchaseOrder_read'),
  purchaseOrderController.getStats
);

// Standard CRUD
router.post('/',
  checkPermission('purchaseOrder_create'),
  validate(poValidator.createSchema),
  purchaseOrderController.create
);

router.get('/',
  checkPermission('purchaseOrder_read'),
  purchaseOrderController.getAll
);

router.get('/:id',
  checkPermission('purchaseOrder_read'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.getById
);

router.put('/:id',
  checkPermission('purchaseOrder_update'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.updateSchema),
  purchaseOrderController.update
);

router.delete('/:id',
  checkPermission('purchaseOrder_delete'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.remove
);

// Workflow actions
router.post('/:id/submit',
  checkPermission('purchaseOrder_update'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.submitForApproval
);

router.post('/:id/approve',
  checkPermission('purchaseOrder_approve'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.approve
);

router.post('/:id/reject',
  checkPermission('purchaseOrder_approve'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.rejectSchema),
  purchaseOrderController.reject
);

router.post('/:id/send-to-vendor',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.sendSchema),
  purchaseOrderController.sendToVendor
);

// Supplier communication
router.post('/:id/resend-whatsapp',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.resendWhatsApp
);

// Overdue PO: remind the supplier the way the PO reached it (user decision 2026-10-24)
router.post('/:id/remind-delivery',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.remindDeliverySchema),
  purchaseOrderController.remindDelivery
);

router.post('/:id/resend-email',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.resendEmailSchema),
  purchaseOrderController.resendEmail
);

router.get('/:id/supplier-link',
  checkPermission('purchaseOrder_update'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.getSupplierLink
);

router.get('/:id/pdf',
  checkPermission('purchaseOrder_read'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.downloadPdf
);

// Revisions (change orders) and rejected POs
router.post('/:id/revise',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.reviseSchema),
  purchaseOrderController.revise
);

router.post('/:id/discard-revision',
  checkPermission('purchaseOrder_update'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.discardRevision
);

router.post('/:id/reopen',
  checkPermission('purchaseOrder_send'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.reopenSchema),
  purchaseOrderController.reopen
);

// Hold / resume (e.g. the client's payment is pending): buyers and approvers
router.post('/:id/hold',
  checkPermission(['purchaseOrder_update', 'purchaseOrder_approve']),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.holdSchema),
  purchaseOrderController.hold
);

router.post('/:id/resume',
  checkPermission(['purchaseOrder_update', 'purchaseOrder_approve']),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.resumeSchema),
  purchaseOrderController.resume
);

// The buyer records the supplier's confirmation given by phone (the supplier's own link keeps working)
router.post('/:id/cancel',
  checkPermission('purchaseOrder_cancel'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.cancelSchema),
  purchaseOrderController.cancel
);

// Close the rest of a partially received PO short (the supplier will not deliver it): { lines: [{ poItemId, qty }], reason }
router.post('/:id/short-close',
  checkPermission('purchaseOrder_approve'),
  validateParams(poValidator.idParamSchema),
  validate(poValidator.shortCloseSchema),
  purchaseOrderController.shortClose
);

// Amend a cancelled PO: a draft copy numbered <number>-1 (creates a new PO, so the create permission).
// A PO still with the supplier is changed with /revise instead.
router.post('/:id/amend',
  checkPermission('purchaseOrder_create'),
  validateParams(poValidator.idParamSchema),
  purchaseOrderController.amend
);

module.exports = router;
