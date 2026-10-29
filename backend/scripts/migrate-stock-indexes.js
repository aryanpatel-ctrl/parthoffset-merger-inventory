/**
 * S12: replace the stock row unique index that included soft-deleted rows with the live-rows-only one.
 *   node scripts/migrate-stock-indexes.js                          dry run: the indexes now and what would change
 *   node scripts/migrate-stock-indexes.js --apply --confirm=<db>   drops the old index and syncs the model's indexes
 * syncIndexes also DROPS every index the model does not declare: the dry run lists them first.
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const InventoryStock = require('../modules/inventory/models/inventoryStock.model');

const OLD = 'item_itemName_itemType_location_batchNumber_unique';

(async () => {
  const { apply, applyFlags } = await connectScriptDb();
  const existing = (await InventoryStock.collection.indexes()).map((i) => i.name);
  console.log('Indexes now:', existing.join(', '));
  if (!apply) {
    // What syncIndexes would build and drop, without doing it
    const { toCreate, toDrop } = await InventoryStock.diffIndexes();
    if (existing.includes(OLD)) console.log(`Would drop ${OLD}`);
    console.log(`Would build: ${toCreate.map((i) => JSON.stringify(i)).join(', ') || 'nothing'}`);
    console.log(`Would drop (not declared on the model): ${toDrop.join(', ') || 'nothing'}`);
    console.log(`\nDry run. Add ${applyFlags} to write.`);
  } else {
    if (existing.includes(OLD)) {
      await InventoryStock.collection.dropIndex(OLD);
      console.log(`Dropped ${OLD}`);
    }
    await InventoryStock.syncIndexes();
    console.log('Indexes now:', (await InventoryStock.collection.indexes()).map((i) => i.name).join(', '));
  }
  await mongoose.disconnect();
})().catch((e) => failScript(e));
