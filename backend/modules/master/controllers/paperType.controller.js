const paperTypeService = require('../services/paperType.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create paper type
 * POST /admin/paper-type
 */
exports.create = asyncHandler(async (req, res) => {
  const paperType = await paperTypeService.create(req.body, req.user);
  ApiResponse.created('Paper type created successfully', paperType).send(res);
});

/**
 * Get all paper types
 * GET /admin/paper-type
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await paperTypeService.getAll(req.query);
  ApiResponse.success('Paper types fetched successfully', result).send(res);
});

/**
 * Get paper type by ID
 * GET /admin/paper-type/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const paperType = await paperTypeService.getById(req.params.id);
  ApiResponse.success('Paper type fetched successfully', paperType).send(res);
});

/**
 * Update paper type
 * PUT /admin/paper-type/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const paperType = await paperTypeService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Paper type updated successfully', paperType).send(res);
});

/**
 * Delete paper type (soft delete)
 * DELETE /admin/paper-type/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await paperTypeService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Paper type deleted successfully').send(res);
});
