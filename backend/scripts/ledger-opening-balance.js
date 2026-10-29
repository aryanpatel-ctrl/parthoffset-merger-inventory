/**
 * Stock ledger opening balance.
 *
 * The stock ledger (InventoryTransaction) becomes the record of stock; each InventoryStock row is a cache
 * of its ledger rows. Older stock was not always written to the ledger, so the ledger starts from TODAY'S
 * STOCK: every stock row that is not deleted gets one 'opening' ledger row with its current quantity
 * (isOpening: true, idempotency key OPENING:<stockId>). From then on a row's balance = its opening row +
 * every later ledger row (GET /admin/inventory/stock/reconcile checks this).
 *
 *   node scripts/ledger-opening-balance.js                          dry run: counts only, nothing written
 *   node scripts/ledger-opening-balance.js --apply --confirm=<db>   writes the opening rows
 *   optional: --user=<userId>   the user recorded on the rows (default: the row's last editor / creator,
 *                               else the oldest user)
 *
 * Safe to run again: rows that already have an opening row are skipped. Each row is opened in its own
 * transaction that also touches the stock row, so a stock movement at the same moment cannot slip between
 * reading the quantity and writing the opening row (run it in a quiet period all the same).
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 * It never deletes or edits stock.
 */
const path = require('path');
const mongoose = require('mongoose');

const OPENING_PREFIX = 'OPENING:';
const num = (v) => Number(v) || 0;

/**
 * Open the ledger for every stock row that has no opening row yet. Uses the current mongoose connection.
 * @param {Object} options - { apply = false, userId, log }
 * @returns {Promise<{stockRows, alreadyOpened, toOpen, opened, totalQty}>}
 */
const openingBalance = async ({ apply = false, userId = null, log = () => {} } = {}) => {
  const { InventoryStock, InventoryTransaction } = require('../modules/inventory/models');
  const withTransaction = require('../core/utils/withTransaction');
  const { STATUS, TRANSACTION_TYPE } = require('../core/config/constants');

  const stocks = await InventoryStock.find({ status: { $ne: STATUS.DELETED } }).select('_id quantity').lean();
  const keys = stocks.map((s) => `${OPENING_PREFIX}${s._id}`);
  const existing = new Set();
  for (let i = 0; i < keys.length; i += 1000) {
    const rows = await InventoryTransaction.find({ idempotencyKey: { $in: keys.slice(i, i + 1000) } }).select('idempotencyKey').lean(); // eslint-disable-line no-await-in-loop
    rows.forEach((r) => existing.add(r.idempotencyKey));
  }
  const todo = stocks.filter((s) => !existing.has(`${OPENING_PREFIX}${s._id}`));
  const summary = {
    stockRows: stocks.length,
    alreadyOpened: stocks.length - todo.length,
    toOpen: todo.length,
    opened: 0,
    totalQty: todo.reduce((sum, s) => sum + num(s.quantity), 0),
  };
  if (!apply || !todo.length) return summary;

  let fallbackUser = userId;
  if (!fallbackUser) {
    const User = mongoose.model('User');
    const oldest = await User.findOne({}).sort({ createdAt: 1, _id: 1 }).select('_id').lean();
    fallbackUser = oldest ? oldest._id : null;
  }

  const now = new Date();
  for (const { _id } of todo) {
    const idempotencyKey = `${OPENING_PREFIX}${_id}`;
    // eslint-disable-next-line no-await-in-loop
    const created = await withTransaction(async (session) => {
      // Touching the row makes a stock movement at the same moment conflict (and retry) instead of slipping in
      const row = await InventoryStock.findOneAndUpdate(
        { _id, status: { $ne: STATUS.DELETED } },
        { $currentDate: { updatedAt: true } },
        { new: true, session, timestamps: false }
      ).lean();
      if (!row) return false;
      if (await InventoryTransaction.exists({ idempotencyKey }).session(session)) return false;
      const by = userId || row.updatedBy || row.createdBy || fallbackUser;
      if (!by) throw new Error('No user to record on the opening rows: pass --user=<userId>');
      await InventoryTransaction.create(
        [
          {
            transactionId: await InventoryTransaction.generateTransactionId(),
            transactionType: TRANSACTION_TYPE.OPENING,
            referenceType: 'Opening',
            referenceNumber: 'OPENING',
            inventoryStock: row._id,
            itemType: row.itemType,
            itemName: row.itemName,
            batchNumber: row.batchNumber,
            toLocation: row.location,
            toLocationName: row.locationName,
            quantity: num(row.quantity),
            unit: row.unit,
            balanceBefore: 0,
            balanceAfter: num(row.quantity),
            rate: num(row.rate),
            value: num(row.quantity) * num(row.rate),
            transactionDate: now,
            transactionBy: by,
            remarks: 'Opening balance: stock on hand when the stock ledger started',
            idempotencyKey,
            isOpening: true,
          },
        ],
        { session }
      );
      return true;
    });
    if (created) {
      summary.opened += 1;
      if (summary.opened % 500 === 0) log(`  ${summary.opened} opened…`);
    }
  }
  return summary;
};

module.exports = { openingBalance };

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const { connectScriptDb, failScript } = require('./scriptDb');

  (async () => {
    const userArg = process.argv.find((a) => a.startsWith('--user='));
    const userId = userArg ? userArg.slice('--user='.length) : null;
    if (userId && !mongoose.isValidObjectId(userId)) {
      console.error(`--user must be a user id, got "${userId}"`);
      process.exit(1);
    }

    // MONGO_DB_NAME applied (MONGO_URI alone is the cluster's default database), database printed; --apply refused
    // unless --confirm names that database (scriptDb.js)
    const { apply, dbName } = await connectScriptDb();
    require('../core/models');
    require('../modules/inventory/models');

    if (apply) {
      // The unique idempotency-key index must exist before writing (the app builds it on start-up too)
      await mongoose.model('InventoryTransaction').createIndexes();
    }

    const summary = await openingBalance({ apply, userId, log: console.log });
    console.log(`Stock rows (not deleted):        ${summary.stockRows}`);
    console.log(`Already have an opening row:     ${summary.alreadyOpened}`);
    console.log(`${apply ? 'Opened now:                      ' : 'Would be opened:                 '} ${apply ? summary.opened : summary.toOpen}`);
    console.log(`Total quantity on those rows:    ${summary.totalQty}`);
    if (!apply && summary.toOpen) console.log(`\nRun with --apply --confirm=${dbName} to write the opening rows.`);
    await mongoose.disconnect();
  })().catch((error) => failScript(error.refused ? error : `Failed: ${error.message}`));
}
