/**
 * The part of an MR line that its debit-note re-order MRs cover.
 *
 * Global-ERP rule (SAP / Oracle / ERPNext): after a debit note the original requisition is never edited. The old
 * PO line is closed for the debited quantity (with the debit note as reason) and a NEW requisition is raised for
 * the shortage. So nothing is stored on the original MR: the covered quantity is worked out every time from the
 * re-order MRs that point to it (parentRequisition + isReorder), item by item. A cancelled or rejected re-order MR
 * covers nothing any more, so the original MR needs that quantity again by itself; a re-order line covers what its
 * approver allowed (a rejected line nothing, a line approved for less that much: mrLineReview.allowedQty).
 *
 * Every screen and rule that asks "what does this MR line still need / reserve / issue" uses it:
 *   still needed by the line = quantity − covered by its re-order MRs (− issued)
 */
const { allowedQty } = require('./mrLineReview');
const mongoose = require('mongoose');
const mrLinks = require('./mrLinks');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');

const round = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const idOf = (v) => String(v?._id || v || '');

/**
 * @param {Array} mrs - MR documents (lean or not) with items
 * @returns {Promise<Map<string, number[]>>} MR id -> covered quantity per line index (0 where nothing is covered)
 */
const coverOf = async (mrs, session = null) => {
  const cover = new Map((mrs || []).map((mr) => [idOf(mr._id), (mr.items || []).map(() => 0)]));
  if (!cover.size) return cover;
  const query = mongoose.model('MaterialRequisition').find({
    parentRequisition: { $in: [...cover.keys()] },
    isReorder: true,
    status: { $ne: STATUS.DELETED },
    // A rejected re-order MR is not bought either (it goes back to its requester)
    mrStatus: { $nin: [MR_STATUS.CANCELLED, MR_STATUS.REJECTED] },
  }).select('parentRequisition items.item items.itemType items.itemName items.quantity items.unit items.conversionFactor items.review');
  if (session) query.session(session);
  const children = await query.lean();
  if (!children.length) return cover;
  const byId = new Map((mrs || []).map((mr) => [idOf(mr._id), mr]));
  children.forEach((child) => {
    const parent = byId.get(idOf(child.parentRequisition));
    const lines = cover.get(idOf(child.parentRequisition));
    if (!parent || !lines) return;
    (child.items || []).forEach((cl) => {
      // The first line of the original MR with the same material that still has room takes it; quantities are
      // compared in the original line's unit (the re-order may be in the purchase unit of the failed PO)
      // Worked in stock units (quantity × factor), then expressed in each original line's own unit
      // As its approver allowed it: a rejected line covers nothing, a line approved for less only that
      let leftStock = allowedQty(cl) * (Number(cl.conversionFactor) || 1);
      (parent.items || []).forEach((pl, i) => {
        if (leftStock <= 1e-9 || !mrLinks.sameItem(cl, pl)) return;
        const f = Number(pl.conversionFactor) || 1;
        const room = Math.max(0, allowedQty(pl) - lines[i]);
        const take = Math.min(room, leftStock / f);
        lines[i] = round(lines[i] + take);
        leftStock = Math.max(0, leftStock - take * f);
      });
    });
  });
  return cover;
};

/** Covered quantity of one MR's lines (same order as its items) */
const coverOfMr = async (mr, session = null) => (await coverOf([mr], session)).get(idOf(mr?._id)) || [];

/** Plain copies of an MR's items with replacedQty (the part its re-order MRs cover) */
const itemsWithCover = (mr, covered = []) => (mr.items || []).map((it, i) => ({
  ...(typeof it.toObject === 'function' ? it.toObject() : it),
  replacedQty: covered[i] || 0,
}));

module.exports = { coverOf, coverOfMr, itemsWithCover };
