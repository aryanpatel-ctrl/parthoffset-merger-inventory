const departmentService = require('../services/department.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create department
 * POST /admin/department
 */
exports.create = asyncHandler(async (req, res) => {
  const department = await departmentService.create(req.body, req.user);
  ApiResponse.created('Department created successfully', department).send(res);
});

/**
 * Get all departments
 * GET /admin/department
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await departmentService.getAll(req.query);
  ApiResponse.success('Departments fetched successfully', result).send(res);
});

/**
 * Get department by ID
 * GET /admin/department/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const department = await departmentService.getById(req.params.id);
  ApiResponse.success('Department fetched successfully', department).send(res);
});

/**
 * Update department
 * PUT /admin/department/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const department = await departmentService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Department updated successfully', department).send(res);
});

/**
 * Delete department (soft delete)
 * DELETE /admin/department/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await departmentService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Department deleted successfully').send(res);
});
