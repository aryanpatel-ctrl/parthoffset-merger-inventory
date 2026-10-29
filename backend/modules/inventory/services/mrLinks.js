/**
 * Which Material Requisition lines an RFQ / PO line serves (#9: several MRs in one RFQ / PO).
 *
 * The ERPNext "Get items from Material Requests" model, with one combined line per item: an RFQ / PO line may
 * carry `sources` = [{ materialRequisition, mrItemId, mrItemIndex, quantity }], e.g. 100 Kg for MR-1 + 50 Kg
 * for MR-2 on one 150 Kg line that the supplier sees once. A line without sources belongs to the document's
 * one MR (`materialRequisition`) with its mrItemId / mrItemIndex, as before.
 *
 * Nothing per MR is stored on the RFQ / PO: what a line orders or received for each MR is worked out here,
 * filling the sources in order (oldest MR first). So an MR's ordered / received quantity always comes from the
 * one place (the line), and a short close or receipt on the line shows up on its MRs by itself.
 */

const { idOf, num, round } = require('./shared');

/** Sources of a line, or null when it has none (single-MR line) */
const sourcesOf = (line) => {
  const list = (line?.sources || []).filter((s) => s && s.materialRequisition);
  return list.length ? list : null;
};

/**
 * Split an amount of a line over its sources, in order: each source up to its own quantity, anything above the
 * total on the last one.
 * @returns {number[]} amount per source
 */
const fill = (amount, sources) => {
  let left = Math.max(0, num(amount));
  const out = sources.map((s) => {
    const take = Math.min(left, Math.max(0, num(s.quantity)));
    left = round(left - take);
    return round(take);
  });
  if (left > 0 && out.length) out[out.length - 1] = round(out[out.length - 1] + left);
  return out;
};

/**
 * MR shares of one line: [{ mrId, mrItemId, mrItemIndex, qty }].
 * @param {Object} doc - the RFQ / PO (for the single-MR case)
 * @param {Object} line - the RFQ / PO line
 * @param {number} amount - what to split (default the line quantity; e.g. the received or still-ordered quantity)
 */
const sharesOfLine = (doc, line, amount = line?.quantity) => {
  const sources = sourcesOf(line);
  if (sources) {
    const parts = fill(amount, sources);
    return sources.map((s, i) => ({ mrId: idOf(s.materialRequisition), mrItemId: s.mrItemId, mrItemIndex: s.mrItemIndex, qty: parts[i] }));
  }
  const mrId = idOf(doc?.materialRequisition);
  return mrId ? [{ mrId, mrItemId: line?.mrItemId, mrItemIndex: line?.mrItemIndex, qty: num(amount) }] : [];
};

/** A line as plain data (a line of a loaded document copies nothing with { ...line }) */
const plain = (line) => (line && typeof line.toObject === 'function' ? line.toObject() : line);

/** The line as one MR sees it (for matchMrLine): the source's MR line link in place of the line's own */
const lineForShare = (line, share) => ({ ...plain(line), sources: undefined, mrItemId: share.mrItemId, mrItemIndex: share.mrItemIndex });

/** Every MR an RFQ / PO serves: its own MR, the listed ones and the line sources */
const mrIdsOf = (doc) => {
  const ids = new Set();
  if (doc?.materialRequisition) ids.add(idOf(doc.materialRequisition));
  (doc?.materialRequisitions || []).forEach((m) => m && ids.add(idOf(m)));
  (doc?.items || []).forEach((line) => (sourcesOf(line) || []).forEach((s) => ids.add(idOf(s.materialRequisition))));
  return [...ids].filter(Boolean);
};

/**
 * The MRs a document serves, rebuilt from its lines (for the save hook): lines without sources belong to the
 * document's MR; when every line has sources, the document's MR is the first MR on them.
 * @returns {{ header: string|null, ids: string[] }}
 */
const mrsFromLines = (doc) => {
  const items = doc?.items || [];
  const fromSources = [];
  items.forEach((line) => (sourcesOf(line) || []).forEach((s) => fromSources.push(idOf(s.materialRequisition))));
  const hasSingle = !items.length || items.some((line) => !sourcesOf(line));
  const header = hasSingle ? idOf(doc?.materialRequisition) : fromSources[0] || idOf(doc?.materialRequisition);
  return { header: header || null, ids: [...new Set([header, ...fromSources].filter(Boolean))] };
};

/**
 * The share that loses `cut` when a line goes from `total` down to `total - cut` (the line is filled oldest MR
 * first, so a cut comes off the newest MR with quantity on it). Used to find the MR a debit note takes from.
 */
const loserOf = (doc, line, total, cut) => {
  const before = sharesOfLine(doc, line, total);
  const after = sharesOfLine(doc, line, Math.max(0, num(total) - num(cut)));
  const ranked = before.map((share, i) => ({ share, cut: round(share.qty - (after[i]?.qty || 0)) })).sort((a, b) => b.cut - a.cut);
  return ranked[0] && ranked[0].cut > 0 ? ranked[0].share : before[0] || null;
};

/** Same MR line? (by line id when both have one, else by line index) */
const sameMrLine = (a, b) => {
  if (idOf(a.materialRequisition ?? a.mrId) !== idOf(b.materialRequisition ?? b.mrId)) return false;
  if (a.mrItemId && b.mrItemId) return String(a.mrItemId) === String(b.mrItemId);
  if (Number.isInteger(a.mrItemIndex) && Number.isInteger(b.mrItemIndex)) return a.mrItemIndex === b.mrItemIndex;
  return true;
};

/** Same material? (master item, else type + name) - for PO lines made before rfqItemId existed */
const normName = (v) => String(v || '').trim().toLowerCase();
const sameItem = (a, b) => (a?.item && b?.item ? String(a.item?._id || a.item) === String(b.item?._id || b.item)
  : (a?.itemType || 'other') === (b?.itemType || 'other') && normName(a?.itemName) === normName(b?.itemName));

/**
 * What is still unordered of an RFQ line per MR (#16): its sources less what the RFQ's live POs on that line
 * already ordered for each MR. A PO line's ordered quantity is its quantity less what was closed short; a
 * cancelled PO orders nothing (leave it out of `pos`). A line without sources counts as one source: the
 * document's MR with the line quantity. Returned in source order, in the sources' shape, never below 0.
 * @param {Object} rfq - the RFQ
 * @param {Object} line - the RFQ line
 * @param {Object[]} pos - the RFQ's live POs (with items.rfqItemId, quantity, shortClosedQty, sources)
 */
const remainingSources = (rfq, line, pos = []) => {
  const base = sourcesOf(line)
    ? sourcesOf(line).map((s) => ({ materialRequisition: idOf(s.materialRequisition), mrItemId: s.mrItemId, mrItemIndex: s.mrItemIndex, quantity: num(s.quantity) }))
    : (idOf(rfq?.materialRequisition) ? [{ materialRequisition: idOf(rfq.materialRequisition), mrItemId: line?.mrItemId, mrItemIndex: line?.mrItemIndex, quantity: num(line?.quantity) }] : []);
  const left = base.map((s) => ({ ...s }));
  pos.forEach((po) => (po.items || []).forEach((poLine) => {
    const onThisLine = poLine.rfqItemId && line?._id ? String(poLine.rfqItemId) === String(line._id) : sameItem(poLine, line);
    if (!onThisLine) return;
    const ordered = Math.max(0, num(poLine.quantity) - num(poLine.shortClosedQty));
    sharesOfLine(po, poLine, ordered).forEach((share) => {
      let target = left.find((s) => sameMrLine(s, share));
      // An older PO line without a line link: take from the first source of that MR
      if (!target) target = left.find((s) => s.materialRequisition === share.mrId);
      if (target) target.quantity = round(Math.max(0, target.quantity - share.qty));
    });
  }));
  return left;
};

/** Query filter: RFQs / POs serving the MR (or any of the MRs) */
const ofMr = (mrIdOrIds) => {
  const value = Array.isArray(mrIdOrIds) ? { $in: mrIdOrIds } : mrIdOrIds;
  return { $or: [{ materialRequisition: value }, { materialRequisitions: value }] };
};

module.exports = { idOf, plain, sourcesOf, fill, sharesOfLine, lineForShare, loserOf, sameMrLine, sameItem, remainingSources, mrIdsOf, mrsFromLines, ofMr };
