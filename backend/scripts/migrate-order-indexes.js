/**
 * Order / production document-number indexes.
 *
 * The models now declare unique indexes that ignore deleted rows:
 *   OrderReceived.orderNo, SalesOrderBooking.sobNo, ArtWork.artWorkNo
 * (OrderReceived.artWorkNumber is not unique any more: a repeat job reuses the artwork number, team code 2026)
 * Mongoose builds them on start-up, but the build fails (the app keeps running, the index is simply
 * missing) when two rows that are not deleted already share a number. This script:
 *   1. lists such duplicates (nothing is changed)            node scripts/migrate-order-indexes.js
 *   2. with --apply: drops the old artWorkNumber_1 index (unique for deleted rows too) and builds the
 *      new indexes; it refuses while duplicates remain    node scripts/migrate-order-indexes.js --apply --confirm=<db>
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 * It never deletes or edits documents.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb } = require('./scriptDb');

const CHECKS = [
  { model: 'OrderReceived', field: 'orderNo' },
  { model: 'SalesOrderBooking', field: 'sobNo' },
  { model: 'ArtWork', field: 'artWorkNo' },
];

const duplicatesOf = (Model, field) => Model.aggregate([
  { $match: { status: { $lt: 2 }, [field]: { $gt: '' } } },
  { $group: { _id: `$${field}`, count: { $sum: 1 }, ids: { $push: '$_id' } } },
  { $match: { count: { $gt: 1 } } },
  { $sort: { _id: 1 } },
]);

(async () => {
  // MONGO_DB_NAME applied (MONGO_URI alone is the cluster's default database), database printed; writes only with
  // --apply --confirm=<database> (scriptDb.js)
  const { apply, applyFlags } = await connectScriptDb();
  require('../modules/order/models');
  require('../modules/production/models');

  let found = 0;
  for (const { model, field } of CHECKS) {
    const dups = await duplicatesOf(mongoose.model(model), field); // eslint-disable-line no-await-in-loop
    found += dups.length;
    console.log(`${model}.${field}: ${dups.length ? `${dups.length} duplicated value(s)` : 'no duplicates'}`);
    dups.slice(0, 50).forEach((d) => console.log(`   ${d._id} x${d.count}: ${d.ids.join(', ')}`));
  }

  if (!apply) {
    console.log(found ? `\nFix the duplicates above (renumber or delete one row), then run with ${applyFlags}.` : `\nRun with ${applyFlags} to build the indexes.`);
  } else if (found) {
    console.error('\nNot applied: duplicates remain.');
    process.exitCode = 1;
  } else {
    const orders = mongoose.model('OrderReceived').collection;
    const existing = await orders.indexes();
    if (existing.some((i) => i.name === 'artWorkNumber_1')) {
      await orders.dropIndex('artWorkNumber_1');
      console.log('Dropped old index OrderReceived.artWorkNumber_1');
    }
    for (const model of ['OrderReceived', 'SalesOrderBooking', 'ArtWork']) {
      await mongoose.model(model).createIndexes(); // eslint-disable-line no-await-in-loop
      console.log(`Indexes built: ${model}`);
    }
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
