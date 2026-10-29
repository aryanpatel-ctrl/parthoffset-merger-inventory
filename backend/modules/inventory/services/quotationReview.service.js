const mongoose = require('mongoose');
const { QuotationReview, VendorRFQ, VendorQuote, PurchaseOrder, InventorySettings } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { hasPermission, missingOwnRight } = require('../../../core/utils/hasPermission');
const logger = require('../../../core/utils/logger');
const withTransaction = require('../../../core/utils/withTransaction');
const { paginate, escapeRegex } = require('../../../core/utils/queryBuilder');
const { QUOTATION_REVIEW_STATUS: QR, RFQ_STATUS, PO_STATUS, STATUS, HTTP_STATUS } = require('../../../core/config/constants');
const { supplierSnapshot, supplierOf } = require('./partySnapshot');

/**
 * Quotation Review (comparative statement, CS-YYYY-NNNN; user decisions 2026-10-25).
 *
 *   buyer:    RFQ steps Draft → Sent → Responses as before; Compare is view-only, its action is "Send for Quotation
 *             Review" (sendForReview). The buyer no longer selects a supplier on the RFQ.
 *   reviewer: sees the same comparison (frozen on the CS), selects the supplier(s) (single / split award / undo:
 *             the RFQ's own selection, run here in the CS transaction), then Send for PO (draft POs, the RFQ's own
 *             generate-po). The buyer completes and sends the PO.
 *
 * Statuses: pending_review → selected → sent_for_po; pending_review → returned (sent back: the buyer may change the
 * quotations and send again, same CS, version + 1); pending_review / selected / returned → cancelled.
 * While pending_review or selected the RFQ is locked (VendorRFQ.quotationReviewLock): its quotations, suppliers,
 * validity and deadline cannot change and it cannot be cancelled (assertQuotesUnlocked, called by those actions).
 *
 * After Send for PO the CS status follows the RFQ (deriveStatus, also when a PO changes the RFQ: syncFromRfq):
 *   - every award has its PO, or an award's PO was cancelled (open quantity to re-award / release) → sent_for_po
 *   - an award waits for its PO (a draft PO deleted, a re-award made, a quotation skipped as expired) → selected
 *     (Send for PO again; the RFQ is locked again)
 *   - nothing awarded any more (the only award released to a new RFQ) → pending_review (another supplier may be
 *     selected for what the MR still needs, or the CS cancelled)
 * Setting quotation_review_required (missing row: on, unless QUOTATION_REVIEW_DEFAULT=off) makes the RFQ's own
 * select / undo / generate-po / re-award / drop-award refuse direct calls. The person who sent the CS decides on it
 * only with the own right quotationReview_approveOwn ("Review own quotation"; by role, user decision 2026-10-25).
 */

const LOCKING = [QR.PENDING_REVIEW, QR.SELECTED];
const STATUS_LABELS = { pending_review: 'Pending review', selected: 'Supplier selected', sent_for_po: 'Sent for PO', returned: 'Sent back', cancelled: 'Cancelled' };
const REVIEWABLE_RFQ = [RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED];

const rfqService = () => require('./vendorRFQ.service');
const logCommunication = (...args) => require('./rfqCommunication.service').logCommunication(...args);
const Supplier = () => mongoose.model('Supplier');
const oid = (v) => new mongoose.Types.ObjectId(String(v?._id || v));
const isOn = (v) => v === true || v === 'true';
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const labelOf = (status) => STATUS_LABELS[status] || status;
// In a sentence: "is sent for PO", "is pending review"
const inText = (status) => { const l = labelOf(status); return l.charAt(0).toLowerCase() + l.slice(1); };

/** A quotation line that can be ordered: available, with a quantity and a price (as the RFQ service) */
const isOrderableLine = (line) => line && line.isAvailable !== false && (Number(line.quotedQty) || 0) > 0 && (Number(line.rate) || 0) > 0;
/** A quote "valid until" a date stays valid for that whole day (India time), as the RFQ service */
const isPastValidityDay = (validUntil) => {
  if (!validUntil) return false;
  const day = new Date(validUntil).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return new Date(`${day}T23:59:59.999+05:30`) < new Date();
};
/** Released RFQ (its only award dropped after the PO was cancelled): closed with nothing awarded (as the RFQ service) */
const isReleased = (rfq) => rfq?.rfqStatus === RFQ_STATUS.CLOSED && !(rfq.awards || []).length && !rfq.purchaseOrderGenerated;

/** A write conflict that outlived the transaction's retries is a 409 "reload", not a 500 */
const asConflict = (error) => {
  const transient = error && (error.code === 112 || (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError')));
  return transient ? ApiError.conflict('The Quotation Review changed in the meantime (someone acted on it at the same moment). Reload and try again.') : error;
};

/**
 * The CS status the RFQ's awards imply (see the header): null when the RFQ is cancelled
 */
const deriveStatus = (rfq) => {
  if (!rfq || rfq.rfqStatus === RFQ_STATUS.CANCELLED) return null;
  const awards = rfq.awards || [];
  if (!awards.length) return QR.PENDING_REVIEW;
  if (awards.some((a) => !a.purchaseOrder && !a.releasedFrom)) return QR.SELECTED;
  return QR.SENT_FOR_PO;
};

// A live CS in these statuses holds the RFQ on the review's side (a CS sent back is the buyer's again)
const HANDED_OFF = ['pending_review', 'selected', 'sent_for_po'];

class QuotationReviewService {
  // ------------------------------------------------------------------ settings

  /** Setting quotation_review_required; a missing row is on, unless QUOTATION_REVIEW_DEFAULT=off (the tests) */
  async reviewRequired(session = null) {
    const query = InventorySettings.findOne({ settingKey: 'quotation_review_required', status: { $ne: STATUS.DELETED } }).select('settingValue').lean();
    if (session) query.session(session);
    const row = await query;
    if (!row) return process.env.QUOTATION_REVIEW_DEFAULT !== 'off';
    return isOn(row.settingValue);
  }

  /** The sender of a CS may also decide on it only with the own right (null: allowed, else the missing right) */
  async selfReviewRefusal(cs, userId) {
    return missingOwnRight(userId, 'quotationReview', !!userId && String(cs.sentBy?._id || cs.sentBy) === String(userId));
  }

  // ------------------------------------------------------------------ guards used by the RFQ side

  /**
   * The RFQ's own award actions (select-quote, undo-selection, generate-po, reaward, drop-award) called directly
   * (not by this service): refused while review is required. An RFQ whose supplier was selected before Quotation
   * Review existed (no CS at all) keeps its direct undo / generate-po / re-award / drop-award, so work in progress at
   * the switch is not stuck; a new selection always goes through a CS.
   */
  async assertDirectAllowed(rfqId, action) {
    const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: STATUS.DELETED } }).select('rfqNumber').lean();
    if (!rfq) return; // the action answers "not found"
    // A live CS (not cancelled) decides on its RFQ whatever the setting (it may have been switched off meanwhile):
    // a direct award would leave the CS behind, its RFQ locked. The reviewer finishes or cancels it.
    const live = await QuotationReview.findOne({ openFor: rfq._id }).select('csNumber status').lean();
    if (live) throw ApiError.badRequest(`On ${rfq.rfqNumber} the supplier is selected in Quotation Review: send it for review (${live.csNumber}).`);
    if (!(await this.reviewRequired())) return;
    const cs = await QuotationReview.findOne({ vendorRFQ: rfq._id }).sort({ createdAt: -1 }).select('csNumber status').lean();
    if (action !== 'select' && !cs) return;
    throw ApiError.badRequest(`On ${rfq.rfqNumber} the supplier is selected in Quotation Review: send it for review${cs ? ` (${cs.csNumber})` : ''}.`);
  }

  /**
   * Refuse a change to an RFQ's quotations / suppliers / validity / deadline / its cancel while a CS holds it
   * (pending review or a supplier selected). Inside the caller's transaction when given: the RFQ is written
   * (reviewGuardRev), so a send-for-review at the same moment conflicts and runs again, seeing this change.
   */
  async assertQuotesUnlocked(rfqId, { session = null } = {}) {
    const id = oid(rfqId);
    const res = await VendorRFQ.collection.updateOne({ _id: id, quotationReviewLock: null }, { $inc: { reviewGuardRev: 1 } }, session ? { session } : {});
    if (res.matchedCount) return;
    const query = VendorRFQ.findById(id).select('rfqNumber quotationReviewLock');
    if (session) query.session(session);
    const rfq = await query.lean();
    if (!rfq || !rfq.quotationReviewLock) return; // not found: the caller answers
    const csQuery = QuotationReview.findById(rfq.quotationReviewLock).select('csNumber');
    if (session) csQuery.session(session);
    const cs = await csQuery.lean();
    throw ApiError.badRequest(`${rfq.rfqNumber} is in Quotation Review ${cs?.csNumber || ''}; the reviewer can send it back.`.replace(' ;', ';'));
  }

  /** Lock (csId) or unlock (null) the RFQ's quotations; always bumps reviewGuardRev (same transaction) */
  async setLock(rfqId, csId, session) {
    const update = csId ? { $set: { quotationReviewLock: oid(csId) } } : { $unset: { quotationReviewLock: '' } };
    await VendorRFQ.collection.updateOne({ _id: oid(rfqId) }, { ...update, $inc: { reviewGuardRev: 1 } }, { session });
  }

  /**
   * A PO changed the RFQ's awards (cancelled, draft deleted, closed short, amended, a line removed): the RFQ's live
   * CS follows (deriveStatus) and the lock with it. Called inside the PO's transaction.
   */
  async syncFromRfq(rfqId, session, { by = null } = {}) {
    if (!rfqId) return;
    const cs = await QuotationReview.findOne({ openFor: oid(rfqId), status: { $in: [QR.SELECTED, QR.SENT_FOR_PO] } }).session(session);
    if (!cs) return;
    const rfq = await VendorRFQ.findById(rfqId).select('rfqNumber rfqStatus awards purchaseOrderGenerated purchaseOrders').session(session).lean();
    // The RFQ's live POs belong to the CS too (an amendment takes a cancelled PO's award back): listed on the CS and
    // naming it
    const poIds = (rfq?.purchaseOrders || []).map(String);
    const known = new Set((cs.purchaseOrders || []).map(String));
    const added = poIds.filter((p) => !known.has(p));
    if (poIds.length) await PurchaseOrder.updateMany({ _id: { $in: poIds.map(oid) }, quotationReview: null }, { $set: { quotationReview: cs._id } }, { session });
    const next = deriveStatus(rfq);
    if (added.length) cs.purchaseOrders = [...(cs.purchaseOrders || []), ...added.map(oid)];
    if (!next || next === cs.status) {
      if (added.length) await cs.save({ session });
      return;
    }
    const why = {
      [QR.SELECTED]: 'An award waits for its purchase order again (a draft PO was deleted or a line removed): send it for PO again.',
      [QR.PENDING_REVIEW]: 'Nothing is awarded on the RFQ any more: select a supplier again or cancel the review.',
      [QR.SENT_FOR_PO]: 'Every award has its purchase order.',
    }[next];
    cs.history.push({ type: 'status_changed', by, at: new Date(), comment: `${labelOf(cs.status)} → ${labelOf(next)}: ${why}`, version: cs.version });
    cs.status = next;
    await cs.save({ session });
    await this.setLock(rfqId, LOCKING.includes(next) ? cs._id : null, session);
  }

  // ------------------------------------------------------------------ the frozen comparison

  /**
   * The comparison as the buyer sees it now, frozen: per RFQ line every quotation's quantity, rate, GST, amount,
   * delivery, validity, lowest flag; per supplier the totals, charges, landed total, lowest flag; the suppliers as they
   * are now (partySnapshot). Quotations that lost their award (failed supplier) are left out: they cannot be selected.
   */
  async buildSnapshot(rfq, quotes, { version, at, session }) {
    const { rfqLineIndex } = rfqService();
    const live = quotes.filter((q) => !q.awardWithdrawn?.at);
    const ids = [...new Set(live.map((q) => String(q.supplier)))];
    const masters = await Supplier().find({ _id: { $in: ids } }).select('supplierName gstNo gstRegistrationType officeAddress city state pincode email').session(session).lean();
    const copies = new Map(masters.map((s) => [String(s._id), supplierSnapshot(s, {}, at)]));
    const nameOf = (q) => copies.get(String(q.supplier))?.name || supplierOf(q).name || 'Supplier';

    const lineOf = (q, index) => {
      const position = (q.items || []).findIndex((l, i) => rfqLineIndex(rfq, l, i) === index);
      return position === -1 ? null : q.items[position];
    };
    const lines = (rfq.items || []).map((item, index) => {
      const cells = live.map((q) => {
        const line = lineOf(q, index);
        if (!line) return null;
        const available = isOrderableLine(line);
        const qty = Number(line.quotedQty) || 0;
        const rate = Number(line.rate) || 0;
        const alternate = line.hasAlternateSpec ? [line.offeredGsm ? `${line.offeredGsm} GSM` : '', line.offeredSizeLength && line.offeredSizeWidth ? `${line.offeredSizeLength} × ${line.offeredSizeWidth}` : '', line.alternateSpecReason || ''].filter(Boolean).join(' · ') || 'Alternate specification' : undefined;
        return {
          quoteId: q._id, quoteNumber: q.quoteNumber, supplier: q.supplier, supplierName: nameOf(q),
          quotedQty: qty, rate, gstPercent: Number(line.gstPercent) || 0,
          amount: r2(Number.isFinite(Number(line.amount)) && line.amount !== null ? Number(line.amount) : qty * rate),
          deliveryDays: Number.isFinite(Number(line.deliveryDays)) && line.deliveryDays !== null ? Number(line.deliveryDays) : undefined,
          validUntil: q.validUntil, expired: isPastValidityDay(q.validUntil), available, lowest: false, alternate,
        };
      }).filter(Boolean);
      // Lowest rate among the valid offers (all offers when every one has expired)
      const valid = cells.filter((c) => c.available && !c.expired);
      const pool = valid.length ? valid : cells.filter((c) => c.available);
      const min = pool.length ? Math.min(...pool.map((c) => c.rate)) : null;
      pool.forEach((c) => { c.lowest = min !== null && Math.abs(c.rate - min) < 1e-9; });
      return { rfqItemIndex: index, rfqItemId: item._id, itemName: item.itemName, itemType: item.itemType, unit: item.unit, quantity: r6(item.quantity), quotes: cells };
    });

    const suppliers = live.map((q) => {
      const priced = (q.items || []).filter(isOrderableLine);
      const days = priced.map((l) => Number(l.deliveryDays)).filter((d) => Number.isFinite(d));
      const charges = r2((Number(q.freightCharges) || 0) + (Number(q.packingCharges) || 0) + (Number(q.otherCharges) || 0));
      return {
        supplier: q.supplier, supplierName: nameOf(q), supplierSnapshot: copies.get(String(q.supplier)),
        quoteId: q._id, quoteNumber: q.quoteNumber,
        subtotal: r2(q.subtotal), gstAmount: r2(q.totalGst), charges, grandTotal: r2(q.grandTotal),
        landedTotal: r2(Number.isFinite(Number(q.landedTotal)) && q.landedTotal !== null ? q.landedTotal : q.grandTotal),
        // Complete = prices every line for the full RFQ quantity (quotes are in the RFQ line's unit): a quote for part of
        // the quantity totals less only because it covers less, so it is never the "lowest"
        complete: (rfq.items || []).every((it, i) => isOrderableLine(lineOf(q, i)) && Number(lineOf(q, i).quotedQty) >= (Number(it.quantity) || 0) - 1e-9),
        lowest: false,
        deliveryDays: days.length ? Math.max(...days) : undefined,
        validUntil: q.validUntil, expired: isPastValidityDay(q.validUntil), paymentTerms: q.paymentTerms || undefined,
      };
    });
    // Lowest: the same rule as the buyer's comparison grid (quoteCompare.lowestCompleteTotal): the smallest grand
    // total among the quotations that price every line for its full quantity, when at least two quotations are in
    const quotedIn = suppliers.filter((s) => s.grandTotal > 0);
    const candidates = quotedIn.length >= 2 ? quotedIn.filter((s) => s.complete) : [];
    const best = candidates.length ? Math.min(...candidates.map((s) => s.grandTotal)) : null;
    candidates.forEach((s) => { s.lowest = best !== null && Math.abs(s.grandTotal - best) < 0.005; });
    return { at, version, lines, suppliers };
  }

  // ------------------------------------------------------------------ buyer: send for review

  /**
   * Send an RFQ's quotations for review: a new CS, or the CS sent back to the buyer as its next version (new frozen
   * comparison; the earlier one kept). The RFQ must have a recorded quotation, be open for quotations (or released),
   * have no award and no live PO, and not already be in review. The RFQ is locked in the same transaction.
   */
  async sendForReview(rfqId, userId, { remarks } = {}) {
    const text = String(remarks || '').trim();
    const csId = await withTransaction(async (session) => {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: STATUS.DELETED } }).session(session).lean();
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      const n = rfq.rfqNumber;
      const released = isReleased(rfq);
      if (!REVIEWABLE_RFQ.includes(rfq.rfqStatus) && !released) {
        const why = {
          draft: `${n} has not been sent to suppliers yet`,
          cancelled: `${n} is cancelled`,
          closed: `a supplier is already selected on ${n}`,
          po_generated: `${n} already has its purchase orders`,
        }[rfq.rfqStatus] || `${n} is ${rfq.rfqStatus}`;
        throw ApiError.badRequest(`It cannot be sent for Quotation Review: ${why}.`);
      }
      if ((rfq.awards || []).length) throw ApiError.badRequest(`A supplier is already selected on ${n}: it cannot be sent for Quotation Review again.`);
      const livePo = await PurchaseOrder.findOne({ linkedRfq: rfq._id, status: { $ne: STATUS.DELETED }, poStatus: { $ne: PO_STATUS.CANCELLED } }).select('poNumber').session(session).lean();
      if (livePo) throw ApiError.badRequest(`${livePo.poNumber || 'A draft PO'} was made from ${n}: it cannot be sent for Quotation Review.`);
      const open = await QuotationReview.findOne({ openFor: rfq._id }).session(session);
      if (rfq.quotationReviewLock || (open && open.status !== QR.RETURNED)) {
        const which = open || await QuotationReview.findById(rfq.quotationReviewLock).session(session);
        throw ApiError.badRequest(`${n} is already in Quotation Review${which ? ` ${which.csNumber} (${inText(which.status)})` : ''}.`);
      }
      const quotes = (await VendorQuote.find({ vendorRFQ: rfq._id, status: { $ne: STATUS.DELETED } }).session(session).lean()).filter((q) => !q.awardWithdrawn?.at);
      if (!quotes.length) throw ApiError.badRequest(`No quotation is recorded on ${n} yet: record at least one before sending it for Quotation Review.`);

      const at = new Date();
      const version = open ? (open.version || 1) + 1 : 1;
      const snapshot = await this.buildSnapshot(rfq, quotes, { version, at, session });
      let cs = open;
      if (cs) {
        if (cs.snapshot) cs.previousSnapshots.push(cs.snapshot.toObject ? cs.snapshot.toObject() : cs.snapshot);
        Object.assign(cs, { snapshot, version, status: QR.PENDING_REVIEW, sentBy: userId, sentAt: at, remarks: text || undefined, updatedBy: userId });
        cs.history.push({ type: 'sent_for_review', by: userId, at, comment: text || undefined, version });
        await cs.save({ session });
      } else {
        const csNumber = await QuotationReview.generateCsNumber(session);
        const mrIds = [...new Set([rfq.materialRequisition, ...(rfq.materialRequisitions || [])].filter(Boolean).map(String))];
        const mrs = mrIds.length ? await mongoose.model('MaterialRequisition').find({ _id: { $in: mrIds } }).select('requisitionNo').session(session).lean() : [];
        [cs] = await QuotationReview.create([{
          csNumber, vendorRFQ: rfq._id, openFor: rfq._id, rfqNumber: n,
          materialRequisitions: mrs.map((m) => m._id), requisitionNos: mrs.map((m) => m.requisitionNo),
          status: QR.PENDING_REVIEW, version, sentBy: userId, sentAt: at, remarks: text || undefined, snapshot,
          history: [{ type: 'sent_for_review', by: userId, at, comment: text || undefined, version }],
          createdBy: userId, updatedBy: userId,
        }], { session });
      }
      // Claim the RFQ: only when nothing changed since it was read (a quotation / supplier change or a second send at
      // the same moment conflicts here and the transaction runs again, seeing it)
      const claimed = await VendorRFQ.collection.updateOne(
        { _id: rfq._id, status: { $ne: STATUS.DELETED }, rfqStatus: rfq.rfqStatus, quotationReviewLock: null, 'awards.0': { $exists: false }, responseRev: rfq.responseRev ?? null, reviewGuardRev: rfq.reviewGuardRev ?? null },
        { $set: { quotationReviewLock: cs._id }, $inc: { responseRev: 1, reviewGuardRev: 1 } },
        { session }
      );
      if (!claimed.matchedCount) throw ApiError.conflict(`${n} changed in the meantime (a quotation or supplier changed, or it was sent for review). Reload and try again.`);
      await logCommunication(rfq._id, [{ type: 'qr_sent', by: userId, detail: `Sent for Quotation Review ${cs.csNumber}${version > 1 ? ` (version ${version})` : ''} · ${quotes.length} quotation${quotes.length === 1 ? '' : 's'}${text ? `: ${text}` : ''}` }], session);
      return cs._id;
    }).catch((error) => { throw asConflict(error); });
    logger.info('RFQ sent for Quotation Review', { rfqId, csId, userId });
    return this.getById(csId, userId);
  }

  // ------------------------------------------------------------------ reading

  async getAll(query = {}) {
    const { page, limit, search, status } = query;
    const filter = {};
    if (status && status !== 'all') {
      const wanted = String(status).split(',').map((s) => s.trim()).filter(Boolean);
      filter.status = { $in: wanted.filter((s) => Object.values(QR).includes(s)) };
    }
    if (search && String(search).trim()) {
      const pattern = escapeRegex(String(search).trim());
      filter.$or = [{ csNumber: { $regex: pattern, $options: 'i' } }, { rfqNumber: { $regex: pattern, $options: 'i' } }, { requisitionNos: { $regex: pattern, $options: 'i' } }, { selectedSuppliers: { $regex: pattern, $options: 'i' } }];
    }
    const { skip, limit: limitNum } = paginate(page, limit);
    const [docs, total] = await Promise.all([
      QuotationReview.find(filter)
        .select('-previousSnapshots -history -snapshot.lines')
        .populate('vendorRFQ', 'rfqNumber')
        .populate('materialRequisitions', 'requisitionNo')
        .populate('sentBy', 'name')
        .populate({ path: 'purchaseOrders', select: 'poNumber poStatus', match: { status: { $ne: 2 } } })
        .sort({ sentAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      QuotationReview.countDocuments(filter),
    ]);
    const rows = docs.map((cs) => {
      const suppliers = cs.snapshot?.suppliers || [];
      const lowest = suppliers.filter((s) => s.lowest).map((s) => s.grandTotal);
      return {
        _id: cs._id,
        csNumber: cs.csNumber,
        status: cs.status,
        vendorRFQ: cs.vendorRFQ ? { _id: cs.vendorRFQ._id, rfqNumber: cs.vendorRFQ.rfqNumber } : { _id: null, rfqNumber: cs.rfqNumber },
        materialRequisitions: (cs.materialRequisitions || []).map((m) => ({ _id: m._id, requisitionNo: m.requisitionNo })),
        sentBy: cs.sentBy ? { _id: cs.sentBy._id, name: cs.sentBy.name } : null,
        sentAt: cs.sentAt,
        suppliersCount: suppliers.length,
        lowestTotal: lowest.length ? Math.min(...lowest) : null,
        selectedSuppliers: cs.selectedSuppliers || [],
        purchaseOrders: (cs.purchaseOrders || []).map((p) => ({ _id: p._id, poNumber: p.poNumber || null, poStatus: p.poStatus })),
        version: cs.version,
      };
    });
    return { data: rows, pagination: { page: parseInt(page, 10) || 1, limit: limitNum, total, pages: Math.ceil(total / limitNum) } };
  }

  async counts() {
    const rows = await QuotationReview.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
    return Object.fromEntries(Object.values(QR).map((s) => [s, rows.find((r) => r._id === s)?.n || 0]));
  }

  /** The CS, the live RFQ (as GET /rfq/:id), its quotations as the compare uses them, and whether this user may select */
  async getById(id, userId = null) {
    const cs = await QuotationReview.findById(id)
      .populate('sentBy', 'name')
      .populate('selectedBy', 'name')
      .populate('sentForPoBy', 'name')
      .populate('returnedBy', 'name')
      .populate('cancelledBy', 'name')
      .populate('history.by', 'name')
      .populate('materialRequisitions', 'requisitionNo')
      .populate({ path: 'purchaseOrders', select: 'poNumber poStatus supplier totalAmount', match: { status: { $ne: 2 } } })
      .lean();
    if (!cs) throw ApiError.notFound('Quotation Review not found');
    cs.history = (cs.history || []).map((h) => ({ ...h, by: h.by ? { _id: h.by._id, name: h.by.name } : null }));
    cs.statusLabel = labelOf(cs.status);
    const rfq = await rfqService().getById(cs.vendorRFQ);
    const quotes = (rfq.suppliers || []).filter((s) => s.quoteReceived && s.quoteId && typeof s.quoteId === 'object').map((s) => ({ ...s.quoteId, supplier: s.supplier }));
    const reason = await this.whyCannotSelect(cs, rfq, userId);
    return { cs, rfq, quotes, canSelect: !reason, reasonCannotSelect: reason, actions: await this.actionsFor(cs, rfq, userId, reason) };
  }

  async isReviewer(userId) {
    if (!userId) return false;
    return hasPermission(userId, 'quotationReview_approve');
  }

  /** null when this user may select a supplier on the CS now, else why not */
  async whyCannotSelect(cs, rfq, userId) {
    if (cs.status !== QR.PENDING_REVIEW) return cs.status === QR.SELECTED ? `A supplier is already selected on ${cs.csNumber}.` : `${cs.csNumber} is ${inText(cs.status)}: a supplier is selected only while it is pending review.`;
    if (!(await this.isReviewer(userId))) return 'Selecting the supplier needs the Quotation Review approve permission.';
    const own = await this.selfReviewRefusal(cs, userId);
    if (own) return `You sent ${cs.csNumber} for review: only a role with '${own.label}' may select the supplier on it.`;
    if (![RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED].includes(rfq.rfqStatus) && !isReleased(rfq)) return `${rfq.rfqNumber} is ${String(rfq.rfqStatus).replace(/_/g, ' ')}: no supplier can be selected on it.`;
    return null;
  }

  /** Which reviewer actions the server would accept now for this user (the page shows only these) */
  async actionsFor(cs, rfq, userId, selectRefusal = null) {
    const reviewer = await this.isReviewer(userId);
    const self = !!(await this.selfReviewRefusal(cs, userId));
    const decide = reviewer && !self;
    const openAwards = (rfq.awards || []).filter((a) => !a.purchaseOrder);
    return {
      select: decide && cs.status === QR.PENDING_REVIEW && !selectRefusal,
      undoSelection: decide && cs.status === QR.SELECTED && !(rfq.awards || []).some((a) => a.purchaseOrder || a.releasedFrom),
      sendForPo: decide && cs.status === QR.SELECTED && openAwards.some((a) => !a.releasedFrom),
      sendBack: decide && cs.status === QR.PENDING_REVIEW,
      cancel: decide && [QR.PENDING_REVIEW, QR.SELECTED, QR.RETURNED].includes(cs.status),
      dropAward: decide && [QR.SELECTED, QR.SENT_FOR_PO].includes(cs.status) && openAwards.length > 0,
      reaward: decide && [QR.SELECTED, QR.SENT_FOR_PO].includes(cs.status) && openAwards.length > 0,
    };
  }

  // ------------------------------------------------------------------ reviewer actions

  /** Segregation of duties by role: whoever sent the CS decides on it only with the own right "Review own quotation" */
  async assertNotSelf(cs, userId, action = 'decide on it') {
    const own = await this.selfReviewRefusal(cs, userId);
    if (!own) return;
    throw ApiError.forbidden(`You sent ${cs.csNumber} for review: only a role with '${own.label}' may ${action}. Ask a reviewer, or log in as one.`);
  }

  /** The CS in the transaction, in one of the given statuses (else a 400 saying what it is) */
  async load(id, session, statuses, what) {
    const cs = await QuotationReview.findById(id).session(session);
    if (!cs) throw ApiError.notFound('Quotation Review not found');
    if (!statuses.includes(cs.status)) {
      throw ApiError.badRequest(`${cs.csNumber} is ${inText(cs.status)}: ${what}.`);
    }
    return cs;
  }

  /** The RFQ's award as names (the award's supplier copies), and whether it is split */
  async awardSummary(rfqId, session) {
    const rfq = await VendorRFQ.findById(rfqId).select('rfqNumber rfqStatus awards purchaseOrderGenerated items.itemName items.unit').session(session).lean();
    const ids = [...new Set((rfq?.awards || []).map((a) => String(a.supplier)))];
    const masters = ids.length ? await Supplier().find({ _id: { $in: ids } }).select('supplierName').session(session).lean() : [];
    const names = ids.map((sid) => (rfq.awards.find((a) => String(a.supplier) === sid && a.supplierSnapshot?.name)?.supplierSnapshot?.name) || masters.find((m) => String(m._id) === sid)?.supplierName || 'Supplier');
    return { rfq, names, split: ids.length > 1 };
  }

  /** Run fn(session) in one transaction; a conflict that survived the retries is a 409 */
  run(fn) {
    return withTransaction(fn).catch((error) => { throw asConflict(error); });
  }

  /** Reviewer: select the supplier(s) on the CS's RFQ (body as POST /rfq/:id/select-quote) */
  async select(id, { quoteId, awards, selectionReason } = {}, userId) {
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.PENDING_REVIEW], 'a supplier is selected only while it is pending review (undo the selection to choose again)');
      await this.assertNotSelf(cs, userId, 'select the supplier on it');
      await rfqService().selectQuote(cs.vendorRFQ, quoteId, userId, selectionReason, awards, { session, viaReview: true });
      const { names, split } = await this.awardSummary(cs.vendorRFQ, session);
      const at = new Date();
      const reason = String(selectionReason || '').trim();
      Object.assign(cs, { status: QR.SELECTED, selectedSuppliers: names, split, selectedBy: userId, selectedAt: at, selectionReason: reason || undefined, updatedBy: userId });
      cs.history.push({ type: 'selected', by: userId, at, comment: reason || undefined, version: cs.version, detail: { suppliers: names, split } });
      await cs.save({ session });
      await logCommunication(cs.vendorRFQ, [{ type: 'qr_selected', by: userId, detail: `${cs.csNumber}: ${names.join(', ')} selected${split ? ' (split award)' : ''}${reason ? `: ${reason}` : ''}` }], session);
    });
    return this.getById(id, userId);
  }

  /** Reviewer: undo the selection (no PO made yet); the CS is pending review again */
  async undoSelection(id, userId, reason) {
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.SELECTED], 'only a selected supplier can be undone');
      await this.assertNotSelf(cs, userId, 'undo its selection');
      const text = String(reason || '').trim() || `Undone in Quotation Review ${cs.csNumber}`;
      await rfqService().undoSelection(cs.vendorRFQ, userId, text, { session, viaReview: true });
      const was = (cs.selectedSuppliers || []).join(', ');
      Object.assign(cs, { status: QR.PENDING_REVIEW, selectedSuppliers: [], split: false, selectedBy: undefined, selectedAt: undefined, selectionReason: undefined, updatedBy: userId });
      cs.history.push({ type: 'selection_undone', by: userId, at: new Date(), comment: `Was: ${was || 'the supplier'}. ${text}`, version: cs.version });
      await cs.save({ session });
      await logCommunication(cs.vendorRFQ, [{ type: 'qr_undone', by: userId, detail: `${cs.csNumber}: selection undone (was ${was || 'the supplier'}): ${text}` }], session);
    });
    return this.getById(id, userId);
  }

  /** Reviewer: Send for PO (draft POs, one per awarded supplier; the RFQ's generate-po). The POs carry the CS. */
  async sendForPo(id, userId, { acceptSubstitutes = false } = {}) {
    const result = await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.SELECTED], 'Send for PO needs a selected supplier');
      await this.assertNotSelf(cs, userId, 'send it for PO');
      const made = await rfqService().generatePurchaseOrder(cs.vendorRFQ, userId, { acceptSubstitutes, session, viaReview: true, quotationReview: cs._id });
      const { rfq, names } = await this.awardSummary(cs.vendorRFQ, session);
      const next = deriveStatus(rfq) || QR.SENT_FOR_PO;
      const at = new Date();
      const ids = (made.purchaseOrders || []).map((p) => p._id);
      cs.purchaseOrders = [...new Set([...(cs.purchaseOrders || []).map(String), ...ids.map(String)])].map(oid);
      Object.assign(cs, { status: next, sentForPoBy: userId, sentForPoAt: at, updatedBy: userId });
      const skipped = (made.skipped || []).map((q) => `${q.quoteNumber} (${q.supplier}) expired`).join('; ');
      const comment = `${ids.length} draft PO${ids.length === 1 ? '' : 's'} for ${names.join(', ')}${skipped ? `; not made: ${skipped}` : ''}`;
      cs.history.push({ type: 'sent_for_po', by: userId, at, comment, version: cs.version, detail: { purchaseOrders: ids } });
      await cs.save({ session });
      await this.setLock(cs.vendorRFQ, LOCKING.includes(next) ? cs._id : null, session);
      await logCommunication(cs.vendorRFQ, [{ type: 'qr_sent_for_po', by: userId, detail: `${cs.csNumber}: sent for PO · ${comment}` }], session);
      return { ids, skipped: made.skipped || [] };
    });
    const purchaseOrders = await PurchaseOrder.find({ _id: { $in: result.ids } }).populate('supplier', 'supplierName email gstNo');
    return { ...(await this.getById(id, userId)), purchaseOrders, skipped: result.skipped };
  }

  /** Reviewer: send the CS back to the buyer (remark); the RFQ is unlocked; the buyer may change it and send again */
  async sendBack(id, userId, remark) {
    const text = String(remark || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Say why it is sent back (at least 5 characters).');
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.PENDING_REVIEW], 'only a review still pending can be sent back (undo the selection first)');
      await this.assertNotSelf(cs, userId, 'send it back');
      const at = new Date();
      Object.assign(cs, { status: QR.RETURNED, returnRemark: text, returnedBy: userId, returnedAt: at, updatedBy: userId });
      cs.history.push({ type: 'sent_back', by: userId, at, comment: text, version: cs.version });
      await cs.save({ session });
      await this.setLock(cs.vendorRFQ, null, session);
      await logCommunication(cs.vendorRFQ, [{ type: 'qr_returned', by: userId, detail: `${cs.csNumber} sent back: ${text}` }], session);
    });
    return this.getById(id, userId);
  }

  /**
   * Reviewer: cancel the CS (no live PO from the RFQ). A selected supplier is undone in the same transaction. The RFQ
   * is unlocked; it can be sent for review again (a new CS) or cancelled by the buyer.
   */
  async cancel(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for cancelling the review (at least 5 characters).');
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.PENDING_REVIEW, QR.SELECTED, QR.RETURNED], 'it can be cancelled only before it is sent for PO (cancel its POs and release their quantity first)');
      await this.assertNotSelf(cs, userId, 'cancel it');
      const livePo = await PurchaseOrder.findOne({ linkedRfq: cs.vendorRFQ, status: { $ne: STATUS.DELETED }, poStatus: { $ne: PO_STATUS.CANCELLED } }).select('poNumber').session(session).lean();
      if (livePo) throw ApiError.badRequest(`${livePo.poNumber || 'A draft PO'} was made from ${cs.rfqNumber}: ${cs.csNumber} cannot be cancelled. Cancel or delete the PO first.`);
      if (cs.status === QR.SELECTED) {
        await rfqService().undoSelection(cs.vendorRFQ, userId, `Quotation Review ${cs.csNumber} cancelled: ${text}`, { session, viaReview: true });
      }
      const at = new Date();
      Object.assign(cs, { status: QR.CANCELLED, openFor: undefined, cancelReason: text, cancelledBy: userId, cancelledAt: at, updatedBy: userId });
      cs.history.push({ type: 'cancelled', by: userId, at, comment: text, version: cs.version });
      await cs.save({ session });
      await this.setLock(cs.vendorRFQ, null, session);
      await logCommunication(cs.vendorRFQ, [{ type: 'qr_cancelled', by: userId, detail: `${cs.csNumber} cancelled: ${text}` }], session);
    });
    return this.getById(id, userId);
  }

  /** After a PO from the CS was cancelled: release its open quantity to a new RFQ (body as POST /rfq/:id/drop-award) */
  async dropAward(id, body = {}, userId) {
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.SELECTED, QR.SENT_FOR_PO], 'it has no award to release');
      await this.assertNotSelf(cs, userId, 'release its award');
      await rfqService().dropAward(cs.vendorRFQ, body, userId, { session, viaReview: true });
      await this.followRfq(cs, session, userId, { type: 'award_dropped', comment: `Open quantity released to a new RFQ: ${String(body.reason || '').trim()}`, log: 'qr_award_dropped' });
    });
    return this.getById(id, userId);
  }

  /** After a PO from the CS was cancelled: give its open quantity to another quotation (body as POST /rfq/:id/reaward) */
  async reaward(id, body = {}, userId) {
    await this.run(async (session) => {
      const cs = await this.load(id, session, [QR.SELECTED, QR.SENT_FOR_PO], 'it has no open award to give to another supplier');
      await this.assertNotSelf(cs, userId, 're-award it');
      await rfqService().reaward(cs.vendorRFQ, body, userId, { session, viaReview: true });
      const quote = await VendorQuote.findById(body.quoteId).select('quoteNumber supplier supplierSnapshot').session(session).lean();
      const { names } = await this.awardSummary(cs.vendorRFQ, session);
      cs.selectedSuppliers = names;
      cs.split = names.length > 1;
      await this.followRfq(cs, session, userId, { type: 'reawarded', comment: `Re-awarded to ${quote?.quoteNumber || 'another quotation'}: ${String(body.reason || '').trim()}`, log: 'qr_reawarded' });
    });
    return this.getById(id, userId);
  }

  /** The CS status (and the lock) after a release / re-award, as the RFQ's awards imply; history + RFQ timeline */
  async followRfq(cs, session, userId, { type, comment, log }) {
    const rfq = await VendorRFQ.findById(cs.vendorRFQ).select('rfqStatus awards purchaseOrderGenerated').session(session).lean();
    const next = deriveStatus(rfq) || cs.status;
    const at = new Date();
    cs.history.push({ type, by: userId, at, comment: next !== cs.status ? `${comment} (${labelOf(cs.status)} → ${labelOf(next)})` : comment, version: cs.version });
    cs.status = next;
    cs.updatedBy = userId;
    await cs.save({ session });
    await this.setLock(cs.vendorRFQ, LOCKING.includes(next) ? cs._id : null, session);
    await logCommunication(cs.vendorRFQ, [{ type: log, by: userId, detail: `${cs.csNumber}: ${comment}` }], session);
  }

  /** The quotations a cancelled PO's open award can go to (the RFQ's fallback options) */
  async fallbackOptions(id, { purchaseOrderId, fromQuoteId } = {}) {
    const cs = await QuotationReview.findById(id).select('vendorRFQ').lean();
    if (!cs) throw ApiError.notFound('Quotation Review not found');
    return rfqService().fallbackOptions(cs.vendorRFQ, purchaseOrderId, fromQuoteId);
  }

  /**
   * The buyer may cancel an RFQ only when its live CS holds nothing the reviewer still decides on (rule 2026-10-26):
   * a CS sent for PO whose RFQ still has an award (open quantity from a PO cancelled / closed short, waiting to be
   * re-awarded or released on the CS) refuses the cancel: the reviewer re-awards it or drops the award first, then
   * cancels the CS. A CS pending review / selected locks the RFQ (assertQuotesUnlocked) and any award with its PO
   * refuses the cancel already. rfq: { _id, rfqNumber, awards }.
   */
  async assertRfqMayCancel(rfq, session = null) {
    const awards = rfq?.awards || [];
    if (!awards.length) return;
    const query = QuotationReview.findOne({ openFor: oid(rfq._id), status: QR.SENT_FOR_PO }).select('csNumber');
    if (session) query.session(session);
    const cs = await query.lean();
    if (!cs) return;
    const fromPoIds = [...new Set(awards.map((a) => a.releasedFrom).filter(Boolean).map(String))];
    const poQuery = PurchaseOrder.find({ _id: { $in: fromPoIds.map(oid) } }).select('poNumber');
    if (session) poQuery.session(session);
    const poNumbers = fromPoIds.length ? (await poQuery.lean()).map((p) => p.poNumber).filter(Boolean) : [];
    throw ApiError.badRequest(`${rfq.rfqNumber} still has an open award on Quotation Review ${cs.csNumber}${poNumbers.length ? ` (from ${poNumbers.join(', ')}, cancelled or closed short)` : ''}. The reviewer re-awards it to another supplier or drops the award on ${cs.csNumber} first, and cancels the review; then the RFQ can be cancelled.`);
  }

  /**
   * The RFQ was cancelled by the buyer: its live CS ends with it ("Cancelled with RFQ-…"): one sent back, or one sent
   * for PO with nothing left on it (assertRfqMayCancel refused the cancel while it had an open award)
   */
  async closeWithRfq(rfqId, userId, reason, session = null, { rfqNumber = null } = {}) {
    const at = new Date();
    const comment = `${reason ? `RFQ cancelled: ${reason}` : 'RFQ cancelled'}`;
    const note = rfqNumber ? `Cancelled with ${rfqNumber}${reason ? `: ${reason}` : ''}` : comment;
    await QuotationReview.updateOne(
      { openFor: oid(rfqId), status: { $in: [QR.RETURNED, QR.SENT_FOR_PO] } },
      { $set: { status: QR.CANCELLED, cancelReason: comment, cancelledBy: userId, cancelledAt: at, updatedBy: userId }, $unset: { openFor: '' }, $push: { history: { type: 'cancelled', by: userId, at, comment: note } } },
      session ? { session } : {}
    );
  }

  // ------------------------------------------------------------------ for the RFQ pages

  /** The latest live (not cancelled) CS of each RFQ: Map rfqId -> { _id, csNumber, status } */
  async liveOfRfqs(rfqIds = []) {
    const ids = [...new Set(rfqIds.filter(Boolean).map(String))];
    if (!ids.length) return new Map();
    const rows = await QuotationReview.find({ openFor: { $in: ids.map(oid) } }).select('csNumber status openFor sentAt sentBy').populate('sentBy', 'name userName').lean();
    return new Map(rows.map((r) => [String(r.openFor), { _id: r._id, csNumber: r.csNumber, status: r.status, sentAt: r.sentAt, sentBy: r.sentBy ? { _id: r.sentBy._id, name: r.sentBy.name || r.sentBy.userName } : null }]));
  }

  /**
   * RFQs handed to Quotation Review (user decision 2026-10-25): their live CS is waiting, has a supplier selected or
   * was sent for PO. From the RFQ's side they are "Sent for Quotation Review"; a CS sent back is the buyer's again.
   * @returns {Promise<Array<ObjectId>>} RFQ ids
   */
  async handedOffRfqIds() {
    const rows = await QuotationReview.find({ openFor: { $exists: true, $ne: null }, status: { $in: HANDED_OFF } }).select('openFor').lean();
    return rows.map((r) => r.openFor);
  }
}

module.exports = new QuotationReviewService();
module.exports.HANDED_OFF = HANDED_OFF;
module.exports.deriveStatus = deriveStatus;
module.exports.STATUS_LABELS = STATUS_LABELS;
