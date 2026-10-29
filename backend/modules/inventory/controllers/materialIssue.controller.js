const materialIssueService = require('../services/materialIssue.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Material Issue Controller
 * Handles HTTP requests for material issues
 */

/**
 * Create a new material issue (draft)
 * POST /admin/inventory/material-issue
 */
const create = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Material issue created successfully', issue));
});

/**
 * Get all material issues with pagination
 * GET /admin/inventory/material-issue
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await materialIssueService.getAll(req.query);
  res.json(ApiResponse.success('Material issues retrieved successfully', result));
});

/**
 * Get material issue by ID
 * GET /admin/inventory/material-issue/:id
 */
const getById = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.getById(req.params.id);
  // Each return with cancelled / cancelledAt / cancelReason (from its ledger rows)
  res.json(ApiResponse.success('Material issue retrieved successfully', await materialIssueService.withReturnStatus(issue)));
});

/**
 * Update material issue (draft only)
 * PUT /admin/inventory/material-issue/:id
 */
const update = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Material issue updated successfully', issue));
});

/**
 * Soft delete material issue
 * DELETE /admin/inventory/material-issue/:id
 */
const remove = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.delete(req.params.id, req.user._id);
  res.json(ApiResponse.success('Material issue deleted successfully', issue));
});

/**
 * Confirm issue - deducts from inventory
 * POST /admin/inventory/material-issue/:id/issue
 */
const confirmIssue = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.confirmIssue(req.params.id, req.user._id);
  res.json(ApiResponse.success('Material issue confirmed - stock deducted', issue));
});

/**
 * Record return of materials
 * POST /admin/inventory/material-issue/:id/return
 */
const recordReturn = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.recordReturn(
    req.params.id,
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Material return recorded successfully', issue));
});

/**
 * Cancel issue (draft only)
 * POST /admin/inventory/material-issue/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const issue = await materialIssueService.cancel(req.params.id, req.user._id, reason);
  const message = issue.cancellation
    ? `${issue.issueNumber} cancelled: the material went back to its stock lots and the MR issued quantities were recalculated.`
    : 'Material issue cancelled';
  res.json(ApiResponse.success(message, issue));
});

/**
 * Cancel one return from the floor (its goods go out to the floor again)
 * POST /admin/inventory/material-issue/:id/returns/:returnIndex/cancel
 */
const cancelReturn = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.cancelReturn(req.params.id, req.params.returnIndex, req.user._id, req.body.reason);
  res.json(ApiResponse.success(`Return ${Number(req.params.returnIndex) + 1} of ${issue.issueNumber} cancelled: its goods are counted as issued again.`, issue));
});

/**
 * Amend a cancelled issue (new draft <number>-1 with the same lines)
 * POST /admin/inventory/material-issue/:id/amend
 */
const amend = asyncHandler(async (req, res) => {
  const issue = await materialIssueService.amend(req.params.id, req.user._id);
  res.status(201).json(ApiResponse.success(`${issue.issueNumber} created as a draft amendment`, issue));
});

/**
 * Get issues by Job Card
 * GET /admin/inventory/material-issue/by-job-card/:jobCardId
 */
const getByJobCard = asyncHandler(async (req, res) => {
  const result = await materialIssueService.getByJobCard(req.params.jobCardId);
  res.json(ApiResponse.success('Issues by job card retrieved successfully', result));
});

/**
 * Get issues by Material Requisition
 * GET /admin/inventory/material-issue/by-mr/:mrId
 */
const getByMaterialRequisition = asyncHandler(async (req, res) => {
  const result = await materialIssueService.getByMaterialRequisition(req.params.mrId);
  res.json(ApiResponse.success('Issues by MR retrieved successfully', result));
});

/**
 * Get pending issues (draft)
 * GET /admin/inventory/material-issue/pending
 */
const getPendingIssues = asyncHandler(async (req, res) => {
  const result = await materialIssueService.getPendingIssues(req.query);
  res.json(ApiResponse.success('Pending issues retrieved successfully', result));
});

/**
 * Get issues with pending returns
 * GET /admin/inventory/material-issue/pending-returns
 */
const getIssuesWithPendingReturns = asyncHandler(async (req, res) => {
  const result = await materialIssueService.getIssuesWithPendingReturns(req.query);
  res.json(ApiResponse.success('Issues with pending returns retrieved successfully', result));
});

/**
 * Get Material Issue statistics for KPI cards
 * GET /admin/inventory/material-issue/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await materialIssueService.getStats();
  res.json(ApiResponse.success('Material Issue statistics retrieved successfully', stats));
});

/** GET …/counts → { total, byStatus: { <status>: n } }: the list's status buttons */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Material issue counts', await materialIssueService.counts()));
});

module.exports = {
  getCounts,
  create,
  getAll,
  getById,
  update,
  remove,
  confirmIssue,
  recordReturn,
  cancel,
  cancelReturn,
  amend,
  getByJobCard,
  getByMaterialRequisition,
  getPendingIssues,
  getIssuesWithPendingReturns,
  getStats,
};
