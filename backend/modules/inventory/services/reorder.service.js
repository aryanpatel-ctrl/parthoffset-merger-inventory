/**
 * Reorder levels and Stock › Low stock (ERPNext "auto reorder", user decision 2026-10-26, WITHOUT the automatic
 * submit: the owner's approval of the MR stays).
 *
 *   rules     one ItemReorderRule per item (master, else type + name), in the item's stock unit
 *   low       the rules whose projected stock (projectedStock.service) is at or below the reorder level, each with
 *             what to buy (suggestedQty) and the documents behind every figure
 *   createMr  ONE draft advance-purchase MR for the ticked items, made through the normal MR create (its validator and
 *             every rule of materialRequisition.service), purpose "Reorder level"; the buyer checks it and submits it
 *
 * The suggestion (ERPNext reorder rule, as the owner gave it): the reorder quantity; when the projected stock plus
 * that quantity would still be at or below the level, the shortfall to the level (level − projected) is added. Whole
 * units (Sheets, Nos, Ream, ...) are rounded up.
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const { STATUS } = require('../../../core/config/constants');
const ItemReorderRule = require('../models/itemReorderRule.model');
const { ruleKeyOf } = ItemReorderRule;
const projectedStock = require('./projectedStock.service');
const uom = require('./uom');
const { round, idOf, num } = require('./shared');

const ITEM_TYPES = ['paper', 'ink', 'films', 'packing', 'other'];
const MODEL_OF = { paper: 'Paper', ink: 'InkAndChemical' };
// Units counted in whole pieces: a suggestion is rounded up to them (Nos is Pcs)
const WHOLE_UNITS = new Set(['Sheets', 'Pcs', 'Ream', 'Box', 'Bag', 'Can', 'Drum', 'Roll']);
const MAX_QTY = 10000000;
const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const LIVE = { status: 'active' };

const isWholeUnit = (unit) => WHOLE_UNITS.has(uom.normalizeUom(unit));
/** "YYYY-MM-DD" in India time, `days` from now */
const istDate = (days = 0) => new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const fmt = (qty, unit) => `${Number(round(qty)).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit || ''}`.trim();

/** What to buy for a rule at this projected stock (the owner's ERPNext rule, rounded up for whole units) */
const suggestedQtyOf = (rule, projected) => {
  let qty = num(rule.reorderQty);
  if (num(projected) + qty <= num(rule.reorderLevel) + 1e-9) qty += num(rule.reorderLevel) - num(projected);
  return isWholeUnit(rule.unit) ? Math.ceil(round(qty) - 1e-9) : round(qty);
};
/** At or below the reorder level */
const isLow = (rule, projected) => num(projected) <= num(rule.reorderLevel) + 1e-9;
/** How far below: critical (≤ 25 % of the level), high (≤ 50 %), else medium (the dashboard's split) */
const severityOf = (rule, projected) => {
  const level = num(rule.reorderLevel);
  if (num(projected) <= level * 0.25 + 1e-9) return 'critical';
  if (num(projected) <= level * 0.5 + 1e-9) return 'high';
  return 'medium';
};

/** The master of a paper / ink line, or null; refuses an id that is no item */
const masterOf = async (itemType, item, session = null) => {
  if (!item) return null;
  const model = MODEL_OF[itemType];
  if (!model) throw ApiError.badRequest('Only paper and ink / chemicals have an item master; give the other items by name.');
  if (!OBJECT_ID.test(String(item)) || !mongoose.modelNames().includes(model)) throw ApiError.badRequest('Choose the item from the list.');
  const q = mongoose.model(model).findById(item).select('quality gsm mill finish sizeLength sizeWidth otherStockCode packing materialName materialQuality itemCode unitSymbol stockUom purchaseUoms unitPerPacking status');
  if (session) q.session(session);
  const master = await q.lean();
  if (!master || Number(master.status) === 2) throw ApiError.badRequest('That item no longer exists in the item master. Choose another one.');
  return { model, master };
};

/** The name an item is saved under on documents (as the MR form names it) */
const masterName = (itemType, m) => (itemType === 'paper'
  ? [m.quality, m.gsm ? `${m.gsm} GSM` : '', m.mill].filter(Boolean).join(' - ') || m.quality || 'Paper'
  : [m.materialName, m.materialQuality].filter(Boolean).join(' - ') || m.materialName || 'Ink/Chemical');

/** The unit the stock rows of an item without a master are kept in, or '' when it has none */
const stockRowUnitOf = async (itemType, itemName) => {
  const row = await mongoose.model('InventoryStock').findOne({
    status: { $ne: STATUS.DELETED }, item: null, itemType, itemName: { $regex: new RegExp(`^\\s*${escapeRegex(String(itemName).trim())}\\s*$`, 'i') },
  }).select('unit stockUom').lean();
  return row ? uom.normalizeUom(row.stockUom || row.unit) : '';
};

/** A positive quantity (6 decimals), else a clear refusal */
const positive = (value, label) => {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || round(n) <= 0) throw ApiError.badRequest(`${label} must be more than 0.`);
  if (n > MAX_QTY) throw ApiError.badRequest(`${label} cannot be more than ${MAX_QTY.toLocaleString('en-IN')}.`);
  return round(n);
};

class ReorderService {
  /**
   * The rule's fields from a request, checked: the item exists, its unit is the item's stock unit, levels above 0.
   * @returns {Promise<Object>} { itemType, item, itemModel, itemName, itemCode, unit, reorderLevel, reorderQty, leadTimeDays }
   */
  async ruleInput(data = {}) {
    const itemType = String(data.itemType || '').trim();
    if (!ITEM_TYPES.includes(itemType)) throw ApiError.badRequest('Choose the item type (paper, ink & chemicals, films, packing or other).');
    const item = data.item && typeof data.item === 'object' ? idOf(data.item) : data.item ? String(data.item) : null;
    const found = await masterOf(itemType, item);
    let itemName = String(data.itemName || '').trim().replace(/\s+/g, ' ');
    let { itemCode } = data;
    let unit;
    if (found) {
      unit = uom.stockUomOf(found.master, found.model);
      itemName = itemName || masterName(itemType, found.master);
      itemCode = itemCode || found.master.otherStockCode || found.master.itemCode || '';
      if (data.unit && !uom.sameUom(data.unit, unit)) {
        throw ApiError.badRequest(`"${itemName}" is stocked in ${unit}: its reorder level is kept in ${unit}, not ${data.unit}.`);
      }
    } else {
      if (!itemName) throw ApiError.badRequest('Give the item (choose it from the list, or type its name).');
      if (itemName.length > 500) throw ApiError.badRequest('The item name is too long (500 characters at most).');
      unit = uom.normalizeUom(data.unit);
      if (!unit || !uom.CANONICAL_UOMS.includes(unit)) throw ApiError.badRequest(`Choose the unit "${itemName}" is stocked in (${uom.CANONICAL_UOMS.join(', ')}; Nos = Pcs).`);
      const rowUnit = await stockRowUnitOf(itemType, itemName);
      if (rowUnit && !uom.sameUom(rowUnit, unit)) {
        throw ApiError.badRequest(`"${itemName}" is stocked in ${rowUnit}: its reorder level is kept in ${rowUnit}, not ${unit}.`);
      }
    }
    const reorderLevel = positive(data.reorderLevel, 'Reorder level');
    const reorderQty = positive(data.reorderQty, 'Reorder quantity');
    const lead = data.leadTimeDays === undefined || data.leadTimeDays === null || data.leadTimeDays === '' ? 7 : Number(data.leadTimeDays);
    if (!Number.isInteger(lead) || lead < 0 || lead > 365) throw ApiError.badRequest('Lead time is a whole number of days from 0 to 365.');
    return {
      itemType, item: found ? item : null, itemModel: found ? found.model : null, itemName, itemCode: String(itemCode || '').trim(),
      unit, reorderLevel, reorderQty, leadTimeDays: lead,
    };
  }

  /** Refuse a second live rule for the same item (one rule per item, owner's choice) */
  async assertNoOtherRule(input, exceptId = null) {
    const other = await ItemReorderRule.findOne({ ...LIVE, ruleKey: ruleKeyOf(input), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
    if (other) {
      throw ApiError.badRequest(`"${other.itemName}" already has a reorder level (${fmt(other.reorderLevel, other.unit)}, reorder ${fmt(other.reorderQty, other.unit)}). Edit that one instead.`);
    }
  }

  /** Saves, turning the unique index's refusal (two saves at the same moment) into the same message */
  async saveRule(work, input) {
    try {
      return await work();
    } catch (error) {
      if (error && error.code === 11000) {
        throw ApiError.badRequest(`"${input.itemName}" already has a reorder level. Reload the page and edit that one instead.`);
      }
      throw error;
    }
  }

  async createRule(data, userId) {
    const input = await this.ruleInput(data);
    await this.assertNoOtherRule(input);
    const rule = await this.saveRule(() => ItemReorderRule.create({ ...input, status: 'active', createdBy: userId, updatedBy: userId }), input);
    return this.decorate([rule.toObject()]).then((rows) => rows[0]);
  }

  async updateRule(id, data, userId) {
    const rule = await ItemReorderRule.findOne({ _id: id, ...LIVE });
    if (!rule) throw ApiError.notFound('Reorder level not found (deleted in the meantime?). Reload the page.');
    // The item stays as it is unless another one is given (then it is checked like a new rule's)
    const changesItem = ['itemType', 'item', 'itemName', 'unit'].some((f) => data[f] !== undefined);
    const itemFields = changesItem
      ? { itemType: data.itemType ?? rule.itemType, item: data.item ?? null, itemName: data.itemName ?? '', itemCode: data.itemCode ?? '', unit: data.unit ?? '' }
      : { itemType: rule.itemType, item: rule.item, itemName: rule.itemName, itemCode: rule.itemCode, unit: rule.unit };
    const input = await this.ruleInput({
      ...itemFields,
      reorderLevel: data.reorderLevel !== undefined ? data.reorderLevel : rule.reorderLevel,
      reorderQty: data.reorderQty !== undefined ? data.reorderQty : rule.reorderQty,
      leadTimeDays: data.leadTimeDays !== undefined ? data.leadTimeDays : rule.leadTimeDays,
    });
    await this.assertNoOtherRule(input, rule._id);
    Object.assign(rule, input, { updatedBy: userId });
    await this.saveRule(() => rule.save(), input);
    return this.decorate([rule.toObject()]).then((rows) => rows[0]);
  }

  async deleteRule(id, userId) {
    const rule = await ItemReorderRule.findOneAndUpdate({ _id: id, ...LIVE }, { $set: { status: 'deleted', updatedBy: userId } }, { new: true });
    if (!rule) throw ApiError.notFound('Reorder level not found (deleted in the meantime?). Reload the page.');
    return { _id: rule._id, itemName: rule.itemName };
  }

  /** Live rules (search: item name or code) */
  async liveRules({ search } = {}) {
    const query = { ...LIVE };
    const text = String(search || '').trim();
    if (text) {
      const rx = new RegExp(escapeRegex(text), 'i');
      query.$or = [{ itemName: rx }, { itemCode: rx }];
    }
    return ItemReorderRule.find(query).sort({ itemName: 1, _id: 1 }).lean();
  }

  /**
   * Rules with their projected stock (one projection for all of them): projected breakdown, isLow, severity,
   * suggestedQty, and the open reorder MRs (raised from Low stock, still open)
   */
  async decorate(rules) {
    const projections = await projectedStock.projectedFor(rules);
    return rules.map((rule, i) => {
      const p = projections[i];
      return {
        ...rule,
        projected: p,
        isLow: isLow(rule, p.projected),
        severity: isLow(rule, p.projected) ? severityOf(rule, p.projected) : null,
        suggestedQty: suggestedQtyOf(rule, p.projected),
        openReorderMrs: p.docs.reorderMrs,
      };
    });
  }

  /** Every reorder level (Stock › Low stock › All reorder levels), with its projected stock; counts for the buttons */
  async listRules({ search } = {}) {
    const rows = await this.decorate(await this.liveRules({ search }));
    return { data: rows, counts: { below: rows.filter((r) => r.isLow).length, all: rows.length } };
  }

  /** The items at or below their reorder level (Stock › Low stock › Below level), lowest first against the level */
  async low({ search } = {}) {
    const rows = await this.decorate(await this.liveRules({ search }));
    const below = rows.filter((r) => r.isLow)
      .sort((a, b) => (a.projected.projected - a.reorderLevel) / (a.reorderLevel || 1) - (b.projected.projected - b.reorderLevel) / (b.reorderLevel || 1)
        || a.itemName.localeCompare(b.itemName));
    return { data: below, counts: { below: below.length, all: rows.length } };
  }

  /** How many items are low (sidebar badge, Inventory dashboard): { total, critical, high, medium } */
  async count() {
    const rows = await this.decorate(await this.liveRules());
    const counts = { total: 0, critical: 0, high: 0, medium: 0 };
    rows.filter((r) => r.isLow).forEach((r) => { counts.total += 1; counts[r.severity] += 1; });
    return counts;
  }

  /**
   * One item's projected stock (the MR form's hint, the item stock page): the breakdown in the stock unit, the item's
   * rule (or null) and the figures in the asked unit when it converts ({ unit, factor, freeNow, coming, projected })
   */
  async projectedForItem({ itemType, item, itemName, unit, excludeMrId } = {}) {
    const type = String(itemType || '').trim();
    if (!ITEM_TYPES.includes(type)) throw ApiError.badRequest('Give the item type');
    if (item && !OBJECT_ID.test(String(item))) throw ApiError.badRequest('Give a valid item id');
    if (!item && !String(itemName || '').trim()) throw ApiError.badRequest('Give the item (its id or its name)');
    if (excludeMrId && !OBJECT_ID.test(String(excludeMrId))) throw ApiError.badRequest('Give a valid MR id');
    const found = item ? await masterOf(type, item).catch(() => null) : null;
    const name = String(itemName || '').trim() || (found ? masterName(type, found.master) : '');
    const rule = await ItemReorderRule.findOne({ ...LIVE, ruleKey: ruleKeyOf({ item: item || null, itemType: type, itemName: name }) }).lean();
    const stockUnit = found ? uom.stockUomOf(found.master, found.model)
      : rule?.unit || (await stockRowUnitOf(type, name)) || uom.normalizeUom(unit);
    const p = await projectedStock.projectedOf({ itemType: type, item: item || null, itemName: name, unit: stockUnit }, { excludeMrId });
    const asked = uom.normalizeUom(unit) || stockUnit;
    const factor = found ? uom.factorFor(found.master, found.model, asked, stockUnit) : uom.sameUom(asked, stockUnit) ? 1 : null;
    const inUnit = factor > 0 ? asked : stockUnit;
    const f = factor > 0 ? factor : 1;
    const coming = round(p.onOrder + p.inRfq + p.requested);
    return {
      ...p,
      unit: stockUnit,
      rule: rule ? { ...rule, isLow: isLow(rule, p.projected), suggestedQty: suggestedQtyOf(rule, p.projected) } : null,
      line: { unit: inUnit, factor: f, freeNow: round(p.freeNow / f), coming: round(coming / f), projected: round(p.projected / f) },
    };
  }

  /**
   * ONE draft advance-purchase MR for the ticked items (owner's choice), through the normal MR create.
   * @param {Object} data - { lines: [{ ruleId, quantity }] } (a quantity is the buyer's, in the rule's unit)
   * @returns {Promise<Object>} the MR
   */
  async createMr({ lines } = {}, userId) {
    if (!Array.isArray(lines) || !lines.length) throw ApiError.badRequest('Tick at least one item.');
    if (lines.length > 500) throw ApiError.badRequest('At most 500 items in one MR; tick fewer.');
    const ids = lines.map((l) => String(l?.ruleId || ''));
    if (ids.some((id) => !OBJECT_ID.test(id))) throw ApiError.badRequest('An item is not a reorder level. Reload the page.');
    const rules = await ItemReorderRule.find({ _id: { $in: ids }, ...LIVE }).lean();
    const byId = new Map(rules.map((r) => [String(r._id), r]));
    const seen = new Set();
    const picked = lines.map((l, i) => {
      const rule = byId.get(ids[i]);
      if (!rule) throw ApiError.badRequest('A reorder level was deleted in the meantime. Reload the page.');
      if (seen.has(ids[i])) throw ApiError.badRequest(`"${rule.itemName}" is ticked twice.`);
      seen.add(ids[i]);
      return { rule, quantity: positive(l.quantity, `"${rule.itemName}": the quantity`) };
    });
    // The master fields the MR line shows (paper size and GSM, ink code), as the MR form fills them
    // One query per master collection (Paper, Ink & chemicals), whatever the number of items
    const masters = new Map();
    const byModel = new Map();
    picked.filter(({ rule }) => rule.item && rule.itemModel && mongoose.modelNames().includes(rule.itemModel))
      .forEach(({ rule }) => byModel.set(rule.itemModel, [...(byModel.get(rule.itemModel) || []), rule]));
    await Promise.all([...byModel].map(async ([model, list]) => {
      const found = await mongoose.model(model).find({ _id: { $in: list.map((r) => r.item) } })
        .select('quality gsm mill finish sizeLength sizeWidth packing materialQuality status').lean();
      const byId = new Map(found.map((m) => [String(m._id), m]));
      list.forEach((r) => {
        const m = byId.get(String(r.item));
        // The MR line would point at an item that is gone: the reorder level needs another item first
        if (!m || Number(m.status) === 2) throw ApiError.badRequest(`"${r.itemName}" no longer exists in the item master. Change its reorder level to another item, or remove it.`);
        masters.set(String(r._id), m);
      });
    }));
    const size = (v) => (String(v ?? '').match(/^[\d.]+/) || [''])[0];
    const items = picked.map(({ rule, quantity }) => {
      const m = masters.get(String(rule._id));
      const line = { itemType: rule.itemType, itemName: rule.itemName, itemCode: rule.itemCode || '', quantity, unit: rule.unit, remarks: 'Below reorder level' };
      if (rule.item && m) Object.assign(line, { item: String(rule.item), itemModel: rule.itemModel });
      if (rule.itemType === 'paper' && m) Object.assign(line, { paperType: m.quality || '', gsm: m.gsm || undefined, length: size(m.sizeLength), width: size(m.sizeWidth), finish: m.finish || '', packing: m.packing || '' });
      if (rule.itemType === 'ink' && m) Object.assign(line, { specification: m.materialQuality || '' });
      return line;
    });
    const lead = Math.max(0, ...picked.map(({ rule }) => num(rule.leadTimeDays)));
    const body = {
      origin: 'advance_purchase',
      purpose: { category: 'reorder_level', text: 'Reorder: below reorder level' },
      requestingDepartment: 'store',
      requiredDate: istDate(lead),
      urgencyLevel: 'normal',
      remarks: `Raised from Stock › Low stock: ${picked.length} item${picked.length === 1 ? '' : 's'} at or below the reorder level.`,
      items,
    };
    // The MR validator, as for an MR made on the form
    const { createSchema } = require('../validators/materialRequisition.validator');
    const { error, value } = createSchema.validate(body, { abortEarly: false, stripUnknown: true, convert: true });
    if (error) throw ApiError.badRequest(error.details.map((d) => d.message).join('; '));
    const mrService = require('./materialRequisition.service');
    const mr = await mrService.create(value, userId, { inTransaction: (session) => this.assertStillLow(picked.map(({ rule }) => rule), session) });
    return mrService.getById(mr._id);
  }

  /**
   * Inside the MR's own transaction: the ticked items are still at or below their level. One Low stock MR at a time
   * per item (a lock row per rule): two clicks, two tabs or two buyers at the same moment queue here, and the second
   * (retried by withTransaction) sees the first MR's lines as requested and is refused, naming that MR.
   */
  async assertStillLow(rules, session) {
    const InventoryLock = mongoose.model('InventoryLock');
    for (const id of rules.map((r) => String(r._id)).sort()) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await InventoryLock.take(`reorder-mr:${id}`, session);
      } catch (error) {
        // The first lock of a rule made by two requests at once: the loser retries (the row exists then)
        if (error && error.code === 11000 && typeof error.addErrorLabel === 'function') error.addErrorLabel('TransientTransactionError');
        throw error;
      }
    }
    const projections = await projectedStock.projectedFor(rules, { session });
    const notLow = rules.map((rule, i) => ({ rule, p: projections[i] })).filter(({ rule, p }) => !isLow(rule, p.projected));
    if (notLow.length) {
      throw ApiError.badRequest(notLow.map(({ rule, p }) => {
        const mrs = [...new Set((p.docs.requested || []).map((d) => d.number).filter(Boolean))];
        return `"${rule.itemName}" is no longer at or below its reorder level (projected ${fmt(p.projected, rule.unit)}, level ${fmt(rule.reorderLevel, rule.unit)}${mrs.length ? `; already asked on ${mrs.join(', ')}` : ''}).`;
      }).join(' ') + ' Reload the page.');
    }
  }
}

module.exports = new ReorderService();
module.exports.suggestedQtyOf = suggestedQtyOf;
module.exports.isLow = isLow;
module.exports.isWholeUnit = isWholeUnit;
