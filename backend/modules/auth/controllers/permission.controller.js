const permissionService = require('../services/permission.service');
const { asyncHandler } = require('../../../core/utils');
const { ApiResponse } = require('../../../core/utils');

/**
 * Create permission
 * POST /admin/permission
 */
exports.create = asyncHandler(async (req, res) => {
  const permission = await permissionService.create(req.body, req.user);
  ApiResponse.created('Permission created successfully', permission).send(res);
});

/**
 * Get all permissions
 * GET /admin/permission
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await permissionService.getAll(req.query);
  ApiResponse.success('Permissions fetched successfully', result).send(res);
});

/**
 * Get permission by ID
 * GET /admin/permission/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const permission = await permissionService.getById(req.params.id);
  ApiResponse.success('Permission fetched successfully', permission).send(res);
});

/**
 * Update permission
 * PUT /admin/permission/:id
 * Note: Only editable fields (description, isActive, status) can be updated
 */
exports.update = asyncHandler(async (req, res) => {
  const permission = await permissionService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Permission updated successfully', permission).send(res);
});

/**
 * Delete permission (soft delete)
 * DELETE /admin/permission/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await permissionService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Permission deleted successfully').send(res);
});

/**
 * Get permissions grouped by module
 * GET /admin/permission/grouped
 */
exports.getGrouped = asyncHandler(async (req, res) => {
  const grouped = await permissionService.getGroupedByModule();
  ApiResponse.success('Permissions grouped by module', grouped).send(res);
});

/**
 * Get all permissions without pagination
 * GET /admin/permission/all
 * Used for role edit page where all permissions need to be displayed
 * Returns unique MODULES (not individual permissions) for the ManagePermissions UI
 */
exports.getAllWithoutPagination = asyncHandler(async (req, res) => {
  // Return unique modules for the ManagePermissions component
  const modules = await permissionService.getUniqueModules();
  ApiResponse.success('All modules fetched successfully', {
    data: modules,
    total: modules.length
  }).send(res);
});
