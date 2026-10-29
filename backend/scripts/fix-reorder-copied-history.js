/**
 * Re-order MRs made before 2026-10-29 (debit note → urgent re-order) copied their original MR line's own history with
 * the item: the figures frozen at that line's review ("To RFQ 1,000 at review" on a 350-sheet re-order), its Send for
 * RFQ, its "waiting for Send for RFQ" flag, its rejections, its substitute link. purchaseReturnFlow.service now copies
 * only the item (reorderLineCopy); this clears what older re-order MRs carry.
 *
 * A value is the original's when it is older than the re-order MR itself (a line cannot be reviewed or sent before
 * its MR exists); a re-order MR's own review, Send for RFQ or rejection is never touched:
 *   stockAtReview      at before the MR was made                 → removed (its own review freezes its own figures)
 *   rfqSentAt          before the MR was made                    → removed
 *   rfqSendPending     on a line with no decision of its own     → removed
 *   rejectionLog       entries before the MR was made            → those entries removed
 *   substituteOf / signOff  pointing at a line of another MR     → removed
 *
 *   node scripts/fix-reorder-copied-history.js                                        dry run: lists what it would clear
 *   node scripts/fix-reorder-copied-history.js --apply --confirm=<database>           clears it
 *   (on the server: bash deploy/deploy-from-mac.sh run scripts/fix-reorder-copied-history.js [--apply --confirm=...])
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { connectScriptDb, failScript } = require('./scriptDb');
const MaterialRequisition = require('../modules/inventory/models/materialRequisition.model');
// The MR's audit plugin records each change in the activity history (the model must be loaded for it)
require('../core/models/auditLog.model');

const fmt = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const older = (date, made) => date && made && new Date(date) < new Date(made);

/** What one re-order MR line carries from its original line: { unset: {...}, rejectionLog?: [...], said: [...] } */
const copiedOf = (mr, line) => {
  const unset = {};
  const said = [];
  const sar = line.stockAtReview;
  if (sar && older(sar.at, mr.createdAt)) {
    unset.stockAtReview = '';
    said.push(`at-review figures (To RFQ ${sar.toRfq} from ${fmt(sar.at)})`);
  }
  if (older(line.rfqSentAt, mr.createdAt)) {
    unset.rfqSentAt = '';
    said.push(`sent-for-RFQ mark (${fmt(line.rfqSentAt)})`);
  }
  if (line.rfqSendPending !== undefined && line.rfqSendPending !== null && !line.review?.decision) {
    unset.rfqSendPending = '';
    said.push(`waiting-for-Send-for-RFQ flag (${line.rfqSendPending})`);
  }
  const ownIds = new Set((mr.items || []).map((l) => String(l._id)));
  if (line.substituteOf && !ownIds.has(String(line.substituteOf))) {
    unset.substituteOf = '';
    if (line.signOff !== undefined) unset.signOff = '';
    said.push('substitute link to a line of another MR');
  }
  let rejectionLog;
  const log = Array.isArray(line.rejectionLog) ? line.rejectionLog : [];
  const kept = log.filter((e) => !older(e?.at, mr.createdAt));
  if (kept.length !== log.length) {
    rejectionLog = kept;
    said.push(`${log.length - kept.length} rejection(s) of the original`);
  }
  return { unset, rejectionLog, said };
};

/**
 * @param {Object} [options] - write: clear (default false: list only); log: printer
 * @returns {Promise<{ mrs: number, lines: number, changed: Array }>}
 */
const run = async ({ write = false, log = console.log } = {}) => {
  const mrs = await MaterialRequisition.find({ isReorder: true, status: { $ne: 2 } }).sort({ createdAt: 1 }).lean();
  const changed = [];
  for (const mr of mrs) {
    for (const [i, line] of (mr.items || []).entries()) {
      const { unset, rejectionLog, said } = copiedOf(mr, line);
      if (!said.length) continue; // eslint-disable-line no-continue
      changed.push({ requisitionNo: mr.requisitionNo, line: i + 1, said });
      log(`${write ? 'CLEARED' : 'WOULD CLEAR'} ${mr.requisitionNo} line ${i + 1} (${line.itemName}, made ${fmt(mr.createdAt)}): ${said.join('; ')}`);
      if (write) {
        const update = {};
        if (Object.keys(unset).length) update.$unset = Object.fromEntries(Object.keys(unset).map((k) => [`items.$.${k}`, '']));
        if (rejectionLog) update.$set = { 'items.$.rejectionLog': rejectionLog };
        // eslint-disable-next-line no-await-in-loop
        await MaterialRequisition.updateOne({ _id: mr._id, 'items._id': line._id }, update);
      }
    }
  }
  log(`${mrs.length} re-order MR(s) checked; ${changed.length} line(s) ${write ? 'cleared' : 'would be cleared'}.${write || !changed.length ? '' : ' Dry run: add --apply --confirm=<database> to clear them.'}`);
  return { mrs: mrs.length, lines: changed.length, changed };
};

if (require.main === module) {
  (async () => {
    const db = await connectScriptDb();
    await run({ write: db.apply });
    await db.connection.close();
  })().catch(failScript);
}

module.exports = { run, copiedOf };
