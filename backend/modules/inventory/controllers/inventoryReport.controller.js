const inventoryReportService = require('../services/inventoryReport.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Report Controller
 * Handles HTTP requests for inventory reports
 */

/**
 * Get Stock Summary Report
 * GET /admin/inventory/reports/stock-summary
 */
const getStockSummary = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getStockSummary(req.query);
  res.json(ApiResponse.success('Stock summary report generated', result));
});

/**
 * Get Stock Movement Report
 * GET /admin/inventory/reports/stock-movement
 */
const getStockMovement = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getStockMovement(req.query);
  res.json(ApiResponse.success('Stock movement report generated', result));
});

/**
 * Get Low Stock Alert Report
 * GET /admin/inventory/reports/low-stock
 */
const getLowStockAlert = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getLowStockAlert(req.query);
  res.json(ApiResponse.success('Low stock alert report generated', result));
});

/**
 * Get Dead Stock Report
 * GET /admin/inventory/reports/dead-stock
 */
const getDeadStock = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getDeadStock(req.query);
  res.json(ApiResponse.success('Dead stock report generated', result));
});

/**
 * Get Transaction History Report
 * GET /admin/inventory/reports/transaction-history
 */
const getTransactionHistory = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getTransactionHistory(req.query);
  res.json(ApiResponse.success('Transaction history report generated', result));
});

/**
 * Get Supplier Purchase Report
 * GET /admin/inventory/reports/supplier-purchase
 */
const getSupplierPurchaseReport = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getSupplierPurchaseReport(req.query);
  res.json(ApiResponse.success('Supplier purchase report generated', result));
});

/**
 * Get Consumption Report
 * GET /admin/inventory/reports/consumption
 */
const getConsumptionReport = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getConsumptionReport(req.query);
  res.json(ApiResponse.success('Consumption report generated', result));
});

/**
 * Stock Aging report (lot age buckets, locked value, expiry / re-test flags)
 * GET /admin/inventory/reports/stock-aging
 */
const getStockAging = asyncHandler(async (req, res) => {
  const result = await inventoryReportService.getStockAging(req.query);
  res.json(ApiResponse.success('Stock aging report generated', result));
});

module.exports = {
  getStockSummary,
  getStockMovement,
  getLowStockAlert,
  getDeadStock,
  getStockAging,
  getTransactionHistory,
  getSupplierPurchaseReport,
  getConsumptionReport,
};
