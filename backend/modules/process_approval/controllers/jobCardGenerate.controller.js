const jobCardGenerateService = require('../services/jobCardGenerate.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { passesRouteCheck } = require('../../../middlewares/permission.middleware');

exports.create = asyncHandler(async (req, res) => {
  const result = await jobCardGenerateService.create(req.body, req.user);
  ApiResponse.created('JobCardGenerate created successfully', result).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  // Parse join parameter to populate related fields
  const options = {};
  if (req.query.join) {
    const joinFields = req.query.join.split(',').map(field => field.trim());
    // From the request: only paths / select of known fields (never a model, match or secret field)
    options.populate = jobCardGenerateService.safePopulate(joinFields, { fromRequest: true });
  }
  const result = await jobCardGenerateService.getAll(req.query, options);
  ApiResponse.success('JobCardGenerates fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  // Parse populate/join parameter to populate related fields
  const options = {};
  if (req.query.populate) {
    try {
      // Frontend sends JSON array of populate configs
      const populateConfig = JSON.parse(req.query.populate);
      options.populate = Array.isArray(populateConfig) ? populateConfig : [populateConfig];
    } catch (e) {
      // If not JSON, treat as comma-separated paths
      options.populate = req.query.populate.split(',').map(field => ({ path: field.trim() }));
    }
  } else if (req.query.join) {
    const joinFields = req.query.join.split(',').map(field => field.trim());
    options.populate = joinFields.map(field => ({ path: field }));
  }
  // From the request: only paths / select of known fields (never a model, match or secret field)
  if (options.populate) options.populate = jobCardGenerateService.safePopulate(options.populate, { fromRequest: true });
  const result = await jobCardGenerateService.getById(req.params.id, options);
  ApiResponse.success('JobCardGenerate fetched successfully', result).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  // A stock verification picked on the edit form needs the verify-stock route's own right
  const canVerifyStock = await passesRouteCheck(req, 'jobcardgenerate_stock_update');
  const result = await jobCardGenerateService.update(req.params.id, req.body, req.user, { canVerifyStock });
  ApiResponse.success('JobCardGenerate updated successfully', result).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  const { reason } = req.query;
  await jobCardGenerateService.delete(req.params.id, req.user, reason || 'No reason provided');
  ApiResponse.success('JobCardGenerate deleted successfully').send(res);
});

exports.findByJobSheetId = asyncHandler(async (req, res) => {
  const result = await jobCardGenerateService.findByJobSheetId(req.params.jobSheetId);
  ApiResponse.success('JobCardGenerates fetched successfully', result).send(res);
});

/**
 * Get job cards for dropdown (active job cards only)
 * GET /admin/jobCardGenerate/dropdown
 * Query params:
 *   - excludeWithMR: 'true' to exclude job cards that already have MR created
 */
exports.getDropdown = asyncHandler(async (req, res) => {
  const { excludeWithMR } = req.query;
  const options = {
    excludeWithMR: excludeWithMR === 'true',
  };
  const jobCards = await jobCardGenerateService.getDropdown(options);
  ApiResponse.success('Job Cards fetched for dropdown', jobCards).send(res);
});

/**
 * Verify stock for a job card
 * PUT /admin/job-card-generate/:id/verify-stock
 */
exports.verifyStock = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { jobCardStatus, stockRemarks, shortfallItems } = req.body;

  // Validate jobCardStatus
  const validStatuses = ['stock_available', 'stock_shortfall'];
  if (!validStatuses.includes(jobCardStatus)) {
    throw ApiError.badRequest('Invalid stock status. Must be stock_available or stock_shortfall');
  }

  const result = await jobCardGenerateService.setStockVerification(
    id,
    { jobCardStatus, stockRemarks, shortfallItems },
    req.user?._id || req.user?.id
  );
  ApiResponse.success('Stock verification updated successfully', result).send(res);
});

/**
 * Mark a job card complete (only from Stock Available)
 * PUT /admin/job-card-generate/:id/complete
 */
exports.complete = asyncHandler(async (req, res) => {
  const result = await jobCardGenerateService.complete(req.params.id, req.user?._id || req.user?.id);
  ApiResponse.success('Job Card marked complete', result).send(res);
});

/**
 * Get stock status counts for dashboard stats
 * GET /admin/job-card-generate/stock-stats
 */
exports.getStockStats = asyncHandler(async (req, res) => {
  const stats = await jobCardGenerateService.getStockStats();
  ApiResponse.success('Stock stats fetched successfully', stats).send(res);
});

/**
 * Auto-verify stock for a job card by checking InventoryStock
 * PUT /admin/job-card-generate/:id/auto-verify-stock
 * Automatically checks real inventory and sets status accordingly
 */
exports.autoVerifyStock = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const userId = req.user?._id || req.user?.id;

  const result = await jobCardGenerateService.verifyStock(id, userId, req.body?.shortfallItems);

  ApiResponse.success(result.message, result).send(res);
});

/**
 * Get full details of a Job Card including all related documents
 * GET /admin/job-card-generate/:id/full-details
 * Returns: Job Card, MRs, POs, GRNs, Material Issues, Financials, Progress
 */
exports.getFullDetails = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const result = await jobCardGenerateService.getFullDetails(id);
  ApiResponse.success('Job Card full details fetched successfully', result).send(res);
});

/**
 * Download Product-wise Process Data as Excel
 * GET /admin/job-card-generate/download-product-process/:id
 */
exports.downloadProductProcess = asyncHandler(async (req, res) => {
  const { id } = req.params;
  await jobCardGenerateService.downloadProductProcessData(id, res);
});
