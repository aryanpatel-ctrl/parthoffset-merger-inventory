const designationService = require('../services/designation.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create designation
 * POST /admin/designation
 */
exports.create = asyncHandler(async (req, res) => {
  const designation = await designationService.create(req.body, req.user);
  ApiResponse.created('Designation created successfully', designation).send(res);
});

/**
 * Get all designations
 * GET /admin/designation
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await designationService.getAll(req.query);
  ApiResponse.success('Designations fetched successfully', result).send(res);
});

/**
 * Get designation by ID
 * GET /admin/designation/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const designation = await designationService.getById(req.params.id);
  ApiResponse.success('Designation fetched successfully', designation).send(res);
});

/**
 * Update designation
 * PUT /admin/designation/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const designation = await designationService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Designation updated successfully', designation).send(res);
});

/**
 * Delete designation (soft delete)
 * DELETE /admin/designation/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await designationService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Designation deleted successfully').send(res);
});
