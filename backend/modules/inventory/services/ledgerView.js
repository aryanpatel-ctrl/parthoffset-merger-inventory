/**
 * The Stock Ledger as people read it (ERPNext Stock Ledger report / Stock Ledger Entry), added to the stored entries:
 *   binBalanceAfter   the item's quantity in that bin after the entry, over all its lots there (ERPNext "Qty After
 *                     Transaction" per item + warehouse); lotBalanceAfter is the stored per-lot figure
 *   signedValue       the value moved, negative when stock went out (the ledger stores it without a sign)
 *   itemRef           the item page address part (<type>/<master id or ~name>)
 *   reversal pair     reversalOf (the entry it undoes) and reversedBy (the entry that undid it), with their numbers
 * and one entry's full page (detail): the above plus the item's total after it, its lot, the unit conversion.
 * Balances are worked out from the ledger itself (each lot's last entry at or before this one), never stored.
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { num, round, round2 } = require('./shared');

const Txn = () => mongoose.model('InventoryTransaction');
const Stock = () => mongoose.model('InventoryStock');
const idOf = (v) => String(v?._id || v || '');

/** The item a stock row belongs to (its master, else type + name) */
const itemKeyOf = (row) => (row?.item ? `id:${idOf(row.item)}` : `name:${row?.itemType}|${String(row?.itemName || '').trim().toLowerCase()}`);
const itemRefOf = (row) => (row ? `${row.itemType}/${encodeURIComponent(row.item ? idOf(row.item) : `~${String(row.itemName || '').trim()}`)}` : null);

/**
 * "Before or at" an entry in ledger order: posting moment (transactionDate), then entry time (createdAt), then _id.
 * A back-dated entry sits at its date, and the stock ledger re-runs the later entries' balances when it is posted
 */
const atOrBefore = (e) => ({
  $or: [
    { transactionDate: { $lt: e.transactionDate } },
    { transactionDate: e.transactionDate, createdAt: { $lt: e.createdAt } },
    { transactionDate: e.transactionDate, createdAt: e.createdAt, _id: { $lte: e._id } },
  ],
});

/** A lot's balance right after `e` (its last entry at or before e); 0 when it had none yet */
const lotBalanceAt = async (stockId, e) => {
  if (idOf(stockId) === idOf(e.inventoryStock)) return num(e.balanceAfter);
  const last = await Txn().findOne({ inventoryStock: stockId, ...atOrBefore(e) }).sort({ transactionDate: -1, createdAt: -1, _id: -1 }).select('balanceAfter').lean();
  return last ? num(last.balanceAfter) : 0;
};

/** Sum of the lots' balances right after `e` */
const sumAt = async (stockIds, e) => round((await Promise.all(stockIds.map((id) => lotBalanceAt(id, e)))).reduce((t, v) => t + v, 0));

/** The lots of the entries' items (live and emptied), grouped by item and by item + bin */
const lotsOf = async (rows) => {
  const ids = [...new Set(rows.filter((r) => r?.item).map((r) => idOf(r.item)))];
  const named = rows.filter((r) => r && !r.item);
  const or = [];
  if (ids.length) or.push({ item: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) } });
  named.forEach((r) => or.push({ item: null, itemType: r.itemType, itemName: r.itemName }));
  if (!or.length) return { byItem: new Map(), byItemBin: new Map() };
  const all = await Stock().find({ $or: or }).select('item itemType itemName location').lean();
  const byItem = new Map();
  const byItemBin = new Map();
  all.forEach((r) => {
    const k = itemKeyOf(r);
    byItem.set(k, [...(byItem.get(k) || []), r._id]);
    const kb = `${k}@${idOf(r.location)}`;
    byItemBin.set(kb, [...(byItemBin.get(kb) || []), r._id]);
  });
  return { byItem, byItemBin };
};

/** Numbers of the entries a page's reversals point to, and of the entries that reversed the page's entries */
const reversalPairs = async (entries) => {
  const reversedIds = entries.filter((e) => e.reversalOf).map((e) => e.reversalOf);
  const [originals, reversers] = await Promise.all([
    reversedIds.length ? Txn().find({ _id: { $in: reversedIds } }).select('transactionId').lean() : [],
    Txn().find({ reversalOf: { $in: entries.map((e) => e._id) } }).select('transactionId reversalOf createdAt').lean(),
  ]);
  return {
    numberOf: new Map(originals.map((o) => [idOf(o._id), o.transactionId])),
    reversedBy: new Map(reversers.map((r) => [idOf(r.reversalOf), { _id: idOf(r._id), transactionId: r.transactionId, at: r.createdAt }])),
  };
};

/**
 * Add the reading figures to a page of ledger entries (lean, inventoryStock populated with item fields or an id)
 * @returns {Promise<Array>} the entries with binBalanceAfter, signedValue, itemRef, reversalOfNumber, reversedBy
 */
const enrich = async (entries) => {
  if (!entries.length) return entries;
  const stockIds = [...new Set(entries.map((e) => idOf(e.inventoryStock)).filter(Boolean))];
  const rows = await Stock().find({ _id: { $in: stockIds } }).select('item itemType itemName location stockUom unit').lean();
  const rowOf = new Map(rows.map((r) => [idOf(r._id), r]));
  const [{ byItemBin }, pairs] = await Promise.all([lotsOf(rows), reversalPairs(entries)]);
  return Promise.all(entries.map(async (e) => {
    const row = rowOf.get(idOf(e.inventoryStock));
    const bin = idOf(e.location) || idOf(row?.location);
    const siblings = row ? (byItemBin.get(`${itemKeyOf(row)}@${bin}`) || [row._id]) : [];
    const qty = num(e.quantity);
    return {
      ...e,
      lotBalanceAfter: e.balanceAfter ?? null,
      binBalanceAfter: row ? await sumAt(siblings, e) : null,
      signedValue: round2(Math.sign(qty || 1) * Math.abs(num(e.value ?? qty * num(e.valuationRate ?? e.rate)))),
      itemRef: itemRefOf(row),
      reversalOfNumber: e.reversalOf ? pairs.numberOf.get(idOf(e.reversalOf)) || null : null,
      reversedBy: pairs.reversedBy.get(idOf(e._id)) || null,
    };
  }));
};

/** One entry's page: everything the list shows, plus the item's total after it, its lot and its document */
const detail = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw ApiError.badRequest('Invalid ledger entry id');
  const e = await Txn().findById(id)
    .populate('transactionBy', 'name userName email')
    .populate('location', 'fullName locationCode locationType')
    .populate('fromLocation', 'fullName locationCode')
    .populate('toLocation', 'fullName locationCode')
    .lean();
  if (!e) throw ApiError.notFound('Ledger entry not found');
  const [enriched] = await enrich([e]);
  const lot = e.inventoryStock
    ? await Stock().findById(e.inventoryStock).select('item itemType itemName itemCode batchNumber location expiryDate quantity stockUom unit').populate('location', 'fullName locationCode').lean()
    : null;
  let itemTotalAfter = null;
  let binBalanceBefore = null;
  if (lot) {
    const { byItem } = await lotsOf([lot]);
    itemTotalAfter = await sumAt(byItem.get(itemKeyOf(lot)) || [lot._id], e);
    binBalanceBefore = round(num(enriched.binBalanceAfter) - num(e.quantity));
  }
  return {
    ...enriched,
    binBalanceBefore,
    itemTotalAfter,
    lot: lot ? { _id: idOf(lot._id), batchNumber: lot.batchNumber || '', bin: lot.location?.fullName || '', quantityNow: num(lot.quantity), expiryDate: lot.expiryDate || null } : null,
    item: lot ? { itemType: lot.itemType, itemName: lot.itemName, itemCode: lot.itemCode || '', unit: lot.stockUom || lot.unit || e.unit || '' } : null,
  };
};

module.exports = { enrich, detail, itemKeyOf, itemRefOf };
