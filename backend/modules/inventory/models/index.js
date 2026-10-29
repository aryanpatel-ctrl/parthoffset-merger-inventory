/**
 * Inventory Module - Models Index
 */

module.exports = {
  MaterialRequisition: require('./materialRequisition.model'),
  PurchaseOrder: require('./purchaseOrder.model'),
  VendorRFQ: require('./vendorRFQ.model'),
  VendorQuote: require('./vendorQuote.model'),
  QuotationReview: require('./quotationReview.model'),
  GRN: require('./grn.model'),
  MaterialIssue: require('./materialIssue.model'),
  StockAdjustment: require('./stockAdjustment.model'),
  StockTransfer: require('./stockTransfer.model'),
  ItemSupplier: require('./itemSupplier.model'),
  RateContract: require('./rateContract.model'),
  GateEntry: require('./gateEntry.model'),
  InventoryAudit: require('./inventoryAudit.model'),
  InventoryLocation: require('./inventoryLocation.model'),
  InventorySettings: require('./inventorySettings.model'),
  InventoryStock: require('./inventoryStock.model'),
  InventoryTransaction: require('./inventoryTransaction.model'),
  PurchaseReturn: require('./purchaseReturn.model'),
  DebitNote: require('./debitNote.model'),
  WhatsAppMessage: require('./whatsappMessage.model'),
  ReturnSupplierLink: require('./returnSupplierLink.model'),
  InventoryLock: require('./inventoryLock.model'),
  // Reorder level per item (Stock › Low stock)
  ItemReorderRule: require('./itemReorderRule.model'),
};
