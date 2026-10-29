/**
 * Stock Transfer (#58, 2b): putaway, bin-to-bin transfer, release from quarantine, scrap. A draft is edited; submit
 * posts the ledger movements (out of the source row, into the same item + batch at the destination bin at the
 * source row's rate); cancel reverses them. Nothing is edited after submit.
 */
const mongoose = require('mongoose');
const createNumbered = require('../../../core/utils/createNumbered');
const ApiError = require('../../../core/utils/ApiError');
const withTransaction = require('../../../core/utils/withTransaction');
const { expectedVersionOf, assertVersion } = require('../../../core/utils/docVersion');
const { postStockMovement, reverseMovement } = require('./stockLedger.service');
const logger = require('../../../core/utils/logger');

const StockTransfer = () => mongoose.model('StockTransfer');
const InventoryStock = () => mongoose.model('InventoryStock');
const InventoryLocation = () => mongoose.model('InventoryLocation');

const MOVEMENT_OF = { putaway: 'putaway', transfer: 'transfer', release_from_quarantine: 'from_quarantine', scrap: 'scrap' };
const { round, num, idOf, quarantineBatchOf, escapeRegex, pageOf } = require('./shared');
const { sameUom } = require('./uom');
const stockReservation = require('./stockReservation.service');

const load = async (id, session = null) => {
  const q = StockTransfer().findOne({ _id: id, status: { $ne: 2 } });
  if (session) q.session(session);
  const doc = await q;
  if (!doc) throw ApiError.notFound('Stock transfer not found');
  return doc;
};

/**
 * Quantity of a quarantine row that purchase returns still hold: goods rejected at QC that belong to the supplier
 * until they leave (every return not cancelled whose goods were not dispatched yet, closed or not: a debit-note
 * return can be settled before the goods go). Releasing or scrapping them would let the return "send back" goods
 * that are on our shelves or in the bin (its dispatch skips what is no longer in quarantine).
 */
/**
 * The open purchase returns holding each quarantine row's goods: for every row [{ id, returnNumber, qty }] (to return
 * + in retest). Batched: one query for the returns of all the rows' items, one for their GRNs (batch numbers), then
 * matched in memory, so a page of quarantine rows costs two queries, not two per row.
 */
const returnsHoldingMany = async (rows, session = null) => {
  if (!rows.length) return [];
  const text = (v) => String(v || '').trim().toLowerCase();
  const ids = [...new Set(rows.filter((r) => r.item).map((r) => String(r.item)))];
  const named = rows.filter((r) => !r.item).map((r) => ({ 'items.itemType': r.itemType, 'items.itemName': r.itemName }));
  const anyOf = [...(ids.length ? [{ 'items.item': { $in: ids } }] : []), ...named];
  const q = mongoose.model('PurchaseReturn').find({ status: { $ne: 2 }, returnStatus: { $ne: 'cancelled' }, dispatchDate: null, $or: anyOf })
    .select('grn items returnNumber');
  if (session) q.session(session);
  const returns = await q.lean();
  const gq = mongoose.model('GRN').find({ _id: { $in: [...new Set(returns.map((r) => String(r.grn)))] } }).select('items._id items.batchNumber items.quarantineBatch items.unit items.stockUom items.conversionFactor');
  if (session) gq.session(session);
  const grns = new Map((await gq.lean()).map((g) => [String(g._id), g]));
  return rows.map((row) => {
    const out = [];
    returns.forEach((pr) => {
      const grn = grns.get(String(pr.grn));
      let held = 0;
      (pr.items || []).forEach((line) => {
        const same = row.item ? String(line.item || '') === String(row.item) : line.itemType === row.itemType && text(line.itemName) === text(row.itemName);
        if (!same) return;
        const grnLine = (grn?.items || []).find((l) => line.grnItemId && String(l._id) === String(line.grnItemId)) || (grn?.items || [])[line.grnItemIndex];
        if ((quarantineBatchOf(grnLine) || null) !== (row.batchNumber || null)) return;
        // To be returned, and what is being re-tested (both stay in quarantine). The return line counts in its own
        // unit (the PO's, e.g. Ream); the quarantine row in the stock unit (Sheets): line qty × the GRN line's factor,
        // unless the line is already in the row's unit (same rule as the return flow)
        const factor = sameUom(line.unit, row.unit) ? 1 : (Number(grnLine?.conversionFactor) > 0 ? Number(grnLine.conversionFactor) : 1);
        held += ((Number(line.returnQty) || 0) + (Number(line.retestQty) || 0)) * factor;
      });
      if (held > 0) out.push({ id: pr._id, returnNumber: pr.returnNumber, qty: round(held) });
    });
    return out;
  });
};
/** The same for one row (release, scrap, adjustment checks) */
const returnsHolding = async (row, session = null) => (await returnsHoldingMany([row], session))[0];
const heldForReturns = async (row, session = null) => round((await returnsHolding(row, session)).reduce((t, r) => t + r.qty, 0));

/**
 * What may leave a quarantine row by a release (into usable stock) or a scrap: the row less what purchase returns
 * still hold. Machine rejects and goods of returns cancelled as scrapped are free; goods waiting for a return are not.
 */
const assertReleasable = async (row, qty, session = null, purpose = 'release_from_quarantine') => {
  const held = await heldForReturns(row, session);
  const releasable = round(Math.max(0, (row.quantity || 0) - held));
  if (qty > releasable + 1e-9) {
    const scrap = purpose === 'scrap';
    const what = `"${row.itemName}": ${held} ${row.unit || ''} in quarantine${row.batchNumber ? ` (batch ${row.batchNumber})` : ''} wait for an open purchase return (the supplier's goods until they are dispatched)`;
    const next = scrap
      ? `only ${releasable} can be scrapped. Record the dispatch on the return, or cancel it as scrapped, for the rest.`
      : `only ${releasable} can be released. Cancel the return as kept to take the rest into stock.`;
    throw ApiError.badRequest(`${what}; ${next}`.replace(/ {2}/g, ' '));
  }
};
/** A release, or a scrap straight out of a quarantine bin, is limited by what purchase returns hold there */
const guardsQuarantine = (purpose, from) => purpose === 'release_from_quarantine' || (purpose === 'scrap' && from?.locationType === 'quarantine');

/** Bins whose goods are in stock but never available (quarantine, scrap, at a job worker, in transit) */
const HELD = ['quarantine', 'scrap', 'at_vendor', 'in_transit'];

/**
 * The bin rules for ONE line, checked against the bin its stock row is really in (never only the bin named on the
 * transfer: a transfer without a source bin used to skip them, so quarantined goods of an open purchase return could
 * be moved into usable stock or scrapped). Goods held back never slip into usable stock through a plain transfer: out
 * of quarantine only by an explicit release (the return was cancelled as kept) or a scrap (machine rejects, goods of
 * a return cancelled as scrapped; both limited by what open returns hold), never out of scrap / at a job worker / in
 * transit. And no purpose moves goods INTO a held bin: they get there only through their own documents (QC
 * rejection, return to quarantine, job work), so reserved stock cannot be parked in a scrap bin either.
 */
const assertBinRules = (purpose, rowBin, to, row) => {
  const what = `"${row.itemName}"${row.batchNumber ? ` (batch ${row.batchNumber})` : ''} in ${row.locationName || rowBin?.fullName || 'its bin'}`;
  const type = rowBin?.locationType;
  const quarantineScrap = purpose === 'scrap' && type === 'quarantine';
  if (type && HELD.includes(type) && purpose !== 'release_from_quarantine' && !quarantineScrap) {
    throw ApiError.badRequest(`Goods in a ${type} bin cannot be moved with a ${String(purpose || 'transfer').replace(/_/g, ' ')}: ${what}. ${type === 'quarantine' ? 'Use "Release from quarantine" once the purchase return is cancelled as kept.' : 'They leave only through their own document.'}`);
  }
  if (purpose === 'release_from_quarantine' && type !== 'quarantine') {
    throw ApiError.badRequest(`A release from quarantine starts in the quarantine bin: ${what} is not in quarantine.`);
  }
  if (to && rowBin && String(to._id) === String(rowBin._id)) throw ApiError.badRequest(`Source and destination are the same bin for ${what}.`);
};

/** The bins of the given stock rows, by id */
const binsOf = async (rows, session = null) => {
  const ids = [...new Set(rows.map((r) => idOf(r.location)).filter(Boolean))];
  const q = InventoryLocation().find({ _id: { $in: ids } }).select('fullName locationType');
  if (session) q.session(session);
  return new Map((await q.lean()).map((l) => [String(l._id), l]));
};

/** Quantity per stock row over all the lines of one document: Map rowId -> { row, qty, lines } */
const totalsPerRow = (moves) => {
  const totals = new Map();
  moves.forEach(({ row, qty }) => {
    const k = String(row._id);
    const entry = totals.get(k) || { row, qty: 0, lines: 0 };
    entry.qty = round(entry.qty + num(qty));
    entry.lines += 1;
    totals.set(k, entry);
  });
  return totals;
};

/** The row's free stock (quantity − Job Work reservation) covers the document's total from it */
const assertRowFree = (row, total, lines = 1) => {
  const free = round((row.quantity || 0) - (row.reservedQty || 0));
  if (total > free + 1e-9) {
    const asked = lines > 1 ? ` ${total} ${row.unit || ''} asked over ${lines} lines of this row.` : '';
    throw ApiError.badRequest(`"${row.itemName}": only ${free} ${row.unit || ''} are in ${row.locationName || 'this bin'}${row.batchNumber ? ` (batch ${row.batchNumber})` : ''}.${asked}`.replace(/ {2}/g, ' ').replace(/ \./g, '.'));
  }
};

/** A bin that is switched off (isActive false) or deleted takes no goods */
const assertBinOpen = (bin, label = '') => {
  if (bin && (bin.isActive === false || bin.status === 2 || bin.status === 0)) {
    throw ApiError.badRequest(`${label ? `${label}: ` : ''}the destination bin ${bin.fullName || ''} is switched off (inactive); goods cannot be moved into it. Choose an active bin, or switch it on in Locations first.`.replace(/ {2}/g, ' '));
  }
};

/** Lines completed from their stock rows; quantities checked against the row's free stock, bin rules per row */
const prepareLines = async (data, session = null, to = null) => {
  const lines = [];
  const rows = [];
  for (const raw of data.items || []) {
    const q = InventoryStock().findOne({ _id: raw.inventoryStock, status: { $ne: 2 } });
    if (session) q.session(session);
    // eslint-disable-next-line no-await-in-loop
    const row = await q.lean();
    if (!row) throw ApiError.badRequest(`A chosen stock row no longer exists. Reload and choose again.`);
    rows.push({ raw, row });
  }
  const bins = await binsOf(rows.map((r) => r.row), session);
  // Several lines may name the same stock row: the free stock and the quarantine hold are checked on the row's
  // TOTAL over the whole document (line by line, 3 + 3 of a row with 3 free each passed)
  const totals = totalsPerRow(rows.map(({ raw, row }) => ({ row, qty: round(raw.quantity) })));
  for (const { raw, row } of rows) {
    const qty = round(raw.quantity);
    if (!(qty > 0)) throw ApiError.badRequest(`"${row.itemName}": the quantity to move must be more than 0`);
    const { qty: total, lines: count } = totals.get(String(row._id));
    assertRowFree(row, total, count);
    if (data.fromLocation && String(row.location || '') !== String(data.fromLocation)) {
      throw ApiError.badRequest(`"${row.itemName}" is not in the source bin of this transfer.`);
    }
    const rowBin = bins.get(idOf(row.location)) || null;
    assertBinRules(data.purpose, rowBin, to, row);
    // eslint-disable-next-line no-await-in-loop
    if (guardsQuarantine(data.purpose, rowBin)) await assertReleasable(row, total, session, data.purpose);
    lines.push({
      inventoryStock: row._id, itemType: row.itemType, item: row.item || undefined, itemModel: row.item ? row.itemModel : undefined, itemCode: row.itemCode,
      itemName: row.itemName, batchNumber: row.batchNumber || undefined, unit: row.unit, quantity: qty, rate: row.rate || 0, remarks: raw.remarks || undefined,
    });
  }
  if (!lines.length) throw ApiError.badRequest('Add at least one line to move');
  // No source bin named and every line from one bin: that bin is the transfer's source (shown on the document)
  const sources = [...new Set(rows.map((r) => idOf(r.row.location)).filter(Boolean))];
  const source = !data.fromLocation && sources.length === 1 ? bins.get(sources[0]) || null : null;
  return { lines, source };
};

const locationNames = async (data, session = null) => {
  const ids = [data.fromLocation, data.toLocation].filter(Boolean);
  const q = InventoryLocation().find({ _id: { $in: ids } }).select('fullName locationType isActive status');
  if (session) q.session(session);
  const locs = await q.lean();
  const by = new Map(locs.map((l) => [String(l._id), l]));
  const from = data.fromLocation ? by.get(String(data.fromLocation)) : null;
  const to = data.toLocation ? by.get(String(data.toLocation)) : null;
  if (data.fromLocation && !from) throw ApiError.badRequest('The source bin was not found');
  if (data.toLocation && !to) throw ApiError.badRequest('The destination bin was not found');
  if (data.purpose !== 'scrap' && !to) throw ApiError.badRequest('Choose the destination bin');
  if (data.purpose === 'scrap' && to) throw ApiError.badRequest('A scrap has no destination bin');
  assertBinOpen(to);
  if (to && HELD.includes(to.locationType)) {
    throw ApiError.badRequest(`Goods cannot be ${data.purpose && data.purpose !== 'transfer' ? 'put away' : 'moved'} into a ${to.locationType.replace(/_/g, ' ')} bin with a stock transfer (${to.fullName}). ${to.locationType === 'scrap' ? 'Use a scrap (purpose "Scrap") to write goods off.' : 'They go there only through their own document (QC rejection, return to quarantine, job work).'}`);
  }
  // The named source bin follows the same rules as each line's own bin (checked per line in prepareLines too)
  if (from) assertBinRules(data.purpose, from, to, { itemName: 'the goods', locationName: from.fullName });
  return { from, to };
};

class StockTransferService {
  async getAll(query = {}) {
    const { page = 1, limit = 20, transferStatus, purpose, search } = query;
    const filter = { status: { $ne: 2 } };
    // One status or a list (draft,submitted) from the list's status buttons
    const wanted = require('./listCounts').statusParam(transferStatus);
    if (wanted) filter.transferStatus = wanted;
    if (purpose) filter.purpose = purpose;
    // The text as typed (a "(" or "+" is searched for, never run as a pattern)
    if (search) { const rx = new RegExp(escapeRegex(String(search)), 'i'); filter.$or = [{ transferNumber: rx }, { 'items.itemName': rx }]; }
    const { page: pageNo, limit: size, skip } = pageOf(page, limit);
    const [docs, total] = await Promise.all([
      StockTransfer().find(filter).sort({ createdAt: -1 }).skip(skip).limit(size).populate('fromLocation toLocation', 'fullName locationType').populate('createdBy postedBy', 'name').lean(),
      StockTransfer().countDocuments(filter),
    ]);
    return { data: docs, pagination: { total, page: pageNo, limit: size, pages: Math.ceil(total / size) } };
  }

  async getById(id) {
    const doc = await StockTransfer().findOne({ _id: id, status: { $ne: 2 } })
      .populate('fromLocation toLocation', 'fullName locationType').populate('createdBy postedBy cancelledBy updatedBy', 'name email').lean();
    if (!doc) throw ApiError.notFound('Stock transfer not found');
    return doc;
  }

  /** The transfer this user already created with this form submission id (double click, retry), else null */
  async findByClientRequest(clientRequestId, userId) {
    if (!clientRequestId || !userId) return null;
    const existing = await StockTransfer().findOne({ createdBy: userId, clientRequestId }).select('_id').lean();
    return existing ? this.getById(existing._id) : null;
  }

  async create(data, userId) {
    const clientRequestId = String(data.clientRequestId || '').trim() || undefined;
    // Same form submission again: the transfer it created, not a second one
    const again = await this.findByClientRequest(clientRequestId, userId);
    if (again) return again;
    const { from, to } = await locationNames(data);
    const { lines: items, source } = await prepareLines(data, null, to);
    const fromBin = from || source;
    const doc = await createNumbered(StockTransfer(), 'transferNumber', (s) => StockTransfer().generateTransferNumber(s), {
      purpose: data.purpose || 'transfer',
      fromLocation: fromBin?._id, fromLocationName: fromBin?.fullName,
      toLocation: to?._id, toLocationName: to?.fullName,
      transferDate: data.transferDate || new Date(),
      reason: data.reason || undefined,
      items, clientRequestId, createdBy: userId, updatedBy: userId,
    }).catch(async (error) => {
      // Two copies of the same submission at the same instant: the unique index lets one in; the other gets it
      if (error && error.code === 11000 && clientRequestId && /clientRequestId/.test(String(error.message))) {
        const first = await this.findByClientRequest(clientRequestId, userId);
        if (first) return first;
      }
      throw error;
    });
    return this.getById(doc._id);
  }

  async update(id, data, userId) {
    const doc = await load(id);
    if (doc.transferStatus !== 'draft') throw ApiError.badRequest(`${doc.transferNumber} is ${doc.transferStatus}; only a draft can be edited.`);
    assertVersion(doc, expectedVersionOf(data), doc.transferNumber);
    const merged = { purpose: data.purpose || doc.purpose, fromLocation: data.fromLocation ?? doc.fromLocation, toLocation: data.toLocation ?? doc.toLocation, items: data.items || doc.items };
    const { from, to } = await locationNames(merged);
    // Every line is checked again against the (possibly changed) purpose and bins, not only new lines
    const { lines, source } = await prepareLines({ ...merged, items: (merged.items || []).map((l) => ({ inventoryStock: l.inventoryStock, quantity: l.quantity, remarks: l.remarks })) }, null, to);
    doc.items = lines;
    const fromBin = from || source;
    doc.set({ purpose: merged.purpose, fromLocation: fromBin?._id, fromLocationName: fromBin?.fullName, toLocation: to?._id, toLocationName: to?.fullName, reason: data.reason ?? doc.reason, transferDate: data.transferDate ?? doc.transferDate, updatedBy: userId });
    doc.increment();
    await doc.save();
    return this.getById(id);
  }

  async remove(id, userId) {
    const doc = await load(id);
    if (doc.transferStatus !== 'draft') throw ApiError.badRequest(`${doc.transferNumber} is ${doc.transferStatus}; cancel it instead of deleting.`);
    await StockTransfer().updateOne({ _id: id, transferStatus: 'draft' }, { $set: { status: 2, updatedBy: userId } });
    return { deleted: true };
  }

  /** Post the movements: out of each source row, into the destination bin (same item + batch, same rate) */
  async submit(id, userId) {
    const result = await withTransaction(async (session) => {
      const doc = await load(id, session);
      if (doc.transferStatus !== 'draft') throw ApiError.badRequest(`${doc.transferNumber} is already ${doc.transferStatus}.`);
      const claimed = await StockTransfer().updateOne({ _id: id, transferStatus: 'draft' }, { $set: { transferStatus: 'submitted', docstatus: 1, postedAt: new Date(), postedBy: userId, updatedBy: userId } }, { session });
      if (!claimed.modifiedCount) throw ApiError.conflict(`${doc.transferNumber} changed in the meantime. Reload and try again.`);
      const movement = MOVEMENT_OF[doc.purpose] || 'transfer';
      const txns = [];
      const rates = {};
      // Checked again at submit, inside the transaction, against each line's own row and bin: a return may hold more
      // of a quarantine row now than when the draft was made, and a draft from before the per-row checks may name
      // no source bin
      const to = doc.toLocation ? await InventoryLocation().findById(doc.toLocation).select('fullName locationType isActive status').session(session).lean() : null;
      if (doc.purpose !== 'scrap' && !to) throw ApiError.badRequest(`${doc.transferNumber}: the destination bin no longer exists. Choose another one.`);
      if (to && HELD.includes(to.locationType)) throw ApiError.badRequest(`${doc.transferNumber}: goods cannot be moved into a ${to.locationType.replace(/_/g, ' ')} bin (${to.fullName}) with a stock transfer.`);
      // A bin switched off after the draft was saved takes nothing either
      assertBinOpen(to, doc.transferNumber);
      const sources = await InventoryStock().find({ _id: { $in: doc.items.map((l) => l.inventoryStock) } }).session(session).lean();
      const sourceOf = new Map(sources.map((r) => [String(r._id), r]));
      const bins = await binsOf(sources, session);
      // Per stock row over ALL the lines (two lines of one quarantine row each within the free part passed together)
      const totals = totalsPerRow(doc.items.filter((l) => sourceOf.has(String(l.inventoryStock))).map((l) => ({ row: sourceOf.get(String(l.inventoryStock)), qty: l.quantity })));
      const outOfUsable = [];
      for (const { row: source, qty: total, lines: count } of totals.values()) {
        const rowBin = bins.get(idOf(source.location)) || null;
        assertBinRules(doc.purpose, rowBin, to, source);
        // Same words as the ledger's own refusal (the stock may have moved since the draft)
        const free = round((source.quantity || 0) - (source.reservedQty || 0));
        if (total > free + 1e-9) {
          throw ApiError.badRequest(`Not enough stock of ${source.itemName}: ${free} ${source.unit || ''} available${count > 1 ? ` (${total} asked over ${count} lines of this row)` : ''}.`.replace(/ {2}/g, ' ').replace(/ \./, '.'));
        }
        // eslint-disable-next-line no-await-in-loop
        if (guardsQuarantine(doc.purpose, rowBin)) await assertReleasable(source, total, session, doc.purpose);
        // A scrap takes the goods out of stock; a move between usable bins leaves the item's stock as it is
        if (doc.purpose === 'scrap') outOfUsable.push({ row: source, qty: total });
      }
      // Stock kept for open Job Card MRs is never scrapped (only free stock; held / expired rows are not reservable)
      await stockReservation.assertOutflowKeepsReserved(outOfUsable, { session, documentNo: doc.transferNumber, verb: 'scrapped' });
      for (const [i, line] of doc.items.entries()) {
        const source = sourceOf.get(String(line.inventoryStock));
        // eslint-disable-next-line no-await-in-loop
        const out = await postStockMovement({
          stockId: line.inventoryStock, itemName: line.itemName, qty: -line.quantity, movementType: movement,
          transactionType: doc.purpose === 'scrap' ? 'adjustment' : 'transfer', referenceType: 'StockTransfer', referenceId: doc._id, referenceNumber: doc.transferNumber,
          idempotencyKey: `StockTransfer:${doc._id}:out:line-${i}`, userId, postingDate: doc.transferDate,
          remarks: `${doc.transferNumber}: ${doc.purpose.replace(/_/g, ' ')}${doc.reason ? ` - ${doc.reason}` : ''}`,
        }, session);
        txns.push(out.transaction._id);
        // The line shows the rate the goods moved at (the ledger's), not the draft's: a receipt since the draft
        // may have moved the lot's moving average (ERPNext sets the Stock Entry's basic rate on submit)
        rates[`items.${i}.rate`] = num(out.transaction.rate);
        if (doc.purpose === 'scrap') continue;
        // eslint-disable-next-line no-await-in-loop
        const row = await InventoryStock().findById(line.inventoryStock).session(session).lean();
        // The goods keep their age (Stock Aging): the destination row starts from the source lot's first receipt
        const receivedOn = (source && (source.firstInDate || source.lastInDate || source.createdAt)) || row.firstInDate || row.lastInDate || row.createdAt;
        // eslint-disable-next-line no-await-in-loop
        const inn = await postStockMovement({
          item: row.item || undefined, itemType: row.itemType, itemModel: row.item ? row.itemModel : undefined, itemCode: row.itemCode, itemName: row.itemName,
          specification: row.specification, location: doc.toLocation, locationName: doc.toLocationName, batchNumber: row.batchNumber || undefined, expiryDate: row.expiryDate, retestDate: row.retestDate,
          unit: row.unit, stockUom: row.stockUom || row.unit, qty: line.quantity, rate: num(out.transaction.rate), revalue: true, movementType: movement, transactionType: 'transfer', receivedOn,
          referenceType: 'StockTransfer', referenceId: doc._id, referenceNumber: doc.transferNumber, idempotencyKey: `StockTransfer:${doc._id}:in:line-${i}`, userId, postingDate: doc.transferDate,
          remarks: `${doc.transferNumber}: ${doc.purpose.replace(/_/g, ' ')} into ${doc.toLocationName || 'bin'}`,
        }, session);
        txns.push(inn.transaction._id);
      }
      await StockTransfer().updateOne({ _id: id }, { $set: { inventoryTransactions: txns, ...rates } }, { session });
      return doc;
    });
    logger.info('Stock transfer posted', { id, transferNumber: result.transferNumber, userId });
    return this.getById(id);
  }

  async cancel(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters)');
    await withTransaction(async (session) => {
      const doc = await load(id, session);
      if (doc.transferStatus === 'cancelled') throw ApiError.badRequest(`${doc.transferNumber} is already cancelled.`);
      const claimed = await StockTransfer().updateOne({ _id: id, transferStatus: doc.transferStatus }, { $set: { transferStatus: 'cancelled', docstatus: 2, cancelledAt: new Date(), cancelledBy: userId, cancelReason: text, updatedBy: userId } }, { session });
      if (!claimed.modifiedCount) throw ApiError.conflict(`${doc.transferNumber} changed in the meantime. Reload and try again.`);
      if (doc.transferStatus === 'submitted') {
        // Undoing a release from quarantine takes its goods out of usable stock again: never the stock now kept for
        // open Job Card MRs (bin-to-bin moves net to nothing; a scrap's cancel only brings goods back)
        await stockReservation.assertReversalKeepsReserved({ referenceType: 'StockTransfer', referenceId: doc._id }, { session, documentNo: doc.transferNumber, verb: 'put back into quarantine' });
        // Stock back where it came from (refused when the moved goods were used already)
        await reverseMovement({ referenceType: 'StockTransfer', referenceId: doc._id }, { reason: `${doc.transferNumber} cancelled: ${text}`, userId }, session);
      }
    });
    return this.getById(id);
  }

  /** Stock transfer list status buttons: documents per transferStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(StockTransfer(), 'transferStatus');
  }
}

module.exports = new StockTransferService();
module.exports.returnsHolding = returnsHolding;
module.exports.returnsHoldingMany = returnsHoldingMany;
module.exports.assertReleasable = assertReleasable;
