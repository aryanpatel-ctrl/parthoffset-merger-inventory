const jobWorkChallanService = require('../services/jobWorkChallan.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Job Work Challan Controller
 * Handles HTTP requests for job work challans (outward/inward)
 */

/**
 * Create outward challan
 * POST /admin/manufacturing/job-work/outward
 */
const createOutward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.createOutward(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Outward challan created successfully', challan));
});

/**
 * Create inward challan
 * POST /admin/manufacturing/job-work/inward
 */
const createInward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.createInward(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Inward challan created successfully', challan));
});

/**
 * Get all challans with pagination
 * GET /admin/manufacturing/job-work
 * Supports ?challanType=outward or ?challanType=inward to filter by type
 */
const getAll = asyncHandler(async (req, res) => {
  const { challanType, ...otherQuery } = req.query;

  // Build filter - handle challanType query parameter
  let filter = {};
  if (otherQuery.filter) {
    try {
      filter = JSON.parse(otherQuery.filter);
    } catch (e) {
      // Invalid JSON, ignore
    }
  }

  // Add challanType to filter if provided
  if (challanType && ['outward', 'inward'].includes(challanType)) {
    filter.challanType = challanType;
  }

  // Pass the modified query with proper filter
  const query = {
    ...otherQuery,
    filter: JSON.stringify(filter),
  };

  const result = await jobWorkChallanService.getAll(query);
  res.json(ApiResponse.success('Job work challans retrieved successfully', result));
});

/**
 * Get challan by ID
 * GET /admin/manufacturing/job-work/:id
 */
const getById = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.getById(req.params.id);
  res.json(ApiResponse.success('Job work challan retrieved successfully', challan));
});

/**
 * Update challan (draft only)
 * PUT /admin/manufacturing/job-work/:id
 */
const update = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Job work challan updated successfully', challan));
});

/**
 * Soft delete challan
 * DELETE /admin/manufacturing/job-work/:id
 */
const remove = asyncHandler(async (req, res) => {
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const challan = await jobWorkChallanService.delete(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Job work challan deleted successfully', challan));
});

/**
 * Send outward challan - deducts from inventory
 * POST /admin/manufacturing/job-work/:id/send
 */
const sendOutward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.sendOutward(req.params.id, req.user._id);
  res.json(ApiResponse.success('Outward challan sent - stock deducted', challan));
});

/**
 * Acknowledge outward challan
 * POST /admin/manufacturing/job-work/:id/acknowledge
 */
const acknowledgeOutward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.acknowledgeOutward(req.params.id, req.user._id);
  res.json(ApiResponse.success('Outward challan acknowledged', challan));
});

/**
 * Update outward challan status
 * POST /admin/manufacturing/job-work/:id/update-status
 */
const updateOutwardStatus = asyncHandler(async (req, res) => {
  const { status: newStatus } = req.body;
  const challan = await jobWorkChallanService.updateOutwardStatus(
    req.params.id,
    newStatus,
    req.user._id
  );
  res.json(ApiResponse.success('Outward challan status updated', challan));
});

/**
 * Receive inward challan - adds back to inventory
 * POST /admin/manufacturing/job-work/:id/receive
 */
const receiveInward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.receiveInward(req.params.id, req.user._id);
  res.json(ApiResponse.success('Inward challan received - stock added', challan));
});

/**
 * Close inward challan
 * POST /admin/manufacturing/job-work/:id/close
 */
const closeInward = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.closeInward(req.params.id, req.user._id);
  res.json(ApiResponse.success('Inward challan closed', challan));
});

/**
 * Cancel challan (draft only)
 * POST /admin/manufacturing/job-work/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const challan = await jobWorkChallanService.cancel(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Job work challan cancelled', challan));
});

/**
 * Get challans by vendor
 * GET /admin/manufacturing/job-work/by-vendor/:vendorId
 */
const getByVendor = asyncHandler(async (req, res) => {
  const result = await jobWorkChallanService.getByVendor(req.params.vendorId, req.query);
  res.json(ApiResponse.success('Challans by vendor retrieved successfully', result));
});

/**
 * Get challans by Job Card
 * GET /admin/manufacturing/job-work/by-job-card/:jobCardId
 */
const getByJobCard = asyncHandler(async (req, res) => {
  const result = await jobWorkChallanService.getByJobCard(req.params.jobCardId);
  res.json(ApiResponse.success('Challans by job card retrieved successfully', result));
});

/**
 * Get pending outward challans
 * GET /admin/manufacturing/job-work/pending-outward
 */
const getPendingOutward = asyncHandler(async (req, res) => {
  const result = await jobWorkChallanService.getPendingOutward(req.query);
  res.json(ApiResponse.success('Pending outward challans retrieved successfully', result));
});

/**
 * Get outward challans ready for inward
 * GET /admin/manufacturing/job-work/ready-for-inward
 */
const getReadyForInward = asyncHandler(async (req, res) => {
  const { vendorId } = req.query;
  const result = await jobWorkChallanService.getReadyForInward(vendorId);
  res.json(ApiResponse.success('Challans ready for inward retrieved successfully', result));
});

/**
 * Get available items for job work outward from job card
 * Returns material issues with items that can still be sent to job work
 * GET /admin/manufacturing/job-work/available-items/:jobCardId
 */
const getAvailableItemsForOutward = asyncHandler(async (req, res) => {
  const { jobCardId } = req.params;

  if (!jobCardId) {
    return res.status(400).json({
      status: false,
      message: 'Job Card ID is required',
    });
  }

  const availableItems = await jobWorkChallanService.getAvailableItemsForOutward(jobCardId);
  res.json(ApiResponse.success('Available items for job work outward retrieved successfully', availableItems));
});

/**
 * Get material issues for job card that have available items
 * GET /admin/manufacturing/job-work/material-issues/:jobCardId
 */
const getMaterialIssuesForJobCard = asyncHandler(async (req, res) => {
  const { jobCardId } = req.params;

  if (!jobCardId) {
    return res.status(400).json({
      status: false,
      message: 'Job Card ID is required',
    });
  }

  const materialIssues = await jobWorkChallanService.getMaterialIssuesForJobCard(jobCardId);
  res.json(ApiResponse.success('Material issues for job card retrieved successfully', materialIssues));
});

/**
 * Validate outward challan items before sending
 * POST /admin/manufacturing/job-work/:id/validate
 */
const validateOutwardItems = asyncHandler(async (req, res) => {
  const challan = await jobWorkChallanService.getById(req.params.id);

  if (!challan) {
    return res.status(404).json({
      status: false,
      message: 'Job Work Challan not found',
    });
  }

  const errors = await jobWorkChallanService.validateOutwardItems(challan);

  if (errors.length > 0) {
    return res.status(400).json({
      status: false,
      message: 'Validation errors',
      errors,
    });
  }

  res.json(ApiResponse.success('Validation passed - all items are available', { valid: true }));
});

/**
 * Get Job Cards that have available items for Job Work Outward dropdown
 * Only returns Job Cards with confirmed Material Issues that have unsent items
 * GET /admin/manufacturing/job-work/job-cards-with-items
 */
const getJobCardsWithAvailableItems = asyncHandler(async (req, res) => {
  const jobCards = await jobWorkChallanService.getJobCardsWithAvailableItems();
  res.json(ApiResponse.success('Job Cards with available items retrieved successfully', jobCards));
});

module.exports = {
  createOutward,
  createInward,
  getAll,
  getById,
  update,
  remove,
  sendOutward,
  acknowledgeOutward,
  updateOutwardStatus,
  receiveInward,
  closeInward,
  cancel,
  getByVendor,
  getByJobCard,
  getPendingOutward,
  getReadyForInward,
  // New endpoints for job work reservation system
  getAvailableItemsForOutward,
  getMaterialIssuesForJobCard,
  validateOutwardItems,
  getJobCardsWithAvailableItems,
};
