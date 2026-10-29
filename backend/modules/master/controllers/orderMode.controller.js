const orderModeService = require('../services/orderMode.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create order mode
 * POST /admin/order-mode
 */
exports.create = asyncHandler(async (req, res) => {
  const orderMode = await orderModeService.create(req.body, req.user);
  ApiResponse.created('Order mode created successfully', orderMode).send(res);
});

/**
 * Get all order modes
 * GET /admin/order-mode
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await orderModeService.getAll(req.query);
  ApiResponse.success('Order modes fetched successfully', result).send(res);
});

/**
 * Get order mode by ID
 * GET /admin/order-mode/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const orderMode = await orderModeService.getById(req.params.id);
  ApiResponse.success('Order mode fetched successfully', orderMode).send(res);
});

/**
 * Update order mode
 * PUT /admin/order-mode/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const orderMode = await orderModeService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Order mode updated successfully', orderMode).send(res);
});

/**
 * Delete order mode (soft delete)
 * DELETE /admin/order-mode/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await orderModeService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Order mode deleted successfully').send(res);
});
