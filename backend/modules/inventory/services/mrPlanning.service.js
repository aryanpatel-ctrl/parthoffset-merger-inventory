/**
 * RFQ planning engine of the Material Requisition (extracted from materialRequisition.service.js): per MR line,
 * what is still needed, in open RFQs, on order, received, and what still needs an RFQ (`toRfq`). The one place the
 * RFQ, PO and MR screens get these figures from; nothing is stored on the MR.
 *
 * Depends on the MR service for stock availability (reservation-aware) and Job Card paper figures; required lazily
 * (the MR service loads this module at start-up).
 */
const MaterialRequisition = require('../models').MaterialRequisition;
const VendorRFQ = require('../models').VendorRFQ;
const PurchaseOrder = require('../models').PurchaseOrder;
const mrLinks = require('./mrLinks');
const { poLabel } = require('./poLabel');
const reorderCover = require('./reorderCover');
const uom = require('./uom');
const rfqItemType = require('./rfqItemType');
const { idOf } = require('./shared');
const { allowedQty, isBlocked, isSendPending, needsSendAgain } = require('./mrLineReview');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');

const APPROVED_OPEN = {
  approvedAt: { $ne: null },
  mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] },
};

/** Where an MR's need comes from; older MRs: a Job Card means job_card, otherwise advance_purchase */
const originOf = (mr) => mr?.origin || (mr?.jobCard ? 'job_card' : 'advance_purchase');

// Whole calendar days in India time
/**
 * Per item type of an MR (one RFQ per type): { itemType, label, items, toRfq (lines still to request),
 * inRfq (lines in an open RFQ), rfqs: [{ _id, rfqNumber }] (open RFQs asking for this type) }, in a fixed order
 */
const TYPE_ORDER = ['paper', 'ink', 'films', 'packing', 'other'];
const byTypeOf = (items, openRfqs = []) => {
  const groups = new Map();
  items.forEach((i) => {
    const type = rfqItemType.typeOf(i);
    const g = groups.get(type) || { itemType: type, label: rfqItemType.labelOf(type), items: 0, toRfq: 0, inRfq: 0, rfqs: [] };
    g.items += 1;
    if (Number(i.toRfq) > 0) g.toRfq += 1;
    if (Number(i.rfqQty) > 0) g.inRfq += 1;
    groups.set(type, g);
  });
  openRfqs.forEach((r) => {
    [...new Set((r.items || []).map(rfqItemType.typeOf))].forEach((type) => {
      const g = groups.get(type);
      if (g && !g.rfqs.some((x) => String(x._id) === String(r._id))) g.rfqs.push({ _id: r._id, rfqNumber: r.rfqNumber });
    });
  });
  return [...groups.values()].sort((a, b) => TYPE_ORDER.indexOf(a.itemType) - TYPE_ORDER.indexOf(b.itemType));
};

const istDay = (d) => Math.floor((new Date(d).getTime() + 5.5 * 36e5) / 864e5);
const STILL_DELIVERING = ['draft', 'pending_approval', 'approved', 'sent_to_vendor', 'acknowledged', 'partially_received', 'supplier_rejected'];
/** The MR's open POs that deliver after its "Required by": [{ _id, poNumber, date, daysLate }] */
const latePosOf = (mr, pos) => {
  if (!mr?.requiredDate) return [];
  return (pos || [])
    .filter((po) => STILL_DELIVERING.includes(po.poStatus) && mrLinks.mrIdsOf(po).includes(String(mr._id)))
    .filter((po) => (po.items || []).some((l) => (Number(l.quantity) || 0) - (Number(l.receivedQty) || 0) - (Number(l.shortClosedQty) || 0) > 1e-9))
    .map((po) => {
      const date = po.confirmedDeliveryDate || po.expectedDeliveryDate;
      return date ? { _id: po._id, poNumber: poLabel(po), date, daysLate: istDay(date) - istDay(mr.requiredDate) } : null;
    })
    .filter((x) => x && x.daysLate > 0);
};

class MrPlanning {
  get mrService() { return require('./materialRequisition.service'); }
  get options() { return this.mrService.options; }
  getById(id) { return this.mrService.getById(id); }
  getItemsWithStockAvailability(...args) { return this.mrService.getItemsWithStockAvailability(...args); }
  jobCardPaperFigures(...args) { return this.mrService.jobCardPaperFigures(...args); }

  /**
   * Which MR line an RFQ / PO line belongs to (the same matching recomputeMrPoQty and the RFQ plan use):
   * its mrItemId (line id), else its mrItemIndex, else the same master item. Lines that carry neither
   * mrItemId nor mrItemIndex (older data, or a form that left them out) are also matched by type + name;
   * a line that has a link is never matched by name. -1 when it is not an MR item.
   */
  matchMrLine(mr, line) {
    const items = mr?.items || [];
    if (!line) return -1;
    const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    // A link is only valid for the SAME item (ERPNext compares item_code with the linked request row):
    // same master item when both have one, else same type (and same name when neither has one)
    const sameItem = (mrItem) => {
      if (!mrItem) return false;
      if (mrItem.item && line.item) return idOf(mrItem.item) === idOf(line.item);
      if (line.itemType && mrItem.itemType && line.itemType !== mrItem.itemType) return false;
      if (!mrItem.item && !line.item) return sameText(mrItem.itemName, line.itemName);
      return true;
    };
    if (line.mrItemId) {
      const byId = items.findIndex((mrItem) => mrItem._id && idOf(mrItem._id) === idOf(line.mrItemId));
      if (byId !== -1) return sameItem(items[byId]) ? byId : -1;
    }
    const index = line.mrItemIndex;
    const hasIndex = index !== undefined && index !== null;
    if (Number.isInteger(index) && items[index]) return sameItem(items[index]) ? index : -1;
    const byItem = line.item ? items.findIndex((mrItem) => mrItem.item && idOf(line.item) === idOf(mrItem.item)) : -1;
    if (byItem !== -1 || line.mrItemId || hasIndex) return byItem;
    return items.findIndex((mrItem) => mrItem.itemType === line.itemType && sameText(mrItem.itemName, line.itemName));
  }


  /**
   * RFQ plan for an approved MR: per item, how much still needs an RFQ.
   * Job Card MR: buy only the shortfall (remaining to issue minus stock).
   * Advance purchase MR (no Job Card): buy the full quantity.
   * Quantities already ordered (poQty) or in an active RFQ are subtracted, so nothing is requested twice.
   * @param {Object|string} mrOrId - MR document or id
   * @param {Object} options - excludeRfqId: ignore this RFQ (when re-validating its own update); withProjected: each
   *   item also gets its projected stock without this MR (MR page, Inventory › Review)
   */
  async getRfqPlan(mrOrId, { excludeRfqId, withProjected = false } = {}) {
    const mr = mrOrId && mrOrId._id && mrOrId.items ? mrOrId : await this.getById(mrOrId);
    const plans = await this.getRfqPlans([mr], { excludeRfqId, withProjected });
    return plans.get(String(mr._id));
  }

  /**
   * RFQ plans for many MRs with 3 queries in total (Job Card links, open RFQs, stock), instead of
   * 3+ queries per MR. Used by the MR list, Ready for RFQ and the RFQ list.
   * @param {Array} mrs - MR documents (lean or not) with items
   * @returns {Promise<Map<string, Object>>} MR id -> plan (same shape as getRfqPlan)
   */
  async getRfqPlans(mrs, { excludeRfqId, rfqs: knownRfqs, withProjected = false } = {}) {
    const plans = new Map();
    if (!mrs || mrs.length === 0) return plans;
    const ids = mrs.map((mr) => mr._id);
    // An RFQ that became a PO no longer reserves quantity: the PO does, through the MR's poQty
    const OPEN_RFQ_STATUSES_EXCLUDED = ['cancelled', 'po_generated'];
    const rfqQuery = { status: { $ne: 2 }, rfqStatus: { $nin: OPEN_RFQ_STATUSES_EXCLUDED }, ...mrLinks.ofMr(ids) };
    if (excludeRfqId) rfqQuery._id = { $ne: excludeRfqId };
    // knownRfqs: the caller already loaded these MRs' active RFQs (newest first, with items) - reuse them
    const openRfqsOf = (list) => list.filter((r) => !OPEN_RFQ_STATUSES_EXCLUDED.includes(r.rfqStatus)
      && (!excludeRfqId || String(r._id) !== String(excludeRfqId)));
    // The part of each line its debit-note re-order MRs cover (worked out from them; the MR itself is not edited)
    const cover = await reorderCover.coverOf(mrs);
    const allItems = mrs.flatMap((mr) => reorderCover.itemsWithCover(mr, cover.get(String(mr._id))));
    const [links, rfqs, stockItems, pos] = await Promise.all([
      // Raw link: a populated jobCard is null when the Job Card no longer exists,
      // which must not turn a Job Card MR into an advance purchase
      MaterialRequisition.find({ _id: { $in: ids } }).select('jobCard isReorder origin sobNo').lean(),
      knownRfqs
        ? openRfqsOf(knownRfqs)
        : VendorRFQ.find(rfqQuery).select('rfqNumber rfqStatus items awards createdAt materialRequisition materialRequisitions').sort({ createdAt: -1 }).lean(),
      this.getItemsWithStockAvailability(allItems, mrs.flatMap((mr) => (mr.items || []).map(() => mr._id))),
      // Goods already received on the MR's POs are in stock now, so they must not also count as "on order"
      PurchaseOrder.find({ ...mrLinks.ofMr(ids), status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' } })
        .select('poNumber poStatus expectedDeliveryDate confirmedDeliveryDate materialRequisition materialRequisitions items.mrItemId items.mrItemIndex items.item items.itemType items.itemName items.unit items.conversionFactor items.quantity items.receivedQty items.shortClosedQty items.sources').lean(),
    ]);
    // The RFQs' live POs (any MR): what they ordered per MR decides which MR an open award still serves (#16)
    const rfqPos = rfqs.length
      ? await PurchaseOrder.find({ linkedRfq: { $in: rfqs.map((r) => r._id) }, status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' } })
        .select('materialRequisition materialRequisitions linkedRfq items.rfqItemId items.quantity items.shortClosedQty items.sources items.mrItemId items.mrItemIndex items.item items.itemType items.itemName').lean()
      : [];
    const jobCardOf = new Map(links.map((l) => [String(l._id), l.jobCard]));
    const linkOf = new Map(links.map((l) => [String(l._id), l]));
    // Job Card changed after the MR (SAP exception style, worked out each time): its sheets vs what its MRs ask
    const jobCardPaper = await this.jobCardPaperFigures([...new Set(links.filter((l) => l.jobCard).map((l) => String(l.jobCard)))]);
    const reorderIds = new Set(links.filter((l) => l.isReorder).map((l) => String(l._id)));
    // Received quantity per MR line
    // Received quantity per MR line (a line serving several MRs: split over them in order, mrLinks)
    const receivedOnPos = (mr) => {
      const received = (mr.items || []).map(() => 0);
      pos.forEach((po) => (po.items || []).forEach((line) => {
        mrLinks.sharesOfLine(po, line, Number(line.receivedQty) || 0).forEach((share) => {
          if (share.mrId !== String(mr._id)) return;
          const index = this.matchMrLine(mr, mrLinks.lineForShare(line, share));
          if (index !== -1) received[index] += uom.qtyInUnitOf(share.qty, line, mr.items[index]);
        });
      }));
      return received;
    };


    let offset = 0;
    mrs.forEach((mr) => {
      const count = (mr.items || []).length;
      const itemsWithStock = stockItems.slice(offset, offset + count);
      offset += count;
      // A re-order (urgent MR from a debit note) buys the full quantity: the stock on hand belongs to the original MR
      const isAdvancePurchase = !jobCardOf.get(String(mr._id)) || reorderIds.has(String(mr._id));
      const mine = rfqs.filter((r) => mrLinks.mrIdsOf(r).includes(String(mr._id)));
      const received = receivedOnPos(mr);
      // Quantity in open RFQs per MR line (lines linked by mrItemId / mrItemIndex, or this MR's share of a
      // combined line; older RFQs by type + name)
      const inRfqs = (mr.items || []).map(() => 0);
      mine.forEach((rfq) => (rfq.items || []).forEach((rfqItem, rfqIndex) => {
        // Before suppliers are selected the whole line is "in RFQ". Once selected (closed), only what was
        // awarded and not yet ordered counts (#13): awards with a PO show as "on order" through the PO, and
        // the un-awarded rest is back to buy
        let lineQty = Number(rfqItem.quantity) || 0;
        if (rfq.rfqStatus === 'closed' && Array.isArray(rfq.awards)) {
          lineQty = rfq.awards.filter((a) => a.rfqItemIndex === rfqIndex && !a.purchaseOrder).reduce((t, a) => t + (Number(a.quantity) || 0), 0);
        }
        if (lineQty <= 0) return;
        // The open quantity falls on the part of the line the RFQ's POs have not ordered (#16): after a debit
        // note that part belongs to the re-order MR, not to the oldest MR on the line
        const remaining = mrLinks.remainingSources(rfq, rfqItem, rfqPos.filter((p) => String(p.linkedRfq) === String(rfq._id)));
        const parts = mrLinks.fill(lineQty, remaining);
        remaining.forEach((src, i) => {
          if (src.materialRequisition !== String(mr._id) || !(parts[i] > 0)) return;
          const index = this.matchMrLine(mr, mrLinks.lineForShare(rfqItem, { mrItemId: src.mrItemId, mrItemIndex: src.mrItemIndex }));
          // In the MR line's unit: an RFQ line may ask in the item's purchase unit (17.5 Ream = 1,750 Sheets)
          if (index !== -1) inRfqs[index] += uom.qtyInUnitOf(parts[i], rfqItem, mr.items[index]);
        });
      }));
      const items = itemsWithStock.map((item, index) => {
        // What the line still needs: its quantity (as the approver allowed it: less when cut, 0 when rejected) less
        // what its debit-note re-order MRs cover
        const quantity = Math.max(0, allowedQty(item) - (Number(item.replacedQty) || 0));
        const remainingToIssue = Math.max(0, quantity - (item.issuedQty || 0));
        // Three kinds of line:
        //  - Job Card MR: stock (its reservation + free) covers what it can, the rest is short
        //  - re-order / Sales Order MR (issued to a job, but buys its full quantity): only what its own POs
        //    delivered covers it, free stock does not
        //  - advance purchase (nothing issued against it): the full quantity is bought, stock is not counted
        const keepsOwnOnly = isAdvancePurchase && (!!jobCardOf.get(String(mr._id)) || linkOf.get(String(mr._id))?.origin === 'sales_order');
        const need = keepsOwnOnly
          ? Math.max(0, remainingToIssue - (item.reservedQty || 0))
          : isAdvancePurchase ? quantity : Math.max(0, remainingToIssue - (item.availableStock || 0));
        const rfqQty = inRfqs[index] || 0;
        // What is still to arrive is "on order" (received goods are in stock already); an advance purchase
        // counts everything ordered, since its goods go to free stock and nothing is issued against it
        const onOrder = isAdvancePurchase && !keepsOwnOnly ? (item.poQty || 0) : Math.max(0, (item.poQty || 0) - (received[index] || 0));
        // A closed MR buys nothing more; a line on hold (or resubmitted, waiting for review) is not bought until the
        // approver decides it. toBuy: what is still to buy; toRfq: what can go to an RFQ / PO now, i.e. only once the
        // line was sent for RFQ from Inventory > Review (sendPending: approved, not sent yet)
        // required: what the line needs to buy whatever its decision (the approver sees it for a held or resubmitted
        // line too, to decide); toBuy: what may be bought now (0 while on hold / waiting for review)
        const required = mr.mrStatus === MR_STATUS.CLOSED ? 0 : Math.max(0, need - onOrder - rfqQty);
        const toBuy = isBlocked(item) ? 0 : required;
        // A line stock covered when it was approved (it never waited for a Send) that needs buying now (that stock
        // went to an older MR): it waits for the approver's Send for RFQ (Review step 3), never straight to the RFQ list
        const sendAgain = needsSendAgain(item, toBuy);
        const sendPending = isSendPending(item) || sendAgain;
        const toRfq = sendPending ? 0 : toBuy;
        // receivedQty: accepted on posted GRNs of this MR's POs (PO line receivedQty), e.g. "advance purchase received"
        return { ...item, index, need, rfqQty, onOrder, required, toBuy, toRfq, sendPending, sendAgain, receivedQty: received[index] || 0 };
      });
      plans.set(String(mr._id), {
        items,
        rfqs: mine.map((r) => ({ _id: r._id, rfqNumber: r.rfqNumber, rfqStatus: r.rfqStatus, createdAt: r.createdAt })),
        summary: {
          requisitionNo: mr.requisitionNo,
          isAdvancePurchase,
          hasJobCard: !isAdvancePurchase,
          // job_card / sales_order (no Job Card yet: buys the full quantity, kept for the order) / advance_purchase
          origin: originOf(linkOf.get(String(mr._id)) || mr),
          sobNo: linkOf.get(String(mr._id))?.sobNo || null,
          totalItems: items.length,
          itemsToRfq: items.filter((i) => i.toRfq > 0).length,
          // Approved lines waiting for Send for RFQ that still need buying
          itemsToSend: items.filter((i) => i.sendPending && i.toBuy > 0).length,
          // One RFQ per item type: per type, the lines still to request and the open RFQs that already ask for it
          byType: byTypeOf(items, mine),
          isApproved: !!mr.approvedAt && [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus),
          // POs still to deliver whose date (promised, else expected) is after this MR's "Required by"
          latePos: latePosOf(mr, pos),
          // { need, requested, excess, more } paper sheets of its Job Card, or null
          jobCardPaper: jobCardOf.get(String(mr._id)) ? jobCardPaper.get(String(jobCardOf.get(String(mr._id)))) || null : null,
        },
      });
    });
    await this.attachReorderLinks(mrs, plans);
    if (withProjected) await this.attachProjected(mrs, plans);
    return plans;
  }

  /**
   * Projected stock per item, without the MR itself (projectedStock.service, user decision 2026-10-26): what the rest
   * of the factory leaves of the item once the documents raised are done. plan.items[i].projected = the breakdown
   * in the item's stock unit (unit) with the documents behind each figure, and the projected figure in the line's own
   * unit (inLineUnit). Inventory › Review shows it next to Available and freezes it with the decision (stockAtReview).
   */
  async attachProjected(mrs, plans) {
    const projectedStock = require('./projectedStock.service');
    for (const mr of mrs) {
      const plan = plans.get(String(mr._id));
      if (!plan) continue;
      // eslint-disable-next-line no-await-in-loop
      const rows = await projectedStock.projectedFor(mr.items || [], { excludeMrId: mr._id });
      plan.items = plan.items.map((line, i) => {
        const p = rows[i];
        if (!p) return line;
        const f = Number(line.conversionFactor) || 1;
        return { ...line, projected: { ...p, unit: line.stockUom || line.unit || p.unit, inLineUnit: Math.round((p.projected / f) * 1e6) / 1e6 } };
      });
    }
  }

  /**
   * Debit-note re-orders, both ways, so the screens can say where a quantity went:
   *  - a re-order MR: plan.reorderOf = the MR it re-orders for, the return / debit note, the failed PO and its RFQ
   *    (whose runner-up quotes the new RFQ carries over)
   *  - an original MR: per line, reorders = [{ _id, requisitionNo, mrStatus, quantity }] handed to re-order MRs
   */
  async attachReorderLinks(mrs, plans) {
    const ids = mrs.map((mr) => mr._id);
    const [origins, children] = await Promise.all([
      MaterialRequisition.find({ _id: { $in: ids }, isReorder: true, sourcePurchaseReturn: { $exists: true } })
        .select('parentRequisition sourcePurchaseReturn')
        .populate('parentRequisition', 'requisitionNo')
        .populate({
          path: 'sourcePurchaseReturn',
          select: 'returnNumber purchaseOrder debitNote',
          populate: [
            { path: 'purchaseOrder', select: 'poNumber linkedRfq', populate: { path: 'linkedRfq', select: 'rfqNumber' } },
            { path: 'debitNote', select: 'debitNoteNumber' },
          ],
        })
        .lean(),
      MaterialRequisition.find({ parentRequisition: { $in: ids }, isReorder: true, status: { $ne: STATUS.DELETED }, mrStatus: { $ne: MR_STATUS.CANCELLED } })
        .select('requisitionNo parentRequisition mrStatus items.item items.itemType items.itemName items.quantity items.unit')
        .lean(),
    ]);
    const ref = (doc, field) => (doc && doc._id ? { _id: doc._id, [field]: doc[field] } : null);
    // Order-increase MRs (the sales order grew): the main MR and its RFQ, whose quotes Create PO / RFQ can reuse
    const increases = await MaterialRequisition.find({ _id: { $in: ids }, 'supplementaryReason.category': 'order_increase', parentRequisition: { $exists: true } })
      .select('parentRequisition items orderIncrease')
      .populate('parentRequisition', 'requisitionNo')
      .lean();
    const vendorRFQService = increases.length ? require('./vendorRFQ.service') : null;
    for (const inc of increases) {
      const plan = plans.get(String(inc._id));
      if (!plan) continue;
      // eslint-disable-next-line no-await-in-loop
      const rfq = await vendorRFQService.orderIncreaseRfq(inc);
      plan.orderIncreaseOf = { mr: ref(inc.parentRequisition, 'requisitionNo'), rfq: ref(rfq, 'rfqNumber'), orderIncrease: inc.orderIncrease || null };
    }
    origins.forEach((o) => {
      const plan = plans.get(String(o._id));
      if (!plan) return;
      const pr = o.sourcePurchaseReturn || null;
      const po = pr?.purchaseOrder || null;
      plan.reorderOf = {
        mr: ref(o.parentRequisition, 'requisitionNo'),
        purchaseReturn: ref(pr, 'returnNumber'),
        debitNote: ref(pr?.debitNote, 'debitNoteNumber'),
        purchaseOrder: ref(po, 'poNumber'),
        rfq: ref(po?.linkedRfq, 'rfqNumber'),
      };
    });
    mrs.forEach((mr) => {
      const plan = plans.get(String(mr._id));
      if (!plan) return;
      const mine = children.filter((c) => String(c.parentRequisition) === String(mr._id));
      plan.items = plan.items.map((line) => {
        const reorders = mine.flatMap((c) => (c.items || [])
          .filter((cl) => mrLinks.sameItem(cl, line))
          .map((cl) => ({ _id: c._id, requisitionNo: c.requisitionNo, mrStatus: c.mrStatus, quantity: Number(cl.quantity) || 0 })));
        return reorders.length ? { ...line, reorders } : line;
      });
    });
  }

  /**
   * Approved MRs that still have items needing an RFQ (Vendor RFQ > Ready for RFQ)
   * @param {Object} query - page, limit, search (MR number)
   */
  async getReadyForRfq(query = {}) {
    const { page, limit } = parsePagination(query);
    const ready = await this.listReadyForRfq({ search: query.search });
    const start = (page - 1) * limit;
    return {
      data: ready.slice(start, start + limit),
      pagination: buildPaginationResponse(ready.length, page, limit),
    };
  }

  /**
   * All approved MRs that still have quantities to request (oldest approval first), unpaginated.
   * Used by the Vendor RFQ list to show them as "Waiting for RFQ" rows.
   * @param {Object} options - { search } matched on MR number or item name;
   *                           light: populate only approvedBy name (RFQ list rows)
   */
  async listReadyForRfq({ search, light = false } = {}) {
    // Lines not sent for RFQ yet have toRfq 0 in the plan, so only what was sent shows (per line)
    const dbQuery = { status: { $ne: STATUS.DELETED }, ...APPROVED_OPEN };
    if (search) {
      const pattern = escapeRegex(String(search).trim());
      dbQuery.$or = [
        { requisitionNo: { $regex: pattern, $options: 'i' } },
        { 'items.itemName': { $regex: pattern, $options: 'i' } },
      ];
    }

    // light: the RFQ list's "Waiting for RFQ" rows only show the approver's name
    const populate = light
      ? [{ path: 'approvedBy', select: 'name' }]
      : this.options.defaultPopulate.filter((p) => typeof p === 'object' && p.path !== 'items.item');
    const mrs = await MaterialRequisition.find(dbQuery)
      .populate(populate)
      .sort({ approvedAt: 1 })
      .lean();

    const plans = await this.getRfqPlans(mrs);
    return mrs
      .map((mr) => ({ mr, plan: plans.get(String(mr._id)) }))
      .filter(({ plan }) => plan && plan.summary.itemsToRfq > 0)
      .map(({ mr, plan }) => ({ ...mr, rfqPlanSummary: plan.summary, openRfqs: plan.rfqs, reorderOf: plan.reorderOf || null, orderIncreaseOf: plan.orderIncreaseOf || null }));
  }
}

module.exports = new MrPlanning();
module.exports.APPROVED_OPEN = APPROVED_OPEN;
module.exports.originOf = originOf;
