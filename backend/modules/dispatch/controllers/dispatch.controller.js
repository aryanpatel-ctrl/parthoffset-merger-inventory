//dispatch.controller.js//
const dispatchService = require("../services/dispatch.service");
const asyncHandler = require("../../../core/utils/asyncHandler");
const ApiResponse = require("../../../core/utils/ApiResponse");
const ApiError = require("../../../core/utils/ApiError");

/**
 * Get all dispatch records
 * GET /admin/dispatch
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await dispatchService.getAll(req.query);
  ApiResponse.success("Dispatches fetched successfully", result).send(res);
});

/**
 * Get dispatch record by ID
 * GET /admin/dispatch/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const doc = await dispatchService.getById(req.params.id);
  if (!doc) {
    throw ApiError.notFound("Dispatch record not found");
  }
  ApiResponse.success("Dispatch fetched successfully", doc).send(res);
});

/**
 * Create dispatch record
 * POST /admin/dispatch
 */
exports.create = asyncHandler(async (req, res) => {
  const { challanNo, client } = req.body;
  if (!challanNo || !client) {
    throw ApiError.badRequest("Challan Number and Client are required");
  }
  const userId = req.user?._id || req.user?.id || null;
  const doc = await dispatchService.create(req.body, userId);
  ApiResponse.created("Dispatch created successfully", doc).send(res);
});

/**
 * Update dispatch record
 * PUT /admin/dispatch/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.id || null;
  const doc = await dispatchService.update(req.params.id, req.body, userId);
  if (!doc) {
    throw ApiError.notFound("Dispatch record not found");
  }
  ApiResponse.success("Dispatch updated successfully", doc).send(res);
});

/**
 * Delete dispatch record
 * DELETE /admin/dispatch/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user?.id || null;
  const doc = await dispatchService.delete(req.params.id, userId);
  if (!doc) {
    throw ApiError.notFound("Dispatch record not found");
  }
  ApiResponse.success("Dispatch deleted successfully", doc).send(res);
});
