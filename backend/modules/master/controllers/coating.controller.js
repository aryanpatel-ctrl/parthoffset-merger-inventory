const coatingService = require('../services/coating.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create coating
 * POST /admin/coating
 */
exports.create = asyncHandler(async (req, res) => {
  const coating = await coatingService.create(req.body, req.user);
  ApiResponse.created('Coating created successfully', coating).send(res);
});

/**
 * Get all coatings
 * GET /admin/coating
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await coatingService.getAll(req.query);
  ApiResponse.success('Coatings fetched successfully', result).send(res);
});

/**
 * Get coating by ID
 * GET /admin/coating/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const coating = await coatingService.getById(req.params.id);
  ApiResponse.success('Coating fetched successfully', coating).send(res);
});

/**
 * Update coating
 * PUT /admin/coating/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const coating = await coatingService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Coating updated successfully', coating).send(res);
});

/**
 * Delete coating (soft delete)
 * DELETE /admin/coating/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await coatingService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Coating deleted successfully').send(res);
});
