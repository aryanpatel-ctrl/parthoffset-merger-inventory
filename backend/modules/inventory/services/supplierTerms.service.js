/**
 * Supplier terms (F5): item–supplier MOQ / pack size (#14), rate contracts (#27), vendor rating (#23).
 */
const mongoose = require('mongoose');
const createNumbered = require('../../../core/utils/createNumbered');
const ApiError = require('../../../core/utils/ApiError');
const { expectedVersionOf, assertVersion } = require('../../../core/utils/docVersion');

const ItemSupplier = () => mongoose.model('ItemSupplier');
const RateContract = () => mongoose.model('RateContract');
const PurchaseOrder = () => mongoose.model('PurchaseOrder');
const { idOf, escapeRegex } = require('./shared');
const norm = (v) => String(v || '').trim().toLowerCase();
const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const sameItem = (a, b) => (a.item && b.item ? idOf(a.item) === idOf(b.item) : (a.itemType || 'other') === (b.itemType || 'other') && norm(a.itemName) === norm(b.itemName));
const endOfDay = (d) => new Date(`${new Date(d).toISOString().slice(0, 10)}T23:59:59.999+05:30`);

/**
 * The factor of another unit of a line's item to its stock unit (the line's own factor for the line's unit). A unit
 * with no known conversion for the item is refused (resolveLineFactors). The line's own factor must be resolved first.
 */
const factorOfUnit = async (line, unit) => {
  const { sameUom, resolveLineFactors } = require('./uom');
  if (sameUom(line.unit, unit)) return Number(line.conversionFactor) || 1;
  const probe = [{ ...line, unit, conversionFactor: undefined }];
  await resolveLineFactors(probe);
  return Number(probe[0].conversionFactor) || 1;
};

/** A line quantity expressed in another unit of the same item (through the item's stock unit) */
const qtyInUnit = async (line, qty, unit) => {
  const { sameUom } = require('./uom');
  if (sameUom(line.unit, unit)) return qty;
  return round6((qty * (Number(line.conversionFactor) || 1)) / await factorOfUnit(line, unit));
};

// What a PO line needs for its quantity to be counted in a contract line's unit
const CONTRACT_LINE_FIELDS = 'items.rateContract items.rateContractLineId items.quantity items.shortClosedQty items.item items.itemModel items.itemType items.itemName items.unit items.conversionFactor items.stockUom';
/**
 * What a saved PO line holds on a contract line, in the CONTRACT line's unit (the PO line may be in another unit of
 * the item: 10 Ream of 50 Kg = 500 Kg on a contract in Kg). A line saved before units were converted here that has no
 * known conversion counts as it is (as it did then).
 */
const heldOnContractLine = async (line, contractLine) => {
  const qty = (Number(line.quantity) || 0) - (Number(line.shortClosedQty) || 0);
  if (!contractLine) return qty;
  return qtyInUnit(line, qty, contractLine.unit).catch(() => qty);
};

class SupplierTermsService {
  // ---------------------------------------------------------------- item–supplier terms (#14)
  async listItemTerms(query = {}) {
    const filter = { status: 1 };
    if (query.supplier) filter.supplier = query.supplier;
    if (query.search) filter.itemName = new RegExp(escapeRegex(String(query.search)), 'i');
    return ItemSupplier().find(filter).populate('supplier', 'supplierName').sort({ updatedAt: -1 }).limit(Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 200))).lean();
  }

  async saveItemTerms(data, userId, id = null) {
    if (Number(data.packSize) > 0 && Number(data.moq) > 0 && Math.abs(Number(data.moq) / Number(data.packSize) - Math.round(Number(data.moq) / Number(data.packSize))) > 1e-9) {
      throw ApiError.badRequest(`The minimum order (${data.moq}) must be a whole number of packs of ${data.packSize}`);
    }
    const set = { ...data, itemName: String(data.itemName || '').trim(), updatedBy: userId };
    if (id) {
      const doc = await ItemSupplier().findOne({ _id: id, status: 1 });
      if (!doc) throw ApiError.notFound('Item terms not found');
      assertVersion(doc, expectedVersionOf(data), doc.itemName);
      const { __v, ...rest } = set;
      doc.set(rest);
      doc.increment();
      await doc.save();
      return doc.toObject();
    }
    const [doc] = await ItemSupplier().create([{ ...set, createdBy: userId }]);
    return doc.toObject();
  }

  async removeItemTerms(id, userId) {
    await ItemSupplier().updateOne({ _id: id, status: 1 }, { $set: { status: 2, updatedBy: userId } });
    return { deleted: true };
  }

  /**
   * PO lines for a supplier checked against its item terms: at least the MOQ, a whole number of packs. The
   * message names the nearest allowed quantity.
   */
  async assertLineTerms(supplierId, items = []) {
    if (!supplierId || !items.length) return;
    const terms = await ItemSupplier().find({ supplier: supplierId, status: 1 }).lean();
    if (!terms.length) return;
    for (const line of items) {
      const t = terms.find((x) => sameItem(x, line));
      if (!t || !(Number(line.quantity) > 0)) continue;
      // eslint-disable-next-line no-await-in-loop
      const qty = await qtyInUnit(line, Number(line.quantity), t.uom);
      if (t.moq > 0 && qty + 1e-9 < t.moq) {
        throw ApiError.badRequest(`"${line.itemName}": this supplier's minimum order is ${t.moq} ${t.uom} (ordered ${qty} ${t.uom}).`);
      }
      if (t.packSize > 0) {
        const packs = qty / t.packSize;
        if (Math.abs(packs - Math.round(packs)) > 1e-6) {
          const up = Math.ceil(packs) * t.packSize;
          throw ApiError.badRequest(`"${line.itemName}": this supplier sells in packs of ${t.packSize} ${t.uom}; order ${Math.floor(packs) * t.packSize || t.packSize} or ${up} ${t.uom} (ordered ${qty}).`);
        }
      }
    }
  }

  // ---------------------------------------------------------------- rate contracts (#27)
  /** Quantity released per contract line, in the contract line's unit: from live PO lines that draw on it */
  async releasedOf(contract) {
    const pos = await PurchaseOrder().find({ 'items.rateContract': contract._id, status: { $ne: 2 }, poStatus: { $ne: 'cancelled' } }).select(`poNumber ${CONTRACT_LINE_FIELDS}`).lean();
    const lineOf = new Map((contract.items || []).map((cl) => [idOf(cl._id), cl]));
    const released = new Map();
    for (const po of pos) {
      for (const l of po.items || []) {
        if (idOf(l.rateContract) !== idOf(contract._id)) continue;
        const key = idOf(l.rateContractLineId);
        // eslint-disable-next-line no-await-in-loop
        released.set(key, round6((released.get(key) || 0) + await heldOnContractLine(l, lineOf.get(key))));
      }
    }
    return released;
  }

  async withReleased(contract) {
    const released = await this.releasedOf(contract);
    return { ...contract, items: (contract.items || []).map((l) => ({ ...l, releasedQty: released.get(idOf(l._id)) || 0, balanceQty: l.maxQty > 0 ? Math.max(0, round6(l.maxQty - (released.get(idOf(l._id)) || 0))) : null })) };
  }

  async listContracts(query = {}) {
    const filter = { status: 1 };
    if (query.supplier) filter.supplier = query.supplier;
    if (query.contractStatus) filter.contractStatus = query.contractStatus;
    const docs = await RateContract().find(filter).populate('supplier', 'supplierName').sort({ createdAt: -1 }).limit(Number(query.limit) || 100).lean();
    return Promise.all(docs.map((d) => this.withReleased(d)));
  }

  async getContract(id) {
    const doc = await RateContract().findOne({ _id: id, status: 1 }).populate('supplier', 'supplierName').lean();
    if (!doc) throw ApiError.notFound('Rate contract not found');
    return this.withReleased(doc);
  }

  async saveContract(data, userId, id = null) {
    if (new Date(data.validTo) < new Date(data.validFrom)) throw ApiError.badRequest('The contract must end on or after its start date');
    await require('./gstSettings').assertGstRates(data.items || [], 'Contract line');
    if (id) {
      const doc = await RateContract().findOne({ _id: id, status: 1 });
      if (!doc) throw ApiError.notFound('Rate contract not found');
      if (doc.contractStatus !== 'draft') throw ApiError.badRequest(`${doc.contractNumber} is ${doc.contractStatus}; only a draft can be edited (close it and make a new one).`);
      assertVersion(doc, expectedVersionOf(data), doc.contractNumber);
      const { __v, ...rest } = data;
      doc.set({ ...rest, updatedBy: userId });
      doc.increment();
      await doc.save();
      return this.getContract(id);
    }
    const doc = await createNumbered(RateContract(), 'contractNumber', (s) => RateContract().generateNumber(s), { ...data, createdBy: userId, updatedBy: userId });
    return this.getContract(doc._id);
  }

  async activateContract(id, userId) {
    const r = await RateContract().updateOne({ _id: id, status: 1, contractStatus: 'draft' }, { $set: { contractStatus: 'active', docstatus: 1, activatedAt: new Date(), activatedBy: userId, updatedBy: userId } });
    if (!r.modifiedCount) throw ApiError.badRequest('Only a draft contract can be activated');
    return this.getContract(id);
  }

  async closeContract(id, reason, userId) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for closing (at least 5 characters)');
    const r = await RateContract().updateOne({ _id: id, status: 1, contractStatus: { $in: ['draft', 'active'] } }, { $set: { contractStatus: 'closed', docstatus: 2, closedAt: new Date(), closeReason: text, updatedBy: userId } });
    if (!r.modifiedCount) throw ApiError.badRequest('This contract is already closed or cancelled');
    return this.getContract(id);
  }

  /**
   * PO lines that name a contract line (rateContract + rateContractLineId) take its rate and GST; the contract
   * must be active, for this supplier, valid on the PO date, the same item, and have the quantity left.
   * The contract's rate and limit are per the contract line's unit: a PO line in another unit of the item gets the
   * rate per its own unit and is counted against the limit in the contract's unit, through the item's stock unit
   * (₹80 per Kg on a line in Ream of 50 Kg = ₹4,000 per Ream); a unit with no known conversion is refused.
   * The lines' own factors must be resolved first (uom.resolveLineFactors), else a line would count at factor 1.
   * Mutates the lines (rate / gstPercent set from the contract).
   */
  async applyContracts(supplierId, items = [], { excludePoId = null, onDate = new Date() } = {}) {
    const { sameUom } = require('./uom');
    const { ratePer } = require('./purchasePricing.service');
    for (const line of items) {
      if (!line.rateContract) continue;
      // eslint-disable-next-line no-await-in-loop
      const c = await RateContract().findOne({ _id: line.rateContract, status: 1 }).lean();
      if (!c) throw ApiError.badRequest('A line names a rate contract that does not exist');
      if (c.contractStatus !== 'active') throw ApiError.badRequest(`${c.contractNumber} is ${c.contractStatus}; only an active contract can be ordered on`);
      if (idOf(c.supplier) !== idOf(supplierId)) throw ApiError.badRequest(`${c.contractNumber} is with another supplier`);
      if (new Date(onDate) < new Date(c.validFrom) || new Date(onDate) > endOfDay(c.validTo)) {
        throw ApiError.badRequest(`${c.contractNumber} is valid ${new Date(c.validFrom).toLocaleDateString('en-IN')} – ${new Date(c.validTo).toLocaleDateString('en-IN')}; it cannot be used today`);
      }
      const cl = (c.items || []).find((x) => idOf(x._id) === idOf(line.rateContractLineId)) || (c.items || []).find((x) => sameItem(x, line));
      if (!cl || !sameItem(cl, line)) throw ApiError.badRequest(`"${line.itemName}" is not on ${c.contractNumber}`);
      // The contract unit's factor to the item's stock unit (the line's own when it is in that unit)
      let contractFactor;
      try {
        // eslint-disable-next-line no-await-in-loop
        contractFactor = await factorOfUnit(line, cl.unit);
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        throw ApiError.badRequest(`"${line.itemName}": ${c.contractNumber} is priced per ${cl.unit}, and there is no known conversion from ${cl.unit} to ${line.unit} for this item. Order it in ${cl.unit}, or add ${line.unit} as a purchase unit on the item master.`);
      }
      const lineFactor = Number(line.conversionFactor) || 1;
      line.rateContractLineId = cl._id;
      line.rate = sameUom(line.unit, cl.unit) ? cl.rate : ratePer(cl.rate, contractFactor, lineFactor);
      line.gstPercent = cl.gstPercent;
      if (cl.maxQty > 0) {
        // eslint-disable-next-line no-await-in-loop
        const released = (await this.releasedOf(c)).get(idOf(cl._id)) || 0;
        // This PO's saved lines on the contract line (they are in `released` already), in the contract's unit
        let own = 0;
        if (excludePoId) {
          // eslint-disable-next-line no-await-in-loop
          const saved = ((await PurchaseOrder().findById(excludePoId).select(CONTRACT_LINE_FIELDS).lean())?.items || []).filter((l) => idOf(l.rateContractLineId) === idOf(cl._id));
          // eslint-disable-next-line no-await-in-loop
          for (const l of saved) own += await heldOnContractLine(l, cl);
        }
        const qty = sameUom(line.unit, cl.unit) ? Number(line.quantity) || 0 : round6(((Number(line.quantity) || 0) * lineFactor) / contractFactor);
        const left = round6(cl.maxQty - released + own);
        if (qty > left + 1e-9) throw ApiError.badRequest(`"${line.itemName}": ${c.contractNumber} has ${Math.max(0, left)} ${cl.unit} left of ${cl.maxQty}`);
      }
    }
  }

  // ---------------------------------------------------------------- vendor rating (#23)
  /**
   * Derived score per supplier from what really happened (never stored):
   *   on time  = share of posted GRNs received by the PO's expected delivery date (end of day)
   *   quality  = accepted ÷ received over those GRNs
   *   price    = for awarded RFQ lines, 1 − average premium of the awarded rate over the lowest quoted rate
   *   score    = 40% on time + 40% quality + 20% price  (0–100)
   */
  async rating(supplierIds = []) {
    const ids = supplierIds.map((s) => new mongoose.Types.ObjectId(String(s)));
    const GRN = mongoose.model('GRN');
    const grns = await GRN.find({ supplier: { $in: ids }, status: { $ne: 2 }, grnStatus: 'posted' }).select('supplier receiptDate purchaseOrder items.receivedQty items.acceptedQty').lean();
    const poIds = [...new Set(grns.map((g) => idOf(g.purchaseOrder)))];
    const pos = await PurchaseOrder().find({ _id: { $in: poIds } }).select('expectedDeliveryDate').lean();
    const due = new Map(pos.map((p) => [idOf(p._id), p.expectedDeliveryDate]));
    const out = new Map(ids.map((id) => [String(id), { deliveries: 0, onTime: 0, received: 0, accepted: 0, priceLines: 0, premium: 0 }]));
    grns.forEach((g) => {
      const s = out.get(idOf(g.supplier)); if (!s) return;
      s.deliveries += 1;
      const d = due.get(idOf(g.purchaseOrder));
      if (!d || new Date(g.receiptDate) <= endOfDay(d)) s.onTime += 1;
      (g.items || []).forEach((l) => { s.received += Number(l.receivedQty) || 0; s.accepted += Number(l.acceptedQty) || 0; });
    });
    const VendorRFQ = mongoose.model('VendorRFQ'); const VendorQuote = mongoose.model('VendorQuote');
    const rfqs = await VendorRFQ.find({ 'awards.supplier': { $in: ids }, status: { $ne: 2 } }).select('awards').lean();
    for (const rfq of rfqs) {
      // eslint-disable-next-line no-await-in-loop
      const quotes = await VendorQuote.find({ vendorRFQ: rfq._id, status: { $ne: 2 } }).select('items.rfqItemIndex items.rate items.isAvailable').lean();
      (rfq.awards || []).forEach((a) => {
        const s = out.get(idOf(a.supplier)); if (!s || !(a.rate > 0)) return;
        const rates = quotes.flatMap((q) => (q.items || []).filter((i, pos) => (Number.isInteger(i.rfqItemIndex) ? i.rfqItemIndex : pos) === a.rfqItemIndex && i.isAvailable !== false && i.rate > 0).map((i) => i.rate));
        if (!rates.length) return;
        const low = Math.min(...rates);
        s.priceLines += 1; s.premium += (a.rate - low) / low;
      });
    }
    const result = {};
    out.forEach((s, id) => {
      const onTimePct = s.deliveries ? Math.round((s.onTime / s.deliveries) * 1000) / 10 : null;
      const qualityPct = s.received ? Math.round((s.accepted / s.received) * 1000) / 10 : null;
      const pricePct = s.priceLines ? Math.max(0, Math.round((1 - s.premium / s.priceLines) * 1000) / 10) : null;
      const parts = [[onTimePct, 0.4], [qualityPct, 0.4], [pricePct, 0.2]].filter(([v]) => v !== null);
      const weight = parts.reduce((t, [, w]) => t + w, 0);
      result[id] = { deliveries: s.deliveries, onTimePct, qualityPct, pricePct, score: weight ? Math.round((parts.reduce((t, [v, w]) => t + v * w, 0) / weight) * 10) / 10 : null };
    });
    return result;
  }
}

module.exports = new SupplierTermsService();
