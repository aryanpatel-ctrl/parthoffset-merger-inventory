const userService = require('../services/user.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create user
 * POST /admin/user
 */
exports.create = asyncHandler(async (req, res) => {
  const user = await userService.create(req.body, req.user);
  ApiResponse.created('User created successfully', user).send(res);
});

/**
 * Get all users
 * GET /admin/user
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await userService.getAll(req.query);
  ApiResponse.success('Users fetched successfully', result).send(res);
});

/**
 * Get users for dropdown (active users only)
 * GET /admin/user/dropdown
 */
exports.getDropdown = asyncHandler(async (req, res) => {
  const users = await userService.getDropdown(req.query);
  ApiResponse.success('Users fetched for dropdown', users).send(res);
});

/**
 * Get user by ID
 * GET /admin/user/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const user = await userService.getById(req.params.id);
  ApiResponse.success('User fetched successfully', user).send(res);
});

/**
 * Update user
 * PUT /admin/user/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const user = await userService.update(req.params.id, req.body, req.user);
  ApiResponse.success('User updated successfully', user).send(res);
});

/**
 * Delete user (soft delete)
 * DELETE /admin/user/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await userService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('User deleted successfully').send(res);
});

/**
 * Change user password (self)
 * POST /admin/user/change-password
 */
exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  await userService.changePassword(req.user, currentPassword, newPassword);
  ApiResponse.success('Password changed successfully').send(res);
});

/**
 * Reset user password (admin action)
 * POST /admin/user/:id/reset-password
 */
exports.resetPassword = asyncHandler(async (req, res) => {
  const newPassword = await userService.resetPassword(req.params.id);
  ApiResponse.success('Password reset successfully', { newPassword }).send(res);
});

/**
 * Update user permissions
 * PUT /admin/user/:id/permissions
 */
exports.updatePermissions = asyncHandler(async (req, res) => {
  const user = await userService.updatePermissions(
    req.params.id,
    req.body,
    req.user
  );
  ApiResponse.success('User permissions updated successfully', user).send(res);
});

/**
 * Invalidate user sessions
 * POST /admin/user/:id/invalidate-sessions
 */
exports.invalidateSessions = asyncHandler(async (req, res) => {
  await userService.invalidateSessions(req.params.id);
  ApiResponse.success('User sessions invalidated successfully').send(res);
});
