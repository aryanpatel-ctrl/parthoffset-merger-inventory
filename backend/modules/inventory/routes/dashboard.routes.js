const express = require('express');
const router = express.Router();

// Controller
const inventoryDashboardController = require('../controllers/inventoryDashboard.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');

// ============================================
// INVENTORY DASHBOARD ROUTES
// Base path: /admin/inventory/dashboard
// ============================================

// Complete dashboard data
router.get('/',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getDashboardData
);

// Individual dashboard components
router.get('/stock-summary',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getStockSummary
);

router.get('/pending-approvals',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getPendingApprovals
);

router.get('/recent-transactions',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getRecentTransactions
);

router.get('/low-stock-count',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getLowStockCount
);

router.get('/stock-by-category',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getStockByCategory
);

router.get('/monthly-trend',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getMonthlyTrend
);

router.get('/today-activity',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getTodayActivity
);

router.get('/document-counts',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getDocumentCounts
);

router.get('/top-items',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getTopItemsByValue
);

router.get('/expiring-items',
  checkPermission(['inventoryDashboard_read', 'inventoryStock_read']),
  inventoryDashboardController.getExpiringItems
);

module.exports = router;
