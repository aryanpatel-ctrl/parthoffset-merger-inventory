const inventoryStockService = require('../services/inventoryStock.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Inventory Stock Controller
 * HTTP handlers for stock endpoints
 */

// Get all stock entries
exports.getAll = asyncHandler(async (req, res) => {
  const result = await inventoryStockService.getAll(req.query);
  res.json(
    ApiResponse.success('Stock entries fetched successfully', {
      data: result.data,
      pagination: result.pagination,
    })
  );
});

// Get stock by ID
exports.getById = asyncHandler(async (req, res) => {
  const stock = await inventoryStockService.getById(req.params.id);
  res.json(
    ApiResponse.success('Stock entry fetched successfully', stock)
  );
});

// Get low stock items (with pagination)
exports.getLowStock = asyncHandler(async (req, res) => {
  const result = await inventoryStockService.getLowStockItems(req.query);
  res.json(
    ApiResponse.success('Low stock items fetched', {
      data: result.data,
      pagination: result.pagination,
    })
  );
});

// Get stock by item
exports.getByItem = asyncHandler(async (req, res) => {
  const { itemId, itemType } = req.params;
  const stock = await inventoryStockService.getStockByItem(itemId, itemType);
  res.json(
    ApiResponse.success('Stock by item fetched', stock)
  );
});

// Get stock summary
exports.getSummary = asyncHandler(async (req, res) => {
  const { itemType } = req.query;
  const summary = await inventoryStockService.getStockSummary(itemType);
  res.json(
    ApiResponse.success('Stock summary fetched', summary)
  );
});

// Get transactions for a stock entry
exports.getTransactions = asyncHandler(async (req, res) => {
  const { limit } = req.query;
  const transactions = await inventoryStockService.getTransactions(
    req.params.id,
    limit ? parseInt(limit) : 50
  );
  res.json(
    ApiResponse.success('Transactions fetched', transactions)
  );
});

// Setting a quantity directly is refused (400): a change of quantity is a Stock Adjustment
exports.adjustStock = asyncHandler(async () => {
  await inventoryStockService.adjustStock();
});

// Stock rows whose quantity differs from their ledger (report only)
/** GET /stock/quarantine: goods held in quarantine, with age and source (#48) */
exports.getQuarantine = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quarantine', await inventoryStockService.getQuarantine()));
});

/** GET /stock/integrity: the last daily ledger-vs-balance check; POST /stock/integrity runs it now */
exports.getIntegrity = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Stock integrity', inventoryStockService.getIntegrity()));
});
exports.runIntegrity = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Stock integrity check done', await inventoryStockService.runIntegrityCheck()));
});

exports.reconcile = asyncHandler(async (req, res) => {
  const result = await inventoryStockService.reconcile();
  res.json(
    ApiResponse.success(
      result.mismatches.length
        ? `${result.mismatches.length} of ${result.stockRows} stock rows differ from the stock ledger`
        : `All ${result.stockRows} stock rows match the stock ledger`,
      result
    )
  );
});

// Set one stock row's quantity to what its ledger says
exports.rebuild = asyncHandler(async (req, res) => {
  const result = await inventoryStockService.rebuildBalance(req.params.id, req.user._id);
  res.json(
    ApiResponse.success(
      result.changed
        ? `${result.itemName}: ${result.before} → ${result.after} ${result.unit || ''} (from the stock ledger)`.trim()
        : `${result.itemName} already matches the stock ledger`,
      result
    )
  );
});

// Update stock levels (min/max/reorder)
exports.updateLevels = asyncHandler(async (req, res) => {
  const { minLevel, maxLevel, reorderLevel } = req.body;
  const stock = await inventoryStockService.update(
    req.params.id,
    { minLevel, maxLevel, reorderLevel },
    req.user._id
  );
  res.json(
    ApiResponse.success('Stock levels updated successfully', stock)
  );
});
