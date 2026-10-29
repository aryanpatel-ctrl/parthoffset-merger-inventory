const mongoose = require('mongoose');
const VendorRFQ = require('../models').VendorRFQ;
const VendorQuote = require('../models').VendorQuote;
const PurchaseOrder = require('../models').PurchaseOrder;
const MaterialRequisition = require('../models').MaterialRequisition;
const BaseService = require('../../../core/services').BaseService;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { buildSearchQuery, buildSortQuery, paginate, escapeRegex } = require('../../../core/utils/queryBuilder');
const { STATUS, RFQ_STATUS, QUOTE_STATUS, PO_STATUS, HTTP_STATUS } = require('../../../core/config/constants');
const { DOCSTATUS, docstatusOf, assertEditable, assertTransition, docstatusFilter } = require('../../../core/utils/docLifecycle');
const mrLinks = require('./mrLinks');
const rfqItemType = require('./rfqItemType');
const { fillHsn } = require('./lineCopy');
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');
const { supplierSnapshot, supplierOf } = require('./partySnapshot');

const Supplier = () => mongoose.model('Supplier');
// Supplier master fields a point-in-time copy (partySnapshot) is taken from
const SNAPSHOT_FIELDS = 'supplierName gstNo gstRegistrationType officeAddress city state pincode email';
/** The suppliers' copies as they are now, by id */
const snapshotsOf = async (ids, session = null, at = new Date()) => {
  const query = Supplier().find({ _id: { $in: [...new Set(ids.map(String))] } }).select(SNAPSHOT_FIELDS).lean();
  if (session) query.session(session);
  return new Map((await query).map((sup) => [String(sup._id), supplierSnapshot(sup, {}, at)]));
};
const inr = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The RFQ line a quotation line answers: by its rfqItemId (line id), else rfqItemIndex, else its position.
 * Returns the index into rfq.items, or -1.
 */
const rfqLineIndex = (rfq, quoteItem, position) => {
  const items = rfq?.items || [];
  if (quoteItem?.rfqItemId) {
    const byId = items.findIndex((i) => i._id && String(i._id) === String(quoteItem.rfqItemId));
    if (byId !== -1) return byId;
  }
  const index = quoteItem?.rfqItemIndex ?? position;
  return Number.isInteger(index) && items[index] ? index : -1;
};

/**
 * Quote lines linked to their RFQ lines by id (rfqItemId) as well as by index. A quotation answers in the RFQ line's
 * unit (assertQuoteQuantities refuses another one), so it takes that line's unit and factor to the stock unit (#36),
 * as the supplier's link page does: the PO made from it books the right stock quantity.
 */
const linkQuoteLines = (rfq, items = []) => items.map((item, position) => {
  const index = rfqLineIndex(rfq, item, position);
  if (index === -1) return item;
  const rfqItem = rfq.items[index];
  return {
    hsnCode: item.hsnCode || rfqItem?.hsnCode || undefined,
    ...item,
    // The item is the RFQ line's (as on the supplier's link): a line renamed / retyped by staff would be awarded and
    // then refused at Send for PO ("… is not on MR-…"). An offer of another spec is recorded as an alternate spec.
    itemType: rfqItem.itemType || item.itemType,
    itemName: rfqItem.itemName || item.itemName,
    itemCode: rfqItem.itemCode || undefined,
    requestedGsm: rfqItem.requestedGsm ?? undefined,
    requestedSizeLength: rfqItem.requestedSizeLength || undefined,
    requestedSizeWidth: rfqItem.requestedSizeWidth || undefined,
    requestedQty: rfqItem.quantity,
    unit: rfqItem.unit || item.unit,
    conversionFactor: Number(rfqItem.conversionFactor) || 1,
    stockUom: rfqItem.stockUom || undefined,
    rfqItemIndex: index,
    rfqItemId: rfqItem._id,
  };
});

/**
 * The smallest quantity one award on an RFQ line may be: 0.001 and 0.1% of the line, but never more than the line
 * itself (a line of 0.0005 can still be awarded whole). Rounded to 3 decimals, as quantities are entered.
 */
const minAwardOf = (rfqItem) => {
  const line = Number(rfqItem?.quantity) || 0;
  const min = Math.max(0.001, Math.ceil(line - 1e-9) / 1000); // 0.1% of the line, rounded up to 0.001
  return line > 0 ? Math.min(line, min) : 0.001;
};

/** A quote line that can go on a PO: available, with a quantity and a price */
const isOrderableLine = (line) => line && line.isAvailable !== false && (Number(line.quotedQty) || 0) > 0 && (Number(line.rate) || 0) > 0;

/**
 * The material a supplier offers instead (quote line with an alternate spec), as an MR / PO line:
 * the requested name with the offered GSM in place of the requested one, plus the offered size.
 */
const offeredMaterial = (quoteItem, rfqItem) => {
  const base = String(quoteItem.itemName || rfqItem.itemName || '').trim();
  let name = base;
  const gsm = Number(quoteItem.offeredGsm) || null;
  if (gsm) name = /\d+(\.\d+)?\s*gsm/i.test(name) ? name.replace(/\d+(\.\d+)?\s*gsm/i, `${gsm} GSM`) : `${name} ${gsm} GSM`;
  const length = String(quoteItem.offeredSizeLength || '').trim();
  const width = String(quoteItem.offeredSizeWidth || '').trim();
  if (length && width) name = `${name} ${length}×${width}`;
  const reason = String(quoteItem.alternateSpecReason || '').trim();
  // Only a different brand / make (no GSM or size given): named by the offer so it is a different stock item
  if (name === base) name = `${base} (${(reason || 'alternate').slice(0, 40)})`;
  return {
    itemName: name,
    gsm: gsm || undefined,
    length: length || undefined,
    width: width || undefined,
    reason: reason || 'Supplier offered an alternate specification',
  };
};

// RFQ statuses in which supplier quotations can still change (by the supplier or by staff)
const QUOTE_OPEN_STATUSES = [RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED];

/**
 * Open awards (no PO yet) of an RFQ: the ones released from a cancelled / short-closed PO, or the ones of one
 * quotation that was never ordered (e.g. it expired before Create PO). includeReawards: also the re-awards that
 * replaced that PO.
 */
const openAwardsOf = (rfq, { purchaseOrderId, fromQuoteId, includeReawards = false } = {}) => (rfq.awards || []).filter((a) => {
  if (a.purchaseOrder) return false;
  if (purchaseOrderId) return String(a.releasedFrom) === String(purchaseOrderId) || (includeReawards && String(a.replacesPurchaseOrder) === String(purchaseOrderId));
  if (fromQuoteId) return String(a.quote) === String(fromQuoteId);
  return false;
});

/**
 * Released RFQ: its only award was dropped after the PO was cancelled ("release to a new RFQ", dropAward). It stays
 * closed with nothing awarded, so the MR counts nothing in it and the quantity can go on a new RFQ; another supplier
 * may still be selected on it (for what the MR still needs then), or it is cancelled.
 */
const isReleased = (rfq) => rfq?.rfqStatus === RFQ_STATUS.CLOSED && !(rfq.awards || []).length && !rfq.purchaseOrderGenerated;

/**
 * The RFQ list's filters are checked before they reach the query: an unreadable date, a supplier that is not an id
 * or a sort on something that is not a field is a 400 with what is wrong (never a Mongoose cast error / 500)
 */
const assertListQuery = ({ supplierId, fromDate, toDate, sort }) => {
  const asText = (v) => (typeof v === 'string' ? v.trim() : v);
  const problems = [];
  if (supplierId !== undefined && supplierId !== '' && !(typeof supplierId === 'string' && /^[0-9a-fA-F]{24}$/.test(supplierId.trim()))) {
    problems.push('supplierId must be a supplier id (24 hexadecimal characters)');
  }
  const dateOf = (label, v) => {
    if (v === undefined || v === '') return null;
    const text = asText(v);
    // YYYY-MM-DD, optionally with a time (ISO 8601): "31-31-2026" or "garbage" are refused, not guessed at
    const date = typeof text === 'string' && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(text) ? new Date(text) : null;
    if (!date || Number.isNaN(date.getTime())) {
      problems.push(`${label} must be a date as YYYY-MM-DD (got "${typeof v === 'string' ? v.slice(0, 40) : 'not a date'}")`);
      return null;
    }
    return date;
  };
  const from = dateOf('fromDate', fromDate);
  const to = dateOf('toDate', toDate);
  if (from && to && from > to) problems.push('fromDate must be on or before toDate');
  if (sort !== undefined && sort !== '' && !(typeof sort === 'string' && /^-?[A-Za-z_][A-Za-z0-9_.]*(,-?[A-Za-z_][A-Za-z0-9_.]*)*$/.test(sort.trim()))) {
    problems.push('sort must be field names (e.g. -createdAt or rfqNumber), separated by commas');
  }
  if (problems.length) throw ApiError.badRequest(`The RFQ list filter is not valid: ${problems.join('; ')}.`);
};

/** A write conflict with another request (e.g. a cancel at the same moment) is a 409 "reload", not a 500 */
const asConflict = (error) => {
  const transient = error && (error.code === 112 || (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError')));
  return transient ? ApiError.conflict('The RFQ changed in the meantime (it may have been cancelled). Reload and try again.') : error;
};

/** The same supplier may be asked only once on an RFQ */
const assertUniqueSuppliers = (suppliers) => {
  if (!Array.isArray(suppliers)) return;
  const seen = new Set();
  suppliers.forEach((entry) => {
    const id = String(entry?.supplier?._id || entry?.supplier || '');
    if (!id) return;
    if (seen.has(id)) throw ApiError.badRequest('A supplier is listed twice on this RFQ. Each supplier can be asked only once.');
    seen.add(id);
  });
};

// RFQ list rows: everything except the e-mail / WhatsApp history (read only on the RFQ page)
const RFQ_LIST_SELECT = '-communicationLog -deadlineHistory';

// List-only status for approved MRs that have no RFQ yet (never stored on an RFQ)
const WAITING_FOR_RFQ = 'waiting_for_rfq';
// List view of the RFQs handed to Quotation Review (their own status stays underneath)
const SENT_FOR_REVIEW = 'sent_for_review';

/** A quote "valid until" a date stays valid for that whole day (India time) */
const isPastValidityDay = (validUntil) => {
  if (!validUntil) return false;
  const day = new Date(validUntil).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return new Date(`${day}T23:59:59.999+05:30`) < new Date();
};

/**
 * RFQ status from the supplier responses: no quote yet = sent; every supplier quoted or declined =
 * all_received; otherwise partially_received.
 */
const rfqStatusFromResponses = (allSuppliers = []) => {
  // Withdrawn suppliers are no longer asked to quote
  const suppliers = allSuppliers.filter((s) => s.responseStatus !== 'withdrawn');
  const quoted = suppliers.filter((s) => s.quoteReceived || s.responseStatus === 'quoted').length;
  if (quoted === 0) return RFQ_STATUS.SENT;
  const responded = suppliers.filter((s) => s.quoteReceived || ['quoted', 'declined'].includes(s.responseStatus)).length;
  return responded === suppliers.length ? RFQ_STATUS.ALL_RECEIVED : RFQ_STATUS.PARTIALLY_RECEIVED;
};


/** An approved MR still to be requested, shaped as a row of the RFQ list */
const toWaitingRow = (mr) => ({
  _id: mr._id,
  rowType: 'mr_waiting',
  rfqNumber: null,
  rfqStatus: WAITING_FOR_RFQ,
  materialRequisition: { _id: mr._id, requisitionNo: mr.requisitionNo },
  itemsToRfq: mr.rfqPlanSummary?.itemsToRfq || 0,
  totalItems: mr.rfqPlanSummary?.totalItems || mr.items?.length || 0,
  isAdvancePurchase: !!mr.rfqPlanSummary?.isAdvancePurchase,
  requiredDate: mr.requiredDate || null,
  urgencyLevel: mr.urgencyLevel || null,
  approvedAt: mr.approvedAt || null,
  // Its place in the newest-first list: when it started waiting (the MR's approval)
  createdAt: mr.approvedAt || mr.createdAt || null,
  approvedBy: mr.approvedBy ? { _id: mr.approvedBy._id || mr.approvedBy, name: mr.approvedBy.name } : null,
  hasOpenRfq: (mr.openRfqs || []).length > 0,
  // A debit-note re-order: the old RFQ (its runner-up quotes can be reused), the debit note and the MR it re-orders for
  reorderOf: mr.reorderOf || null,
  // An order increase: the main MR and its RFQ (its quotes can be reused, by rate)
  orderIncreaseOf: mr.orderIncreaseOf || null,
  suppliers: [],
  items: [],
});

/**
 * One RFQ per item type: a waiting MR is one row per item type that still has lines to request (an MR with paper,
 * inks and films is up to three rows, each with its own Create RFQ / Create PO). Row id = "<MR id>:<type>".
 */
const toWaitingRows = (mr) => {
  const base = toWaitingRow(mr);
  const types = (mr.rfqPlanSummary?.byType || []).filter((t) => t.toRfq > 0);
  if (!types.length) return [base];
  return types.map((t) => ({
    ...base,
    _id: `${mr._id}:${t.itemType}`,
    itemType: t.itemType,
    itemTypeLabel: t.label,
    itemsToRfq: t.toRfq,
    totalItems: t.items,
  }));
};
// Note: createDeleteLog removed - audit logging now handled automatically by auditPlugin

/**
 * Vendor RFQ Service
 * Handles business logic for vendor RFQs and quotes
 */
class VendorRFQService extends BaseService {
  constructor() {
    super(VendorRFQ, 'VendorRFQ', {
      searchFields: ['rfqNumber', 'remarks'],
      defaultPopulate: [
        { path: 'createdBy', select: 'name userName email' },
        { path: 'suppliers', select: 'supplierName email phone' },
        { path: 'materialRequisition', select: 'requisitionNo' },
        { path: 'materialRequisitions', select: 'requisitionNo isReorder' },
      ],
    });
  }

  /**
   * An RFQ raised from an MR: the MR must be approved, and each line may request at most what is
   * still needed (MR RFQ plan), so the same quantity is never sent to suppliers twice.
   * All item types are allowed in an RFQ.
   */
  async validateAgainstMR(mrId, items = [], excludeRfqId = null) {
    if (!mrId) return;
    // Lazy require: materialRequisition.service only depends on models, but keep load order safe
    const materialRequisitionService = require('./materialRequisition.service');
    const mr = await materialRequisitionService.getById(mrId);
    const plan = await materialRequisitionService.getRfqPlan(mr, { excludeRfqId });
    if (!plan.summary.isApproved) {
      throw ApiError.badRequest('An RFQ can only be raised for an approved Material Requisition.');
    }

    // Sum per MR line, in case the same line appears twice in this RFQ. Lines are linked to the MR line by its id
    // (mrItemId), else mrItemIndex; a line sent with neither is matched to the MR item it names, so leaving the
    // link out cannot skip the check. Every matched line is stamped with mrItemId + mrItemIndex.
    // Quantities are summed in the MR line's unit (an RFQ line may ask in a purchase unit: 17.5 Ream = 1,750 Sheets;
    // the line's factor was resolved by validateRfqLines).
    const uom = require('./uom');
    const requested = new Map();
    const asked = new Map(); // MR line -> what the RFQ lines asked, in their own units (for the message)
    items.forEach((item) => {
      const hasLink = !!item.mrItemId || (item.mrItemIndex !== undefined && item.mrItemIndex !== null);
      const index = materialRequisitionService.matchMrLine(mr, item);
      if (index === -1) {
        if (hasLink) {
          throw ApiError.badRequest(`"${item.itemName}" is not the item on line ${(Number(item.mrItemIndex) || 0) + 1} of Material Requisition ${mr.requisitionNo} (or that line does not exist). Load the items from the MR again.`);
        }
        // Every line of an RFQ for an MR is one of that MR's lines (user decision 2026-10-24): an item the MR does not
        // ask for would be bought without anyone approving it
        throw ApiError.badRequest(`"${item.itemName}" is not on Material Requisition ${mr.requisitionNo}. An RFQ for an MR asks only for that MR's approved lines sent for RFQ; for another item, raise an advance purchase MR and send it for RFQ first.`);
      }
      const blocked = materialRequisitionService.lineBlock(mr, index);
      if (blocked) throw ApiError.badRequest(blocked);
      item.mrItemIndex = index;
      item.mrItemId = mr.items[index]._id;
      // The unit: the MR line's own, or one the item master converts (Ream for an MR line in Sheets). A unit with no
      // known conversion would be counted 1:1 against the MR line (100 Box as 100 Nos), so it is refused
      const mrLine = mr.items[index];
      if (!uom.sameUom(item.unit, mrLine.unit)) {
        const idOf = (v) => String(v?._id || v || '');
        const sameMaster = !!mrLine.item && !!item.item && idOf(item.item) === idOf(mrLine.item);
        const sameStock = !mrLine.stockUom || uom.sameUom(item.stockUom, mrLine.stockUom);
        if (!sameMaster || !sameStock) {
          throw ApiError.badRequest(`${item.itemName}: Material Requisition ${mr.requisitionNo} asks in ${mrLine.unit}, and there is no known conversion from ${item.unit} to ${mrLine.unit}${mrLine.item ? ' on the item master' : ' (the MR line has no item master)'}. Ask in ${mrLine.unit}${mrLine.item ? `, or add ${item.unit} as a purchase unit on the item master` : ''}.`);
        }
      }
      requested.set(index, (requested.get(index) || 0) + uom.qtyInUnitOf(Number(item.quantity) || 0, item, mr.items[index]));
      if (!asked.has(index)) asked.set(index, []);
      asked.get(index).push(item);
    });

    for (const [index, qty] of requested) {
      const planItem = plan.items[index];
      if (!planItem) {
        throw ApiError.badRequest(`Item ${index + 1} does not exist on Material Requisition ${mr.requisitionNo}.`);
      }
      // Approved but waiting for Send for RFQ (e.g. stock covered it at review and is gone now): the approver sends it
      if (qty > planItem.toRfq + 1e-6 && planItem.sendPending && (Number(planItem.toBuy) || 0) > 0) {
        throw ApiError.badRequest(`${planItem.itemName} on ${mr.requisitionNo} is approved but not sent for RFQ yet: the approver sends it from Inventory › Review.`);
      }
      if (qty > planItem.toRfq + 1e-6) {
        // "requested 120" in the MR's unit; lines in another unit also show what they asked ("= 1750 Ream")
        const mrLine = mr.items[index];
        const other = asked.get(index).filter((l) => !uom.sameUom(l.unit, mrLine.unit) && Number(l.conversionFactor || 1) !== Number(mrLine.conversionFactor || 1));
        const total = Math.round(qty * 1e6) / 1e6;
        const inOwn = other.length ? ` ${planItem.unit} = ${asked.get(index).map((l) => `${l.quantity} ${l.unit}`).join(' + ')}` : '';
        throw ApiError.badRequest(
          `${planItem.itemName}: only ${planItem.toRfq} ${planItem.unit} still needs an RFQ (requested ${total}${inOwn}).`
        );
      }
    }
  }

  /**
   * Check an RFQ's lines against every MR they serve (#9). A line with sources (one combined line for several
   * MRs) must ask exactly the sum of its sources, each source the same item as the line and within what its
   * MR still needs an RFQ for; a line without sources belongs to the RFQ's MR. MR line links are stamped.
   * @param {string} headerMr - the RFQ's own MR (single-MR lines)
   */
  async validateRfqLines(headerMr, items = [], excludeRfqId = null) {
    // One RFQ per item type: all lines of the same type
    rfqItemType.assertOneItemType(items);
    // HSN travels with the line (B6): from the MR line, else the item master
    const mrIds = [...new Set([headerMr, ...items.flatMap((it) => (it.sources || []).map((s) => s.materialRequisition))].filter(Boolean).map(String))];
    if (mrIds.length) {
      const mrs = await MaterialRequisition.find({ _id: { $in: mrIds } }).select('items._id items.hsnCode items.item items.itemModel items.itemName items.itemType').lean();
      await fillHsn(items, { lines: mrs.flatMap((m) => m.items || []), key: 'mrItemId', sources: true });
      // A line for an MR line names the same master item: taken from that MR line when the request leaves it out,
      // so the unit conversion (Ream → Sheets) comes from the item master, never factor 1 by default
      const mrById = new Map(mrs.map((m) => [String(m._id), m]));
      items.forEach((it) => {
        if (it.item && it.itemModel) return;
        const src = (it.sources || [])[0];
        const mr = mrById.get(String(src?.materialRequisition || headerMr || ''));
        if (!mr) return;
        const id = src ? src.mrItemId : it.mrItemId;
        const idx = src ? src.mrItemIndex : it.mrItemIndex;
        const line = (id && (mr.items || []).find((l) => String(l._id) === String(id)))
          || (idx !== undefined && idx !== null && idx !== '' ? (mr.items || [])[Number(idx)] : null)
          || (mr.items || []).find((l) => l.itemName === it.itemName && (!it.itemType || l.itemType === it.itemType));
        if (!line || !line.item || !line.itemModel || line.itemName !== it.itemName) return;
        if (!it.item) it.item = line.item;
        if (!it.itemModel) it.itemModel = line.itemModel;
      });
    }
    // A line for an MR line never brings its own conversion: the factor to the stock unit comes from the item master
    // (resolveLineFactors), else the line is in the MR line's unit (factor 1). A client-sent factor / stock unit
    // ("100 Box × 0.01 = 1 Nos") would change what the MR counts
    items.forEach((it) => {
      if (!headerMr && !(it.sources || []).length) return;
      delete it.conversionFactor;
      delete it.stockUom;
    });
    await require('./uom').resolveLineFactors(items);
    const byMr = new Map();
    const add = (mrId, line) => {
      if (!byMr.has(mrId)) byMr.set(mrId, []);
      byMr.get(mrId).push(line);
    };
    items.forEach((item) => {
      const sources = mrLinks.sourcesOf(item);
      if (!sources) {
        if (headerMr) add(String(headerMr), item);
        return;
      }
      const total = sources.reduce((t, src) => t + (Number(src.quantity) || 0), 0);
      if (Math.abs(total - (Number(item.quantity) || 0)) > 1e-6) {
        throw ApiError.badRequest(`${item.itemName}: the MR quantities on the line add up to ${total}, but the line asks ${item.quantity}. Set the line to the sum of its MRs.`);
      }
      sources.forEach((src) => {
        // The source's MR line, checked as a line of its own (same item as the RFQ line); the link found is copied back
        const pseudo = { ...item, sources: undefined, mrItemId: src.mrItemId, mrItemIndex: src.mrItemIndex, quantity: src.quantity, _source: src };
        add(String(src.materialRequisition), pseudo);
      });
    });
    for (const [mrId, lines] of byMr) {
      // eslint-disable-next-line no-await-in-loop
      await this.validateAgainstMR(mrId, lines, excludeRfqId);
      lines.forEach((line) => {
        if (!line._source) return;
        line._source.mrItemId = line.mrItemId;
        line._source.mrItemIndex = line.mrItemIndex;
      });
    }
  }

  /**
   * A quotation may offer less than the RFQ asked for (partial supply), never more, and only for the RFQ's lines.
   * @param {Object} rfq - RFQ with items
   * @param {Array} items - quote lines ({ rfqItemIndex, isAvailable, quotedQty })
   */
  assertQuoteQuantities(rfq, items = []) {
    // Each RFQ line answered once (as on the supplier's link): a line twice would count twice in the total and the CS
    const answered = new Set();
    items.forEach((item, position) => {
      const index = rfqLineIndex(rfq, item, position);
      const rfqItem = rfq.items[index];
      if (!rfqItem) throw ApiError.badRequest(`The quotation has an item (line ${(item.rfqItemIndex ?? position) + 1}) that is not on ${rfq.rfqNumber}.`);
      if (answered.has(index)) throw ApiError.badRequest(`${rfqItem.itemName} (line ${index + 1} of ${rfq.rfqNumber}) appears twice in the quotation. Enter each RFQ line once.`);
      answered.add(index);
      // Quoted in the RFQ's unit: an award, the MR figures and the PO all read the quantity in that unit
      if (item.unit && rfqItem.unit && !require('./uom').sameUom(item.unit, rfqItem.unit)) {
        throw ApiError.badRequest(`${rfqItem.itemName}: ${rfq.rfqNumber} asks in ${rfqItem.unit}; enter the quotation in ${rfqItem.unit} too (it was entered in ${item.unit}).`);
      }
      if (item.isAvailable === false) return;
      const qty = Number(item.quotedQty) || 0;
      if (qty > (Number(rfqItem.quantity) || 0) + 1e-9) {
        throw ApiError.badRequest(`${rfqItem.itemName}: ${rfq.rfqNumber} asks for ${rfqItem.quantity} ${rfqItem.unit || ''}; the quoted quantity cannot be more.`.replace(/ ;/, ';'));
      }
    });
  }

  /**
   * Run fn in a transaction that first writes to the MR, so RFQs for the same MR are validated and saved
   * one at a time: a second buyer waits for the first to commit, then sees its quantities and is refused.
   * (MongoDB retries the transaction on the write conflict.)
   */
  async withMRLock(mrIdOrIds, fn) {
    // Several MRs (combined lines, #9): locked in a fixed order so two RFQs never wait on each other
    const ids = [...new Set((Array.isArray(mrIdOrIds) ? mrIdOrIds : [mrIdOrIds]).filter(Boolean).map(String))].sort();
    // No MR to lock: still one transaction (document numbers are drawn inside it)
    if (!ids.length) return require('../../../core/utils/withTransaction')((session) => fn(session));
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        for (const mrId of ids) {
          // eslint-disable-next-line no-await-in-loop
          await MaterialRequisition.updateOne({ _id: mrId }, { $inc: { rfqLock: 1 } }, { session });
        }
        result = await fn(session);
      });
      return result;
    } finally {
      session.endSession();
    }
  }

  /**
   * Create a new RFQ (any item type)
   */
  async create(data, userId) {
    // Re-order MR: quotes of the old RFQ carried into this one (valid, from another supplier than the failed one,
    // enough for what this MR needs); their suppliers join the RFQ and are recorded as quoted when it is sent
    if (Array.isArray(data.carriedQuotes) && data.carriedQuotes.length) {
      const carry = data.materialRequisition ? await this.carryOverOptions(data.materialRequisition) : { applies: false };
      if (!carry.applies || !carry.rfq) throw ApiError.badRequest('Quotes can be carried over only into an RFQ for a re-order or order-increase MR whose earlier RFQ is known.');
      const wanted = [...new Set(data.carriedQuotes.map((c) => String(c.fromQuote)))];
      data.carriedQuotes = wanted.map((quoteId) => {
        const option = carry.options.find((o) => String(o.quoteId) === quoteId);
        if (!option) throw ApiError.badRequest(carry.kind === 'order_increase' ? `That quote is not one of ${carry.rfq.rfqNumber}'s quotes.` : `That quote is not one of ${carry.rfq.rfqNumber}'s quotes from another supplier.`);
        if (option.expired) throw ApiError.badRequest(`${option.quoteNumber} expired on ${new Date(option.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}: ask the supplier for a new quote instead.`);
        if (!option.enough) throw ApiError.badRequest(`${option.quoteNumber} (${option.supplier?.supplierName}) cannot cover what this MR needs.`);
        return { supplier: option.supplier._id, fromQuote: option.quoteId, fromRfq: carry.rfq._id, reason: carry.kind === 'order_increase' ? 'order_increase' : 'debit_note' };
      });
      const listed = new Set((data.suppliers || []).map((s) => String(s.supplier)));
      data.suppliers = [...(data.suppliers || []), ...data.carriedQuotes.filter((c) => !listed.has(String(c.supplier))).map((c) => ({ supplier: String(c.supplier) }))];
    } else {
      delete data.carriedQuotes;
    }
    assertUniqueSuppliers(data.suppliers);
    const rfq = await this.withMRLock(mrLinks.mrIdsOf(data), async (session) => {
      await this.validateRfqLines(data.materialRequisition, data.items);
      // Only suppliers that exist and are active, and only suppliers of the RFQ's item type, are asked
      await rfqItemType.assertSuppliersActive((data.suppliers || []).map((s) => s.supplier), session);
      await rfqItemType.assertSuppliersSell((data.suppliers || []).map((s) => s.supplier), rfqItemType.typeOf((data.items || [])[0]), session);
      // The number is drawn after the checks, inside the transaction: a refused RFQ uses none
      const rfqNumber = await VendorRFQ.generateRFQNumber(session);
      const [created] = await VendorRFQ.create(
        // Payment terms are ours, one for every supplier (Net 30 days unless the buyer chose other terms)
        [{ ...data, paymentTerms: data.paymentTerms || 'net_30', rfqNumber, rfqStatus: RFQ_STATUS.DRAFT, createdBy: userId }],
        { session }
      );
      return created;
    });

    return this.getById(rfq._id);
  }

  /**
   * Get all RFQs with filtering and pagination
   */
  async getAll(query) {
    const {
      page,
      limit,
      search,
      sort,
      rfqStatus,
      supplierId,
      fromDate,
      toDate,
      ...filters
    } = query;
    assertListQuery({ supplierId, fromDate, toDate, sort });

    // Build base filter
    const filter = { status: { $ne: 2 } };

    // RFQ status filter: one status or a comma-separated list (e.g. the "Open" view).
    // "waiting_for_rfq" adds the approved MRs that still need an RFQ; no filter (All) includes them too.
    let includeWaiting = !rfqStatus;
    if (rfqStatus) {
      const requested = String(rfqStatus).split(',').map((v) => v.trim());
      includeWaiting = requested.includes(WAITING_FOR_RFQ);
      // "sent_for_review": the RFQs handed to Quotation Review, whatever their own status (user decision 2026-10-25)
      if (requested.includes(SENT_FOR_REVIEW)) {
        filter._id = { $in: await require('./quotationReview.service').handedOffRfqIds() };
      } else {
        const statuses = requested.filter((v) => Object.values(RFQ_STATUS).includes(v));
        // Unknown statuses match nothing rather than silently dropping the filter
        filter.rfqStatus = statuses.length === 1 ? statuses[0] : { $in: statuses };
      }
    }
    // inReview=exclude: leave out the RFQs handed to Quotation Review (the buyer's own views: awaiting quotes, quotes in)
    if (filters.inReview === 'exclude') filter._id = { $nin: await require('./quotationReview.service').handedOffRfqIds() };
    delete filters.inReview;
    // Waiting MRs have no supplier or RFQ date, so those filters leave them out
    if (supplierId || fromDate || toDate) includeWaiting = false;

    // Add supplier filter
    if (supplierId) {
      filter['suppliers.supplier'] = supplierId;
    }

    // Add date range filter
    if (fromDate || toDate) {
      filter.rfqDate = {};
      if (fromDate) filter.rfqDate.$gte = new Date(fromDate);
      if (toDate) filter.rfqDate.$lte = new Date(toDate);
    }

    // Search: RFQ number, item name, or the number of an MR it asks for
    if (search) {
      const pattern = escapeRegex(String(search).trim());
      // MR numbers: only for a real term (3+ characters), at most 200 MRs, so a short term does not list every MR
      const mrIds = pattern.length >= 3
        ? (await MaterialRequisition.find({ requisitionNo: { $regex: pattern, $options: 'i' }, status: { $ne: STATUS.DELETED } }).select('_id').limit(200).lean()).map((m) => m._id)
        : [];
      filter.$or = [
        { rfqNumber: { $regex: pattern, $options: 'i' } },
        { 'items.itemName': { $regex: pattern, $options: 'i' } },
        ...(mrIds.length ? [{ materialRequisition: { $in: mrIds } }, { materialRequisitions: { $in: mrIds } }] : []),
      ];
    }

    // Default order (no column chosen, or newest first): ONE list, newest first: RFQs by when they were created,
    // waiting MR rows by when their MR was approved (the moment they started waiting)
    const newestFirst = !sort || /^-(createdAt|updatedAt)(,|$)/.test(String(sort));
    const sortQuery = newestFirst ? { createdAt: -1, _id: -1 } : (buildSortQuery(sort) || { createdAt: -1 });

    // Paginate
    const { skip, limit: limitNum } = paginate(page, limit);

    const rfqQuery = (rfqSkip, rfqLimit) => VendorRFQ.find(filter)
      .select(RFQ_LIST_SELECT)
      .populate('createdBy', 'name email')
      .populate('suppliers.supplier', 'supplierName supplierCode email phoneNo')
      .populate('materialRequisition', 'requisitionNo')
      .populate('purchaseOrder', 'poNumber poStatus')
      .populate('purchaseOrders', 'poNumber poStatus')
      .sort(sortQuery)
      .skip(rfqSkip)
      .limit(rfqLimit)
      .lean();
    const waitingOf = () => (includeWaiting
      ? require('./materialRequisition.service').listReadyForRfq({ search, light: true }).then((rows) => rows.flatMap(toWaitingRows))
      : Promise.resolve([]));

    if (newestFirst) {
      // Merge by date: the first (skip + limit) RFQs are enough to fill this page
      const [waiting, rfqTotal, head] = await Promise.all([waitingOf(), VendorRFQ.countDocuments(filter), rfqQuery(0, skip + limitNum)]);
      const dateOf = (row) => new Date(row.rowType === 'mr_waiting' ? row.approvedAt || 0 : row.createdAt || 0).getTime();
      const waitingSorted = [...waiting].sort((x, y) => dateOf(y) - dateOf(x));
      const merged = [];
      let i = 0; let j = 0;
      while (merged.length < skip + limitNum && (i < waitingSorted.length || j < head.length)) {
        if (j >= head.length || (i < waitingSorted.length && dateOf(waitingSorted[i]) >= dateOf(head[j]))) merged.push(waitingSorted[i++]);
        else merged.push(head[j++]);
      }
      const total = waiting.length + rfqTotal;
      return {
        data: await this.withReviews(merged.slice(skip, skip + limitNum)),
        pagination: { page: parseInt(page) || 1, limit: limitNum, total, waiting: waiting.length, pages: Math.ceil(total / limitNum) },
      };
    }

    // A column chosen: the waiting MRs (they need action) come first, oldest approval first, then the RFQs in that order.
    // The waiting list and the RFQ count run together; the RFQ page needs the waiting count for its offset.
    // The first page always starts at RFQ 0 (and without waiting rows the page does not depend on them),
    // so in those cases the RFQ rows are fetched alongside as well
    const rfqsUpFront = !includeWaiting || skip === 0;
    const [waiting, rfqTotal, firstRfqs] = await Promise.all([
      waitingOf(),
      VendorRFQ.countDocuments(filter),
      rfqsUpFront ? rfqQuery(skip, limitNum) : null,
    ]);
    const waitingRows = waiting.slice(skip, skip + limitNum);
    const rfqSkip = Math.max(0, skip - waiting.length);
    const rfqLimit = limitNum - waitingRows.length;
    let rfqs = [];
    if (rfqLimit > 0) rfqs = rfqsUpFront ? firstRfqs.slice(0, rfqLimit) : await rfqQuery(rfqSkip, rfqLimit);
    const total = waiting.length + rfqTotal;

    return {
      data: await this.withReviews([...waitingRows, ...rfqs]),
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        waiting: waiting.length,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /** List rows with their live Quotation Review ({ _id, csNumber, status } or null; waiting MR rows have none) */
  async withReviews(rows) {
    const ids = rows.filter((r) => r.rowType !== 'mr_waiting').map((r) => r._id);
    const live = await require('./quotationReview.service').liveOfRfqs(ids);
    return rows.map((r) => (r.rowType === 'mr_waiting' ? r : { ...r, quotationReview: live.get(String(r._id)) || null }));
  }

  /**
   * Get RFQ by ID
   */
  async getById(id) {
    const rfq = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } })
      .populate('createdBy', 'name email')
      .populate('suppliers.supplier', 'supplierName supplierCode email phoneNo concernPersonName concernPersonPhoneNo concernPersonEmail paymentTerms whatsappNumber whatsappConsent state gstNo gstRegistrationType')
      .populate('suppliers.quoteId')
      .populate('materialRequisition', 'requisitionNo requiredDate')
      .populate('materialRequisitions', 'requisitionNo requiredDate isReorder')
      .populate('selectedSupplier', 'supplierName supplierCode email phoneNo')
      .populate('selectedQuote', 'quoteNumber grandTotal subtotal totalGst items paymentTerms validUntil')
      .populate('selectedBy', 'name email')
      .populate('purchaseOrder', 'poNumber poStatus')
      .populate('purchaseOrders', 'poNumber poStatus supplier totalAmount')
      .populate('awards.supplier', 'supplierName')
      .populate('awards.quote', 'quoteNumber validUntil')
      .populate('awards.purchaseOrder', 'poNumber poStatus')
      .populate('awards.replacesPurchaseOrder', 'poNumber')
      // poStatus: a released award says whether its PO was cancelled or closed short (the open-quantity notice)
      .populate('awards.releasedFrom', 'poNumber status poStatus')
      .lean();

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }
    // An award released by a deleted draft PO (before deleting a draft stopped marking it) is a plain selected award
    (rfq.awards || []).forEach((a) => { if (a.releasedFrom?.status === STATUS.DELETED) delete a.releasedFrom; });
    // Names as at each step (point-in-time rule): the supplier as the RFQ was sent to it / as it quoted / as it was
    // awarded; older documents without a copy show the master's name (supplierFromMaster)
    (rfq.suppliers || []).forEach((e) => {
      const party = supplierOf(e);
      e.supplierName = party.name || e.supplier?.supplierName || '';
      e.supplierFromMaster = party.fromMaster;
      if (e.quoteId && typeof e.quoteId === 'object') {
        e.quoteId.supplierName = supplierOf({ supplierSnapshot: e.quoteId.supplierSnapshot, supplier: e.supplier }).name || e.supplierName;
      }
    });
    (rfq.awards || []).forEach((a) => {
      const party = supplierOf(a);
      a.supplierName = party.name || '';
      a.supplierFromMaster = party.fromMaster;
    });
    // Quotation Review: the RFQ's live CS (not cancelled) and whether the supplier is selected there (not here)
    const qr = require('./quotationReview.service');
    rfq.quotationReview = (await qr.liveOfRfqs([rfq._id])).get(String(rfq._id)) || null;
    rfq.reviewRequired = await qr.reviewRequired();

    return rfq;
  }

  /**
   * Update RFQ (draft only)
   * Note: RFQ is only for Paper items - non-paper items should go to Direct PO
   */
  async update(id, data, userId) {
    const rfq = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } });

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }

    if (rfq.rfqStatus !== RFQ_STATUS.DRAFT) {
      throw new ApiError('Only draft RFQs can be updated', HTTP_STATUS.BAD_REQUEST);
    }
    assertEditable(rfq);
    assertVersion(rfq, expectedVersionOf(data), rfq.rfqNumber);
    assertUniqueSuppliers(data.suppliers);
    const { __v, ...changes } = data; // the version is a check, never a field to write

    const lockIds = data.items ? [...mrLinks.mrIdsOf(rfq), ...mrLinks.mrIdsOf({ items: data.items })] : [];
    if (data.items && lockIds.length) {
      await this.withMRLock(lockIds, async (session) => {
        // Loaded inside the transaction: a retried attempt starts again from the stored RFQ
        const current = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.DRAFT }).session(session);
        if (!current) throw new ApiError('Only draft RFQs can be updated', HTTP_STATUS.BAD_REQUEST);
        assertEditable(current);
        assertVersion(current, expectedVersionOf(data), current.rfqNumber);
        const items = changes.items.map((item) => ({ ...item, ...(item.sources ? { sources: item.sources.map((src) => ({ ...src })) } : {}) }));
        await this.validateRfqLines(current.materialRequisition, items, current._id);
        if (changes.suppliers) await rfqItemType.assertSuppliersActive(changes.suppliers.map((s) => s.supplier), session);
        await rfqItemType.assertSuppliersSell((changes.suppliers || current.suppliers || []).map((s) => s.supplier), rfqItemType.typeOf(items[0]), session);
        Object.assign(current, changes, { items, updatedBy: userId });
        current.increment();
        await current.save({ session });
      });
    } else {
      // In a transaction that re-reads the draft: a Send at the same moment either commits first (this edit is then
      // refused: the suppliers it was sent to stay as they were) or conflicts with this write and the retry sees it
      await require('../../../core/utils/withTransaction')(async (session) => {
        const current = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.DRAFT }).session(session);
        if (!current) throw ApiError.badRequest(`${rfq.rfqNumber} was sent (or deleted) in the meantime: only a draft RFQ can be updated. Reload it.`);
        assertEditable(current);
        assertVersion(current, expectedVersionOf(data), current.rfqNumber);
        if (changes.suppliers) {
          await rfqItemType.assertSuppliersActive(changes.suppliers.map((s) => s.supplier), session);
          // Suppliers changed on a one-type RFQ: they must sell that type (an older mixed RFQ is not re-checked)
          const types = [...new Set((current.items || []).map(rfqItemType.typeOf))];
          if (types.length === 1) await rfqItemType.assertSuppliersSell(changes.suppliers.map((s) => s.supplier), types[0], session);
        }
        Object.assign(current, changes, { updatedBy: userId });
        current.increment();
        await current.save({ session });
      });
    }

    return this.getById(id);
  }

  /**
   * Delete RFQ (soft delete - draft only)
   */
  async delete(id, userId, reason = 'No reason provided') {
    const rfq = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } });

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }

    if (rfq.rfqStatus !== RFQ_STATUS.DRAFT) {
      throw new ApiError('Only draft RFQs can be deleted', HTTP_STATUS.BAD_REQUEST);
    }
    assertEditable(rfq);

    // One conditional write on "still a draft, not deleted": a Send (or a second delete) at the same moment wins
    // cleanly, so a sent RFQ is never deleted under its suppliers
    const deleted = await VendorRFQ.findOneAndUpdate(
      { _id: id, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.DRAFT, ...docstatusFilter(DOCSTATUS.DRAFT) },
      { $set: { status: 2, updatedBy: userId } },
      { new: true }
    );
    if (!deleted) {
      const now = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } }).select('rfqStatus').lean();
      if (!now) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      throw ApiError.badRequest(`${rfq.rfqNumber} was sent in the meantime: only draft RFQs can be deleted. Reload it.`);
    }
    await require('./vendorLink.service').revokeAllForRfq(rfq._id, 'RFQ deleted');

    // Note: Audit logging handled automatically by auditPlugin

    return deleted;
  }

  /**
   * Send RFQ to suppliers
   */
  async sendToSuppliers(id, userId, sendVia = 'manual') {
    const rfq = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } }).select('rfqStatus suppliers items validUntil paymentTerms').lean();

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }

    if (rfq.rfqStatus !== RFQ_STATUS.DRAFT) {
      throw new ApiError('Only draft RFQs can be sent', HTTP_STATUS.BAD_REQUEST);
    }

    // The suppliers quote on our payment terms (they cannot choose them), so the RFQ must say which
    if (!rfq.paymentTerms) {
      throw ApiError.badRequest('Choose the payment terms before sending: the suppliers quote on them.');
    }

    if (rfq.suppliers.length === 0) {
      throw new ApiError('At least one supplier must be added to the RFQ', HTTP_STATUS.BAD_REQUEST);
    }

    if (rfq.items.length === 0) {
      throw new ApiError('At least one item must be added to the RFQ', HTTP_STATUS.BAD_REQUEST);
    }

    // The deadline is a day (India time): it must be after today, at any hour (not against midnight UTC)
    const { istDayOf, todayIst } = require('./stockDates');
    if (!rfq.validUntil || istDayOf(rfq.validUntil) <= todayIst()) {
      throw ApiError.badRequest('The response deadline has already passed. Set a future deadline before sending.');
    }

    const communication = require('./rfqCommunication.service');
    // Check before changing the status, so an RFQ is never marked as sent when it cannot go out
    if (sendVia !== 'manual') await communication.assertCanSend(sendVia);

    // Atomic draft -> sent: two clicks (or two users) can never send the RFQ twice. Sending submits it (docstatus 1).
    // The quotes carried over from the old RFQ are recorded in the same transaction (those suppliers are not asked
    // again): the RFQ is never "sent" without them, and a retry never records them twice
    const now = new Date();
    let queued = null;
    await require('../../../core/utils/withTransaction')(async (session) => {
      const claimed = await VendorRFQ.findOneAndUpdate(
        { _id: id, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.DRAFT, ...docstatusFilter(DOCSTATUS.DRAFT) },
        {
          $set: {
            rfqStatus: RFQ_STATUS.SENT,
            docstatus: DOCSTATUS.SUBMITTED,
            updatedBy: userId,
            'suppliers.$[].sentAt': now,
            'suppliers.$[].sentVia': ['email', 'whatsapp', 'both'].includes(sendVia) ? sendVia : 'manual',
            'suppliers.$[].responseStatus': 'pending',
          },
        },
        { new: true, session }
      );
      if (!claimed) {
        throw ApiError.badRequest('This RFQ was already sent');
      }
      // Each supplier as it was when the RFQ went to it (name, GSTIN, address, email): bookkeeping write, not an edit
      const copies = await snapshotsOf(claimed.suppliers.map((e) => e.supplier), session, now);
      const snapSet = Object.fromEntries(claimed.suppliers.map((e, i) => [`suppliers.${i}.supplierSnapshot`, copies.get(String(e.supplier))]).filter(([, v]) => v));
      if (Object.keys(snapSet).length) await VendorRFQ.collection.updateOne({ _id: claimed._id }, { $set: snapSet }, { session });
      await this.recordCarriedQuotes(id, userId, session);
      // The messages are queued with the send and go out in the background (the button does not wait for them);
      // a supplier whose quote was carried over from an earlier RFQ has already answered
      if (sendVia !== 'manual') {
        const now2 = await VendorRFQ.findById(id).select('suppliers._id suppliers.quoteReceived suppliers.responseStatus').session(session).lean();
        queued = await communication.queueInvitations(id, userId, sendVia,
          now2.suppliers.filter((e) => !(e.quoteReceived || e.responseStatus === 'quoted')).map((e) => e._id), session);
      }
      if (sendVia === 'manual') {
        await communication.logCommunication(id, [{
          type: 'manual_sent',
          by: userId,
          detail: 'Marked as sent; suppliers are contacted outside the system (quotation links can be copied)',
        }], session);
      }
    }).catch((error) => { throw asConflict(error); });

    // Background (the server): started now, the page shows each supplier's status as it goes. MESSAGES_IN_BACKGROUND
    // =false (the tests): sent before answering, with the summary
    const ran = await require('../../../core/utils/outbox').afterCommit(queued);
    const email = ran?.result || null;
    const sending = queued && (!ran || ran.status !== 'done') ? queued.payload.entryIds.length : 0;

    const result = await this.getById(id);
    return { ...result, ...(email ? { emailSummary: email } : {}), ...(sending ? { sending } : {}) };
  }

  /**
   * Record supplier quote
   */
  async recordQuote(rfqId, quoteData, userId, { session: outer = null } = {}) {
    // GST % must be an allowed rate (setting gst_rates); lines marked not available carry none
    await require('./gstSettings').assertGstRates((quoteData?.items || []).filter((l) => l.isAvailable !== false), 'Quote line');
    // Inside the caller's transaction (carried quotes recorded when the RFQ is sent): the caller commits
    if (outer) return { quote: await this.recordQuoteIn(outer, rfqId, quoteData, userId) };
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const quote = await this.recordQuoteIn(session, rfqId, quoteData, userId);
      await session.commitTransaction();
      // Already past its validity when entered (#9): recorded (it is the supplier's real offer), with a warning the
      // screen shows: it cannot be awarded until the supplier extends it
      const warning = isPastValidityDay(quote.validUntil)
        ? `${quote.quoteNumber} is already past its validity (valid until ${new Date(quote.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}): it cannot be awarded until the supplier extends it.`
        : undefined;
      return {
        rfq: await this.getById(rfqId),
        quote: await quote.populate('supplier', 'supplierName email'),
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      await session.abortTransaction().catch(() => {});
      // The same supplier's quotation entered twice at the same moment: a write conflict, a 409 "reload", not a 500
      throw asConflict(error);
    } finally {
      session.endSession();
    }
  }

  /** recordQuote's work in the given session (the caller commits); returns the saved quotation */
  async recordQuoteIn(session, rfqId, quoteData, userId) {
    const rfq = await VendorRFQ.findOne({
      _id: rfqId,
      status: { $ne: 2 },
    }).session(session);

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }

    // all_received included: a supplier that declined may still send a quote by phone / letter
    if (![RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED].includes(rfq.rfqStatus)) {
      throw new ApiError(
        'Quotes can only be recorded for sent RFQs',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    // Locked while the RFQ is in Quotation Review (pending review / supplier selected)
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session });

    // Find the supplier in RFQ
    const supplierEntry = rfq.suppliers.find(
      (s) => s.supplier.toString() === quoteData.supplier.toString()
    );

    if (!supplierEntry) {
      throw new ApiError(
        'Supplier is not in the RFQ supplier list',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    if (supplierEntry.quoteReceived) {
      throw new ApiError(
        'Quote already received from this supplier',
        HTTP_STATUS.BAD_REQUEST
      );
    }

    if (supplierEntry.responseStatus === 'withdrawn') {
      throw ApiError.badRequest('This supplier was withdrawn from the RFQ. Add the supplier again before entering a quote.');
    }

    this.assertQuoteQuantities(rfq, quoteData.items);

    // Create the quote; its number is drawn now, inside the transaction (a refused quote uses none)
    const quoteNumber = await VendorQuote.generateQuoteNumber(session);
    const quote = new VendorQuote({
      ...quoteData,
      // Every quote on an RFQ is on that RFQ's payment terms (ours; neither the supplier nor the person entering
      // the quote chooses them). A carried-over quote too: it is bought on the new RFQ's terms.
      paymentTerms: rfq.paymentTerms || quoteData.paymentTerms || undefined,
      items: linkQuoteLines(rfq, quoteData.items),
      quoteNumber,
      vendorRFQ: rfqId,
      quoteStatus: QUOTE_STATUS.RECEIVED,
      createdBy: userId,
    });

    await quote.save({ session }).catch((error) => {
      // One live quotation per supplier on an RFQ (unique index): the supplier's link (or another buyer) saved one
      // at the same moment
      if (error?.code === 11000) throw ApiError.conflict(`A quotation from this supplier is already on ${rfq.rfqNumber} (entered at the same moment, by staff or on the supplier's link). Reload the RFQ to see it.`);
      throw error;
    });

    // Update supplier entry in RFQ
    supplierEntry.quoteReceived = true;
    supplierEntry.quoteId = quote._id;
    supplierEntry.responseStatus = 'quoted';
    supplierEntry.respondedAt = new Date();
    supplierEntry.respondedVia = 'manual';
    supplierEntry.declineReason = undefined;

    // Update RFQ status
    rfq.rfqStatus = rfqStatusFromResponses(rfq.suppliers);
    rfq.responseRev = (rfq.responseRev || 0) + 1;
    rfq.updatedBy = userId;

    await rfq.save({ session });
    // The name and total as recorded (the history shows them, not the quotation's later total / the renamed master)
    await require('./rfqCommunication.service').logCommunication(rfqId, [{
      type: 'quote_recorded',
      supplier: supplierEntry.supplier,
      supplierName: quote.supplierSnapshot?.name || undefined,
      quote: quote._id,
      amount: quote.grandTotal,
      by: userId,
      detail: `Quotation ${quoteNumber} entered by staff · total ${inr(quote.grandTotal)}`,
    }], session);
    return quote;
  }

  /**
   * Remove a recorded quotation (e.g. entered wrong; user decision 2026-10-24): only before a supplier is selected.
   * The quotation is deleted (soft), its supplier is back to "waiting for quote" on the RFQ (a correct one can be
   * entered, or the supplier quotes again on its link), and the reason stays in the RFQ history.
   */
  async removeQuote(rfqId, quoteId, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for removing the quotation (at least 5 characters).');
    let files = [];
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      const quote = await VendorQuote.findOne({ _id: quoteId, vendorRFQ: rfq._id, status: { $ne: 2 } }).session(session);
      if (!quote) throw new ApiError('Quote not found for this RFQ', HTTP_STATUS.NOT_FOUND);
      await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session });
      if (![RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED].includes(rfq.rfqStatus)) {
        throw ApiError.badRequest(rfq.rfqStatus === RFQ_STATUS.CLOSED || rfq.rfqStatus === RFQ_STATUS.PO_GENERATED
          ? `A supplier is already selected on ${rfq.rfqNumber}: undo the selection first, then remove the quotation.`
          : `${rfq.rfqNumber} is ${String(rfq.rfqStatus).replace(/_/g, ' ')}: its quotations can no longer be removed.`);
      }
      // Deleted for good (it was never selected, so nothing points at it): the supplier's one-quotation-per-RFQ slot is
      // free for the correct one. Its number and the reason stay in the RFQ history below
      const removed = await VendorQuote.deleteOne({ _id: quote._id, status: { $ne: 2 }, quoteStatus: { $ne: QUOTE_STATUS.SELECTED } }, { session });
      if (!removed.deletedCount) throw ApiError.conflict('The quotation changed in the meantime. Reload and try again.');
      files = (quote.attachments || []).map((f) => (f.toObject ? f.toObject() : f));
      const entry = (rfq.suppliers || []).find((e) => String(e.quoteId) === String(quote._id) || String(e.supplier) === String(quote.supplier));
      if (entry && String(entry.quoteId || '') === String(quote._id)) {
        entry.quoteReceived = false;
        entry.quoteId = undefined;
        entry.responseStatus = 'pending';
        entry.respondedAt = undefined;
        entry.respondedVia = undefined;
      }
      // A quotation carried from an older RFQ: the carry goes with it
      rfq.carriedQuotes = (rfq.carriedQuotes || []).filter((c) => String(c.quoteId) !== String(quote._id));
      rfq.rfqStatus = rfqStatusFromResponses(rfq.suppliers);
      rfq.responseRev = (rfq.responseRev || 0) + 1;
      rfq.updatedBy = userId;
      await rfq.save({ session });
      await require('./rfqCommunication.service').logCommunication(rfq._id, [{
        type: 'quote_removed', supplier: quote.supplier, by: userId, detail: `Quotation ${quote.quoteNumber} removed: ${text}`,
      }], session);
      await session.commitTransaction();
      logger.info('RFQ quotation removed', { rfq: rfq.rfqNumber, quote: quote.quoteNumber, userId });
      // The supplier's files of the removed quotation go too (after the commit)
      files.forEach((f) => {
        const storage = require('../../../core/utils/fileStorage');
        if (f.provider === 'cloudinary') storage.remove(f);
        else if (f.fileUrl && /^vendor-quotes\//.test(f.fileUrl)) storage.remove({ provider: 'disk', key: f.fileUrl });
      });
      return this.getById(rfqId);
    } catch (error) {
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      session.endSession();
    }
  }

  /**
   * Select supplier quote
   */
  /**
   * Select suppliers: the award. One quotation (quoteId) = every line it quoted, its full quoted quantity; or a
   * split award (#13): per line, which quotation gets how much (one draft PO per supplier follows). Per line the
   * award may be less than the RFQ asks (the rest stays to buy on the MR) but never more than the line, nor
   * more than that quotation offered. Quotations not awarded anything are marked rejected; their prices stay
   * (the L2 fallback may use them later). The RFQ closes ("suppliers selected").
   */
  async selectQuote(rfqId, quoteId, userId, selectionReason, awardsInput = null, { session: outer = null, viaReview = false } = {}) {
    // Quotation Review (setting quotation_review_required): the supplier is selected on the CS, never directly
    if (!viaReview) await require('./quotationReview.service').assertDirectAllowed(rfqId, 'select');
    // Inside the Quotation Review's transaction (outer): the CS service commits, then reads the result
    const session = outer || await mongoose.startSession();
    if (!outer) session.startTransaction();

    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      // Released (its only award dropped after the PO was cancelled, dropAward): closed with nothing awarded. Another
      // supplier may still be chosen here, for what the MR still needs (the quantity may be on a new RFQ by now)
      const released = isReleased(rfq);
      if (![RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED].includes(rfq.rfqStatus) && !released) {
        throw ApiError.badRequest(await this.selectRefusal(rfq));
      }
      let cut = [];
      if (released) {
        // Serialised with RFQs raised for the same MRs (withMRLock): both cannot take the same quantity
        for (const mrId of mrLinks.mrIdsOf(rfq).sort()) {
          // eslint-disable-next-line no-await-in-loop
          await MaterialRequisition.updateOne({ _id: mrId }, { $inc: { rfqLock: 1 } }, { session });
        }
        cut = await this.fitItemsToMrNeeds(rfq);
        if (!(rfq.items || []).some((it) => Number(it.quantity) > 0)) {
          throw ApiError.badRequest(`Nothing is left to buy on ${rfq.rfqNumber}: what its MR still needed is on a new RFQ or on order now. Cancel ${rfq.rfqNumber} instead.`);
        }
      }

      const quotes = await VendorQuote.find({ vendorRFQ: rfqId, status: { $ne: 2 } }).session(session);
      const quoteById = new Map(quotes.map((q) => [String(q._id), q]));

      // The award rows, from one quote or from the split given
      let awards;
      if (Array.isArray(awardsInput) && awardsInput.length) {
        awards = awardsInput.map((a) => ({ rfqItemIndex: Number(a.rfqItemIndex), quoteId: String(a.quoteId), quantity: Number(a.quantity) }));
      } else {
        const quote = quoteById.get(String(quoteId));
        if (!quote) throw new ApiError('Quote not found for this RFQ', HTTP_STATUS.NOT_FOUND);
        awards = (quote.items || []).map((line, position) => ({ line, position }))
          .filter(({ line }) => isOrderableLine(line))
          .map(({ line, position }) => {
            const rfqItemIndex = rfqLineIndex(rfq, line, position);
            // At most the RFQ line (cut when the RFQ opened again for what the MR still needs)
            const lineQty = Number(rfq.items[rfqItemIndex]?.quantity);
            return { rfqItemIndex, quoteId: String(quote._id), quantity: Number.isFinite(lineQty) ? Math.min(Number(line.quotedQty), lineQty) : Number(line.quotedQty) };
          })
          .filter((a) => a.quantity > 0);
        if (!awards.length) {
          throw ApiError.badRequest(`${quote.quoteNumber} has no available item with a quantity and a price, so no purchase order could be made from it. Choose another quotation, or cancel the RFQ.`);
        }
      }

      // Checks: known quote, line it quoted, within what it offered, per line not above the RFQ, one row per supplier per line
      const perLine = new Map();
      const seen = new Set();
      const expiredNames = [];
      awards.forEach((a) => {
        const quote = quoteById.get(a.quoteId);
        if (!quote) throw ApiError.badRequest(`Quotation ${a.quoteId} is not on ${rfq.rfqNumber}.`);
        // A supplier whose PO from this RFQ was cancelled and whose award was released never gets it back by a plain
        // selection (the same rule as Re-award: never the same supplier)
        if (quote.awardWithdrawn?.at) {
          throw ApiError.badRequest(`${quote.quoteNumber} lost its award on ${rfq.rfqNumber} when its purchase order was cancelled (${quote.awardWithdrawn.reason || 'released to a new RFQ'}); it cannot be selected again. Choose another quotation, or ask that supplier for a fresh quotation on a new RFQ.`);
        }
        const rfqItem = rfq.items[a.rfqItemIndex];
        if (!rfqItem) throw ApiError.badRequest(`Line ${a.rfqItemIndex + 1} is not on ${rfq.rfqNumber}.`);
        // A real quantity: at least 0.001 and 0.1% of the RFQ line (never more than the line itself). A dust award
        // (1e-12) would close the RFQ and reject every other quotation for nothing
        const minimum = minAwardOf(rfqItem);
        if (!(a.quantity > 0) || a.quantity < minimum - 1e-9) {
          throw ApiError.badRequest(`${rfqItem.itemName}: an award must be at least ${minimum} ${rfqItem.unit || ''} (0.1% of the ${rfqItem.quantity} ${rfq.rfqNumber} asks for, and never below 0.001); ${Number.isFinite(a.quantity) ? a.quantity : 'that'} is too small. Award a real quantity, or leave the line out.`.replace(/ {2}/g, ' '));
        }
        const key = `${a.rfqItemIndex}:${quote._id}`;
        if (seen.has(key)) throw ApiError.badRequest(`${rfqItem.itemName}: ${quote.quoteNumber} is awarded twice on the same line.`);
        seen.add(key);
        const position = (quote.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === a.rfqItemIndex);
        const line = position === -1 ? null : quote.items[position];
        if (!line || !isOrderableLine(line)) throw ApiError.badRequest(`${rfqItem.itemName}: ${quote.quoteNumber} did not quote this item (or marked it unavailable).`);
        if (a.quantity > Number(line.quotedQty) + 1e-9) throw ApiError.badRequest(`${rfqItem.itemName}: ${quote.quoteNumber} quoted ${line.quotedQty} ${rfqItem.unit || ''}; it cannot be awarded ${a.quantity}.`.replace(/ ;/, ';'));
        if (isPastValidityDay(quote.validUntil)) expiredNames.push(quote.quoteNumber);
        perLine.set(a.rfqItemIndex, (perLine.get(a.rfqItemIndex) || 0) + a.quantity);
        a.supplier = quote.supplier;
        a.rate = Number(line.rate) || 0;
      });
      if (expiredNames.length) throw ApiError.badRequest(`${[...new Set(expiredNames)].join(', ')} ${expiredNames.length > 1 ? 'have' : 'has'} expired. Ask the supplier to revise it, or award another quotation.`);
      for (const [index, total] of perLine) {
        const rfqItem = rfq.items[index];
        if (total > Number(rfqItem.quantity) + 1e-9) {
          throw ApiError.badRequest(`${rfqItem.itemName}: the awards add up to ${total} ${rfqItem.unit || ''}, more than the ${rfqItem.quantity} ${rfq.rfqNumber} asks for.`.replace(/ ,/, ','));
        }
      }

      const first = quoteById.get(awards[0].quoteId);
      const awardedQuoteIds = new Set(awards.map((a) => a.quoteId));
      const now = new Date();
      // Each awarded supplier as it is at the award (name / GSTIN / address kept on the award)
      const copies = await snapshotsOf(awards.map((a) => a.supplier), session, now);
      // Claim the RFQ with one conditional write: a cancel / other selection at the same moment wins cleanly
      // (a released RFQ: still closed with nothing awarded; its lines cut to what the MR still needs)
      const itemSets = cut.length ? Object.fromEntries(rfq.items.flatMap((it, i) => [[`items.${i}.quantity`, it.quantity], ...(it.sources?.length ? [[`items.${i}.sources`, it.sources.map((x) => (x.toObject ? x.toObject() : x))]] : [])])) : {};
      const claimed = await VendorRFQ.updateOne(
        {
          _id: rfqId,
          status: { $ne: 2 },
          docstatus: { $ne: DOCSTATUS.CANCELLED },
          ...(released
            ? { rfqStatus: RFQ_STATUS.CLOSED, awards: { $size: 0 }, purchaseOrderGenerated: { $ne: true } }
            : { rfqStatus: { $in: [RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED] } }),
          // A direct selection never lands on an RFQ a Quotation Review holds (sent for review at the same moment)
          ...(viaReview ? {} : { quotationReviewLock: null }),
        },
        {
          $set: {
            // awardedQty: what was awarded, kept as it was; quantity follows the PO line later (syncAwardsToPo)
            awards: awards.map((a) => ({ rfqItemIndex: a.rfqItemIndex, supplier: a.supplier, quote: a.quoteId, quantity: a.quantity, awardedQty: a.quantity, awardedAt: now, rate: a.rate, supplierSnapshot: copies.get(String(a.supplier)) })),
            selectedSupplier: first.supplier,
            selectedQuote: first._id,
            selectionReason: released && cut.length ? [selectionReason, `Asks now only what the MR still needs: ${cut.join(', ')}`].filter(Boolean).join(' · ') : selectionReason,
            selectedAt: now,
            selectedBy: userId,
            rfqStatus: RFQ_STATUS.CLOSED,
            updatedBy: userId,
            ...itemSets,
          },
        },
        { session }
      );
      if (!claimed.modifiedCount) {
        throw ApiError.conflict(`${rfq.rfqNumber} changed in the meantime (it may have been cancelled or a supplier selected). Reload and try again.`);
      }

      await VendorQuote.updateMany({ vendorRFQ: rfqId, _id: { $in: [...awardedQuoteIds] }, status: { $ne: 2 } },
        { quoteStatus: QUOTE_STATUS.SELECTED, selectionReason }, { session });
      // (a quotation that lost its award keeps the reason it was rejected for)
      await VendorQuote.updateMany({ vendorRFQ: rfqId, _id: { $nin: [...awardedQuoteIds] }, status: { $ne: 2 }, 'awardWithdrawn.at': { $exists: false } },
        { quoteStatus: QUOTE_STATUS.REJECTED, rejectionReason: awardedQuoteIds.size > 1 ? 'Other suppliers were selected' : 'Another supplier was selected' }, { session });

      if (outer) return null;
      await session.commitTransaction();
      return this.getById(rfqId);
    } catch (error) {
      if (outer) throw error;
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      if (!outer) session.endSession();
    }
  }

  /** Why a supplier cannot be selected on this RFQ now, for its status (e.g. "Alpha was already selected on RFQ-x") */
  async selectRefusal(rfq) {
    const n = rfq.rfqNumber;
    if (rfq.rfqStatus === RFQ_STATUS.DRAFT) return `A supplier can only be selected after receiving quotes: ${n} has not been sent to suppliers yet.`;
    if (rfq.rfqStatus === RFQ_STATUS.SENT) return `A supplier can only be selected after receiving quotes: no quotation is in on ${n} yet.`;
    if (rfq.rfqStatus === RFQ_STATUS.CANCELLED) return `${n} is cancelled: no supplier can be selected on it.`;
    const ids = [...new Set([...(rfq.awards || []).map((a) => String(a.supplier)), rfq.selectedSupplier ? String(rfq.selectedSupplier) : null].filter(Boolean))];
    const names = ids.length ? (await Supplier().find({ _id: { $in: ids } }).select('supplierName').lean()).map((s) => s.supplierName).join(', ') : '';
    const who = names ? `${names} ${ids.length > 1 ? 'were' : 'was'}` : 'A supplier was';
    if (rfq.rfqStatus === RFQ_STATUS.PO_GENERATED) return `${who} already selected on ${n} and its purchase order made (a supplier is chosen once, after receiving quotes). Reload; to change it, cancel the PO first.`;
    return `${who} already selected on ${n} (a supplier is chosen once, after receiving quotes). Reload; to choose again, undo the selection first.`;
  }

  /**
   * Undo the supplier selection before any PO is made from the RFQ (user request 2026-10-23: chosen by mistake, or
   * the price / terms changed). The awards are removed, the RFQ is back to its quotes (all in / partly in) and every
   * quote can be selected again. Refused once a PO was made from it (cancel / delete that PO first; a cancelled PO's
   * quantity is handled on Compare: give it to another supplier or release it). Kept in the history with the reason.
   * @param {String} reason - why (at least 5 characters)
   */
  async undoSelection(rfqId, userId, reason, { session: outer = null, viaReview = false } = {}) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give a reason for undoing the selection (at least 5 characters)');
    if (!viaReview) await require('./quotationReview.service').assertDirectAllowed(rfqId, 'undo');
    // Inside the Quotation Review's transaction (outer): the CS service commits, then reads the result
    const session = outer || await mongoose.startSession();
    if (!outer) session.startTransaction();
    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).populate('awards.supplier', 'supplierName').populate('selectedSupplier', 'supplierName').session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      const pos = await PurchaseOrder.find({ linkedRfq: rfq._id, status: { $ne: STATUS.DELETED } }).select('poNumber poStatus').session(session).lean();
      const open = pos.filter((p) => p.poStatus !== PO_STATUS.CANCELLED);
      if (open.length) {
        // "PO-2026-0003 and 2 draft POs", "a draft PO" (drafts have no number to name them by)
        const numbered = open.map((p) => p.poNumber).filter(Boolean);
        const drafts = open.length - numbered.length;
        const draftText = drafts ? (drafts === 1 ? (numbered.length ? '1 draft PO' : 'a draft PO') : `${drafts} draft POs`) : '';
        const names = [numbered.join(', '), draftText].filter(Boolean).join(' and ');
        throw ApiError.badRequest(`${names} ${open.length > 1 ? 'were' : 'was'} already made from ${rfq.rfqNumber}: the selection can no longer be undone. Delete or cancel ${open.length > 1 ? 'them' : 'it'} first.`);
      }
      // A cancelled PO's quantity still open on the RFQ (its award, or a re-award replacing it): handled on Compare.
      // Once released, a later fresh selection can be undone like any other
      // (a deleted draft PO also leaves releasedFrom on its award: that one can be undone)
      const cancelledPos = new Set(pos.map((p) => String(p._id)));
      if ((rfq.awards || []).some((a) => cancelledPos.has(String(a.releasedFrom)) || cancelledPos.has(String(a.replacesPurchaseOrder)))) {
        throw ApiError.badRequest(`A PO from ${rfq.rfqNumber} was cancelled: give its quantity to another supplier or release it on Compare instead.`);
      }
      if (rfq.rfqStatus !== RFQ_STATUS.CLOSED) throw ApiError.badRequest(`No supplier is selected on ${rfq.rfqNumber}, so there is nothing to undo.`);

      const was = [...new Set([...(rfq.awards || []).map((a) => supplierOf(a).name), rfq.selectedSupplier?.supplierName].filter(Boolean))].join(', ') || 'the supplier';
      const back = rfqStatusFromResponses(rfq.suppliers || []);
      // Open again: only for what the MRs still need (part may have been bought meanwhile)
      const cut = await this.fitItemsToMrNeeds(rfq);
      const itemSets = cut.length ? Object.fromEntries(rfq.items.flatMap((it, i) => [[`items.${i}.quantity`, it.quantity], ...(it.sources?.length ? [[`items.${i}.sources`, it.sources.map((x) => (x.toObject ? x.toObject() : x))]] : [])])) : {};
      // Conditional write: a Send for PO / cancel at the same moment wins cleanly
      const undone = await VendorRFQ.updateOne(
        { _id: rfq._id, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.CLOSED, purchaseOrderGenerated: { $ne: true } },
        {
          $set: { awards: [], rfqStatus: back, updatedBy: userId, ...itemSets },
          $unset: { selectedSupplier: '', selectedQuote: '', selectionReason: '', selectedAt: '', selectedBy: '' },
        },
        { session }
      );
      if (!undone.modifiedCount) throw ApiError.conflict(`${rfq.rfqNumber} changed in the meantime (it may have been sent for PO). Reload and try again.`);
      // Every quote can be chosen again: the selected ones, and the ones rejected only because another was selected
      await VendorQuote.updateMany({ vendorRFQ: rfq._id, status: { $ne: 2 }, quoteStatus: QUOTE_STATUS.SELECTED },
        { $set: { quoteStatus: QUOTE_STATUS.RECEIVED }, $unset: { selectionReason: '' } }, { session });
      await VendorQuote.updateMany({ vendorRFQ: rfq._id, status: { $ne: 2 }, quoteStatus: QUOTE_STATUS.REJECTED, rejectionReason: { $in: ['Other suppliers were selected', 'Another supplier was selected'] } },
        { $set: { quoteStatus: QUOTE_STATUS.RECEIVED }, $unset: { rejectionReason: '' } }, { session });
      await require('./rfqCommunication.service').logCommunication(rfq._id, [{ type: 'selection_undone', by: userId, detail: `Was: ${was}. ${text}${cut.length ? `. Asks now only what the MR still needs: ${cut.join(', ')}` : ''}` }], session);
      if (outer) return null;
      await session.commitTransaction();
      logger.info('RFQ selection undone', { id: rfq._id, rfqNumber: rfq.rfqNumber, was, userId });
      return this.getById(rfqId);
    } catch (error) {
      if (outer) throw error;
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      if (!outer) session.endSession();
    }
  }

  /**
   * Create the purchase orders of the award: one draft PO per supplier that still has an open award (no PO
   * yet), with only its lines and awarded quantities. A single-supplier award gives one PO, as before. The RFQ
   * becomes "PO generated" once every award has its PO.
   * @returns {{ rfq, purchaseOrder, purchaseOrders }} purchaseOrder = the first PO made now (older callers)
   */
  async generatePurchaseOrder(rfqId, userId, { acceptSubstitutes = false, session: outer = null, viaReview = false, quotationReview = null } = {}) {
    if (!viaReview) await require('./quotationReview.service').assertDirectAllowed(rfqId, 'generate-po');
    // Inside the Quotation Review's transaction (outer): the CS service commits, then reads the result
    const session = outer || await mongoose.startSession();
    if (!outer) session.startTransaction();

    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      if (rfq.rfqStatus === RFQ_STATUS.PO_GENERATED) {
        // A second Create PO (another tab, a double click): say so, not "select a supplier"
        const made = await PurchaseOrder.find({ linkedRfq: rfq._id, status: { $ne: STATUS.DELETED }, poStatus: { $ne: PO_STATUS.CANCELLED } }).select('poNumber').session(session).lean();
        const numbers = made.map((p) => p.poNumber).filter(Boolean);
        throw ApiError.badRequest(`Purchase orders were already made from ${rfq.rfqNumber}${numbers.length ? ` (${numbers.join(', ')})` : ''}: the purchase order is already generated. Open ${numbers.length === 1 ? 'it' : 'them'} from the RFQ's Connections.`);
      }
      if (rfq.rfqStatus === RFQ_STATUS.CANCELLED) throw ApiError.badRequest(`${rfq.rfqNumber} is cancelled: no purchase order can be made from it.`);
      if (rfq.rfqStatus !== RFQ_STATUS.CLOSED || !(rfq.awards || []).length) {
        throw new ApiError('A supplier must be selected before generating PO', HTTP_STATUS.BAD_REQUEST);
      }
      // A quantity released from a cancelled / short-closed PO still names the supplier that failed: it is ordered
      // only after it is re-awarded to another supplier (or released to a new RFQ), never again from that supplier
      await this.forgetDeletedDrafts(rfq, session);
      const openAwards = rfq.awards.filter((a) => !a.purchaseOrder && !a.releasedFrom);
      if (!openAwards.length && rfq.awards.some((a) => !a.purchaseOrder && a.releasedFrom)) {
        throw ApiError.badRequest(`The open quantity on ${rfq.rfqNumber} came back from a purchase order that was cancelled or cut short. Award it to another supplier, or release it to a new RFQ, before creating a purchase order.`);
      }
      if (!openAwards.length || rfq.purchaseOrderGenerated) {
        throw ApiError.badRequest(`Purchase orders were already made from ${rfq.rfqNumber} for every award (already generated): nothing is left to order.`);
      }

      const purchaseOrderService = require('./purchaseOrder.service');
      const roundOff = await require('./gstSettings').roundOffGst();
      const threshold = await purchaseOrderService.getApprovalThreshold();
      const mrService = require('./materialRequisition.service');
      // The RFQ's live POs: what they already ordered per MR decides which MR a new PO's lines serve (#16: the
      // part a debit note handed over to a re-order MR goes to that MR, not to the oldest MR on the line)
      const livePos = await PurchaseOrder.find({ linkedRfq: rfq._id, status: { $ne: STATUS.DELETED }, poStatus: { $ne: PO_STATUS.CANCELLED } })
        .select('materialRequisition materialRequisitions items.rfqItemId items.quantity items.shortClosedQty items.sources items.mrItemId items.mrItemIndex items.item items.itemType items.itemName')
        .session(session).lean();
      const made = [];
      const skipped = [];
      const sharesForAward = (rfqItem, qty) => {
        const remaining = mrLinks.remainingSources(rfq, rfqItem, [...livePos, ...made]);
        const parts = mrLinks.fill(qty, remaining);
        return remaining.map((src, i) => ({ mrId: src.materialRequisition, mrItemId: src.mrItemId, mrItemIndex: src.mrItemIndex, qty: parts[i] })).filter((share) => share.qty > 0);
      };

      // The award must still fit what its MRs need to buy NOW (P-04): the Job Card may have been reduced, stock
      // may have arrived from another MR's PO, or a direct PO may have been raised since the RFQ went out. Each MR
      // line's part of the open awards (sources filled oldest MR first) is checked like a direct PO, with this
      // RFQ's own asked quantity left out.
      {
        const remainingByLine = new Map();
        const perMr = new Map();
        openAwards.forEach((a) => {
          const rfqItem = rfq.items[a.rfqItemIndex];
          if (!rfqItem) return;
          if (!remainingByLine.has(a.rfqItemIndex)) remainingByLine.set(a.rfqItemIndex, mrLinks.remainingSources(rfq, rfqItem, livePos));
          const remaining = remainingByLine.get(a.rfqItemIndex);
          const parts = mrLinks.fill(Number(a.quantity) || 0, remaining);
          remaining.forEach((src, i) => {
            if (!(parts[i] > 0)) return;
            src.quantity = Math.max(0, src.quantity - parts[i]);
            const mrId = String(src.materialRequisition);
            if (!perMr.has(mrId)) perMr.set(mrId, []);
            perMr.get(mrId).push({
              itemType: rfqItem.itemType, item: rfqItem.item || undefined, itemModel: rfqItem.itemModel || undefined, itemName: rfqItem.itemName, unit: rfqItem.unit,
              // Its unit factor, so the check counts it in the MR line's unit (10 Ream = 1,000 Sheets)
              conversionFactor: Number(rfqItem.conversionFactor) || 1, stockUom: rfqItem.stockUom || undefined,
              mrItemId: src.mrItemId, mrItemIndex: src.mrItemIndex, quantity: parts[i],
            });
          });
        });
        // Only the MRs these POs order for must be open (an MR of the RFQ that is already complete, e.g. the
        // original after a debit note handed its rest to a re-order MR, is not ordered for again)
        for (const [mrId, lines] of perMr) {
          // eslint-disable-next-line no-await-in-loop
          await purchaseOrderService.assertOrderableMr(mrId, session);
          // eslint-disable-next-line no-await-in-loop
          await purchaseOrderService.assertWithinMr(mrId, lines, [], { excludeRfqId: rfq._id });
        }
      }

      // Supplier -> its open awards (lines + quantities), each PO built from that supplier's quotation
      const bySupplier = new Map();
      openAwards.forEach((a) => {
        const key = String(a.supplier);
        if (!bySupplier.has(key)) bySupplier.set(key, []);
        bySupplier.get(key).push(a);
      });
      for (const [supplierId, awards] of bySupplier) {
        // eslint-disable-next-line no-await-in-loop
        const supplier = await Supplier().findById(supplierId).select('supplierName gstNo gstRegistrationType officeAddress address concernPersonName concernPersonPhoneNo paymentTerms state').session(session).lean();
        const profile = require('./supplierTax').taxProfileOf(supplier, { strict: true });
        // eslint-disable-next-line no-await-in-loop
        const quote = await VendorQuote.findById(awards[0].quote).session(session).lean();
        if (!quote) throw ApiError.badRequest('The awarded quotation no longer exists. Reload the RFQ.');
        // Expiry gate (#12): a quotation that ran out between the award and today is not converted; the other
        // suppliers' POs are still made. The buyer asks for an extension, reopens it for revision, or re-awards.
        if (isPastValidityDay(quote.validUntil)) {
          skipped.push({ quoteId: quote._id, quoteNumber: quote.quoteNumber, supplier: supplier?.supplierName || 'Supplier', validUntil: quote.validUntil });
          continue;
        }
        const lines = awards.map((a) => {
          const rfqItem = rfq.items[a.rfqItemIndex] || {};
          const position = (quote.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === a.rfqItemIndex);
          return { award: a, rfqItem, quoteItem: position === -1 ? null : quote.items[position] };
        }).filter(({ quoteItem }) => quoteItem && isOrderableLine(quoteItem));
        if (!lines.length) throw ApiError.badRequest(`${quote.quoteNumber} has no available, priced items for its award, so there is nothing to order.`);

        // Alternate offers (other GSM / size / make): the PO is for the material that will really come, so its
        // stock is booked right. On an MR the substitute must be accepted first (MR approver's decision); the
        // person converting may do that here when they hold the MR approve permission.
        const alternates = lines.filter(({ quoteItem }) => quoteItem.hasAlternateSpec);
        if (alternates.length && mrLinks.mrIdsOf(rfq).length) {
          const list = alternates.map(({ quoteItem, rfqItem }) => `${rfqItem.itemName || quoteItem.itemName} -> ${offeredMaterial(quoteItem, rfqItem).itemName}`).join('; ');
          if (!acceptSubstitutes) {
            throw ApiError.badRequest(`The selected quotation offers substitutes: ${list}. Open the RFQ and confirm Create PO there to accept them on the MR.`, 'SUBSTITUTE_NEEDED');
          }
          const { getAuthUser } = require('../../../core/utils/authCache');
          const { userHasPermission } = require('../../../middlewares/permission.middleware');
          // eslint-disable-next-line no-await-in-loop
          if (!userHasPermission(await getAuthUser(userId), 'materialRequisition_approve')) {
            throw ApiError.forbidden(`Accepting substitutes (${list}) needs the MR approval permission. Ask an MR approver to accept them on the MR.`);
          }
          for (const entry of alternates) {
            const { quoteItem, rfqItem, award } = entry;
            const offer = offeredMaterial(quoteItem, rfqItem);
            const shares = sharesForAward(rfqItem, Number(award.quantity) || 0);
            const sources = [];
            for (const share of shares) {
              // eslint-disable-next-line no-await-in-loop
              const current = await MaterialRequisition.findById(share.mrId).session(session).lean();
              const index = mrService.matchMrLine(current, mrLinks.lineForShare(rfqItem, share));
              if (index === -1) throw ApiError.badRequest(`"${rfqItem.itemName}" is no longer on ${current?.requisitionNo || 'the MR'}. Reload the RFQ.`);
              // eslint-disable-next-line no-await-in-loop
              const { mr, index: subIndex } = await mrService.substitute(share.mrId, userId, {
                lineId: current.items[index]._id,
                // The share is in the RFQ line's unit; the MR line counts in its own (10 Ream = 5,000 Sheets moved to
                // the substitute, not 10 Sheets). The PO line's sources below stay in the RFQ / PO line's unit
                quantity: require('./uom').qtyInUnitOf(share.qty, rfqItem, current.items[index]),
                reason: `${rfq.rfqNumber}: ${offer.reason}`,
                substitute: { itemName: offer.itemName, gsm: offer.gsm, length: offer.length, width: offer.width },
              }, { session, excludeRfqId: rfq._id });
              sources.push({ materialRequisition: mr._id, mrItemId: mr.items[subIndex]._id, mrItemIndex: subIndex, quantity: share.qty });
            }
            entry.substitute = mrLinks.sourcesOf(rfqItem)
              ? { name: offer.itemName, sources }
              : { name: offer.itemName, mrItemId: sources[0]?.mrItemId, mrItemIndex: sources[0]?.mrItemIndex };
          }
        }
        // A combined RFQ line keeps its MRs on the PO line, each with its part of what was awarded: the part of
        // the line the RFQ's other POs have not ordered yet (remainingSources)
        const poSourcesOf = (rfqItem, qty, substitute) => {
          if (substitute?.sources) return substitute.sources;
          if (!mrLinks.sourcesOf(rfqItem)) return undefined;
          return sharesForAward(rfqItem, qty).map((share) => ({ materialRequisition: share.mrId, mrItemId: share.mrItemId, mrItemIndex: share.mrItemIndex, quantity: share.qty }));
        };

        // The PO itself (lines, money, number, MR re-sum) is the purchase order service's job
        // eslint-disable-next-line no-await-in-loop
        const po = await purchaseOrderService.createFromAward({ rfq, supplier, profile, quote, lines, poSourcesOf, roundOff, threshold, quotationReview }, userId, session);
        awards.forEach((a) => { a.purchaseOrder = po._id; });
        made.push(po);
      }

      if (!made.length) {
        const list = skipped.map((q) => `${q.quoteNumber} (${q.supplier}) expired on ${new Date(q.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}`).join('; ');
        throw ApiError.badRequest(`${list}. Ask the supplier to extend it, reopen it for revision, or award another quotation.`, 'QUOTE_EXPIRED');
      }

      // Link the POs to their awards (only while the RFQ is still closed with these awards: a cancel at the same
      // moment wins cleanly); the RFQ is "PO generated" once every award has its PO
      const allDone = rfq.awards.every((a) => a.purchaseOrder);
      const linked = await VendorRFQ.updateOne(
        { _id: rfqId, status: { $ne: 2 }, rfqStatus: RFQ_STATUS.CLOSED, purchaseOrderGenerated: { $ne: true } },
        {
          $set: {
            awards: rfq.awards.map((a) => (a.toObject ? a.toObject() : a)),
            purchaseOrder: rfq.purchaseOrder || made[0]._id,
            purchaseOrderGenerated: allDone,
            ...(allDone ? { rfqStatus: RFQ_STATUS.PO_GENERATED } : {}),
            updatedBy: userId,
          },
          $addToSet: { purchaseOrders: { $each: made.map((p) => p._id) } },
        },
        { session }
      );
      if (!linked.modifiedCount) throw ApiError.conflict(`${rfq.rfqNumber} changed in the meantime (it may have been cancelled). Reload and try again.`);
      // A revision window (#12) ends when the supplier's PO is made: the PO now carries the terms
      await VendorRFQ.updateOne(
        { _id: rfqId },
        { $set: { 'suppliers.$[s].revisionOpenUntil': null } },
        { arrayFilters: [{ 's.supplier': { $in: made.map((p) => p.supplier) }, 's.revisionOpenUntil': { $ne: null } }], session }
      );
      // Their quotation links stop working too: the PO carries the terms now (P-12)
      await require('./vendorLink.service').revokeForSuppliers(rfqId, made.map((p) => p.supplier), 'Purchase order made', session);

      if (outer) return { purchaseOrder: made[0], purchaseOrders: made, skipped };
      await session.commitTransaction();
      const populated = [];
      for (const po of made) {
        // eslint-disable-next-line no-await-in-loop
        populated.push(await PurchaseOrder.findById(po._id).populate('supplier', 'supplierName email gstNo'));
      }
      return { rfq: await this.getById(rfqId), purchaseOrder: populated[0], purchaseOrders: populated, skipped };
    } catch (error) {
      if (outer) throw error;
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      if (!outer) session.endSession();
    }
  }

  /**
   * A re-order MR (goods rejected at QC, the supplier settled by debit note): the quotes of the failed PO's RFQ
   * from the OTHER suppliers, priced for what this MR needs (the agreed global flow: the shortfall MR is linked to
   * the old RFQ, so its runner-up quotes can be used again; the debit-note supplier is left out).
   * @returns {{ applies, rfq, failedPo, returnNumber, debitNoteNumber, options: [{ quoteId, quoteNumber, supplier,
   *   validUntil, expired, complete, enough, lines: [{ rfqItemIndex, itemName, unit, need, rate, gstPercent,
   *   deliveryDays, free, enough }], total }] }}
   */
  async carryOverOptions(mrId) {
    const MaterialRequisition = mongoose.model('MaterialRequisition');
    const mr = await MaterialRequisition.findOne({ _id: mrId, status: { $ne: 2 } }).select('requisitionNo isReorder sourcePurchaseReturn items supplementaryReason parentRequisition orderIncrease').lean();
    if (mr && mr.supplementaryReason?.category === 'order_increase' && mr.parentRequisition) return this.orderIncreaseOptions(mr);
    if (!mr || !mr.isReorder || !mr.sourcePurchaseReturn) return { applies: false };
    const pr = await mongoose.model('PurchaseReturn').findById(mr.sourcePurchaseReturn).select('returnNumber purchaseOrder debitNote').populate('debitNote', 'debitNoteNumber').lean();
    const po = pr ? await PurchaseOrder.findById(pr.purchaseOrder).select('poNumber linkedRfq source sourceQuote supplier').populate('supplier', 'supplierName').lean() : null;
    const base = {
      applies: true,
      returnNumber: pr?.returnNumber,
      debitNoteNumber: pr?.debitNote?.debitNoteNumber,
      failedPo: po ? { _id: po._id, poNumber: po.poNumber, supplierName: po.supplier?.supplierName, supplier: po.supplier?._id } : null,
    };
    // The RFQ the failed PO was bought on: its own awards (linkedRfq), or an earlier RFQ whose quote it reused (a
    // second debit note after a re-order: source.rfq; older POs through their quote)
    const rfqId = po?.linkedRfq || po?.source?.rfq
      || (po?.sourceQuote ? (await VendorQuote.findById(po.sourceQuote).select('vendorRFQ').lean())?.vendorRFQ : null);
    const rfq = rfqId ? await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).select('rfqNumber items awards').lean() : null;
    if (!rfq) return { ...base, rfq: null, options: [] };
    // Never offered: the failed supplier, and any supplier whose goods bought on this RFQ (or its reused quotes)
    // were already settled by a debit note
    const boughtOn = await PurchaseOrder.find({ $or: [{ linkedRfq: rfq._id }, { 'source.rfq': rfq._id }], status: { $ne: 2 } }).select('_id').lean();
    const debitNoted = await mongoose.model('PurchaseReturn').find({ purchaseOrder: { $in: boughtOn.map((p) => p._id) }, 'decision.type': 'debit_note', status: { $ne: 2 } }).select('supplier').lean();
    const excluded = [...new Set([String(po.supplier?._id || po.supplier), ...debitNoted.map((r) => String(r.supplier))])];
    base.excludedSuppliers = excluded;
    // What this MR needs from each RFQ line: its share of the line (the debit note re-pointed it to this MR)
    let needs = rfq.items.map((it, idx) => ({
      idx,
      it,
      need: (it.sources || []).filter((s) => String(mrLinks.idOf(s.materialRequisition)) === String(mr._id)).reduce((t, s) => t + (Number(s.quantity) || 0), 0),
    })).filter((n) => n.need > 0);
    if (!needs.length) {
      needs = rfq.items.map((it, idx) => {
        const own = (mr.items || []).find((l) => mrLinks.sameItem(l, it));
        // In the old RFQ line's unit (its quotes' quantities and rates are per that unit)
        return { idx, it, need: own ? require('./uom').qtyInUnitOf(Math.max(0, require('./mrLineReview').allowedQty(own) - (Number(own.poQty) || 0)), own, it) : 0 };
      }).filter((n) => n.need > 0);
    }
    const quotes = await VendorQuote.find({ vendorRFQ: rfq._id, status: { $ne: 2 }, supplier: { $nin: excluded } })
      .populate('supplier', 'supplierName state').lean();
    const options = quotes.map((q) => {
      const lines = needs.map(({ idx, it, need }) => {
        const position = (q.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === idx);
        const line = position === -1 ? null : q.items[position];
        if (!isOrderableLine(line)) return null;
        // What this quote already holds on the line (its own awards) is not offered again
        const held = (rfq.awards || []).filter((a) => a.rfqItemIndex === idx && String(a.quote) === String(q._id)).reduce((t, a) => t + (Number(a.quantity) || 0), 0);
        const free = Math.max(0, Math.round(((Number(line.quotedQty) || 0) - held) * 1e6) / 1e6);
        return { rfqItemIndex: idx, itemName: it.itemName, unit: it.unit, need, rate: line.rate, gstPercent: line.gstPercent, deliveryDays: line.deliveryDays, free, enough: free + 1e-9 >= need };
      });
      const complete = lines.every(Boolean);
      const total = complete ? Math.round(lines.reduce((t, l) => t + l.rate * l.need, 0) * 100) / 100 : null;
      return { quoteId: q._id, quoteNumber: q.quoteNumber, supplier: q.supplier, validUntil: q.validUntil, expired: isPastValidityDay(q.validUntil), complete, enough: complete && lines.every((l) => l.enough), lines, total };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { ...base, rfq: { _id: rfq._id, rfqNumber: rfq.rfqNumber }, options };
  }

  /**
   * The main MR's RFQ an order-increase MR can reuse: the newest RFQ (not cancelled) of the main MR that asked every
   * item this MR needs and has quotes. null when there is none.
   */
  async orderIncreaseRfq(mr) {
    const lines = (mr.items || []).filter((l) => require('./mrLineReview').allowedQty(l) > 0);
    if (!lines.length || !mr.parentRequisition) return null;
    const rfqs = await VendorRFQ.find({ ...mrLinks.ofMr(mrLinks.idOf(mr.parentRequisition)), status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } })
      .select('rfqNumber items awards createdAt').sort({ createdAt: -1 }).lean();
    for (const rfq of rfqs) {
      const covers = lines.every((l) => (rfq.items || []).some((it) => mrLinks.sameItem(l, it)));
      // eslint-disable-next-line no-await-in-loop
      if (covers && await VendorQuote.exists({ vendorRFQ: rfq._id, status: { $ne: 2 } })) return rfq;
    }
    return null;
  }

  /**
   * Order increase (the sales order grew; user decision 2026-10-23): the same screens as a debit-note re-order, but
   * nobody failed, so every supplier of the main MR's RFQ is offered (also the one we bought from) and the quoted
   * RATE is used for the new quantity (no "free quantity" check). A quote must still be valid and quote every item.
   */
  async orderIncreaseOptions(mr) {
    const MaterialRequisition = mongoose.model('MaterialRequisition');
    const parent = await MaterialRequisition.findById(mrLinks.idOf(mr.parentRequisition)).select('requisitionNo').lean();
    const base = { applies: true, kind: 'order_increase', parentMr: parent ? { _id: parent._id, requisitionNo: parent.requisitionNo } : null, orderIncrease: mr.orderIncrease || null, failedPo: null };
    const rfq = await this.orderIncreaseRfq(mr);
    if (!rfq) return { ...base, rfq: null, options: [] };
    const { allowedQty } = require('./mrLineReview');
    const needs = rfq.items.map((it, idx) => {
      const own = (mr.items || []).find((l) => mrLinks.sameItem(l, it));
      // In the old RFQ line's unit (its quotes' rates are per that unit)
      return { idx, it, need: own ? require('./uom').qtyInUnitOf(Math.max(0, allowedQty(own) - (Number(own.poQty) || 0)), own, it) : 0 };
    }).filter((n) => n.need > 0);
    const quotes = await VendorQuote.find({ vendorRFQ: rfq._id, status: { $ne: 2 } }).populate('supplier', 'supplierName state').lean();
    const options = quotes.map((q) => {
      const lines = needs.map(({ idx, it, need }) => {
        const position = (q.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === idx);
        const line = position === -1 ? null : q.items[position];
        if (!isOrderableLine(line)) return null;
        return { rfqItemIndex: idx, itemName: it.itemName, unit: it.unit, need, rate: line.rate, gstPercent: line.gstPercent, deliveryDays: line.deliveryDays, free: need, enough: true };
      });
      const complete = lines.every(Boolean);
      const total = complete ? Math.round(lines.reduce((t, l) => t + l.rate * l.need, 0) * 100) / 100 : null;
      return { quoteId: q._id, quoteNumber: q.quoteNumber, supplier: q.supplier, validUntil: q.validUntil, expired: isPastValidityDay(q.validUntil), complete, enough: complete, lines, total };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { ...base, rfq: { _id: rfq._id, rfqNumber: rfq.rfqNumber }, options };
  }

  /**
   * The carried quotes of a new RFQ, recorded as its quotes when it is sent: the old quote's rate, GST, lead time
   * and validity for the WHOLE quantity this RFQ asks (rate-based, user decision 2026-10-23: the options offer a quote
   * as "enough" by its rate, so the carried quotation must offer the full quantity, or the increase could never be
   * fully awarded), with the old quote's freight / packing / other in proportion. A rate quoted per another unit
   * (old RFQ in Sheets, this one in Ream) is converted. Runs in the send transaction (session).
   */
  async recordCarriedQuotes(rfqId, userId, session = null) {
    const uom = require('./uom');
    const rfq = await VendorRFQ.findById(rfqId).select('rfqNumber items suppliers carriedQuotes materialRequisition').session(session).lean();
    // A supplier taken off the draft afterwards no longer brings its old quote
    const onRfq = new Set((rfq?.suppliers || []).filter((s) => s.responseStatus !== 'withdrawn').map((s) => String(s.supplier)));
    // Older entries without a reason: from the RFQ's MR (order increase, else a debit-note re-order)
    let mrReason = null;
    const reasonOf = async (carried) => {
      if (carried.reason) return carried.reason;
      if (!mrReason) {
        const mr = rfq.materialRequisition ? await MaterialRequisition.findById(rfq.materialRequisition).select('supplementaryReason').session(session).lean() : null;
        mrReason = mr?.supplementaryReason?.category === 'order_increase' ? 'order_increase' : 'debit_note';
      }
      return mrReason;
    };
    for (const carried of rfq?.carriedQuotes || []) {
      if (carried.quoteId || !onRfq.has(String(carried.supplier))) continue;
      // eslint-disable-next-line no-await-in-loop
      const old = await VendorQuote.findById(carried.fromQuote).session(session).lean();
      // eslint-disable-next-line no-await-in-loop
      const oldRfq = old ? await VendorRFQ.findById(old.vendorRFQ).select('rfqNumber items').session(session).lean() : null;
      if (!old || !oldRfq) continue;
      const orderable = (old.items || []).map((l, i) => ({ l, i })).filter(({ l }) => isOrderableLine(l));
      const quotedTotal = orderable.reduce((t, { l }) => t + (Number(l.quotedQty) || 0) * (Number(l.rate) || 0), 0);
      const items = rfq.items.map((it, idx) => {
        const hit = orderable.find(({ l, i }) => mrLinks.sameItem(oldRfq.items[rfqLineIndex(oldRfq, l, i)] || l, it));
        const line = hit?.l;
        if (!line) return { rfqItemIndex: idx, itemName: it.itemName, unit: it.unit, isAvailable: false, remarks: `Not quoted on ${oldRfq.rfqNumber}` };
        // Rate per this RFQ's unit: one unit here is so many units of the old line (1 Ream = 100 Sheets)
        const oldLine = oldRfq.items[rfqLineIndex(oldRfq, line, hit.i)] || line;
        const perUnit = uom.qtyInUnitOf(1, it, oldLine) || 1;
        const rate = Math.round((Number(line.rate) || 0) * perUnit * 1e4) / 1e4;
        return { rfqItemIndex: idx, itemName: it.itemName, unit: it.unit, quotedQty: Number(it.quantity) || 0, rate, gstPercent: line.gstPercent, deliveryDays: line.deliveryDays, isAvailable: true, remarks: `From ${old.quoteNumber} on ${oldRfq.rfqNumber}${perUnit !== 1 ? ` (₹${line.rate} per ${oldLine.unit})` : ''}` };
      });
      const thisTotal = items.filter((l) => l.isAvailable).reduce((t, l) => t + l.quotedQty * l.rate, 0);
      // Charges in proportion to the value ordered (an increase may be larger than the old quotation: up to all of them)
      const share = quotedTotal > 0 ? thisTotal / quotedTotal : 0;
      const part = (v) => Math.round((Number(v) || 0) * share * 100) / 100;
      // eslint-disable-next-line no-await-in-loop
      const why = (await reasonOf(carried)) === 'order_increase' ? 'order increase: the old rate reused for the new quantity' : 're-order after a debit note';
      // eslint-disable-next-line no-await-in-loop
      const made = await this.recordQuote(rfqId, {
        supplier: String(carried.supplier),
        validUntil: old.validUntil,
        supplierRefNumber: old.supplierRefNumber || undefined,
        paymentTerms: old.paymentTerms || undefined,
        deliveryTerms: old.deliveryTerms || undefined,
        freightCharges: part(old.freightCharges),
        packingCharges: part(old.packingCharges),
        otherCharges: part(old.otherCharges),
        remarks: `Carried over from ${old.quoteNumber} on ${oldRfq.rfqNumber} (${why})`,
        items,
      }, userId, { session });
      const quoteId = made?.quote?._id || made?._id;
      // eslint-disable-next-line no-await-in-loop
      await VendorRFQ.updateOne({ _id: rfqId, 'carriedQuotes._id': carried._id }, { $set: { 'carriedQuotes.$.quoteId': quoteId } }, { session });
    }
  }

  /**
   * An RFQ that opens again for a new selection (Undo selection, or its last award released) asks only for what its
   * MRs still need: part of a line may have been bought meanwhile through another RFQ / PO (an award for less than
   * the line, a PO lowered before it was sent). Each line (and each MR share of a combined line) is cut to what its
   * MR line still needs, counting everything else on order or in other open RFQs; a line nothing is left for keeps
   * quantity 0 (it cannot be awarded). Mutates rfq.items; returns what was cut, e.g. ['Board 100 → 60'].
   */
  async fitItemsToMrNeeds(rfq) {
    const mrIds = mrLinks.mrIdsOf(rfq);
    if (!mrIds.length) return [];
    const mrs = await MaterialRequisition.find({ _id: { $in: mrIds }, status: { $ne: STATUS.DELETED } }).lean();
    const planning = require('./mrPlanning.service');
    const uom = require('./uom');
    const plans = await planning.getRfqPlans(mrs, { excludeRfqId: rfq._id });
    const left = new Map();
    mrs.forEach((mr) => (plans.get(String(mr._id))?.items || []).forEach((p) => {
      left.set(`${mr._id}:${p.index}`, Math.max(0, (Number(p.need) || 0) - (Number(p.onOrder) || 0) - (Number(p.rfqQty) || 0)));
    }));
    const cut = [];
    const round6 = (v) => Math.round(v * 1e6) / 1e6;
    (rfq.items || []).forEach((item) => {
      const sources = (item.sources || []).length
        ? item.sources
        : [{ materialRequisition: rfq.materialRequisition, mrItemId: item.mrItemId, mrItemIndex: item.mrItemIndex, quantity: item.quantity }];
      let total = 0;
      sources.forEach((src) => {
        const mr = mrs.find((m) => String(m._id) === mrLinks.idOf(src.materialRequisition));
        const want = Number(src.quantity) || 0;
        const index = mr ? planning.matchMrLine(mr, mrLinks.lineForShare(item, { mrItemId: src.mrItemId, mrItemIndex: src.mrItemIndex })) : -1;
        if (!mr || index === -1 || !(want > 0)) { total += want; return; }
        const key = `${mr._id}:${index}`;
        const inMrUnit = uom.qtyInUnitOf(want, item, mr.items[index]) || want;
        const keep = Math.min(inMrUnit, left.get(key) ?? inMrUnit);
        left.set(key, Math.max(0, (left.get(key) ?? 0) - keep));
        const qty = round6(want * (keep / inMrUnit));
        if (item.sources?.length) src.quantity = qty;
        total += qty;
      });
      total = round6(total);
      if (total < (Number(item.quantity) || 0) - 1e-9) {
        cut.push(`${item.itemName} ${item.quantity} → ${total}`);
        item.quantity = total;
      }
    });
    return cut;
  }

  /**
   * Per PO line: what its debit notes / review scraps closed short (purchase returns) and the plain short close (the
   * PO's "Close short": the rest of shortClosedQty). A debit note does not edit the old RFQ (the quantity is bought
   * again through the re-order MR, its award stays as it was); a plain short close gives its quantity back to the RFQ.
   * @returns {Map<string, { debited, plain }>} PO line id -> quantities
   */
  async closedShortParts(po, session) {
    const parts = new Map();
    const lines = po?.items || [];
    if (!lines.some((l) => (Number(l.shortClosedQty) || 0) > 0)) return parts;
    const returns = await mongoose.model('PurchaseReturn').find({ purchaseOrder: po._id, status: { $ne: STATUS.DELETED } })
      .select('items.poItemId items.poItemIndex items.grnItemIndex items.shortClosedQty items.scrapClosedQty').session(session).lean();
    const debited = lines.map(() => 0);
    returns.forEach((pr) => (pr.items || []).forEach((item) => {
      let index = item.poItemId ? lines.findIndex((l) => String(l._id) === String(item.poItemId)) : -1;
      if (index === -1) index = Number.isInteger(item.poItemIndex) ? item.poItemIndex : item.grnItemIndex;
      if (debited[index] === undefined) return;
      debited[index] += (Number(item.shortClosedQty) || 0) + (Number(item.scrapClosedQty) || 0);
    }));
    lines.forEach((l, i) => {
      const closed = Number(l.shortClosedQty) || 0;
      const fromReturns = Math.min(closed, Math.round(debited[i] * 1e6) / 1e6);
      parts.set(String(l._id), { debited: fromReturns, plain: Math.round((closed - fromReturns) * 1e6) / 1e6 });
    });
    return parts;
  }

  /**
   * Guard: the awards of one RFQ line never add up to more than the line asks (a PO raised to its quotation while
   * another supplier holds part of the line, a re-award on top, older inflated data...). Refused with the figures.
   */
  assertAwardsWithinLines(rfq) {
    const perLine = new Map();
    (rfq.awards || []).forEach((a) => perLine.set(a.rfqItemIndex, (perLine.get(a.rfqItemIndex) || 0) + (Number(a.quantity) || 0)));
    for (const [index, total] of perLine) {
      const item = rfq.items[index];
      if (item && total > (Number(item.quantity) || 0) + 1e-6) {
        throw ApiError.badRequest(`${item.itemName}: ${rfq.rfqNumber} asks for ${item.quantity} ${item.unit || ''}; its awards would add up to ${Math.round(total * 1e6) / 1e6}. Lower the PO quantity (another supplier holds the rest of the line).`.replace(/ ;/, ';'));
      }
    }
  }

  /**
   * The awards of a PO from this RFQ follow its lines (called in the PO's save transaction): a line's quantity is its
   * award's quantity; an award whose line was removed (a draft only) is selected again without a PO, so Send for PO
   * makes a new draft for it (or Undo selection). Lines are matched by rfqItemId (POs made by Send for PO carry it).
   * What a plain short close took off the line is not the award's any more (it was released to the RFQ when it was
   * closed, releaseAwardsOfPo): the award is the line quantity less that (fix 2026-10-24: a revision of a
   * short-closed PO set it back to the full line, so a later short close released too much). A debit note's close
   * stays in the award (the old RFQ is not edited for it).
   */
  async syncAwardsToPo(po, session) {
    if (!po?.linkedRfq || (po.items || []).some((l) => !l.rfqItemId)) return;
    const rfq = await VendorRFQ.findOne({ _id: po.linkedRfq, status: { $ne: 2 } }).session(session);
    if (!rfq) return;
    const closed = await this.closedShortParts(po, session);
    let changed = false;
    const mine = (rfq.awards || []).filter((a) => String(a.purchaseOrder) === String(po._id));
    // Awards of this PO per line (normally one; a re-award may have put a second one on the same PO line)
    const byLine = new Map();
    mine.forEach((a) => {
      const rfqItemId = String(rfq.items[a.rfqItemIndex]?._id || '');
      const line = (po.items || []).find((l) => String(l.rfqItemId) === rfqItemId);
      if (!line) {
        a.purchaseOrder = undefined;
        changed = true;
        return;
      }
      const key = String(line._id);
      if (!byLine.has(key)) byLine.set(key, { line, awards: [] });
      byLine.get(key).awards.push(a);
    });
    byLine.forEach(({ line, awards }) => {
      const target = Math.max(0, Math.round(((Number(line.quantity) || 0) - (closed.get(String(line._id))?.plain || 0)) * 1e6) / 1e6);
      // The first award takes the line less what the others hold
      const others = awards.slice(1).reduce((t, a) => t + (Number(a.quantity) || 0), 0);
      const qty = Math.max(0, Math.round((target - others) * 1e6) / 1e6);
      if (Math.abs(qty - (Number(awards[0].quantity) || 0)) > 1e-9) {
        awards[0].quantity = qty;
        changed = true;
      }
    });
    if (!changed) return;
    this.assertAwardsWithinLines(rfq);
    rfq.purchaseOrderGenerated = rfq.awards.length > 0 && rfq.awards.every((x) => x.purchaseOrder);
    rfq.rfqStatus = rfq.purchaseOrderGenerated ? RFQ_STATUS.PO_GENERATED : RFQ_STATUS.CLOSED;
    rfq.updatedBy = po.updatedBy;
    await rfq.save({ session });
    // The RFQ's Quotation Review follows (an award waits for its PO again: selected)
    await require('./quotationReview.service').syncFromRfq(rfq._id, session, { by: po.updatedBy });
  }

  /**
   * Awards released by a draft PO deleted before deleting a draft stopped marking them read as plain selected awards
   * (rfq: a document; saved by the caller)
   */
  async forgetDeletedDrafts(rfq, session) {
    const ids = (rfq.awards || []).map((a) => a.releasedFrom).filter(Boolean);
    if (!ids.length) return;
    const gone = new Set((await PurchaseOrder.find({ _id: { $in: ids }, status: STATUS.DELETED }).select('_id').session(session).lean()).map((p) => String(p._id)));
    rfq.awards.forEach((a) => { if (a.releasedFrom && gone.has(String(a.releasedFrom))) a.releasedFrom = undefined; });
  }

  /**
   * A PO made from this RFQ was cancelled (before receipt, or short-closed after a part receipt): its awards are
   * detached so the quantity is open again on the RFQ, and the RFQ goes back to "suppliers selected". Called by
   * purchaseOrder.service in the cancel transaction. What was already received on the PO stays ordered; only the
   * rest is open: the award keeps the open quantity.
   */
  async releaseAwardsOfPo(po, session, { closedShort = false, handovers = [], deletedDraft = false } = {}) {
    if (!po.linkedRfq) return;
    const rfq = await VendorRFQ.findOne({ _id: po.linkedRfq, status: { $ne: 2 } }).session(session);
    if (!rfq) return;
    const released = [];
    const closed = await this.closedShortParts(po, session);
    (rfq.awards || []).forEach((a) => {
      if (String(a.purchaseOrder) !== String(po._id)) return;
      const line = (po.items || []).find((l) => String(l.rfqItemId) === String(rfq.items[a.rfqItemIndex]?._id)) || po.items[a.rfqItemIndex];
      // Cancelled PO: everything not received comes back. Short-closed PO: only the part closed short does; the
      // award on the PO keeps what was received (and what is still expected, if any). What a debit note / review
      // scrap closed is bought again through its re-order MR, never released here (it would be bought twice)
      const received = Number(line?.receivedQty) || 0;
      const parts = (line && closed.get(String(line._id))) || { debited: 0, plain: Number(line?.shortClosedQty) || 0 };
      const open = closedShort
        ? Math.max(0, Math.round((a.quantity - Math.max(0, (Number(line?.quantity) || 0) - parts.plain)) * 1e6) / 1e6)
        : Math.max(0, Math.round((a.quantity - received - parts.debited) * 1e6) / 1e6);
      if (open <= 0) return;
      if (closedShort) {
        a.quantity = Math.round((a.quantity - open) * 1e6) / 1e6; // stays with the PO
        // Split off the award, not a new award: awardedQty 0 (the award keeps what was awarded)
        released.push({ rfqItemIndex: a.rfqItemIndex, supplier: a.supplier, quote: a.quote, quantity: open, awardedQty: 0, rate: a.rate, releasedFrom: po._id, supplierSnapshot: a.supplierSnapshot?.toObject ? a.supplierSnapshot.toObject() : a.supplierSnapshot });
      } else {
        // A deleted draft never reached the supplier: its award is simply selected again (Send for PO / Undo
        // selection); a cancelled PO's quantity is marked as coming from it (re-award or release, never the same supplier)
        if (!deletedDraft) a.releasedFrom = po._id;
        a.quantity = open;
        a.purchaseOrder = undefined;
        released.push(a);
      }
    });
    if (!released.length) return;
    // A debit note handed the quantity to an urgent re-order MR: that MR is bought like any approved MR (its own
    // review, then a new RFQ that can carry this RFQ's other valid quotes). Nothing stays open here: the RFQ keeps
    // its history (the cut on the PO) and stays "PO generated". A plain cancel / short-close (no debit note)
    // leaves the quantity open on this RFQ for the runner-up (re-award) or a new RFQ (release).
    const handedOver = handovers.length > 0;
    if (closedShort && !handedOver) {
      released.filter((r) => !r.purchaseOrder && !rfq.awards.includes(r)).forEach((r) => {
        // A second short close of the same line adds to the part still open from the first (one open award per line
        // and quotation, so a re-award makes one PO line of it)
        const same = rfq.awards.find((x) => !x.purchaseOrder && x.rfqItemIndex === r.rfqItemIndex && String(x.quote) === String(r.quote) && String(x.releasedFrom) === String(po._id));
        if (same) same.quantity = Math.round((same.quantity + r.quantity) * 1e6) / 1e6;
        else rfq.awards.push(r);
      });
    }
    rfq.awards = rfq.awards.filter((a) => a.quantity > 0);
    // #16: the RFQ line's demand for that part now belongs to the re-order MR (lineage: RFQ linked to both MRs)
    handovers.forEach((h) => this.repointLineSource(rfq, po, h));
    if (!closedShort) {
      rfq.purchaseOrders = (rfq.purchaseOrders || []).filter((id) => String(id) !== String(po._id));
      if (String(rfq.purchaseOrder) === String(po._id)) rfq.purchaseOrder = rfq.purchaseOrders[0] || undefined;
    }
    if (handedOver) {
      rfq.purchaseOrderGenerated = rfq.awards.length > 0 && rfq.awards.every((a) => a.purchaseOrder);
      rfq.rfqStatus = rfq.purchaseOrderGenerated ? RFQ_STATUS.PO_GENERATED : RFQ_STATUS.CLOSED;
    } else {
      rfq.purchaseOrderGenerated = false;
      rfq.rfqStatus = RFQ_STATUS.CLOSED;
    }
    rfq.updatedBy = po.updatedBy;
    await rfq.save({ session });
    await require('./quotationReview.service').syncFromRfq(rfq._id, session, { by: po.updatedBy });
    if (handedOver) {
      const what = released.map((a) => `${a.quantity} ${rfq.items[a.rfqItemIndex]?.unit || ''} ${rfq.items[a.rfqItemIndex]?.itemName || ''}`.replace(/\s+/g, ' ').trim()).join(', ');
      await require('./rfqCommunication.service').logCommunication(rfq._id, [{ type: 'award_dropped', by: po.updatedBy, detail: `${what} cut from ${po.poNumber} by a debit note: bought again through the re-order MR (a new RFQ)` }], session);
    }
  }

  /** The RFQ line a PO line was made from (its rfqItemId, else the same material) */
  rfqLineOfPoLine(rfq, poLine) {
    if (!poLine) return -1;
    let index = poLine.rfqItemId ? rfq.items.findIndex((it) => String(it._id) === String(poLine.rfqItemId)) : -1;
    if (index === -1) index = rfq.items.findIndex((it) => mrLinks.sameItem(poLine, it));
    return index;
  }

  /**
   * Move `quantity` of an RFQ line's demand from one MR to another MR line (in memory, on the loaded RFQ). A line
   * without sources first becomes one source: the RFQ's MR with the whole line.
   * @param {{ poLineId, fromMrId, to: { materialRequisition, mrItemId, mrItemIndex }, quantity }} h
   */
  repointLineSource(rfq, po, h) {
    const poLine = (po.items || []).find((l) => String(l._id) === String(h.poLineId));
    const index = this.rfqLineOfPoLine(rfq, poLine);
    if (index === -1 || !(h.quantity > 0) || !h.fromMrId || !h.to?.materialRequisition) return;
    const rfqItem = rfq.items[index];
    const sources = mrLinks.sourcesOf(rfqItem)
      ? rfqItem.sources.map((x) => ({ materialRequisition: mrLinks.idOf(x.materialRequisition), mrItemId: x.mrItemId, mrItemIndex: x.mrItemIndex, quantity: Number(x.quantity) || 0 }))
      : [{ materialRequisition: mrLinks.idOf(rfq.materialRequisition), mrItemId: rfqItem.mrItemId, mrItemIndex: rfqItem.mrItemIndex, quantity: Number(rfqItem.quantity) || 0 }];
    let left = Number(h.quantity) || 0;
    sources.filter((x) => x.materialRequisition === String(h.fromMrId)).forEach((x) => {
      const take = Math.min(left, x.quantity);
      x.quantity = Math.round((x.quantity - take) * 1e6) / 1e6;
      left = Math.round((left - take) * 1e6) / 1e6;
    });
    const moved = Math.round(((Number(h.quantity) || 0) - left) * 1e6) / 1e6;
    if (moved <= 0) return;
    const target = sources.find((x) => mrLinks.sameMrLine(x, h.to));
    if (target) target.quantity = Math.round((target.quantity + moved) * 1e6) / 1e6;
    else sources.push({ materialRequisition: mrLinks.idOf(h.to.materialRequisition), mrItemId: h.to.mrItemId, mrItemIndex: h.to.mrItemIndex, quantity: moved });
    rfqItem.sources = sources.filter((x) => x.quantity > 0);
  }

  /**
   * The debit note that handed a quantity over to the re-order MR was cancelled (#16, reverse): the PO owes the
   * quantity again, so the award goes back on the PO and the RFQ line's demand back to the original MR. Refused
   * when the quantity was already given to another supplier (re-award): that must be undone first.
   * @param {{ restored: [{ poLineId, quantity }], fromMrId }} - the re-order MR that held the demand
   */
  async reattachAwardsOfPo(po, session, { restored = [], fromMrId } = {}) {
    if (!po.linkedRfq || !restored.length) return;
    const rfq = await VendorRFQ.findOne({ _id: po.linkedRfq, status: { $ne: 2 } }).session(session);
    if (!rfq) return;
    // Debit notes no longer edit the old RFQ (its awards and lines stay as they were): only one raised before that
    // change cut the award / moved the line's demand to the re-order MR, and only that is put back here
    const handedOver = (rfq.awards || []).some((a) => String(a.releasedFrom) === String(po._id))
      || (fromMrId && (rfq.items || []).some((it) => (it.sources || []).some((x) => mrLinks.idOf(x.materialRequisition) === String(fromMrId))));
    if (!handedOver) return;
    const reawarded = (rfq.awards || []).filter((a) => String(a.replacesPurchaseOrder) === String(po._id));
    if (reawarded.length) {
      const quotes = await VendorQuote.find({ _id: { $in: reawarded.map((a) => a.quote) } }).select('quoteNumber').session(session).lean();
      const pos = await PurchaseOrder.find({ _id: { $in: reawarded.map((a) => a.purchaseOrder).filter(Boolean) } }).select('poNumber').session(session).lean();
      const where = [...quotes.map((q) => q.quoteNumber), ...pos.map((p) => p.poNumber)].join(', ');
      throw ApiError.badRequest(`The quantity this debit note closed on ${po.poNumber} was re-awarded on ${rfq.rfqNumber} (${where}). Cancel that first, then cancel the debit note.`);
    }
    let changed = false;
    restored.forEach(({ poLineId, quantity }) => {
      const poLine = (po.items || []).find((l) => String(l._id) === String(poLineId));
      const index = this.rfqLineOfPoLine(rfq, poLine);
      if (index === -1 || !(quantity > 0)) return;
      let left = Math.round(quantity * 1e6) / 1e6;
      const held = rfq.awards.find((a) => a.rfqItemIndex === index && String(a.purchaseOrder) === String(po._id));
      const open = rfq.awards.find((a) => a.rfqItemIndex === index && !a.purchaseOrder && String(a.releasedFrom) === String(po._id));
      if (open) {
        const take = Math.min(open.quantity, left);
        open.quantity = Math.round((open.quantity - take) * 1e6) / 1e6;
        if (held) held.quantity = Math.round((held.quantity + take) * 1e6) / 1e6;
        else { open.quantity = Math.round((open.quantity + take) * 1e6) / 1e6; open.purchaseOrder = po._id; open.releasedFrom = undefined; }
        left = Math.round((left - take) * 1e6) / 1e6;
      }
      // Released to a new RFQ in the meantime (award dropped): the PO's award simply takes the quantity back
      if (left > 0 && held) held.quantity = Math.round((held.quantity + left) * 1e6) / 1e6;
      // The line's demand goes back to the MR that handed it over (the one the cut came off)
      if (fromMrId) {
        const ordered = Math.max(0, (Number(poLine.quantity) || 0) - (Number(poLine.shortClosedQty) || 0));
        const back = mrLinks.loserOf(po, poLine, ordered, quantity);
        if (back) this.repointLineSource(rfq, po, { poLineId, fromMrId, to: { materialRequisition: back.mrId, mrItemId: back.mrItemId, mrItemIndex: back.mrItemIndex }, quantity });
      }
      changed = true;
    });
    if (!changed) return;
    rfq.awards = rfq.awards.filter((a) => a.quantity > 0);
    rfq.purchaseOrderGenerated = rfq.awards.length > 0 && rfq.awards.every((a) => a.purchaseOrder);
    rfq.rfqStatus = rfq.purchaseOrderGenerated ? RFQ_STATUS.PO_GENERATED : RFQ_STATUS.CLOSED;
    rfq.updatedBy = po.updatedBy;
    await rfq.save({ session });
    await require('./quotationReview.service').syncFromRfq(rfq._id, session, { by: po.updatedBy });
  }

  /**
   * Option 3B (#16 / #12): no quotation on this RFQ can take the open quantity (runner-up expired, none left,
   * rate unacceptable): the open award is dropped so the MR shows the quantity as "to RFQ" again and a new RFQ
   * can be raised for it. The RFQ's other awards and their POs are untouched.
   * The only award dropped (fix 2026-10-24): the same as a split award, the RFQ does NOT reopen (that would keep the
   * quantity "in RFQ" and let the failed supplier be selected again at once). It stays closed with nothing awarded
   * ("released", isReleased): the quantity is requestable on a new RFQ; another supplier may still be chosen here
   * (selectQuote, for what the MR still needs then), never the supplier whose PO was cancelled.
   */
  async dropAward(rfqId, { purchaseOrderId, quoteId, reason }, userId, { session: outer = null, viaReview = false } = {}) {
    if (!viaReview) await require('./quotationReview.service').assertDirectAllowed(rfqId, 'drop-award');
    // Inside the Quotation Review's transaction (outer): the CS service commits, then reads the result
    const session = outer || await mongoose.startSession();
    if (!outer) session.startTransaction();
    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      if (rfq.rfqStatus !== RFQ_STATUS.CLOSED) throw ApiError.badRequest(`${rfq.rfqNumber} has no open award to release.`);
      const open = openAwardsOf(rfq, { purchaseOrderId, fromQuoteId: quoteId, includeReawards: true });
      if (!open.length) throw ApiError.badRequest('Nothing is open on this RFQ for that (its quantity was already re-awarded, ordered or released).');
      const text = String(reason || '').trim();
      const what = open.map((a) => `${a.quantity} ${rfq.items[a.rfqItemIndex]?.unit || ''} ${rfq.items[a.rfqItemIndex]?.itemName || ''}`.replace(/\s+/g, ' ').trim()).join(', ');
      rfq.awards = rfq.awards.filter((a) => !open.includes(a));
      // A quotation that held only the dropped award is no longer selected
      const stillAwarded = new Set(rfq.awards.map((a) => String(a.quote)));
      const unselect = [...new Set(open.map((a) => String(a.quote)))].filter((id) => !stillAwarded.has(id));
      if (unselect.length) {
        await VendorQuote.updateMany({ _id: { $in: unselect }, quoteStatus: QUOTE_STATUS.SELECTED }, { $set: { quoteStatus: QUOTE_STATUS.REJECTED, rejectionReason: `Open award released to a new RFQ: ${text}` } }, { session });
      }
      // The supplier whose PO was cancelled (its award released from that PO) is never selected again on this RFQ
      const failed = [...new Set(open.filter((a) => a.releasedFrom).map((a) => String(a.quote)))];
      if (failed.length) {
        await VendorQuote.updateMany({ _id: { $in: failed }, 'awardWithdrawn.at': { $exists: false } }, { $set: { awardWithdrawn: { at: new Date(), by: userId, purchaseOrder: open.find((a) => a.releasedFrom).releasedFrom, reason: `award released to a new RFQ: ${text}` } } }, { session });
      }
      if (rfq.awards.length) {
        rfq.purchaseOrderGenerated = rfq.awards.every((a) => a.purchaseOrder);
        rfq.rfqStatus = rfq.purchaseOrderGenerated ? RFQ_STATUS.PO_GENERATED : RFQ_STATUS.CLOSED;
      } else {
        // Nothing awarded any more: released (isReleased). It stays closed, so the MR counts nothing in it and the
        // quantity is requestable on a new RFQ; another supplier can still be selected here, or the RFQ cancelled
        rfq.purchaseOrderGenerated = false;
        rfq.rfqStatus = RFQ_STATUS.CLOSED;
        rfq.selectedQuote = undefined;
        rfq.selectedSupplier = undefined;
      }
      rfq.selectionReason = [rfq.selectionReason, `Released ${what} to a new RFQ: ${text}`].filter(Boolean).join(' · ');
      rfq.updatedBy = userId;
      await rfq.save({ session });
      await require('./rfqCommunication.service').logCommunication(rfq._id, [{ type: 'award_dropped', by: userId, detail: `${what} released: ${text}` }], session);
      if (outer) return null;
      await session.commitTransaction();
      logger.info('RFQ open award released to a new RFQ', { rfq: rfq.rfqNumber, purchaseOrderId, userId });
      return this.getById(rfqId);
    } catch (error) {
      if (outer) throw error;
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      if (!outer) session.endSession();
    }
  }

  /** The RFQ with its suppliers and buyer for supplier emails, and one of its quotations */
  async rfqAndQuote(rfqId, quoteId) {
    const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } })
      .populate('suppliers.supplier', 'supplierName email concernPersonEmail concernPersonName')
      .populate('createdBy', 'name email')
      .lean();
    if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    if (rfq.rfqStatus === RFQ_STATUS.CANCELLED) throw ApiError.badRequest(`${rfq.rfqNumber} is cancelled.`);
    const quote = await VendorQuote.findOne({ _id: quoteId, vendorRFQ: rfqId, status: { $ne: 2 } });
    if (!quote) throw new ApiError('Quote not found for this RFQ', HTTP_STATUS.NOT_FOUND);
    const entry = (rfq.suppliers || []).find((e) => String(e.supplier?._id || e.supplier) === String(quote.supplier));
    if (!entry || entry.responseStatus === 'withdrawn') throw ApiError.badRequest('This supplier is no longer part of the RFQ.');
    return { rfq, quote, entry };
  }

  /** Validity "until 25 Oct" means the whole of 25 Oct, India time */
  endOfValidityDay(value) {
    const day = new Date(value);
    if (Number.isNaN(day.getTime())) throw ApiError.badRequest('Give a valid date.');
    return new Date(`${day.toISOString().slice(0, 10)}T23:59:59.999+05:30`);
  }

  /**
   * Option 1 (#12): ask the supplier to keep its quotation valid for longer. The supplier confirms the new date on
   * its quotation page (Extend validity); the buyer can also record it by hand (extendQuoteValidity) when the
   * supplier confirmed by phone or email.
   */
  async requestExtension(rfqId, quoteId, { reason } = {}, userId) {
    const { rfq, quote, entry } = await this.rfqAndQuote(rfqId, quoteId);
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
    const communication = require('./rfqCommunication.service');
    const result = await communication.emailEntry(rfq, entry, 'extension', {
      userId,
      reason: String(reason || '').trim() || undefined,
      extra: { quoteNumber: quote.quoteNumber, validUntil: quote.validUntil },
    });
    if (!result.success) throw ApiError.badRequest(`Could not email ${result.supplierName}: ${result.error}. Confirm with the supplier another way and record the extension here.`);
    await communication.logCommunication(rfq._id, [{ type: 'extension_requested', supplier: quote.supplier, supplierName: result.supplierName, by: userId, detail: `Asked to extend ${quote.quoteNumber} (valid until ${new Date(quote.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })})${reason ? `: ${reason}` : ''}` }]);
    return { emailed: result.email, supplierName: result.supplierName };
  }

  /** Buyer records a validity extension the supplier confirmed outside the system (note required) */
  async extendQuoteValidity(rfqId, quoteId, { validUntil, note } = {}, userId) {
    const { rfq, quote, entry } = await this.rfqAndQuote(rfqId, quoteId);
    const to = this.endOfValidityDay(validUntil);
    const text = String(note || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Say how the supplier confirmed the extension (e.g. "confirmed by email on 12 Oct").');
    if (to <= new Date()) throw ApiError.badRequest('The new validity date must be today or later.');
    if (quote.validUntil && to <= new Date(quote.validUntil)) throw ApiError.badRequest(`The new date must be after the current validity (${new Date(quote.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}).`);
    if (to > new Date(Date.now() + 365 * 864e5)) throw ApiError.badRequest('A quotation can be extended by at most one year.');
    const from = quote.validUntil;
    const supplierName = supplierOf(entry).name || entry.supplier?.supplierName || 'Supplier';
    // One transaction with the Quotation Review guard: a send-for-review at the same moment sees the new validity or
    // this is refused (the CS freezes the validity it compared)
    await require('../../../core/utils/withTransaction')(async (session) => {
      await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session });
      const current = await VendorQuote.findOne({ _id: quote._id, status: { $ne: 2 } }).session(session);
      if (!current) throw new ApiError('Quote not found for this RFQ', HTTP_STATUS.NOT_FOUND);
      current.validUntil = to;
      current.validityHistory.push({ from, to, by: 'buyer', byUser: userId, note: text });
      await current.save({ session });
      await require('./rfqCommunication.service').logCommunication(rfq._id, [{ type: 'quote_extended_by_buyer', supplier: quote.supplier, supplierName, by: userId, detail: `${quote.quoteNumber} valid until ${to.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })} (was ${from ? new Date(from).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '-'}): ${text}` }], session);
    });
    logger.info('Quotation validity extended by buyer', { rfq: rfq.rfqNumber, quote: quote.quoteNumber, to, userId });
    return VendorQuote.findById(quote._id);
  }

  /**
   * Option 2 (#12): reopen one supplier's quotation for revision after the RFQ deadline or the award (new rates
   * or validity). The supplier's page is open until `until`; an awarded quotation must keep offering at least the
   * awarded quantities, and a rate rise above quote_revision_price_tolerance_percent sends the PO for approval.
   */
  async reopenSupplier(rfqId, entryId, { until, reason } = {}, userId) {
    const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } })
      .populate('suppliers.supplier', 'supplierName email concernPersonEmail concernPersonName')
      .populate('createdBy', 'name email')
      .lean();
    if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    if (![RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED, RFQ_STATUS.CLOSED].includes(rfq.rfqStatus)) {
      throw ApiError.badRequest(rfq.rfqStatus === RFQ_STATUS.PO_GENERATED
        ? `${rfq.rfqNumber} already has its purchase orders; revise the PO instead.`
        : `${rfq.rfqNumber} is ${rfq.rfqStatus}; a quotation can be reopened only while the RFQ is open or awarded.`);
    }
    const entry = (rfq.suppliers || []).find((e) => String(e._id) === String(entryId));
    if (!entry || entry.responseStatus === 'withdrawn') throw ApiError.badRequest('This supplier is no longer part of the RFQ.');
    const deadline = new Date(until);
    if (Number.isNaN(deadline.getTime()) || deadline <= new Date()) throw ApiError.badRequest('Give a date and time in the future until which the supplier may revise.');
    if (deadline > new Date(Date.now() + 365 * 864e5)) throw ApiError.badRequest('The revision window can be at most one year.');
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for reopening (at least 5 characters).');
    // Not while the quotations are in Quotation Review (the conditional write below re-checks it)
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
    const now = new Date();
    const updated = await VendorRFQ.updateOne(
      { _id: rfqId, status: { $ne: 2 }, rfqStatus: rfq.rfqStatus, 'suppliers._id': entry._id, quotationReviewLock: null },
      { $set: { 'suppliers.$.revisionOpenUntil': deadline, 'suppliers.$.revisionOpenedAt': now, 'suppliers.$.revisionOpenedBy': userId, 'suppliers.$.revisionReason': text, updatedBy: userId } }
    );
    if (!updated.modifiedCount) throw ApiError.conflict(`${rfq.rfqNumber} changed in the meantime. Reload and try again.`);
    const communication = require('./rfqCommunication.service');
    const supplierName = entry.supplier?.supplierName || 'Supplier';
    await communication.logCommunication(rfq._id, [{ type: 'revision_opened', supplier: entry.supplier?._id || entry.supplier, supplierName, by: userId, detail: `Open for revision until ${deadline.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}: ${text}` }]);
    const email = await communication.emailEntry(rfq, entry, 'reopen', { userId, reason: text, extra: { until: deadline } });
    logger.info('RFQ supplier reopened for revision', { rfq: rfq.rfqNumber, supplier: supplierName, until: deadline, userId });
    return { rfq: await this.getById(rfqId), email };
  }

  /**
   * L2 fallback (#22): give the open quantity of a cancelled PO's award to another supplier's quotation on the
   * same RFQ (the runner-up), without a new tender. The quotation must still be valid, have quoted every line
   * concerned, and the awarded quantity may not be more than it offered. The re-award is a normal award (its
   * PO is made with Create PO). The cancelled supplier's quotation is marked rejected.
   */
  async reaward(rfqId, { purchaseOrderId, fromQuoteId, quoteId, reason }, userId, { session: outer = null, viaReview = false } = {}) {
    if (!viaReview) await require('./quotationReview.service').assertDirectAllowed(rfqId, 'reaward');
    // Inside the Quotation Review's transaction (outer): the CS service commits, then reads the result
    const session = outer || await mongoose.startSession();
    if (!outer) session.startTransaction();
    try {
      const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      if (rfq.rfqStatus !== RFQ_STATUS.CLOSED) throw ApiError.badRequest(`${rfq.rfqNumber} has no open award to give to another supplier.`);
      const open = openAwardsOf(rfq, { purchaseOrderId, fromQuoteId });
      if (!open.length) throw ApiError.badRequest(purchaseOrderId
        ? 'That cancelled purchase order left nothing open on this RFQ (its quantity was already re-awarded or received).'
        : 'That quotation has no open award on this RFQ (its quantity was already ordered or re-awarded).');
      if (String(quoteId) === String(fromQuoteId)) throw ApiError.badRequest('Choose a different quotation to award to.');
      const quote = await VendorQuote.findOne({ _id: quoteId, vendorRFQ: rfqId, status: { $ne: 2 } }).session(session);
      if (!quote) throw new ApiError('Quote not found for this RFQ', HTTP_STATUS.NOT_FOUND);
      // Never back to a supplier whose PO on this RFQ was cancelled: the one just cancelled, nor an earlier one
      // (A failed → B failed → back to A would hand A the quantity it already failed to deliver)
      const failed = await this.failedSuppliersOf(rfq._id, session);
      failed.add(String(open[0].supplier));
      if (failed.has(String(quote.supplier))) throw ApiError.badRequest('Choose a different supplier: this supplier\'s purchase order on this RFQ was cancelled.');
      if (isPastValidityDay(quote.validUntil)) throw ApiError.badRequest(`${quote.quoteNumber} has expired (valid until ${new Date(quote.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}). Ask the supplier to revise it, or raise a new RFQ.`);
      // The quotations the open quantity is taken from (from a cancelled PO as well as from an expired quotation)
      const fromIds = [...new Set(open.map((a) => String(a.quote)).filter((id) => id && id !== 'undefined'))];
      // A new award to another supplier: its own awarded quantity and the supplier as it is now
      const now = new Date();
      const copy = (await snapshotsOf([quote.supplier], session, now)).get(String(quote.supplier));
      open.forEach((a) => {
        const rfqItem = rfq.items[a.rfqItemIndex] || {};
        const position = (quote.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === a.rfqItemIndex);
        const line = position === -1 ? null : quote.items[position];
        if (!line || !isOrderableLine(line)) throw ApiError.badRequest(`${rfqItem.itemName}: ${quote.quoteNumber} did not quote this item.`);
        // What this supplier already holds on the line plus the re-award may not exceed what it quoted
        const already = rfq.awards.filter((x) => x.rfqItemIndex === a.rfqItemIndex && String(x.quote) === String(quote._id) && x !== a).reduce((t, x) => t + x.quantity, 0);
        if (already + a.quantity > Number(line.quotedQty) + 1e-9) throw ApiError.badRequest(`${rfqItem.itemName}: ${quote.quoteNumber} quoted ${line.quotedQty} ${rfqItem.unit || ''}; it cannot take ${already + a.quantity}.`.replace(/ ;/, ';'));
        a.supplier = quote.supplier;
        a.quote = quote._id;
        a.rate = Number(line.rate) || 0;
        a.awardedQty = a.quantity;
        a.awardedAt = now;
        a.supplierSnapshot = copy;
        if (a.releasedFrom) a.replacesPurchaseOrder = a.releasedFrom;
        a.releasedFrom = undefined;
      });
      // A quotation that lost its only open award is no longer selected
      const stillAwarded = new Set(rfq.awards.map((x) => String(x.quote)));
      const lost = fromIds.filter((id) => !stillAwarded.has(id));
      if (lost.length) {
        await VendorQuote.updateMany({ _id: { $in: lost }, quoteStatus: QUOTE_STATUS.SELECTED }, { $set: { quoteStatus: QUOTE_STATUS.REJECTED, rejectionReason: `Re-awarded to another supplier: ${reason}` } }, { session });
      }
      rfq.selectionReason = [rfq.selectionReason, `Re-awarded to ${quote.quoteNumber}: ${reason}`].filter(Boolean).join(' · ');
      rfq.updatedBy = userId;
      this.assertAwardsWithinLines(rfq);
      await rfq.save({ session });
      await VendorQuote.updateOne({ _id: quote._id }, { $set: { quoteStatus: QUOTE_STATUS.SELECTED, selectionReason: reason } }, { session });
      if (outer) return null;
      await session.commitTransaction();
      logger.info('RFQ award moved to another supplier', { rfq: rfq.rfqNumber, quote: quote.quoteNumber, cancelledPo: purchaseOrderId, fromQuote: fromQuoteId, userId });
      return this.getById(rfqId);
    } catch (error) {
      if (outer) throw error;
      await session.abortTransaction().catch(() => {});
      throw asConflict(error);
    } finally {
      if (!outer) session.endSession();
    }
  }

  /**
   * The quotations a cancelled PO's open award can go to (L2 fallback): other suppliers' quotations that are still
   * valid and quoted every open line, cheapest first, with each one's rate on those lines.
   */
  /** Suppliers whose purchase order made from this RFQ was cancelled (a deleted draft is not a failure) */
  async failedSuppliersOf(rfqId, session = null) {
    const q = PurchaseOrder.find({ linkedRfq: rfqId, poStatus: 'cancelled', status: { $ne: 2 } }).select('supplier');
    if (session) q.session(session);
    return new Set((await q.lean()).map((po) => String(po.supplier)));
  }

  async fallbackOptions(rfqId, purchaseOrderId, fromQuoteId) {
    const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).lean();
    if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    const open = openAwardsOf(rfq, { purchaseOrderId, fromQuoteId });
    if (!open.length) return { open: [], options: [] };
    // Not the suppliers whose PO on this RFQ was cancelled (this one, nor an earlier one): reaward refuses them
    const failed = await this.failedSuppliersOf(rfq._id);
    failed.add(String(open[0].supplier));
    const quotes = await VendorQuote.find({ vendorRFQ: rfqId, status: { $ne: 2 }, supplier: { $nin: [...failed] } }).populate('supplier', 'supplierName state').lean();
    const options = quotes.map((q) => {
      const lines = open.map((a) => {
        const position = (q.items || []).findIndex((line, i) => rfqLineIndex(rfq, line, i) === a.rfqItemIndex);
        const line = position === -1 ? null : q.items[position];
        // What this quotation already holds on the line (its own awards) is not available again
        const held = (rfq.awards || []).filter((x) => x.rfqItemIndex === a.rfqItemIndex && String(x.quote) === String(q._id) && x !== a).reduce((t, x) => t + (Number(x.quantity) || 0), 0);
        const free = line ? Math.max(0, (Number(line.quotedQty) || 0) - held) : 0;
        return line && isOrderableLine(line) ? { rfqItemIndex: a.rfqItemIndex, rate: line.rate, quotedQty: line.quotedQty, held, enough: free >= a.quantity - 1e-9 } : null;
      });
      const complete = lines.every(Boolean);
      const total = complete ? lines.reduce((t, l, i) => t + l.rate * open[i].quantity, 0) : null;
      return { quoteId: q._id, quoteNumber: q.quoteNumber, supplier: q.supplier, validUntil: q.validUntil, expired: isPastValidityDay(q.validUntil), complete, enough: complete && lines.every((l) => l.enough), lines, total: total === null ? null : Math.round(total * 100) / 100 };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { open: open.map((a) => ({ rfqItemIndex: a.rfqItemIndex, itemName: rfq.items[a.rfqItemIndex]?.itemName, quantity: a.quantity, unit: rfq.items[a.rfqItemIndex]?.unit })), options };
  }

  /**
   * Cancel RFQ
   */
  /**
   * Cancel an RFQ that has no purchase order: before a supplier is selected, or after (closed) when the selected
   * quotation cannot become a PO. Its quantities go back to the MR's RFQ plan (cancelled RFQs are not counted).
   * One conditional write on the expected status, so it never overwrites a selection / PO made at the same moment.
   * The reason is kept in cancelReason (remarks stay as they were).
   */
  async cancel(id, userId, reason) {
    const rfq = await VendorRFQ.findOne({ _id: id, status: { $ne: 2 } }).select('rfqNumber rfqStatus docstatus purchaseOrderGenerated purchaseOrders awards').lean();

    if (!rfq) {
      throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
    }

    // With a split award (#13) the RFQ may be "closed" again after one PO was cancelled while others live on:
    // it cannot be cancelled while any award still has its PO
    const hasLivePo = rfq.purchaseOrderGenerated || (rfq.awards || []).some((a) => a.purchaseOrder) || (rfq.purchaseOrders || []).length > 0;
    const allowedStatuses = [RFQ_STATUS.DRAFT, RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED, RFQ_STATUS.CLOSED];
    if (!allowedStatuses.includes(rfq.rfqStatus) || hasLivePo) {
      throw ApiError.badRequest(rfq.rfqStatus === RFQ_STATUS.CANCELLED
        ? `${rfq.rfqNumber} is already cancelled.`
        : `${rfq.rfqNumber} already has a purchase order. Cancel the purchase order instead.`);
    }

    assertTransition(docstatusOf(rfq, 'VendorRFQ'), DOCSTATUS.CANCELLED, rfq.rfqNumber);
    // Not while it is in Quotation Review (the conditional write below re-checks it): the reviewer sends it back first
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
    // Nor while its CS (sent for PO) still holds an open award the reviewer decides on (re-checked in the transaction)
    await require('./quotationReview.service').assertRfqMayCancel(rfq);
    const text = String(reason || '').trim();
    const now = new Date();
    // One transaction: the cancel, its suppliers' links and a Quotation Review sent back (ends with its RFQ)
    let cancelled;
    await require('../../../core/utils/withTransaction')(async (session) => {
      cancelled = await VendorRFQ.findOneAndUpdate(
        {
          _id: id,
          status: { $ne: 2 },
          quotationReviewLock: null,
          rfqStatus: { $in: allowedStatuses },
          purchaseOrderGenerated: { $ne: true },
          'awards.purchaseOrder': { $exists: false },
          ...docstatusFilter([DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED]),
        },
        {
          $set: {
            rfqStatus: RFQ_STATUS.CANCELLED,
            docstatus: DOCSTATUS.CANCELLED,
            cancelReason: text || null,
            cancelledAt: now,
            cancelledBy: userId,
            updatedBy: userId,
          },
        },
        { new: true, session }
      );
      if (!cancelled) {
        throw ApiError.conflict(`${rfq.rfqNumber} changed in the meantime (a purchase order may have been made). Reload and try again.`);
      }
      // The suppliers' quotation links stop working (P-12)
      await require('./vendorLink.service').revokeAllForRfq(id, 'RFQ cancelled', session);
      // A Quotation Review sent back to the buyer (or sent for PO with nothing left on it) ends with its RFQ (one in
      // review, or one with an open award, blocks the cancel)
      await require('./quotationReview.service').assertRfqMayCancel(cancelled, session);
      await require('./quotationReview.service').closeWithRfq(id, userId, text, session, { rfqNumber: rfq.rfqNumber });
    });

    return this.getById(id);
  }

  /**
   * Get pending RFQs (waiting for quotes)
   */
  async getPendingRFQs(query) {
    const { page, limit } = query;
    const filter = {
      status: { $ne: 2 },
      rfqStatus: { $in: [RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED] },
      validUntil: { $gte: new Date() },
    };

    const { skip, limit: limitNum } = paginate(page, limit);

    const [rfqs, total] = await Promise.all([
      VendorRFQ.find(filter)
        .populate('suppliers.supplier', 'supplierName email')
        .sort({ validUntil: 1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      VendorRFQ.countDocuments(filter),
    ]);

    return {
      data: rfqs,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get RFQs by supplier
   */
  async getBySupplier(supplierId, query) {
    const { page, limit } = query;
    const filter = {
      'suppliers.supplier': supplierId,
      status: { $ne: 2 },
    };

    const { skip, limit: limitNum } = paginate(page, limit);

    const [rfqs, total] = await Promise.all([
      VendorRFQ.find(filter)
        .populate('createdBy', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      VendorRFQ.countDocuments(filter),
    ]);

    return {
      data: rfqs,
      pagination: {
        page: parseInt(page) || 1,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  /**
   * Get quote by ID
   */
  async getQuoteById(quoteId) {
    const quote = await VendorQuote.findOne({ _id: quoteId, status: { $ne: 2 } })
      .populate('supplier', 'supplierName supplierCode email phoneNo address')
      .populate('vendorRFQ', 'rfqNumber')
      .populate('createdBy', 'name email')
      .lean();

    if (!quote) {
      throw new ApiError('Vendor quote not found', HTTP_STATUS.NOT_FOUND);
    }

    return quote;
  }

  /**
   * Update quote
   */
  /**
   * Staff edit of a received quotation. Only while the RFQ still takes quotations (not closed / PO made /
   * cancelled), and never over a newer version the supplier submitted through its link: the request carries the
   * version it edited (`revision`, the quote's supplier revision number); a different stored version is refused.
   * A quotation the supplier submitted through its link must always say which version it edited.
   * Runs in a transaction, so a supplier revision saved at the same moment is seen on the retry.
   */
  async updateQuote(quoteId, data, userId) {
    const { revision: editedRevision, ...fields } = data || {};
    if (Array.isArray(fields.items)) await require('./gstSettings').assertGstRates(fields.items.filter((l) => l.isAvailable !== false), 'Quote line');
    const withTransaction = require('../../../core/utils/withTransaction');
    await withTransaction(async (session) => {
      const quote = await VendorQuote.findOne({ _id: quoteId, status: { $ne: 2 } }).session(session);
      if (!quote) {
        throw new ApiError('Vendor quote not found', HTTP_STATUS.NOT_FOUND);
      }

      if (quote.quoteStatus !== QUOTE_STATUS.RECEIVED) {
        throw new ApiError(
          'Only received quotes can be updated',
          HTTP_STATUS.BAD_REQUEST
        );
      }

      const rfq = await VendorRFQ.findOne({ _id: quote.vendorRFQ, status: { $ne: 2 } }).select('rfqNumber rfqStatus items').session(session).lean();
      if (!rfq) throw new ApiError('Vendor RFQ not found', HTTP_STATUS.NOT_FOUND);
      await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session });
      if (!QUOTE_OPEN_STATUSES.includes(rfq.rfqStatus)) {
        const why = { closed: 'a supplier was already selected', po_generated: 'a purchase order was already made', cancelled: 'it is cancelled', draft: 'it was not sent yet' }[rfq.rfqStatus] || rfq.rfqStatus;
        throw ApiError.badRequest(`${rfq.rfqNumber} no longer takes quotation changes: ${why}.`);
      }

      const stored = quote.revision || 0;
      if (editedRevision === undefined || editedRevision === null) {
        if (quote.submittedVia === 'vendor_link') {
          throw ApiError.conflict(`The supplier submitted ${quote.quoteNumber} through its link (version ${stored + 1}). Reload the quotation and save your changes again.`);
        }
      } else if (Number(editedRevision) !== stored) {
        throw ApiError.conflict(`The supplier revised ${quote.quoteNumber} after you opened it (now version ${stored + 1}). Reload to see the new version before changing it.`);
      }

      const changes = { ...fields };
      // Payment terms come from the RFQ and are not changed on a quote
      delete changes.paymentTerms;
      if (Array.isArray(fields.items)) {
        this.assertQuoteQuantities(rfq, fields.items);
        changes.items = linkQuoteLines(rfq, fields.items);
      }

      // What staff changed, old → new, for the RFQ history (a rate cut by staff must be traceable); compared with the
      // saved quotation (its save rules may set a figure, e.g. GST 0% for a supplier that charges none)
      const before = quote.toObject();
      Object.assign(quote, changes, { updatedBy: userId });
      await quote.save({ session });
      const changed = this.quoteChanges(rfq, before, quote.toObject(), changes);
      if (changed.length) {
        await require('./rfqCommunication.service').logCommunication(rfq._id, [{
          type: 'quote_edited',
          supplier: quote.supplier,
          supplierName: quote.supplierSnapshot?.name || undefined,
          // The quotation's total after this change (kept with the entry)
          quote: quote._id,
          amount: quote.grandTotal,
          by: userId,
          detail: `Quotation ${quote.quoteNumber} changed by staff: ${changed.join('; ')}`,
        }], session);
      }
    });

    const saved = await this.getQuoteById(quoteId);
    // Saved with a validity already past (#9): kept, with a warning the screen shows
    return isPastValidityDay(saved.validUntil)
      ? { ...saved, warning: `${saved.quoteNumber} is past its validity (valid until ${new Date(saved.validUntil).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}): it cannot be awarded until the supplier extends it.` }
      : saved;
  }

  /**
   * The changes a staff edit makes to a quotation, as text: per line rate, quantity, GST and availability, and the
   * validity and charges ("Board: rate 10 → 7, qty 100 → 80"; "valid until 12/11/2026 → 20/11/2026")
   */
  quoteChanges(rfq, quote, after, changes) {
    const out = [];
    const num = (v) => (v === undefined || v === null || v === '' ? null : Math.round(Number(v) * 1e4) / 1e4);
    const differs = (a, b) => num(a) !== num(b);
    if (Array.isArray(changes.items)) {
      (after.items || []).forEach((next, position) => {
        const index = rfqLineIndex(rfq, next, position);
        const before = (quote.items || []).find((l, i) => rfqLineIndex(rfq, l, i) === index) || null;
        const name = rfq.items[index]?.itemName || next.itemName || `Line ${position + 1}`;
        const parts = [];
        if (!before) parts.push('added');
        else {
          if ((before.isAvailable !== false) !== (next.isAvailable !== false)) parts.push(next.isAvailable === false ? 'marked not available' : 'marked available');
          if (differs(before.rate, next.rate)) parts.push(`rate ${num(before.rate) ?? '-'} → ${num(next.rate) ?? '-'}`);
          if (differs(before.quotedQty, next.quotedQty)) parts.push(`qty ${num(before.quotedQty) ?? '-'} → ${num(next.quotedQty) ?? '-'}`);
          if (differs(before.gstPercent, next.gstPercent)) parts.push(`GST ${num(before.gstPercent) ?? '-'}% → ${num(next.gstPercent) ?? '-'}%`);
          if (differs(before.deliveryDays, next.deliveryDays)) parts.push(`delivery ${num(before.deliveryDays) ?? '-'} → ${num(next.deliveryDays) ?? '-'} days`);
        }
        if (parts.length) out.push(`${name}: ${parts.join(', ')}`);
      });
      const kept = new Set((after.items || []).map((l, i) => rfqLineIndex(rfq, l, i)));
      (quote.items || []).forEach((l, i) => {
        const index = rfqLineIndex(rfq, l, i);
        if (!kept.has(index)) out.push(`${rfq.items[index]?.itemName || l.itemName}: removed`);
      });
    }
    const day = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '-');
    if (day(after.validUntil) !== day(quote.validUntil)) out.push(`valid until ${day(quote.validUntil)} → ${day(after.validUntil)}`);
    [['freightCharges', 'freight'], ['packingCharges', 'packing'], ['otherCharges', 'other charges']].forEach(([field, label]) => {
      if (differs(quote[field] || 0, after[field] || 0)) out.push(`${label} ${num(quote[field]) || 0} → ${num(after[field]) || 0}`);
    });
    return out;
  }

  /**
   * Get statistics for KPI cards
   * @returns {Promise<Object>} Statistics object
   */
  /**
   * RFQ counts per list view (the RFQ page's cards and view buttons), counted like the list (not deleted):
   * draft, awaitingQuotes (sent / some quotes in), quotesReceived (all in, a supplier to choose), vendorSelected
   * (ready for PO), poCreated, cancelled; open = everything still being worked on; total = all RFQs.
   * sent / awaitingResponse / pending are kept for older callers.
   */
  async getStats() {
    const handed = await require('./quotationReview.service').handedOffRfqIds();
    const [rows, handedRows] = await Promise.all([
      VendorRFQ.aggregate([
        { $match: { status: { $ne: STATUS.DELETED } } },
        { $group: { _id: '$rfqStatus', n: { $sum: 1 } } },
      ]),
      VendorRFQ.aggregate([
        { $match: { status: { $ne: STATUS.DELETED }, _id: { $in: handed } } },
        { $group: { _id: '$rfqStatus', n: { $sum: 1 } } },
      ]),
    ]);
    const inReview = (status) => handedRows.find((r) => r._id === status)?.n || 0;
    const of = (status) => rows.find((r) => r._id === status)?.n || 0;
    const draft = of(RFQ_STATUS.DRAFT);
    const sent = of(RFQ_STATUS.SENT);
    const partiallyReceived = of(RFQ_STATUS.PARTIALLY_RECEIVED);
    const allReceived = of(RFQ_STATUS.ALL_RECEIVED);
    const closed = of(RFQ_STATUS.CLOSED);
    const awaitingQuotes = sent + partiallyReceived;
    return {
      total: rows.reduce((t, r) => t + r.n, 0),
      open: draft + awaitingQuotes + allReceived + closed,
      draft,
      awaitingQuotes,
      quotesReceived: allReceived,
      vendorSelected: closed, // a supplier is selected: ready for PO
      poCreated: of(RFQ_STATUS.PO_GENERATED),
      cancelled: of(RFQ_STATUS.CANCELLED),
      // Quotation Review on (user decision 2026-10-25): handed to the review, and the buyer's own views without them
      sentForReview: handedRows.reduce((t, r) => t + r.n, 0),
      awaitingQuotesOwn: awaitingQuotes - inReview(RFQ_STATUS.SENT) - inReview(RFQ_STATUS.PARTIALLY_RECEIVED),
      quotesReceivedOwn: allReceived - inReview(RFQ_STATUS.ALL_RECEIVED),
      sent,
      awaitingResponse: awaitingQuotes,
      pending: awaitingQuotes,
    };
  }

}

module.exports = new VendorRFQService();
module.exports.rfqStatusFromResponses = rfqStatusFromResponses;
module.exports.deliveryDateFromLeadTimes = (...args) => require('./purchaseOrder.service').deliveryDateFromLeadTimes(...args);
module.exports.rfqLineIndex = rfqLineIndex;
module.exports.linkQuoteLines = linkQuoteLines;
