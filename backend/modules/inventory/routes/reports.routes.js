const express = require('express');
const router = express.Router();

// Controller
const inventoryReportController = require('../controllers/inventoryReport.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validateQuery } = require('../../../core/middlewares/validate.middleware');

// Validators: bad ids / dates / sizes are a 400 with the reason, never a 500 from the database driver
const v = require('../validators/inventoryReport.validator');

// ============================================
// INVENTORY REPORTS ROUTES
// Base path: /admin/inventory/reports
// ============================================

// Stock Summary Report
router.get('/stock-summary',
  checkPermission('inventoryReport_read'),
  validateQuery(v.stockSummarySchema),
  inventoryReportController.getStockSummary
);

// Stock Movement Report
router.get('/stock-movement',
  checkPermission('inventoryReport_read'),
  validateQuery(v.stockMovementSchema),
  inventoryReportController.getStockMovement
);

// Low Stock Alert Report
router.get('/low-stock',
  checkPermission('inventoryReport_read'),
  validateQuery(v.lowStockSchema),
  inventoryReportController.getLowStockAlert
);

// Dead Stock Report
router.get('/dead-stock',
  checkPermission('inventoryReport_read'),
  validateQuery(v.deadStockSchema),
  inventoryReportController.getDeadStock
);

// Stock Aging Report (lot age buckets, locked value, expiry / re-test flags)
router.get('/stock-aging',
  checkPermission('inventoryReport_read'),
  validateQuery(v.stockAgingSchema),
  inventoryReportController.getStockAging
);

// Transaction History Report
router.get('/transaction-history',
  checkPermission('inventoryReport_read'),
  validateQuery(v.transactionHistorySchema),
  inventoryReportController.getTransactionHistory
);

// Supplier Purchase Report
router.get('/supplier-purchase',
  checkPermission('inventoryReport_read'),
  validateQuery(v.vendorPurchaseSchema),
  inventoryReportController.getSupplierPurchaseReport
);

// Consumption Report
router.get('/consumption',
  checkPermission('inventoryReport_read'),
  validateQuery(v.consumptionSchema),
  inventoryReportController.getConsumptionReport
);

module.exports = router;
