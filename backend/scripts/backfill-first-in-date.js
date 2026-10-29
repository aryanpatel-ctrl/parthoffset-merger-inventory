/**
 * Stock Aging counts a lot's age from its first receipt (`firstInDate`, set by the stock ledger since B9). Rows
 * that had stock before that change have no `firstInDate`, and their `lastInDate` was moved by every return or
 * top-up, so they show too young. This script gives each such row its true first-receipt date from the ledger:
 * the first inflow after the row was last empty (rows are read in the order they were written, which is the order
 * the running balance follows).
 *
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/backfill-first-in-date.js            # dry run: prints what it would set
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/backfill-first-in-date.js --apply --confirm=<database>   # writes firstInDate
 *
 * Only rows with stock on hand and no firstInDate are touched; a row with no ledger history keeps the ledger's own
 * fallback (lastInDate, else createdAt). Safe to run again: rows that have a firstInDate are skipped.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const InventoryStock = require('../modules/inventory/models/inventoryStock.model');
const InventoryTransaction = require('../modules/inventory/models/inventoryTransaction.model');

const EPS = 1e-9;
// Set from the command line by connectScriptDb (--apply needs --confirm=<database> too), or by run({ write })
let apply = false;

/** The first-receipt date of a row from its ledger rows (written order), or null when they tell nothing */
const firstReceiptOf = (rows) => {
  let balance = 0;
  let start = null;
  rows.forEach((row) => {
    const before = Number.isFinite(row.balanceBefore) ? row.balanceBefore : balance;
    const qty = Number(row.quantity) || 0;
    // Stock arriving into an empty row starts its age; anything later (top-ups, returns) does not move it
    if (qty > EPS && before <= EPS) start = row.transactionDate || row.createdAt;
    balance = Number.isFinite(row.balanceAfter) ? row.balanceAfter : before + qty;
    if (balance <= EPS) start = null;
  });
  return start;
};

const run = async ({ write } = {}) => {
  if (write !== undefined) apply = write;
  const rows = await InventoryStock.find({ status: { $ne: 2 }, quantity: { $gt: EPS }, firstInDate: { $in: [null] } })
    .select('_id itemName batchNumber locationName quantity lastInDate createdAt').lean();
  let set = 0;
  let fallback = 0;
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const ledger = await InventoryTransaction.find({ inventoryStock: row._id })
      .select('quantity balanceBefore balanceAfter transactionDate createdAt').sort({ createdAt: 1, _id: 1 }).lean();
    const first = firstReceiptOf(ledger) || row.lastInDate || row.createdAt;
    if (!firstReceiptOf(ledger)) fallback += 1;
    console.log(`${apply ? 'SET ' : 'WOULD SET'} ${row.itemName} · ${row.locationName || '-'} · ${row.batchNumber || '-'} → ${new Date(first).toISOString().slice(0, 10)}${firstReceiptOf(ledger) ? '' : ' (no ledger history: last receipt / created date)'}`);
    if (apply) {
      // eslint-disable-next-line no-await-in-loop
      await InventoryStock.updateOne({ _id: row._id, firstInDate: { $in: [null] } }, { $set: { firstInDate: first } });
    }
    set += 1;
  }
  console.log(`${rows.length} row(s) without a first-receipt date; ${set} ${apply ? 'updated' : 'would be updated'} (${fallback} from their own dates, no ledger history).${apply ? '' : ' Dry run: add --apply --confirm=<database> to write.'}`);
};

module.exports = { firstReceiptOf, run };

if (require.main === module) {
  (async () => {
    // MONGO_DB_NAME applied (MONGO_URI alone is the cluster's default database, the real one on our test system)
    const db = await connectScriptDb();
    await run({ write: db.apply });
    await mongoose.disconnect();
  })().catch((e) => failScript(e));
}
