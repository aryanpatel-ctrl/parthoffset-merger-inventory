/**
 * Gate Entry (#29) and unordered deliveries (#34). See models/gateEntry.model.js.
 */
const mongoose = require('mongoose');
const withTransaction = require('../../../core/utils/withTransaction');
const ApiError = require('../../../core/utils/ApiError');
const { expectedVersionOf, assertVersion } = require('../../../core/utils/docVersion');
const { supplierSnapshot } = require('./partySnapshot');
const { showOwnSupplier } = require('./inboundParty');
const { escapeRegex, pageOf } = require('./shared');

const GateEntry = () => mongoose.model('GateEntry');
const PurchaseOrder = () => mongoose.model('PurchaseOrder');
// "Goods can be received against this PO" is one rule, owned by the PO service (also while a revision is prepared)
const poRules = () => require('./purchaseOrder.service');
const HEADER = ['vehicleNumber', 'driverName', 'transporterName', 'lrNumber', 'challanNumber', 'challanDate', 'supplierInvoiceNo', 'supplierInvoiceDate', 'numberOfPackages'];

// A challan quantity above this many times what is still open on the PO line is a typing mistake (over-delivery
// within reason is recorded; the GRN's tolerance decides what is accepted)
const CHALLAN_CAP_FACTOR = 10;

/**
 * Lock the PO for a gate entry inside a transaction, the same lock GRNs take (grnLock): a PO cancel / short close
 * at the same moment writes the same document, so one of them waits or retries and then sees the other (never an
 * open gate entry on a cancelled PO). Native write: no audit entry.
 */
const lockPo = async (poId, session) => {
  if (!poId || !mongoose.isValidObjectId(String(poId))) return;
  await PurchaseOrder().collection.updateOne({ _id: new mongoose.Types.ObjectId(String(poId)) }, { $inc: { grnLock: 1 } }, { session });
};

/** Lines checked against the PO: a line not on it (or no PO at all) makes the entry unordered */
const classify = async (data, session = null) => {
  const po = data.purchaseOrder
    ? await PurchaseOrder().findOne({ _id: data.purchaseOrder, status: { $ne: 2 } })
      .select(`${poRules().RECEIPT_FIELDS} supplier items._id items.itemName items.unit items.quantity items.receivedQty items.shortClosedQty`).session(session).lean()
    : null;
  if (data.purchaseOrder && !po) throw ApiError.badRequest('Purchase order not found');
  if (po && !poRules().isOpenForReceipt(po)) throw ApiError.badRequest(poRules().receiptRefusal(po));
  let unordered = !po;
  const items = (data.items || []).map((l) => {
    const poLine = po && l.poItemId ? po.items.find((p) => String(p._id) === String(l.poItemId)) : null;
    if (!poLine) unordered = true;
    const challanQty = Number(l.challanQty) || 0;
    if (poLine) {
      // Open on the PO line (or the whole line when nothing is open: an extra delivery)
      const open = Math.max(0, (poLine.quantity || 0) - (poLine.receivedQty || 0) - (poLine.shortClosedQty || 0)) || poLine.quantity || 0;
      if (challanQty > CHALLAN_CAP_FACTOR * open + 1e-9) {
        throw ApiError.badRequest(`"${poLine.itemName}": the challan says ${challanQty} ${poLine.unit || ''}, more than ${CHALLAN_CAP_FACTOR} times the ${Math.round(open * 1000) / 1000} ${poLine.unit || ''} still open on ${po.poNumber}. Check the quantity on the challan.`.replace(/ {2,}/g, ' '));
      }
    }
    return { poItemId: poLine ? poLine._id : undefined, itemName: poLine ? poLine.itemName : String(l.itemName || '').trim(), unit: poLine ? poLine.unit : l.unit, challanQty };
  });
  if (!items.length) throw ApiError.badRequest('List what the challan says is on board');
  if (items.some((l) => !l.itemName)) throw ApiError.badRequest('Every challan line needs the item name');
  if (!items.some((l) => l.challanQty > 0)) throw ApiError.badRequest('Nothing on board: every challan quantity is 0. Enter what the challan says was delivered.');
  return { po, items, unordered, supplier: po ? po.supplier : data.supplier };
};

/** The PO's supplier is not the one named for the delivery: refused, never silently re-assigned */
const assertSameSupplier = async (po, supplierId, session = null) => {
  if (!po || !supplierId || String(supplierId) === String(po.supplier)) return;
  const owner = await mongoose.model('Supplier').findById(po.supplier).select('supplierName').session(session).lean();
  throw ApiError.badRequest(`${po.poNumber} is from ${owner?.supplierName || 'another supplier'}, not from the supplier chosen for this delivery. Pick that supplier, or one of this supplier's POs.`);
};

/**
 * The supplier as at the gate when an entry gets (another) known supplier on an edit / link to a PO: its copy, and
 * its name in supplierName unless a challan name was typed. Unchanged while the entry stays with the same supplier.
 */
const supplierAtGate = async (doc, supplier, session = null) => {
  if (!supplier || String(doc.supplier || '') === String(supplier)) return {};
  const copy = supplierSnapshot(await mongoose.model('Supplier').findById(supplier).session(session).lean());
  return { supplierSnapshot: copy, supplierName: String(doc.supplierName || '').trim() || copy.name };
};

class GateEntryService {
  /** The gate entry this user already recorded with this form submission id (double click, retry), else null */
  async findByClientRequest(clientRequestId, userId) {
    if (!clientRequestId || !userId) return null;
    const existing = await GateEntry().findOne({ createdBy: userId, clientRequestId }).select('_id').lean();
    return existing ? this.getById(existing._id) : null;
  }

  async create(data, userId) {
    const clientRequestId = String(data.clientRequestId || '').trim() || undefined;
    // Same form submission again: the entry it recorded, not a second one
    const again = await this.findByClientRequest(clientRequestId, userId);
    if (again) return again;
    let doc;
    try {
      // One transaction that first locks the PO (as GRNs and the PO cancel / short close write it): checked and
      // saved one at a time, and the number is given back when the save fails
      doc = await withTransaction(async (session) => {
        await lockPo(data.purchaseOrder, session);
        const { po, items, unordered, supplier } = await classify(data, session);
        // A delivery named for supplier X cannot take supplier Y's PO (as the edit and link-po refuse it)
        await assertSameSupplier(po, data.supplier, session);
        if (!supplier && !String(data.supplierName || '').trim()) throw ApiError.badRequest('Say who the delivery is from (supplier, or the name on the challan)');
        const typedName = String(data.supplierName || '').trim();
        const copy = supplier ? supplierSnapshot(await mongoose.model('Supplier').findById(supplier).session(session).lean()) : null;
        const [created] = await GateEntry().create([{
          ...Object.fromEntries(HEADER.filter((k) => data[k] !== undefined && data[k] !== '').map((k) => [k, data[k]])),
          gateEntryNumber: await GateEntry().generateNumber(session),
          gateInAt: data.gateInAt || new Date(), driverPhone: data.driverPhone, remarks: data.remarks,
          // The name on the challan when typed, else the supplier's name at the gate (kept with its copy)
          supplier: supplier || undefined, supplierName: typedName || copy?.name || undefined, supplierSnapshot: copy || undefined,
          purchaseOrder: po?._id, items, unordered, clientRequestId,
          createdBy: userId, updatedBy: userId,
        }], { session });
        return created;
      });
    } catch (error) {
      // Two copies of the same submission at the same instant: the unique index lets one in; the other gets it
      if (error && error.code === 11000 && clientRequestId && /clientRequestId/.test(String(error.message))) {
        const first = await this.findByClientRequest(clientRequestId, userId);
        if (first) return first;
      }
      throw error;
    }
    return this.getById(doc._id);
  }

  async update(id, data, userId) {
    return withTransaction((session) => this.updateIn(id, data, userId, session)).then(() => this.getById(id));
  }

  async updateIn(id, data, userId, session) {
    const doc = await GateEntry().findOne({ _id: id, status: 1 }).session(session);
    if (!doc) throw ApiError.notFound('Gate entry not found');
    if (doc.entryStatus !== 'open') throw ApiError.badRequest(`${doc.gateEntryNumber} is ${doc.entryStatus}; it can no longer be changed.`);
    assertVersion(doc, expectedVersionOf(data), doc.gateEntryNumber);
    const merged = { purchaseOrder: data.purchaseOrder !== undefined ? data.purchaseOrder : doc.purchaseOrder, items: data.items || doc.items, supplier: data.supplier || doc.supplier };
    // The PO the entry is (or will be) on is locked, as on create
    await lockPo(merged.purchaseOrder, session);
    const { po, items, unordered, supplier } = await classify(merged, session);
    // The delivery came from the supplier it was recorded for: an edit cannot move it onto another supplier's PO
    // (the same rule as link-po), nor name another supplier on a PO's entry
    if (po && doc.supplier && String(doc.supplier) !== String(po.supplier)) {
      throw ApiError.badRequest(`${po.poNumber} is with another supplier; ${doc.gateEntryNumber} was recorded for a delivery from a different supplier. Pick one of that supplier's POs, or cancel this gate entry and record the delivery again.`);
    }
    if (po && data.supplier && String(data.supplier) !== String(po.supplier)) {
      throw ApiError.badRequest(`${po.poNumber} is with another supplier than the one given for ${doc.gateEntryNumber}.`);
    }
    doc.set({ ...Object.fromEntries(HEADER.filter((k) => data[k] !== undefined).map((k) => [k, data[k]])), purchaseOrder: po?._id, supplier, items, unordered, remarks: data.remarks ?? doc.remarks, ...(await supplierAtGate(doc, supplier, session)), updatedBy: userId });
    doc.increment();
    await doc.save({ session });
  }

  /** #34: link an unordered delivery to a PO (all lines must then be on it) */
  async linkPo(id, { purchaseOrder, items }, userId) {
    await withTransaction(async (session) => {
      const doc = await GateEntry().findOne({ _id: id, status: 1 }).session(session);
      if (!doc) throw ApiError.notFound('Gate entry not found');
      if (doc.entryStatus !== 'open') throw ApiError.badRequest(`${doc.gateEntryNumber} is ${doc.entryStatus}.`);
      // The PO is locked, as on create (a cancel at the same moment cannot leave an open entry on it)
      await lockPo(purchaseOrder, session);
      const { po, items: lines, unordered } = await classify({ purchaseOrder, items: items || doc.items }, session);
      if (unordered) throw ApiError.badRequest(`Some challan lines are not on ${po.poNumber}; map each line to a PO line, or send the delivery back.`);
      if (doc.supplier && String(doc.supplier) !== String(po.supplier)) throw ApiError.badRequest(`${po.poNumber} is with another supplier`);
      doc.set({ purchaseOrder: po._id, supplier: po.supplier, items: lines, unordered: false, ...(await supplierAtGate(doc, po.supplier, session)), updatedBy: userId });
      await doc.save({ session });
    });
    return this.getById(id);
  }

  /** #34: the delivery is refused at the gate (nothing received, nothing in stock) */
  async returnAtGate(id, reason, userId) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for sending the delivery back (at least 5 characters)');
    const r = await GateEntry().updateOne({ _id: id, status: 1, entryStatus: 'open' }, { $set: { entryStatus: 'returned', returnReason: text, returnedAt: new Date(), returnedBy: userId, updatedBy: userId } });
    if (!r.modifiedCount) throw ApiError.badRequest('Only an open gate entry can be sent back');
    return this.getById(id);
  }

  async cancel(id, reason, userId) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters)');
    const r = await GateEntry().updateOne({ _id: id, status: 1, entryStatus: 'open' }, { $set: { entryStatus: 'cancelled', returnReason: text, updatedBy: userId } });
    if (!r.modifiedCount) throw ApiError.badRequest('Only an open gate entry can be cancelled (a received one is cancelled through its GRN)');
    return this.getById(id);
  }

  /**
   * The GRN made from a gate entry takes it (one GRN per gate entry); returns the header fields and the challan
   * quantity per PO line. Refused when the entry is not open, unordered, or for another PO.
   */
  async claimForGrn(gateEntryId, poId, grnId, session) {
    const entry = await GateEntry().findOne({ _id: gateEntryId, status: 1 }).session(session).lean();
    if (!entry) throw ApiError.badRequest('Gate entry not found');
    if (entry.entryStatus !== 'open') throw ApiError.badRequest(`${entry.gateEntryNumber} is ${entry.entryStatus}; a GRN cannot be made from it.`);
    if (entry.unordered) throw ApiError.badRequest(`${entry.gateEntryNumber} is an unordered delivery; link it to a PO first, or send it back.`);
    if (String(entry.purchaseOrder) !== String(poId)) throw ApiError.badRequest(`${entry.gateEntryNumber} is for another purchase order`);
    const r = await GateEntry().updateOne({ _id: entry._id, entryStatus: 'open' }, { $set: { entryStatus: 'received', grn: grnId } }, { session });
    if (!r.modifiedCount) throw ApiError.conflict(`${entry.gateEntryNumber} was received by another GRN at the same time. Reload.`);
    const header = Object.fromEntries(HEADER.filter((k) => entry[k] !== undefined && entry[k] !== null && entry[k] !== '').map((k) => [k, entry[k]]));
    return { header, challanByLine: new Map((entry.items || []).filter((l) => l.poItemId).map((l) => [String(l.poItemId), l.challanQty])) };
  }

  /** A GRN made from the gate entry was deleted / cancelled before posting: the entry is open again */
  async releaseFromGrn(grnId, session = null) {
    await GateEntry().updateOne({ grn: grnId, entryStatus: 'received' }, { $set: { entryStatus: 'open' }, $unset: { grn: '' } }, { session });
  }

  async getById(id) {
    const doc = await GateEntry().findOne({ _id: id, status: { $ne: 2 } }).populate('supplier', 'supplierName').populate('purchaseOrder', 'poNumber poStatus').populate('grn', 'grnNumber grnStatus').lean();
    if (!doc) throw ApiError.notFound('Gate entry not found');
    // The supplier as at the gate (its copy), not the master as it is now
    return showOwnSupplier(doc);
  }

  async getAll(query = {}) {
    const { page = 1, limit = 20, entryStatus, search, unordered } = query;
    // Not deleted (as the list's counts); ?entryStatus=open or a list (received,returned) from the status buttons
    const filter = { status: { $ne: 2 } };
    const wanted = require('./listCounts').statusParam(entryStatus);
    if (wanted) filter.entryStatus = wanted;
    if (unordered !== undefined && unordered !== '') filter.unordered = String(unordered) === 'true';
    // The text as typed (a "(" or "+" is searched for, never run as a pattern)
    if (search) { const rx = new RegExp(escapeRegex(String(search)), 'i'); filter.$or = [{ gateEntryNumber: rx }, { vehicleNumber: rx }, { challanNumber: rx }]; }
    const { page: pageNo, limit: size, skip } = pageOf(page, limit);
    const [data, total] = await Promise.all([
      GateEntry().find(filter).sort({ gateInAt: -1 }).skip(skip).limit(size).populate('supplier', 'supplierName').populate('purchaseOrder', 'poNumber').populate('grn', 'grnNumber').lean(),
      GateEntry().countDocuments(filter),
    ]);
    return { data: data.map((d) => showOwnSupplier(d)), pagination: { total, page: pageNo, limit: size, pages: Math.ceil(total / size) } };
  }

  /** Gate entry list status buttons: documents per entryStatus (one $group; soft-deleted ones never) */
  async counts() {
    return require('./listCounts').statusCounts(GateEntry(), 'entryStatus');
  }
}

module.exports = new GateEntryService();
