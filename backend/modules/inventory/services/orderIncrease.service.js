/**
 * Order increase → supplementary MR (user decision 2026-10-23), forward and backward.
 *
 * The main sales order (Order Received) grows, e.g. 12,000 → 24,000; the SOB follows it. Its Job Card was made for
 * the old quantity and its main MR asked the paper for that. On the SOB page:
 *   - increase: "Create supplementary MR" grows the Job Card (the SOB's artwork line gets the new order quantity, the
 *     sheets grow by extra ÷ UPS, rounded up; the wastage stays) and makes a supplementary MR (draft) for that extra
 *     paper, linked to the main MR, all in one transaction. It then goes Submit → Review → Send for RFQ.
 *   - missing: the Job Card already needs more paper than its MRs ask (e.g. its MR for the increase was cancelled, or
 *     the Job Card was raised by hand): "Create supplementary MR" asks for the missing sheets (the Job Card stays).
 *   - undo: the order went back down to what it was before an increase whose MR is not bought yet: "Undo the
 *     increase" cancels that MR, and cancelling it shrinks the Job Card back (also when the MR is cancelled or
 *     deleted on its own page: revertJobCardFor, called inside those transactions).
 * Buying it can reuse the main MR's old quotes (vendorRFQ.service carryOverOptions: nobody excluded, by rate).
 */
const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const withTransaction = require('../../../core/utils/withTransaction');
const { hasPermission } = require('../../../core/utils/hasPermission');
const { STATUS, MR_STATUS } = require('../../../core/config/constants');

const JobCard = () => mongoose.model('JobCardGenerate');
const Sob = () => mongoose.model('SalesOrderBooking');
const MR = () => mongoose.model('MaterialRequisition');

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
const idOf = (v) => (v && typeof v === 'object' && v._id ? v._id : v);

/**
 * The Job Card's sheets (the team's rule, jobCardGenerate.service): job sheets = order ÷ UPS; job sheets + wastage;
 * paper sheets to buy = (job sheets + wastage) ÷ paper cut, rounded up (totalSheet / paperSheetQty, what the MR asks)
 */
const paperSheetsFor = (jobSheets, jc) => Math.ceil(((Number(jobSheets) || 0) + (Number(jc.wastage) || 0)) / (Number(jc.paperCut) || 1));
/** The Job Card's sheet fields after its job sheets change by `jobSheetsDelta` and its paper sheets by `paperDelta` */
const sheetFields = (jc, jobSheetsDelta, paperDelta) => {
  const jobSheets = Math.max(0, (Number(jc.jobSheetQuantity) || 0) + jobSheetsDelta);
  const totalSheet = Math.max(0, (Number(jc.totalSheet) || 0) + paperDelta);
  const cut = Number(jc.paperCut) || 0;
  return {
    jobSheetQuantity: jobSheets,
    totalJobSheetQty: jobSheets + (Number(jc.wastage) || 0),
    totalSheet,
    paperSheetQty: totalSheet,
    ...(cut > 0 ? { sheetQuantity: Math.ceil(totalSheet / cut) } : {}),
  };
};
const SHEET_FIELDS = 'jobSheetQuantity totalSheet wastage paperCut';
// A Job Card the team's Cancel took out (status 3, hidden from the lists like deleted ones: base.service STATUS_REVOKED)
// is not the SOB's Job Card: cancelled and made again, the SOB is on the new one only. It is never grown either; undo
// still shrinks it (revertJobCardFor), so it is right again if it is revoked.
const ACTIVE_JOB_CARD = { $nin: [STATUS.DELETED, 3] };
const OPEN_MR = { status: { $ne: STATUS.DELETED }, mrStatus: { $ne: MR_STATUS.CANCELLED } };
// An increase's MR can be taken back while it is not bought: a rejected one is deleted, the others cancelled
const UNDOABLE = [MR_STATUS.DRAFT, MR_STATUS.PENDING_APPROVAL, MR_STATUS.UNDER_REVIEW, MR_STATUS.APPROVED, MR_STATUS.REJECTED];

/**
 * Where an SOB stands against its Job Card and MRs.
 * @returns {Promise<Object>} { applies, mode: 'increase'|'missing'|'undo', from, to, extra, ups, extraSheets, jobCard,
 *   mainMr, canCreate, undoMr, canUndo, reason }
 */
const statusForSob = async (sobId, session = null) => {
  const sob = await Sob().findOne({ _id: sobId, status: { $ne: STATUS.DELETED } }).select('sobNo totalQuantity').session(session).lean();
  if (!sob) throw ApiError.notFound('Sales Order Booking not found');
  const base = { sobNo: sob.sobNo, to: Number(sob.totalQuantity) || 0, applies: false, canCreate: false, canUndo: false };
  const jobCards = await JobCard().find({ status: ACTIVE_JOB_CARD, 'artWorkDetails.sobNo': sob.sobNo })
    .select(`jobCardNo artWorkDetails ${SHEET_FIELDS}`)
    .populate('jobCardNo', 'jobCardNo')
    .session(session)
    .lean();
  if (!jobCards.length) return { ...base, reason: 'No Job Card yet: it will be made with the new quantity.' };
  if (jobCards.length > 1) return { ...base, reason: `${sob.sobNo} is on ${jobCards.length} Job Cards: change them on the Job Card page.` };
  const jc = jobCards[0];
  const line = (jc.artWorkDetails || []).find((a) => a.sobNo === sob.sobNo);
  const from = Number(line?.orderQuantity) || 0;
  const ups = Number(line?.ups) || 0;
  const jobCard = { _id: jc._id, jobCardNo: jc.jobCardNo?.jobCardNo || '', sheets: { jobSheetQuantity: jc.jobSheetQuantity, totalSheet: jc.totalSheet, wastage: jc.wastage, paperCut: jc.paperCut } };
  const jcName = jobCard.jobCardNo || 'The Job Card';
  const extra = base.to - from;
  const out = { ...base, from, extra, ups, jobCard };
  const mainMr = await MR().findOne({ jobCard: jc._id, ...OPEN_MR, isReorder: { $ne: true }, mrType: { $ne: 'supplementary' } })
    .select('requisitionNo mrStatus requiredDate requestingDepartment department customerName items').session(session).lean();
  const mainView = mainMr ? { _id: mainMr._id, requisitionNo: mainMr.requisitionNo, mrStatus: mainMr.mrStatus } : null;
  const paper = (mainMr?.items || []).find((l) => l.itemType === 'paper');
  // Can a supplementary MR be made at all (a submitted main MR with a paper line)?
  const blocker = !mainMr ? `${jcName} has no MR yet: raise its MR from the Job Card; it will ask for the Job Card's quantity.`
    : mainMr.mrStatus === MR_STATUS.DRAFT ? `${mainMr.requisitionNo} is still a draft: change its paper quantity there (no supplementary MR is needed).`
      : !paper ? `${mainMr.requisitionNo} has no paper line to add to.` : '';

  // The order went down: undo the last increase while its MR is not bought yet (back to exactly where it was)
  if (extra < 0) {
    // Walk back the increases, newest first, while each one ends where the Job Card (or the one after it) starts:
    // 10,000 → 16,000 → 19,000 and the order back to 10,000 undoes both, 19,000 → 16,000 only the last
    // (an amendment of an increase MR never grew the Job Card: it is not one of them)
    const increases = await MR().find({ jobCard: jc._id, ...OPEN_MR, 'supplementaryReason.category': 'order_increase', 'orderIncrease.sobNo': sob.sobNo, 'orderIncrease.grewJobCard': { $ne: false }, amendedFrom: null })
      .sort({ createdAt: -1 }).select('requisitionNo mrStatus orderIncrease').session(session).lean();
    const chain = [];
    let at = from;
    for (const m of increases) {
      if (at <= base.to || Number(m.orderIncrease?.to) !== at) break;
      chain.push(m);
      at = Number(m.orderIncrease?.from) || 0;
    }
    if (!chain.length || at !== base.to) return { ...out, mainMr: mainView, reason: `The order is smaller than ${jcName} (${fmt(base.to)} < ${fmt(from)}): change the Job Card on its page.` };
    const undoMrs = chain.map((m) => ({ _id: m._id, requisitionNo: m.requisitionNo, mrStatus: m.mrStatus, from: m.orderIncrease.from, to: m.orderIncrease.to, sheets: m.orderIncrease.sheets }));
    const undo = {
      ...out, applies: true, mode: 'undo', mainMr: mainView, undoMrs,
      undoMr: { requisitionNo: undoMrs.map((m) => m.requisitionNo).join(', '), sheets: undoMrs.reduce((t, m) => t + (Number(m.sheets) || 0), 0) },
    };
    const mrService = require('./materialRequisition.service');
    for (const m of undoMrs) {
      const buying = await mrService.documentsAgainst(m._id, session); // eslint-disable-line no-await-in-loop
      if (buying.length) return { ...undo, reason: `${m.requisitionNo} is already being bought (${buying.join(', ')}): cancel ${buying.length > 1 ? 'them' : 'it'} first, then undo the increase.` };
      if (!UNDOABLE.includes(m.mrStatus)) return { ...undo, reason: `${m.requisitionNo} is ${String(m.mrStatus).replace(/_/g, ' ')}: it can no longer be undone here.` };
    }
    return { ...undo, canUndo: true };
  }

  if (extra > 0) {
    if (ups <= 0) return { ...out, applies: true, mode: 'increase', reason: `${jcName} has no UPS for ${sob.sobNo}: set it on the Job Card first.` };
    // extra ÷ UPS more job sheets; the MR asks the paper sheets they need (÷ paper cut, the wastage stays)
    const extraJobSheets = Math.ceil(extra / ups);
    const js = Number(jc.jobSheetQuantity) || 0;
    const extraSheets = paperSheetsFor(js + extraJobSheets, jc) - paperSheetsFor(js, jc);
    const ready = { ...out, applies: true, mode: 'increase', extraJobSheets, extraSheets, paperCut: Number(jc.paperCut) || 1, mainMr: mainView };
    if (blocker) return { ...ready, reason: blocker };
    return { ...ready, canCreate: true, mainMrDoc: mainMr, paper };
  }

  // Same quantity: does the Job Card need more paper than its MRs ask (an increase MR cancelled, a Job Card raised by hand)?
  const figures = (await require('./materialRequisition.service').jobCardPaperFigures([jc._id], session)).get(String(jc._id));
  if (!figures?.more || !mainMr) return { ...out, mainMr: mainView, reason: 'The Job Card already has this quantity.' };
  const missing = { ...out, applies: true, mode: 'missing', extraSheets: figures.more, mainMr: mainView };
  if (blocker) return { ...missing, reason: blocker };
  return { ...missing, canCreate: true, mainMrDoc: mainMr, paper };
};

/** Public view of the status (no documents inside) */
const viewOf = ({ mainMrDoc, paper, ...rest }) => rest;

/**
 * Shrink the Job Card back by an order-increase MR's recorded increase: called inside the transaction that cancels or
 * deletes the MR. Only when that MR grew the Job Card and the Job Card line still has the increased quantity.
 * @returns {Promise<boolean>} whether the Job Card was shrunk
 */
const revertJobCardFor = async (mr, session = null) => {
  const inc = mr?.orderIncrease;
  if (mr?.supplementaryReason?.category !== 'order_increase' || !inc?.sobNo || inc.grewJobCard === false || !mr.jobCard) return false;
  // Only the MR "Create supplementary MR" made grew the Job Card; an amendment of it (a copy made after it was
  // cancelled, when the Job Card had already shrunk back) never did, whatever it carries over
  if (mr.amendedFrom) return false;
  const extra = (Number(inc.to) || 0) - (Number(inc.from) || 0);
  const sheets = Number(inc.sheets) || 0;
  // Job sheets and paper sheets differ when the Job Card has a paper cut; an MR made before both were kept added the
  // same number to both
  const jobSheets = Number(inc.jobSheets ?? inc.sheets) || 0;
  if (extra <= 0) return false;
  const where = { _id: idOf(mr.jobCard), status: { $ne: STATUS.DELETED }, artWorkDetails: { $elemMatch: { sobNo: inc.sobNo, orderQuantity: inc.to } } };
  const jc = await JobCard().findOne(where).select(SHEET_FIELDS).session(session).lean();
  if (!jc) return false;
  const res = await JobCard().updateOne(
    { ...where, jobSheetQuantity: jc.jobSheetQuantity, totalSheet: jc.totalSheet },
    { $inc: { 'artWorkDetails.$.productionQty': -extra, 'artWorkDetails.$.pendingQty': -extra }, $set: { 'artWorkDetails.$.orderQuantity': inc.from, ...sheetFields(jc, -jobSheets, -sheets) } },
    { session }
  );
  if (res.modifiedCount) logger.info('Order increase undone on the Job Card', { mr: mr.requisitionNo, sobNo: inc.sobNo, from: inc.to, to: inc.from, sheets, jobSheets });
  return res.modifiedCount > 0;
};

/**
 * Apply the increase (the Job Card grows + supplementary MR) or ask for the missing sheets (supplementary MR only).
 * All or nothing. `expected` is what the page showed ({ mode, to, extraSheets }): when the SOB / Job Card moved on
 * meanwhile (a double click whose first click already grew the Job Card turns the second into "missing sheets"),
 * nothing is made and the user reloads, so one click never makes an MR the user did not see.
 * @returns {Promise<{ mr, jobCard, extraSheets, from, to, mode }>}
 */
const applyIncrease = async (sobId, userId, expected = null) => {
  const mrService = require('./materialRequisition.service');
  const uom = require('./uom');
  const { fillHsn } = require('./lineCopy');
  const result = await withTransaction(async (session) => {
    const st = await statusForSob(sobId, session);
    if (expected && (expected.mode !== st.mode || Number(expected.to) !== st.to || Number(expected.extraSheets) !== Number(st.extraSheets))) {
      const now = st.canCreate
        ? `it now ${st.mode === 'increase' ? `grows ${fmt(st.from)} → ${fmt(st.to)}` : 'asks for missing sheets'}: ${fmt(st.extraSheets)} sheets`
        : (st.reason || 'there is nothing to add');
      throw ApiError.conflict(`${st.sobNo} changed in the meantime (${now}). Reload the page and check before creating the MR.`);
    }
    if (!st.canCreate) throw ApiError.badRequest(st.reason || 'Nothing to add for this SOB.');
    const { jobCard, from, to, extra, extraSheets, extraJobSheets, mainMrDoc, paper, sobNo, mode } = st;
    const grow = mode === 'increase';

    if (grow) {
      // The Job Card grows, only if nobody changed it meanwhile (the line still has the old quantity, the sheets
      // are what was read): job sheets by extra ÷ UPS, paper sheets by what they need
      const grown = await JobCard().updateOne(
        {
          _id: jobCard._id, status: ACTIVE_JOB_CARD, artWorkDetails: { $elemMatch: { sobNo, orderQuantity: from } },
          jobSheetQuantity: jobCard.sheets.jobSheetQuantity, totalSheet: jobCard.sheets.totalSheet,
        },
        { $inc: { 'artWorkDetails.$.productionQty': extra, 'artWorkDetails.$.pendingQty': extra }, $set: { 'artWorkDetails.$.orderQuantity': to, ...sheetFields(jobCard.sheets, extraJobSheets, extraSheets) } },
        { session }
      );
      if (!grown.modifiedCount) throw ApiError.conflict(`${jobCard.jobCardNo || 'The Job Card'} changed in the meantime. Reload and try again.`);
    }

    // The paper: the main MR's paper line (same paper, size and master item) for the extra / missing sheets, always in
    // Sheets (the main line may be in Ream or Kg; its factor is worked out again for Sheets)
    const { _id, issuedQty, poQty, pendingQty, reorderedQty, availableStock, review, rfqSendPending, rfqSentAt, stockAtReview, rejectionLog, conversionFactor, stockUom, ...copy } = paper;
    const text = grow
      ? `Order increased ${fmt(from)} → ${fmt(to)} (${sobNo})`
      : `${jobCard.jobCardNo || 'The Job Card'} needs ${fmt(extraSheets)} more sheets than its MRs ask (${sobNo} ${fmt(to)})`;
    const howMany = st.paperCut > 1 ? `${fmt(extra)} more ÷ ${st.ups} UPS = ${fmt(extraJobSheets)} job sheets, ÷ ${st.paperCut} paper cut` : `${fmt(extra)} more ÷ ${st.ups} UPS`;
    const items = await uom.resolveLineFactors(await fillHsn([{
      ...copy, unit: 'Sheets', quantity: extraSheets, issuedQty: 0, poQty: 0,
      remarks: grow ? `${text}: ${howMany}` : text,
    }]));
    const today = new Date();
    const inAWeek = new Date(today.getTime() + 7 * 864e5);
    const mrData = {
      jobCard: jobCard._id,
      origin: 'job_card',
      mrType: 'supplementary',
      supplementaryReason: { category: 'order_increase', text },
      orderIncrease: { sobNo, from: grow ? from : to, to, sheets: extraSheets, jobSheets: grow ? extraJobSheets : 0, grewJobCard: grow },
      parentRequisition: mainMrDoc._id,
      requiredDate: mainMrDoc.requiredDate && new Date(mainMrDoc.requiredDate) > today ? mainMrDoc.requiredDate : inAWeek,
      requestingDepartment: mainMrDoc.requestingDepartment,
      department: mainMrDoc.department,
      customerName: mainMrDoc.customerName,
      urgencyLevel: 'normal',
      items,
      remarks: text,
      requestedBy: userId,
      mrStatus: MR_STATUS.DRAFT,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };
    // The Job Card needs the sheets now: the paper limit holds (checked in the same transaction)
    await mrService.assertPaperWithinJobCard(jobCard._id, items, { session });
    mrData.requisitionNo = await MR().generateRequisitionNo(session);
    const [mr] = await MR().create([mrData], { session });
    return { mr, jobCard, extraSheets, from, to, sobNo, mode };
  });
  logger.info('Order increase applied', { sobNo: result.sobNo, mode: result.mode, from: result.from, to: result.to, sheets: result.extraSheets, mr: result.mr.requisitionNo, userId });
  return result;
};

/**
 * The order went back down: cancel the increases' MRs (not bought yet), newest first; cancelling each one shrinks the
 * Job Card back. All or nothing, in one transaction: the status (which increases, each MR's state, nothing bought for
 * them) is worked out inside it, and each cancel / delete takes its MR's lock and checks again. An RFQ or PO made for
 * one of them meanwhile writes that MR's lock too, so this transaction conflicts, runs again, sees it and refuses:
 * no MR is cancelled and the Job Card stays as it was.
 * @returns {Promise<{ mrs, jobCard, from, to }>}
 */
const undoIncrease = async (sobId, userId) => {
  const mrService = require('./materialRequisition.service');
  const result = await withTransaction(async (session) => {
    const st = await statusForSob(sobId, session);
    if (st.mode !== 'undo' || !st.canUndo) throw ApiError.badRequest(st.reason || 'There is no increase to undo for this SOB.');
    // A rejected increase MR is deleted, not cancelled: that is the delete right (the route asks the cancel right)
    const rejected = st.undoMrs.filter((m) => m.mrStatus === MR_STATUS.REJECTED);
    if (rejected.length && !(await hasPermission(userId, 'materialRequisition_delete'))) {
      throw ApiError.forbidden(`Undoing the increase deletes ${rejected.map((m) => m.requisitionNo).join(', ')} (rejected): that needs the right to delete MRs. Ask someone who has it.`);
    }
    const reason = `Order back to ${fmt(st.to)} (${st.sobNo}): the increase is undone`;
    const done = [];
    for (const m of st.undoMrs) {
      // eslint-disable-next-line no-await-in-loop
      done.push(m.mrStatus === MR_STATUS.REJECTED ? await mrService.delete(m._id, userId, reason, { session }) : await mrService.cancel(m._id, userId, reason, { session }));
    }
    // Every increase came off: the Job Card line is back at the order's quantity (else it was changed meanwhile)
    const jc = await JobCard().findById(st.jobCard._id).select('artWorkDetails').session(session).lean();
    const line = (jc?.artWorkDetails || []).find((a) => a.sobNo === st.sobNo);
    if (Number(line?.orderQuantity) !== st.to) {
      throw ApiError.conflict(`${st.jobCard.jobCardNo || 'The Job Card'} changed in the meantime (it has ${fmt(line?.orderQuantity)} for ${st.sobNo}, not ${fmt(st.to)}). Reload and try again.`);
    }
    return { mrs: done, st };
  });
  const { st } = result;
  logger.info('Order increase undone', { sobNo: st.sobNo, from: st.from, to: st.to, mrs: result.mrs.map((m) => m.requisitionNo), userId });
  return { mrs: result.mrs, jobCard: st.jobCard, from: st.from, to: st.to };
};

module.exports = { statusForSob: async (sobId) => viewOf(await statusForSob(sobId)), applyIncrease, undoIncrease, revertJobCardFor };
