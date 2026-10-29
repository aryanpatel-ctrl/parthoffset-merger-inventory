/**
 * VendorQuote {vendorRFQ, supplier} index: unique for LIVE quotations only (2026-10-24).
 *
 * The old index (vendorRFQ_1_supplier_1, unique over every quotation) also counted soft-deleted quotations
 * (status 2), so a supplier whose quotation was removed could never quote again on that RFQ (staff 409, supplier
 * link 500). The model now declares vendorRFQ_1_supplier_1_live: unique, partialFilterExpression { status: { $lt: 2 } }.
 * Mongoose autoIndex never drops the old index, so this script:
 *   1. shows the indexes and any live duplicates (nothing is changed)  node scripts/fix-vendor-quote-index.js
 *   2. with --apply: builds vendorRFQ_1_supplier_1_live, then drops vendorRFQ_1_supplier_1
 *                                                    node scripts/fix-vendor-quote-index.js --apply --confirm=<database>
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * --apply writes only with --confirm=<database name> as well.
 * It never deletes or edits documents. Not applied when two LIVE quotations of one supplier share an RFQ (they are
 * listed: decide which one stays, by hand, first).
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

const OLD = 'vendorRFQ_1_supplier_1';
const NEW = 'vendorRFQ_1_supplier_1_live';

(async () => {
  // MONGO_DB_NAME applied, database printed; writes only with --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  const collection = mongoose.connection.db.collection('vendorquotes');
  const indexes = await collection.indexes();
  const oldIndex = indexes.find((i) => i.name === OLD);
  const newIndex = indexes.find((i) => i.name === NEW);
  console.log(`${OLD}: ${oldIndex ? JSON.stringify({ unique: !!oldIndex.unique, partial: oldIndex.partialFilterExpression || null }) : 'missing'}`);
  console.log(`${NEW}: ${newIndex ? JSON.stringify({ unique: !!newIndex.unique, partial: newIndex.partialFilterExpression || null }) : 'missing'}`);

  // Live duplicates would make the new unique index fail
  const duplicates = await collection.aggregate([
    { $match: { status: { $lt: 2 } } },
    { $group: { _id: { vendorRFQ: '$vendorRFQ', supplier: '$supplier' }, n: { $sum: 1 }, quotes: { $push: '$quoteNumber' } } },
    { $match: { n: { $gt: 1 } } },
  ]).toArray();
  if (duplicates.length) {
    console.log(`Live duplicates (${duplicates.length}):`);
    duplicates.forEach((d) => console.log(`  RFQ ${d._id.vendorRFQ} supplier ${d._id.supplier}: ${d.quotes.join(', ')}`));
  }
  const removed = await collection.countDocuments({ status: 2 });
  console.log(`Removed (status 2) quotations that the old index still blocks: ${removed}`);

  if (newIndex && !oldIndex) {
    console.log('Already done: nothing to do.');
  } else if (!apply) {
    console.log(`Run with ${applyFlags} to build the live-only index and drop the old one.`);
  } else if (duplicates.length) {
    console.error('Not applied: resolve the live duplicates above first.');
    process.exitCode = 1;
  } else {
    const build = () => collection.createIndex({ vendorRFQ: 1, supplier: 1 }, { name: NEW, unique: true, partialFilterExpression: { status: { $lt: 2 } } });
    let built = !!newIndex;
    if (!built) {
      // Built next to the old one first (no moment without the rule); a server that refuses two indexes on the same
      // keys (IndexOptionsConflict) gets the old one dropped first instead
      try {
        await build();
        built = true;
        console.log(`Built ${NEW} (unique, live quotations only)`);
      } catch (err) {
        if (![85, 86].includes(err.code)) throw err;
        console.log(`The server does not allow both indexes at once (${err.codeName}): dropping ${OLD} first`);
      }
    }
    if (oldIndex) {
      await collection.dropIndex(OLD);
      console.log(`Dropped the old ${OLD}`);
    }
    if (!built) {
      await build();
      console.log(`Built ${NEW} (unique, live quotations only)`);
    }
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
