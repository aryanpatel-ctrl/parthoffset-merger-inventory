/**
 * Inventory Module Validators
 * Exports all validators for the inventory module
 */

module.exports = {
  grn: require('./grn.validator'),
  inventoryAudit: require('./inventoryAudit.validator'),
  inventoryLocation: require('./inventoryLocation.validator'),
  inventoryReport: require('./inventoryReport.validator'),
  inventorySettings: require('./inventorySettings.validator'),
  inventoryStock: require('./inventoryStock.validator'),
  materialIssue: require('./materialIssue.validator'),
  materialRequisition: require('./materialRequisition.validator'),
  purchaseOrder: require('./purchaseOrder.validator'),
  stockAdjustment: require('./stockAdjustment.validator'),
  vendorRFQ: require('./vendorRFQ.validator'),
};
