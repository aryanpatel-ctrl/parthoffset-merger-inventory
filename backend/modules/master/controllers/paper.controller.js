const paperService = require('../services/paper.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create paper
 * POST /admin/paper
 */
exports.create = asyncHandler(async (req, res) => {
  const paper = await paperService.create(req.body, req.user);
  ApiResponse.created('Paper created successfully', paper).send(res);
});

/**
 * Get all papers
 * GET /admin/paper
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await paperService.getAll(req.query);
  ApiResponse.success('Papers fetched successfully', result).send(res);
});

/**
 * Get paper by ID
 * GET /admin/paper/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const paper = await paperService.getById(req.params.id);
  ApiResponse.success('Paper fetched successfully', paper).send(res);
});

/**
 * Update paper
 * PUT /admin/paper/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const paper = await paperService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Paper updated successfully', paper).send(res);
});

/**
 * Delete paper (soft delete)
 * DELETE /admin/paper/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await paperService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Paper deleted successfully').send(res);
});
