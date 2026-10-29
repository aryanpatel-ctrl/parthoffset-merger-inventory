/**
 * Seed script for Inventory Module Permissions
 * Run with: node seed_inventory_permissions.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const Permission = require('./core/models/permission.model');
const InventorySettings = require('./modules/inventory/models/inventorySettings.model');
const InventoryLocation = require('./modules/inventory/models/inventoryLocation.model');

// Inventory permissions to seed
// Schema requires: permissionName, permissionValue, moduleName, actionType (enum: read/create/update/delete)
const inventoryPermissions = [
  // Inventory Dashboard
  { permissionName: 'inventoryDashboard_read', permissionValue: 'inventoryDashboard_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory dashboard' },

  // Inventory Location
  { permissionName: 'inventoryLocation_create', permissionValue: 'inventoryLocation_create', moduleName: 'Inventory', actionType: 'create', description: 'Create inventory locations' },
  { permissionName: 'inventoryLocation_read', permissionValue: 'inventoryLocation_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory locations' },
  { permissionName: 'inventoryLocation_update', permissionValue: 'inventoryLocation_update', moduleName: 'Inventory', actionType: 'update', description: 'Update inventory locations' },
  { permissionName: 'inventoryLocation_delete', permissionValue: 'inventoryLocation_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete inventory locations' },

  // Inventory Stock
  { permissionName: 'inventoryStock_read', permissionValue: 'inventoryStock_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory stock' },
  { permissionName: 'inventoryStock_update', permissionValue: 'inventoryStock_update', moduleName: 'Inventory', actionType: 'update', description: 'Update stock levels' },
  { permissionName: 'inventoryStock_adjust', permissionValue: 'inventoryStock_adjust', moduleName: 'Inventory', actionType: 'update', description: 'Adjust stock quantities' },

  // Material Requisition (Phase 2)
  { permissionName: 'materialRequisition_create', permissionValue: 'materialRequisition_create', moduleName: 'Inventory', actionType: 'create', description: 'Create material requisitions' },
  { permissionName: 'materialRequisition_read', permissionValue: 'materialRequisition_read', moduleName: 'Inventory', actionType: 'read', description: 'View material requisitions' },
  { permissionName: 'materialRequisition_update', permissionValue: 'materialRequisition_update', moduleName: 'Inventory', actionType: 'update', description: 'Update material requisitions' },
  { permissionName: 'materialRequisition_delete', permissionValue: 'materialRequisition_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete material requisitions' },
  { permissionName: 'materialRequisition_approve', permissionValue: 'materialRequisition_approve', moduleName: 'Inventory', actionType: 'update', description: 'Approve/reject material requisitions' },
  // Own rights (user decision 2026-10-25): acting on your own document is decided by role; the normal right is needed too
  { permissionName: 'materialRequisition_approveOwn', permissionValue: 'materialRequisition_approveOwn', moduleName: 'Inventory', actionType: 'update', description: 'Approve own MR: approve, reject or change the decisions on an MR you requested yourself (with materialRequisition_approve)' },
  { permissionName: 'materialRequisition_substitute_signoff', permissionValue: 'materialRequisition_substitute_signoff', moduleName: 'Inventory', actionType: 'update', description: 'Production sign-off on a substitute material accepted on an MR' },
  { permissionName: 'materialRequisition_cancel', permissionValue: 'materialRequisition_cancel', moduleName: 'Inventory', actionType: 'update', description: 'Cancel a material requisition (also an approved one)' },

  // Purchase Order (Phase 2)
  { permissionName: 'purchaseOrder_create', permissionValue: 'purchaseOrder_create', moduleName: 'Inventory', actionType: 'create', description: 'Create purchase orders' },
  { permissionName: 'purchaseOrder_read', permissionValue: 'purchaseOrder_read', moduleName: 'Inventory', actionType: 'read', description: 'View purchase orders' },
  { permissionName: 'purchaseOrder_update', permissionValue: 'purchaseOrder_update', moduleName: 'Inventory', actionType: 'update', description: 'Update purchase orders' },
  { permissionName: 'purchaseOrder_delete', permissionValue: 'purchaseOrder_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete purchase orders' },
  { permissionName: 'purchaseOrder_approve', permissionValue: 'purchaseOrder_approve', moduleName: 'Inventory', actionType: 'update', description: 'Approve/reject purchase orders' },
  { permissionName: 'purchaseOrder_send', permissionValue: 'purchaseOrder_send', moduleName: 'Inventory', actionType: 'update', description: 'Send a purchase order to the supplier, resend it, revise or reopen it' },
  { permissionName: 'purchaseOrder_cancel', permissionValue: 'purchaseOrder_cancel', moduleName: 'Inventory', actionType: 'update', description: 'Cancel a purchase order (also one already sent to the supplier)' },

  // GRN (Phase 2)
  { permissionName: 'grn_create', permissionValue: 'grn_create', moduleName: 'Inventory', actionType: 'create', description: 'Create goods receipt notes' },
  { permissionName: 'grn_read', permissionValue: 'grn_read', moduleName: 'Inventory', actionType: 'read', description: 'View goods receipt notes' },
  { permissionName: 'grn_update', permissionValue: 'grn_update', moduleName: 'Inventory', actionType: 'update', description: 'Update goods receipt notes' },
  { permissionName: 'grn_post', permissionValue: 'grn_post', moduleName: 'Inventory', actionType: 'update', description: 'Post GRN to inventory' },
  { permissionName: 'grn_skip_qc', permissionValue: 'grn_skip_qc', moduleName: 'Inventory', actionType: 'update', description: 'Receive goods without a quality check (mark a GRN as QC not required)' },
  { permissionName: 'grn_qcOwn', permissionValue: 'grn_qcOwn', moduleName: 'Inventory', actionType: 'update', description: 'QC own receipt: record the quality check of a GRN you created or received yourself (with grn_qc)' },
  { permissionName: 'stock_backdate', permissionValue: 'stock_backdate', moduleName: 'Inventory', actionType: 'update', description: 'Post stock movements dated before the stock lock date' },

  // Material Issue (Phase 3)
  { permissionName: 'materialIssue_create', permissionValue: 'materialIssue_create', moduleName: 'Inventory', actionType: 'create', description: 'Create material issues' },
  { permissionName: 'materialIssue_read', permissionValue: 'materialIssue_read', moduleName: 'Inventory', actionType: 'read', description: 'View material issues' },
  { permissionName: 'materialIssue_update', permissionValue: 'materialIssue_update', moduleName: 'Inventory', actionType: 'update', description: 'Update material issues' },
  { permissionName: 'materialIssue_issue', permissionValue: 'materialIssue_issue', moduleName: 'Inventory', actionType: 'update', description: 'Confirm a material issue (stock leaves the store) and take returns back' },
  { permissionName: 'materialIssue_cancel', permissionValue: 'materialIssue_cancel', moduleName: 'Inventory', actionType: 'update', description: 'Cancel a material issue (also one already issued)' },

  // Job Work Challan (Phase 3) - Generic
  { permissionName: 'jobWorkChallan_create', permissionValue: 'jobWorkChallan_create', moduleName: 'Inventory', actionType: 'create', description: 'Create job work challans' },
  { permissionName: 'jobWorkChallan_read', permissionValue: 'jobWorkChallan_read', moduleName: 'Inventory', actionType: 'read', description: 'View job work challans' },
  { permissionName: 'jobWorkChallan_update', permissionValue: 'jobWorkChallan_update', moduleName: 'Inventory', actionType: 'update', description: 'Update job work challans' },
  { permissionName: 'jobWorkChallan_delete', permissionValue: 'jobWorkChallan_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete job work challans' },
  { permissionName: 'jobWorkChallan_receive', permissionValue: 'jobWorkChallan_receive', moduleName: 'Inventory', actionType: 'update', description: 'Receive job work inward' },
  { permissionName: 'jobWorkChallan_close', permissionValue: 'jobWorkChallan_close', moduleName: 'Inventory', actionType: 'update', description: 'Close job work challans' },

  // Job Work Outward (Phase 3) - Separate permissions for outward
  { permissionName: 'jobWorkOutward_create', permissionValue: 'jobWorkOutward_create', moduleName: 'Inventory', actionType: 'create', description: 'Create job work outward challans' },
  { permissionName: 'jobWorkOutward_read', permissionValue: 'jobWorkOutward_read', moduleName: 'Inventory', actionType: 'read', description: 'View job work outward challans' },
  { permissionName: 'jobWorkOutward_update', permissionValue: 'jobWorkOutward_update', moduleName: 'Inventory', actionType: 'update', description: 'Update job work outward challans' },
  { permissionName: 'jobWorkOutward_delete', permissionValue: 'jobWorkOutward_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete job work outward challans' },

  // Job Work Inward (Phase 3) - Separate permissions for inward
  { permissionName: 'jobWorkInward_create', permissionValue: 'jobWorkInward_create', moduleName: 'Inventory', actionType: 'create', description: 'Create job work inward challans' },
  { permissionName: 'jobWorkInward_read', permissionValue: 'jobWorkInward_read', moduleName: 'Inventory', actionType: 'read', description: 'View job work inward challans' },
  { permissionName: 'jobWorkInward_update', permissionValue: 'jobWorkInward_update', moduleName: 'Inventory', actionType: 'update', description: 'Update job work inward challans' },
  { permissionName: 'jobWorkInward_delete', permissionValue: 'jobWorkInward_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete job work inward challans' },

  // Stock Adjustment (Phase 4)
  { permissionName: 'stockAdjustment_create', permissionValue: 'stockAdjustment_create', moduleName: 'Inventory', actionType: 'create', description: 'Create stock adjustments' },
  { permissionName: 'stockAdjustment_read', permissionValue: 'stockAdjustment_read', moduleName: 'Inventory', actionType: 'read', description: 'View stock adjustments' },
  { permissionName: 'stockAdjustment_update', permissionValue: 'stockAdjustment_update', moduleName: 'Inventory', actionType: 'update', description: 'Update stock adjustments' },
  { permissionName: 'stockAdjustment_delete', permissionValue: 'stockAdjustment_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete stock adjustments' },
  { permissionName: 'stockAdjustment_approve', permissionValue: 'stockAdjustment_approve', moduleName: 'Inventory', actionType: 'update', description: 'Approve/reject stock adjustments' },
  { permissionName: 'stockAdjustment_approveOwn', permissionValue: 'stockAdjustment_approveOwn', moduleName: 'Inventory', actionType: 'update', description: 'Approve own adjustment: approve a stock adjustment you created yourself (with stockAdjustment_approve)' },
  { permissionName: 'stockAdjustment_post', permissionValue: 'stockAdjustment_post', moduleName: 'Inventory', actionType: 'update', description: 'Post stock adjustments to inventory' },
  { permissionName: 'stockTransfer_read', permissionValue: 'stockTransfer_read', moduleName: 'Inventory', actionType: 'read', description: 'View stock transfers (putaway, bin transfer, quarantine release, scrap)' },
  { permissionName: 'stockTransfer_create', permissionValue: 'stockTransfer_create', moduleName: 'Inventory', actionType: 'create', description: 'Create stock transfers' },
  { permissionName: 'stockTransfer_update', permissionValue: 'stockTransfer_update', moduleName: 'Inventory', actionType: 'update', description: 'Edit draft stock transfers' },
  { permissionName: 'stockTransfer_post', permissionValue: 'stockTransfer_post', moduleName: 'Inventory', actionType: 'update', description: 'Post and cancel stock transfers' },
  { permissionName: 'stockTransfer_delete', permissionValue: 'stockTransfer_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete draft stock transfers' },
  { permissionName: 'supplierTerms_manage', permissionValue: 'supplierTerms_manage', moduleName: 'Inventory', actionType: 'update', description: 'Maintain supplier item terms (MOQ, pack size) and draft rate contracts' },
  { permissionName: 'supplierTerms_approve', permissionValue: 'supplierTerms_approve', moduleName: 'Inventory', actionType: 'approve', description: 'Activate and close rate contracts' },

  // Inventory Audit (Phase 4)
  { permissionName: 'inventoryAudit_create', permissionValue: 'inventoryAudit_create', moduleName: 'Inventory', actionType: 'create', description: 'Create inventory audits' },
  { permissionName: 'inventoryAudit_read', permissionValue: 'inventoryAudit_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory audits' },
  { permissionName: 'inventoryAudit_update', permissionValue: 'inventoryAudit_update', moduleName: 'Inventory', actionType: 'update', description: 'Update inventory audits' },
  { permissionName: 'inventoryAudit_delete', permissionValue: 'inventoryAudit_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete inventory audits' },
  { permissionName: 'inventoryAudit_approve', permissionValue: 'inventoryAudit_approve', moduleName: 'Inventory', actionType: 'update', description: 'Review and complete inventory audits' },

  // Vendor RFQ (Phase 4)
  { permissionName: 'vendorRFQ_create', permissionValue: 'vendorRFQ_create', moduleName: 'Inventory', actionType: 'create', description: 'Create vendor RFQs' },
  { permissionName: 'vendorRFQ_read', permissionValue: 'vendorRFQ_read', moduleName: 'Inventory', actionType: 'read', description: 'View vendor RFQs' },
  { permissionName: 'vendorRFQ_update', permissionValue: 'vendorRFQ_update', moduleName: 'Inventory', actionType: 'update', description: 'Update vendor RFQs' },
  { permissionName: 'vendorRFQ_delete', permissionValue: 'vendorRFQ_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete vendor RFQs' },
  { permissionName: 'vendorRFQ_approve', permissionValue: 'vendorRFQ_approve', moduleName: 'Inventory', actionType: 'update', description: 'Select vendor and generate PO from RFQ' },
  { permissionName: 'vendorRFQ_cancel', permissionValue: 'vendorRFQ_cancel', moduleName: 'Inventory', actionType: 'update', description: 'Cancel an RFQ (also one already sent to suppliers)' },

  // Quotation Review (comparative statement, CS; 2026-10-25): the reviewer selects the supplier of an RFQ and sends it for PO
  { permissionName: 'quotationReview_read', permissionValue: 'quotationReview_read', moduleName: 'Inventory', actionType: 'read', description: 'View quotation reviews (comparative statements)' },
  { permissionName: 'quotationReview_approve', permissionValue: 'quotationReview_approve', moduleName: 'Inventory', actionType: 'update', description: 'Review quotations: select the supplier, undo, send for PO, send back, cancel, re-award / release after a cancelled PO' },
  { permissionName: 'quotationReview_approveOwn', permissionValue: 'quotationReview_approveOwn', moduleName: 'Inventory', actionType: 'update', description: 'Review own quotation: select the supplier, send for PO, send back or cancel on a quotation review you sent yourself (with quotationReview_approve)' },

  // Purchase Return
  { permissionName: 'purchaseReturn_create', permissionValue: 'purchaseReturn_create', moduleName: 'Inventory', actionType: 'create', description: 'Create purchase returns' },
  { permissionName: 'purchaseReturn_read', permissionValue: 'purchaseReturn_read', moduleName: 'Inventory', actionType: 'read', description: 'View purchase returns' },
  { permissionName: 'purchaseReturn_update', permissionValue: 'purchaseReturn_update', moduleName: 'Inventory', actionType: 'update', description: 'Update purchase returns' },
  { permissionName: 'purchaseReturn_delete', permissionValue: 'purchaseReturn_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete purchase returns' },
  { permissionName: 'purchaseReturn_resolve', permissionValue: 'purchaseReturn_resolve', moduleName: 'Inventory', actionType: 'update', description: 'Resolve purchase returns' },

  // Debit Note
  { permissionName: 'debitNote_create', permissionValue: 'debitNote_create', moduleName: 'Inventory', actionType: 'create', description: 'Create debit notes' },
  { permissionName: 'debitNote_read', permissionValue: 'debitNote_read', moduleName: 'Inventory', actionType: 'read', description: 'View debit notes' },
  { permissionName: 'debitNote_update', permissionValue: 'debitNote_update', moduleName: 'Inventory', actionType: 'update', description: 'Update debit notes' },
  { permissionName: 'debitNote_delete', permissionValue: 'debitNote_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete debit notes' },
  { permissionName: 'debitNote_settle', permissionValue: 'debitNote_settle', moduleName: 'Inventory', actionType: 'update', description: 'Settle debit notes' },

  // Reports (Phase 5)
  { permissionName: 'inventoryReport_read', permissionValue: 'inventoryReport_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory reports' },
  { permissionName: 'inventoryReports_read', permissionValue: 'inventoryReports_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory reports & analytics' },

  // Vendor Management
  { permissionName: 'vendorManagement_read', permissionValue: 'vendorManagement_read', moduleName: 'Inventory', actionType: 'read', description: 'View vendor management' },
  { permissionName: 'vendorManagement_update', permissionValue: 'vendorManagement_update', moduleName: 'Inventory', actionType: 'update', description: 'Manage vendors' },

  // Document Management
  { permissionName: 'documentManagement_read', permissionValue: 'documentManagement_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory documents' },
  { permissionName: 'documentManagement_create', permissionValue: 'documentManagement_create', moduleName: 'Inventory', actionType: 'create', description: 'Upload inventory documents' },
  { permissionName: 'documentManagement_delete', permissionValue: 'documentManagement_delete', moduleName: 'Inventory', actionType: 'delete', description: 'Delete inventory documents' },

  // Inventory Approvals
  { permissionName: 'inventoryApprovals_read', permissionValue: 'inventoryApprovals_read', moduleName: 'Inventory', actionType: 'read', description: 'View pending inventory approvals' },
  { permissionName: 'inventoryApprovals_update', permissionValue: 'inventoryApprovals_update', moduleName: 'Inventory', actionType: 'update', description: 'Approve/reject inventory items' },

  // Settings
  { permissionName: 'inventorySettings_read', permissionValue: 'inventorySettings_read', moduleName: 'Inventory', actionType: 'read', description: 'View inventory settings' },
  { permissionName: 'inventorySettings_update', permissionValue: 'inventorySettings_update', moduleName: 'Inventory', actionType: 'update', description: 'Update inventory settings' },
];

// Default locations to seed
const defaultLocations = [
  { warehouse: 'Main Store', zone: 'A', rack: '1', shelf: 'Top', locationCode: 'LOC-001', fullName: 'Main Store - A - 1 - Top', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'A', rack: '1', shelf: 'Middle', locationCode: 'LOC-002', fullName: 'Main Store - A - 1 - Middle', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'A', rack: '1', shelf: 'Bottom', locationCode: 'LOC-003', fullName: 'Main Store - A - 1 - Bottom', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'A', rack: '2', shelf: 'Top', locationCode: 'LOC-004', fullName: 'Main Store - A - 2 - Top', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'A', rack: '2', shelf: 'Middle', locationCode: 'LOC-005', fullName: 'Main Store - A - 2 - Middle', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'B', rack: '1', shelf: 'Top', locationCode: 'LOC-006', fullName: 'Main Store - B - 1 - Top', isActive: true, status: 1 },
  { warehouse: 'Main Store', zone: 'B', rack: '1', shelf: 'Middle', locationCode: 'LOC-007', fullName: 'Main Store - B - 1 - Middle', isActive: true, status: 1 },
  { warehouse: 'Godown 2', zone: 'A', rack: '1', locationCode: 'LOC-008', fullName: 'Godown 2 - A - 1', isActive: true, status: 1 },
  { warehouse: 'Godown 2', zone: 'A', rack: '2', locationCode: 'LOC-009', fullName: 'Godown 2 - A - 2', isActive: true, status: 1 },
];

async function seedInventory() {
  try {
    // Connect to MongoDB
    const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffset';
    console.log('Connecting to MongoDB...');
    await mongoose.connect(mongoUri);
    console.log('Connected to MongoDB');

    // Seed permissions
    console.log('\n--- Seeding Inventory Permissions ---');
    let permissionsCreated = 0;
    let permissionsSkipped = 0;

    for (const perm of inventoryPermissions) {
      const existing = await Permission.findOne({ permissionName: perm.permissionName });
      if (!existing) {
        await Permission.create({
          ...perm,
          status: 1,
        });
        console.log(`  Created: ${perm.permissionName}`);
        permissionsCreated++;
      } else {
        console.log(`  Skipped (exists): ${perm.permissionName}`);
        permissionsSkipped++;
      }
    }
    console.log(`\nPermissions: ${permissionsCreated} created, ${permissionsSkipped} skipped`);

    // Seed default settings
    console.log('\n--- Seeding Inventory Settings ---');
    const settingsResults = await InventorySettings.model?.seedDefaultSettings?.() ||
      await seedSettingsManually();
    console.log('Settings seeded:', settingsResults);

    // Seed default locations
    console.log('\n--- Seeding Default Locations ---');
    let locationsCreated = 0;
    let locationsSkipped = 0;

    for (const loc of defaultLocations) {
      const existing = await InventoryLocation.findOne({ locationCode: loc.locationCode });
      if (!existing) {
        await InventoryLocation.create(loc);
        console.log(`  Created: ${loc.fullName}`);
        locationsCreated++;
      } else {
        console.log(`  Skipped (exists): ${loc.fullName}`);
        locationsSkipped++;
      }
    }
    console.log(`\nLocations: ${locationsCreated} created, ${locationsSkipped} skipped`);

    console.log('\n=== Inventory Seed Complete ===');
    console.log(`Total permissions: ${inventoryPermissions.length}`);
    console.log(`Total locations: ${defaultLocations.length}`);

  } catch (error) {
    console.error('Error seeding inventory:', error);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from MongoDB');
  }
}

// Manual settings seed if static method not available
async function seedSettingsManually() {
  const defaults = [
    { settingKey: 'po_approval_threshold', settingValue: 50000, category: 'approval', valueType: 'number', status: 1, description: 'PO amount threshold requiring approval' },
    { settingKey: 'adjustment_approval_threshold', settingValue: 10000, category: 'approval', valueType: 'number', status: 1, description: 'Stock adjustment value threshold requiring approval' },
    { settingKey: 'mr_auto_approve', settingValue: false, category: 'approval', valueType: 'boolean', status: 1 },
    { settingKey: 'low_stock_alert_enabled', settingValue: true, category: 'notification', valueType: 'boolean', status: 1 },
    { settingKey: 'mr_number_prefix', settingValue: 'MR', category: 'numbering', valueType: 'string', status: 1 },
    { settingKey: 'po_number_prefix', settingValue: 'PO', category: 'numbering', valueType: 'string', status: 1 },
    { settingKey: 'grn_number_prefix', settingValue: 'GRN', category: 'numbering', valueType: 'string', status: 1 },
    { settingKey: 'issue_number_prefix', settingValue: 'ISS', category: 'numbering', valueType: 'string', status: 1 },
    { settingKey: 'default_warehouse', settingValue: 'Main Store', category: 'stock', valueType: 'string', status: 1 },
  ];

  const results = [];
  for (const setting of defaults) {
    const existing = await InventorySettings.findOne({ settingKey: setting.settingKey });
    if (!existing) {
      await InventorySettings.create(setting);
      results.push({ key: setting.settingKey, action: 'created' });
    } else {
      results.push({ key: setting.settingKey, action: 'skipped' });
    }
  }
  return results;
}

// Run the seed
seedInventory();
