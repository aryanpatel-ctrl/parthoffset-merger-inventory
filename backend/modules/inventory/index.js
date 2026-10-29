/**
 * Inventory Module
 * Handles all inventory operations
 */

module.exports = {
  models: {
    InventoryStock: require('./models/inventoryStock.model'),
    InventoryLocation: require('./models/inventoryLocation.model'),
    InventoryTransaction: require('./models/inventoryTransaction.model'),
    InventorySettings: require('./models/inventorySettings.model'),
    GRN: require('./models/grn.model'),
    MaterialRequisition: require('./models/materialRequisition.model'),
    PurchaseOrder: require('./models/purchaseOrder.model'),
    MaterialIssue: require('./models/materialIssue.model'),
    StockAdjustment: require('./models/stockAdjustment.model'),
    InventoryAudit: require('./models/inventoryAudit.model'),
    VendorRFQ: require('./models/vendorRFQ.model'),
    VendorQuote: require('./models/vendorQuote.model'),
  },
};
