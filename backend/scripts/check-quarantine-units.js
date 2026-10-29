/**
 * Quarantine unit check (READ-ONLY dry run): purchase returns of goods bought in one unit and stocked in another
 * (Ream bought, Sheets stocked) whose quarantine movements were posted before the 2026-10-24 fix. Until then the
 * return quantity (PO unit) was moved out of quarantine as if it were in the stock unit: "2 Ream dispatched" took 2
 * Sheets out of 1000, "keep 2 Ream" brought 1000 Sheets in at the rate divided by 500 a second time, "scrap 1 Ream"
 * wrote off 1 Sheet.
 *
 *   node scripts/check-quarantine-units.js        report only: nothing is ever written
 *
 * For each such return it lists:
 *   - every ledger row it posted on the quarantine bin / into stock, with the quantity expected in the stock unit
 *   - kept-into-stock rows whose rate is below the quarantine rate (the double division)
 *   - quarantine balance of the lot vs what open returns of it still hold (in the stock unit)
 * The corrections themselves are stock adjustments / reversals made by a person after reading this report (posted
 * ledger rows are never edited). Exit code 1 when something suspicious is found.
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
const path = require('path');
const mongoose = require('mongoose');
const { quarantineBatchOf } = require('../modules/inventory/services/shared');

const round = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const norm = (u) => String(u || '').trim().toLowerCase().replace(/s$/, '');
const idText = (v) => String(v?._id || v || '');

/** Quantity of a return line per ledger key kind, in the return's (PO) unit, as the return documents it */
const expectedDocQty = (pr, i, key) => {
  const item = pr.items[i];
  if (/:dispatch:/.test(key) || /:kept:line-\d+(:out)?$/.test(key) || /:scrapped:/.test(key)) return Number(item.returnQty) || 0;
  const review = key.match(/:review-(\d+):line-\d+:(kept|scrap):(out|in)$/);
  const retest = key.match(/:retest-(\d+):line-\d+:kept:(out|in)$/);
  const log = pr.reviewLog || [];
  const line = idText(item._id);
  if (review) {
    const action = review[2] === 'kept' ? 'accepted' : 'scrapped';
    const entry = log.slice(Number(review[1])).find((e) => e.action === action && idText(e.lineId) === line);
    return entry ? Number(entry.qty) || 0 : null;
  }
  if (retest) {
    const entry = log.slice(Number(retest[1])).find((e) => e.action === 'retest_passed' && idText(e.lineId) === line);
    return entry ? Number(entry.qty) || 0 : null;
  }
  return null;
};

/**
 * @param {import('mongodb').Db} db
 * @returns {Promise<{ checked: number, findings: Array<{ returnNumber, problems: string[] }> }>}
 */
const checkQuarantineUnits = async (db) => {
  const quarantine = await db.collection('inventorylocations').findOne({ locationType: 'quarantine' });
  const returns = await db.collection('purchasereturns').find({ status: { $ne: 2 } }).toArray();
  const grns = new Map((await db.collection('grns').find({ _id: { $in: [...new Set(returns.map((r) => r.grn))] } }).project({ grnNumber: 1, items: 1 }).toArray()).map((g) => [idText(g._id), g]));
  const findings = [];
  let checked = 0;
  for (const pr of returns) {
    const grn = grns.get(idText(pr.grn));
    const problems = [];
    // eslint-disable-next-line no-await-in-loop
    const rows = await db.collection('inventorytransactions').find({ idempotencyKey: { $regex: `^PurchaseReturn:${idText(pr._id)}:` } }).sort({ createdAt: 1 }).toArray();
    for (const [i, item] of (pr.items || []).entries()) {
      const line = (grn?.items || []).find((l) => item.grnItemId && idText(l._id) === idText(item.grnItemId)) || (grn?.items || [])[item.grnItemIndex];
      const factor = Number(line?.conversionFactor) || 1;
      if (!line || factor === 1 || norm(line.unit) === norm(line.stockUom)) continue;
      checked += 1;
      const mine = rows.filter((r) => new RegExp(`:line-${i}(:|$)`).test(r.idempotencyKey));
      const quarantineRate = mine.find((r) => r.quantity < 0 && quarantine && idText(r.location || r.fromLocation) === idText(quarantine._id))?.rate;
      mine.forEach((r) => {
        const doc = expectedDocQty(pr, i, r.idempotencyKey);
        const expected = doc === null ? null : round(doc * factor);
        const got = round(Math.abs(r.quantity));
        if (expected !== null && Math.abs(got - expected) > 1e-6) {
          problems.push(`${item.itemName} (${line.unit} → ${line.stockUom} × ${factor}): ${r.transactionId} ${r.idempotencyKey} moved ${r.quantity} ${r.unit}, expected ${r.quantity < 0 ? '-' : ''}${expected} ${line.stockUom} (${doc} ${item.unit})`);
        }
        if (r.quantity > 0 && quarantineRate > 0 && Number(r.rate) < quarantineRate / 2) {
          problems.push(`${item.itemName}: ${r.transactionId} kept into stock at ${r.rate} per ${r.unit}, quarantine rate was ${quarantineRate} (value too low by ${round((quarantineRate - r.rate) * r.quantity)})`);
        }
      });
      // What is left in the lot's quarantine row vs what this return should still hold there
      if (quarantine) {
        // The GRN line's quarantine row: "QC-<GRN no>" (stored on the line as quarantineBatch); older GRNs used the
        // supplier batch, which quarantineBatchOf falls back to
        const qBatch = quarantineBatchOf(line) || null;
        // eslint-disable-next-line no-await-in-loop
        const row = await db.collection('inventorystocks').findOne({
          location: quarantine._id, status: { $ne: 2 }, batchNumber: qBatch,
          ...(line.item ? { item: line.item } : { itemName: line.itemName }),
        });
        const holds = pr.returnStatus === 'cancelled' || pr.dispatchDate ? 0 : round(((Number(item.returnQty) || 0) + (Number(item.retestQty) || 0)) * factor);
        if (row && pr.dispatchDate && row.quantity > 1e-6) {
          problems.push(`${item.itemName}: return dispatched on ${new Date(pr.dispatchDate).toISOString().slice(0, 10)} but ${row.quantity} ${row.unit} are still in quarantine (batch ${qBatch || '-'}; other returns of the lot may hold part of it)`);
        } else if (row && !pr.dispatchDate && pr.returnStatus !== 'cancelled' && row.quantity + 1e-6 < holds) {
          problems.push(`${item.itemName}: return holds ${holds} ${line.stockUom} but only ${row.quantity} ${row.unit} are in quarantine (batch ${qBatch || '-'})`);
        }
      }
    }
    if (problems.length) findings.push({ returnNumber: pr.returnNumber, status: pr.returnStatus, grnNumber: grn?.grnNumber, problems });
  }
  return { checked, findings };
};

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const { connectScriptDb, failScript } = require('./scriptDb');

  (async () => {
    const { db } = await connectScriptDb({ readOnly: true });
    const { checked, findings } = await checkQuarantineUnits(db);
    console.log(`Return lines in another unit than their stock unit: ${checked}`);
    if (!findings.length) console.log('No suspicious quarantine movements found.');
    findings.forEach((f) => {
      console.log(`\n${f.returnNumber} (${f.status}, ${f.grnNumber || 'GRN ?'})`);
      f.problems.forEach((p) => console.log(`    - ${p}`));
    });
    await mongoose.disconnect();
    process.exit(findings.length ? 1 : 0);
  })().catch((error) => failScript(error, 2));
}

module.exports = { checkQuarantineUnits };
