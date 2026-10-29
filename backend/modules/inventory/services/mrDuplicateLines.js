/**
 * The same item twice in one MR (user decision 2026-10-26): refused on create, edit, submit and resubmit, so an
 * item's need, reservation, RFQ and PO always sit on ONE line ("change its quantity instead").
 *
 * Two lines are the same item when they have the same key:
 *   the item master (else type + name, spaces and case ignored) + the line's specification
 * For a line without a master, its specification includes what tells such items apart on the form: a paper's GSM and
 * sheet size, a film's type and width, an "other" item's description (Kraft 120 GSM and Kraft 150 GSM are two items).
 * Old MRs saved with duplicates stay readable; they are refused only when edited or submitted again.
 * The MR form (frontend components/mr/mrForm.js duplicateLines) marks the same lines before saving.
 */
const ApiError = require('../../../core/utils/ApiError');
const uom = require('./uom');

const norm = (v) => {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  // "23" and "23.00" are the same size
  return t !== '' && Number.isFinite(Number(t)) ? String(Number(t)) : t;
};
const idText = (v) => (v && v._id ? String(v._id) : v ? String(v) : '');

/** The specification part of a line's key */
const specOf = (line) => {
  const parts = [line.specification];
  if (!idText(line.item)) {
    if (line.itemType === 'paper') parts.push(line.gsm, line.length, line.width);
    if (line.itemType === 'films') parts.push(line.filmType, line.width);
    if (line.itemType === 'other') parts.push(line.description);
  }
  return parts.map(norm).join('|');
};

/** The item key of an MR line */
const lineKeyOf = (line) => {
  const id = idText(line?.item);
  const item = id ? `item:${id}` : `name:${line?.itemType || 'other'}:${norm(line?.itemName || line?.paperType)}`;
  return `${item}#${specOf(line || {})}`;
};

/**
 * The duplicate lines: [{ index, firstIndex, itemName }] (index: the later line, firstIndex: the line it repeats;
 * 0-based), in line order. A substitute line (split off an approved line on the buying side, substituteOf) is not a
 * line the requester asked for: it is never a duplicate, so a substitute that happens to be another line's item does
 * not lock the MR (its rejected lines could no longer be resubmitted).
 */
const duplicatesOf = (lines = []) => {
  const first = new Map();
  const out = [];
  (lines || []).forEach((line, index) => {
    if (!line || line.substituteOf) return;
    const key = lineKeyOf(line);
    if (first.has(key)) out.push({ index, firstIndex: first.get(key), itemName: line.itemName || line.paperType || 'This item' });
    else first.set(key, index);
  });
  return out;
};

/**
 * "<Item> is already on line N. Change its quantity instead." for every duplicate (one sentence per item and line).
 * involving (a Set of line indexes): only the duplicates one of those lines takes part in
 */
const duplicateMessage = (lines = [], { involving = null } = {}) => [...new Set(duplicatesOf(lines)
  .filter((d) => !involving || involving.has(d.index) || involving.has(d.firstIndex))
  .map((d) => `${d.itemName} is already on line ${d.firstIndex + 1}. Change its quantity instead.`))].join(' ');

/** Refuse lines with the same item twice (involving: only duplicates of those line indexes) */
const assertNoDuplicateLines = (lines = [], label = '', options = {}) => {
  const message = duplicateMessage(lines, options);
  if (message) throw ApiError.badRequest(`${label ? `${label}: ` : ''}${message}`);
};

/**
 * Lines the server builds itself (a re-order from a debit note, a Job Card's shortfall lines): the same item's lines
 * become one, quantities added (the first line's other fields kept), so such an MR follows the rule without refusing
 * the supplier's settlement or the Job Card. Lines in different units of the same stock unit (Ream and Sheets of one
 * paper) add up in the first line's unit through their factors; only lines with no common stock unit stay apart.
 */
const stockUnitOf = (line) => uom.normalizeUom(line?.stockUom || line?.unit).toLowerCase();
const mergeDuplicateLines = (lines = []) => {
  const byKey = new Map();
  const out = [];
  (lines || []).forEach((line) => {
    const key = `${lineKeyOf(line)}@${stockUnitOf(line)}`;
    const kept = byKey.get(key);
    if (kept) {
      kept.quantity = Math.round(((Number(kept.quantity) || 0) + uom.qtyInUnitOf(Number(line.quantity) || 0, line, kept)) * 1e6) / 1e6;
      return;
    }
    const copy = { ...line };
    byKey.set(key, copy);
    out.push(copy);
  });
  return out;
};

module.exports = { lineKeyOf, duplicatesOf, duplicateMessage, assertNoDuplicateLines, mergeDuplicateLines };
