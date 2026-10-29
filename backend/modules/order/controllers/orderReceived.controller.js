  const orderReceivedService = require('../services/orderReceived.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create OrderReceived
 * @route POST /admin/order-received
 */
const create = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const result = await orderReceivedService.create(req.body, userId);

  // Handle multiple orders created (one per product)
  if (result.multiple) {
    return ApiResponse.created(
      `${result.count} orders created successfully (one for each product)`,
      { data: result.data, allCreated: result.allCreated }
    ).send(res);
  }

  ApiResponse.created('Order created successfully', result).send(res);
});

/**
 * Get all OrderReceived with pagination
 * @route GET /admin/order-received
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await orderReceivedService.getAll(req.query);
  ApiResponse.success('Orders fetched successfully', result).send(res);
});

/**
 * Get OrderReceived by ID
 * @route GET /admin/order-received/:id
 */
const getById = asyncHandler(async (req, res) => {
  const order = await orderReceivedService.getById(req.params.id);
  ApiResponse.success('Order fetched successfully', order).send(res);
});

/**
 * Update OrderReceived
 * @route PUT /admin/order-received/:id
 * @route PATCH /admin/order-received/:id
 */
const update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const order = await orderReceivedService.update(req.params.id, req.body, userId);
  ApiResponse.success('Order updated successfully', order).send(res);
});

/**
 * Delete OrderReceived (soft delete)
 * @route DELETE /admin/order-received/:id
 */
const deleteOrder = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const reason = req.query.reason || req.body?.cancelReason || req.body?.reason || req.body?.editReasons || '';
  const order = await orderReceivedService.delete(req.params.id, userId, reason);
  ApiResponse.success('Order deleted successfully', { _id: order._id }).send(res);
});

/**
 * Get pending orders count
 * @route GET /admin/order-received/pending-count
 */
const getPendingCount = asyncHandler(async (req, res) => {
  const count = await orderReceivedService.getPendingCount();
  ApiResponse.success('Pending count fetched successfully', { count }).send(res);
});

/**
 * Get orders by client
 * @route GET /admin/order-received/by-client/:clientId
 */
const getByClient = asyncHandler(async (req, res) => {
  const orders = await orderReceivedService.findByClient(req.params.clientId);
  ApiResponse.success('Orders fetched successfully', orders).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  update,
  delete: deleteOrder,
  getPendingCount,
  getByClient,
};
