const roleService = require('../services/role.service');
const { asyncHandler } = require('../../../core/utils');
const { ApiResponse } = require('../../../core/utils');

/**
 * Create role
 * POST /admin/role
 */
exports.create = asyncHandler(async (req, res) => {
  const role = await roleService.create(req.body, req.user);
  ApiResponse.created('Role created successfully', role).send(res);
});

/**
 * Get all roles
 * GET /admin/role
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await roleService.getAll(req.query);
  ApiResponse.success('Roles fetched successfully', result).send(res);
});

/**
 * Get role by ID
 * GET /admin/role/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const role = await roleService.getById(req.params.id);
  ApiResponse.success('Role fetched successfully', role).send(res);
});

/**
 * Update role
 * PUT /admin/role/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const role = await roleService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Role updated successfully', role).send(res);
});

/**
 * Delete role (soft delete)
 * DELETE /admin/role/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await roleService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Role deleted successfully').send(res);
});

/**
 * Get role permissions
 * GET /admin/role/:id/permissions
 */
exports.getPermissions = asyncHandler(async (req, res) => {
  const permissions = await roleService.getPermissions(req.params.id);
  ApiResponse.success('Role permissions fetched successfully', permissions).send(res);
});

/**
 * Add permissions to role
 * POST /admin/role/:id/permissions
 */
exports.addPermissions = asyncHandler(async (req, res) => {
  const { permissions } = req.body;
  const role = await roleService.addPermissions(req.params.id, permissions, req.user);
  ApiResponse.success('Permissions added successfully', role).send(res);
});

/**
 * Remove permissions from role
 * DELETE /admin/role/:id/permissions
 */
exports.removePermissions = asyncHandler(async (req, res) => {
  const { permissions } = req.body;
  const role = await roleService.removePermissions(req.params.id, permissions, req.user);
  ApiResponse.success('Permissions removed successfully', role).send(res);
});
