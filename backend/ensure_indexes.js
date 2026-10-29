/**
 * Performance Indexes Script
 * Creates MongoDB indexes on frequently queried fields for all major collections.
 * Run this ONCE (or whenever new collections are added) to speed up queries.
 *
 * Usage: node ensure_indexes.js
 * Safe to re-run (createIndex is idempotent)
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

const INDEX_DEFINITIONS = [
  {
    collection: 'orderreceiveds',
    indexes: [
      { key: { status: 1, orderReceivedStatus: 1, createdAt: -1 }, name: 'status_orderReceivedStatus_createdAt' },
      { key: { client: 1 }, name: 'client' },
      { key: { product: 1 }, name: 'product' },
      { key: { category: 1 }, name: 'category' },
      { key: { paperType: 1 }, name: 'paperType' },
      { key: { orderNo: 1 }, name: 'orderNo' },
      { key: { poNo: 1 }, name: 'poNo' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'salesorderbookings',
    indexes: [
      { key: { status: 1, salesOrderBookingStatus: 1, createdAt: -1 }, name: 'status_salesOrderBookingStatus_createdAt' },
      { key: { client: 1 }, name: 'client' },
      { key: { product: 1 }, name: 'product' },
      { key: { category: 1 }, name: 'category' },
      { key: { paperType: 1 }, name: 'paperType' },
      { key: { orderReceivedId: 1 }, name: 'orderReceivedId' },
      { key: { sobNo: 1 }, name: 'sobNo' },
      { key: { orderNo: 1 }, name: 'orderNo' },
      { key: { poNo: 1 }, name: 'poNo' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { status: 1, updatedAt: -1 }, name: 'status_updatedAt' },
      { key: { status: 1, category: 1, paperType: 1, updatedAt: -1 }, name: 'status_category_paperType_updatedAt' },
      { key: { status: 1, client: 1, updatedAt: -1 }, name: 'status_client_updatedAt' },
    ],
  },
  {
    collection: 'artworks',
    indexes: [
      { key: { status: 1, artWorkStatus: 1, createdAt: -1 }, name: 'status_artWorkStatus_createdAt' },
      { key: { salesOrderBookingId: 1 }, name: 'salesOrderBookingId' },
      { key: { client: 1 }, name: 'client' },
      { key: { product: 1 }, name: 'product' },
      { key: { category: 1 }, name: 'category' },
      { key: { paperType: 1 }, name: 'paperType' },
      { key: { artWorkNo: 1 }, name: 'artWorkNo' },
      { key: { sobNo: 1 }, name: 'sobNo' },
      { key: { poNo: 1 }, name: 'poNo' },
      { key: { artWorkNumber: 1 }, name: 'artWorkNumber' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { status: 1, updatedAt: -1 }, name: 'status_updatedAt' },
      { key: { status: 1, salesOrderBookingId: 1, sobNo: 1 }, name: 'status_salesOrderBookingId_sobNo' },
      { key: { status: 1, category: 1, paperType: 1, updatedAt: -1 }, name: 'status_category_paperType_updatedAt' },
    ],
  },
  {
    collection: 'jobsheetpreparations',
    indexes: [
      { key: { status: 1, jobSheetStatus: 1, createdAt: -1 }, name: 'status_jobSheetStatus_createdAt' },
      { key: { category: 1 }, name: 'category' },
      { key: { paperType: 1 }, name: 'paperType' },
      { key: { jobCardNo: 1 }, name: 'jobCardNo' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { status: 1, updatedAt: -1 }, name: 'status_updatedAt' },
      { key: { 'artWorkDetails.sobNo': 1 }, name: 'artWorkDetails_sobNo' },
      { key: { 'artWorkDetails.artWorkNo': 1 }, name: 'artWorkDetails_artWorkNo' },
      { key: { 'artWorkDetails.productName': 1 }, name: 'artWorkDetails_productName' },
      { key: { 'artWorkDetails.clientName': 1 }, name: 'artWorkDetails_clientName' },
      { key: { status: 1, 'artWorkDetails.sobNo': 1 }, name: 'status_artWorkDetails_sobNo' },
      { key: { status: 1, category: 1, paperType: 1, updatedAt: -1 }, name: 'status_category_paperType_updatedAt' },
    ],
  },
  {
    collection: 'jobcardgenerates',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { paperType: 1 }, name: 'paperType' },
      { key: { category: 1 }, name: 'category' },
    ],
  },
  {
    collection: 'foils',
    indexes: [
      { key: { status: 1, plateStatus: 1, createdAt: -1 }, name: 'status_plateStatus_createdAt' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'embosses',
    indexes: [
      { key: { status: 1, plateStatus: 1, createdAt: -1 }, name: 'status_plateStatus_createdAt' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'diedrawings',
    indexes: [
      { key: { status: 1, plateStatus: 1, createdAt: -1 }, name: 'status_plateStatus_createdAt' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'printingplates',
    indexes: [
      { key: { status: 1, plateStatus: 1, createdAt: -1 }, name: 'status_plateStatus_createdAt' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'coatingplates',
    indexes: [
      { key: { status: 1, plateStatus: 1, createdAt: -1 }, name: 'status_plateStatus_createdAt' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'products',
    indexes: [
      { key: { status: 1, category: 1 }, name: 'status_category' },
      { key: { productName: 1 }, name: 'productName' },
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
    ],
  },
  {
    collection: 'clients',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { clientName: 1 }, name: 'clientName' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'categories',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'papertypes',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
      { key: { paperTypeName: 1 }, name: 'paperTypeName' },
    ],
  },
  {
    collection: 'papers',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'vendors',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'suppliers',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'users',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
      { key: { userName: 1 }, name: 'userName' },
      { key: { email: 1 }, name: 'email' },
    ],
  },
  {
    collection: 'machines',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'inkandchemicals',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { name: 1 }, name: 'name' },
    ],
  },
  {
    collection: 'inventorystocks',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { product: 1 }, name: 'product' },
      { key: { location: 1 }, name: 'location' },
    ],
  },
  {
    collection: 'inventorytransactions',
    indexes: [
      { key: { status: 1, createdAt: -1 }, name: 'status_createdAt' },
      { key: { product: 1 }, name: 'product' },
      { key: { transactionType: 1, createdAt: -1 }, name: 'transactionType_createdAt' },
    ],
  },
];

async function run() {
  console.log('Connecting to MongoDB:', MONGO_URI.replace(/\/\/[^:]+:[^@]+@/, '//***:***@'));
  await mongoose.connect(MONGO_URI, { maxPoolSize: 2 });
  console.log('Connected.\n');

  let createdCount = 0;
  let existingCount = 0;
  let skippedCount = 0;

  for (const def of INDEX_DEFINITIONS) {
    const { collection: collName, indexes } = def;
    console.log(`\n📦 Collection: ${collName}`);

    let collection;
    try {
      collection = mongoose.connection.db.collection(collName);
    } catch (err) {
      console.log(`   ⚠️  Collection not found, skipping.`);
      skippedCount += indexes.length;
      continue;
    }

    for (const idx of indexes) {
      try {
        const result = await collection.createIndex(idx.key, {
          name: idx.name,
          background: true,
        });
        if (result === idx.name) {
          console.log(`   ✅ Created index: ${idx.name}  ${JSON.stringify(idx.key)}`);
          createdCount++;
        } else {
          console.log(`   ℹ️  Already exists:  ${idx.name}  ${JSON.stringify(idx.key)}`);
          existingCount++;
        }
      } catch (err) {
        console.log(`   ❌ Failed: ${idx.name} - ${err.message}`);
      }
    }
  }

  console.log('\n\n========================================');
  console.log('📊 Index Summary:');
  console.log(`   Created:       ${createdCount}`);
  console.log(`   Already Existed: ${existingCount}`);
  console.log(`   Skipped (no collection): ${skippedCount}`);
  console.log('========================================\n');

  await mongoose.connection.close();
  console.log('Done. Disconnected from MongoDB.');
}

run().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
