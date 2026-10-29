const express = require('express');
const router = express.Router();
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

// Controller
const inventoryTransactionController = require('../controllers/inventoryTransaction.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');

/**
 * Inventory Transaction Routes
 * Base path: /admin/inventory/transaction
 */

// Get transaction stats (before :id route to avoid conflict)
router.get('/stats',
  checkPermission('inventoryStock_read'),
  inventoryTransactionController.getStats
);

// Get transactions by item
router.get('/by-item/:stockId',
  checkPermission('inventoryStock_read'),
  inventoryTransactionController.getByItem
);

// Get all transactions with pagination
router.get('/',
  checkPermission('inventoryStock_read'),
  inventoryTransactionController.getAll
);

// Get transaction by ID
// One entry's page: bin and item balances after it, its lot, its document, the reversal pair
router.get('/:id/detail',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    res.json(ApiResponse.success('Ledger entry', await require('../services/ledgerView').detail(req.params.id)));
  })
);

router.get('/:id',
  checkPermission('inventoryStock_read'),
  inventoryTransactionController.getById
);

module.exports = router;
