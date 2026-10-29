/**
 * Cleanup Duplicate Permissions Script
 * Removes unused jobCardGenerate (camelCase) permissions
 * The application uses jobcardgenerate (lowercase) versions
 *
 * Usage: node cleanup_duplicate_permissions.js
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

// Permissions to DELETE (camelCase versions - NOT used by routes/frontend)
const PERMISSIONS_TO_DELETE = [
  'jobCardGenerate_create',
  'jobCardGenerate_read',
  'jobCardGenerate_update',
  'jobCardGenerate_delete',
];

async function cleanupDuplicates() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to database');

    const db = mongoose.connection.db;
    const permissionsCollection = db.collection('permissions');

    // Find permissions to be deleted
    const toDelete = await permissionsCollection.find({
      $or: [
        { permissionValue: { $in: PERMISSIONS_TO_DELETE } },
        { value: { $in: PERMISSIONS_TO_DELETE } }
      ]
    }).toArray();

    console.log(`\nFound ${toDelete.length} unused permissions to delete:\n`);
    toDelete.forEach(p => {
      console.log(`  - ${p.permissionValue || p.value} (moduleName: ${p.moduleName})`);
    });

    if (toDelete.length === 0) {
      console.log('\n✓ No unused permissions found. Database is already clean.');
      return;
    }

    // Delete the unused permissions
    const result = await permissionsCollection.deleteMany({
      $or: [
        { permissionValue: { $in: PERMISSIONS_TO_DELETE } },
        { value: { $in: PERMISSIONS_TO_DELETE } }
      ]
    });

    console.log(`\n✓ Deleted ${result.deletedCount} unused permissions`);

    // Show remaining job card permissions (the correct ones)
    const remaining = await permissionsCollection.find({
      $or: [
        { permissionValue: { $regex: /jobcard/i } },
        { value: { $regex: /jobcard/i } }
      ]
    }).toArray();

    console.log('\nRemaining job card permissions (these are correct):');
    remaining.forEach(p => {
      console.log(`  ✓ ${p.permissionValue || p.value}`);
    });

  } catch (error) {
    console.error('Error:', error);
  } finally {
    await mongoose.disconnect();
    console.log('\nDone.');
  }
}

cleanupDuplicates();
