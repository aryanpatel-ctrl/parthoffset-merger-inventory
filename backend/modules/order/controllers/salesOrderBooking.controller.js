const salesOrderBookingService = require('../services/salesOrderBooking.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create SalesOrderBooking
 * @route POST /admin/sales-order-booking
 */
const create = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const sob = await salesOrderBookingService.create(req.body, userId);
  ApiResponse.created('Sales Order Booking created successfully', sob).send(res);
});

/**
 * Get all SalesOrderBooking with pagination
 * @route GET /admin/sales-order-booking
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await salesOrderBookingService.getAll(req.query);
  ApiResponse.success('Sales Order Bookings fetched successfully', result).send(res);
});

/**
 * Get SalesOrderBooking by ID
 * @route GET /admin/sales-order-booking/:id
 */
const getById = asyncHandler(async (req, res) => {
  const sob = await salesOrderBookingService.getById(req.params.id);
  ApiResponse.success('Sales Order Booking fetched successfully', sob).send(res);
});

/**
 * Get SalesOrderBooking with related records (ArtWork)
 * @route GET /admin/sales-order-booking/:id/with-related
 */
const getWithRelated = asyncHandler(async (req, res) => {
  const result = await salesOrderBookingService.getWithRelated(req.params.id);
  ApiResponse.success('Sales Order Booking with related records fetched successfully', result).send(res);
});

/**
 * Update SalesOrderBooking
 * @route PUT /admin/sales-order-booking/:id
 * @route PATCH /admin/sales-order-booking/:id
 */
const update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const sob = await salesOrderBookingService.update(req.params.id, req.body, userId);
  ApiResponse.success('Sales Order Booking updated successfully', sob).send(res);
});

/**
 * Delete SalesOrderBooking (soft delete)
 * @route DELETE /admin/sales-order-booking/:id
 */
const deleteSob = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const sob = await salesOrderBookingService.delete(req.params.id, userId, reason);
  ApiResponse.success('Sales Order Booking deleted successfully', { _id: sob._id }).send(res);
});

/**
 * Get pending SOBs count
 * @route GET /admin/sales-order-booking/pending-count
 */
const getPendingCount = asyncHandler(async (req, res) => {
  const count = await salesOrderBookingService.getPendingCount();
  ApiResponse.success('Pending count fetched successfully', { count }).send(res);
});

/**
 * Get SOBs by client
 * @route GET /admin/sales-order-booking/by-client/:clientId
 */
const getByClient = asyncHandler(async (req, res) => {
  const sobs = await salesOrderBookingService.findByClient(req.params.clientId);
  ApiResponse.success('Sales Order Bookings fetched successfully', sobs).send(res);
});

/**
 * Get SOB by OrderReceived ID
 * @route GET /admin/sales-order-booking/by-order/:orderReceivedId
 */
const getByOrderReceivedId = asyncHandler(async (req, res) => {
  const sob = await salesOrderBookingService.findByOrderReceivedId(req.params.orderReceivedId);
  ApiResponse.success('Sales Order Booking fetched successfully', sob).send(res);
});

/**
 * Update Quantity of SalesOrderBooking
 * @route PUT /admin/sales-order-booking/:id/update-quantity
 */
const updateQuantity = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const sob = await salesOrderBookingService.updateQuantity(req.params.id, req.body, userId);
  ApiResponse.success('Sales Order Booking quantity updated successfully', sob).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  getWithRelated,
  update,
  updateQuantity,
  delete: deleteSob,
  getPendingCount,
  getByClient,
  getByOrderReceivedId,
};
