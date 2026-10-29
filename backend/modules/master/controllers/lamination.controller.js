const laminationService = require('../services/lamination.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create lamination
 * POST /admin/lamination
 */
exports.create = asyncHandler(async (req, res) => {
  const lamination = await laminationService.create(req.body, req.user);
  ApiResponse.created('Lamination created successfully', lamination).send(res);
});

/**
 * Get all laminations
 * GET /admin/lamination
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await laminationService.getAll(req.query);
  ApiResponse.success('Laminations fetched successfully', result).send(res);
});

/**
 * Get lamination by ID
 * GET /admin/lamination/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const lamination = await laminationService.getById(req.params.id);
  ApiResponse.success('Lamination fetched successfully', lamination).send(res);
});

/**
 * Update lamination
 * PUT /admin/lamination/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const lamination = await laminationService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Lamination updated successfully', lamination).send(res);
});

/**
 * Delete lamination (soft delete)
 * DELETE /admin/lamination/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await laminationService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Lamination deleted successfully').send(res);
});
