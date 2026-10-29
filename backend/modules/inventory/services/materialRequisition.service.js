const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const MaterialRequisition = require('../models').MaterialRequisition;
const outbox = require('../../../core/utils/outbox');
const InventoryStock = require('../models').InventoryStock;
const VendorRFQ = require('../models').VendorRFQ;
const PurchaseOrder = require('../models').PurchaseOrder;
const MaterialIssue = require('../models').MaterialIssue;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const withTransaction = require('../../../core/utils/withTransaction');
const stockReservation = require('./stockReservation.service');
const { poLabel } = require('./poLabel');
const planning = require('./mrPlanning.service');
const { APPROVED_OPEN, originOf } = planning;
const mrLinks = require('./mrLinks');
const { idOf } = require('./shared');
const { fillHsn } = require('./lineCopy');
const uom = require('./uom');
const { expectedVersionOf, assertVersion, versionFilter, bumpVersion } = require('../../../core/utils/docVersion');

const { InventorySettings, InventoryLock } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { missingOwnRight, OWN_RIGHTS } = require('../../../core/utils/hasPermission');
const logger = require('../../../core/utils/logger');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');
const { escapeRegex } = require('../../../core/utils/queryBuilder');
const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');
const { DOCSTATUS, docstatusOf, docstatusFilter, assertEditable, transitionDocstatus, createAmendment } = require('../../../core/utils/docLifecycle');

const lineReview = require('./mrLineReview');
// The same item twice in one MR is refused on create / edit / submit / resubmit (user decision 2026-10-26)
const { assertNoDuplicateLines, mergeDuplicateLines } = require('./mrDuplicateLines');

// Statuses the reviewer can approve / reject from. under_review and unapproved partially_fulfilled
// come from the older Start Review flow and are treated as still pending a decision.
const REVIEWABLE_STATUSES = [MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW, MR_STATUS.PARTIALLY_FULFILLED];

// Review queue scopes (Inventory > Review). Drafts never reached review, so they are never part of it.
// approvedAt separates MRs still waiting for a decision from ones already approved, because
// partially_fulfilled can happen both before approval (legacy PO) and after it (partial issue).
// Four statuses, from the items inside (user decision 2026-10-23); each MR sits in exactly one:
//   pending      Pending review: nothing decided yet
//   in_process   In process: any mix: an item on hold, an open rejection, or waiting again (resubmitted / sent back)
//   approved     Approved: every item approved; a rejection the requester accepted (item dropped) no longer counts
//   rejected     Rejected: every item rejected (back with the requester)
const APPROVED_STATUSES = [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED, MR_STATUS.FULFILLED];
// An item that keeps the MR "In process": on hold, waiting for a decision again, or rejected and not accepted
const UNFINISHED_ITEMS = [
  { items: { $elemMatch: { 'review.decision': { $in: ['hold', 'pending'] } } } },
  { items: { $elemMatch: { 'review.decision': 'rejected', 'review.rejectionAccepted': { $ne: true } } } },
];
const REVIEW_SCOPES = {
  pending: { mrStatus: { $in: REVIEWABLE_STATUSES }, approvedAt: null, 'items.review.decision': { $nin: ['approved', 'hold', 'rejected', 'pending'] } },
  in_process: {
    $or: [
      // Decided in part before any approval (e.g. every item held, or held + rejected)
      { mrStatus: { $in: REVIEWABLE_STATUSES }, approvedAt: null, 'items.review.decision': { $in: ['approved', 'hold', 'rejected', 'pending'] } },
      { mrStatus: { $in: APPROVED_STATUSES }, approvedAt: { $ne: null }, $or: UNFINISHED_ITEMS },
    ],
  },
  approved: { mrStatus: { $in: APPROVED_STATUSES }, approvedAt: { $ne: null }, $nor: UNFINISHED_ITEMS },
  rejected: { mrStatus: MR_STATUS.REJECTED },
  // "All" also shows how reviewed MRs ended: closed after approval, or cancelled once they had been submitted
  // (a draft cancelled before submit never came to review)
  ended: {
    $or: [
      { mrStatus: MR_STATUS.CLOSED },
      { mrStatus: MR_STATUS.CANCELLED, $or: [{ submittedAt: { $ne: null } }, { approvedAt: { $ne: null } }] },
    ],
  },
};
REVIEW_SCOPES.all = { $or: Object.values(REVIEW_SCOPES) };

// Approved MRs that are still open for purchasing / issue

// RFQs that count towards an MR (a cancelled RFQ frees its quantities again)
const ACTIVE_RFQ = { status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } };
// POs not with the supplier yet (any revision): they would still buy for an MR after it is closed
const PO_NOT_SENT = ['draft', 'pending_approval', 'approved'];

// A review step in reviewHistory, as words for "MR-… was just <words> by <name>" (someone acted in the meantime)
const REVIEW_STEP_WORDS = {
  approved: 'approved', rejected: 'rejected', held: 'put on hold', hold_released: 'decided (items on hold)',
  lines_reviewed: 'reviewed', sent_for_rfq: 'sent for RFQ', sent_back: 'sent back to Review', send_undone: 'taken back from the RFQ list',
  resubmitted: 'resubmitted', rejected_lines_resubmitted: 'changed (rejected items resubmitted)', rejection_accepted: 'changed (a rejection accepted)',
  decision_changed: 'changed (a decision edited)',
  send_needed_again: 'changed (an item stock covered needs buying now)',
};

// Edit decisions: a line sent for RFQ keeps its decision until it is taken back (user decision 2026-10-25)
const SENT_LOCK = 'Sent for RFQ: Undo send first, or the buyer sends it back';

/** Approved, never sent and nothing to buy when decided (stock covered it): not waiting for a Send for RFQ */
const { coveredAtReview } = lineReview;

/** Quantities are kept to 6 decimals (the precision every figure is rounded to) */
const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

/** "YYYY-MM-DD" of a date in India time, and in UTC (a date saved as a plain day is midnight UTC) */
const istDayOf = (v) => (v ? new Date(new Date(v).getTime() + 5.5 * 36e5).toISOString().slice(0, 10) : '');
const utcDayOf = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');

/**
 * A changed "Required by" may not be before today (India date); the date the MR already has is kept as it is (an
 * older MR edited or resubmitted later keeps its own date)
 */
const assertRequiredDate = (next, current, label) => {
  if (next === undefined || next === null || next === '') return;
  const unchanged = current && (istDayOf(next) === istDayOf(current) || utcDayOf(next) === utcDayOf(current));
  if (!unchanged && istDayOf(next) < istDayOf(new Date())) {
    throw ApiError.badRequest(`${label ? `${label}: ` : ''}Required date cannot be before today.`);
  }
};

/**
 * Every line's unit is a known unit (Sheets, Kg, Nos / Pcs, ...). A line with an item master may also use a unit the
 * master converts (its purchase units, its own stock unit): resolveLineFactors refuses the ones without a conversion
 */
const assertKnownUnits = (lines = []) => {
  const known = new Set(uom.CANONICAL_UOMS.map((u) => u.toLowerCase()));
  const bad = lines.filter((line) => line && !line.item && !known.has(uom.normalizeUom(line.unit).toLowerCase()));
  if (bad.length) {
    const units = [...new Set(bad.map((l) => String(l.unit || '').trim() || '(empty)'))];
    throw ApiError.badRequest(`Unknown unit ${units.map((u) => `"${u}"`).join(', ')} on ${bad.map((l) => `"${l.itemName}"`).join(', ')}. Use one of ${uom.CANONICAL_UOMS.join(', ')} (Nos = Pcs).`);
  }
};

/**
 * Sheets per unit of a paper line: 1 in Sheets; a Ream or Kg line through its factor to the stock unit (paper is
 * stocked in Sheets); 0 for an older line with no factor (it never counted)
 */
const sheetsPerUnit = (line) => {
  if (/sheet/i.test(String(line.unit || ''))) return 1;
  const factor = Number(line.conversionFactor) || 0;
  return /sheet/i.test(String(line.stockUom || '')) && factor > 0 ? factor : 0;
};

/** Paper sheets on MR lines (the only material a Job Card defines a quantity for: its total sheets) */
const paperSheetsOf = (lines, { closed = false } = {}) => (lines || [])
  .filter((line) => line.itemType === 'paper')
  // A closed MR keeps only what was really ordered or issued on it
  .reduce((sum, line) => sum + sheetsPerUnit(line) * (closed ? Math.max(Number(line.poQty) || 0, Number(line.issuedQty) || 0) : lineReview.allowedQty(line)), 0);

/** SOB numbers a Job Card is made for (its own and those of its artwork lines) */
const SALES_ORDER_MR_REFUSED = 'Material is requested from the Job Card. Make the Job Card for this Sales Order, then raise the MR from it.';
const sobNumbersOfJobCard = (jc) => [...new Set([jc?.sobNo, ...((jc?.artWorkDetails || []).map((a) => a.sobNo))]
  .map((v) => String(v || '').trim()).filter(Boolean))];
const PURPOSE_LABELS = {
  price_increase: 'Price increase expected', bulk_discount: 'Bulk discount', safety_stock: 'Safety stock',
  long_lead_time: 'Long lead time', reorder_level: 'Reorder level', other: 'Other',
};

// Statuses in which an MR is still fully editable / deletable (nothing ordered or issued against it yet)
const EDITABLE_STATUSES = [MR_STATUS.DRAFT, MR_STATUS.PENDING_APPROVAL, MR_STATUS.REJECTED];
// After approval only these fields may still change (they do not affect quantities or ordering)
const POST_APPROVAL_FIELDS = ['remarks', 'requiredDate'];
// Fields of an MR line that define what is requested; changing them after approval is refused
const ITEM_IDENTITY_FIELDS = ['itemType', 'itemName', 'quantity', 'unit'];
const idText = (v) => (v && v._id ? String(v._id) : v ? String(v) : '');
const sameItems = (a = [], b = []) => a.length === b.length && a.every((x, i) =>
  ITEM_IDENTITY_FIELDS.every((f) => String(x[f] ?? '').trim().toLowerCase() === String(b[i][f] ?? '').trim().toLowerCase())
  && idText(x.item) === idText(b[i].item));

/**
 * Material Requisition Service
 * Handles business logic for material requisitions
 */
class MaterialRequisitionService extends BaseService {
  constructor() {
    super(MaterialRequisition, 'MaterialRequisition', {
      searchFields: ['requisitionNo', 'remarks'],
      // List rows (MR list, review queue, RFQ edit picker): items stay (the RFQ summary reads them), the
      // history arrays do not; the Job Card brings only its number, SOB numbers and client names
      listSelect: '-reviewHistory -purchaseOrders -materialIssues',
      listPopulate: [
        { path: 'department', select: 'name' },
        { path: 'approvedBy', select: 'name' },
        // Who decided each item (Inventory › Review list: the items opened under a row)
        { path: 'items.review.by', select: 'name' },
        {
          path: 'jobCard',
          select: 'jobCardNo artWorkDetails.sobNo artWorkDetails.clientName',
          populate: { path: 'jobCardNo', select: 'jobCardNo artWorkDetails.sobNo artWorkDetails.clientName' },
        },
      ],
      defaultPopulate: [
        { path: 'requestedBy', select: 'name email' },
        { path: 'createdBy', select: 'name email' },
        { path: 'department', select: 'name' },
        { path: 'approvedBy', select: 'name email' },
        { path: 'rejectedBy', select: 'name email' },
        { path: 'cancelledBy', select: 'name email' },
        { path: 'closedBy', select: 'name email' },
        { path: 'sentForRfqBy', select: 'name email' },
        { path: 'items.rejectionLog.by', select: 'name' },
        { path: 'reviewHistory.by', select: 'name email' },
        // A supplementary / re-order MR shows the main MR it adds to
        { path: 'parentRequisition', select: 'requisitionNo mrStatus' },
        {
          path: 'jobCard',
          select: 'jobCardNo artWorkDetails',
          populate: { path: 'jobCardNo', select: 'jobCardNo artWorkDetails' }
        },
        // Populate item refs for Paper and InkAndChemical (uses refPath: items.itemModel)
        // Paper fields: quality, gsm, sizeWidth, sizeLength, mill, finish, otherStockCode, packing
        // InkAndChemical fields: materialName, materialQuality, itemCode, packing, unitSymbol
        { path: 'items.item', select: 'quality gsm sizeWidth sizeLength mill finish otherStockCode packing materialName materialQuality itemCode unitSymbol' },
      ],
    });
  }

  /**
   * Create a new material requisition
   * @param {Object} data - Requisition data
   * @param {string} userId - Creating user's ID
   * @param {Object} [options] - inTransaction(session): the caller's own checks, run inside the MR's transaction
   *   before the number is drawn (Stock › Low stock: the items are still low, one MR at a time per item)
   * @returns {Promise<Document>}
   */
  async create(data, userId, { inTransaction = null } = {}) {
    const supplementary = data.mrType === 'supplementary';
    if (supplementary && !data.jobCard) {
      throw ApiError.badRequest('A supplementary MR is extra material for a Job Card: choose the Job Card.');
    }
    // Material is asked from the Job Card; without one it is an advance purchase. No MR is raised for a Sales
    // Order before its Job Card (the factory buys only after the Job Card is made).
    if (!data.jobCard && (data.salesOrder || data.origin === 'sales_order')) {
      throw ApiError.badRequest(SALES_ORDER_MR_REFUSED);
    }
    const origin = data.jobCard ? 'job_card' : 'advance_purchase';
    if (origin === 'advance_purchase' && !data.purpose?.category && await this.purposeRequired()) {
      throw ApiError.badRequest('An MR without a Job Card is an advance purchase: choose why the material is bought in advance.');
    }
    assertRequiredDate(data.requiredDate, null);
    // New lines get new ids; quantities kept to 6 decimals
    const lines = Array.isArray(data.items) ? await uom.resolveLineFactors(await fillHsn(data.items.map(({ _id, ...line }) => ({ ...line, quantity: round6(line.quantity) })))) : null;
    if (lines) assertKnownUnits(lines);
    if (lines) assertNoDuplicateLines(lines);
    const mrData = {
      ...data,
      ...(lines ? { items: lines } : {}),
      requestedBy: userId,
      mrStatus: MR_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      mrType: supplementary ? 'supplementary' : 'main',
      supplementaryReason: supplementary ? data.supplementaryReason : undefined,
      origin,
      salesOrder: undefined,
      purpose: origin === 'advance_purchase' && data.purpose?.category ? data.purpose : undefined,
      createdBy: userId,
      updatedBy: userId,
    };

    // MR for a Job Card: one main MR per Job Card; extra material later is a supplementary MR (reason + approval)
    // The number is drawn last, inside the transaction: an MR refused by any check uses none
    const mr = !data.jobCard
      ? await withTransaction(async (session) => {
        if (inTransaction) await inTransaction(session);
        const [created] = await MaterialRequisition.create([{ ...mrData, requisitionNo: await MaterialRequisition.generateRequisitionNo(session) }], { session });
        return created;
      })
      : await withTransaction(async (session) => {
        if (supplementary) {
          const main = await MaterialRequisition.findOne(this.mainMrFilter(data.jobCard)).select('_id requisitionNo').session(session).lean();
          if (!main) {
            throw ApiError.badRequest('This Job Card has no MR yet. Create its main MR first; a supplementary MR is only for extra material later.');
          }
          mrData.parentRequisition = main._id;
        }
        await this.assertPaperWithinJobCard(data.jobCard, mrData.items, { exempt: this.isExtraOnPurpose(mrData), session });
        if (inTransaction) await inTransaction(session);
        mrData.requisitionNo = await MaterialRequisition.generateRequisitionNo(session);
        const [created] = await MaterialRequisition.create([mrData], { session });
        if (!supplementary) await this.claimJobCard(data.jobCard, created._id, session);
        return created;
      });

    logger.info('Material Requisition created', {
      id: mr._id,
      requisitionNo: mr.requisitionNo,
      userId,
    });

    return mr;
  }

  /**
   * Update an MR.
   * - draft / pending approval / rejected: full edit (quantities already ordered / issued are kept)
   * - after that (approved, partly fulfilled, ...): only remarks and required date; item changes are refused
   * Status and fulfilment fields are never set here.
   */
  async update(id, data, userId) {
    // One transaction: the MR is read in it, the Job Card's paper is checked in it (under the Job Card's lock, as
    // create / submit / resubmit check it) and the save is conditional on the status and the version read. A submit
    // or another edit committed in between makes this one run again: it then sees the submitted MR (refused) or the
    // other edit's sheets (refused when together they pass the Job Card)
    await withTransaction(async (session) => {
      const mr = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!mr) throw ApiError.notFound('Material Requisition not found');
      // Someone else saved since this user opened the MR: refuse, never overwrite (#63)
      assertVersion(mr, expectedVersionOf(data), mr.requisitionNo);
      const readVersion = versionFilter(mr);
      const readStatus = mr.mrStatus;
      mr.increment();

      if ([MR_STATUS.CANCELLED, MR_STATUS.FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is ${mr.mrStatus} and cannot be edited.`);
      }
      // Waiting for review (user decision 2026-10-22): once submitted the MR side changes nothing; the approver decides
      // on exactly what was sent. To change it, the approver rejects it and it is fixed and submitted again
      if (mr.mrStatus === MR_STATUS.PENDING_APPROVAL || (mr.mrStatus === MR_STATUS.UNDER_REVIEW && !mr.approvedAt)
        || (mr.mrStatus === MR_STATUS.PARTIALLY_FULFILLED && !mr.approvedAt)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is waiting for review, so it cannot be changed. To change it, the approver rejects it; then edit it and submit it again.`);
      }
      // A changed "Required by" is not before today; the date the MR has stays allowed
      assertRequiredDate(data.requiredDate, mr.requiredDate, mr.requisitionNo);

      if (!EDITABLE_STATUSES.includes(mr.mrStatus)) {
        if (Array.isArray(data.items) && !sameItems(data.items, mr.items.map((i) => i.toObject()))) {
          throw ApiError.badRequest(
            `${mr.requisitionNo} is already ${mr.mrStatus.replace(/_/g, ' ')}, so its items cannot be changed. ` +
            'Only remarks and required date can be edited; raise a new MR for different material.'
          );
        }
        // Submitted (approved) MR: remarks and required date are its "allow on submit" fields
        assertEditable(mr, { allowOnSubmit: POST_APPROVAL_FIELDS, changes: POST_APPROVAL_FIELDS.filter((f) => data[f] !== undefined) });
        const set = { updatedBy: userId };
        POST_APPROVAL_FIELDS.forEach((f) => { if (data[f] !== undefined) set[f] = data[f]; });
        const updated = await MaterialRequisition.findOneAndUpdate(
          { _id: id, status: { $ne: STATUS.DELETED }, mrStatus: readStatus, docstatus: { $ne: DOCSTATUS.CANCELLED }, ...readVersion },
          bumpVersion({ $set: set }),
          { new: true, session }
        );
        if (!updated) throw ApiError.conflict(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
        return;
      }

      // Full edit (draft / rejected)
      assertEditable(mr);
      const fields = ['department', 'requestingDepartment', 'customerName', 'requiredDate', 'urgencyLevel', 'remarks'];
      fields.forEach((f) => { if (data[f] !== undefined) mr[f] = data[f]; });
      // An MR made from a Job Card stays linked to it; a draft without one may get one (claimed below)
      const addingJobCard = !!data.jobCard && !mr.jobCard;
      if (addingJobCard && originOf(mr) === 'sales_order') {
        throw ApiError.badRequest(`${mr.requisitionNo} is for SOB ${mr.sobNo}: it is linked to the Job Card automatically when that Job Card is made.`);
      }
      if (addingJobCard) {
        // An advance purchase given a Job Card becomes that Job Card's MR
        mr.jobCard = data.jobCard;
        mr.origin = 'job_card';
      }
      if (data.supplementaryReason && mr.mrType === 'supplementary') mr.supplementaryReason = data.supplementaryReason;
      if (data.purpose && originOf(mr) === 'advance_purchase') mr.purpose = data.purpose;
      if (Array.isArray(data.items)) {
        const old = mr.items.map((i) => i.toObject());
        mr.items = data.items.map((item, i) => {
          // The same line keeps its id (RFQ / PO lines link to it) and what is already ordered / issued on it
          const { _id: sentId, ...rest } = item;
          const byId = sentId ? old.find((o) => String(o._id) === String(sentId)) : null;
          const atPosition = old[i] && sameItems([{ ...item, quantity: 0 }], [{ ...old[i], quantity: 0 }]) ? old[i] : null;
          const prev = byId && sameItems([{ ...item, quantity: 0 }], [{ ...byId, quantity: 0 }]) ? byId : atPosition;
          return { ...rest, quantity: round6(rest.quantity), ...(prev ? { _id: prev._id } : {}), poQty: prev?.poQty || 0, issuedQty: prev?.issuedQty || 0 };
        });
        // Two incoming lines matched to the same old line: only the first keeps its id
        const seen = new Set();
        mr.items.forEach((line) => {
          if (seen.has(String(line._id))) line._id = new mongoose.Types.ObjectId();
          seen.add(String(line._id));
        });
        await uom.resolveLineFactors(mr.items, session);
        assertKnownUnits(mr.items);
        assertNoDuplicateLines(mr.items, mr.requisitionNo);
      }
      if (mr.jobCard && (Array.isArray(data.items) || addingJobCard)) {
        await this.assertPaperWithinJobCard(mr.jobCard, mr.items, { excludeIds: [mr._id], exempt: this.isExtraOnPurpose(mr), session });
      }
      mr.updatedBy = userId;
      if (addingJobCard && mr.mrType !== 'supplementary' && !mr.isReorder) await this.claimJobCard(mr.jobCard, mr._id, session);
      // Saved only while the MR is still the draft / rejected MR read above, at that version (a submit or another
      // edit in between: refused, or this transaction runs again and sees it)
      const claimed = await MaterialRequisition.updateOne(
        { _id: mr._id, status: { $ne: STATUS.DELETED }, mrStatus: readStatus, ...readVersion },
        { $inc: { rfqLock: 1 } },
        { session }
      );
      if (!claimed.modifiedCount) throw ApiError.conflict(`${mr.requisitionNo} changed in the meantime (submitted or saved by someone else). Reload it.`);
      await mr.save({ session });
    });
    return this.getById(id);
  }

  /**
   * Delete an MR: only while draft / pending approval / rejected and nothing was raised against it
   * (RFQs, POs, material issues). Frees its Job Card for a new MR.
   */
  async delete(id, userId, reason = 'No reason provided', { session: outer = null } = {}) {
    let mr;
    // Checked and done in one transaction under the MR's lock (an RFQ / PO made at the same moment is seen or waits)
    const work = async (session) => {
      mr = await this.lockAndRead(id, session);

      if (!EDITABLE_STATUSES.includes(mr.mrStatus)) {
        throw ApiError.badRequest(
          `${mr.requisitionNo} is ${mr.mrStatus.replace(/_/g, ' ')} and cannot be deleted. Only draft, pending or rejected MRs can be deleted${mr.mrStatus === MR_STATUS.APPROVED ? ' (cancel it instead)' : ''}.`
        );
      }

      const blocking = await this.documentsAgainst(mr._id, session);
      if (blocking.length) {
        throw ApiError.badRequest(`${mr.requisitionNo} is used by ${blocking.join(', ')}. Cancel ${blocking.length > 1 ? 'them' : 'it'} first.`);
      }
      // Only a draft (docstatus 0) is deleted; a submitted MR is cancelled instead
      if (docstatusOf(mr, 'MaterialRequisition') !== DOCSTATUS.DRAFT) {
        throw ApiError.badRequest(`${mr.requisitionNo} is submitted and cannot be deleted (cancel it instead).`);
      }

      const doc = await MaterialRequisition.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED }, mrStatus: { $in: EDITABLE_STATUSES }, docstatus: { $in: [DOCSTATUS.DRAFT, null] } },
        { $set: { status: STATUS.DELETED, updatedBy: userId } },
        { new: true, session, context: { reason, userId } }
      );
      if (!doc) throw ApiError.conflict(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
      // An order-increase MR takes its increase back off the Job Card (orderIncrease.service)
      await require('./orderIncrease.service').revertJobCardFor(mr, session);
      if (mr.jobCard) {
        await JobCardGenerate.updateOne(
          { _id: mr.jobCard, materialRequisitionId: mr._id },
          { $set: { mrCreated: false, materialRequisitionId: null, updatedBy: userId } },
          { session }
        );
      }
      return doc;
    };
    const deleted = outer ? await work(outer) : await withTransaction(work);

    logger.info('Material Requisition deleted', { id, requisitionNo: mr.requisitionNo, userId, reason });
    return deleted;
  }

  /**
   * Take the MR's lock inside a transaction and read it there (rfqLock: RFQ / PO creation, cancel, close and every
   * review step take it). Two writers of one MR then run one after the other: the second one's transaction
   * conflicts, runs again and reads what the first one did, so every check and every counter comes from the MR as
   * it is now.
   * @returns {Promise<Object>} the MR (lean), read in the transaction
   */
  async lockAndRead(id, session) {
    await MaterialRequisition.updateOne({ _id: id }, { $inc: { rfqLock: 1 } }, { session });
    const mr = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session).lean();
    if (!mr) throw ApiError.notFound('Material Requisition not found');
    return mr;
  }

  /**
   * The per-item stock locks of a Job Card MR's lines (stockReservation.lockItems), inside the caller's transaction:
   * approving reserves stock for it, so it is serialised with the outflows (issue, scrap, transfer, adjustment) that
   * check free stock under the same locks. Other MRs reserve nothing: no lock.
   */
  async lockReservedItems(mr, session) {
    if (!mr?.jobCard) return;
    await stockReservation.lockItems((mr.items || []).map((line) => stockReservation.keyOf(line)), session);
  }

  /** How many review steps an MR has had (reviewHistory only grows): the version a review decision is made on */
  reviewVersionOf(mr) {
    return (mr?.reviewHistory || []).length;
  }

  /**
   * The refusal when someone else took a review step on the MR after `since` (its review version then): names who
   * did what, e.g. "MR-2026-0004 was just put on hold by Ravi". Without a newer step: the fallback.
   */
  async changedInMeantime(mrOrId, since, fallback, session = null) {
    const doc = mrOrId && mrOrId.reviewHistory
      ? mrOrId
      : await MaterialRequisition.findById(mrOrId).select('requisitionNo reviewHistory').session(session).lean();
    const history = doc?.reviewHistory || [];
    if (since === null || since === undefined || history.length <= since) return fallback;
    const last = history[history.length - 1];
    const by = last?.by ? await mongoose.model('User').findById(idOf(last.by)).select('name').session(session).lean() : null;
    return ApiError.badRequest(`${doc.requisitionNo} was just ${REVIEW_STEP_WORDS[last.action] || 'changed'} by ${by?.name || 'someone else'}. Reload it to see where it stands now, then decide again.`);
  }

  /**
   * Documents linked to an MR, for the document page's Connections tab: counts per document type and the
   * documents themselves (number + status, newest first). Deleted documents are left out; cancelled ones count.
   * Also the amendment made from this MR (cancelled MR -> Amend), so the page can disable a second Amend.
   */
  async getConnections(id) {
    const mr = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } })
      .select('requisitionNo jobCard isReorder sourcePurchaseReturn parentRequisition').lean();
    if (!mr) throw ApiError.notFound('Material Requisition not found');
    const GRN = require('../models').GRN;
    const PurchaseReturn = require('../models').PurchaseReturn;
    const notDeleted = { status: { $ne: STATUS.DELETED } };
    const [rfqs, pos, issues, amendment, sourceReturn] = await Promise.all([
      VendorRFQ.find({ ...mrLinks.ofMr(mr._id), ...notDeleted }).select('rfqNumber rfqStatus createdAt').sort({ createdAt: -1 }).lean(),
      PurchaseOrder.find({ ...mrLinks.ofMr(mr._id), ...notDeleted }).select('poNumber poStatus createdAt').sort({ createdAt: -1 }).lean(),
      MaterialIssue.find({ materialRequisition: mr._id, ...notDeleted }).select('issueNumber issueStatus createdAt').sort({ createdAt: -1 }).lean(),
      MaterialRequisition.findOne({ amendedFrom: mr._id, ...notDeleted }).select('requisitionNo mrStatus').lean(),
      mr.sourcePurchaseReturn
        ? PurchaseReturn.findOne({ _id: mr.sourcePurchaseReturn, ...notDeleted }).select('returnNumber returnStatus').lean()
        : null,
    ]);
    const poIds = pos.map((p) => p._id);
    const { GateEntry, InventoryTransaction } = require('../models');
    const [grns, gateEntries] = poIds.length
      ? await Promise.all([
        GRN.find({ purchaseOrder: { $in: poIds }, ...notDeleted }).select('grnNumber grnStatus createdAt').sort({ createdAt: -1 }).lean(),
        // The trucks at the gate for its POs (vehicle, challan), before anything was received
        GateEntry.find({ purchaseOrder: { $in: poIds }, ...notDeleted }).select('gateEntryNumber entryStatus gateInAt').sort({ gateInAt: -1 }).lean(),
      ])
      : [[], []];
    // Stock ledger rows of the material: received on its POs' GRNs (receipt, put-away, quarantine...) and issued
    // against it; a reversed row shows as cancelled (newest first, the last 200)
    const refs = [
      ...(grns.length ? [{ referenceType: { $in: ['GRN', 'GoodsReceiptNote'] }, referenceId: { $in: grns.map((g) => g._id) } }] : []),
      ...(issues.length ? [{ referenceType: 'MaterialIssue', referenceId: { $in: issues.map((i) => i._id) } }] : []),
    ];
    const movements = refs.length
      ? await InventoryTransaction.find({ $or: refs })
        .select('transactionId transactionType movementType referenceType referenceId referenceNumber itemName quantity unit transactionDate isCancelled')
        .sort({ transactionDate: -1, _id: -1 }).limit(200).lean()
      : [];
    const docs = {
      rfq: rfqs.map((d) => ({ _id: d._id, number: d.rfqNumber, status: d.rfqStatus })),
      po: pos.map((d) => ({ _id: d._id, number: poLabel(d), status: d.poStatus })),
      gateEntry: gateEntries.map((d) => ({ _id: d._id, number: d.gateEntryNumber, status: d.entryStatus, at: d.gateInAt })),
      grn: grns.map((d) => ({ _id: d._id, number: d.grnNumber, status: d.grnStatus })),
      issue: issues.map((d) => ({ _id: d._id, number: d.issueNumber, status: d.issueStatus })),
      stockMovement: movements.map((t) => ({
        _id: t._id, number: t.transactionId, status: t.isCancelled ? 'cancelled' : (t.movementType || t.transactionType),
        referenceType: t.referenceType, referenceId: t.referenceId, referenceNumber: t.referenceNumber,
        itemName: t.itemName, quantity: t.quantity, unit: t.unit, at: t.transactionDate,
      })),
      purchaseReturn: sourceReturn ? [{ _id: sourceReturn._id, number: sourceReturn.returnNumber, status: sourceReturn.returnStatus }] : [],
    };
    return {
      counts: {
        jobCard: mr.jobCard ? 1 : 0,
        purchaseReturn: docs.purchaseReturn.length,
        rfq: docs.rfq.length,
        po: docs.po.length,
        gateEntry: docs.gateEntry.length,
        grn: docs.grn.length,
        issue: docs.issue.length,
        stockMovement: docs.stockMovement.length,
      },
      docs,
      amendment: amendment ? { _id: amendment._id, requisitionNo: amendment.requisitionNo, mrStatus: amendment.mrStatus } : null,
    };
  }

  /** Open RFQs / POs / material issues raised against an MR (their numbers) */
  async documentsAgainst(mrId, session = null) {
    const [rfqs, pos, issues] = await Promise.all([
      VendorRFQ.find({ ...mrLinks.ofMr(mrId), status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } }).select('rfqNumber').session(session).lean(),
      PurchaseOrder.find({ ...mrLinks.ofMr(mrId), status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' } }).select('poNumber').session(session).lean(),
      MaterialIssue.find({ materialRequisition: mrId, status: { $ne: STATUS.DELETED }, issueStatus: { $ne: 'cancelled' } }).select('issueNumber').session(session).lean(),
    ]);
    return [...rfqs.map((r) => r.rfqNumber), ...pos.map((p) => poLabel(p)), ...issues.map((i) => i.issueNumber)].filter(Boolean);
  }

  /**
   * Create the MR of a Job Card exactly once: the Job Card's mrCreated flag is claimed with a
   * conditional update inside the same transaction as the MR, so a double click / two users
   * cannot create two MRs, and a failure leaves neither.
   * @private
   */
  /** Setting mr_advance_purchase_purpose_required (default on): an advance purchase needs its purpose */
  async purposeRequired() {
    const row = await InventorySettings.findOne({ settingKey: 'mr_advance_purchase_purpose_required', status: { $ne: STATUS.DELETED } }).select('settingValue').lean();
    return !row || !(row.settingValue === false || row.settingValue === 'false');
  }




  async _createForJobCard(jobCardId, mrData, userId) {
    // Lines built from the Job Card (its shortfall lines are typed there, outside the MR form): the same item's lines
    // become one, as for a re-order, instead of refusing an MR the user never saw
    if (Array.isArray(mrData.items)) mrData.items = mergeDuplicateLines(mrData.items);
    assertNoDuplicateLines(mrData.items || []);
    return withTransaction(async (session) => {
      await this.assertPaperWithinJobCard(jobCardId, mrData.items, { session });
      // The number is drawn after the checks, inside the transaction: a refused MR uses none
      const requisitionNo = mrData.requisitionNo || await MaterialRequisition.generateRequisitionNo(session);
      const [mr] = await MaterialRequisition.create([{ ...mrData, requisitionNo, mrType: 'main', updatedBy: userId }], { session });
      await this.claimJobCard(jobCardId, mr._id, session);
      return mr;
    });
  }

  /**
   * Paper sheets a Job Card needs (total sheets, wastage included) vs what its MRs ask, per Job Card id.
   * Wastage / re-order MRs are extra on purpose and not counted; a closed MR counts only what was ordered / issued.
   * @returns {Promise<Map<string, {need, requested, excess, more}>>}
   */
  async jobCardPaperFigures(jobCardIds, session = null) {
    const figures = new Map();
    if (!jobCardIds.length) return figures;
    const [jobCards, mrs] = await Promise.all([
      JobCardGenerate.find({ _id: { $in: jobCardIds } }).select('totalSheet jobSheetQuantity').session(session).lean(),
      MaterialRequisition.find({
        jobCard: { $in: jobCardIds },
        status: { $ne: STATUS.DELETED },
        mrStatus: { $ne: MR_STATUS.CANCELLED },
        isReorder: { $ne: true },
        'supplementaryReason.category': { $nin: ['wastage', 'reorder'] },
      }).select('jobCard mrStatus items.itemType items.unit items.quantity items.poQty items.issuedQty').session(session).lean(),
    ]);
    jobCards.forEach((jc) => {
      const need = Number(jc.totalSheet || jc.jobSheetQuantity) || 0;
      if (need <= 0) return;
      const requested = mrs.filter((m) => String(m.jobCard) === String(jc._id))
        .reduce((sum, m) => sum + paperSheetsOf(m.items, { closed: m.mrStatus === MR_STATUS.CLOSED }), 0);
      if (requested <= 0) return;
      figures.set(String(jc._id), { need, requested, excess: Math.max(0, requested - need), more: Math.max(0, need - requested) });
    });
    return figures;
  }

  /**
   * Accept a substitute (other GSM / brand / size) for part of an approved MR line: the line is split, the way
   * ERPNext uses an Item Alternative and SAP changes the requisition's material before it is bought. The
   * original line keeps the rest; a new line for the substitute material (substituteOf = the original line,
   * with the reason) takes the quantity. From there RFQ, PO, GRN stock, reservation and issue treat it as a
   * normal line, so stock is always booked as the material that really arrived.
   * Only what is not yet ordered, issued or in an open RFQ can move (excludeRfqId: the RFQ being converted).
   * @param {Object} data - { lineId, quantity, reason, substitute: { item?, itemModel?, itemName, gsm?, length?, width?, ... } }
   * @returns {Promise<{ mr, index }>} the MR and the substitute line's index
   */
  async substitute(id, userId, data, { session = null, excludeRfqId = null } = {}) {
    const run = async (s) => {
      const query = MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
      if (s) query.session(s);
      const mr = await query;
      if (!mr) throw ApiError.notFound('Material Requisition not found');
      if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is ${mr.mrStatus.replace(/_/g, ' ')}. A substitute is accepted on an approved, open MR; before approval, change the items instead.`);
      }
      const index = mr.items.findIndex((l) => String(l._id) === String(data.lineId));
      if (index === -1) throw ApiError.badRequest(`That line is not on ${mr.requisitionNo}. Reload the MR.`);
      // Accepting a substitute is an approver's decision: the requester needs "Approve own MR", as for approve / review
      // (the route; a substitute awarded inside an RFQ conversion passes its own session and is the buyer's step there)
      if (!session) await this.assertNotSelfApproval(mr._id, userId, { action: 'accept a substitute on it' });
      const line = mr.items[index];
      const held = lineReview.buyBlock(mr, index);
      if (held) throw ApiError.badRequest(held);
      const sub = data.substitute || {};
      // A substitute named by its master: that master must exist and be of the line's kind (paper → Paper master)
      const subModel = sub.item ? (sub.itemModel || line.itemModel || (line.itemType === 'paper' ? 'Paper' : line.itemType === 'ink' ? 'InkAndChemical' : null)) : null;
      if (sub.item) {
        if (!subModel || !mongoose.modelNames().includes(subModel) || (subModel === 'Paper') !== (line.itemType === 'paper')) {
          throw ApiError.badRequest(`"${String(sub.itemName || '').trim() || 'The substitute'}" is not a ${line.itemType} item master. Choose a ${line.itemType} item as the substitute.`);
        }
        const found = mongoose.model(subModel).exists({ _id: sub.item, status: { $ne: STATUS.DELETED } });
        if (s) found.session(s);
        if (!(await found)) throw ApiError.badRequest(`The substitute item "${String(sub.itemName || '').trim()}" was not found in the item master. Choose it again.`);
      }
      const subLine = { itemType: line.itemType, item: sub.item || null, itemName: String(sub.itemName || '').trim() };
      if (stockReservation.keyOf(subLine) === stockReservation.keyOf(line)) {
        throw ApiError.badRequest(`"${subLine.itemName}" is the same item as the line. Choose a different material as the substitute.`);
      }
      const qty = Math.round((Number(data.quantity) || 0) * 1e6) / 1e6;
      // What is still free on the line: not ordered, not issued, not in an open RFQ
      const plans = await this.getRfqPlans([mr.toObject()], { excludeRfqId });
      const planLine = plans.get(String(mr._id))?.items?.[index] || {};
      const movable = Math.max(0, lineReview.allowedQty(line) - (Number(planLine.replacedQty) || 0) - Math.max(Number(line.poQty) || 0, Number(line.issuedQty) || 0) - (Number(planLine.rfqQty) || 0));
      if (qty <= 0 || qty > movable + 1e-9) {
        throw ApiError.badRequest(
          `Only ${movable.toLocaleString('en-IN')} ${line.unit} of "${line.itemName}" can take a substitute ` +
          '(the rest is already ordered, issued or in an open RFQ).'
        );
      }
      const reason = String(data.reason || '').trim();
      const signOffRequired = await this.substituteSignOffRequired(s);
      line.quantity = Math.round((line.quantity - qty) * 1e6) / 1e6;
      // The approver's decision stays as decided (point-in-time rule, 2026-10-24): asked / approved as saved with it;
      // what the line counts for now is derived (mrLineReview.allowedQty: approved less the part moved here). A
      // decision saved before askedQty existed cannot derive that part, so it gives it up from approvedQty as before
      if (line.review?.approvedQty !== undefined && line.review?.approvedQty !== null
        && (line.review.askedQty === undefined || line.review.askedQty === null)) {
        line.review.approvedQty = Math.max(0, Math.round((line.review.approvedQty - qty) * 1e6) / 1e6);
      }
      // The same substitute again for this line adds to its substitute line
      const existing = mr.items.findIndex((l) => l.substituteOf && String(l.substituteOf) === String(line._id)
        && stockReservation.keyOf(l) === stockReservation.keyOf(subLine) && l.unit === line.unit);
      let subIndex = existing;
      if (existing !== -1) {
        mr.items[existing].quantity = Math.round((mr.items[existing].quantity + qty) * 1e6) / 1e6;
      } else {
        const base = line.toObject();
        // Nothing of the original's review step is copied (decision, figures, send for RFQ, rejection trail): the
        // substitute line gets its own figures below
        ['_id', 'poQty', 'issuedQty', 'reorderedQty', 'availableStock', 'referenceRate', 'substituteOf', 'substituteReason', 'item', 'itemModel', 'itemCode', 'review',
          'stockAtReview', 'rfqSendPending', 'rfqSentAt', 'rejectionLog'].forEach((f) => delete base[f]);
        const fresh = {
          ...base,
          item: sub.item || undefined,
          itemModel: sub.item ? subModel : undefined,
          itemCode: sub.itemCode || undefined,
          itemName: subLine.itemName,
          specification: sub.specification || base.specification,
          gsm: sub.gsm !== undefined && sub.gsm !== '' ? sub.gsm : base.gsm,
          length: sub.length !== undefined && sub.length !== '' ? String(sub.length) : base.length,
          width: sub.width !== undefined && sub.width !== '' ? String(sub.width) : base.width,
          size: sub.size || base.size,
          quantity: qty,
          poQty: 0,
          issuedQty: 0,
          substituteOf: line._id,
          substituteReason: reason,
          remarks: `Substitute for ${line.itemName}: ${reason}`,
          // Setting substitute_signoff_required: production must sign the deviation off before it is bought
          ...(signOffRequired ? { signOff: { status: 'pending' } } : {}),
        };
        // Units and HSN of the substitute's own material: the original's factor, stock unit and HSN belong to the
        // original's master. With a master they are worked out again from it (a unit it cannot convert is refused; no
        // HSN on it: the original's); a substitute without a master keeps the line's (nothing better is known about it)
        if (sub.item) ['conversionFactor', 'stockUom', 'hsnCode'].forEach((f) => delete fresh[f]);
        await fillHsn([fresh]);
        if (!fresh.hsnCode && base.hsnCode) fresh.hsnCode = base.hsnCode;
        await uom.resolveLineFactors([fresh], s);
        mr.items.push(fresh);
        subIndex = mr.items.length - 1;
      }
      if (signOffRequired && existing !== -1 && mr.items[existing].signOff?.status === 'approved') {
        // More of an already signed-off substitute: the new part needs sign-off too
        mr.items[existing].signOff = { status: 'pending' };
      }
      // The substitute line's own figures, as at this step (its material's stock now, what has to be bought for it);
      // more of the same substitute later saves the figures of that step
      const at = new Date();
      const own = (await this.stockAtReviewOf(mr, mr.items, [subIndex], at))[`items.${subIndex}.stockAtReview`];
      mr.items[subIndex].stockAtReview = { ...own, step: 'substitute' };
      // A line fully taken by its substitute stays (quantity 0) so the RFQ / PO lines linked to it keep their link
      mr.reviewHistory.push({
        action: 'substituted',
        comment: `${qty.toLocaleString('en-IN')} ${line.unit} of ${line.itemName} taken as ${subLine.itemName}: ${reason}`,
        by: userId,
        at,
      });
      mr.updatedBy = userId;
      await mr.save(s ? { session: s } : {});
      logger.info('MR substitute accepted', { id: mr._id, requisitionNo: mr.requisitionNo, line: index, qty, substitute: subLine.itemName, userId });
      return { mr, index: subIndex };
    };
    const result = session ? await run(session) : await withTransaction(run);
    return session ? result : { mr: await this.getById(id), index: result.index };
  }

  /** Setting substitute_signoff_required (default off) */
  async substituteSignOffRequired(session = null) {
    const q = InventorySettings.findOne({ settingKey: 'substitute_signoff_required', status: { $ne: STATUS.DELETED } }).select('settingValue');
    if (session) q.session(session);
    const row = await q.lean();
    return !!row && (row.settingValue === true || row.settingValue === 'true');
  }

  /**
   * A substitute line that is not usable yet: sign-off pending or refused (setting substitute_signoff_required).
   * RFQ and PO lines on it are refused with this message. Lines made before the setting (no signOff) are usable.
   */
  substituteBlock(mr, index) {
    const line = mr?.items?.[index];
    if (!line || !line.substituteOf || !line.signOff?.status || line.signOff.status === 'approved') return null;
    return line.signOff.status === 'refused'
      ? `"${line.itemName}" on ${mr.requisitionNo} was refused by production; it cannot be bought.`
      : `"${line.itemName}" on ${mr.requisitionNo} is a substitute waiting for production sign-off; it cannot be bought until it is signed off.`;
  }

  /** Why an MR line cannot be bought now (RFQ / PO): on hold or rejected by the approver, or a substitute waiting for sign-off */
  lineBlock(mr, index) {
    return lineReview.buyBlock(mr, index) || this.substituteBlock(mr, index);
  }

  /**
   * Production sign-off on a substitute line (permission materialRequisition_substitute_signoff).
   * Approve: the line becomes usable by RFQ / PO. Refuse: the split is reverted (its quantity goes back on the
   * original line) unless something was already ordered on it (then it stays, refused, for a manual decision).
   */
  async signOffSubstitute(id, lineId, { approve, note }, userId) {
    const text = String(note || '').trim();
    if (!approve && text.length < 5) throw ApiError.badRequest('Give the reason for refusing (at least 5 characters)');
    const mr = await withTransaction(async (session) => {
      // The MR's lock first (RFQ / PO creation take it too): an RFQ made on the line at the same moment is seen below
      await MaterialRequisition.updateOne({ _id: id }, { $inc: { rfqLock: 1 } }, { session });
      const doc = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!doc) throw ApiError.notFound('Material Requisition not found');
      const index = doc.items.findIndex((l) => String(l._id) === String(lineId));
      const line = doc.items[index];
      if (!line || !line.substituteOf) throw ApiError.badRequest('That line is not a substitute line.');
      if (line.signOff?.status !== 'pending') throw ApiError.badRequest(`"${line.itemName}" is not waiting for sign-off (${line.signOff?.status || 'no sign-off needed'}).`);
      const at = new Date();
      if (approve) {
        line.signOff = { status: 'approved', by: userId, at, note: text || undefined };
        doc.reviewHistory.push({ action: 'substitute_signed_off', comment: `${line.itemName} signed off by production${text ? `: ${text}` : ''}`, by: userId, at });
      } else {
        const ordered = Math.max(Number(line.poQty) || 0, Number(line.issuedQty) || 0);
        if (ordered <= 0) {
          // An open RFQ (or a PO not counted yet) may hold the line without anything ordered: removing the line would
          // leave its RFQ / PO line pointing at nothing while the quantity goes back on the original (bought twice)
          const holders = [...new Set((await this.buyingDocsOf(doc, [index], session)).get(index) || [])];
          if (holders.length) {
            throw ApiError.badRequest(`"${line.itemName}" is in ${holders.join(', ')}: cancel ${holders.length > 1 ? 'them' : 'it'} first, then refuse the substitute (its quantity then goes back on the original line).`);
          }
        }
        line.signOff = { status: 'refused', by: userId, at, note: text };
        if (ordered <= 0) {
          // Revert the split: the quantity goes back on the original line, the substitute line is removed
          const original = doc.items.find((l) => String(l._id) === String(line.substituteOf));
          if (original) {
            original.quantity = Math.round((original.quantity + line.quantity) * 1e6) / 1e6;
            // A decision with askedQty was never lowered by the split (its moved part is derived); older ones were
            if (original.review?.approvedQty !== undefined && original.review?.approvedQty !== null
              && (original.review.askedQty === undefined || original.review.askedQty === null)) {
              original.review.approvedQty = Math.round((original.review.approvedQty + line.quantity) * 1e6) / 1e6;
            }
          }
          doc.items.splice(index, 1);
          doc.reviewHistory.push({ action: 'substitute_refused', comment: `${line.itemName} refused by production: ${text}. ${line.quantity.toLocaleString('en-IN')} ${line.unit} back on ${original ? original.itemName : 'the original line'}`, by: userId, at });
        } else {
          doc.reviewHistory.push({ action: 'substitute_refused', comment: `${line.itemName} refused by production: ${text} (${ordered} already ordered: decide by hand)`, by: userId, at });
        }
      }
      doc.updatedBy = userId;
      await doc.save({ session });
      return doc;
    });
    logger.info('MR substitute sign-off', { id: mr._id, requisitionNo: mr.requisitionNo, lineId, approve, userId });
    return this.getById(id);
  }

  /**
   * Close an approved MR whose remaining quantity is no longer needed (ERPNext "Stop / Close"), e.g. the Job
   * Card was reduced or dropped after buying started. Nothing more is bought or reserved for it; POs already
   * placed stay (they are contracts) and what they deliver can still be issued. Open RFQs must be cancelled first.
   */
  async close(id, userId, reason) {
    const text = String(reason || '').trim();
    if (text.length < 5) throw ApiError.badRequest('Give the reason for closing (at least 5 characters)');
    const open = [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED];
    // One transaction holding the MR's lock (the lock RFQ / PO creation takes), the MR read inside it: an RFQ or PO
    // made at the same moment either is seen here (close refused) or waits and then finds the MR closed
    let mr;
    const closed = await withTransaction(async (session) => {
      mr = await this.lockAndRead(id, session);
      if (!mr.approvedAt || !open.includes(mr.mrStatus)) {
        throw ApiError.badRequest(`Only an approved MR that is still open can be closed; ${mr.requisitionNo} is ${String(mr.mrStatus).replace(/_/g, ' ')}.`);
      }
      const rfqs = await VendorRFQ.find({ ...mrLinks.ofMr(mr._id), status: { $ne: 2 }, rfqStatus: { $nin: ['cancelled', 'po_generated'] } }).select('rfqNumber').session(session).lean();
      if (rfqs.length) {
        throw ApiError.badRequest(`${mr.requisitionNo} has open RFQs (${rfqs.map((r) => r.rfqNumber).join(', ')}). Cancel them first, then close the MR.`);
      }
      // A PO not sent to the supplier yet (a draft, or a revision being prepared) would still buy for it after the
      // close: deleted or sent first. POs already with the supplier stay (contracts); their goods can still be received
      const drafts = await PurchaseOrder.find({ ...mrLinks.ofMr(mr._id), status: { $ne: STATUS.DELETED }, poStatus: { $in: PO_NOT_SENT } })
        .select('poNumber revision').session(session).lean();
      if (drafts.length) {
        const names = drafts.map((p) => `${poLabel(p)}${(p.revision || 0) > 0 ? ` (revision ${p.revision} being prepared)` : ''}`).join(', ');
        const them = drafts.length > 1 ? 'them' : 'it';
        throw ApiError.badRequest(`${mr.requisitionNo} has ${drafts.length > 1 ? `${drafts.length} draft POs` : 'a draft PO'} not sent yet (${names}). Delete ${them} or send ${them} first, then close the MR.`);
      }
      return MaterialRequisition.findOneAndUpdate(
        { _id: mr._id, status: { $ne: STATUS.DELETED }, mrStatus: { $in: open } },
        { $set: { mrStatus: MR_STATUS.CLOSED, closedAt: new Date(), closedBy: userId, closeReason: text, updatedBy: userId } },
        { new: true, session }
      );
    });
    if (!closed) throw ApiError.conflict(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
    logger.info('Material Requisition closed', { id: mr._id, requisitionNo: mr.requisitionNo, userId });
    return this.getById(mr._id);
  }

  /**
   * Re-open a closed MR (undo a close): back to approved / partly issued. Closed, it counted only what was ordered or
   * issued against its Job Card's paper; open again it counts its approved quantity, so the Job Card's paper limit is
   * checked again (a supplementary MR may have taken those sheets meanwhile)
   */
  async reopen(id, userId) {
    let mr;
    const reopened = await withTransaction(async (session) => {
      mr = await this.lockAndRead(id, session);
      if (mr.mrStatus !== MR_STATUS.CLOSED) throw ApiError.badRequest(`${mr.requisitionNo} is not closed.`);
      if (mr.jobCard) {
        await this.assertPaperWithinJobCard(idOf(mr.jobCard), mr.items, { excludeIds: [mr._id], exempt: this.isExtraOnPurpose(mr), session });
      }
      const anyIssued = (mr.items || []).some((item) => (item.issuedQty || 0) > 0);
      return MaterialRequisition.findOneAndUpdate(
        { _id: mr._id, mrStatus: MR_STATUS.CLOSED },
        {
          $set: { mrStatus: anyIssued ? MR_STATUS.PARTIALLY_FULFILLED : MR_STATUS.APPROVED, updatedBy: userId },
          $unset: { closedAt: 1, closedBy: 1, closeReason: 1 },
        },
        { new: true, session }
      );
    });
    if (!reopened) throw ApiError.conflict(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
    logger.info('Material Requisition re-opened', { id: mr._id, requisitionNo: mr.requisitionNo, userId });
    // Open again, its reservation is back (approved earlier: served first): newer lines stock covered may need buying
    await this.reflagUncoveredLines(mr.items, userId);
    return this.getById(mr._id);
  }

  /** Query for the active MAIN MR(s) of a Job Card (supplementary and re-order MRs are extra, not main) */
  mainMrFilter(jobCardId, excludeIds = []) {
    return {
      jobCard: jobCardId,
      status: { $ne: STATUS.DELETED },
      mrStatus: { $ne: MR_STATUS.CANCELLED },
      isReorder: { $ne: true },
      mrType: { $ne: 'supplementary' },
      ...(excludeIds.length ? { _id: { $nin: excludeIds } } : {}),
    };
  }

  /** Supplementary MRs for wastage and debit-note re-orders are extra on purpose: outside the Job Card paper limit */
  isExtraOnPurpose(mr) {
    return !!mr && (!!mr.isReorder || ['wastage', 'reorder'].includes(mr.supplementaryReason?.category));
  }

  /** "JC-0012" for messages */
  async jobCardLabel(jobCardId, session = null) {
    const q = JobCardGenerate.findById(jobCardId).select('jobCardNo totalSheet jobSheetQuantity status').populate('jobCardNo', 'jobCardNo').lean();
    if (session) q.session(session);
    const jc = await q;
    const no = jc?.jobCardNo?.jobCardNo || (typeof jc?.jobCardNo === 'string' ? jc.jobCardNo : '');
    return { jc, label: no || 'this Job Card' };
  }

  /**
   * Make this MR the Job Card's main MR, or refuse when the Job Card already has an active one.
   * Decided from the MRs themselves (not a flag); writing the Job Card in the same transaction makes two
   * creates at the same moment conflict, so the second one re-checks and is refused.
   * @param {Object} options - replacing: the MR this one takes over from (an amendment)
   */
  async claimJobCard(jobCardId, mrId, session, { replacing } = {}) {
    const { jc, label } = await this.jobCardLabel(jobCardId, session);
    if (!jc || jc.status === STATUS.DELETED) throw ApiError.badRequest('Job Card not found');
    const existing = await MaterialRequisition.findOne(this.mainMrFilter(jobCardId, [mrId, replacing].filter(Boolean)))
      .select('requisitionNo').session(session).lean();
    if (existing) {
      throw ApiError.conflict(
        `Job Card ${label} already has ${existing.requisitionNo}. For extra material, raise a supplementary MR (with the reason) instead of a second MR.`
      );
    }
    await JobCardGenerate.updateOne({ _id: jobCardId }, { $set: { mrCreated: true, materialRequisitionId: mrId } }, { session });
  }

  /** Take the Job Card paper lock (InventoryLock "jobCardPaper:<id>") inside the caller's transaction */
  async lockJobCardPaper(jobCardId, session) {
    try {
      await InventoryLock.take(`jobCardPaper:${idOf(jobCardId)}`, session);
    } catch (error) {
      // The first lock of a Job Card made by two requests at once: the loser retries (the row exists then)
      if (error && error.code === 11000 && typeof error.addErrorLabel === 'function') error.addErrorLabel('TransientTransactionError');
      throw error;
    }
  }

  /**
   * Paper sheets requested for a Job Card may not exceed what the Job Card needs (its total sheets), the
   * ERPNext production-plan rule. Wastage / re-order supplementary MRs are extra on purpose and not counted.
   * @param {Array} items - the lines of the MR being saved
   * @param {Object} options - excludeIds (the MR itself), exempt (this MR is extra on purpose)
   */
  async assertPaperWithinJobCard(jobCardId, items, { excludeIds = [], exempt = false, session = null } = {}) {
    if (!jobCardId || exempt) return;
    const sheetsOf = (list, closed) => paperSheetsOf(list, { closed });
    const mine = sheetsOf(items);
    if (mine <= 0) return;
    // The Job Card's paper lock: two saves checking the same Job Card at the same moment (create, edit, submit,
    // resubmit, re-open, decision edits) run one after the other, so the second one counts the first one's sheets
    if (session) await this.lockJobCardPaper(jobCardId, session);
    const { jc, label } = await this.jobCardLabel(jobCardId, session);
    const need = Number(jc?.totalSheet || jc?.jobSheetQuantity) || 0;
    if (need <= 0) return;
    const q = MaterialRequisition.find({
      jobCard: jobCardId,
      status: { $ne: STATUS.DELETED },
      mrStatus: { $ne: MR_STATUS.CANCELLED },
      isReorder: { $ne: true },
      'supplementaryReason.category': { $nin: ['wastage', 'reorder'] },
      ...(excludeIds.length ? { _id: { $nin: excludeIds.filter(Boolean) } } : {}),
    }).select('requisitionNo mrStatus items.itemType items.unit items.quantity items.poQty items.issuedQty').lean();
    if (session) q.session(session);
    const others = (await q).filter((m) => sheetsOf(m.items, m.mrStatus === MR_STATUS.CLOSED) > 0);
    const already = others.reduce((sum, m) => sum + sheetsOf(m.items, m.mrStatus === MR_STATUS.CLOSED), 0);
    if (already + mine > need + 1e-9) {
      const fmt = (v) => Number(v).toLocaleString('en-IN');
      const left = Math.max(0, need - already);
      throw ApiError.badRequest(
        `Job Card ${label} needs ${fmt(need)} sheets of paper. ` +
        (already ? `${others.map((m) => m.requisitionNo).join(', ')} already request${others.length === 1 ? 's' : ''} ${fmt(already)}; ` : '') +
        `this MR asks ${fmt(mine)}. ` +
        (left > 0 ? `Reduce it to ${fmt(left)} sheets, or raise a supplementary MR for wastage.` : 'Raise a supplementary MR for wastage if more sheets are really needed.')
      );
    }
  }

  /**
   * Submit MR for approval
   * @param {string} id - MR ID
   * @param {string} userId - Submitting user's ID
   * @returns {Promise<Document>}
   */
  async submitForApproval(id, userId) {
    // One transaction: the status claim, the paper check and the save commit together (or not at all); the MR is
    // read inside it, so a second click at the same moment re-runs, reads "pending approval" and is refused
    // As the click found it: a draft / rejected MR that is pending once inside was submitted by the other click (409)
    const clicked = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('mrStatus').lean();
    let mr;
    await withTransaction(async (session) => {
      mr = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!mr) throw ApiError.notFound('Material Requisition not found');
      if ([MR_STATUS.DRAFT, MR_STATUS.REJECTED].includes(clicked?.mrStatus) && mr.mrStatus !== clicked.mrStatus) {
        throw ApiError.conflict(`${mr.requisitionNo} was submitted in the meantime. Reload it.`);
      }
      await this.submitInSession(mr, userId, session);
    });

    logger.info('Material Requisition submitted for approval', {
      id: mr._id,
      requisitionNo: mr.requisitionNo,
      userId,
    });

    return this.getById(mr._id);
  }

  /** The submit itself, on the MR read in the caller's transaction (submitForApproval) */
  async submitInSession(mr, userId, session) {
    if (![MR_STATUS.DRAFT, MR_STATUS.REJECTED].includes(mr.mrStatus)) {
      throw ApiError.badRequest(
        `Cannot submit MR in '${mr.mrStatus}' status. Only draft or rejected MRs can be submitted.`
      );
    }

    if (!mr.items || mr.items.length === 0) {
      throw ApiError.badRequest('Cannot submit MR without items');
    }
    // Only a draft goes for approval (docstatus 0; approval itself submits it)
    assertEditable(mr);
    // An MR saved before the rule with the same item twice: fixed before it goes for approval
    assertNoDuplicateLines(mr.items, mr.requisitionNo);
    // The Job Card may have changed since the draft was made: its paper limit is checked again here
    if (mr.jobCard) {
      await this.assertPaperWithinJobCard(mr.jobCard._id || mr.jobCard, mr.items, { excludeIds: [mr._id], exempt: this.isExtraOnPurpose(mr), session });
    }

    // Resubmitting a rejected MR: the rejection stays in reviewHistory, the current fields are cleared
    if (mr.mrStatus === MR_STATUS.REJECTED) {
      mr.reviewHistory.push({ action: 'resubmitted', by: userId, at: new Date() });
      mr.rejectedBy = undefined;
      mr.rejectedAt = undefined;
      mr.rejectionReason = undefined;
    }

    // A fresh review: decisions on the lines from the last one are cleared (only when there are any, so a plain
    // submit does not record an empty "items changed")
    if ((mr.items || []).some((line) => line.review?.decision)) mr.items.forEach((line) => { line.review = undefined; });
    // ... and when a line was sent for RFQ in that review (rfqSentAt): the new decision waits for its own Send for RFQ
    mr.items.forEach((line) => { if (line.rfqSentAt) line.rfqSentAt = undefined; });
    // A whole MR resubmitted after a rejection starts a fresh review (its history stays in reviewHistory)
    mr.items.forEach((line) => { if (line.rejectionLog?.length) line.rejectionLog = []; });
    mr.rejectedOpen = 0;
    mr.linesInReview = 0;
    const fromStatus = mr.mrStatus;
    mr.mrStatus = MR_STATUS.PENDING_APPROVAL;
    mr.submittedAt = new Date();
    mr.updatedBy = userId;

    // Claimed first with a conditional write (only while still draft / rejected), then saved in the same transaction
    const claimed = await MaterialRequisition.updateOne(
      { _id: mr._id, status: { $ne: STATUS.DELETED }, mrStatus: fromStatus },
      { $set: { mrStatus: MR_STATUS.PENDING_APPROVAL } },
      { session }
    );
    if (!claimed.modifiedCount) throw ApiError.conflict(`${mr.requisitionNo} was submitted in the meantime. Reload it.`);
    await mr.save({ session });
  }

  /**
   * Get items with stock availability info
   * @param {Array} items - MR items
   * @returns {Array} Items with stock availability
   */
  async getItemsWithStockAvailability(items, mrIds = null) {
    const list = (items || []).map((item) => (item && item.toObject ? item.toObject() : item));
    // MR of each line: one id for all lines, an array aligned with the lines, or none (free stock only)
    const mrOf = (index) => (Array.isArray(mrIds) ? mrIds[index] : mrIds) || null;
    const indexInMr = (index) => {
      if (!Array.isArray(mrIds)) return index;
      let n = 0;
      for (let i = 0; i < index; i += 1) if (String(mrIds[i]) === String(mrIds[index])) n += 1;
      return n;
    };
    // Free stock and Job Card reservations (oldest approval first), worked out from the documents
    const allocation = await stockReservation.allocate(list.map(stockReservation.keyOf));

    return list.map((item, index) => {
      // Still to issue: quantity − covered by its re-order MRs (replacedQty, when the caller worked it out) − issued
      // (as the approver allowed it: a rejected line needs nothing, one approved for less needs that)
      const remaining = Math.max(0, lineReview.allowedQty(item) - (Number(item.replacedQty) || 0) - (Number(item.issuedQty) || 0));
      // Stock figures are in the stock unit; the line shows them in its own unit (#36)
      const stock = stockReservation.usableFor(allocation, mrOf(index), indexInMr(index), item);
      // availableStock: what this MR line can use (its reservation + free stock), never stock kept for another MR
      const availableStock = stock.usable;
      const isAvailable = availableStock >= remaining;
      const shortfall = isAvailable ? 0 : remaining - availableStock;
      // What is in RFQ / on order / still to buy comes from getRfqPlans (one calculation, not repeated here)
      return {
        ...item,
        availableStock,
        reservedQty: stock.reserved,
        freeStock: stock.free,
        onHandStock: stock.onHand,
        reservedForOthers: stock.holders.filter((h) => String(h.mrId) !== String(mrOf(index))),
        isAvailable,
        shortfall,
        poQty: item.poQty || 0,
      };
    });
  }

  /**
   * Get stock review data for an MR (for viewing under_review or partially_fulfilled status)
   * @param {string} id - MR ID
   * @returns {Promise<Object>} MR with stock data
   */
  async getStockReviewData(id) {
    const mr = await this.getById(id);

    // Read-only stock check: the reviewer sees it before deciding, purchasing uses it after approval
    const allowedStatuses = [...REVIEWABLE_STATUSES, MR_STATUS.APPROVED];
    if (!allowedStatuses.includes(mr.mrStatus)) {
      throw ApiError.badRequest(
        `Stock check is not available for MRs in '${mr.mrStatus}' status.`
      );
    }

    // Stock + RFQ / on order / still to buy per line: the same plan every MR screen uses
    const plan = (await this.getRfqPlans([mr.toObject ? mr.toObject() : mr])).get(String(mr._id));
    const itemsWithStock = plan.items;

    return {
      mr,
      itemsWithStock,
      summary: {
        totalItems: itemsWithStock.length,
        availableItems: itemsWithStock.filter(i => i.isAvailable).length,
        unavailableItems: itemsWithStock.filter(i => !i.isAvailable).length,
        canApprove: itemsWithStock.every(i => i.isAvailable),
      },
    };
  }

  /**
   * Approve MR (only from under_review status)
   * @param {string} id - MR ID
   * @param {string} userId - Approving user's ID
   * @returns {Promise<Document>}
   */
  async approve(id, userId, comment, { reviewVersion = null } = {}) {
    const mr = await this.getById(id);

    if (!REVIEWABLE_STATUSES.includes(mr.mrStatus)) {
      throw ApiError.badRequest(
        `Cannot approve MR in '${mr.mrStatus}' status. Only MRs waiting for review can be approved.`
      );
    }
    // partially_fulfilled also happens after approval (partial issue); approving again would reset that
    if (mr.approvedAt) {
      throw ApiError.badRequest('This MR is already approved.');
    }
    if (!comment || !comment.trim()) {
      throw ApiError.badRequest('Approval comment is required');
    }
    await this.assertNotSelfApproval(mr._id, userId, { action: 'approve it' });

    // Approve all: every line in full (decisions of an earlier review that only held lines are replaced). Each line
    // keeps the decision as its own record (who / when / quantity asked), as a line-by-line approval does, so Review
    // shows the approver on every line (point-in-time rule, 2026-10-24)
    const approvedAt = new Date();
    const items = (mr.items || []).map((line) => {
      const plain = line.toObject ? line.toObject() : line;
      return { ...plain, review: { decision: 'approved', by: userId, at: approvedAt, askedQty: Number(plain.quantity) || 0 } };
    });
    // Approval is allowed with a shortfall: short items then go to Vendor RFQ
    const stockShortfalls = await this.checkStockAvailability(items, mr._id);

    // Atomic: only succeeds while the MR is still waiting for a decision, so two reviewers acting at
    // the same moment cannot both decide (the second one gets a clear message)
    // Approval submits the MR (docstatus 0 -> 1): from now on its items are frozen
    // The stock and the quantity to buy as the approver saw them now (kept with the approval)
    const atReview = await this.stockAtReviewOf(mr, items, items.map((_, i) => i), approvedAt);
    // Every line with something to buy waits for "Send for RFQ" in Inventory > Review before it shows on the RFQ list;
    // a line stock covers has nothing to send (it would otherwise wait for a Send that is refused for ever)
    const pending = items.map((_, i) => !(Number(atReview[`items.${i}.stockAtReview`]?.toRfq) <= 0));
    // Decided on the MR as the approver's page loaded it (reviewVersion; else as read now): a hold / rejection by
    // someone else since then refuses this approval, as for a line-by-line decision
    const version = Number.isInteger(reviewVersion) && reviewVersion >= 0 ? reviewVersion : this.reviewVersionOf(mr);
    const raced = ApiError.badRequest('This MR has just been approved or rejected by someone else. Refresh to see its current status.');
    // The approval and the Job Card's status change commit together (P-07): the Job Card write is an outbox event
    // recorded in the same transaction and carried out by the worker (jobCard.mrApproved in outboxHandlers.js)
    const approved = await withTransaction(async (session) => {
      // A Job Card MR's approval starts its stock reservation: taken under the items' locks, as every stock outflow
      // checks free stock under them (an issue / scrap at the same moment runs before or after, never both on it)
      await this.lockReservedItems(mr, session);
      const now = await MaterialRequisition.findById(mr._id).select('requisitionNo reviewHistory').session(session).lean();
      if (now && this.reviewVersionOf(now) !== version) throw await this.changedInMeantime(now, version, raced, session);
      const doc = await transitionDocstatus(MaterialRequisition, mr._id, DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED, {
        mrStatus: MR_STATUS.APPROVED,
        approvedBy: userId,
        approvedAt,
        approvalComment: comment.trim(),
        // Per line (not items.$[]: the stock figures are written per line in the same update)
        ...Object.fromEntries(items.map((_, i) => [`items.${i}.rfqSendPending`, pending[i]])),
        // Decided now: not sent for RFQ by an earlier review (lineReview.coveredAtReview reads it)
        ...Object.fromEntries(items.map((_, i) => [`items.${i}.rfqSentAt`, null])),
        ...Object.fromEntries(items.map((line, i) => [`items.${i}.review`, line.review])),
        ...atReview,
        awaitingRfqSend: pending.some(Boolean),
        rejectedOpen: 0,
        linesInReview: 0,
        updatedBy: userId,
      }, session, {
        label: mr.requisitionNo,
        filter: { mrStatus: { $in: REVIEWABLE_STATUSES }, approvedAt: null, [`reviewHistory.${version}`]: { $exists: false } },
        update: { $push: { reviewHistory: { action: 'approved', comment: comment.trim(), by: userId, at: approvedAt } } },
        error: raced,
      });
      // Job Card becomes 'stock_available' only when every item is actually in stock
      if (mr.jobCard && stockShortfalls.length === 0) {
        await outbox.enqueue('jobCard.mrApproved', { jobCardId: mr.jobCard._id || mr.jobCard, mrId: mr._id, requisitionNo: mr.requisitionNo, userId }, { session, createdBy: userId });
      }
      return doc;
    });

    logger.info('Material Requisition approved', {
      id: mr._id,
      requisitionNo: mr.requisitionNo,
      approvedBy: userId,
      shortItems: stockShortfalls.length,
    });

    return { mr: approved, stockShortfalls };
  }

  /**
   * Segregation of duties by role (user decision 2026-10-25): the person who asked for the material decides on it
   * only with the right materialRequisition_approveOwn ("Approve own MR"), besides materialRequisition_approve (the
   * route). Super Admin holds every right.
   * @param {{ rejecting?: boolean, action?: string }} options - action: what is refused, in the message
   */
  async assertNotSelfApproval(mrId, userId, { rejecting = false, action = 'approve or decide it' } = {}) {
    // Read raw (getById populates requestedBy, which is empty when the user record is gone)
    const raw = await MaterialRequisition.findById(mrId).select('requestedBy requisitionNo').lean();
    const requester = raw && raw.requestedBy;
    const missing = await missingOwnRight(userId, 'mr', !!requester && String(requester) === String(userId));
    if (!missing) return;
    const no = raw.requisitionNo || 'this MR';
    // Rejecting is deciding too (user decision 2026-10-24): the requester withdraws an MR by deleting or cancelling it
    throw ApiError.forbidden(rejecting
      ? `You requested ${no}: only a role with '${missing.label}' may reject it. To withdraw your own MR, delete it (or cancel it).`
      : `You requested ${no}: only a role with '${missing.label}' may ${action}. Ask another approver, or log in as one.`);
  }

  /**
   * Per-line review (SAP item-wise release / PeopleSoft line approval): the approver approves (in full or less),
   * rejects or holds each line; a rejection and a reduced approval need a reason, a hold is just the status.
   *  - Waiting for review: every line gets a decision. Any line approved: the MR is approved (its held lines wait,
   *    its rejected lines are never bought). Only holds: the MR stays in review (under_review). All rejected: the
   *    MR is rejected (back to the requester).
   *  - Approved MR: only its lines on hold are decided again (released: approved / rejected, or held longer).
   * @param {{ lines: Array<{ lineId, decision, approvedQty?, reason? }>, comment }} data
   * @returns {{ mr, outcome: 'approved' | 'held' | 'rejected' | 'released', counts, stockShortfalls }}
   */
  async reviewLines(id, userId, { lines = [], comment = '', reviewVersion = null } = {}) {
    const text = String(comment || '').trim();
    // The version decided on (how many review steps the MR had): the one the approver's page loaded (reviewVersion),
    // else the MR as it is when the decision arrives. Someone else's step in between (one approver holds while
    // another rejects) refuses this decision, naming them, instead of overwriting theirs
    const seen = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('reviewHistory').lean();
    if (!seen) throw ApiError.notFound('Material Requisition not found');
    const version = Number.isInteger(reviewVersion) && reviewVersion >= 0 ? reviewVersion : this.reviewVersionOf(seen);
    const raced = ApiError.badRequest('This MR has just been decided by someone else. Refresh to see its current status.');

    // One transaction under the MR's lock, the MR read inside it: the checks, the counters (awaiting send, in review,
    // rejected) and the Job Card event all come from the MR as it is now, and commit together
    const result = await withTransaction(async (session) => {
      const mr = await this.lockAndRead(id, session);
      if (this.reviewVersionOf(mr) !== version) throw await this.changedInMeantime(mr, version, raced, session);
      const firstDecision = !mr.approvedAt;
      if (firstDecision && !REVIEWABLE_STATUSES.includes(mr.mrStatus)) {
        throw ApiError.badRequest(`Cannot review MR in '${mr.mrStatus}' status. Only MRs waiting for review can be decided.`);
      }
      if (!firstDecision && ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is ${mr.mrStatus.replace(/_/g, ' ')}: held or resubmitted items are decided on an approved, open MR.`);
      }
      await this.assertNotSelfApproval(mr._id, userId, { action: 'decide its items' });

      const indexOf = new Map(mr.items.map((line, i) => [String(line._id), i]));
      const given = new Map();
      lines.forEach((l) => {
        const key = String(l.lineId);
        if (!indexOf.has(key)) throw ApiError.badRequest(`An item is no longer on ${mr.requisitionNo}. Reload the MR.`);
        if (given.has(key)) throw ApiError.badRequest(`"${mr.items[indexOf.get(key)].itemName}" was given two decisions.`);
        given.set(key, l);
      });
      if (!given.size) throw ApiError.badRequest('Give a decision for at least one item.');
      if (firstDecision) {
        const missing = mr.items.filter((line) => !given.has(String(line._id)));
        if (missing.length) throw ApiError.badRequest(`Decide every item: ${missing.map((l) => l.itemName).join(', ')} ${missing.length > 1 ? 'have' : 'has'} no decision.`);
        // No overall comment asked (user decision 2026-10-23): each item carries its own reason (cut / rejected)
      } else {
        // An approved MR: only items on hold, or resubmitted after a rejection, are decided again; every resubmitted
        // item in one go (the requester sent them back together)
        const notOpen = [...given.keys()].filter((key) => !lineReview.isBlocked(mr.items[indexOf.get(key)]));
        if (notOpen.length) throw ApiError.badRequest(`On an approved MR only items on hold or resubmitted are decided again: ${notOpen.map((key) => mr.items[indexOf.get(key)].itemName).join(', ')} ${notOpen.length > 1 ? 'are' : 'is'} neither. To change a decision taken, use Edit decisions.`);
        const pendingLeft = mr.items.filter((line) => lineReview.isPendingReview(line) && !given.has(String(line._id)));
        if (pendingLeft.length) throw ApiError.badRequest(`Decide every resubmitted item: ${pendingLeft.map((l) => l.itemName).join(', ')} ${pendingLeft.length > 1 ? 'have' : 'has'} no decision.`);
      }
      const reReview = !firstDecision && [...given.keys()].some((key) => lineReview.isPendingReview(mr.items[indexOf.get(key)]));

      const at = new Date();
      const set = {};
      const filter = {};
      const after = mr.items.map((line) => ({ ...line }));
      const notes = { cut: [], hold: [], rejected: [] };
      const approvedNow = [];
      given.forEach((l, key) => {
        const i = indexOf.get(key);
        const line = mr.items[i];
        // Compared at 6 decimals on both sides (quantities are kept to 6 decimals)
        const asked = round6(line.quantity);
        const reason = String(l.reason || '').trim();
        // askedQty: the quantity decided on, kept with the decision (a substitute accepted later lowers the line, not this)
        const review = { decision: l.decision, by: userId, at, askedQty: asked };
        if (!lineReview.DECISIONS.includes(l.decision)) throw ApiError.badRequest(`"${line.itemName}": choose Approve, Hold or Reject.`);
        // What was already issued on the line stays issued: it cannot be rejected, or approved for less than that
        const issued = Number(line.issuedQty) || 0;
        if (issued > 0 && l.decision === 'rejected') throw ApiError.badRequest(`"${line.itemName}": ${issued} ${line.unit} were already issued, so it cannot be rejected. Approve at least ${issued} (return the material first to go lower).`);
        if (issued > 0 && l.decision === 'approved' && l.approvedQty !== undefined && l.approvedQty !== null && l.approvedQty !== '' && Number(l.approvedQty) < issued - 1e-9) {
          throw ApiError.badRequest(`"${line.itemName}": ${issued} ${line.unit} were already issued; approve at least that.`);
        }
        if (l.decision === 'approved') {
          // Approved: bought only once sent for RFQ from Inventory > Review (per line; a line stock covers: below)
          set[`items.${i}.rfqSendPending`] = true;
          after[i].rfqSendPending = true;
          approvedNow.push(i);
          if (l.approvedQty !== undefined && l.approvedQty !== null && l.approvedQty !== '') {
            const qty = round6(l.approvedQty);
            if (!(qty > 0)) throw ApiError.badRequest(`"${line.itemName}": approve more than 0, or reject the item.`);
            if (qty > asked + 1e-9) throw ApiError.badRequest(`"${line.itemName}": ${qty} is more than the ${asked} ${line.unit} asked.`);
            if (qty < asked - 1e-9) {
              if (reason.length < 5) throw ApiError.badRequest(`"${line.itemName}": give the reason for approving less than asked (at least 5 characters).`);
              review.approvedQty = qty;
              notes.cut.push(`${line.itemName} ${qty} of ${asked} ${line.unit} (${reason})`);
            }
          }
        } else if (l.decision === 'rejected') {
          if (reason.length < 5) throw ApiError.badRequest(`"${line.itemName}": give the reason for rejecting it (at least 5 characters).`);
          notes.rejected.push(`${line.itemName} (${reason})`);
        } else {
          // Hold: just the status
          notes.hold.push(line.itemName);
        }
        if (reason) review.reason = reason;
        set[`items.${i}.review`] = review;
        // Decided again: a Send for RFQ of an earlier decision no longer counts (it waits for its own, or stock covers it)
        set[`items.${i}.rfqSentAt`] = null;
        after[i].rfqSentAt = null;
        // Traceability (rejectionLog): a rejection, or the new decision on a line that had been rejected and resubmitted
        if (l.decision === 'rejected' || lineReview.isPendingReview(line)) {
          set[`items.${i}.rejectionLog`] = [...lineReview.rejectionTrail(line), {
            event: l.decision, at, by: userId, ...(reason ? { reason } : {}), ...(review.approvedQty !== undefined ? { approvedQty: review.approvedQty } : {}),
          }];
        }
        // Each line is written at its position only while that position still holds the same line, as it was read
        filter[`items.${i}._id`] = line._id;
        filter[`items.${i}.review.decision`] = lineReview.decisionOf(line);
        after[i].review = review;
      });

      // An approved Job Card line starts (or keeps) its stock reservation: decided under the items' locks, the lock
      // every stock outflow takes, and the stock figures below are read under them
      if (approvedNow.length) await this.lockReservedItems(mr, session);
      // The stock and the quantity to buy as the approver saw them now (kept with the decision)
      const atReview = await this.stockAtReviewOf(mr, after, [...given.keys()].map((key) => indexOf.get(key)), at);
      Object.assign(set, atReview);
      // A line approved now that stock covers has nothing to buy: it does not wait for a Send for RFQ
      approvedNow.forEach((i) => {
        if (Number(atReview[`items.${i}.stockAtReview`]?.toRfq) <= 0) {
          set[`items.${i}.rfqSendPending`] = false;
          after[i].rfqSendPending = false;
        }
      });
      const counts = lineReview.countsOf(after);
      const summary = [
        notes.cut.length && `Approved for less: ${notes.cut.join('; ')}`,
        notes.hold.length && `On hold: ${notes.hold.join('; ')}`,
        notes.rejected.length && `Rejected: ${notes.rejected.join('; ')}`,
      ].filter(Boolean).join('. ');
      const historyComment = [text, summary].filter(Boolean).join(' · ') || undefined;
      const label = mr.requisitionNo;
      const jobCardId = mr.jobCard ? idOf(mr.jobCard) : null;

      // Approved MR, every item now rejected (e.g. the only item, sent back by the buyer, rejected) and nothing bought or
      // issued: the approval is withdrawn and the MR goes back to the requester as a first-review rejection does
      // (Rejected, Edit → Submit for approval). Its only 1 -> 0 move, as an approved PO never sent goes back to draft
      if (!firstDecision && !counts.approved && !counts.hold && !counts.pending) {
        const docs = await this.buyingDocsOf(mr, mr.items.map((line, i) => i), session);
        const bought = [...docs.values()].some((list) => list.length) || mr.items.some((line) => (Number(line.poQty) || 0) > 0);
        if (!bought) {
          const rejected = await MaterialRequisition.findOneAndUpdate(
            { _id: mr._id, status: { $ne: STATUS.DELETED }, approvedAt: { $ne: null }, mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] }, ...filter },
            {
              $set: {
                ...set, ...lineReview.lineFlags(after, { approved: false }), mrStatus: MR_STATUS.REJECTED, docstatus: DOCSTATUS.DRAFT,
                approvedBy: null, approvedAt: null, rejectedBy: userId, rejectedAt: at, rejectionReason: [text, summary].filter(Boolean).join(' · '), updatedBy: userId,
              },
              $push: { reviewHistory: { action: 'rejected', comment: historyComment, by: userId, at } },
            },
            { new: true, session }
          );
          if (!rejected) throw raced;
          logger.info('MR rejected after approval (every item rejected, nothing bought)', { id: mr._id, requisitionNo: label, userId });
          return { mr: rejected, outcome: 'rejected', counts, stockShortfalls: [] };
        }
      }
      // Approved MR: held lines released (or held longer); the status follows (a rejected line waits for the requester)
      if (!firstDecision) {
        const updated = await MaterialRequisition.findOneAndUpdate(
          { _id: mr._id, status: { $ne: STATUS.DELETED }, approvedAt: { $ne: null }, mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] }, ...filter },
          // An item approved now waits for its own Send for RFQ (the lines sent before stay on the RFQ list)
          { $set: { ...set, ...lineReview.lineFlags(after), updatedBy: userId }, $push: { reviewHistory: { action: reReview ? 'lines_reviewed' : 'hold_released', comment: historyComment, by: userId, at } } },
          { new: true, session }
        );
        if (!updated) throw raced;
        await require('./purchaseOrder.service').recomputeMrPoQty(mr._id, session);
        // The last held line decided: the Job Card is ready if everything left is in stock (as at approval); the
        // event commits with the decision
        if (jobCardId && !counts.hold && !(await this.checkStockAvailability(after, mr._id)).length) {
          await outbox.enqueue('jobCard.mrApproved', { jobCardId, mrId: mr._id, requisitionNo: label, userId }, { session, createdBy: userId });
        }
        logger.info('MR held items decided', { id: mr._id, requisitionNo: label, userId, counts });
        return { outcome: 'released', counts, stockShortfalls: [] };
      }

      const reviewFilter = { mrStatus: { $in: REVIEWABLE_STATUSES }, approvedAt: null, ...filter };
      // Nothing approved, something held: the MR stays in review until the held lines are released
      if (!counts.approved && counts.hold) {
        const held = await transitionDocstatus(MaterialRequisition, mr._id, DOCSTATUS.DRAFT, DOCSTATUS.DRAFT, {
          ...set, ...lineReview.lineFlags(after, { approved: false }), mrStatus: MR_STATUS.UNDER_REVIEW, reviewedBy: userId, reviewStartedAt: mr.reviewStartedAt || at, updatedBy: userId,
        }, session, { label, filter: reviewFilter, update: { $push: { reviewHistory: { action: 'held', comment: historyComment, by: userId, at } } }, error: raced });
        logger.info('MR items held', { id: mr._id, requisitionNo: label, userId, counts });
        return { mr: held, outcome: 'held', counts, stockShortfalls: [] };
      }
      // Everything rejected: the MR goes back to the requester, as a whole rejection does
      if (!counts.approved) {
        const rejected = await transitionDocstatus(MaterialRequisition, mr._id, DOCSTATUS.DRAFT, DOCSTATUS.DRAFT, {
          ...set, ...lineReview.lineFlags(after, { approved: false }), mrStatus: MR_STATUS.REJECTED, rejectedBy: userId, rejectedAt: at, rejectionReason: [text, summary].filter(Boolean).join(' · '), updatedBy: userId,
        }, session, { label, filter: reviewFilter, update: { $push: { reviewHistory: { action: 'rejected', comment: historyComment, by: userId, at } } }, error: raced });
        logger.info('MR rejected line by line', { id: mr._id, requisitionNo: label, userId });
        return { mr: rejected, outcome: 'rejected', counts, stockShortfalls: [] };
      }
      // Something approved: the MR is approved; held lines wait, rejected ones are never bought
      const stockShortfalls = await this.checkStockAvailability(after, mr._id);
      const approved = await transitionDocstatus(MaterialRequisition, mr._id, DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED, {
        ...set, ...lineReview.lineFlags(after), mrStatus: MR_STATUS.APPROVED, approvedBy: userId, approvedAt: at, approvalComment: text, updatedBy: userId,
      }, session, { label, filter: reviewFilter, update: { $push: { reviewHistory: { action: 'approved', comment: historyComment, by: userId, at } } }, error: raced });
      if (jobCardId && stockShortfalls.length === 0 && !counts.hold) {
        await outbox.enqueue('jobCard.mrApproved', { jobCardId, mrId: mr._id, requisitionNo: label, userId }, { session, createdBy: userId });
      }
      logger.info('MR approved line by line', { id: mr._id, requisitionNo: label, userId, counts, shortItems: stockShortfalls.length });
      return { mr: approved, outcome: 'approved', counts, stockShortfalls };
    });
    // A line approved again / released on an older (approved) MR may take stock a newer MR's covered line counted on;
    // a first approval is the newest, served last, so it takes nobody's stock
    if (result.outcome === 'released') await this.reflagUncoveredLines(await this.linesOf(id), userId);
    return result.mr ? result : { ...result, mr: await this.getById(id) };
  }

  /** The lines of an MR as saved (item keys for reflagUncoveredLines) */
  async linesOf(id) {
    const doc = await MaterialRequisition.findById(id).select('items.itemType items.item items.itemName').lean();
    return doc?.items || [];
  }

  /**
   * Why a line's decision cannot be changed now (Edit decisions): an open RFQ / a PO not cancelled holds it, some of it
   * was issued, or it was sent for RFQ (waiting to buy: user decision 2026-10-25, it is taken back with Undo send or
   * the buyer's Send back, never by a decision change). One text for the page (greyed buttons) and the refusal.
   * @param {Object} line - the MR line
   * @param {string[]} docs - from buyingDocsOf (document numbers, 'a material issue')
   * @returns {string} e.g. "In RFQ-2026-0012: cancel it first", '' when it can be changed
   */
  decisionLockOf(line, docs = []) {
    const unique = [...new Set(docs)];
    const buying = unique.filter((d) => d !== 'a material issue');
    const parts = [];
    if (buying.length) parts.push(`In ${buying.join(', ')}: cancel ${buying.length > 1 ? 'them' : 'it'} first`);
    if (unique.length > buying.length) parts.push('Already issued: return the material first');
    if (!parts.length && this.isSentForRfq(line)) parts.push(SENT_LOCK);
    return parts.join('; ');
  }

  /** Approved and sent for RFQ (not waiting for its Send, not covered by stock at its review; lines approved before
   *  Send for RFQ existed have no flag and count as sent) */
  isSentForRfq(line) {
    return (lineReview.decisionOf(line) || 'approved') === 'approved' && !lineReview.isSendPending(line) && !coveredAtReview(line);
  }

  /**
   * What Edit decisions may change on an approved MR (Inventory › Review): per line the lock (an RFQ / PO / issue
   * holds it) and, for the whole MR, the requester rule (same as approve: the own right "Approve own MR")
   * @returns {Promise<{ open: boolean, selfLocked: string, lines: Array<{ lineId, locked: string }> }>}
   */
  async decisionLocks(id, userId) {
    const mr = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } })
      .select('requisitionNo mrStatus approvedAt items').lean();
    if (!mr) throw ApiError.notFound('Material Requisition not found');
    const open = !!mr.approvedAt && [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus);
    let selfLocked = '';
    try {
      await this.assertNotSelfApproval(mr._id, userId);
    } catch (e) {
      if (e?.statusCode !== 403) throw e;
      selfLocked = `You raised this MR: only a role with '${OWN_RIGHTS.mr.label}' may decide it`;
    }
    const docs = open ? await this.buyingDocsOf(mr, (mr.items || []).map((_, i) => i)) : new Map();
    return {
      open,
      selfLocked,
      lines: (mr.items || []).map((line, i) => ({ lineId: String(line._id), locked: open ? this.decisionLockOf(line, docs.get(i) || []) : '' })),
    };
  }

  /**
   * Edit decisions (Inventory › Review, an approved and open MR; user decision 2026-10-25): the approver changes the
   * decision of any line no RFQ / PO / issue holds: approved ↔ approved less ↔ on hold ↔ rejected, and decides held and
   * resubmitted lines as a release does. Only the lines sent that changed are written (unchanged ones are skipped).
   *  - A changed line needs a reason for hold / reject / approve less (a resubmitted line put on hold: none, as today)
   *  - A line sent for RFQ (waiting to buy) is locked as well: Undo send first, or the buyer sends it back
   *  - Approved again: waits for its own Send for RFQ (or nothing to buy when stock covers it), as a released hold
   *  - A rejected line approved again: its rejection trail (rejectionLog) gets the new decision
   *  - Each changed line gets its history entry ("<item> from Approved to On hold: <reason>") and its figures
   *    (stockAtReview) saved at this moment; every item rejected and nothing bought: the MR goes back to the requester
   * One transaction under the MR's lock (rfqLock, which RFQ / PO creation take too), the MR read inside it; the page's
   * review version is checked, so a second approver editing at the same moment is refused ("reload").
   * @param {{ lines: Array<{ lineId, decision, approvedQty?, reason? }>, reviewVersion?: number }} data
   * @returns {Promise<{ mr, outcome: 'changed' | 'rejected', counts, changed: number }>}
   */
  async editDecisions(id, userId, { lines = [], reviewVersion = null } = {}) {
    const seen = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).select('reviewHistory').lean();
    if (!seen) throw ApiError.notFound('Material Requisition not found');
    const version = Number.isInteger(reviewVersion) && reviewVersion >= 0 ? reviewVersion : this.reviewVersionOf(seen);
    const raced = ApiError.badRequest('This MR was changed in the meantime by someone else. Reload it, then change the decisions again.');
    const WORD = { approved: 'Approved', hold: 'On hold', rejected: 'Rejected' };
    const wordOf = (review, line) => {
      const decision = review?.decision || 'approved';
      if (decision === 'pending') return review.sentBack ? 'Sent back by the buyer' : 'Resubmitted';
      if (decision === 'approved' && review?.approvedQty !== undefined && review?.approvedQty !== null
        && Number(review.approvedQty) < lineReview.askedAtDecision(line) - 1e-9) {
        return `Approved ${Number(review.approvedQty).toLocaleString('en-IN')} of ${lineReview.askedAtDecision(line).toLocaleString('en-IN')}${line.unit ? ` ${line.unit}` : ''}`;
      }
      return WORD[decision] || decision;
    };

    const result = await withTransaction(async (session) => {
      const mr = await this.lockAndRead(id, session);
      if (this.reviewVersionOf(mr) !== version) throw await this.changedInMeantime(mr, version, raced, session);
      if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(!mr.approvedAt && REVIEWABLE_STATUSES.includes(mr.mrStatus)
          ? `${mr.requisitionNo} is waiting for its first review: decide every item (Submit decision).`
          : `${mr.requisitionNo} is ${String(mr.mrStatus).replace(/_/g, ' ')}: decisions are changed on an approved, open MR.`);
      }
      await this.assertNotSelfApproval(mr._id, userId, { action: 'change its decisions' });

      const indexOf = new Map(mr.items.map((line, i) => [String(line._id), i]));
      const given = new Map();
      (lines || []).forEach((l) => {
        const key = String(l.lineId);
        if (!indexOf.has(key)) throw ApiError.badRequest(`An item is no longer on ${mr.requisitionNo}. Reload the MR.`);
        if (given.has(key)) throw ApiError.badRequest(`"${mr.items[indexOf.get(key)].itemName}" was given two decisions.`);
        given.set(key, l);
      });

      const at = new Date();
      const changes = [];
      given.forEach((l, key) => {
        const i = indexOf.get(key);
        const line = mr.items[i];
        if (!lineReview.DECISIONS.includes(l.decision)) throw ApiError.badRequest(`"${line.itemName}": choose Approve, Hold or Reject.`);
        // Lines approved before line review have no decision: approved
        const from = lineReview.decisionOf(line) || 'approved';
        const pending = from === 'pending';
        // Compared at 6 decimals on both sides (quantities are kept to 6 decimals)
        const asked = round6(line.quantity);
        const reason = String(l.reason || '').trim();
        let qty = null;
        if (l.decision === 'approved' && l.approvedQty !== undefined && l.approvedQty !== null && l.approvedQty !== '') {
          qty = round6(l.approvedQty);
          if (!(qty > 0)) throw ApiError.badRequest(`"${line.itemName}": approve more than 0, or reject the item.`);
          if (qty > asked + 1e-9) throw ApiError.badRequest(`"${line.itemName}": ${qty} is more than the ${asked} ${line.unit} asked.`);
        }
        const approvedNow = l.decision === 'approved' ? (qty ?? asked) : null;
        // Unchanged: the same decision (approved: for the same quantity it counts for now); nothing is written
        if (!pending && l.decision === from && (from !== 'approved' || Math.abs(approvedNow - round6(lineReview.allowedQty(line))) < 1e-9)) return;
        const cut = l.decision === 'approved' && approvedNow < asked - 1e-9;
        if (l.decision === 'rejected' && reason.length < 5) throw ApiError.badRequest(`"${line.itemName}": give the reason for rejecting it (at least 5 characters).`);
        if (cut && reason.length < 5) throw ApiError.badRequest(`"${line.itemName}": give the reason for approving less than asked (at least 5 characters).`);
        // A decided line put on hold says why (a resubmitted line held: just the status, as at the first review)
        if (l.decision === 'hold' && !pending && reason.length < 5) throw ApiError.badRequest(`"${line.itemName}": give the reason for putting it on hold (at least 5 characters).`);
        const review = { decision: l.decision, by: userId, at, askedQty: asked };
        if (cut) review.approvedQty = approvedNow;
        if (reason) review.reason = reason;
        changes.push({ i, line, from, to: l.decision, pending, reason, review });
      });
      if (!changes.length) throw ApiError.badRequest('Nothing changed: change a decision first.');
      // Resubmitted / sent-back lines are decided together (the requester sent them back together), as a release does
      if (changes.some((c) => c.pending)) {
        const left = mr.items.filter((line) => lineReview.isPendingReview(line) && !given.has(String(line._id)));
        if (left.length) throw ApiError.badRequest(`Decide every resubmitted item: ${left.map((l) => l.itemName).join(', ')} ${left.length > 1 ? 'have' : 'has'} no decision.`);
      }
      // Locked: a line an RFQ / PO / issue holds, or sent for RFQ, keeps its decision (read in the transaction, after
      // the lock RFQ and PO creation take: one made at the same moment is either seen here or refused there)
      const docs = await this.buyingDocsOf(mr, changes.map((c) => c.i), session);
      const busy = changes.map((c) => ({ c, why: this.decisionLockOf(c.line, docs.get(c.i) || []) })).filter((x) => x.why);
      if (busy.length) {
        throw ApiError.badRequest(`${busy.map(({ c, why }) => `"${c.line.itemName}": ${why}`).join('; ')}, then change its decision.`);
      }

      const set = { updatedBy: userId };
      const filter = { _id: mr._id, status: { $ne: STATUS.DELETED }, approvedAt: { $ne: null }, mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] } };
      const after = mr.items.map((line) => ({ ...line }));
      changes.forEach((c) => {
        const { i, line, review } = c;
        set[`items.${i}.review`] = review;
        // Approved: waits for its own Send for RFQ (below: not when stock covers it); held / rejected: nothing to send.
        // An earlier Send for RFQ no longer counts (rfqSentAt: lineReview.coveredAtReview, the decision lock)
        set[`items.${i}.rfqSendPending`] = c.to === 'approved';
        set[`items.${i}.rfqSentAt`] = null;
        // The rejection trail: a rejection, a rejected line decided again, a resubmitted line decided
        if (c.to === 'rejected' || c.from === 'rejected' || c.pending) {
          set[`items.${i}.rejectionLog`] = [...lineReview.rejectionTrail(line), {
            event: c.to, at, by: userId, ...(c.reason ? { reason: c.reason } : {}), ...(review.approvedQty !== undefined ? { approvedQty: review.approvedQty } : {}),
          }];
        }
        filter[`items.${i}._id`] = line._id;
        filter[`items.${i}.review.decision`] = lineReview.decisionOf(line);
        filter[`items.${i}.rfqSendPending`] = line.rfqSendPending === true ? true : { $ne: true };
        after[i] = { ...after[i], review, rfqSendPending: c.to === 'approved', rfqSentAt: null };
      });
      // A Job Card line's reservation follows its decision: decided under the items' locks (every stock outflow takes
      // them), and the figures below are read under them
      await this.lockReservedItems(mr, session);
      // A rejected Job Card paper line approved / held again counts against the Job Card's paper again
      if (mr.jobCard && changes.some((c) => c.from === 'rejected' && c.to !== 'rejected')) {
        await this.assertPaperWithinJobCard(idOf(mr.jobCard), after, { excludeIds: [mr._id], exempt: this.isExtraOnPurpose(mr), session });
      }
      // The stock and the quantity to buy as the approver saw them at this change (point-in-time rule)
      const atReview = await this.stockAtReviewOf(mr, after, changes.map((c) => c.i), at);
      Object.assign(set, atReview);
      changes.filter((c) => c.to === 'approved').forEach((c) => {
        if (Number(atReview[`items.${c.i}.stockAtReview`]?.toRfq) <= 0) {
          set[`items.${c.i}.rfqSendPending`] = false;
          after[c.i].rfqSendPending = false;
        }
      });
      // One history entry per changed line: "<item> from Approved to On hold: <reason>"
      const entries = changes.map((c) => ({
        action: 'decision_changed',
        comment: `${c.line.itemName} from ${wordOf(c.line.review, c.line)} to ${wordOf(c.review, after[c.i])}${c.reason ? `: ${c.reason}` : ''}`,
        by: userId,
        at,
      }));
      const counts = lineReview.countsOf(after);
      const label = mr.requisitionNo;
      const jobCardId = mr.jobCard ? idOf(mr.jobCard) : null;

      // Every item now rejected and nothing bought or issued: the approval is withdrawn and the MR goes back to the
      // requester, as a review that rejects every item does (reviewLines)
      if (!counts.approved && !counts.hold && !counts.pending) {
        const all = await this.buyingDocsOf(mr, mr.items.map((line, i) => i), session);
        const bought = [...all.values()].some((list) => list.length) || mr.items.some((line) => (Number(line.poQty) || 0) > 0);
        if (!bought) {
          const summary = changes.map((c) => `${c.line.itemName} (${c.reason})`).join('; ');
          const rejected = await MaterialRequisition.findOneAndUpdate(filter, {
            $set: {
              ...set, ...lineReview.lineFlags(after, { approved: false }), mrStatus: MR_STATUS.REJECTED, docstatus: DOCSTATUS.DRAFT,
              approvedBy: null, approvedAt: null, rejectedBy: userId, rejectedAt: at, rejectionReason: `Rejected: ${summary}`,
            },
            $push: { reviewHistory: { $each: [...entries, { action: 'rejected', comment: `Every item rejected: ${summary}`, by: userId, at }] } },
          }, { new: true, session });
          if (!rejected) throw raced;
          logger.info('MR rejected by edited decisions (every item rejected, nothing bought)', { id: mr._id, requisitionNo: label, userId });
          return { mr: rejected, outcome: 'rejected', counts, changed: changes.length };
        }
      }
      const updated = await MaterialRequisition.findOneAndUpdate(filter, {
        $set: { ...set, ...lineReview.lineFlags(after) },
        $push: { reviewHistory: { $each: entries } },
      }, { new: true, session });
      if (!updated) throw raced;
      // Ordered / issued counters and the MR's status follow (e.g. the last open line rejected)
      await require('./purchaseOrder.service').recomputeMrPoQty(mr._id, session);
      // Nothing on hold any more and something approved now: the Job Card is ready if everything left is in stock
      const before = lineReview.countsOf(mr.items);
      if (jobCardId && !counts.hold && (before.hold > 0 || changes.some((c) => c.to === 'approved'))
        && !(await this.checkStockAvailability(after, mr._id)).length) {
        await outbox.enqueue('jobCard.mrApproved', { jobCardId, mrId: mr._id, requisitionNo: label, userId }, { session, createdBy: userId });
      }
      logger.info('MR decisions edited', { id: mr._id, requisitionNo: label, userId, changed: changes.length, counts });
      return { outcome: 'changed', counts, changed: changes.length };
    });
    // A decision raised on this (older) MR may take stock a newer MR's covered line counted on
    await this.reflagUncoveredLines(await this.linesOf(id), userId);
    return { ...result, mr: await this.getById(id) };
  }

  /**
   * Lines stock covered when they were approved (so they never waited for a Send for RFQ) whose stock went to an
   * older MR since (its reservation grew: a decision edited back up, a rejected line approved again, a closed MR
   * re-opened): they need buying now, so they go back to "Not sent" (rfqSendPending) and wait for the approver's
   * Send for RFQ on Review step 3, never straight to the RFQ list. Called after the step that took the stock has
   * committed (the plan reads committed stock and reservations); the RFQ plan also derives it (sendAgain), so a line
   * is never bought without a Send even before this runs.
   * @param {Array} lines - the lines whose reservation may have grown (their items are the ones looked at)
   * @param {string} userId - who took the step (the history entry on the MR that changed)
   */
  async reflagUncoveredLines(lines, userId) {
    try {
      const keys = new Set((lines || []).map((l) => stockReservation.keyOf(l)).filter(Boolean));
      if (!keys.size) return;
      const candidates = await MaterialRequisition.find({
        status: { $ne: STATUS.DELETED }, ...APPROVED_OPEN, jobCard: { $ne: null },
        items: { $elemMatch: { 'stockAtReview.toRfq': { $lte: 0 }, rfqSendPending: { $ne: true }, rfqSentAt: null } },
      }).lean();
      const touched = candidates.filter((mr) => (mr.items || []).some((l) => coveredAtReview(l) && keys.has(stockReservation.keyOf(l))));
      if (!touched.length) return;
      const plans = await this.getRfqPlans(touched);
      for (const mr of touched) {
        const indexes = (plans.get(String(mr._id))?.items || [])
          .filter((p) => p.sendAgain && keys.has(stockReservation.keyOf(mr.items[p.index]))).map((p) => p.index);
        if (!indexes.length) continue;
        // eslint-disable-next-line no-await-in-loop
        await withTransaction(async (session) => {
          const fresh = await this.lockAndRead(mr._id, session);
          if (!fresh.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(fresh.mrStatus)) return;
          const at = new Date();
          const set = {};
          const filter = { _id: fresh._id, status: { $ne: STATUS.DELETED } };
          const after = fresh.items.map((line) => ({ ...line }));
          const names = [];
          indexes.forEach((i) => {
            const line = fresh.items[i];
            if (!line || String(line._id) !== String(mr.items[i]._id) || !coveredAtReview(line)) return;
            set[`items.${i}.rfqSendPending`] = true;
            filter[`items.${i}._id`] = line._id;
            filter[`items.${i}.rfqSendPending`] = { $ne: true };
            after[i].rfqSendPending = true;
            names.push(line.itemName);
          });
          if (!names.length) return;
          Object.assign(set, lineReview.lineFlags(after));
          await MaterialRequisition.updateOne(filter, {
            $set: set,
            $push: { reviewHistory: { action: 'send_needed_again', comment: `Needs buying now (the stock that covered it at approval went to an older MR): ${names.join(', ')}. Waiting for Send for RFQ.`, by: userId, at } },
          }, { session });
        });
        logger.info('MR lines back to "Not sent" (stock went to an older MR)', { id: mr._id, requisitionNo: mr.requisitionNo, lines: indexes.length, userId });
      }
    } catch (error) {
      // The plan derives it anyway (sendAgain: toRfq 0); this only keeps the stored flag and Review step 3 in step
      logger.warn('Re-flagging lines that need a Send for RFQ failed', { error: error.message });
    }
  }

  /**
   * The figures an approver decides on, per line (saved with the decision, user decision 2026-10-23): stock usable
   * by this MR now and what has to be bought (approved quantity less issued less that stock; an advance purchase
   * buys its full quantity). Later stock, RFQs or POs do not change them.
   * @param {Object} mr - the MR (plain or document)
   * @param {Array} after - its lines with the new decisions
   * @param {Array<number>} indexes - the lines decided now
   * The item's projected stock without this MR (2026-10-26) is frozen with them: projected (line unit) and its
   * breakdown (projection, stock unit), shown "at review" in Inventory › Review after the decision.
   * @returns {Promise<Object>} { 'items.<i>.stockAtReview': { available, toRfq, at, projected, projection } }
   */
  async stockAtReviewOf(mr, after, indexes, at = new Date()) {
    const plan = await this.getRfqPlan(mr.toObject ? mr.toObject() : mr, { withProjected: true });
    const advance = !!plan?.summary?.isAdvancePurchase;
    const { figuresOf } = require('./projectedStock.service');
    const out = {};
    indexes.forEach((i) => {
      const available = Math.max(0, Number(plan?.items?.[i]?.availableStock) || 0);
      const allowed = lineReview.allowedQty(after[i]) - (Number(after[i].issuedQty) || 0);
      const toRfq = advance ? Math.max(0, allowed) : Math.max(0, allowed - available);
      const p = plan?.items?.[i]?.projected;
      out[`items.${i}.stockAtReview`] = {
        available: Math.round(available * 1e6) / 1e6,
        toRfq: Math.round(toRfq * 1e6) / 1e6,
        at,
        ...(p ? { projected: p.inLineUnit, projection: { unit: p.unit, ...figuresOf(p) } } : {}),
      };
    });
    return out;
  }

  /**
   * Send for RFQ (Inventory > Review, step 3; user decision 2026-10-22, per line 2026-10-23 as SAP releases items):
   * the approved lines not sent yet go to the RFQ list ("Waiting for RFQ"); lines sent before stay there. Refused
   * when no line waits to be sent, or when none of them needs buying (in stock, in an RFQ or ordered).
   * @param {Object} [options] - lineIds: send only these lines (Review step 3: a Send for RFQ button on each line)
   * @returns {Promise<Object>} the MR
   */
  async sendForRfq(id, userId, { lineIds = null } = {}) {
    const only = Array.isArray(lineIds) && lineIds.length ? new Set(lineIds.map(String)) : null;
    // One transaction under the MR's lock, the MR read inside it: two lines sent at the same moment run one after the
    // other, and the MR's "waiting for Send for RFQ" comes from its lines as they are after both
    const sent = await withTransaction(async (session) => {
      const mr = await this.lockAndRead(id, session);
      if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is not approved, so it cannot be sent for RFQ.`);
      }
      if (only) {
        const unknown = [...only].filter((lid) => !(mr.items || []).some((l) => String(l._id) === lid));
        if (unknown.length) throw ApiError.badRequest(`An item is no longer on ${mr.requisitionNo}. Reload the MR.`);
      }
      const chosen = (mr.items || []).filter((l) => !only || only.has(String(l._id)));
      const plan = await this.getRfqPlan(mr);
      // Waiting for the Send: approved and not sent yet, or stock covered it at approval and it needs buying now
      const again = (i) => !!plan?.items?.[i]?.sendAgain;
      const waiting = (mr.items || []).map((line, i) => ((lineReview.isSendPending(line) || again(i)) && (!only || only.has(String(line._id))) ? i : -1)).filter((i) => i !== -1);
      if (!waiting.length) {
        // Approved when stock covered it: never waited for a send
        const covered = chosen.filter(coveredAtReview);
        if (covered.length && covered.length === chosen.filter((l) => !lineReview.isBlocked(l) && lineReview.decisionOf(l) !== 'rejected').length) {
          throw ApiError.badRequest(only
            ? `Nothing to buy for ${covered.map((l) => l.itemName).join(', ')}: stock covered ${covered.length > 1 ? 'them' : 'it'} when approved, so ${covered.length > 1 ? 'they do' : 'it does'} not go to the RFQ list.`
            : `${mr.requisitionNo} has nothing to buy: everything approved is in stock, in an RFQ or ordered.`);
        }
        throw ApiError.badRequest(only
          ? `${chosen.map((l) => l.itemName).join(', ')} ${only.size > 1 ? 'were' : 'was'} already sent for RFQ (or ${only.size > 1 ? 'are' : 'is'} not approved).`
          : `${mr.requisitionNo} was already sent for RFQ: no approved item is waiting to be sent.`);
      }
      const toBuy = waiting.filter((i) => (Number(plan?.items?.[i]?.toBuy) || 0) > 0);
      if (!toBuy.length) {
        throw ApiError.badRequest(only
          ? `Nothing to buy for ${waiting.map((i) => mr.items[i].itemName).join(', ')}: in stock, in an RFQ or ordered.`
          : `${mr.requisitionNo} has nothing to buy: everything approved is in stock, in an RFQ or ordered.`);
      }
      const at = new Date();
      const set = { updatedBy: userId };
      const filter = { _id: mr._id, status: { $ne: STATUS.DELETED } };
      const after = mr.items.map((line) => ({ ...line }));
      waiting.forEach((i) => {
        set[`items.${i}.rfqSendPending`] = false;
        set[`items.${i}.rfqSentAt`] = at;
        filter[`items.${i}._id`] = mr.items[i]._id;
        filter[`items.${i}.rfqSendPending`] = lineReview.isSendPending(mr.items[i]) ? true : { $ne: true };
        if (!lineReview.isSendPending(mr.items[i])) filter[`items.${i}.rfqSentAt`] = null;
        after[i].rfqSendPending = false;
      });
      Object.assign(set, lineReview.lineFlags(after), { sentForRfqAt: at, sentForRfqBy: userId });
      const names = toBuy.map((i) => mr.items[i].itemName);
      const updated = await MaterialRequisition.findOneAndUpdate(
        filter,
        { $set: set, $push: { reviewHistory: { action: 'sent_for_rfq', comment: `Sent for RFQ: ${names.join(', ')}`, by: userId, at } } },
        { new: true, session }
      );
      if (!updated) throw ApiError.badRequest(`${mr.requisitionNo} was just sent for RFQ by someone else.`);
      return { mr, lines: waiting.length };
    });
    logger.info('MR sent for RFQ', { id: sent.mr._id, requisitionNo: sent.mr.requisitionNo, lines: sent.lines, userId });
    return this.getById(id);
  }

  /**
   * The open RFQs / POs that hold a line of an MR (the backward rule: a line goes back only when nothing later
   * exists; the refusal names what to cancel first)
   * @returns {Promise<Map<number, string[]>>} line index → document numbers
   */
  async buyingDocsOf(mr, indexes, session = null) {
    const out = new Map(indexes.map((i) => [i, []]));
    // The MR shares of each RFQ / PO line (mrLinks: one MR, or several MRs through `sources`)
    const match = (doc, line, i) => (doc.items || []).some((it) => mrLinks.sharesOfLine(doc, it, it.quantity)
      .some((sh) => sh.mrId === String(mr._id) && ((sh.mrItemId && String(sh.mrItemId) === String(line._id)) || Number(sh.mrItemIndex) === i)));
    const [rfqs, pos] = await Promise.all([
      VendorRFQ.find({ ...ACTIVE_RFQ, ...mrLinks.ofMr(mr._id) }).select('rfqNumber materialRequisition items').session(session).lean(),
      PurchaseOrder.find({ ...mrLinks.ofMr(mr._id), status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' } }).select('poNumber materialRequisition items').session(session).lean(),
    ]);
    indexes.forEach((i) => {
      const line = mr.items[i];
      rfqs.filter((r) => match(r, line, i)).forEach((r) => out.get(i).push(r.rfqNumber));
      pos.filter((po) => match(po, line, i)).forEach((po) => out.get(i).push(poLabel(po)));
      if ((Number(line.issuedQty) || 0) > 0) out.get(i).push('a material issue');
    });
    return out;
  }

  /** Refuses when an RFQ / PO / issue holds one of the lines (inside the caller's transaction, after its rfqLock) */
  async assertNotBeingBought(mr, indexes, then, session) {
    const docs = await this.buyingDocsOf(mr, indexes, session);
    const busy = indexes.filter((i) => docs.get(i).length);
    if (busy.length) {
      throw ApiError.badRequest(`${busy.map((i) => `"${mr.items[i].itemName}" is in ${[...new Set(docs.get(i))].join(', ')}`).join('; ')}. ${then}`);
    }
  }

  /**
   * Send back to Review (buyer, RFQ page "Waiting to buy"; user decision 2026-10-23, Oracle "Return"): approved lines
   * already sent for RFQ go back to the approver with the buyer's reason, only while no RFQ / PO holds them
   * @param {Object} data - { lineIds? | itemType? (the waiting row's type), reason }
   */
  async sendBackToReview(id, userId, { lineIds = null, itemType = null, reason = '' } = {}) {
    const why = String(reason || '').trim();
    if (why.length < 5) throw ApiError.badRequest('Give the reason for sending it back (at least 5 characters).');
    const { typeOf } = require('./rfqItemType');
    const sentApproved = (line) => !lineReview.isBlocked(line) && lineReview.decisionOf(line) !== 'rejected' && !lineReview.isSendPending(line);
    const only = Array.isArray(lineIds) && lineIds.length ? new Set(lineIds.map(String)) : null;
    // One transaction under the MR's lock (rfqLock, as RFQ / PO creation and MR cancel take it), the MR read inside it:
    // an RFQ or PO made at the same moment is either seen here (refused) or refused there; a second send back, or an
    // undo send, at the same moment reads this one's result and is refused; the counters come from the MR as it is now
    const done = await withTransaction(async (session) => {
      const mr = await this.lockAndRead(id, session);
      if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is not approved and open, so nothing can be sent back.`);
      }
      const indexes = (mr.items || []).map((line, i) => ((only ? only.has(String(line._id)) : (!itemType || typeOf(line) === itemType)) && sentApproved(line) ? i : -1))
        .filter((i) => i !== -1);
      if (!indexes.length) throw ApiError.badRequest(`Nothing of ${mr.requisitionNo} is waiting to buy${itemType ? ` (${itemType})` : ''}: it may be in Review already.`);
      await this.assertNotBeingBought(mr, indexes, 'Cancel that first, then send it back.', session);
      const at = new Date();
      const set = { updatedBy: userId };
      const filter = { _id: mr._id, status: { $ne: STATUS.DELETED } };
      const after = mr.items.map((line) => ({ ...line }));
      indexes.forEach((i) => {
        const line = mr.items[i];
        const review = { decision: 'pending', sentBack: true, sentBackBy: userId, sentBackAt: at, previousReason: why };
        set[`items.${i}.review`] = review;
        set[`items.${i}.rfqSendPending`] = false;
        // Back in Review: no longer sent (decided again, it waits for a new Send for RFQ or stock covers it)
        set[`items.${i}.rfqSentAt`] = null;
        set[`items.${i}.rejectionLog`] = [...lineReview.rejectionTrail(line), { event: 'sent_back', at, by: userId, reason: why }];
        // Written only while the line is as it was read (approved / no decision, sent)
        filter[`items.${i}._id`] = line._id;
        filter[`items.${i}.rfqSendPending`] = { $ne: true };
        filter[`items.${i}.review.decision`] = lineReview.decisionOf(line);
        after[i] = { ...after[i], review, rfqSendPending: false, rfqSentAt: null };
      });
      Object.assign(set, lineReview.lineFlags(after));
      const names = indexes.map((i) => mr.items[i].itemName);
      const updated = await MaterialRequisition.findOneAndUpdate(filter, {
        $set: set, $push: { reviewHistory: { action: 'sent_back', comment: `Sent back to Review: ${names.join(', ')} (${why})`, by: userId, at } },
      }, { new: true, session });
      if (!updated) throw ApiError.badRequest(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
      return { mr, lines: indexes.length };
    });
    logger.info('MR lines sent back to Review', { id: done.mr._id, requisitionNo: done.mr.requisitionNo, lines: done.lines, userId });
    return this.getById(id);
  }

  /**
   * Undo send (approver, Review step 3): a line sent for RFQ comes back to "not sent", only while no RFQ / PO holds it
   * @param {Object} data - { lineIds }
   */
  async undoSendForRfq(id, userId, { lineIds = [] } = {}) {
    const only = new Set((lineIds || []).map(String));
    // Same lock and fresh read as send back: never taken back while an RFQ / PO made at the same moment holds it, and
    // a send back at the same moment either comes first (the line is then in Review: refused here) or is refused
    await withTransaction(async (session) => {
      const mr = await this.lockAndRead(id, session);
      if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
        throw ApiError.badRequest(`${mr.requisitionNo} is not approved and open.`);
      }
      const indexes = (mr.items || []).map((line, i) => (only.has(String(line._id)) ? i : -1)).filter((i) => i !== -1);
      if (!indexes.length) throw ApiError.badRequest('Choose the item to take back.');
      indexes.forEach((i) => {
        const line = mr.items[i];
        if (lineReview.isBlocked(line) || lineReview.decisionOf(line) === 'rejected' || lineReview.isSendPending(line)) {
          throw ApiError.badRequest(`"${line.itemName}" is not sent for RFQ, so there is nothing to take back.`);
        }
      });
      await this.assertNotBeingBought(mr, indexes, 'Cancel that first.', session);
      const at = new Date();
      const set = { updatedBy: userId };
      const filter = { _id: mr._id, status: { $ne: STATUS.DELETED } };
      const after = mr.items.map((line) => ({ ...line }));
      indexes.forEach((i) => {
        set[`items.${i}.rfqSendPending`] = true;
        // Taken back: not sent any more
        set[`items.${i}.rfqSentAt`] = null;
        filter[`items.${i}._id`] = mr.items[i]._id;
        filter[`items.${i}.rfqSendPending`] = { $ne: true };
        filter[`items.${i}.review.decision`] = lineReview.decisionOf(mr.items[i]);
        after[i] = { ...after[i], rfqSendPending: true, rfqSentAt: null };
      });
      Object.assign(set, lineReview.lineFlags(after));
      const names = indexes.map((i) => mr.items[i].itemName);
      const updated = await MaterialRequisition.findOneAndUpdate(filter, {
        $set: set, $push: { reviewHistory: { action: 'send_undone', comment: `Taken back from the RFQ list: ${names.join(', ')}`, by: userId, at } },
      }, { new: true, session });
      if (!updated) throw ApiError.badRequest(`${mr.requisitionNo} changed in the meantime. Reload and try again.`);
    });
    return this.getById(id);
  }

  /**
   * Rejected items, on the MR side (SAP item-wise release; user decision 2026-10-23): on an approved MR the requester
   * either accepts a rejection (the line is dropped, never bought) or changes the line and resubmits it; resubmitted
   * lines wait for the approver in Inventory > Review (decision "pending") while the approved lines carry on.
   * @param {Object} data - { lines: [{ lineId, action: 'resubmit' | 'accept', quantity?, specification?, remarks? }] }
   * @returns {Promise<Object>} the MR
   */
  async resolveRejectedLines(id, userId, { lines = [] } = {}) {
    // One transaction under the MR's lock, the MR read inside it: its counters come from its lines as they are now
    // (a send / send back of another line at the same moment runs before or after this, never half-way)
    const done = await withTransaction(async (session) => this.resolveRejectedInSession(await this.lockAndRead(id, session), userId, lines, session));
    logger.info('MR rejected lines resolved', { id: done._id, requisitionNo: done.requisitionNo, resubmitted: done.resubmitted, accepted: done.accepted, userId });
    // A resubmitted line counts (and reserves) its quantity again
    if (done.resubmitted) await this.reflagUncoveredLines(await this.linesOf(id), userId);
    return this.getById(id);
  }

  /** resolveRejectedLines on the MR read in the caller's transaction */
  async resolveRejectedInSession(mr, userId, lines, session) {
    if (!mr.approvedAt || ![MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(mr.mrStatus)) {
      throw ApiError.badRequest(`${mr.requisitionNo} is ${String(mr.mrStatus).replace(/_/g, ' ')}: rejected items are resubmitted on an approved, open MR (a fully rejected MR is edited and submitted again).`);
    }
    const indexOf = new Map(mr.items.map((line, i) => [String(line._id), i]));
    const given = new Map();
    (lines || []).forEach((l) => {
      const key = String(l.lineId);
      if (!indexOf.has(key)) throw ApiError.badRequest(`An item is no longer on ${mr.requisitionNo}. Reload the MR.`);
      if (given.has(key)) throw ApiError.badRequest(`"${mr.items[indexOf.get(key)].itemName}" was given twice.`);
      given.set(key, l);
    });
    if (!given.size) throw ApiError.badRequest('Choose Resubmit or Accept rejection for at least one rejected item.');

    const at = new Date();
    const set = { updatedBy: userId };
    const filter = { _id: mr._id, status: { $ne: STATUS.DELETED }, approvedAt: { $ne: null } };
    const after = mr.items.map((line) => ({ ...line, review: line.review ? { ...line.review } : line.review }));
    const notes = { resubmitted: [], accepted: [] };
    given.forEach((l, key) => {
      const i = indexOf.get(key);
      const line = mr.items[i];
      if (!lineReview.isRejectedOpen(line)) throw ApiError.badRequest(`"${line.itemName}" is not a rejected item waiting for you.`);
      filter[`items.${i}._id`] = line._id;
      filter[`items.${i}.review.decision`] = 'rejected';
      const trail = lineReview.rejectionTrail(line);
      if (l.action === 'accept') {
        const review = { ...line.review, rejectionAccepted: true, acceptedBy: userId, acceptedAt: at };
        set[`items.${i}.review`] = review;
        set[`items.${i}.rejectionLog`] = [...trail, { event: 'accepted', at, by: userId }];
        after[i].review = review;
        notes.accepted.push(line.itemName);
        return;
      }
      if (l.action !== 'resubmit') throw ApiError.badRequest(`"${line.itemName}": choose Resubmit or Accept rejection.`);
      const quantity = l.quantity === undefined || l.quantity === null || l.quantity === '' ? Number(line.quantity) : round6(l.quantity);
      if (!(quantity > 0) || !Number.isFinite(quantity)) throw ApiError.badRequest(`"${line.itemName}": enter a quantity above 0 to resubmit it, or accept the rejection.`);
      set[`items.${i}.quantity`] = quantity;
      after[i].quantity = quantity;
      ['specification', 'remarks'].forEach((f) => {
        if (l[f] !== undefined) {
          const value = String(l[f] ?? '').trim().slice(0, 2000);
          set[`items.${i}.${f}`] = value;
          after[i][f] = value;
        }
      });
      const review = { decision: 'pending', resubmittedBy: userId, resubmittedAt: at, previousReason: line.review?.reason };
      set[`items.${i}.review`] = review;
      // Waiting for a new decision: a Send for RFQ of an earlier one no longer counts
      set[`items.${i}.rfqSentAt`] = null;
      set[`items.${i}.rejectionLog`] = [...trail, { event: 'resubmitted', at, by: userId, quantityFrom: Number(line.quantity), quantityTo: quantity }];
      after[i].review = review;
      notes.resubmitted.push(`${line.itemName} ${quantity} ${line.unit || ''}`.trim());
    });
    // A changed specification may make a resubmitted line the same item as another line (dropped lines aside). Only
    // such a change is refused: the other lines of an approved MR cannot be edited, so duplicates the requester did
    // not just make (an MR saved before the rule) must not lock the rejected lines for ever
    if (notes.resubmitted.length) {
      const changedSpec = new Set([...given.keys()].map((key) => indexOf.get(key))
        .filter((i) => String(after[i].specification ?? '').trim() !== String(mr.items[i].specification ?? '').trim()));
      if (changedSpec.size) {
        const live = after.map((l) => (l.review?.decision === 'rejected' && l.review?.rejectionAccepted ? null : l));
        assertNoDuplicateLines(live, mr.requisitionNo, { involving: changedSpec });
      }
    }
    // A Job Card MR: a resubmitted paper line counts against the Job Card's paper again
    if (mr.jobCard && notes.resubmitted.length) {
      await this.assertPaperWithinJobCard(mr.jobCard._id || mr.jobCard, after, { excludeIds: [mr._id], exempt: this.isExtraOnPurpose(mr), session });
    }
    Object.assign(set, lineReview.lineFlags(after));
    const comment = [
      notes.resubmitted.length && `Resubmitted: ${notes.resubmitted.join('; ')}`,
      notes.accepted.length && `Rejection accepted: ${notes.accepted.join('; ')}`,
    ].filter(Boolean).join('. ');
    const updated = await MaterialRequisition.findOneAndUpdate(
      filter,
      { $set: set, $push: { reviewHistory: { action: notes.resubmitted.length ? 'rejected_lines_resubmitted' : 'rejection_accepted', comment, by: userId, at } } },
      { new: true, session }
    );
    if (!updated) throw ApiError.badRequest(`${mr.requisitionNo} changed in the meantime. Reload it and try again.`);
    // An open rejection kept the MR from completing: once accepted, the status follows (e.g. everything else issued)
    if (notes.accepted.length) await require('./purchaseOrder.service').recomputeMrPoQty(mr._id, session);
    return { _id: mr._id, requisitionNo: mr.requisitionNo, resubmitted: notes.resubmitted.length, accepted: notes.accepted.length };
  }

  /**
   * Check stock availability for MR items
   * @param {Array} items - MR items to check
   * @returns {Array} - Array of items with insufficient stock
   */
  /** Free stock of one item (for a new MR line): { onHand, reserved, free, reservedFor: [{ requisitionNo, qty }] } */
  async getFreeStock({ itemType, item, itemName } = {}) {
    if (!itemType || (!item && !itemName)) throw ApiError.badRequest('Give the item type and the item');
    if (typeof itemType !== 'string' || (item && (typeof item !== 'string' || !/^[0-9a-fA-F]{24}$/.test(item))) || (itemName && typeof itemName !== 'string')) {
      throw ApiError.badRequest('Give the item type and the item (a valid item id or name)');
    }
    const line = { itemType, item: item || null, itemName };
    const allocation = await stockReservation.allocate([stockReservation.keyOf(line)]);
    const stock = stockReservation.usableFor(allocation, null, null, line);
    return {
      onHand: stock.onHand,
      reserved: Math.max(0, stock.onHand - stock.free),
      free: stock.free,
      reservedFor: stock.holders.map((h) => ({ requisitionNo: h.requisitionNo, qty: h.qty })),
    };
  }

  async checkStockAvailability(items, mrId = null) {
    const withStock = await this.getItemsWithStockAvailability(items, mrId);
    return withStock
      .filter((item) => lineReview.allowedQty(item) > 0 && !item.isAvailable)
      .map((item) => ({
        itemName: item.itemName || item.paperType || 'Unknown Item',
        itemType: item.itemType,
        required: Math.max(0, lineReview.allowedQty(item) - (Number(item.replacedQty) || 0) - (Number(item.issuedQty) || 0)),
        available: item.availableStock,
        shortfall: item.shortfall,
        unit: item.unit || 'units',
        reservedForOthers: item.reservedForOthers,
      }));
  }

  /**
   * Reject MR
   * @param {string} id - MR ID
   * @param {string} userId - Rejecting user's ID
   * @param {string} reason - Rejection reason
   * @returns {Promise<Document>}
   */
  async reject(id, userId, reason, { reviewVersion = null } = {}) {
    const mr = await this.getById(id);

    if (!REVIEWABLE_STATUSES.includes(mr.mrStatus) || mr.approvedAt) {
      throw ApiError.badRequest(
        `Cannot reject MR in '${mr.mrStatus}' status. Only MRs waiting for review can be rejected.`
      );
    }

    if (!reason || reason.trim() === '') {
      throw ApiError.badRequest('Rejection reason is required');
    }
    // Same maker-checker rule as approve (user decision 2026-10-24): the requester deletes or cancels instead
    await this.assertNotSelfApproval(mr._id, userId, { rejecting: true });

    // Atomic, same rule as approve: only while the MR is still waiting for a decision and nobody took a review step
    // since it was read (e.g. another approver held its items)
    // A rejected MR stays a draft (docstatus 0): the requester revises and resubmits it
    const rejectedAt = new Date();
    // The review step the rejecting page loaded (else as read now): someone else's hold since then refuses it
    const version = Number.isInteger(reviewVersion) && reviewVersion >= 0 ? reviewVersion : this.reviewVersionOf(mr);
    const raced = ApiError.badRequest('This MR has just been approved or rejected by someone else. Refresh to see its current status.');
    let rejected;
    try {
      rejected = await transitionDocstatus(MaterialRequisition, mr._id, DOCSTATUS.DRAFT, DOCSTATUS.DRAFT, {
        mrStatus: MR_STATUS.REJECTED,
        rejectedOpen: 0,
        linesInReview: 0,
        rejectedBy: userId,
        rejectedAt,
        rejectionReason: reason.trim(),
        updatedBy: userId,
      }, null, {
        label: mr.requisitionNo,
        filter: { mrStatus: { $in: REVIEWABLE_STATUSES }, approvedAt: null, [`reviewHistory.${version}`]: { $exists: false } },
        update: { $push: { reviewHistory: { action: 'rejected', comment: reason.trim(), by: userId, at: rejectedAt } }, $unset: { 'items.$[].review': '' } },
        error: raced,
      });
    } catch (err) {
      throw err === raced ? await this.changedInMeantime(mr._id, version, raced) : err;
    }

    // The Job Card stays linked: the requester revises this MR and resubmits it (no second MR per Job Card)

    logger.info('Material Requisition rejected', {
      id: mr._id,
      requisitionNo: mr.requisitionNo,
      rejectedBy: userId,
      reason,
    });

    return rejected;
  }

  /**
   * Cancel MR
   * @param {string} id - MR ID
   * @param {string} userId - Cancelling user's ID
   * @param {string} reason - Cancellation reason
   * @returns {Promise<Document>}
   */
  /**
   * @param {Object} [options] - session: run inside the caller's transaction (e.g. undoing several order increases at
   *   once, all or nothing); the cancelled document is then returned as it is in that transaction
   */
  async cancel(id, userId, reason, { session: outer = null } = {}) {
    // One transaction (P-07): the MR is locked first (rfqLock, the lock RFQ creation takes too) and read inside it, so
    // an RFQ or PO raised at the same moment is either seen here or refused there; the Job Card write is an outbox
    // event in the same transaction (jobCard.mrCancelled in outboxHandlers.js)
    let mr;
    const work = async (session) => {
      mr = await this.lockAndRead(id, session);
      // A rejected MR was never approved: it is deleted (or edited and submitted again), not cancelled
      if (mr.mrStatus === MR_STATUS.REJECTED) {
        throw ApiError.badRequest(`${mr.requisitionNo} is rejected, so there is nothing to cancel: delete it if it is not needed, or edit it and submit it again.`);
      }
      // under_review: every line put on hold (per-line review); it was never approved, so it can be withdrawn
      const cancellableStatuses = [MR_STATUS.DRAFT, MR_STATUS.PENDING_APPROVAL, MR_STATUS.APPROVED, ...(mr.approvedAt ? [] : [MR_STATUS.UNDER_REVIEW])];
      if (!cancellableStatuses.includes(mr.mrStatus)) {
        throw ApiError.badRequest(
          `Cannot cancel MR in '${mr.mrStatus}' status.`
        );
      }
      // A submitted MR is cancelled with its reason (as an RFQ / PO); a draft may go without one
      if (mr.mrStatus !== MR_STATUS.DRAFT && String(reason || '').trim().length < 5) {
        throw ApiError.badRequest('Give the reason for cancelling (at least 5 characters).');
      }
      // Purchasing already started on it: those documents must be cancelled first
      const [openRfqs, openPos] = await Promise.all([
        VendorRFQ.find({ ...mrLinks.ofMr(mr._id), status: { $ne: 2 }, rfqStatus: { $nin: ['cancelled', 'po_generated'] } }).select('rfqNumber').session(session).lean(),
        PurchaseOrder.find({ ...mrLinks.ofMr(mr._id), status: { $ne: STATUS.DELETED }, poStatus: { $ne: 'cancelled' } }).select('poNumber').session(session).lean(),
      ]);
      const blocking = [...openRfqs.map((r) => r.rfqNumber), ...openPos.map((p) => poLabel(p))];
      if (blocking.length) {
        throw ApiError.badRequest(`${mr.requisitionNo} is already being purchased. Cancel ${blocking.join(', ')} first.`);
      }

      // One conditional update: an approve / reject at the same moment cannot be overwritten. Draft or submitted -> cancelled
      const doc = await transitionDocstatus(
        MaterialRequisition, mr._id, [DOCSTATUS.DRAFT, DOCSTATUS.SUBMITTED], DOCSTATUS.CANCELLED,
        {
          mrStatus: MR_STATUS.CANCELLED,
          // Remarks stay as they were; the reason, who and when have their own fields
          cancelReason: reason ? String(reason).trim() : undefined,
          cancelledBy: userId,
          cancelledAt: new Date(),
          updatedBy: userId,
        },
        session,
        { label: mr.requisitionNo, filter: { mrStatus: { $in: cancellableStatuses } } }
      );
      // An order-increase MR takes its increase back off the Job Card (orderIncrease.service)
      await require('./orderIncrease.service').revertJobCardFor(mr, session);
      if (mr.jobCard) {
        await outbox.enqueue('jobCard.mrCancelled', { jobCardId: mr.jobCard._id || mr.jobCard, mrId: mr._id, userId }, { session, createdBy: userId });
      }
      return doc;
    };
    const cancelled = outer ? await work(outer) : await withTransaction(work);

    logger.info('Material Requisition cancelled', {
      id: mr._id,
      requisitionNo: mr.requisitionNo,
      cancelledBy: userId,
    });

    return outer ? cancelled : this.getById(cancelled._id);
  }

  /**
   * Amend a cancelled MR: a draft copy numbered <number>-1 (amendedFrom = the cancelled one) to correct and
   * submit again. Quantities ordered / issued and the review history stay with the cancelled MR. A Job Card
   * linked to the cancelled MR is linked to the amendment.
   */
  async amend(id, userId) {
    const amended = await withTransaction(async (session) => {
      const original = await MaterialRequisition.findOne({ _id: id, status: { $ne: STATUS.DELETED } }).session(session);
      if (!original) throw ApiError.notFound('Material Requisition not found');
      const remarks = /^Cancelled:/.test(original.remarks || '') ? undefined : original.remarks;
      const mr = await createAmendment(MaterialRequisition, original, {
        mrStatus: MR_STATUS.DRAFT,
        remarks,
        createdBy: userId,
        updatedBy: userId,
      }, session);
      // The amendment is a draft to correct: the Job Card paper limit is checked when it is submitted (the Job
      // Card may have been reduced since, and the draft is where the quantity gets fixed)
      if (original.jobCard) {
        if (mr.mrType !== 'supplementary' && !mr.isReorder) {
          await this.claimJobCard(original.jobCard, mr._id, session, { replacing: original._id });
        }
      }
      return mr;
    });
    logger.info('Material Requisition amended', { id: amended._id, requisitionNo: amended.requisitionNo, amendedFrom: id, userId });
    return this.getById(amended._id);
  }


  /**
   * Get MRs pending approval
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getPendingApprovals(query = {}) {
    return this.getAll({
      ...query,
      filter: JSON.stringify({ mrStatus: MR_STATUS.PENDING_APPROVAL }),
    });
  }

  /**
   * Review queue for approvers (Inventory > Review)
   * The review scope is always applied on the server, combined with any client column filter.
   * @param {Object} query - Query parameters; reviewStatus = pending | approved | rejected | all
   * @returns {Promise<Object>}
   */
  async getReviewQueue(query = {}) {
    const { reviewStatus, ...rest } = query;
    // Only the scopes themselves: "constructor", "__proto__", "toString" would index the object's prototype and give no
    // condition at all (every MR, drafts too)
    const scope = typeof reviewStatus === 'string' && Object.prototype.hasOwnProperty.call(REVIEW_SCOPES, reviewStatus)
      ? REVIEW_SCOPES[reviewStatus] : REVIEW_SCOPES.all;
    // The scope is the server's own condition (it looks inside the items with $elemMatch / $nor, which the request
    // filter sanitizer would drop): added as a trusted "where", while the request's own ?filter= stays sanitized
    return this.getAll(rest, { where: scope });
  }

  /**
   * Counts for the Review KPI cards (same scopes as the review queue)
   * @returns {Promise<Object>}
   */
  async getReviewStats() {
    const notDeleted = { status: { $ne: STATUS.DELETED } };
    const [pending, inProcess, approved, rejected, ended] = await Promise.all(
      ['pending', 'in_process', 'approved', 'rejected', 'ended'].map((key) =>
        MaterialRequisition.countDocuments({ ...notDeleted, ...REVIEW_SCOPES[key] })
      )
    );
    // total = the "All" tab: every MR that was submitted for review (ended = closed / cancelled after submit). The
    // scopes do not overlap: each MR is counted once
    return { pending, inProcess, approved, rejected, ended, total: pending + inProcess + approved + rejected + ended };
  }

  /**
   * List rows: approved MRs also carry their RFQ progress (rfqSummary), from one extra query
   * @param {Object} query
   * @param {Object} options - skipRfqSummary: true for internal / dropdown use
   */
  async getAll(query = {}, options = {}) {
    const result = await super.getAll(query, options);
    if (!options.skipRfqSummary) await this.attachRfqSummary(result.data);
    return result;
  }

  async attachRfqSummary(rows = []) {
    const approvedIds = rows.filter((r) => r.approvedAt).map((r) => r._id);
    if (approvedIds.length === 0) return;
    // One RFQ query serves both the summary and the RFQ plans (getRfqPlans narrows it to open RFQs)
    const rfqs = await VendorRFQ.find({ ...ACTIVE_RFQ, ...mrLinks.ofMr(approvedIds) })
      .select('rfqNumber rfqStatus items awards materialRequisition materialRequisitions createdAt')
      .sort({ createdAt: -1 })
      .lean();
    // Open approved MRs also get what still needs buying, so lists show the real next step
    const openRows = rows.filter((r) => r.approvedAt && [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED].includes(r.mrStatus));
    let plans = new Map();
    try {
      plans = await this.getRfqPlans(openRows, { rfqs });
    } catch (err) {
      logger.warn('RFQ plans failed for list rows', { error: err.message });
    }

    rows.forEach((row) => {
      if (!row.approvedAt) return;
      const mine = rfqs.filter((r) => mrLinks.mrIdsOf(r).includes(String(row._id)));
      const plan = plans.get(String(row._id));
      row.rfqSummary = {
        count: mine.length,
        latest: mine[0] ? { _id: mine[0]._id, rfqNumber: mine[0].rfqNumber, rfqStatus: mine[0].rfqStatus } : null,
        isOpen: !!plan,
        itemsToRfq: plan ? plan.summary.itemsToRfq : 0,
        // Job Card MR whose remaining quantity is fully covered by stock
        readyForIssue: !!plan && plan.summary.hasJobCard && plan.items.length > 0 && plan.items.every((i) => i.need === 0),
      };
    });
  }

  // ---- RFQ planning engine: mrPlanning.service.js (kept here as thin delegates for the callers)
  matchMrLine(mr, line) { return planning.matchMrLine(mr, line); }
  getRfqPlan(mrOrId, options) { return planning.getRfqPlan(mrOrId, options); }
  getRfqPlans(mrs, options) { return planning.getRfqPlans(mrs, options); }
  getReadyForRfq(query) { return planning.getReadyForRfq(query); }
  listReadyForRfq(options) { return planning.listReadyForRfq(options); }

  /**
   * Get approved MRs ready for fulfillment (Material Issue)
   * Only includes formally approved MRs, not partially_fulfilled
   * @param {Object} query - Query parameters
   * @returns {Promise<Object>}
   */
  async getApprovedMRs(query = {}) {
    // Only APPROVED status - partially_fulfilled MRs haven't been formally approved yet
    // Use a safe populate set for Material Issue flow so linked jobCard is always returned.
    // Avoid populating items.item here because bad refPath/item refs can trigger BaseService's
    // fallback path, which strips all populated fields including jobCard.
    return this.getAll(
      {
        ...query,
        filter: JSON.stringify({
          mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] },
          approvedAt: { $ne: null },
        }),
      },
      {
        skipRfqSummary: true,
        populate: [
          { path: 'requestedBy', select: 'name email' },
          { path: 'createdBy', select: 'name email' },
          { path: 'department', select: 'name' },
          { path: 'approvedBy', select: 'name email' },
          {
            path: 'jobCard',
            select: 'jobCardNo artWorkDetails',
            populate: { path: 'jobCardNo', select: 'jobCardNo artWorkDetails' }
          },
        ],
      }
    );
  }

  /**
   * Get MRs by Job Card
   * @param {string} jobCardId - Job Card ID
   * @returns {Promise<Array>}
   */
  async getByJobCard(jobCardId) {
    return MaterialRequisition.find({
      jobCard: jobCardId,
      status: { $ne: STATUS.DELETED },
    })
      .populate(this.options.defaultPopulate)
      .sort({ createdAt: -1 });
  }

  /**
   * Get dropdown list of MRs available for PO creation
   * Returns only MRs that have items needing PO (unavailable in stock AND not fully PO'd)
   * @returns {Promise<Array>}
   */
  async getDropdownForPO() {
    // Purchasing happens only after the review decision: approved MRs that are not fully issued
    const mrs = await MaterialRequisition.find({
      mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] },
      approvedAt: { $ne: null },
      status: { $ne: STATUS.DELETED },
    })
      .select('_id requisitionNo requiredDate urgencyLevel mrStatus items jobCard')
      .populate({
        path: 'jobCard',
        select: 'jobCardNo',
        populate: {
          path: 'jobCardNo',
          select: 'jobCardNo'
        }
      })
      .lean();
    // Most urgent first (critical, high, normal), then the earliest required date; urgency is text, so a
    // database sort on it would be alphabetical (normal before critical)
    const URGENCY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
    mrs.sort((a, b) => ((URGENCY_RANK[a.urgencyLevel] ?? 9) - (URGENCY_RANK[b.urgencyLevel] ?? 9))
      || (new Date(a.requiredDate || 8.64e15) - new Date(b.requiredDate || 8.64e15)));

    // Only MRs with something still to buy: the plan's "To RFQ" (short − in open RFQs − on order), the same
    // figure the MR page shows, worked out for all MRs in one go
    const withItems = mrs.filter((mr) => mr.items && mr.items.length > 0);
    const plans = await this.getRfqPlans(withItems);
    const mrsNeedingPO = [];
    withItems.forEach((mr) => {
      const needing = (plans.get(String(mr._id))?.items || []).filter((item) => item.toRfq > 0).length;
      if (needing > 0) {
        mr.itemsNeedingPO = needing; // count of items still to buy
        mrsNeedingPO.push(mr);
      }
    });

    return mrsNeedingPO;
  }



  /**
   * Create Material Requisition from Job Card shortfall items (Phase 1)
   * @param {string} jobCardId - Job Card ID
   * @param {string} userId - User ID
   * @param {Object} additionalData - Optional data like department, requiredDate
   * @returns {Promise<Document>}
   */
  async createFromJobCard(jobCardId, userId, additionalData = {}) {
    // Fetch Job Card with shortfall items
    const jobCard = await JobCardGenerate.findById(jobCardId)
      .populate('jobCardNo', 'jobCardNo artWorkDetails')
      .populate('shortfallItems.item');

    if (!jobCard) {
      throw ApiError.notFound('Job Card not found');
    }

    if (jobCard.status === STATUS.DELETED) {
      throw ApiError.badRequest('Job Card has been deleted');
    }

    if (jobCard.jobCardStatus !== 'stock_shortfall') {
      throw ApiError.badRequest(
        `Cannot create MR from Job Card with status '${jobCard.jobCardStatus}'. Only stock_shortfall status is allowed.`
      );
    }

    // Same rule as every other path: decided from the Job Card's active main MR, not a stored flag
    const existingMain = await MaterialRequisition.findOne(this.mainMrFilter(jobCardId)).select('requisitionNo').lean();
    if (existingMain) {
      throw ApiError.conflict(
        `This Job Card already has ${existingMain.requisitionNo}. For extra material, raise a supplementary MR (with the reason) instead of a second MR.`
      );
    }

    if (!jobCard.shortfallItems || jobCard.shortfallItems.length === 0) {
      throw ApiError.badRequest('Job Card has no shortfall items');
    }

    // Ensure itemModel is set for each shortfall item (backward compatibility)
    // This handles Job Cards created before itemModel was added to frontend
    let needsSave = false;
    for (const item of jobCard.shortfallItems) {
      if (!item.itemModel && item.itemType) {
        if (item.itemType === 'paper') {
          item.itemModel = 'Paper';
          needsSave = true;
        } else if (item.itemType === 'ink') {
          item.itemModel = 'InkAndChemical';
          needsSave = true;
        }
      }
    }

    // If we needed to set itemModel, save and re-fetch with populate
    if (needsSave) {
      await jobCard.save();
      // Re-populate after saving to get the correct item references
      await jobCard.populate('shortfallItems.item');
    }

    // Helper to extract numeric value from size string (e.g., "23.00 (584.20 mm)" -> "23.00")
    const extractNumericSize = (sizeStr) => {
      if (!sizeStr) return '';
      const match = String(sizeStr).match(/^[\d.]+/);
      return match ? match[0] : String(sizeStr);
    };

    // Helper to create short paper name (Quality - GSM - Mill)
    const getPaperShortName = (paper) => {
      const parts = [];
      if (paper.quality) parts.push(paper.quality);
      if (paper.gsm) parts.push(`${paper.gsm} GSM`);
      if (paper.mill) parts.push(paper.mill);
      return parts.join(' - ') || paper.quality || 'Paper';
    };

    // Helper to create short ink/chemical name (Name - Quality)
    const getInkShortName = (ink) => {
      const parts = [];
      if (ink.materialName) parts.push(ink.materialName);
      if (ink.materialQuality) parts.push(ink.materialQuality);
      return parts.join(' - ') || ink.materialName || 'Ink/Chemical';
    };

    // Debug: Log shortfall items to verify populate is working
    const firstItem = jobCard.shortfallItems?.[0];
    const populatedDoc = firstItem?.item;
    logger.info('Creating MR from Job Card - shortfall items:', {
      jobCardId,
      shortfallItemsCount: jobCard.shortfallItems?.length || 0,
      firstItem: firstItem ? {
        itemType: firstItem.itemType,
        itemModel: firstItem.itemModel,
        itemName: firstItem.itemName,
        itemIsObject: typeof populatedDoc === 'object',
        itemId: populatedDoc?._id?.toString() || populatedDoc?.toString(),
        // Check if it's a Mongoose document
        isMongooseDoc: !!populatedDoc?.constructor?.modelName,
        modelName: populatedDoc?.constructor?.modelName,
        // Try to get actual fields
        quality: populatedDoc?.quality,
        gsm: populatedDoc?.gsm,
        materialName: populatedDoc?.materialName,
      } : null,
    });

    // Map shortfall items to MR items format with full details from populated item
    const mrItems = jobCard.shortfallItems
      .filter(item => item.itemType && item.itemName && item.required > 0)
      .map(item => {
        // Map itemType from Job Card to MR format
        let mappedItemType = item.itemType;
        if (item.itemType === 'ink') mappedItemType = 'ink';
        if (item.itemType === 'paper') mappedItemType = 'paper';

        // Base item data - use original itemName as fallback
        const mrItem = {
          itemType: mappedItemType,
          item: item.item?._id || item.item, // Use _id if populated
          itemModel: item.itemModel,
          itemName: item.itemName, // Will be updated with short name if populated
          quantity: item.required,
          unit: item.unit || 'Pieces',
          availableStock: item.available || 0,
          remarks: `Shortfall from Job Card: ${item.shortfall || 0} units short`,
        };

        // Extract additional fields from populated item based on itemModel
        const populatedItem = item.item;
        if (populatedItem && typeof populatedItem === 'object') {
          if (item.itemModel === 'Paper') {
            // Use short name for itemName (Quality - GSM - Mill)
            mrItem.itemName = getPaperShortName(populatedItem);
            // Paper fields: quality, gsm, sizeLength, sizeWidth, finish, mill, packing
            mrItem.gsm = populatedItem.gsm || null;
            mrItem.paperType = populatedItem.quality || '';
            mrItem.finish = populatedItem.finish || '';
            mrItem.itemCode = populatedItem.otherStockCode || '';
            // Size as separate length and width - extract numeric values
            mrItem.length = extractNumericSize(populatedItem.sizeLength);
            mrItem.width = extractNumericSize(populatedItem.sizeWidth);
            // Also set combined size for backwards compatibility
            if (populatedItem.sizeLength && populatedItem.sizeWidth) {
              mrItem.size = `${extractNumericSize(populatedItem.sizeLength)}×${extractNumericSize(populatedItem.sizeWidth)}`;
            }
            mrItem.packing = populatedItem.packing || '';
            mrItem.colour = ''; // Initialize colour field (can be selected manually)
            // Unit defaults to 'Sheets' for paper if not specified
            if (!item.unit) {
              mrItem.unit = 'Sheets';
            }
          } else if (item.itemModel === 'InkAndChemical') {
            // Use short name for itemName
            mrItem.itemName = getInkShortName(populatedItem);
            // Ink/Chemical fields: materialName, materialQuality (specification), itemCode
            mrItem.itemCode = populatedItem.itemCode || '';
            mrItem.specification = populatedItem.materialQuality || '';
            mrItem.colour = ''; // Initialize colour field (can be filled manually)
            mrItem.packing = populatedItem.packing || '';
            // Unit from model if not specified (prefer unitSymbol, then Kgs)
            if (!item.unit) {
              mrItem.unit = populatedItem.unitSymbol || 'Kgs';
            }
          }
        }

        return mrItem;
      });

    if (mrItems.length === 0) {
      throw ApiError.badRequest('No valid shortfall items to create MR');
    }

    // Generate requisition number

    // Customer: from the ArtWork lines, the Job Sheet or the Sales Order
    const customerName = await this.customerOfJobCard(jobCard);

    // Create MR with default 7-day required date if not specified
    const defaultRequiredDate = new Date();
    defaultRequiredDate.setDate(defaultRequiredDate.getDate() + 7);

    const mrData = {
      jobCard: jobCardId,
      requestedBy: userId,
      department: additionalData.department,
      requestingDepartment: additionalData.requestingDepartment || 'Production',
      customerName,
      requiredDate: additionalData.requiredDate || defaultRequiredDate,
      urgencyLevel: additionalData.urgencyLevel || 'high', // Default to high for shortfall
      items: mrItems,
      remarks: additionalData.remarks || `Auto-generated from Job Card stock shortfall`,
      mrStatus: MR_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    // Create MR and link the Job Card (once, atomically)
    const mr = await this._createForJobCard(jobCardId, mrData, userId);

    logger.info('Material Requisition created from Job Card', {
      mrId: mr._id,
      requisitionNo: mr.requisitionNo,
      jobCardId,
      itemCount: mrItems.length,
      userId,
    });

    return mr;
  }

  /**
   * Create MR directly from Job Card paper and printing data (simplified version)
   * - Paper: Uses paperType name + GSM + quality + mill, quantity = totalSheet
   * - Ink: Uses selected colors (C,M,Y,K static + pantone dynamic), 1kg each
   * @param {string} jobCardId - Job Card ID
   * @param {string} userId - Creating user's ID
   * @param {Object} additionalData - Optional additional data
   * @returns {Promise<Document>}
   */
  /**
   * Customer of a Job Card: the client on its ArtWork lines, its Job Sheet, or its Sales Order (SOB)
   * @param {Object} jobCard - Job Card (jobCardNo may be the populated Job Sheet)
   */
  async customerOfJobCard(jobCard) {
    const named = [...(jobCard?.artWorkDetails || []), ...(jobCard?.jobCardNo?.artWorkDetails || [])]
      .map((a) => String(a?.clientName || '').trim()).find(Boolean);
    if (named) return named;
    const sobNos = sobNumbersOfJobCard(jobCard);
    if (!sobNos.length || !mongoose.modelNames().includes('SalesOrderBooking')) return '';
    const sob = await mongoose.model('SalesOrderBooking').findOne({ sobNo: { $in: sobNos }, status: { $lt: 2 } })
      .select('client').populate('client', 'clientName name').lean();
    return sob?.client?.clientName || sob?.client?.name || '';
  }

  /**
   * The Paper master for a Job Card's paper: same quality (paper type), GSM and sheet size (either way round).
   * Only an exact, single match is linked; otherwise the line stays a described paper.
   */
  async paperMasterFor({ quality, gsm, length, width }) {
    if (!gsm || !quality || !mongoose.modelNames().includes('Paper')) return null;
    const rows = await mongoose.model('Paper').find({
      status: { $ne: STATUS.DELETED },
      gsm: Number(gsm),
      quality: { $regex: '^' + escapeRegex(String(quality).trim()) + '$', $options: 'i' },
    }).select('_id quality gsm mill sizeLength sizeWidth').lean();
    // Sizes may be stored as '23.00 (584.20 mm)': compare the leading number
    const n = (v) => { const m = String(v ?? '').trim().match(/^[\d.]+/); return m ? String(parseFloat(m[0])) : ''; };
    const L = n(length);
    const W = n(width);
    const fits = rows.filter((p) => (!L && !W) || (n(p.sizeLength) === L && n(p.sizeWidth) === W) || (n(p.sizeLength) === W && n(p.sizeWidth) === L));
    return fits.length === 1 ? fits[0] : null;
  }

  /** The ink master for a process colour ("Process Cyan" etc.), when there is exactly one */
  async processInkMasterFor(colourName) {
    if (!mongoose.modelNames().includes('InkAndChemical')) return null;
    const rows = await mongoose.model('InkAndChemical').find({
      status: { $ne: STATUS.DELETED },
      materialName: { $regex: '^process\\s+' + escapeRegex(colourName) + '$', $options: 'i' },
    }).select('_id materialName itemCode materialQuality').lean();
    return rows.length === 1 ? rows[0] : null;
  }

  /**
   * The material lines of a Job Card, as an MR asks them: its paper (named and linked like every receipt names it,
   * Quality - GSM - Mill, when the paper master matches) and its inks (process colours and pantones). One builder
   * for "Create Material Requisition" on the Job Card and for the MR form (main or supplementary MR).
   * @returns {Promise<{ jobCard, items }>}
   */
  async jobCardLines(jobCardId) {
    const PaperType = require('../../master/models').PaperType;

    // Fetch Job Card with paperType and pantone ink codes populated
    const jobCard = await JobCardGenerate.findById(jobCardId)
      .populate('paperType', 'name')
      .populate('printingFrontSide.pantoneInkCodes', 'materialName materialQuality itemCode')
      .populate('printingBackSide.pantoneInkCodes', 'materialName materialQuality itemCode')
      .populate('jobCardNo', 'jobCardNo artWorkDetails jobPaperSize');

    if (!jobCard) {
      throw ApiError.notFound('Job Card not found');
    }

    if (jobCard.status === STATUS.DELETED) {
      throw ApiError.badRequest('Job Card has been deleted');
    }

    const mrItems = [];

    // 1. Create Paper Item from Job Card data
    // GSM can be in multiple places - check all possible paths (same as frontend logic)
    const gsmValue = jobCard.gsm || jobCard.artWorkDetails?.[0]?.gsm || null;

    if (jobCard.paperType || gsmValue) {
      const paperTypeName = jobCard.paperType?.name || 'Paper';
      const paperParts = [paperTypeName];
      if (gsmValue) paperParts.push(`${gsmValue} GSM`);
      if (jobCard.quality) paperParts.push(jobCard.quality);
      if (jobCard.mill) paperParts.push(jobCard.mill);

      const paperItemName = paperParts.join(' - ');

      // Parse length and width from sheetSize/jobPaperSize (format: "23x36" or "12x12")
      const sheetSizeValue = jobCard.sheetSize || jobCard.jobCardNo?.jobPaperSize || jobCard.jobPaperSize || '';
      let paperLength = '';
      let paperWidth = '';
      if (sheetSizeValue) {
        const sizeParts = sheetSizeValue.split(/[xX×]/);
        if (sizeParts.length >= 2) {
          paperLength = sizeParts[0].trim();
          paperWidth = sizeParts[1].trim();
        }
      }

      // Linked to its Paper master when one matches exactly (stock, HSN and unit then come from the master)
      const paperMaster = await this.paperMasterFor({ quality: jobCard.quality || paperTypeName, gsm: gsmValue, length: paperLength, width: paperWidth });
      mrItems.push({
        itemType: 'paper',
        itemModel: 'Paper',
        item: paperMaster?._id || null,
        itemName: paperMaster ? [paperMaster.quality, paperMaster.gsm ? paperMaster.gsm + ' GSM' : '', paperMaster.mill].filter(Boolean).join(' - ') : paperItemName,
        paperType: paperTypeName,
        gsm: gsmValue,
        quality: jobCard.quality || '',
        mill: jobCard.mill || '',
        length: paperLength,
        width: paperWidth,
        quantity: jobCard.totalSheet || jobCard.jobSheetQuantity || 0,
        unit: 'Sheets',
        availableStock: 0,
        remarks: `Paper from Job Card - Paper Type: ${paperTypeName}`,
      });
    }

    // 2. Create Ink Items from printing colors
    // Static colors: C, M, Y, K (1kg each if selected)
    const staticColors = ['c', 'm', 'y', 'k'];
    const staticColorNames = { c: 'Cyan', m: 'Magenta', y: 'Yellow', k: 'Black' };

    // Check front side colors
    const frontColors = jobCard.printingFrontSide?.colors || {};
    const backColors = jobCard.printingBackSide?.colors || {};

    // Collect all unique colors needed (front + back)
    const selectedStaticColors = new Set();

    staticColors.forEach(color => {
      if (frontColors[color] || backColors[color]) {
        selectedStaticColors.add(color);
      }
    });

    // Add static color items (C, M, Y, K), linked to their "Process <colour>" ink master when it exists
    for (const colorKey of selectedStaticColors) {
      // eslint-disable-next-line no-await-in-loop
      const inkMaster = await this.processInkMasterFor(staticColorNames[colorKey]);
      mrItems.push({
        itemType: 'ink',
        itemModel: 'InkAndChemical',
        item: inkMaster?._id || null,
        itemCode: inkMaster?.itemCode || '',
        itemName: inkMaster?.materialName || `${staticColorNames[colorKey]} (${colorKey.toUpperCase()})`,
        specification: 'Process Color',
        quantity: 1, // Default 1kg
        unit: 'Kgs',
        availableStock: 0,
        remarks: `Static color ink - ${frontColors[colorKey] ? 'Front' : ''}${frontColors[colorKey] && backColors[colorKey] ? ' & ' : ''}${backColors[colorKey] ? 'Back' : ''} printing`,
      });
    }

    // 3. Add Pantone colors (dynamic from pantoneInkCodes)
    const addedPantoneIds = new Set(); // Track to avoid duplicates

    // Front pantone colors
    const frontPantones = jobCard.printingFrontSide?.pantoneInkCodes || [];
    frontPantones.forEach(pantone => {
      if (!pantone || addedPantoneIds.has(pantone._id?.toString())) return;
      addedPantoneIds.add(pantone._id?.toString());

      const pantoneName = pantone.materialName || pantone.PANTONENAME || 'Pantone';
      mrItems.push({
        itemType: 'ink',
        itemModel: 'InkAndChemical',
        item: pantone._id || null,
        itemName: pantoneName,
        itemCode: pantone.itemCode || '',
        specification: pantone.materialQuality || 'Pantone',
        quantity: 1, // Default 1kg
        unit: 'Kgs',
        availableStock: 0,
        remarks: 'Pantone color - Front printing',
      });
    });

    // Back pantone colors
    const backPantones = jobCard.printingBackSide?.pantoneInkCodes || [];
    backPantones.forEach(pantone => {
      if (!pantone || addedPantoneIds.has(pantone._id?.toString())) return;
      addedPantoneIds.add(pantone._id?.toString());

      const pantoneName = pantone.materialName || pantone.PANTONENAME || 'Pantone';
      mrItems.push({
        itemType: 'ink',
        itemModel: 'InkAndChemical',
        item: pantone._id || null,
        itemName: pantoneName,
        itemCode: pantone.itemCode || '',
        specification: pantone.materialQuality || 'Pantone',
        quantity: 1, // Default 1kg
        unit: 'Kgs',
        availableStock: 0,
        remarks: 'Pantone color - Back printing',
      });
    });

    if (mrItems.length === 0) {
      throw ApiError.badRequest('No paper or ink data found in Job Card to create MR');
    }

    return { jobCard, items: await uom.resolveLineFactors(await fillHsn(mrItems)) };
  }

  async createSimpleFromJobCard(jobCardId, userId, additionalData = {}) {
    // Same rule as every other path: decided from the Job Card's active main MR, not a stored flag
    const existingMain = await MaterialRequisition.findOne(this.mainMrFilter(jobCardId)).select('requisitionNo').lean();
    if (existingMain) {
      throw ApiError.conflict(
        `This Job Card already has ${existingMain.requisitionNo}. For extra material, raise a supplementary MR (with the reason) instead of a second MR.`
      );
    }

    const { jobCard, items: mrItems } = await this.jobCardLines(jobCardId);

    // Generate requisition number

    // Customer: from the ArtWork lines, the Job Sheet or the Sales Order
    const customerName = await this.customerOfJobCard(jobCard);

    // Create MR with default 7-day required date
    const defaultRequiredDate = new Date();
    defaultRequiredDate.setDate(defaultRequiredDate.getDate() + 7);

    const mrData = {
      jobCard: jobCardId,
      requestedBy: userId,
      department: additionalData.department,
      requestingDepartment: additionalData.requestingDepartment || 'Production',
      customerName,
      requiredDate: additionalData.requiredDate || defaultRequiredDate,
      urgencyLevel: additionalData.urgencyLevel || 'normal',
      // HSN and unit factors from the item masters, as on any other MR (B6, #36): already on the lines
      items: mrItems,
      remarks: additionalData.remarks || `Auto-generated from Job Card (Paper: ${jobCard.paperType?.name || 'N/A'}, Colors: ${mrItems.filter(i => i.itemType === 'ink').length})`,
      mrStatus: MR_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    // Create MR and link the Job Card (once, atomically)
    const mr = await this._createForJobCard(jobCardId, mrData, userId);

    logger.info('Simple MR created from Job Card', {
      mrId: mr._id,
      requisitionNo: mr.requisitionNo,
      jobCardId,
      paperItems: mrItems.filter(i => i.itemType === 'paper').length,
      inkItems: mrItems.filter(i => i.itemType === 'ink').length,
      userId,
    });

    return mr;
  }

  /**
   * Get statistics for KPI cards
   * @returns {Promise<Object>} Statistics object
   */
  async getStats() {
    // submitted: everything after the submit (the MR list shows these as "Submitted for approval", user decision 2026-10-22);
    // a closed MR has its own button (user request 2026-10-26: the list offers Close MR, so it can find them)
    // The MR list buttons (user decision 2026-10-26, the same rule as MR_VIEWS): submitted = not approved yet,
    // approvedOpen = approved and open (incl. partly issued), fulfilled = everything issued / received
    const SUBMITTED = [MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW];
    const notPartlyRejected = { rejectedOpen: { $in: [0, null] } };
    // "Partly rejected" (rejected items waiting for the requester) counts under Rejected, not Submitted; once closed,
    // under Closed
    const partlyRejected = { rejectedOpen: { $gt: 0 }, mrStatus: { $nin: [MR_STATUS.CLOSED, MR_STATUS.CANCELLED] } };
    const [total, pendingApproval, approved, rejected, draft, fulfilled, submitted, cancelled, closed, approvedOpen] = await Promise.all([
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.PENDING_APPROVAL }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.APPROVED }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, $or: [{ mrStatus: MR_STATUS.REJECTED }, partlyRejected] }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.DRAFT }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.FULFILLED, ...notPartlyRejected }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: { $in: SUBMITTED }, rejectedOpen: { $in: [0, null] } }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.CANCELLED }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: MR_STATUS.CLOSED }),
      MaterialRequisition.countDocuments({ status: STATUS.ACTIVE, mrStatus: { $in: [MR_STATUS.APPROVED, MR_STATUS.PARTIALLY_FULFILLED] }, ...notPartlyRejected }),
    ]);

    return {
      total,
      pendingApproval,
      approved,
      rejected,
      draft,
      fulfilled,
      submitted,
      cancelled,
      closed,
      approvedOpen,
    };
  }

  /**
   * Recount poQty of every MR from its POs (maintenance). Uses the same rule as PO create / edit /
   * cancel (purchaseOrderService.recomputeMrPoQty): cancelled and deleted POs do not count, lines are
   * matched by mrItemId, then mrItemIndex, then item (type + name only for lines with neither link).
   * @returns {Promise<Object>} Sync results
   */
  async syncPoQty() {
    const purchaseOrderService = require('./purchaseOrder.service');

    // MRs that have, or had, POs
    const [linked, ordered] = await Promise.all([
      MaterialRequisition.find({ purchaseOrders: { $exists: true, $ne: [] }, status: { $ne: STATUS.DELETED } }).distinct('_id'),
      PurchaseOrder.find({ materialRequisition: { $ne: null }, status: { $ne: STATUS.DELETED } }).distinct('materialRequisition'),
      PurchaseOrder.find({ status: { $ne: STATUS.DELETED } }).distinct('materialRequisitions'),
    ]).then(([a, b, c]) => [a, [...b, ...c]]);
    const ids = [...new Set([...linked, ...ordered].map(String))];

    let updated = 0;
    const errors = [];

    for (const mrId of ids) {
      try {
        await withTransaction((session) => purchaseOrderService.recomputeMrPoQty(mrId, session));
        updated++;
      } catch (err) {
        errors.push({ mrId, error: err.message });
        logger.error('Error syncing MR poQty', { mrId, error: err.message });
      }
    }

    logger.info('MR poQty sync finished', { total: ids.length, updated, errors: errors.length });

    return {
      total: ids.length,
      updated,
      errors,
    };
  }

  /**
   * A re-order MR (goods rejected at QC, the supplier settled by debit note) is bought like any approved MR. Its
   * RFQ can carry over the failed PO's RFQ quotes from the other suppliers: this lists them (vendorRFQ service).
   */
  async shortfallSourcing(id) {
    const mr = await MaterialRequisition.exists({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!mr) throw ApiError.notFound('Material Requisition not found');
    return require('./vendorRFQ.service').carryOverOptions(id);
  }

  /**
   * The earlier RFQ of a re-order / order-increase MR in full (earlierRfq.service). Money of the purchase return /
   * debit note only for users who may read debit notes (owner default 2026-10-28); quotation / PO rates and totals only
   * for users who may read RFQs (an MR reader sees which suppliers and RFQs there were, not their prices).
   */
  async earlierRfq(id, userId) {
    const mr = await MaterialRequisition.exists({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!mr) throw ApiError.notFound('Material Requisition not found');
    const sourcing = await require('./vendorRFQ.service').carryOverOptions(id);
    const { hasPermission } = require('../../../core/utils/hasPermission');
    const canSeeMoney = await hasPermission(userId, 'debitNote_read');
    const canSeeRates = await hasPermission(userId, 'vendorRFQ_read');
    return require('./earlierRfq.service').contextOf(id, { sourcing, canSeeMoney, canSeeRates });
  }
}

module.exports = new MaterialRequisitionService();
module.exports.originOf = originOf;
module.exports.PURPOSE_LABELS = PURPOSE_LABELS;
