/**
 * A purchase order's name in messages, lists and links. A draft has no number yet (user decision 2026-10-23: the
 * number is given when the draft is submitted, so deleted drafts never use one): it is "Draft PO".
 * @param {Object} po - any PO (document or lean) with poNumber
 * @returns {string}
 */
const poLabel = (po) => (po && po.poNumber) || 'Draft PO';

module.exports = { poLabel };
