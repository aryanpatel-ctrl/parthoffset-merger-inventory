/**
 * Check Permissions Script
 * Verifies permissions have moduleName field
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

async function checkPermissions() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to database\n');

    const db = mongoose.connection.db;

    // Get sample permissions
    const permissions = await db.collection('permissions').find({
      status: { $ne: 2 }
    }).limit(10).toArray();

    console.log(`Sample permissions (showing first 10):\n`);
    permissions.forEach((p, i) => {
      console.log(`${i + 1}. permissionValue: ${p.permissionValue || p.value}`);
      console.log(`   moduleName: ${p.moduleName || 'MISSING'}`);
      console.log(`   name: ${p.name || 'MISSING'}`);
      console.log('');
    });

    // Check how many have moduleName
    const withModuleName = await db.collection('permissions').countDocuments({
      status: { $ne: 2 },
      moduleName: { $exists: true, $ne: null }
    });

    const total = await db.collection('permissions').countDocuments({
      status: { $ne: 2 }
    });

    console.log(`\nPermissions with moduleName: ${withModuleName}/${total}`);

  } catch (error) {
    console.error('Error:', error);
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from database');
  }
}

checkPermissions();
