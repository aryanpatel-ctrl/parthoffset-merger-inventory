const inventoryAuditService = require('../services/inventoryAudit.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Inventory Audit Controller
 * Handles HTTP requests for inventory audits
 */

/**
 * Create inventory audit
 * POST /admin/inventory/audits
 */
const create = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Inventory audit created successfully', audit));
});

/**
 * Initialize audit with stock items
 * POST /admin/inventory/audits/:id/initialize
 */
const initializeAudit = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.initializeAudit(
    req.params.id,
    req.user._id
  );
  res.json(ApiResponse.success('Audit initialized with stock items', audit));
});

/**
 * Get all audits with pagination
 * GET /admin/inventory/audits
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await inventoryAuditService.getAll(req.query);
  res.json(ApiResponse.success('Inventory audits retrieved successfully', result));
});

/**
 * Get audit by ID
 * GET /admin/inventory/audits/:id
 */
const getById = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.getById(req.params.id);
  res.json(ApiResponse.success('Inventory audit retrieved successfully', audit));
});

/**
 * Update audit (draft only)
 * PUT /admin/inventory/audits/:id
 */
const update = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.update(
    req.params.id,
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Inventory audit updated successfully', audit));
});

/**
 * Delete audit (soft delete - draft only)
 * DELETE /admin/inventory/audits/:id
 */
const remove = asyncHandler(async (req, res) => {
  const reason = req.query.reason || 'No reason provided';
  const audit = await inventoryAuditService.delete(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Inventory audit deleted successfully', audit));
});

/**
 * Start audit
 * POST /admin/inventory/audits/:id/start
 */
const startAudit = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.startAudit(req.params.id, req.user._id);
  res.json(ApiResponse.success('Audit started successfully', audit));
});

/**
 * Record physical count for an item
 * POST /admin/inventory/audits/:id/count/:itemIndex
 */
const recordCount = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.recordCount(
    req.params.id,
    parseInt(req.params.itemIndex),
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Count recorded successfully', audit));
});

/**
 * Record recount for an item
 * POST /admin/inventory/audits/:id/recount/:itemIndex
 */
const recordRecount = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.recordRecount(
    req.params.id,
    parseInt(req.params.itemIndex),
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Recount recorded successfully', audit));
});

/**
 * Bulk record counts
 * POST /admin/inventory/audits/:id/bulk-count
 */
const bulkRecordCounts = asyncHandler(async (req, res) => {
  const { counts } = req.body;
  const audit = await inventoryAuditService.bulkRecordCounts(
    req.params.id,
    counts,
    req.user._id
  );
  res.json(ApiResponse.success('Counts recorded successfully', audit));
});

/**
 * Submit audit for review
 * POST /admin/inventory/audits/:id/submit
 */
const submitForReview = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.submitForReview(
    req.params.id,
    req.user._id
  );
  res.json(ApiResponse.success('Audit submitted for review', audit));
});

/**
 * Complete audit review
 * POST /admin/inventory/audits/:id/complete
 */
const completeReview = asyncHandler(async (req, res) => {
  const audit = await inventoryAuditService.completeReview(
    req.params.id,
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success('Audit review completed', audit));
});

/**
 * Generate stock adjustments from audit variances
 * POST /admin/inventory/audits/:id/generate-adjustments
 */
const generateAdjustments = asyncHandler(async (req, res) => {
  const result = await inventoryAuditService.generateAdjustments(
    req.params.id,
    req.user._id
  );
  res.json(ApiResponse.success('Adjustments generated successfully', result));
});

/**
 * Cancel audit
 * POST /admin/inventory/audits/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const audit = await inventoryAuditService.cancel(
    req.params.id,
    req.user._id,
    reason
  );
  res.json(ApiResponse.success('Inventory audit cancelled', audit));
});

/**
 * Get audits pending review
 * GET /admin/inventory/audits/pending-review
 */
const getPendingReview = asyncHandler(async (req, res) => {
  const result = await inventoryAuditService.getPendingReview(req.query);
  res.json(ApiResponse.success('Pending review audits retrieved successfully', result));
});

/**
 * Get in-progress audits
 * GET /admin/inventory/audits/in-progress
 */
const getInProgress = asyncHandler(async (req, res) => {
  const result = await inventoryAuditService.getInProgress(req.query);
  res.json(ApiResponse.success('In-progress audits retrieved successfully', result));
});

/**
 * Get audit variance summary
 * GET /admin/inventory/audits/:id/variance-summary
 */
const getVarianceSummary = asyncHandler(async (req, res) => {
  const summary = await inventoryAuditService.getVarianceSummary(req.params.id);
  res.json(ApiResponse.success('Variance summary retrieved successfully', summary));
});

module.exports = {
  create,
  initializeAudit,
  getAll,
  getById,
  update,
  remove,
  startAudit,
  recordCount,
  recordRecount,
  bulkRecordCounts,
  submitForReview,
  completeReview,
  generateAdjustments,
  cancel,
  getPendingReview,
  getInProgress,
  getVarianceSummary,
};
