/**
 * Stock per ITEM (ERPNext "Stock Balance" / SAP MMBE / Odoo Inventory › Stock): one row per item over all its lots
 * and bins, and the item page (where it is, who it is kept for, what is coming in, its movements, its activity).
 *
 * Every figure is worked out from the stock rows and the stock ledger, never stored:
 *   quantity    usable stock (rows outside quarantine / scrap / at-vendor / in-transit bins, not expired)
 *   quarantine  stock in a held bin;  expired  lots past their expiry date (not usable either)
 *   itemTotal   everything the rows hold (quantity + quarantine + expired)
 *   reserved / free   the open Job Card MRs' claims (stockReservation.allocate), the same as Material Issue uses
 *   value       Σ row value (quantity × rate), rate = value ÷ itemTotal
 *   lastMovementAt    the item's newest ledger entry
 * An item is its master (Paper / Ink & chemicals) when the rows are linked, else type + name (stockReservation.keyOf).
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');
const { STATUS } = require('../../../core/config/constants');
const reservation = require('./stockReservation.service');
const { poLabel } = require('./poLabel');
const { num, round, round2, EPS } = require('./shared');

const InventoryStock = () => mongoose.model('InventoryStock');
const InventoryTransaction = () => mongoose.model('InventoryTransaction');

const idOf = (v) => String(v?._id || v || '');
const isObjectId = (v) => /^[0-9a-fA-F]{24}$/.test(String(v || ''));
const todayStart = () => new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
const isExpired = (row) => !!row.expiryDate && new Date(row.expiryDate) < todayStart();

/** The item page's address part for an item: its master id, or "~" + its name */
const refOf = (row) => (row.item ? idOf(row.item) : `~${String(row.itemName || '').trim()}`);

/** Sortable columns of the item list (ListingLayout sends "field" / "-field", a tie-breaker may follow) */
const SORT_FIELDS = {
  itemName: (r) => String(r.itemName || '').toLowerCase(),
  itemType: (r) => r.itemType || '',
  quantity: (r) => r.quantity,
  reservedQty: (r) => r.reserved,
  reserved: (r) => r.reserved,
  availableQty: (r) => r.free,
  free: (r) => r.free,
  itemTotal: (r) => r.itemTotal,
  value: (r) => r.value,
  lastMovementAt: (r) => (r.lastMovementAt ? new Date(r.lastMovementAt).getTime() : 0),
  updatedAt: (r) => (r.lastMovementAt ? new Date(r.lastMovementAt).getTime() : 0),
};

/** Stock status of an item (the same words as the list's status pill) */
const statusOf = (it) => {
  if (it.quantity <= EPS) return it.itemTotal > EPS ? 'not_usable' : 'out_of_stock';
  if (it.minLevel > 0 && it.quantity <= it.minLevel) return 'low_stock';
  if (it.maxLevel > 0 && it.quantity > it.maxLevel) return 'overstocked';
  return 'in_stock';
};

/** Group stock rows into items, with reservations, value and the last movement */
const summarise = async (rows) => {
  const heldIds = new Set((await reservation.heldLocationIds()).map(String));
  const byKey = new Map();
  rows.forEach((r) => {
    const key = reservation.keyOf(r);
    const it = byKey.get(key) || {
      key, item: r.item ? idOf(r.item) : null, itemModel: r.itemModel || null, itemType: r.itemType, itemName: r.itemName,
      itemCode: r.itemCode || '', unit: r.stockUom || r.unit || '', ref: refOf(r),
      quantity: 0, quarantine: 0, expired: 0, itemTotal: 0, value: 0, minLevel: 0, maxLevel: 0, lots: 0, bins: new Set(), stockIds: [],
    };
    const q = num(r.quantity);
    const held = r.location && heldIds.has(idOf(r.location));
    if (held) it.quarantine = round(it.quarantine + q);
    else if (isExpired(r)) it.expired = round(it.expired + q);
    else it.quantity = round(it.quantity + q);
    it.itemTotal = round(it.itemTotal + q);
    it.value = round2(it.value + num(r.value ?? q * num(r.rate)));
    it.minLevel = Math.max(it.minLevel, num(r.minLevel || r.reorderLevel));
    it.maxLevel = Math.max(it.maxLevel, num(r.maxLevel));
    if (q > EPS) { it.lots += 1; if (r.location) it.bins.add(idOf(r.location)); }
    if (!it.itemCode && r.itemCode) it.itemCode = r.itemCode;
    it.stockIds.push(r._id);
    byKey.set(key, it);
  });
  const items = [...byKey.values()];
  if (!items.length) return items;

  const { items: claims } = await reservation.allocate(items.map((it) => it.key));
  // Newest ledger entry per stock row, then per item
  const last = await InventoryTransaction().aggregate([
    { $match: { inventoryStock: { $in: items.flatMap((it) => it.stockIds) } } },
    { $group: { _id: '$inventoryStock', at: { $max: '$createdAt' } } },
  ]);
  const lastOf = new Map(last.map((l) => [idOf(l._id), l.at]));
  return items.map((it) => {
    const c = claims.get(it.key) || { reserved: 0, free: 0, holders: [] };
    const lastMovementAt = it.stockIds.map((id) => lastOf.get(idOf(id))).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
    const out = {
      ...it,
      bins: it.bins.size,
      reserved: round(c.reserved),
      free: round(c.free),
      reservedFor: c.holders,
      rate: it.itemTotal > EPS ? round2(it.value / it.itemTotal) : 0,
      lastMovementAt,
    };
    delete out.stockIds;
    out.status = statusOf(out);
    return out;
  });
};

/** Job Card numbers and MR details of the holders of a reservation */
const describeHolders = async (holders = []) => {
  if (!holders.length) return [];
  const MaterialRequisition = mongoose.model('MaterialRequisition');
  const withJc = mongoose.modelNames().includes('JobCardGenerate') && mongoose.modelNames().includes('JobSheetPreparation');
  let q = MaterialRequisition.find({ _id: { $in: holders.map((h) => h.mrId) } }).select('requisitionNo mrStatus approvedAt jobCard items');
  if (withJc) q = q.populate({ path: 'jobCard', select: 'jobCardNo', populate: { path: 'jobCardNo', select: 'jobCardNo' } });
  const mrs = new Map((await q.lean()).map((m) => [idOf(m._id), m]));
  return holders.map((h) => {
    const mr = mrs.get(idOf(h.mrId)) || {};
    const line = (mr.items || [])[h.lineIndex] || {};
    return {
      mrId: idOf(h.mrId),
      requisitionNo: h.requisitionNo,
      mrStatus: mr.mrStatus || null,
      approvedAt: mr.approvedAt || null,
      jobCardId: mr.jobCard?._id ? idOf(mr.jobCard._id) : null,
      jobCardNo: mr.jobCard?.jobCardNo?.jobCardNo || null,
      lineQty: num(line.quantity),
      issuedQty: num(line.issuedQty),
      unit: line.unit || '',
      reserved: round(h.qty),
    };
  });
};

/** The stock rows of one item (its master, or type + exact name for unlinked rows) */
const rowsOfItem = async (itemType, ref) => {
  const base = { status: { $ne: STATUS.DELETED } };
  if (isObjectId(ref)) return InventoryStock().find({ ...base, item: ref }).populate('location', 'locationCode fullName warehouse locationType').lean();
  const name = String(ref || '').replace(/^~/, '').trim();
  if (!name) throw ApiError.badRequest('Which item? Give its master id or its name.');
  return InventoryStock().find({ ...base, item: null, itemType, itemName: { $regex: new RegExp(`^${escapeRegex(name)}$`, 'i') } })
    .populate('location', 'locationCode fullName warehouse locationType').lean();
};

/** Does a document line concern this item? (the master, else type + name) */
const sameItem = (line, item) => {
  if (item.item && line.item) return idOf(line.item) === item.item;
  const t = (v) => (String(v || '').toLowerCase() === 'chemical' ? 'ink' : String(v || '').toLowerCase());
  return t(line.itemType) === t(item.itemType) && String(line.itemName || '').trim().toLowerCase() === String(item.itemName || '').trim().toLowerCase();
};
// Documents holding a line of the item: by its master, or by name (older lines were saved without the master)
const lineFilter = (item) => {
  const byName = { 'items.itemName': { $regex: new RegExp(`^${escapeRegex(String(item.itemName || '').trim())}$`, 'i') } };
  return item.item ? { $or: [{ 'items.item': new mongoose.Types.ObjectId(item.item) }, byName] } : byName;
};

/** What is on its way for the item: open PO lines, GRNs not posted yet, open RFQs */
const comingIn = async (item) => {
  const PurchaseOrder = mongoose.model('PurchaseOrder');
  const GRN = mongoose.model('GRN');
  const VendorRFQ = mongoose.model('VendorRFQ');
  const [pos, grns, rfqs] = await Promise.all([
    PurchaseOrder.find({ status: { $ne: STATUS.DELETED }, poStatus: { $in: ['approved', 'sent_to_vendor', 'acknowledged', 'partially_received'] }, ...lineFilter(item) })
      .select('poNumber poStatus expectedDeliveryDate confirmedDeliveryDate supplier items').populate('supplier', 'supplierName').lean(),
    GRN.find({ status: { $ne: STATUS.DELETED }, grnStatus: { $in: ['draft', 'pending_qc', 'qc_passed', 'qc_failed'] }, ...lineFilter(item) })
      .select('grnNumber grnStatus receiptDate supplier purchaseOrder items').populate('supplier', 'supplierName').lean(),
    VendorRFQ.find({ status: { $ne: STATUS.DELETED }, rfqStatus: { $in: ['draft', 'sent', 'partially_received', 'all_received', 'closed'] }, ...lineFilter(item) })
      .select('rfqNumber rfqStatus validUntil items').lean(),
  ]);
  const toStock = (q, line) => round(num(q) * (num(line.conversionFactor) || 1));
  // Goods already at the store on a GRN that is not posted yet are no longer "to arrive" on their PO line
  const atStore = new Map();
  grns.forEach((g) => (g.items || []).filter((l) => sameItem(l, item)).forEach((l) => {
    const k = `${idOf(g.purchaseOrder)}:${idOf(l.poItemId)}`;
    atStore.set(k, round((atStore.get(k) || 0) + toStock(l.receivedQty, l)));
  }));
  return {
    purchaseOrders: pos.flatMap((po) => (po.items || []).filter((l) => sameItem(l, item)).map((l) => {
      const open = toStock(Math.max(0, num(l.quantity) - num(l.receivedQty) - num(l.shortClosedQty)), l);
      const inGrn = Math.min(open, atStore.get(`${idOf(po._id)}:${idOf(l._id)}`) || 0);
      return {
        id: idOf(po._id), number: poLabel(po), status: po.poStatus, supplier: po.supplier?.supplierName || '',
        expected: po.confirmedDeliveryDate || po.expectedDeliveryDate || null,
        ordered: toStock(l.quantity, l), received: toStock(l.receivedQty, l), inGrn, pending: round(open - inGrn),
      };
    })).filter((p) => p.pending > EPS || p.inGrn > EPS),
    grns: grns.flatMap((g) => (g.items || []).filter((l) => sameItem(l, item)).map((l) => ({
      id: idOf(g._id), number: g.grnNumber, status: g.grnStatus, supplier: g.supplier?.supplierName || '', date: g.receiptDate,
      received: toStock(l.receivedQty, l), accepted: toStock(l.acceptedQty, l), rejected: toStock(l.rejectedQty, l),
    }))),
    rfqs: rfqs.flatMap((r) => (r.items || []).filter((l) => sameItem(l, item)).map((l) => ({
      id: idOf(r._id), number: r.rfqNumber, status: r.rfqStatus, validUntil: r.validUntil, quantity: toStock(l.quantity, l),
    }))),
  };
};

/** The item's ledger entries, newest first, with the lot / bin each one moved */
/** The item's ledger rows, newest first in ledger order (posting moment, then entry time) */
const movementsOf = async (stockIds, { limit = 200 } = {}) => InventoryTransaction().find({ inventoryStock: { $in: stockIds } })
  .sort({ transactionDate: -1, createdAt: -1, _id: -1 }).limit(limit)
  .populate('transactionBy', 'name userName').populate('location', 'fullName locationCode')
  .lean();

class StockItemsService {
  /**
   * One row per item.
   * query: search, itemType ('ink' covers ink and chemical), zero=hide (items holding nothing anywhere),
   *        low=1 (at or below their minimum), sort, page, limit
   */
  async list(query = {}) {
    const match = { status: 1 };
    if (query.itemType && query.itemType !== 'all') match.itemType = query.itemType === 'ink' ? { $in: ['ink', 'chemical'] } : query.itemType;
    const search = String(query.search || '').trim();
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      match.$or = [{ itemName: rx }, { itemCode: rx }, { specification: rx }];
    }
    const rows = await InventoryStock().find(match)
      .select('item itemModel itemType itemName itemCode unit stockUom location expiryDate quantity rate value minLevel maxLevel reorderLevel')
      .lean();
    let items = await summarise(rows);
    if (query.zero === 'hide') items = items.filter((it) => it.itemTotal > EPS || it.reserved > EPS);
    if (String(query.low) === '1' || query.low === 'true') items = items.filter((it) => it.minLevel > 0 && it.quantity <= it.minLevel + EPS);

    // Sort: the first field asked (default by name), name as tie-breaker
    const first = String(query.sort || 'itemName').split(',')[0];
    const desc = first.startsWith('-');
    const getter = SORT_FIELDS[first.replace(/^-/, '')] || SORT_FIELDS.itemName;
    items.sort((a, b) => {
      const x = getter(a); const y = getter(b);
      const cmp = x < y ? -1 : x > y ? 1 : 0;
      return (desc ? -cmp : cmp) || SORT_FIELDS.itemName(a).localeCompare(SORT_FIELDS.itemName(b));
    });

    const { page, limit, skip } = parsePagination(query);
    const pageItems = items.slice(skip, skip + limit).map((it) => ({ ...it, _id: `${it.itemType}/${encodeURIComponent(it.ref)}` }));
    // Only the shown page's holders need their Job Card numbers
    for (const it of pageItems) it.reservedFor = await describeHolders(it.reservedFor); // eslint-disable-line no-await-in-loop
    return { data: pageItems, pagination: buildPaginationResponse(items.length, page, limit) };
  }

  /** Everything about one item: summary, lots, reservations, what is coming in, movements, activity */
  async detail(itemType, ref) {
    // Express already decoded the address once; an older link may be encoded twice. A name with "%" in it ("50% off")
    // is not an encoding: it is taken as it is (decodeURIComponent would throw)
    const raw = String(ref || '');
    let name = raw;
    try { name = decodeURIComponent(raw); } catch { name = raw; }
    const rows = await rowsOfItem(itemType, name);
    if (!rows.length) throw ApiError.notFound('No stock has ever been recorded for this item.');
    const [summary] = await summarise(rows);
    const heldIds = new Set((await reservation.heldLocationIds()).map(String));
    // Lots in issue order (expiring first, then oldest receipt), each with its share of the reservation
    const decorated = await reservation.decorateRows(rows);
    const lots = decorated
      .map((r) => ({
        _id: idOf(r._id),
        batchNumber: r.batchNumber || '',
        location: r.location ? { _id: idOf(r.location._id), name: r.location.fullName || r.locationName || '', code: r.location.locationCode || '' } : null,
        quantity: num(r.quantity),
        reserved: num(r.reservedQty),
        free: num(r.availableQty),
        rate: num(r.rate),
        value: round2(num(r.value ?? num(r.quantity) * num(r.rate))),
        receivedOn: r.firstInDate || r.createdAt,
        lastIn: r.lastInDate || null,
        lastOut: r.lastOutDate || null,
        expiryDate: r.expiryDate || null,
        retestDate: r.retestDate || null,
        minLevel: num(r.minLevel), maxLevel: num(r.maxLevel),
        state: r.location && heldIds.has(idOf(r.location._id)) ? 'quarantine' : isExpired(r) ? 'expired' : 'usable',
        unit: r.stockUom || r.unit || summary.unit,
      }))
      .sort((a, b) => (b.quantity > EPS) - (a.quantity > EPS) || new Date(a.receivedOn) - new Date(b.receivedOn));

    const [reservedFor, incoming, ledger] = await Promise.all([
      describeHolders(summary.reservedFor),
      comingIn(summary),
      movementsOf(rows.map((r) => r._id)),
    ]);
    const lotOf = new Map(lots.map((l) => [l._id, l]));
    const movements = ledger.map((t) => ({
      _id: idOf(t._id),
      transactionId: t.transactionId,
      // "Date & time" is the posting date (a back-dated movement shows its own date); enteredAt is when it was written
      at: t.transactionDate || t.postingDate || t.createdAt,
      postingDate: t.postingDate || t.transactionDate,
      enteredAt: t.createdAt,
      movementType: t.movementType || null,
      transactionType: t.transactionType,
      quantity: num(t.quantity),
      unit: t.stockUom || t.unit || summary.unit,
      docQty: t.docQty ?? null,
      docUom: t.docUom || null,
      lotBalanceAfter: t.balanceAfter ?? null,
      rate: num(t.valuationRate ?? t.rate),
      // The ledger keeps the value without a sign: it follows the quantity (out = negative)
      value: round2(Math.sign(num(t.quantity) || 1) * Math.abs(num(t.value ?? num(t.quantity) * num(t.valuationRate ?? t.rate)))),
      referenceType: t.referenceType || null,
      referenceId: t.referenceId ? idOf(t.referenceId) : null,
      referenceNumber: t.referenceNumber || '',
      // The bin under the name it had when the movement was posted (stored on the row); the bin master's name now
      // only for rows from before the names were stored
      bin: t.toLocationName || t.fromLocationName || t.location?.fullName || lotOf.get(idOf(t.inventoryStock))?.location?.name || '',
      batchNumber: t.batchNumber || lotOf.get(idOf(t.inventoryStock))?.batchNumber || '',
      by: t.transactionBy?.name || t.transactionBy?.userName || '',
      isCancelled: !!t.isCancelled,
      reversalOf: t.reversalOf ? idOf(t.reversalOf) : null,
      remarks: t.remarks || '',
    }));

    return {
      item: { ...summary, reservedFor: undefined },
      lots,
      reservedFor,
      comingIn: incoming,
      movements,
    };
  }
}

module.exports = new StockItemsService();
module.exports.statusOf = statusOf;
