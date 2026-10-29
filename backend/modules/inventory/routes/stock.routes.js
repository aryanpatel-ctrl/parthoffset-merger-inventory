const express = require('express');
const router = express.Router();
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

// Controller
const inventoryStockController = require('../controllers/inventoryStock.controller');

// Middlewares
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');

// Validators
const { updateLevelsSchema } = require('../validators/inventoryStock.validator');
const { idParamSchema } = require('../../../validators');

// ============================================
// STOCK ROUTES
// Base path: /admin/inventory/stock
// ============================================

// Get low stock items
router.get('/low-stock',
  checkPermission('inventoryStock_read'),
  inventoryStockController.getLowStock
);

// Get stock summary
router.get('/summary',
  checkPermission('inventoryStock_read'),
  inventoryStockController.getSummary
);

// Stock rows against the stock ledger: a report of the rows whose quantity differs (nothing is changed)
router.get('/reconcile',
  checkPermission('inventoryStock_read'),
  inventoryStockController.reconcile
);

// Goods in quarantine with their age and source (#48)
router.get('/quarantine', checkPermission('inventoryStock_read'), inventoryStockController.getQuarantine);

// Ledger vs balance check (#67): last result, or run it now
router.get('/integrity', checkPermission('inventoryStock_read'), inventoryStockController.getIntegrity);
router.post('/integrity', checkPermission('inventoryStock_read'), inventoryStockController.runIntegrity);

// Stock per item (Stock Balance list) and one item's page: lots, reservations, coming in, movements
router.get('/items',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    const result = await require('../services/stockItems.service').list(req.query);
    res.json(ApiResponse.success('Stock per item', result));
  })
);
router.get('/items/:itemType/:ref',
  checkPermission('inventoryStock_read'),
  asyncHandler(async (req, res) => {
    const data = await require('../services/stockItems.service').detail(req.params.itemType, req.params.ref);
    res.json(ApiResponse.success('Item stock', data));
  })
);

// Get all stock entries
router.get('/',
  checkPermission('inventoryStock_read'),
  inventoryStockController.getAll
);

// Get stock by ID
router.get('/:id',
  checkPermission('inventoryStock_read'),
  validateParams(idParamSchema),
  inventoryStockController.getById
);

// Get transactions for a stock entry
router.get('/:id/transactions',
  checkPermission('inventoryStock_read'),
  validateParams(idParamSchema),
  inventoryStockController.getTransactions
);

// Get stock by item
router.get('/item/:itemType/:itemId',
  checkPermission('inventoryStock_read'),
  inventoryStockController.getByItem
);

// Explicit repair of one row: quantity set to what its ledger says
router.post('/:id/rebuild',
  checkPermission('inventoryStock_adjust'),
  validateParams(idParamSchema),
  inventoryStockController.rebuild
);

// Setting a quantity directly is refused: use a Stock Adjustment
router.post('/adjust',
  checkPermission('inventoryStock_adjust'),
  inventoryStockController.adjustStock
);

// Update stock levels (min/max/reorder)
router.put('/:id/levels',
  checkPermission('inventoryStock_update'),
  validateParams(idParamSchema),
  validate(updateLevelsSchema),
  inventoryStockController.updateLevels
);

module.exports = router;
