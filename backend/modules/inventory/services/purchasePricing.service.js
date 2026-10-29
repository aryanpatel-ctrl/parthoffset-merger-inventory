/**
 * Prices and units for a PO made straight from an MR ("Create PO" on the Vendor RFQ list, no RFQ):
 *  - the unit is the item master's purchase-rate unit ("Purchase rate per", e.g. Ream), locked on the PO line;
 *    the MR's quantity still to buy is converted into it through the item's factors (1,750 Sheets = 17.5 Ream)
 *  - the rate starts from the master's purchase rate (editable on the PO)
 *  - the last purchase rate is the newest PO for the same item (not draft, not cancelled), its rate without GST,
 *    expressed per the same locked unit
 * Items without a master keep the MR line's unit and start without a rate.
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { STATUS } = require('../../../core/config/constants');
const uom = require('./uom');
const mrLinks = require('./mrLinks');

const round = (v, d = 6) => Math.round((Number(v) || 0) * 10 ** d) / 10 ** d;
const idOf = (v) => String(v?._id || v || '');
/**
 * The master's purchase rate is free text: the first number in it ("Rs. 85" → 85, "₹1,250.50 / Ream" → 1250.5,
 * "85-90" → 85), never all its digits run together ("Rs. 85" was .85, "85-90" was 8590). null when it holds no number
 * (the PO line then starts without a rate).
 */
const toNumber = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v ?? '').match(/\d[\d,]*(\.\d+)?/);
  const n = m ? Number(m[0].replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? n : null;
};

const MASTER_FIELDS = 'stockUom purchaseUoms unitSymbol gsm sizeLength sizeWidth unitPerPacking purchaseRate purchaseRateUom purchaseRateType';

/** The unit the master's purchase rate is for: purchaseRateUom, else an older "rate type" text naming a unit it knows, else the stock unit */
const purchaseUnitOf = (master, itemModel) => {
  const stock = uom.stockUomOf(master, itemModel);
  const candidates = [master?.purchaseRateUom, itemModel === 'Paper' ? master?.purchaseRateType : null]
    .map((u) => uom.normalizeUom(String(u || '').replace(/^\s*(per|\/)\s*/i, '').trim()))
    .filter(Boolean);
  const known = candidates.find((u) => uom.factorFor(master, itemModel, u, stock) > 0);
  return known || stock;
};

const mastersOf = async (lines) => {
  const byModel = new Map();
  lines.forEach((l) => {
    const model = l.itemModel || (l.itemType === 'paper' ? 'Paper' : l.itemType === 'ink' ? 'InkAndChemical' : null);
    if (!l.item || !model || !mongoose.modelNames().includes(model)) return;
    if (!byModel.has(model)) byModel.set(model, new Set());
    byModel.get(model).add(idOf(l.item));
  });
  const masters = new Map();
  for (const [model, ids] of byModel) {
    // eslint-disable-next-line no-await-in-loop
    (await mongoose.model(model).find({ _id: { $in: [...ids] } }).select(MASTER_FIELDS).lean()).forEach((m) => masters.set(`${model}:${idOf(m._id)}`, { model, master: m }));
  }
  return masters;
};

/**
 * Newest PO line per item (master id, else type + name), as { rate, unit, conversionFactor, poNumber, supplierName, date }
 * @param {Array} lines - { item, itemType, itemName }
 */
const lastPurchasesOf = async (lines) => {
  const ids = [...new Set(lines.map((l) => idOf(l.item)).filter(Boolean))];
  const names = lines.filter((l) => !l.item).map((l) => l.itemName).filter(Boolean);
  if (!ids.length && !names.length) return new Map();
  const or = [];
  if (ids.length) or.push({ 'items.item': { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } });
  if (names.length) or.push({ 'items.itemName': { $in: names } });
  const pos = await mongoose.model('PurchaseOrder').find({
    status: { $ne: STATUS.DELETED },
    poStatus: { $nin: ['draft', 'cancelled'] },
    $or: or,
  }).select('poNumber createdAt orderDate supplier items.item items.itemType items.itemName items.rate items.gstPercent items.unit items.conversionFactor')
    .populate('supplier', 'supplierName').sort({ createdAt: -1 }).limit(200).lean();
  const found = new Map();
  lines.forEach((l) => {
    const key = idOf(l.item) || `${l.itemType}|${String(l.itemName || '').trim().toLowerCase()}`;
    if (found.has(key)) return;
    for (const po of pos) {
      const hit = (po.items || []).find((pl) => (l.item ? idOf(pl.item) === idOf(l.item) : mrLinks.sameItem(pl, l)) && Number(pl.rate) > 0);
      if (hit) {
        found.set(key, {
          rate: Number(hit.rate), unit: hit.unit, conversionFactor: Number(hit.conversionFactor) || 1,
          poNumber: po.poNumber, poId: po._id, supplierId: po.supplier?._id || null, supplierName: po.supplier?.supplierName || '',
          gstPercent: hit.gstPercent, date: po.orderDate || po.createdAt,
        });
        break;
      }
    }
  });
  return found;
};

/** A rate per one unit (factor fromFactor to stock) expressed per another unit (factor toFactor) */
const ratePer = (rate, fromFactor, toFactor) => round((Number(rate) || 0) / (Number(fromFactor) || 1) * (Number(toFactor) || 1), 4);

/**
 * PO lines for what an MR still has to buy (its plan's "To RFQ" per line), priced and in the locked purchase unit.
 * @returns {Promise<{ mr, lines: Array }>}
 */
const prefillFromMr = async (mrId, { itemType } = {}) => {
  const MaterialRequisition = mongoose.model('MaterialRequisition');
  const mr = await MaterialRequisition.findOne({ _id: mrId, status: { $ne: STATUS.DELETED } })
    .populate({ path: 'jobCard', select: 'jobCardNo', populate: { path: 'jobCardNo', select: 'jobCardNo' } }).lean();
  if (!mr) throw ApiError.notFound('Material Requisition not found');
  if (!mr.approvedAt || !['approved', 'partially_fulfilled'].includes(mr.mrStatus)) {
    throw ApiError.badRequest(`${mr.requisitionNo} is ${String(mr.mrStatus).replace(/_/g, ' ')}; only an approved MR can be ordered.`);
  }
  const plan = await require('./mrPlanning.service').getRfqPlan(mr);
  // Direct PO per item type too (one supplier rarely sells every type): ?itemType= keeps that type's lines
  const typeOf = require('./rfqItemType').typeOf;
  const wanted = (plan?.items || []).filter((p) => Number(p.toRfq) > 0 && (!itemType || typeOf(p) === typeOf({ itemType })));
  const masters = await mastersOf(wanted);
  const lastBy = await lastPurchasesOf(wanted);

  const lines = wanted.map((p) => {
    const mrLine = mr.items[p.index] || p;
    const ref = masters.get(`${p.itemModel || (p.itemType === 'paper' ? 'Paper' : p.itemType === 'ink' ? 'InkAndChemical' : '')}:${idOf(p.item)}`);
    const mrFactor = Number(mrLine.conversionFactor) || 1;
    let unit = mrLine.unit;
    let factor = mrFactor;
    let rate = null;
    let stockUom = mrLine.stockUom || mrLine.unit;
    if (ref) {
      stockUom = uom.stockUomOf(ref.master, ref.model);
      unit = purchaseUnitOf(ref.master, ref.model);
      factor = uom.factorFor(ref.master, ref.model, unit, stockUom) || 1;
      rate = toNumber(ref.master.purchaseRate);
    }
    const quantity = round(Number(p.toRfq) * mrFactor / factor, 4);
    const last = lastBy.get(idOf(p.item) || `${p.itemType}|${String(p.itemName || '').trim().toLowerCase()}`);
    return {
      mrItemIndex: p.index,
      mrItemId: mrLine._id,
      item: p.item ? idOf(p.item) : null,
      itemModel: ref?.model || mrLine.itemModel || undefined,
      itemType: p.itemType,
      itemName: p.itemName,
      itemCode: mrLine.itemCode || '',
      specification: mrLine.specification || '',
      hsnCode: mrLine.hsnCode || '',
      // Locked: the master's purchase-rate unit (an item without a master keeps the MR line's unit)
      unit,
      unitLocked: true,
      conversionFactor: factor,
      stockUom,
      quantity,
      mrQty: Number(p.toRfq),
      mrUnit: mrLine.unit,
      rate,
      rateFrom: rate != null ? 'master' : null,
      lastPurchase: last ? {
        rate: ratePer(last.rate, last.conversionFactor, factor),
        unit,
        poNumber: last.poNumber,
        poId: last.poId,
        supplierId: last.supplierId,
        supplierName: last.supplierName,
        gstPercent: last.gstPercent,
        date: last.date,
      } : null,
    };
  });
  return {
    mr: {
      _id: mr._id,
      requisitionNo: mr.requisitionNo,
      jobCard: mr.jobCard ? { _id: mr.jobCard._id, jobCardNo: mr.jobCard.jobCardNo?.jobCardNo || null } : null,
      isReorder: !!mr.isReorder,
      requiredDate: mr.requiredDate,
    },
    lines,
  };
};

module.exports = { purchaseUnitOf, lastPurchasesOf, prefillFromMr, ratePer, toNumber };
