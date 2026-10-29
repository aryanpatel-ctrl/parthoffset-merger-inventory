/**
 * Reset Permissions - Clear all permissions and add them organized by module
 * This script:
 * 1. Deletes all existing permissions
 * 2. Adds fresh permissions organized by module
 * 3. Each module has: read, create, update, delete
 * 4. Users can only toggle active/inactive status or delete permissions
 */

const mongoose = require('mongoose');
const Permission = require('../models/permission.model');
require('dotenv').config();

const MODULE_PERMISSIONS = {
  // Dashboard & Core
  dashboard: { name: 'Dashboard', actions: ['read'] },
  
  // Main Modules
  orderReceived: { name: 'Order Received', actions: ['read', 'create', 'update', 'delete'] },
  salesOrderBooking: { name: 'Sales Order Booking', actions: ['read', 'create', 'update', 'delete'] },
  
  // Production Modules
  artWork: { name: 'Art Work', actions: ['read', 'create', 'update', 'delete'] },
  jobCard: { name: 'Job Card', actions: ['read', 'create', 'update', 'delete'] },
  jobSheetPreparation: { name: 'Job Sheet Preparation', actions: ['read', 'create', 'update', 'delete'] },
  processApproval: { name: 'Process Approval', actions: ['read', 'create', 'update', 'delete'] },
  
  // Production - Coating & Printing
  coating: { name: 'Coating', actions: ['read', 'create', 'update', 'delete'] },
  coatingPlate: { name: 'Coating Plate', actions: ['read', 'create', 'update', 'delete'] },
  printingPlate: { name: 'Printing Plate', actions: ['read', 'create', 'update', 'delete'] },
  emboss: { name: 'Emboss', actions: ['read', 'create', 'update', 'delete'] },
  embossBlock: { name: 'Emboss Block', actions: ['read', 'create', 'update', 'delete'] },
  foils: { name: 'Foils', actions: ['read', 'create', 'update', 'delete'] },
  foilsBlock: { name: 'Foils Block', actions: ['read', 'create', 'update', 'delete'] },
  lamination: { name: 'Lamination', actions: ['read', 'create', 'update', 'delete'] },
  
  // Die & Offset
  dieDrawing: { name: 'Die Drawing', actions: ['read', 'create', 'update', 'delete'] },
  offsetDie: { name: 'Offset Die', actions: ['read', 'create', 'update', 'delete'] },
  
  // Materials & Resources
  paper: { name: 'Paper', actions: ['read', 'create', 'update', 'delete'] },
  paperType: { name: 'Paper Type', actions: ['read', 'create', 'update', 'delete'] },
  inkAndChemical: { name: 'Ink and Chemical', actions: ['read', 'create', 'update', 'delete'] },
  
  // Master Data
  client: { name: 'Client', actions: ['read', 'create', 'update', 'delete'] },
  supplier: { name: 'Supplier', actions: ['read', 'create', 'update', 'delete'] },
  vendor: { name: 'Vendor', actions: ['read', 'create', 'update', 'delete'] },
  product: { name: 'Product', actions: ['read', 'create', 'update', 'delete'] },
  category: { name: 'Category', actions: ['read', 'create', 'update', 'delete'] },
  machine: { name: 'Machine', actions: ['read', 'create', 'update', 'delete'] },
  
  // Admin & Organization
  department: { name: 'Department', actions: ['read', 'create', 'update', 'delete'] },
  designation: { name: 'Designation', actions: ['read', 'create', 'update', 'delete'] },
  user: { name: 'User', actions: ['read', 'create', 'update', 'delete'] },
  role: { name: 'Role', actions: ['read', 'create', 'update', 'delete'] },
  permission: { name: 'Permission', actions: ['read', 'create', 'update', 'delete'] },
  
  // Reports
  orderReceivedReport: { name: 'Order Received Report', actions: ['read', 'create', 'update', 'delete'] },
  salesOrderBookingReport: { name: 'Sales Order Booking Report', actions: ['read', 'create', 'update', 'delete'] },
  artWorkReport: { name: 'Art Work Report', actions: ['read', 'create', 'update', 'delete'] },
  jobSheetPreparationReport: { name: 'Job Sheet Preparation Report', actions: ['read', 'create', 'update', 'delete'] },
  dieDrawingReport: { name: 'Die Drawing Report', actions: ['read', 'create', 'update', 'delete'] },
  printingPlateReport: { name: 'Printing Plate Report', actions: ['read', 'create', 'update', 'delete'] },
  coatingPlateReport: { name: 'Coating Plate Report', actions: ['read', 'create', 'update', 'delete'] },
  embossReport: { name: 'Emboss Report', actions: ['read', 'create', 'update', 'delete'] },
  foilsReport: { name: 'Foils Report', actions: ['read', 'create', 'update', 'delete'] },
  pendingQtyReport: { name: 'Pending Quantity Report', actions: ['read', 'create', 'update', 'delete'] },
  
  // Logs & Audit
  deleteLogs: { name: 'Delete Logs', actions: ['read', 'create', 'update', 'delete'] },
  impersonationLog: { name: 'Impersonation Log', actions: ['read'] },
};

async function resetPermissions() {
  try {
    // Connect to MongoDB
    await mongoose.connect(process.env.MONGO_URI, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    console.log('✅ Connected to MongoDB');

    // Clear all existing permissions
    await Permission.deleteMany({});
    console.log('🗑️  Cleared all existing permissions');

    // Generate new permissions
    const permissionsToAdd = [];
    Object.entries(MODULE_PERMISSIONS).forEach(([key, module]) => {
      module.actions.forEach((action) => {
        permissionsToAdd.push({
          permissionName: `${key}_${action}`, // e.g., "orderReceived_read"
          permissionValue: `${key}_${action}`,
          moduleName: module.name,
          actionType: action,
          description: `${module.name} - ${action.charAt(0).toUpperCase() + action.slice(1)}`,
          isActive: true,
        });
      });
    });

    // Insert all permissions
    const createdPermissions = await Permission.insertMany(permissionsToAdd);
    console.log(`✅ Added ${createdPermissions.length} permissions`);

    // Print summary
    console.log('\n📋 Permission Summary:');
    Object.entries(MODULE_PERMISSIONS).forEach(([key, module]) => {
      console.log(`\n${module.name}:`);
      module.actions.forEach((action) => {
        console.log(`  ✓ ${key}_${action}`);
      });
    });

    console.log('\n🎉 Permission reset completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('❌ Error resetting permissions:', error);
    process.exit(1);
  }
}

resetPermissions();
