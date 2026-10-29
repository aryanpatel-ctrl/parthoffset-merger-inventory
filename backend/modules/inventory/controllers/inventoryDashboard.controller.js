const inventoryDashboardService = require('../services/inventoryDashboard.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Dashboard Controller
 * Handles HTTP requests for dashboard data
 */

/**
 * Get complete dashboard data
 * GET /admin/inventory/dashboard
 */
const getDashboardData = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getDashboardData();
  res.json(ApiResponse.success('Dashboard data retrieved', result));
});

/**
 * Get stock summary
 * GET /admin/inventory/dashboard/stock-summary
 */
const getStockSummary = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getStockSummary();
  res.json(ApiResponse.success('Stock summary retrieved', result));
});

/**
 * Get pending approvals count
 * GET /admin/inventory/dashboard/pending-approvals
 */
const getPendingApprovals = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getPendingApprovals();
  res.json(ApiResponse.success('Pending approvals retrieved', result));
});

/**
 * Get recent transactions
 * GET /admin/inventory/dashboard/recent-transactions
 */
const getRecentTransactions = asyncHandler(async (req, res) => {
  const { limit = 10 } = req.query;
  const result = await inventoryDashboardService.getRecentTransactions(parseInt(limit));
  res.json(ApiResponse.success('Recent transactions retrieved', result));
});

/**
 * Get low stock count
 * GET /admin/inventory/dashboard/low-stock-count
 */
const getLowStockCount = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getLowStockCount();
  res.json(ApiResponse.success('Low stock count retrieved', result));
});

/**
 * Get stock by category
 * GET /admin/inventory/dashboard/stock-by-category
 */
const getStockByCategory = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getStockByCategory();
  res.json(ApiResponse.success('Stock by category retrieved', result));
});

/**
 * Get monthly trend
 * GET /admin/inventory/dashboard/monthly-trend
 */
const getMonthlyTrend = asyncHandler(async (req, res) => {
  const { months = 6 } = req.query;
  const result = await inventoryDashboardService.getMonthlyTrend(parseInt(months));
  res.json(ApiResponse.success('Monthly trend retrieved', result));
});

/**
 * Get today's activity
 * GET /admin/inventory/dashboard/today-activity
 */
const getTodayActivity = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getTodayActivity();
  res.json(ApiResponse.success('Today activity retrieved', result));
});

/**
 * Get document counts
 * GET /admin/inventory/dashboard/document-counts
 */
const getDocumentCounts = asyncHandler(async (req, res) => {
  const result = await inventoryDashboardService.getDocumentCounts();
  res.json(ApiResponse.success('Document counts retrieved', result));
});

/**
 * Get top items by value
 * GET /admin/inventory/dashboard/top-items
 */
const getTopItemsByValue = asyncHandler(async (req, res) => {
  const { limit = 10 } = req.query;
  const result = await inventoryDashboardService.getTopItemsByValue(parseInt(limit));
  res.json(ApiResponse.success('Top items retrieved', result));
});

/**
 * Get expiring items
 * GET /admin/inventory/dashboard/expiring-items
 */
const getExpiringItems = asyncHandler(async (req, res) => {
  const { days = 30 } = req.query;
  const result = await inventoryDashboardService.getExpiringItems(parseInt(days));
  res.json(ApiResponse.success('Expiring items retrieved', result));
});

module.exports = {
  getDashboardData,
  getStockSummary,
  getPendingApprovals,
  getRecentTransactions,
  getLowStockCount,
  getStockByCategory,
  getMonthlyTrend,
  getTodayActivity,
  getDocumentCounts,
  getTopItemsByValue,
  getExpiringItems,
};
