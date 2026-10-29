/**
 * Since 2026-10-24 the stock ledger's running balance (balanceBefore / balanceAfter on each row) follows the POSTING
 * order (transactionDate, then createdAt, then _id), and a back-dated posting re-runs the later rows of its lot.
 * Rows written before that change carry the balance in the order they were WRITTEN: a GRN dated last week but posted
 * today shows the lot's balance of today. This script recomputes each lot's running balance in posting order.
 *
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/rerun-ledger-balances.js            # dry run: prints what it would change
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/rerun-ledger-balances.js --apply --confirm=<database>   # writes balanceBefore / balanceAfter
 *
 * Only the two running-balance fields change; quantities, rates and values are never touched (later outflows keep
 * the rate they were posted at). Each lot is anchored on its quantity now and run backwards, so stock from before
 * the ledger (rows without history) is kept. A lot with an opening row counts from that row on (as reconcile does).
 * Lots whose stock row does not match its ledger (reconcile) are skipped and listed: repair them first.
 * Safe to run again: a second run changes nothing.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const InventoryStock = require('../modules/inventory/models/inventoryStock.model');
const InventoryTransaction = require('../modules/inventory/models/inventoryTransaction.model');

const EPS = 1e-9;
const round = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
// Set from the command line by connectScriptDb (--apply needs --confirm=<database> too), or by run({ write })
let apply = false;

/** Running balances of one lot's rows (posting order), anchored on its quantity now; only the rows that change */
const balancesOf = (rows, quantityNow) => {
  let after = round(quantityNow);
  const changes = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const r = rows[i];
    const before = round(after - (Number(r.quantity) || 0));
    if (Math.abs((Number(r.balanceBefore) || 0) - before) > EPS || Math.abs((Number(r.balanceAfter) || 0) - after) > EPS) {
      changes.push({ _id: r._id, transactionId: r.transactionId, was: [r.balanceBefore, r.balanceAfter], now: [before, after] });
    }
    after = before;
  }
  return changes.reverse();
};

const run = async ({ write } = {}) => {
  if (write !== undefined) apply = write;
  const { ledgerTotals } = require('../modules/inventory/services/stockLedger.service');
  const totals = await ledgerTotals();
  const stocks = await InventoryStock.find({ status: { $ne: 2 } }).select('_id itemName batchNumber locationName quantity').lean();
  let lots = 0;
  let rowsChanged = 0;
  const skipped = [];
  for (const stock of stocks) {
    const ledger = totals.get(String(stock._id));
    if (!ledger) continue;
    if (Math.abs(round(stock.quantity) - ledger.qty) > 1e-6) {
      skipped.push(`${stock.itemName} ${stock.batchNumber || ''} @ ${stock.locationName || '-'}: stock ${stock.quantity}, ledger ${ledger.qty}`);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const all = await InventoryTransaction.find({ inventoryStock: stock._id })
      .sort({ transactionDate: 1, createdAt: 1, _id: 1 })
      .select('_id transactionId quantity balanceBefore balanceAfter isOpening createdAt transactionDate').lean();
    const openAt = all.filter((r) => r.isOpening).reduce((m, r) => (!m || r.createdAt > m ? r.createdAt : m), null);
    const rows = openAt ? all.filter((r) => r.createdAt >= openAt) : all;
    const changes = balancesOf(rows, stock.quantity);
    if (!changes.length) continue;
    lots += 1;
    rowsChanged += changes.length;
    console.log(`${stock.itemName}${stock.batchNumber ? ` (${stock.batchNumber})` : ''} @ ${stock.locationName || '-'}: ${changes.length} row(s)`);
    changes.slice(0, 5).forEach((c) => console.log(`   ${c.transactionId}: ${c.was.join(' → ')}  ⇒  ${c.now.join(' → ')}`));
    if (apply) {
      // eslint-disable-next-line no-await-in-loop
      await InventoryTransaction.bulkWrite(changes.map((c) => ({ updateOne: { filter: { _id: c._id }, update: { $set: { balanceBefore: c.now[0], balanceAfter: c.now[1] } } } })));
    }
  }
  if (skipped.length) {
    console.log(`\nSkipped ${skipped.length} lot(s) whose stock does not match the ledger (repair them first):`);
    skipped.forEach((s) => console.log(`   ${s}`));
  }
  console.log(`\n${apply ? 'Updated' : 'Would update'} ${rowsChanged} ledger row(s) in ${lots} lot(s).${apply ? '' : ' Dry run: nothing written (add --apply --confirm=<database>).'}`);
  return { lots, rowsChanged, skipped: skipped.length };
};

if (require.main === module) {
  connectScriptDb()
    .then((db) => run({ write: db.apply }))
    .then(() => mongoose.disconnect())
    .catch((error) => failScript(error));
}

module.exports = { balancesOf, run };
