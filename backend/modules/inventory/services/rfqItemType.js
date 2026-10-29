/**
 * One RFQ per item type (user decision 2026-10-20): an MR with paper, inks and films becomes up to three RFQs, each
 * sent only to the suppliers of that type, so every supplier can quote every line and quotes compare cleanly.
 *  - an RFQ's lines are all of one item type ("chemical" counts as ink: one Ink & chemicals master)
 *  - its suppliers sell that type (a supplier with no item types recorded is not restricted)
 * RFQs made before this rule may still hold several types; they are only read, never re-checked.
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { LABELS } = require('./enums');

/** The item type of a line, as RFQs group it */
const typeOf = (line) => {
  const t = String(line?.itemType || '').trim().toLowerCase();
  if (t === 'chemical') return 'ink';
  return t || 'other';
};

const labelOf = (type) => LABELS.itemType[type] || type;

/** The single item type of these lines; refused when they mix types */
const assertOneItemType = (items = []) => {
  const types = [...new Set((items || []).map(typeOf))];
  if (types.length > 1) {
    throw ApiError.badRequest(`An RFQ is for one item type, but these lines are ${types.map(labelOf).join(' and ')}. Make one RFQ per item type: each goes only to the suppliers of that type.`);
  }
  return types[0] || null;
};

/** Each supplier must sell the RFQ's item type (a supplier with no item types recorded is not restricted) */
const assertSuppliersSell = async (supplierIds = [], itemType, session = null) => {
  const ids = [...new Set((supplierIds || []).map((s) => String(s?._id || s)).filter(Boolean))];
  if (!ids.length || !itemType) return;
  const query = mongoose.model('Supplier').find({ _id: { $in: ids } }).select('supplierName itemTypes');
  if (session) query.session(session);
  const wrong = (await query.lean()).filter((s) => Array.isArray(s.itemTypes) && s.itemTypes.length
    && !s.itemTypes.map((t) => typeOf({ itemType: t })).includes(itemType));
  if (wrong.length) {
    throw ApiError.badRequest(`${wrong.map((s) => s.supplierName).join(', ')} ${wrong.length === 1 ? 'does' : 'do'} not supply ${labelOf(itemType)}. Choose suppliers of ${labelOf(itemType)} for this RFQ.`);
  }
};

/**
 * Every supplier asked on an RFQ exists and is active (status 1): an id that matches no supplier, or a supplier
 * made inactive / deleted, is refused by name (the "add supplier after send" route refuses them the same way)
 */
const assertSuppliersActive = async (supplierIds = [], session = null) => {
  const ids = [...new Set((supplierIds || []).map((s) => String(s?._id || s || '').toLowerCase()).filter(Boolean))];
  if (!ids.length) return;
  const bad = ids.filter((id) => !/^[0-9a-fA-F]{24}$/.test(id));
  if (bad.length) throw ApiError.badRequest(`Supplier ${bad.join(', ')} is not a valid supplier id. Choose the supplier from the list again.`);
  const query = mongoose.model('Supplier').find({ _id: { $in: ids } }).select('supplierName status');
  if (session) query.session(session);
  const found = new Map((await query.lean()).map((s) => [String(s._id), s]));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw ApiError.badRequest(`No supplier with id ${missing.join(', ')} exists (it may have been deleted). Reload the page and choose the suppliers again.`);
  }
  const inactive = ids.map((id) => found.get(id)).filter((s) => Number(s.status) !== 1);
  if (inactive.length) {
    throw ApiError.badRequest(`${inactive.map((s) => s.supplierName || String(s._id)).join(', ')} ${inactive.length === 1 ? 'is' : 'are'} no longer active and cannot be asked for a quotation. Remove ${inactive.length === 1 ? 'it' : 'them'} from the RFQ, or make the supplier active again first.`);
  }
};

module.exports = { typeOf, labelOf, assertOneItemType, assertSuppliersSell, assertSuppliersActive };
