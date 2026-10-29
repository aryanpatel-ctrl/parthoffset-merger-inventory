/**
 * Assign Role-Appropriate Permissions Script
 * Assigns permissions based on role function
 *
 * Usage: MONGO_URI="your_uri" node assign_role_permissions.js
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

// Define permissions for each role based on their function
const ROLE_PERMISSIONS = {
  'Super Admin': 'ALL', // Gets all permissions

  'Sales Executive': [
    // Client & Orders - Full CRUD
    'client_create', 'client_read', 'client_update', 'client_delete',
    'orderReceived_create', 'orderReceived_read', 'orderReceived_update', 'orderReceived_delete',
    'orderMode_read',
    'salesOrderBooking_create', 'salesOrderBooking_read', 'salesOrderBooking_update',

    // Products & Categories - Read only
    'product_read',
    'category_read',

    // View production status (read only)
    'artWork_read',
    'jobSheetPreparation_read',
    'jobcardgenerate_read',

    // Materials - Read only
    'paper_read',
    'paperType_read',
    'coating_read',
    'lamination_read',
    'binding_read',

    // Process Approval - Read only
    'foils_read',
    'emboss_read',
    'dieDrawing_read',
    'printingPlate_read',
    'coatingPlate_read',

    // Reports
    'dashboard_read',
    'orderreceivedreport_read',
    'salesOrderBookingReport_read',
    'pendingQtyReportUpdated_read',
    'pendingQty_read',
  ],

  'Production Manager': [
    // Production - Full CRUD
    'artWork_create', 'artWork_read', 'artWork_update', 'artWork_delete',
    'jobSheetPreparation_create', 'jobSheetPreparation_read', 'jobSheetPreparation_update', 'jobSheetPreparation_delete',
    'jobcardgenerate_create', 'jobcardgenerate_read', 'jobcardgenerate_update', 'jobcardgenerate_delete',

    // Orders - Read and Update (no delete)
    'orderReceived_read', 'orderReceived_update',
    'salesOrderBooking_read', 'salesOrderBooking_update',
    'orderMode_read',

    // Process Approval - Full CRUD
    'foils_create', 'foils_read', 'foils_update', 'foils_delete',
    'emboss_create', 'emboss_read', 'emboss_update', 'emboss_delete',
    'dieDrawing_create', 'dieDrawing_read', 'dieDrawing_update', 'dieDrawing_delete',
    'printingPlate_create', 'printingPlate_read', 'printingPlate_update', 'printingPlate_delete',
    'coatingPlate_create', 'coatingPlate_read', 'coatingPlate_update', 'coatingPlate_delete',

    // Blocks & Dies - Full CRUD
    'foilsBlock_create', 'foilsBlock_read', 'foilsBlock_update', 'foilsBlock_delete',
    'embossBlock_create', 'embossBlock_read', 'embossBlock_update', 'embossBlock_delete',
    'offsetDie_create', 'offsetDie_read', 'offsetDie_update', 'offsetDie_delete',

    // Materials - Full CRUD
    'paper_create', 'paper_read', 'paper_update', 'paper_delete',
    'paperType_create', 'paperType_read', 'paperType_update', 'paperType_delete',
    'inkAndChemical_create', 'inkAndChemical_read', 'inkAndChemical_update', 'inkAndChemical_delete',
    'coating_create', 'coating_read', 'coating_update', 'coating_delete',
    'lamination_create', 'lamination_read', 'lamination_update', 'lamination_delete',
    'binding_create', 'binding_read', 'binding_update', 'binding_delete',
    'pesting_create', 'pesting_read', 'pesting_update', 'pesting_delete',

    // Machines - Full CRUD
    'machine_create', 'machine_read', 'machine_update', 'machine_delete',

    // Master Data - Read only
    'client_read',
    'vendor_read',
    'supplier_read',
    'product_read',
    'category_read',

    // Reports
    'dashboard_read',
    'artWorkReport_read',
    'jobSheetPreparationReport_read',
    'dieDrawingReport_read',
    'printingPlateReport_read',
    'coatingPlateReport_read',
    'embossReport_read',
    'foilsReport_read',
    'pendingQtyReportUpdated_read',
    'pendingQty_read',
  ],

  'Viewer': [
    // Read-only access to everything
    'client_read',
    'vendor_read',
    'supplier_read',
    'product_read',
    'category_read',
    'machine_read',
    'department_read',
    'designation_read',
    'user_read',
    'role_read',
    'orderReceived_read',
    'orderMode_read',
    'salesOrderBooking_read',
    'artWork_read',
    'jobSheetPreparation_read',
    'jobcardgenerate_read',
    'paper_read',
    'paperType_read',
    'inkAndChemical_read',
    'coating_read',
    'lamination_read',
    'binding_read',
    'pesting_read',
    'gst_read',
    'foils_read',
    'emboss_read',
    'dieDrawing_read',
    'printingPlate_read',
    'coatingPlate_read',
    'foilsBlock_read',
    'embossBlock_read',
    'offsetDie_read',
    // All reports
    'dashboard_read',
    'deletelogs_read',
    'orderreceivedreport_read',
    'salesOrderBookingReport_read',
    'artWorkReport_read',
    'jobSheetPreparationReport_read',
    'dieDrawingReport_read',
    'printingPlateReport_read',
    'coatingPlateReport_read',
    'embossReport_read',
    'foilsReport_read',
    'pendingQtyReportUpdated_read',
    'pendingQty_read',
  ],
};

async function assignRolePermissions() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to database\n');

    const db = mongoose.connection.db;

    // Get all permissions
    const permissions = await db.collection('permissions').find({
      status: { $ne: 2 }
    }).toArray();

    console.log(`Found ${permissions.length} permissions in database\n`);

    // Get all permission values
    const allPermissionValues = permissions.map(p => p.permissionValue || p.value).filter(Boolean);

    // Get all roles
    const roles = await db.collection('roles').find({
      status: { $ne: 2 }
    }).toArray();

    console.log(`Found ${roles.length} roles:\n`);

    // Update each role
    for (const role of roles) {
      const roleName = role.roleName || 'Unknown';
      const roleConfig = ROLE_PERMISSIONS[roleName];

      if (!roleConfig) {
        console.log(`⚠ "${roleName}" - No permission config found, skipping`);
        continue;
      }

      let permissionsToAssign;

      if (roleConfig === 'ALL') {
        permissionsToAssign = allPermissionValues;
      } else {
        // Filter to only include permissions that exist in the database
        permissionsToAssign = roleConfig.filter(p => allPermissionValues.includes(p));
      }

      await db.collection('roles').updateOne(
        { _id: role._id },
        {
          $set: {
            permissions: permissionsToAssign,
            updatedAt: new Date()
          }
        }
      );

      console.log(`✓ "${roleName}" - Assigned ${permissionsToAssign.length} permissions`);
    }

    console.log('\n--- Verification ---');
    const updatedRoles = await db.collection('roles').find({ status: { $ne: 2 } }).toArray();
    for (const role of updatedRoles) {
      const permCount = (role.permissions || []).length;
      console.log(`${role.roleName}: ${permCount} permissions`);
    }

    console.log('\n✓ Role permissions assigned successfully!');

  } catch (error) {
    console.error('Error assigning role permissions:', error);
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from database');
  }
}

assignRolePermissions();
