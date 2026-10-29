/**
 * PurchaseOrder.poNumber index: unique AND sparse (2026-10-23).
 *
 * A draft PO has no number any more (it is given when the draft is submitted), so several drafts without a
 * poNumber must be allowed. The old index (unique, not sparse) treats every missing number as the same value
 * and refuses the second draft. Mongoose cannot change an existing index, so this script:
 *   1. shows the current index (nothing is changed)                 node scripts/migrate-po-number-index.js
 *   2. with --apply: drops poNumber_1 and builds it again as unique + sparse
 *                                                  node scripts/migrate-po-number-index.js --apply --confirm=<database>
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 * It never deletes or edits documents.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

(async () => {
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  const collection = mongoose.connection.db.collection('purchaseorders');
  const current = (await collection.indexes()).find((i) => i.name === 'poNumber_1');
  console.log(`poNumber_1: ${current ? JSON.stringify({ unique: !!current.unique, sparse: !!current.sparse }) : 'missing'}`);

  if (current?.unique && current?.sparse) {
    console.log('Already unique + sparse: nothing to do.');
  } else if (!apply) {
    console.log(`Run with ${applyFlags} to rebuild it as unique + sparse.`);
  } else {
    // A null poNumber would still count for a sparse index: there must be none
    const nulls = await collection.countDocuments({ poNumber: null, $and: [{ poNumber: { $exists: true } }] });
    if (nulls) {
      console.error(`Not applied: ${nulls} PO(s) have poNumber: null. Unset it on them first.`);
      process.exitCode = 1;
    } else {
      if (current) {
        await collection.dropIndex('poNumber_1');
        console.log('Dropped the old poNumber_1');
      }
      await collection.createIndex({ poNumber: 1 }, { name: 'poNumber_1', unique: true, sparse: true });
      console.log('Built poNumber_1 (unique, sparse)');
    }
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
