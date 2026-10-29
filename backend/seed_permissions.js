/**
 * Permission Seeder Script
 * Run this to populate all permissions in the database
 *
 * Usage: node seed_permissions.js
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

// All modules that need CRUD permissions
const FULL_CRUD_MODULES = [
  // Master Data
  'client',
  'vendor',
  'supplier',
  'product',
  'category',
  'machine',

  // Admin & Organization
  'department',
  'designation',
  'user',
  'role',
  'permission',

  // Orders
  'orderReceived',
  'orderMode',

  // Production
  'salesOrderBooking',
  'artWork',
  'jobSheetPreparation',
  'jobcardgenerate',
  'jobcardgenerate_stock', // Stock verification for job cards

  // Materials
  'paper',
  'paperType',
  'inkAndChemical',
  'coating',
  'lamination',
  'binding',
  'pesting',
  'gst',

  // Process Approval
  'foils',
  'emboss',
  'dieDrawing',
  'printingPlate',
  'coatingPlate',

  // Blocks & Dies
  'foilsBlock',
  'embossBlock',
  'offsetDie',
];

// Modules with only read permission (Reports)
const READ_ONLY_MODULES = [
  'dashboard',
  'deletelogs',
  'orderreceivedreport',
  'salesOrderBookingReport',
  'artWorkReport',
  'jobSheetPreparationReport',
  'dieDrawingReport',
  'printingPlateReport',
  'coatingPlateReport',
  'embossReport',
  'foilsReport',
  'pendingQtyReportUpdated',
  'pendingQty',
];

const actions = ['create', 'read', 'update', 'delete'];

// Custom permissions (non-standard CRUD actions)
const CUSTOM_PERMISSIONS = [
  // jobcardgenerate_stock is now a separate module with standard CRUD - added to FULL_CRUD_MODULES
  // Quality check of goods receipts (complete / reset / skip QC), apart from editing the GRN (2026-10-24).
  // Existing databases: scripts/add-grn-qc-permission.js
  { moduleName: 'grn', action: 'qc', actionType: 'update', name: 'grn_qc', description: 'Quality check of goods receipts: complete, reset or skip QC (the receiver of a GRN does not inspect it)' },
];

function formatModuleName(mod) {
  // Convert camelCase to Title Case with spaces
  return mod
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, str => str.toUpperCase())
    .trim();
}

async function seedPermissions() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to database');

    const db = mongoose.connection.db;
    const permissionsCollection = db.collection('permissions');

    // Get existing permissions to avoid duplicates
    const existingPermissions = await permissionsCollection.find({}).toArray();
    const existingValues = new Set(existingPermissions.map(p => p.permissionValue || p.value));

    console.log(`Found ${existingPermissions.length} existing permissions`);

    const newPermissions = [];
    let permId = existingPermissions.length + 1;

    // Create CRUD permissions for full modules
    for (const mod of FULL_CRUD_MODULES) {
      for (const action of actions) {
        const permValue = `${mod}_${action}`;

        if (!existingValues.has(permValue)) {
          newPermissions.push({
            permissionId: permId++,
            permissionName: `${formatModuleName(mod)} ${action.charAt(0).toUpperCase() + action.slice(1)}`,
            permissionValue: permValue,
            moduleName: mod,
            actionType: action,
            name: formatModuleName(mod),
            value: permValue,
            description: `${action} permission for ${formatModuleName(mod)}`,
            isActive: true,
            status: 1,
            createdAt: new Date(),
            updatedAt: new Date()
          });
        }
      }
    }

    // Create read-only permissions for report modules
    for (const mod of READ_ONLY_MODULES) {
      const permValue = `${mod}_read`;

      if (!existingValues.has(permValue)) {
        newPermissions.push({
          permissionId: permId++,
          permissionName: `${formatModuleName(mod)} Read`,
          permissionValue: permValue,
          moduleName: mod,
          actionType: 'read',
          name: formatModuleName(mod),
          value: permValue,
          description: `Read permission for ${formatModuleName(mod)}`,
          isActive: true,
          status: 1,
          createdAt: new Date(),
          updatedAt: new Date()
        });
      }
    }

    // Create custom permissions (non-CRUD actions)
    for (const custom of CUSTOM_PERMISSIONS) {
      const permValue = `${custom.moduleName}_${custom.action}`;

      if (!existingValues.has(permValue)) {
        newPermissions.push({
          permissionId: permId++,
          permissionName: custom.name,
          permissionValue: permValue,
          moduleName: custom.moduleName,
          actionType: custom.actionType || custom.action,
          name: custom.name,
          value: permValue,
          description: custom.description,
          isActive: true,
          status: 1,
          createdAt: new Date(),
          updatedAt: new Date()
        });
      }
    }

    if (newPermissions.length > 0) {
      await permissionsCollection.insertMany(newPermissions);
      console.log(`✓ Created ${newPermissions.length} new permissions`);
    } else {
      console.log('✓ All permissions already exist');
    }

    // Show total count
    const totalCount = await permissionsCollection.countDocuments({ status: { $ne: 2 } });
    console.log(`\nTotal permissions in database: ${totalCount}`);

    // List all modules
    const allModules = [...new Set([...FULL_CRUD_MODULES, ...READ_ONLY_MODULES])];
    console.log(`\nModules covered: ${allModules.length}`);
    allModules.forEach(m => console.log(`  - ${m}`));

  } catch (error) {
    console.error('Error seeding permissions:', error);
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from database');
  }
}

seedPermissions();
