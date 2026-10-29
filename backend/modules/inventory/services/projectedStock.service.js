/**
 * Projected stock of an item (ERPNext Bin "projected qty", user decision 2026-10-26): what the item will have once the
 * documents already raised are done. Used by Stock › Low stock (reorder levels), the MR form's hint under each
 * quantity and Inventory › Review (the "Projected" column, frozen with the decision).
 *
 * Per item, everything in the item's STOCK unit (document lines converted with their own factor, uom.js):
 *   onHand            usable stock: quarantine / scrap / at-vendor / in-transit bins and expired lots left out
 *                     (stockReservation's on-hand rule)
 *   heldForMrs        what the open Job Card MRs hold of it (stockReservation.allocate); freeNow = onHand − held
 *                     (information only: the held part is counted again under wantedByApproved)
 *   onOrder           still to arrive on POs: Σ (quantity − received − closed short) over every PO that is not
 *                     cancelled or deleted, drafts included (the same POs recomputeMrPoQty counts)
 *   inRfq             asked in open RFQs and not on a PO yet (the RFQ plan's rule: a closed RFQ counts only its awards
 *                     without a PO; cancelled RFQs and RFQs that became POs count nothing)
 *   requested         what MRs will still buy (ERPNext "indented qty"), so nothing is suggested twice:
 *                     - advance-purchase MRs (draft, waiting for approval, approved / partly done): the line as allowed
 *                       − what its debit-note re-orders cover − ordered (poQty) − in its RFQs (a low item that already
 *                       has a reorder MR is not suggested again)
 *                     - approved / partly issued Job Card (and Sales Order) MRs (owner decision 2026-10-26): what the
 *                       line still has to issue − the stock held for it − its share still open on POs − its share in
 *                       open RFQs, never below 0 (listed as "approved, to buy")
 *   wantedByApproved  approved / partly issued Job Card (and Sales Order) MRs: per line allowed − issued − covered by
 *                     its re-orders (rejected lines 0, lines on hold count). A CLOSED Job Card MR buys nothing more but
 *                     still gets what its own POs bring and keeps it until issued (stockReservation): its wanted part
 *                     is the stock held for it + its share still open on POs (never more than it still has to issue)
 *   waitingApproval   Job Card MRs waiting for approval, the same per-line rule: SHOWN, NOT subtracted (owner's choice:
 *                     only approved MRs take stock)
 *   projected         onHand + onOrder + inRfq + requested − wantedByApproved
 * Each figure comes with the documents behind it ({ _id, number, qty }) for the screens' tooltips.
 * A document line counts for an item only in the item's stock unit (a line of an item without a master keeps its own
 * unit: 2 Drum never adds to a rule in Kg), and a paper line without a master counts for a paper master of the same
 * name only when its GSM and sheet size (where the line gives them) are the master's (sizes share one name).
 * excludeMrId leaves that MR out of requested / wanted / waiting (Review shows what the rest of the factory leaves).
 *
 * A fixed number of queries whatever the number of items (no N+1): stock and reservations (allocate), POs, RFQs, MRs
 * and the MRs' re-order cover.
 */
const mongoose = require('mongoose');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const stockReservation = require('./stockReservation.service');
const reorderCover = require('./reorderCover');
const mrLinks = require('./mrLinks');
const { poLabel } = require('./poLabel');
const { allowedQty } = require('./mrLineReview');
const { num, round, idOf } = require('./shared');
const uom = require('./uom');

const MR = () => mongoose.model('MaterialRequisition');
const PO = () => mongoose.model('PurchaseOrder');
const RFQ = () => mongoose.model('VendorRFQ');

const EPS = 1e-9;
const lower = (v) => String(v || '').trim().toLowerCase();
const typeOf = (v) => (lower(v) === 'chemical' ? 'ink' : lower(v) || 'other');
const nameKeyOf = (line) => `${typeOf(line.itemType)}|${lower(line.itemName)}`;
/** Stock-unit quantity of a document-line quantity */
const toStock = (qty, line) => round(num(qty) * (num(line?.conversionFactor) || 1));
/** The stock unit a document line counts in: its resolved stockUom, else (an older line, factor 1) its own unit */
const lineStockUnit = (line) => uom.normalizeUom(line?.stockUom || ((num(line?.conversionFactor) || 1) === 1 ? line?.unit : ''));
/** GSM and sheet size (inches) a paper line asks for: MR line (gsm, length, width) or RFQ line (requested...) */
const paperSizeOf = (line) => ({
  gsm: num(line?.gsm ?? line?.requestedGsm),
  l: num(uom.inches(line?.length ?? line?.requestedSizeLength)),
  w: num(uom.inches(line?.width ?? line?.requestedSizeWidth)),
});
// Equal when either side does not say
const sameMeasure = (a, b) => !(a > 0) || !(b > 0) || Math.abs(a - b) < 0.01;

// MRs that can still ask for something: drafts, waiting for approval, approved and not finished
// (closed: only a Job Card MR's own goods, see wantedByApproved)
const OPEN_MR = [MR_STATUS.DRAFT, MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW, MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED, MR_STATUS.CLOSED];
const APPROVED = [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED];
const WAITING = [MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW, MR_STATUS.PARTIALLY_FULFILLED];
// An RFQ that became a PO reserves nothing any more: the PO does
const CLOSED_RFQ = ['cancelled', 'po_generated'];

/** An MR for a job (Job Card, or a Sales Order waiting for its Job Card): it takes stock; else an advance purchase */
const isJobDemand = (mr) => !!mr.jobCard || mr.origin === 'sales_order';
const isApprovedMr = (mr) => !!mr.approvedAt && APPROVED.includes(mr.mrStatus);
const isClosedJobMr = (mr) => mr.mrStatus === MR_STATUS.CLOSED && !!mr.approvedAt && isJobDemand(mr);

const FIGURES = ['onHand', 'heldForMrs', 'freeNow', 'onOrder', 'inRfq', 'requested', 'wantedByApproved', 'waitingApproval', 'projected'];

/**
 * @param {Array} items - [{ itemType, item?, itemName, unit? }] (rules, MR lines, ...)
 * @param {Object} [options] - excludeMrId: leave this MR out of the MR figures; session
 * @returns {Promise<Array>} one breakdown per item, in the same order:
 *   { itemType, item, itemName, unit, onHand, heldForMrs, freeNow, onOrder, inRfq, requested, wantedByApproved,
 *     waitingApproval, projected, docs: { held, onOrder, inRfq, requested, wanted, waiting, reorderMrs } }
 */
const projectedFor = async (items = [], { excludeMrId = null, session = null } = {}) => {
  const list = (items || []).map((it) => ({
    // The item's STOCK unit: a rule's unit, an MR line's stockUom (its own unit may be Ream for paper kept in Sheets)
    itemType: typeOf(it.itemType), item: idOf(it.item) || null, itemName: String(it.itemName || '').trim(), unit: lineStockUnit(it),
  }));
  if (!list.length) return [];
  const excluded = excludeMrId ? idOf(excludeMrId) : null;

  // Which items a document line is: its master (both have one), else type + name (mrLinks.sameItem)
  const byId = new Map();
  const byName = new Map();
  list.forEach((it, i) => {
    if (it.item) byId.set(it.item, [...(byId.get(it.item) || []), i]);
    const k = nameKeyOf(it);
    byName.set(k, [...(byName.get(k) || []), i]);
  });
  // Paper masters' GSM and size, for paper lines without a master matched by name (filled with the queries below)
  const paperMasters = new Map();
  const sizeFits = (line, i) => {
    const m = list[i].itemType === 'paper' && list[i].item ? paperMasters.get(list[i].item) : null;
    if (!m) return true;
    const s = paperSizeOf(line);
    const sized = (l, w) => sameMeasure(s.l, l) && sameMeasure(s.w, w);
    return sameMeasure(s.gsm, m.gsm) && (sized(m.l, m.w) || sized(m.w, m.l));
  };
  // In the item's stock unit (an item asked for without a unit takes any)
  const unitFits = (line, i) => {
    const a = lineStockUnit(line);
    const b = uom.normalizeUom(list[i].unit);
    return !a || !b || uom.sameUom(a, b);
  };
  const targetsOf = (line) => {
    const id = idOf(line?.item);
    const out = new Set(id ? byId.get(id) || [] : []);
    (byName.get(nameKeyOf(line || {})) || []).forEach((i) => {
      if (id && list[i].item) return;
      // A line without a master named like a paper master: only that size / GSM
      if (!id && !sizeFits(line, i)) return;
      out.add(i);
    });
    return [...out].filter((i) => unitFits(line, i));
  };
  const ids = [...byId.keys()].filter((id) => mongoose.Types.ObjectId.isValid(id)).map((id) => new mongoose.Types.ObjectId(id));
  const names = [...new Set(list.map((it) => it.itemName).filter(Boolean))].map((n) => new RegExp(`^\\s*${escapeRegex(n)}\\s*$`, 'i'));
  const lineFilter = { $or: [...(ids.length ? [{ 'items.item': { $in: ids } }] : []), ...(names.length ? [{ 'items.itemName': { $in: names } }] : [])] };
  const withSession = (q) => (session ? q.session(session) : q);

  const out = list.map((it) => ({
    ...it, onHand: 0, heldForMrs: 0, freeNow: 0, onOrder: 0, inRfq: 0, requested: 0, wantedByApproved: 0, waitingApproval: 0, projected: 0,
    docs: { held: [], onOrder: [], inRfq: [], requested: [], wanted: [], waiting: [], reorderMrs: [] },
  }));
  /** Add qty to a figure of item i, and to the document behind it */
  const add = (i, figure, docList, doc, qty) => {
    if (!(Math.abs(qty) > EPS)) return;
    out[i][figure] = round(out[i][figure] + qty);
    const docs = out[i].docs[docList];
    const found = docs.find((d) => d._id === doc._id);
    if (found) found.qty = round(found.qty + qty);
    else docs.push({ ...doc, qty: round(qty) });
  };

  const paperIds = list.filter((it) => it.itemType === 'paper' && it.item && mongoose.Types.ObjectId.isValid(it.item)).map((it) => it.item);
  const [allocation, pos, rfqs, mrs, papers] = await Promise.all([
    stockReservation.allocate(list.map((it) => stockReservation.keyOf(it)), { session }),
    lineFilter.$or.length ? withSession(PO().find({ status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' }, ...lineFilter })
      .select('poNumber poStatus linkedRfq materialRequisition materialRequisitions items._id items.item items.itemType items.itemName items.unit items.conversionFactor items.quantity items.receivedQty items.shortClosedQty items.rfqItemId items.sources items.mrItemId items.mrItemIndex')).lean() : [],
    lineFilter.$or.length ? withSession(RFQ().find({ status: { $ne: 2 }, rfqStatus: { $nin: CLOSED_RFQ }, ...lineFilter })
      .select('rfqNumber rfqStatus awards materialRequisition materialRequisitions items')).lean() : [],
    lineFilter.$or.length ? withSession(MR().find({ status: { $ne: STATUS.DELETED }, mrStatus: { $in: OPEN_MR }, ...lineFilter })
      .select('requisitionNo mrStatus approvedAt jobCard origin isReorder purpose items')).lean() : [],
    paperIds.length && mongoose.modelNames().includes('Paper')
      ? withSession(mongoose.model('Paper').find({ _id: { $in: paperIds } }).select('gsm sizeLength sizeWidth')).lean() : [],
  ]);
  papers.forEach((m) => paperMasters.set(idOf(m._id), { gsm: num(m.gsm), l: num(uom.inches(m.sizeLength)), w: num(uom.inches(m.sizeWidth)) }));

  // On hand, held for MRs, free (stock unit)
  list.forEach((it, i) => {
    const a = allocation.items.get(stockReservation.keyOf(it)) || { onHand: 0, reserved: 0, free: 0, holders: [] };
    out[i].onHand = round(a.onHand);
    out[i].heldForMrs = round(a.reserved);
    out[i].freeNow = round(a.free);
    (a.holders || []).forEach((h) => {
      const doc = { _id: idOf(h.mrId), number: h.requisitionNo };
      const docs = out[i].docs.held;
      const found = docs.find((d) => d._id === doc._id);
      if (found) found.qty = round(found.qty + num(h.qty));
      else docs.push({ ...doc, qty: round(h.qty) });
    });
  });

  // On order: what the POs still have to deliver (and each MR's share of it, for an approved MR's "to buy")
  const poShare = new Map(); // `${mrId}|${i}` -> stock qty of item i still to arrive on POs for that MR
  pos.forEach((po) => (po.items || []).forEach((line) => {
    const targets = targetsOf(line);
    if (!targets.length) return;
    const openQty = Math.max(0, num(line.quantity) - num(line.receivedQty) - num(line.shortClosedQty));
    const open = toStock(openQty, line);
    targets.forEach((i) => add(i, 'onOrder', 'onOrder', { _id: idOf(po._id), number: poLabel(po), status: po.poStatus }, open));
    mrLinks.sharesOfLine(po, line, openQty).forEach((share) => {
      if (!(share.qty > EPS)) return;
      targets.forEach((i) => {
        const key = `${share.mrId}|${i}`;
        poShare.set(key, round((poShare.get(key) || 0) + toStock(share.qty, line)));
      });
    });
  }));

  // In RFQ (and each MR line's share of it, for "requested")
  const rfqShare = new Map(); // `${mrId}|${i}` -> stock qty of item i in open RFQs for that MR
  rfqs.forEach((rfq) => {
    const rfqPos = pos.filter((p) => idOf(p.linkedRfq) === idOf(rfq._id));
    (rfq.items || []).forEach((line, rfqIndex) => {
      const targets = targetsOf(line);
      if (!targets.length) return;
      let qty = num(line.quantity);
      if (rfq.rfqStatus === 'closed' && Array.isArray(rfq.awards)) {
        qty = rfq.awards.filter((a) => a.rfqItemIndex === rfqIndex && !a.purchaseOrder).reduce((t, a) => t + num(a.quantity), 0);
      }
      if (!(qty > EPS)) return;
      const stockQty = toStock(qty, line);
      targets.forEach((i) => add(i, 'inRfq', 'inRfq', { _id: idOf(rfq._id), number: rfq.rfqNumber, status: rfq.rfqStatus }, stockQty));
      // Over the MRs it serves, as the RFQ plan splits it (mrLinks)
      const remaining = mrLinks.remainingSources(rfq, line, rfqPos);
      const parts = mrLinks.fill(qty, remaining);
      remaining.forEach((src, k) => {
        if (!(parts[k] > EPS)) return;
        targets.forEach((i) => {
          const key = `${idOf(src.materialRequisition)}|${i}`;
          rfqShare.set(key, round((rfqShare.get(key) || 0) + toStock(parts[k], line)));
        });
      });
    });
  });

  // MRs: advance purchases still to buy (requested), approved Job Card MRs (wanted), Job Card MRs waiting (waiting)
  const considered = mrs.filter((mr) => idOf(mr._id) !== excluded);
  const cover = await reorderCover.coverOf(considered.filter((mr) => isApprovedMr(mr) || isClosedJobMr(mr)), session);
  considered.forEach((mr) => {
    const mrId = idOf(mr._id);
    const covered = cover.get(mrId) || [];
    const doc = { _id: mrId, number: mr.requisitionNo, status: mr.mrStatus };
    const jobDemand = isJobDemand(mr);
    if (mr.mrStatus === MR_STATUS.CLOSED) {
      // A closed advance purchase buys nothing more (what its POs still bring is on order, then free stock)
      if (!isClosedJobMr(mr)) return;
      // A closed Job Card MR: the goods held for it + its share still open on POs, at most what it still has to issue
      const left = new Map();
      const held = new Map();
      (mr.items || []).forEach((line, index) => {
        const targets = targetsOf(line);
        const qty = toStock(Math.max(0, allowedQty(line) - num(covered[index]) - num(line.issuedQty)), line);
        const claim = num(allocation.claims.get(stockReservation.lineKey(mrId, index)));
        targets.forEach((i) => {
          left.set(i, round((left.get(i) || 0) + qty));
          held.set(i, round((held.get(i) || 0) + claim));
        });
      });
      left.forEach((qty, i) => add(i, 'wantedByApproved', 'wanted', doc, Math.min(qty, round((held.get(i) || 0) + (poShare.get(`${mrId}|${i}`) || 0)))));
      return;
    }
    const approved = isApprovedMr(mr);
    const waiting = !approved && WAITING.includes(mr.mrStatus);
    if (jobDemand && !approved && !waiting) return; // a Job Card draft asks for nothing yet
    // Advance purchase, per item: still to buy = as allowed − re-order cover − ordered − in its RFQs
    const advance = new Map();
    // Approved Job Card MR, per item: still to issue − the stock held for it (then − on POs − in RFQs, below)
    const toBuy = new Map();
    (mr.items || []).forEach((line, index) => {
      const targets = targetsOf(line);
      if (!targets.length) return;
      const need = Math.max(0, allowedQty(line) - num(covered[index]));
      if (jobDemand) {
        const qty = toStock(Math.max(0, need - num(line.issuedQty)), line);
        targets.forEach((i) => (approved ? add(i, 'wantedByApproved', 'wanted', doc, qty) : add(i, 'waitingApproval', 'waiting', doc, qty)));
        if (approved) {
          const held = num(allocation.claims.get(stockReservation.lineKey(mrId, index)));
          targets.forEach((i) => toBuy.set(i, round((toBuy.get(i) || 0) + Math.max(0, qty - held))));
        }
        return;
      }
      targets.forEach((i) => advance.set(i, round((advance.get(i) || 0) + toStock(Math.max(0, need - num(line.poQty)), line))));
    });
    toBuy.forEach((qty, i) => {
      const key = `${mrId}|${i}`;
      add(i, 'requested', 'requested', { ...doc, kind: 'to_buy' }, Math.max(0, round(qty - (poShare.get(key) || 0) - (rfqShare.get(key) || 0))));
    });
    advance.forEach((qty, i) => {
      add(i, 'requested', 'requested', doc, Math.max(0, round(qty - (rfqShare.get(`${mrId}|${i}`) || 0))));
      // MRs raised from Low stock that are still open (whatever is left to buy on them)
      if (mr.purpose?.category === 'reorder_level' && !out[i].docs.reorderMrs.some((d) => d._id === mrId)) out[i].docs.reorderMrs.push(doc);
    });
  });

  out.forEach((r) => {
    r.projected = round(r.onHand + r.onOrder + r.inRfq + r.requested - r.wantedByApproved);
  });
  return out;
};

/** One item's breakdown (projectedFor of one) */
const projectedOf = async (item, options) => (await projectedFor([item], options))[0];

/** Only the numbers of a breakdown (what Review freezes with a decision) */
const figuresOf = (b) => Object.fromEntries(FIGURES.map((f) => [f, round(b?.[f])]));

module.exports = { projectedFor, projectedOf, figuresOf, FIGURES };
