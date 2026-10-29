const stockAdjustmentService = require('../services/stockAdjustment.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Stock Adjustment Controller
 * Handles HTTP requests for stock adjustments
 */

/**
 * Create stock adjustment
 * POST /admin/inventory/adjustments
 */
const create = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Stock adjustment created successfully', adjustment));
});

/**
 * Get all adjustments with pagination
 * GET /admin/inventory/adjustments
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await stockAdjustmentService.getAll(req.query);
  res.json(ApiResponse.success('Stock adjustments retrieved successfully', result));
});

/**
 * Get adjustment by ID
 * GET /admin/inventory/adjustments/:id
 */
const getById = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.getById(req.params.id);
  res.json(ApiResponse.success('Stock adjustment retrieved successfully', adjustment));
});

/**
 * Update adjustment (draft only)
 * PUT /admin/inventory/adjustments/:id
 */
const update = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.update(
    req.params.id,
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Stock adjustment updated successfully', adjustment));
});

/**
 * Delete adjustment (soft delete - draft only)
 * DELETE /admin/inventory/adjustments/:id
 */
const remove = asyncHandler(async (req, res) => {
  const reason = req.query.reason || 'No reason provided';
  const adjustment = await stockAdjustmentService.delete(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Stock adjustment deleted successfully', adjustment));
});

/**
 * Submit adjustment for approval
 * POST /admin/inventory/adjustments/:id/submit
 */
const submitForApproval = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.submitForApproval(
    req.params.id,
    req.user._id
  );
  res.json(ApiResponse.success('Stock adjustment submitted for approval', adjustment));
});

/**
 * Approve adjustment
 * POST /admin/inventory/adjustments/:id/approve
 */
const approve = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.approve(req.params.id, req.user._id);
  res.json(ApiResponse.success('Stock adjustment approved successfully', adjustment));
});

/**
 * Reject adjustment
 * POST /admin/inventory/adjustments/:id/reject
 */
const reject = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const adjustment = await stockAdjustmentService.reject(
    req.params.id,
    req.user._id,
    reason
  );
  res.json(ApiResponse.success('Stock adjustment rejected', adjustment));
});

/**
 * Post adjustment to inventory
 * POST /admin/inventory/adjustments/:id/post
 */
const postToInventory = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.postToInventory(
    req.params.id,
    req.user._id
  );
  res.json(ApiResponse.success('Stock adjustment posted to inventory', adjustment));
});

/**
 * Cancel adjustment
 * POST /admin/inventory/adjustments/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  // mayPost: the route noted whether the user holds stockAdjustment_post; cancelling a posted adjustment needs it
  // (decided by the service on the status it reads in its transaction)
  const adjustment = await stockAdjustmentService.cancel(
    req.params.id,
    req.user._id,
    reason,
    { mayPost: req.mayPost === true }
  );
  const message = adjustment.cancellation
    ? `${adjustment.adjustmentNumber} cancelled: its stock movements were reversed (${adjustment.cancellation.reversed} ledger reversal${adjustment.cancellation.reversed === 1 ? '' : 's'}).`
    : 'Stock adjustment cancelled';
  res.json(ApiResponse.success(message, adjustment));
});

/**
 * Amend a cancelled adjustment (new draft <number>-1, re-priced from the stock rows)
 * POST /admin/inventory/adjustments/:id/amend
 */
const amend = asyncHandler(async (req, res) => {
  const adjustment = await stockAdjustmentService.amend(req.params.id, req.user._id);
  res.status(201).json(ApiResponse.success(`${adjustment.adjustmentNumber} created as a draft amendment`, adjustment));
});

/**
 * Get pending approvals
 * GET /admin/inventory/adjustments/pending-approvals
 */
const getPendingApprovals = asyncHandler(async (req, res) => {
  const result = await stockAdjustmentService.getPendingApprovals(req.query);
  res.json(ApiResponse.success('Pending adjustments retrieved successfully', result));
});

/**
 * Get adjustments by audit
 * GET /admin/inventory/adjustments/by-audit/:auditId
 */
const getByAudit = asyncHandler(async (req, res) => {
  const adjustments = await stockAdjustmentService.getByAudit(req.params.auditId);
  res.json(ApiResponse.success('Adjustments by audit retrieved successfully', adjustments));
});

/**
 * Get summary by reason code
 * GET /admin/inventory/adjustments/summary-by-reason
 */
const getSummaryByReason = asyncHandler(async (req, res) => {
  const { fromDate, toDate } = req.query;
  const summary = await stockAdjustmentService.getSummaryByReason(fromDate, toDate);
  res.json(ApiResponse.success('Adjustment summary retrieved successfully', summary));
});

/** GET …/counts → { total, byStatus: { <status>: n } }: the list's status buttons */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Stock adjustment counts', await stockAdjustmentService.counts()));
});

module.exports = {
  getCounts,
  create,
  getAll,
  getById,
  update,
  remove,
  submitForApproval,
  approve,
  reject,
  postToInventory,
  cancel,
  amend,
  getPendingApprovals,
  getByAudit,
  getSummaryByReason,
};
