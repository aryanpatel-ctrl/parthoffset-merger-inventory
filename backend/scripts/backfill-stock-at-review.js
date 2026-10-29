/**
 * MR lines decided without their review figures (stockAtReview: stock usable then, what had to be bought, when) show
 * the stock now in Inventory › Review, labelled "now". This script gives such a line back the figures saved with its
 * decision, read from the MR's audit log: every MR save logs the changed fields, and a decision's save holds the whole
 * items array, each line with the stockAtReview written in the same update (its `at` is the decision's time).
 *
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/backfill-stock-at-review.js            # dry run: prints what it would set
 *   MONGO_URI=... [MONGO_DB_NAME=...] node scripts/backfill-stock-at-review.js --apply --confirm=<database>   # writes stockAtReview
 *
 * A line is restored only from the copy saved with its current decision (stockAtReview.at = review.at; a line
 * approved with the whole MR before it had a review: = the MR's approvedAt), never from an older step (a hold's
 * figures are not the release's). Lines decided before 2026-10-23, when the figures were not saved at all, have no
 * such copy: their stock at that moment is not in the audit log (only the decision is), so they are listed as not
 * reconstructable and keep the "now" fallback. Safe to run again: lines that have figures are skipped.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { connectScriptDb, failScript } = require('./scriptDb');
const MaterialRequisition = require('../modules/inventory/models/materialRequisition.model');
require('../core/models/auditLog.model');

// Set from the command line by connectScriptDb (--apply needs --confirm=<database> too), or by run({ write })
let apply = false;

const ms = (v) => (v ? new Date(v).getTime() : NaN);
const hasFigures = (line) => line?.stockAtReview && line.stockAtReview.toRfq !== undefined && line.stockAtReview.toRfq !== null;

/** When the line's current decision was saved, or null when it has none to restore (undecided / waiting again) */
const decidedAtOf = (mr, line) => {
  const decision = line?.review?.decision;
  if (decision === 'pending') return null;
  if (decision) return line.review.at || null;
  // No review: approved with the whole MR (before each line kept its own) - its figures carry the approval's time
  return mr.approvedAt && !line.substituteOf ? mr.approvedAt : null;
};

/**
 * The figures saved with that decision, from the MR's audit log copies (newest first), or null
 * @param {Array} logs - AuditLog rows of the MR (lean), newest first
 */
const figuresFromLogs = (logs, lineId, decidedAt) => {
  const want = ms(decidedAt);
  if (!Number.isFinite(want)) return null;
  for (const log of logs) {
    const items = log?.newData?.items;
    if (!Array.isArray(items)) continue;
    const copy = items.find((l) => l && String(l._id) === String(lineId));
    if (hasFigures(copy) && ms(copy.stockAtReview.at) === want) {
      const { available, toRfq, at, step } = copy.stockAtReview;
      return { available, toRfq, at: new Date(at), ...(step ? { step } : {}) };
    }
  }
  return null;
};

/**
 * @param {Object} [options] - write: true writes (default: the command line's --apply, once confirmed); mrIds: only these MRs; log: printer
 * @returns {Promise<{ lines: number, restored: number, missing: Array<{ requisitionNo, itemName, decidedAt }> }>}
 */
const run = async ({ write, mrIds = null, log = console.log } = {}) => {
  if (write !== undefined) apply = write;
  const AuditLog = mongoose.model('AuditLog');
  const query = {
    status: { $ne: 2 },
    items: { $elemMatch: { 'stockAtReview.toRfq': null } },
    ...(mrIds ? { _id: { $in: mrIds } } : {}),
  };
  const mrs = await MaterialRequisition.find(query).select('requisitionNo approvedAt items').lean();
  let lines = 0;
  let restored = 0;
  const missing = [];
  for (const mr of mrs) {
    const todo = (mr.items || []).map((line, i) => ({ line, i, at: decidedAtOf(mr, line) })).filter((t) => t.at && !hasFigures(t.line));
    if (!todo.length) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await AuditLog.find({ moduleName: 'MaterialRequisition', documentId: mr._id, status: 1, 'newData.items': { $exists: true } })
      .select('newData.items createdAt').sort({ createdAt: -1, _id: -1 }).lean();
    for (const { line, at } of todo) {
      lines += 1;
      const figures = figuresFromLogs(logs, line._id, at);
      const label = `${mr.requisitionNo} · ${line.itemName} (decided ${new Date(at).toISOString()})`;
      if (!figures) {
        missing.push({ requisitionNo: mr.requisitionNo, itemName: line.itemName, decidedAt: at });
        log(`NOT FOUND ${label}: no audit copy with the figures of this decision (keeps the "now" fallback)`);
        continue;
      }
      log(`${apply ? 'SET' : 'WOULD SET'} ${label} → available ${figures.available}, to RFQ ${figures.toRfq}`);
      if (apply) {
        // Written only while the line is still as read: same line, same decision, no figures
        // eslint-disable-next-line no-await-in-loop
        const res = await MaterialRequisition.updateOne(
          { _id: mr._id, items: { $elemMatch: { _id: line._id, 'stockAtReview.toRfq': { $in: [null] } } } },
          { $set: { 'items.$.stockAtReview': figures } }
        );
        if (res.modifiedCount) restored += 1;
      } else {
        restored += 1;
      }
    }
  }
  log(`${lines} decided line(s) without review figures; ${restored} ${apply ? 'restored' : 'would be restored'} from the audit log, ${missing.length} not reconstructable.${apply ? '' : ' Dry run: add --apply --confirm=<database> to write.'}`);
  return { lines, restored, missing };
};

module.exports = { decidedAtOf, figuresFromLogs, run };

if (require.main === module) {
  (async () => {
    const db = await connectScriptDb();
    await run({ write: db.apply });
    await mongoose.disconnect();
  })().catch((e) => failScript(e));
}
