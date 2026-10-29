const { Joi } = require('../../../validators');
const { PurchaseReturn } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { PURCHASE_RETURN_STATUS: PR } = require('../../../core/config/constants');
const returnLinks = require('./returnLink.service');
const flow = require('./purchaseReturnFlow.service');
const { supplierOf, companyOf } = require('./partySnapshot');
const { REASONS, reasonText } = require('./returnEmail.templates');

/**
 * Supplier's purchase return page (public, private link): what was rejected and why, and the choice:
 * replacement (by a date) or debit note (for the amount shown). Shows only this return, addressed as the return
 * itself is (its copies of the supplier and our company; older returns: the masters).
 */

const LINK_NOT_FOUND_MESSAGE = 'This return link is not valid. It may have been replaced by a newer link. Please contact the buyer.';
const linkNotFound = () => ApiError.notFound(LINK_NOT_FOUND_MESSAGE);

const resolve = async (token) => {
  const link = await returnLinks.findActiveByToken(token);
  if (!link) throw linkNotFound();
  return flow.loadFull(link.purchaseReturn).catch(() => { throw linkNotFound(); });
};

const pageState = (pr) => {
  if (pr.returnStatus === PR.CANCELLED) return 'cancelled';
  if (pr.returnStatus === PR.DRAFT) return 'not_open';
  // Rejected from goods delivered beyond the order (over-receipt): nothing to replace or debit, the goods only go back
  if (pr.returnType === 'excess' && !pr.debitNote && pr.returnStatus !== PR.DISPUTED) return 'excess';
  if (pr.decision?.type === 'replacement') return pr.returnStatus === PR.REPLACEMENT_RECEIVED ? 'replaced' : 'replacement';
  if (pr.decision?.type === 'debit_note') return pr.returnStatus === PR.CLOSED ? 'settled' : 'debit_note';
  if (pr.returnStatus === PR.DISPUTED) return 'disputed';
  if (flow.SENT.includes(pr.returnStatus)) return 'awaiting';
  return 'closed';
};

const STATE_MESSAGES = {
  cancelled: 'This return has been cancelled. No action is needed.',
  not_open: 'This return is not open yet.',
  closed: 'This return is closed. Thank you.',
  disputed: 'You disputed the rejection. The buyer will reply; nothing more is needed from you now.',
  excess: 'These goods were delivered beyond the ordered quantity and rejected at our quality check. They are sent back to you; nothing is to be replaced and no debit note is raised.',
};

const publicView = (pr) => {
  const c = companyOf(pr);
  const state = pageState(pr);
  return {
    state,
    stateMessage: STATE_MESSAGES[state] || null,
    canDecide: state === 'awaiting',
    // #47: the supplier may dispute the rejection once, before answering
    // ...and only while the goods are still here (after dispatch the rejection can no longer be reversed)
    canDispute: state === 'awaiting' && !pr.supplierDispute?.at && !pr.dispatchDate,
    dispute: pr.supplierDispute?.at ? { reason: pr.supplierDispute.reason, at: pr.supplierDispute.at, resolution: pr.supplierDispute.resolution || null, note: pr.supplierDispute.resolutionNote || '' } : null,
    company: { name: c.name, address: c.address, phone: c.phone, email: c.email, gstin: c.gstin },
    buyer: pr.createdBy ? { name: pr.createdBy.name || '', email: pr.createdBy.email || '' } : null,
    supplier: { name: supplierOf(pr).name || 'Supplier', contactName: pr.supplier?.concernPersonName || '' },
    pr: {
      returnNumber: pr.returnNumber,
      date: pr.returnDate || pr.createdAt,
      poNumber: pr.purchaseOrder?.poNumber || '',
      grnNumber: pr.grn?.grnNumber || '',
      receiptDate: pr.grn?.receiptDate || null,
      items: (pr.items || []).map((i) => ({
        itemName: i.itemName,
        specification: i.specification || '',
        unit: i.unit,
        returnQty: i.returnQty,
        replacedQty: i.replacedQty || 0,
        reason: reasonText(i),
        reasonCode: REASONS[i.rejectionReasonCode] || '',
        rate: i.rate,
        gstPercent: i.gstPercent ?? 0,
        amount: i.amount,
      })),
      subtotal: pr.subtotal,
      isInterState: !!pr.isInterState,
      cgstAmount: pr.cgstAmount,
      sgstAmount: pr.sgstAmount,
      igstAmount: pr.igstAmount,
      totalAmount: pr.totalAmount,
      goodsReturnedOn: pr.dispatchDate || null,
    },
    decision: pr.decision?.type
      ? { type: pr.decision.type, at: pr.decision.at, promisedDate: pr.decision.promisedDate || null, byName: pr.decision.byName || '', remarks: pr.decision.remarks || '' }
      : null,
    debitNote: pr.debitNote ? { number: pr.debitNote.debitNoteNumber, amount: pr.debitNote.totalAmount, date: pr.debitNote.debitNoteDate } : null,
    replacement: { expectedQty: pr.replacement?.expectedQty || 0, receivedQty: pr.replacement?.receivedQty || 0 },
    limits: { maxPromiseDays: 180 },
  };
};

/**
 * The page with the debit note amount the supplier would accept: only what is still owed and still needed on the PO
 * (debitNotePreview, the amount recordDecision raises), not the whole return when part was already re-delivered or
 * is beyond the order
 */
const viewOf = async (pr) => {
  const view = publicView(pr);
  if (view.canDecide) {
    const po = await require('mongoose').model('PurchaseOrder').findById(pr.purchaseOrder?._id || pr.purchaseOrder).select('items').lean();
    view.pr.debitNoteAmount = (await flow.debitNotePreview(pr, po)).totalAmount;
  }
  return view;
};

/** Page data; records that the supplier opened it */
const getPage = async (token) => {
  const pr = await resolve(token);
  const now = new Date();
  const first = !pr.supplierFirstViewedAt;
  await PurchaseReturn.collection.updateOne(
    { _id: pr._id },
    { $set: { supplierLastViewedAt: now, ...(first ? { supplierFirstViewedAt: now } : {}) }, $inc: { supplierViewCount: 1 } }
  );
  if (first && pr.returnStatus !== PR.DRAFT) await flow.log(pr._id, [{ type: 'link_opened', byName: supplierOf(pr).name || undefined, detail: 'Opened the return page' }]);
  return viewOf(pr);
};

const decisionSchema = Joi.object({
  type: Joi.string().valid('replacement', 'debit_note', 'dispute').required().messages({ 'any.required': 'Choose replacement or debit note', 'any.only': 'Choose replacement or debit note' }),
  // #47: why the supplier says the goods are fine
  disputeReason: Joi.when('type', { is: 'dispute', then: Joi.string().trim().min(10).max(1000).required().messages({ 'any.required': 'Please explain why you dispute the rejection', 'string.min': 'Please explain why you dispute the rejection (at least 10 characters)' }), otherwise: Joi.any().strip() }),
  promisedDate: Joi.when('type', {
    is: 'replacement',
    then: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ 'any.required': 'Enter the date the replacement will arrive', 'string.pattern.base': 'Enter the date the replacement will arrive' }),
    otherwise: Joi.any().strip(),
  }),
  // The supplier ticks that it accepts the amount shown
  acceptAmount: Joi.when('type', { is: 'debit_note', then: Joi.boolean().valid(true).required().messages({ 'any.only': 'Please confirm the debit note amount', 'any.required': 'Please confirm the debit note amount' }), otherwise: Joi.any().strip() }),
  contactName: Joi.string().trim().max(100).allow('', null),
  remarks: Joi.string().trim().max(500).allow('', null),
});

const decide = async (token, body) => {
  const { value, error } = decisionSchema.validate(body, { abortEarly: false, stripUnknown: true });
  if (error) {
    const err = ApiError.badRequest(error.details[0].message);
    err.errors = error.details.map((d) => d.message);
    throw err;
  }
  const pr = await resolve(token);
  if (pageState(pr) !== 'awaiting') throw ApiError.badRequest(pr.decision?.type ? 'You have already answered for this return.' : (STATE_MESSAGES[pageState(pr)] || 'This return is not open for an answer.'));
  if (value.type === 'dispute') {
    if (pr.supplierDispute?.at) throw ApiError.badRequest('This rejection was already disputed once; please contact the buyer.');
    await flow.recordDispute(pr._id, { reason: value.disputeReason, byName: value.contactName || pr.supplier?.concernPersonName });
    return viewOf(await flow.loadFull(pr._id));
  }
  await flow.recordDecision(pr._id, { type: value.type, promisedDate: value.promisedDate, remarks: value.remarks, byName: value.contactName || pr.supplier?.concernPersonName }, { via: 'supplier_link' });
  return viewOf(await flow.loadFull(pr._id));
};

module.exports = { getPage, decide, LINK_NOT_FOUND_MESSAGE };
