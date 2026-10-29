const inventoryTransactionService = require('../services/inventoryTransaction.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Transaction Controller
 * Handles HTTP requests for inventory transaction audit log
 */

/**
 * Get all transactions with pagination
 * GET /admin/inventory/transaction
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await inventoryTransactionService.getAll(req.query);
  res.json(ApiResponse.success('Transactions retrieved successfully', result));
});

/**
 * Get transaction by ID
 * GET /admin/inventory/transaction/:id
 */
const getById = asyncHandler(async (req, res) => {
  const transaction = await inventoryTransactionService.getById(req.params.id);
  res.json(ApiResponse.success('Transaction retrieved successfully', transaction));
});

/**
 * Get transactions by item (stock)
 * GET /admin/inventory/transaction/by-item/:stockId
 */
const getByItem = asyncHandler(async (req, res) => {
  const result = await inventoryTransactionService.getByItem(req.params.stockId, req.query);
  res.json(ApiResponse.success('Item transactions retrieved successfully', result));
});

/**
 * Get transaction stats
 * GET /admin/inventory/transaction/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await inventoryTransactionService.getStats();
  res.json(ApiResponse.success('Transaction stats retrieved successfully', stats));
});

module.exports = {
  getAll,
  getById,
  getByItem,
  getStats,
};
