/**
 * Seed Master Data Script
 * Syncs master data from production database to local database
 *
 * Usage: node seed_master_data.js
 *
 * This script copies ONLY master data (not transactional data like orders, job cards, etc.)
 */

const { MongoClient } = require('mongodb');
require('dotenv').config();

// Source database (production data)
const { requireUri, confirmWipe } = require('./scripts/seedGuard');
const SOURCE_URI = requireUri('SEED_SOURCE_URI');

// Target database (from .env)
const TARGET_URI = process.env.MONGO_URI;

// Collections to sync (master data only)
const COLLECTIONS_TO_SYNC = [
  'categories',      // Product categories
  'clients',         // Client master
  'coatings',        // Coating types
  'departments',     // Departments
  'designations',    // Designations
  'embosses',        // Emboss types
  'foils',           // Foil types
  'inkandchemicals', // Inks & chemicals
  'machines',        // Machines
  'ordermodes',      // Order modes
  'papertypes',      // Paper types
  'products',        // Products
  'suppliers',       // Suppliers
  'vendors',         // Vendors
];

// Collections to NEVER sync (transactional/test data)
const COLLECTIONS_TO_SKIP = [
  'users',
  'roles',
  'permissions',
  'orderreceiveds',
  'salesorderbookings',
  'artworks',
  'jobsheetpreparations',
  'jobcardgenerates',
  'coatingplates',
  'printingplates',
  'diedrawings',
  'embossblocks',
  'foilsblocks',
  'counters',
  'deletelogs',
  'api_errors',
  'impersonationlogs',
];

async function seedMasterData() {
  console.log('='.repeat(50));
  console.log('   MASTER DATA SYNC SCRIPT');
  console.log('='.repeat(50));
  console.log('');

  if (!TARGET_URI) {
    console.error('ERROR: MONGO_URI not found in .env file');
    process.exit(1);
  }
  // It replaces master collections in the target database
  confirmWipe(TARGET_URI);

  const sourceClient = new MongoClient(SOURCE_URI);
  const targetClient = new MongoClient(TARGET_URI);

  try {
    console.log('Connecting to databases...');
    await sourceClient.connect();
    await targetClient.connect();

    const sourceDb = sourceClient.db('development');
    const targetDb = targetClient.db();

    console.log('✅ Connected to both databases\n');
    console.log('Syncing collections:\n');

    let totalDocs = 0;

    for (const colName of COLLECTIONS_TO_SYNC) {
      try {
        // Get data from source
        const docs = await sourceDb.collection(colName).find({}).toArray();

        if (docs.length > 0) {
          // Clear target collection first
          await targetDb.collection(colName).deleteMany({});

          // Insert into target
          await targetDb.collection(colName).insertMany(docs);
          console.log(`  ✅ ${colName.padEnd(20)} - ${docs.length} docs copied`);
          totalDocs += docs.length;
        } else {
          console.log(`  ⏭️  ${colName.padEnd(20)} - empty, skipped`);
        }
      } catch (err) {
        console.log(`  ❌ ${colName.padEnd(20)} - ${err.message}`);
      }
    }

    console.log('');
    console.log('='.repeat(50));
    console.log(`   SYNC COMPLETE: ${totalDocs} total documents copied`);
    console.log('='.repeat(50));

  } catch (err) {
    console.error('ERROR:', err.message);
    process.exit(1);
  } finally {
    await sourceClient.close();
    await targetClient.close();
  }
}

// Run the script
seedMasterData();
