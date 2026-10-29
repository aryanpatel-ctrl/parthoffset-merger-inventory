/**
 * Line linkage standard (#66, B6): a document line is made FROM the line before it and keeps the item snapshot
 * (what the item is, how it is measured, how it is taxed) plus the link to that source line. One place copies the
 * snapshot so nothing is lost on the way MR → RFQ → quotation → PO → GRN → return → debit note.
 */
const mongoose = require('mongoose');

/** Item fields every line carries; copied forward, never retyped by hand downstream */
const SNAPSHOT_FIELDS = ['itemType', 'item', 'itemModel', 'itemCode', 'itemName', 'specification', 'unit', 'conversionFactor', 'stockUom', 'hsnCode'];

/** The item snapshot of a line: `source` values first, `overrides` on top (e.g. a substitute's name) */
const itemSnapshot = (source = {}, overrides = {}) => {
  const out = {};
  SNAPSHOT_FIELDS.forEach((f) => {
    const v = overrides[f] !== undefined && overrides[f] !== null && overrides[f] !== '' ? overrides[f] : source[f];
    if (v !== undefined && v !== null && v !== '') out[f] = v && v._id ? v._id : v;
  });
  return out;
};

const { idOf } = require('./shared');

/**
 * Fill a missing HSN on lines from the lines they were made from (by source line id), else from the item master.
 * Mutates `items`; lines that already have an HSN are left alone.
 * @param {Object[]} items - the new lines
 * @param {Object} from - { lines: source lines (with _id, hsnCode), key: the field on the new line holding the
 *   source line id ('mrItemId' | 'rfqItemId' | 'poItemId'), sources: true to also look at line.sources[].mrItemId }
 */
const fillHsn = async (items = [], from = {}) => {
  const byId = new Map((from.lines || []).filter((l) => l && l._id).map((l) => [String(l._id), l]));
  const missing = [];
  items.forEach((line) => {
    if (!line || line.hsnCode) return;
    const srcId = line[from.key] || (from.sources && (line.sources || [])[0]?.mrItemId);
    const src = srcId ? byId.get(String(srcId)) : null;
    if (src?.hsnCode) line.hsnCode = src.hsnCode;
    else if (line.item && line.itemModel) missing.push(line);
  });
  if (!missing.length) return items;
  // Item master: the HSN of the material itself
  const byModel = new Map();
  missing.forEach((line) => {
    const model = line.itemModel?._id ? String(line.itemModel._id) : String(line.itemModel);
    if (!byModel.has(model)) byModel.set(model, new Set());
    byModel.get(model).add(idOf(line.item));
  });
  for (const [modelName, ids] of byModel) {
    if (!mongoose.modelNames().includes(modelName)) continue;
    // eslint-disable-next-line no-await-in-loop
    const docs = await mongoose.model(modelName).find({ _id: { $in: [...ids] } }).select('hsnCode').lean();
    const hsn = new Map(docs.map((d) => [String(d._id), d.hsnCode]));
    missing.forEach((line) => {
      if (!line.hsnCode && (line.itemModel?._id ? String(line.itemModel._id) : String(line.itemModel)) === modelName && hsn.get(idOf(line.item))) line.hsnCode = hsn.get(idOf(line.item));
    });
  }
  return items;
};

module.exports = { SNAPSHOT_FIELDS, itemSnapshot, fillHsn };
