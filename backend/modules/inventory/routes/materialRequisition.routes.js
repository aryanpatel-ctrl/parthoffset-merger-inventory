const express = require('express');
const router = express.Router();

// Controller
const materialRequisitionController = require('../controllers/materialRequisition.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const mrValidator = require('../validators/materialRequisition.validator');

// ============================================
// MATERIAL REQUISITION ROUTES
// Base path: /admin/inventory/material-requisition
// ============================================

// Get dropdown for PO creation (approved MRs)
router.get('/dropdown-for-po',
  checkPermission('materialRequisition_read'),
  materialRequisitionController.getDropdownForPO
);

// Get pending approvals
router.get('/pending-approvals',
  checkPermission('materialRequisition_approve'),
  materialRequisitionController.getPendingApprovals
);

// Review queue for approvers (Inventory > Review)
router.get('/review-queue',
  checkPermission('materialRequisition_approve'),
  materialRequisitionController.getReviewQueue
);

// Review KPI counts
router.get('/review-stats',
  checkPermission('materialRequisition_approve'),
  materialRequisitionController.getReviewStats
);

// Get approved MRs (for PO/Issue creation)
router.get('/approved',
  checkPermission('materialRequisition_read'),
  materialRequisitionController.getApproved
);

// Stock of one item for a new MR line: on hand, reserved for open Job Card MRs, free
router.get('/free-stock',
  checkPermission(['materialRequisition_read', 'materialRequisition_create']),
  materialRequisitionController.getFreeStock
);

// Get MR statistics for KPI cards
router.get('/stats',
  checkPermission('materialRequisition_read'),
  materialRequisitionController.getStats
);

// Recount poQty of all MRs from their POs (maintenance; inventory settings admins only)
router.post('/sync-po-qty',
  checkPermission('inventorySettings_update'),
  materialRequisitionController.syncPoQty
);

// Get MRs by Job Card
router.get('/by-job-card/:jobCardId',
  checkPermission('materialRequisition_read'),
  validateParams(mrValidator.jobCardIdParamSchema),
  materialRequisitionController.getByJobCard
);

// Create MR from Job Card shortfall items (Phase 1)
router.post('/from-job-card/:jobCardId',
  checkPermission('materialRequisition_create'),
  validateParams(mrValidator.jobCardIdParamSchema),
  validate(mrValidator.fromJobCardSchema),
  materialRequisitionController.createFromJobCard
);

// A Job Card's material lines, built as "Create Material Requisition" builds them (the MR form uses them)
router.get('/job-card-lines/:jobCardId',
  checkPermission('materialRequisition_read'),
  validateParams(mrValidator.jobCardIdParamSchema),
  materialRequisitionController.jobCardLines
);

// Create simple MR from Job Card paper and printing data
router.post('/simple-from-job-card/:jobCardId',
  checkPermission('materialRequisition_create'),
  validateParams(mrValidator.jobCardIdParamSchema),
  validate(mrValidator.fromJobCardSchema),
  materialRequisitionController.createSimpleFromJobCard
);

// Standard CRUD
router.post('/',
  checkPermission('materialRequisition_create'),
  validate(mrValidator.createSchema),
  materialRequisitionController.create
);

router.get('/',
  checkPermission('materialRequisition_read'),
  materialRequisitionController.getAll
);

// The sales order grew (SOB page): what the Job Card / MR still lack, and "Create supplementary MR" (2026-10-23)
router.get('/order-increase/:sobId',
  checkPermission('materialRequisition_read'),
  materialRequisitionController.orderIncreaseStatus
);
router.post('/order-increase/:sobId',
  checkPermission('materialRequisition_create'),
  materialRequisitionController.applyOrderIncrease
);
// The order went back down: cancel the increase's MR (not bought yet); the Job Card shrinks back. It cancels MRs
// (approved ones too), so the cancel right; a rejected increase MR is deleted, which also needs the delete right
// (checked in orderIncrease.service undoIncrease)
router.post('/order-increase/:sobId/undo',
  checkPermission('materialRequisition_cancel'),
  materialRequisitionController.undoOrderIncrease
);

// A re-order MR after a debit note: the old RFQ's runner-up quotes, or a new RFQ (buyers decide from the MR)
// Other suppliers' quoted rates: only for those who buy (RFQ form, Create PO from the old quotes), not every MR reader
router.get('/:id/shortfall-sourcing',
  checkPermission(['vendorRFQ_read', 'vendorRFQ_create', 'purchaseOrder_create']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.shortfallSourcing
);

// The earlier RFQ of a re-order / order-increase MR in full, for the Create RFQ page (why, who was asked, every
// quote, what was decided, what happened after)
router.get('/:id/earlier-rfq',
  checkPermission(['materialRequisition_read', 'vendorRFQ_read']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.earlierRfq
);

// Reviewers (approve permission) and buyers open MRs too
router.get('/:id',
  checkPermission(['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.getById
);

router.put('/:id',
  checkPermission('materialRequisition_update'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.updateSchema),
  materialRequisitionController.update
);

router.delete('/:id',
  checkPermission('materialRequisition_delete'),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.remove
);

// Workflow actions
router.post('/:id/submit',
  checkPermission('materialRequisition_update'),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.submitForApproval
);

// RFQ plan: quantity of each item that still needs an RFQ (MR screen and RFQ form)
router.get('/:id/rfq-plan',
  checkPermission(['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.getRfqPlan
);

// Linked documents (counts + numbers) for the MR document page
router.get('/:id/connections',
  checkPermission(['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.getConnections
);

// Get stock review data for MR in under_review status
// Read-only stock check: shown to requesters, reviewers and buyers
router.get('/:id/stock-review',
  checkPermission(['materialRequisition_read', 'materialRequisition_approve', 'vendorRFQ_read']),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.getStockReviewData
);

router.post('/:id/approve',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.approveSchema),
  materialRequisitionController.approve
);

// Per-line review: approve / reject / hold each item (and later, release held items)
router.post('/:id/review-lines',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.reviewLinesSchema),
  materialRequisitionController.reviewLines
);

// Edit decisions (Review, an approved open MR): change the decision of lines no RFQ / PO holds; what is locked and why
router.put('/:id/review-lines/edit',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.editDecisionsSchema),
  materialRequisitionController.editDecisions
);
router.get('/:id/decision-locks',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.getDecisionLocks
);

// Rejected items on an approved MR (the requester, MR page): resubmit changed lines for review, or accept the rejection
router.post('/:id/rejected-lines',
  checkPermission('materialRequisition_update'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.rejectedLinesSchema),
  materialRequisitionController.resolveRejectedLines
);

// Send back to Review (buyer, RFQ page "Waiting to buy"): approved lines go back to the approver, with the reason
router.post('/:id/send-back',
  checkPermission('vendorRFQ_create'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.sendBackSchema),
  materialRequisitionController.sendBackToReview
);

// Undo send (approver, Review step 3): a sent line back to "not sent", before any RFQ / PO
router.post('/:id/undo-send',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.undoSendSchema),
  materialRequisitionController.undoSendForRfq
);

// Send for RFQ (Inventory > Review, step 3): the approved MR shows on the RFQ list only after this
router.post('/:id/send-for-rfq',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.sendForRfqSchema),
  materialRequisitionController.sendForRfq
);

router.post('/:id/reject',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.rejectSchema),
  materialRequisitionController.reject
);

// Close an approved MR whose remaining quantity is no longer needed; re-open it again
router.post('/:id/close',
  checkPermission('materialRequisition_update'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.closeSchema),
  materialRequisitionController.close
);
// Accept a substitute material for part of an approved line (the approver decides, like the approval itself)
router.post('/:id/substitute',
  checkPermission('materialRequisition_approve'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.substituteSchema),
  materialRequisitionController.substitute
);
// Production sign-off on a substitute (setting substitute_signoff_required)
router.post('/:id/substitute-signoff',
  checkPermission('materialRequisition_substitute_signoff'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.signOffSchema),
  materialRequisitionController.signOffSubstitute
);
router.post('/:id/reopen',
  checkPermission('materialRequisition_update'),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.reopen
);

// Cancelling an approved MR is a separate right (ERPNext "cancel"), not plain editing
router.post('/:id/cancel',
  checkPermission('materialRequisition_cancel'),
  validateParams(mrValidator.idParamSchema),
  validate(mrValidator.cancelSchema),
  materialRequisitionController.cancel
);

// Amend a cancelled MR: a draft copy numbered <number>-1 (creates a new MR, so the create permission)
router.post('/:id/amend',
  checkPermission('materialRequisition_create'),
  validateParams(mrValidator.idParamSchema),
  materialRequisitionController.amend
);

module.exports = router;
