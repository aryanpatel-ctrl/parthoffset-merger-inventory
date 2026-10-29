/**
 * Phase 2 backfill: document lifecycle (docstatus) and line-id links.
 *
 *   1. docstatus on the 9 lifecycle collections (MR, RFQ, PO, purchase return, debit note, GRN, material issue,
 *      stock adjustment, job work challan), worked out from each document's business status
 *      (core/utils/docLifecycle.js DOCSTATUS_FROM_STATUS). Only legal moves are written (missing -> any,
 *      0 -> 1, 0 -> 2, 1 -> 2); a document whose stored docstatus is "ahead" of its status is reported, not changed.
 *   2. Line links that replace position-based matching, from the stored indexes:
 *        RFQ line   mrItemId  <- the MR line at mrItemIndex (else the MR line with the same master item)
 *        PO line    mrItemId  <- the MR line at mrItemIndex (else the same master item, else the RFQ line's mrItemId)
 *        PO line    rfqItemId <- the RFQ line it was quoted on (through the source quotation, else the RFQ line
 *                                with the same mrItemIndex, else the only RFQ line with the same name)
 *        quote line rfqItemId <- the RFQ line at rfqItemIndex
 *        GRN line   poItemId  <- the PO line at poItemIndex
 *        issue line mrItemId  <- the MR line at mrItemIndex (else the only MR line with the same master item, else
 *                                the only one with the same type + name)
 *        return line grnItemId / poItemId <- the GRN line at grnItemIndex (returns that store the PO line in
 *                                poItemIndex; older returns stored the PO line in grnItemIndex and only get poItemId)
 *      Lines that already have a link are left alone; lines that cannot be linked keep working by index.
 *
 * Idempotent: a second run finds nothing to do.
 *
 *   node scripts/phase2-docstatus-backfill.js                               dry run (default): reports, writes nothing
 *   node scripts/phase2-docstatus-backfill.js --apply --confirm=<database>  writes; the database name must be given
 *
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * never from the code.
 */
const path = require('path');
const { DOCSTATUS_FROM_STATUS, isLegalMove } = require('../core/utils/docLifecycle');

// Model name -> collection (Mongoose's default names) and the fields its docstatus rule reads
const LIFECYCLE = [
  { model: 'MaterialRequisition', collection: 'materialrequisitions', fields: ['mrStatus', 'approvedAt'] },
  { model: 'VendorRFQ', collection: 'vendorrfqs', fields: ['rfqStatus'] },
  { model: 'PurchaseOrder', collection: 'purchaseorders', fields: ['poStatus', 'revision'] },
  { model: 'PurchaseReturn', collection: 'purchasereturns', fields: ['returnStatus'] },
  { model: 'DebitNote', collection: 'debitnotes', fields: ['debitNoteStatus', 'vendorAcknowledgedAt'] },
  { model: 'GRN', collection: 'grns', fields: ['grnStatus'] },
  { model: 'MaterialIssue', collection: 'materialissues', fields: ['issueStatus'] },
  { model: 'StockAdjustment', collection: 'stockadjustments', fields: ['adjustmentStatus'] },
  { model: 'JobWorkChallan', collection: 'jobworkchallans', fields: ['challanStatus'] },
];
const COLLECTIONS = { quotes: 'vendorquotes' };

const idText = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);
const norm = (v) => String(v || '').trim().toLowerCase();
const BATCH = 500;

/** Write queued bulk operations in batches (apply mode only) */
const flusher = (collection, apply) => {
  let ops = [];
  let written = 0;
  const flush = async () => {
    if (apply && ops.length) {
      const result = await collection.bulkWrite(ops, { ordered: false });
      written += result.modifiedCount || 0;
    }
    ops = [];
  };
  return {
    add: async (op) => { ops.push(op); if (ops.length >= BATCH) await flush(); },
    done: async () => { await flush(); return written; },
  };
};

/** Step 1: docstatus from the business status */
const backfillDocstatus = async (db, { apply, log }) => {
  const report = {};
  for (const { model, collection: name, fields } of LIFECYCLE) {
    const collection = db.collection(name);
    const rule = DOCSTATUS_FROM_STATUS[model];
    const projection = Object.fromEntries(['docstatus', ...fields].map((f) => [f, 1]));
    const counts = { total: 0, toSet: 0, byValue: { 0: 0, 1: 0, 2: 0 }, conflicts: [], written: 0 };
    const writer = flusher(collection, apply);
    const cursor = collection.find({}, { projection });
    for await (const doc of cursor) {
      counts.total += 1;
      const target = rule(doc);
      const current = Number.isInteger(doc.docstatus) ? doc.docstatus : null;
      if (current === target) continue;
      if (current !== null && !isLegalMove(current, target)) {
        counts.conflicts.push({ _id: doc._id, stored: current, fromStatus: target });
        continue;
      }
      counts.toSet += 1;
      counts.byValue[target] += 1;
      await writer.add({
        updateOne: {
          // Only if nobody changed it in the meantime
          filter: { _id: doc._id, docstatus: current === null ? null : current },
          update: { $set: { docstatus: target } },
        },
      });
    }
    counts.written = await writer.done();
    report[model] = counts;
    log(`${model.padEnd(20)} ${String(counts.total).padStart(6)} docs, ${String(counts.toSet).padStart(6)} to set`
      + ` (draft ${counts.byValue[0]}, submitted ${counts.byValue[1]}, cancelled ${counts.byValue[2]})`
      + `${counts.conflicts.length ? `, ${counts.conflicts.length} left as stored (ahead of their status)` : ''}`
      + `${apply ? `, ${counts.written} written` : ''}`);
    counts.conflicts.slice(0, 20).forEach((c) => log(`    ${c._id}: docstatus ${c.stored}, status says ${c.fromStatus}`));
  }
  return report;
};

/** MR line index for an RFQ / PO line from its stored link: index, else master item (never name) */
const mrLineByIndex = (mr, line) => {
  const items = mr?.items || [];
  if (Number.isInteger(line.mrItemIndex) && items[line.mrItemIndex]) return line.mrItemIndex;
  if (line.item) {
    const byItem = items.findIndex((m) => m.item && idText(m.item) === idText(line.item));
    if (byItem !== -1) return byItem;
  }
  return -1;
};

/** Step 2: line links on RFQ, quote and PO lines */
const backfillLineLinks = async (db, { apply, log }) => {
  const mrs = db.collection('materialrequisitions');
  const rfqs = db.collection('vendorrfqs');
  const quotes = db.collection(COLLECTIONS.quotes);
  const pos = db.collection('purchaseorders');
  const mrCache = new Map();
  const loadMr = async (id) => {
    const key = idText(id);
    if (!key) return null;
    if (!mrCache.has(key)) mrCache.set(key, await mrs.findOne({ _id: id }, { projection: { 'items._id': 1, 'items.item': 1 } }));
    return mrCache.get(key);
  };
  const report = { rfqLines: 0, rfqUnlinked: 0, quoteLines: 0, quoteUnlinked: 0, poMrLines: 0, poRfqLines: 0, poUnlinked: 0, written: {} };

  // RFQ lines -> MR line
  let writer = flusher(rfqs, apply);
  const rfqById = new Map();
  for await (const rfq of rfqs.find({}, { projection: { materialRequisition: 1, items: 1 } })) {
    rfqById.set(String(rfq._id), rfq);
    if (!rfq.materialRequisition) continue;
    const mr = await loadMr(rfq.materialRequisition);
    if (!mr) continue;
    const set = {};
    (rfq.items || []).forEach((line, i) => {
      if (line.mrItemId) return;
      const index = mrLineByIndex(mr, line);
      if (index === -1) { report.rfqUnlinked += 1; return; }
      set[`items.${i}.mrItemId`] = mr.items[index]._id;
      line.mrItemId = mr.items[index]._id; // used below for PO lines
      report.rfqLines += 1;
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: rfq._id }, update: { $set: set } } });
  }
  report.written.rfqs = await writer.done();

  // Quote lines -> RFQ line
  writer = flusher(quotes, apply);
  const quoteById = new Map();
  for await (const quote of quotes.find({}, { projection: { vendorRFQ: 1, items: 1 } })) {
    quoteById.set(String(quote._id), quote);
    const rfq = rfqById.get(idText(quote.vendorRFQ));
    if (!rfq) continue;
    const set = {};
    (quote.items || []).forEach((line, i) => {
      if (line.rfqItemId) return;
      const index = Number.isInteger(line.rfqItemIndex) ? line.rfqItemIndex : i;
      const rfqLine = (rfq.items || [])[index];
      if (!rfqLine) { report.quoteUnlinked += 1; return; }
      set[`items.${i}.rfqItemId`] = rfqLine._id;
      line.rfqItemId = rfqLine._id;
      report.quoteLines += 1;
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: quote._id }, update: { $set: set } } });
  }
  report.written.quotes = await writer.done();

  // PO lines -> MR line and RFQ line
  writer = flusher(pos, apply);
  for await (const po of pos.find({}, { projection: { materialRequisition: 1, linkedRfq: 1, sourceQuote: 1, items: 1 } })) {
    const mr = po.materialRequisition ? await loadMr(po.materialRequisition) : null;
    const rfq = po.linkedRfq ? rfqById.get(idText(po.linkedRfq)) : null;
    // The RFQ line of each PO line: the PO was made from the quotation's available, priced lines, in order
    let fromQuote = null;
    const quote = po.sourceQuote ? quoteById.get(idText(po.sourceQuote)) : null;
    if (rfq && quote) {
      const used = (quote.items || []).filter((q) => q.isAvailable !== false && (q.quotedQty || 0) > 0 && (q.rate || 0) > 0);
      if (used.length === (po.items || []).length && used.every((q, k) => norm(q.itemName) === norm(po.items[k].itemName))) {
        fromQuote = used.map((q, k) => {
          const index = q.rfqItemId
            ? (rfq.items || []).findIndex((r) => idText(r._id) === idText(q.rfqItemId))
            : Number.isInteger(q.rfqItemIndex) ? q.rfqItemIndex : (quote.items || []).indexOf(q);
          return (rfq.items || [])[index] || null;
        });
      }
    }
    const set = {};
    (po.items || []).forEach((line, i) => {
      let rfqLine = null;
      if (rfq) {
        if (fromQuote) rfqLine = fromQuote[i];
        if (!rfqLine && Number.isInteger(line.mrItemIndex)) {
          const same = (rfq.items || []).filter((r) => r.mrItemIndex === line.mrItemIndex);
          if (same.length === 1) [rfqLine] = same;
        }
        if (!rfqLine) {
          const same = (rfq.items || []).filter((r) => norm(r.itemName) === norm(line.itemName));
          if (same.length === 1) [rfqLine] = same;
        }
      }
      if (!line.rfqItemId && rfqLine) {
        set[`items.${i}.rfqItemId`] = rfqLine._id;
        report.poRfqLines += 1;
      }
      if (!line.mrItemId && mr) {
        const index = mrLineByIndex(mr, line);
        const mrItemId = index !== -1 ? mr.items[index]._id
          : rfqLine?.mrItemId && (mr.items || []).some((m) => idText(m._id) === idText(rfqLine.mrItemId)) ? rfqLine.mrItemId : null;
        if (mrItemId) {
          set[`items.${i}.mrItemId`] = mrItemId;
          report.poMrLines += 1;
        } else {
          report.poUnlinked += 1;
        }
      }
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: po._id }, update: { $set: set } } });
  }
  report.written.pos = await writer.done();

  log(`RFQ lines linked to MR lines: ${report.rfqLines} (${report.rfqUnlinked} without index / item, matched by name at run time)`);
  log(`Quote lines linked to RFQ lines: ${report.quoteLines} (${report.quoteUnlinked} not found)`);
  log(`PO lines linked to MR lines: ${report.poMrLines}, to RFQ lines: ${report.poRfqLines} (${report.poUnlinked} MR lines not linkable)`);
  return report;
};

/** Step 3: line links on the stock documents (GRN -> PO line, issue -> MR line, purchase return -> GRN / PO line) */
const backfillStockLinks = async (db, { apply, log }) => {
  const report = { grnLines: 0, grnUnlinked: 0, issueLines: 0, issueUnlinked: 0, returnGrnLines: 0, returnPoLines: 0, returnUnlinked: 0, written: {} };
  const cache = (collection, projection) => {
    const map = new Map();
    return async (id) => {
      const key = idText(id);
      if (!key) return null;
      if (!map.has(key)) map.set(key, await db.collection(collection).findOne({ _id: id }, { projection }));
      return map.get(key);
    };
  };
  const loadPo = cache('purchaseorders', { 'items._id': 1 });
  const loadMr = cache('materialrequisitions', { 'items._id': 1, 'items.item': 1, 'items.itemType': 1, 'items.itemName': 1 });
  const loadGrn = cache('grns', { 'items._id': 1, 'items.poItemIndex': 1, 'items.poItemId': 1 });

  // GRN lines -> PO line
  let writer = flusher(db.collection('grns'), apply);
  for await (const grn of db.collection('grns').find({ 'items.0': { $exists: true } }, { projection: { purchaseOrder: 1, items: 1 } })) {
    const po = await loadPo(grn.purchaseOrder);
    const set = {};
    (grn.items || []).forEach((line, i) => {
      if (line.poItemId) return;
      const poLine = po && Number.isInteger(line.poItemIndex) ? (po.items || [])[line.poItemIndex] : null;
      if (!poLine) { report.grnUnlinked += 1; return; }
      set[`items.${i}.poItemId`] = poLine._id;
      report.grnLines += 1;
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: grn._id }, update: { $set: set } } });
  }
  report.written.grns = await writer.done();

  // Material issue lines -> MR line
  writer = flusher(db.collection('materialissues'), apply);
  for await (const issue of db.collection('materialissues').find({ materialRequisition: { $ne: null }, 'items.0': { $exists: true } }, { projection: { materialRequisition: 1, items: 1 } })) {
    const mr = await loadMr(issue.materialRequisition);
    const items = (mr && mr.items) || [];
    const set = {};
    (issue.items || []).forEach((line, i) => {
      if (line.mrItemId) return;
      let index = Number.isInteger(line.mrItemIndex) && items[line.mrItemIndex] ? line.mrItemIndex : -1;
      if (index === -1 && line.item) {
        const same = items.map((m, k) => (m.item && idText(m.item) === idText(line.item) ? k : -1)).filter((k) => k !== -1);
        if (same.length === 1) [index] = same;
      }
      if (index === -1 && !line.item) {
        const same = items.map((m, k) => (m.itemType === line.itemType && norm(m.itemName) === norm(line.itemName) ? k : -1)).filter((k) => k !== -1);
        if (same.length === 1) [index] = same;
      }
      if (index === -1) { report.issueUnlinked += 1; return; }
      set[`items.${i}.mrItemId`] = items[index]._id;
      report.issueLines += 1;
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: issue._id }, update: { $set: set } } });
  }
  report.written.materialIssues = await writer.done();

  // Purchase return lines -> GRN line and PO line
  writer = flusher(db.collection('purchasereturns'), apply);
  for await (const pr of db.collection('purchasereturns').find({ 'items.0': { $exists: true } }, { projection: { grn: 1, purchaseOrder: 1, items: 1 } })) {
    const grn = pr.grn ? await loadGrn(pr.grn) : null;
    const po = pr.purchaseOrder ? await loadPo(pr.purchaseOrder) : null;
    const set = {};
    (pr.items || []).forEach((line, i) => {
      const newStyle = Number.isInteger(line.poItemIndex);
      const poIndex = newStyle ? line.poItemIndex : line.grnItemIndex;
      if (!line.grnItemId && newStyle && grn) {
        const grnLine = (grn.items || [])[line.grnItemIndex];
        if (grnLine && grnLine.poItemIndex === line.poItemIndex) {
          set[`items.${i}.grnItemId`] = grnLine._id;
          report.returnGrnLines += 1;
        } else {
          report.returnUnlinked += 1;
        }
      }
      if (!line.poItemId) {
        const poLine = po && Number.isInteger(poIndex) ? (po.items || [])[poIndex] : null;
        if (poLine) {
          set[`items.${i}.poItemId`] = poLine._id;
          report.returnPoLines += 1;
        } else {
          report.returnUnlinked += 1;
        }
      }
    });
    if (Object.keys(set).length) await writer.add({ updateOne: { filter: { _id: pr._id }, update: { $set: set } } });
  }
  report.written.purchaseReturns = await writer.done();

  log(`GRN lines linked to PO lines: ${report.grnLines} (${report.grnUnlinked} not linkable, matched by index at run time)`);
  log(`Issue lines linked to MR lines: ${report.issueLines} (${report.issueUnlinked} not linkable)`);
  log(`Return lines linked to GRN lines: ${report.returnGrnLines}, to PO lines: ${report.returnPoLines} (${report.returnUnlinked} not linkable)`);
  return report;
};

/**
 * The backfill itself (exported for tests).
 * @param {Db} db - native MongoDB database (mongoose.connection.db)
 * @param {Object} options - apply: write (default false = dry run); log: function for the report
 * @returns {Promise<{ docstatus, links, stockLinks }>}
 */
const backfill = async (db, { apply = false, log = console.log } = {}) => {
  log(apply ? `Applying to database "${db.databaseName}"` : `Dry run on database "${db.databaseName}" (nothing is written)`);
  const docstatus = await backfillDocstatus(db, { apply, log });
  const links = await backfillLineLinks(db, { apply, log });
  const stockLinks = await backfillStockLinks(db, { apply, log });
  return { docstatus, links, stockLinks };
};

module.exports = { backfill, LIFECYCLE };

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  const mongoose = require('mongoose');
  const { connectScriptDb, failScript } = require('./scriptDb');
  (async () => {
    // MONGO_DB_NAME applied (MONGO_URI alone is the cluster's default database), database printed; writing needs
    // the database named on the command line: --apply --confirm=<database> (scriptDb.js)
    const { apply, db, applyFlags } = await connectScriptDb();
    await backfill(db, { apply });
    if (!apply) console.log(`\nDry run only. Run with ${applyFlags} to write.`);
    await mongoose.disconnect();
  })().catch((error) => failScript(error));
}
