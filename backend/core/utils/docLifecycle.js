const ApiError = require('./ApiError');

/**
 * Document lifecycle (the ERPNext docstatus idea), shared by the purchase / stock documents.
 *
 *   docstatus 0 = Draft      the document can still be edited or deleted; it has no effect yet
 *   docstatus 1 = Submitted  it has taken effect (MR approved, PO approved / sent, RFQ sent, ...): its content is
 *                            frozen; only "allow on submit" fields (remarks, dates) and the bookkeeping that other
 *                            documents keep on it (ordered / received / issued quantities, logs) still change
 *   docstatus 2 = Cancelled  final; a corrected copy is made with "Amend" (PO-2026-0001 -> PO-2026-0001-1)
 *
 * The business statuses (mrStatus, poStatus, ...) stay as they are for the screens and the workflow; docstatus is
 * the integrity layer underneath. Allowed moves: 0 -> 1, 0 -> 2, 1 -> 2 (and staying where it is). Never 1 -> 0
 * and nothing out of 2.
 */
const DOCSTATUS = Object.freeze({ DRAFT: 0, SUBMITTED: 1, CANCELLED: 2 });

// Document number field of each model (used in messages and for the amended number)
const NUMBER_FIELDS = {
  MaterialRequisition: 'requisitionNo',
  VendorRFQ: 'rfqNumber',
  PurchaseOrder: 'poNumber',
  PurchaseReturn: 'returnNumber',
  DebitNote: 'debitNoteNumber',
  GRN: 'grnNumber',
  MaterialIssue: 'issueNumber',
  StockAdjustment: 'adjustmentNumber',
  JobWorkChallan: 'challanNumber',
};
const ANY_NUMBER_FIELDS = [...new Set(Object.values(NUMBER_FIELDS))];

/**
 * docstatus a document should have from its business status. Used by the backfill and as the value of
 * documents saved before docstatus existed (field missing).
 */
const DOCSTATUS_FROM_STATUS = {
  MaterialRequisition: (d) => {
    if (d.mrStatus === 'cancelled') return 2;
    if (['approved', 'fulfilled'].includes(d.mrStatus)) return 1;
    // partially_fulfilled also happens before approval (older review flow): submitted only once approved
    if (d.mrStatus === 'partially_fulfilled' && d.approvedAt) return 1;
    return 0;
  },
  VendorRFQ: (d) => (d.rfqStatus === 'cancelled' ? 2 : d.rfqStatus === 'draft' || !d.rfqStatus ? 0 : 1),
  PurchaseOrder: (d) => {
    if (d.poStatus === 'cancelled') return 2;
    if (['approved', 'sent_to_vendor', 'acknowledged', 'supplier_rejected', 'partially_received', 'received', 'closed'].includes(d.poStatus)) return 1;
    // A revision being prepared (draft / pending approval) is still the order the supplier has: stays submitted
    return (d.revision || 0) > 0 ? 1 : 0;
  },
  PurchaseReturn: (d) => (d.returnStatus === 'cancelled' ? 2 : ['draft', 'submitted'].includes(d.returnStatus) || !d.returnStatus ? 0 : 1),
  DebitNote: (d) => {
    if (d.debitNoteStatus === 'cancelled') return 2;
    if (['accepted', 'partially_settled', 'settled'].includes(d.debitNoteStatus)) return 1;
    // Disputed after the supplier had accepted it: still in effect
    if (d.debitNoteStatus === 'disputed' && d.vendorAcknowledgedAt) return 1;
    return 0;
  },
  GRN: (d) => (d.grnStatus === 'cancelled' ? 2 : d.grnStatus === 'posted' ? 1 : 0),
  MaterialIssue: (d) => (d.issueStatus === 'cancelled' ? 2 : ['issued', 'partially_returned', 'returned'].includes(d.issueStatus) ? 1 : 0),
  StockAdjustment: (d) => (d.adjustmentStatus === 'cancelled' ? 2 : d.adjustmentStatus === 'posted' ? 1 : 0),
  JobWorkChallan: (d) => (d.challanStatus === 'cancelled' ? 2 : d.challanStatus === 'draft' || !d.challanStatus ? 0 : 1),
};

const modelNameOf = (docOrModel) => docOrModel?.modelName || docOrModel?.constructor?.modelName || null;

/** The document's number (PO-2026-0001, MR-2026-0003, ...) for messages */
const numberOf = (doc, modelName) => {
  const field = NUMBER_FIELDS[modelName || modelNameOf(doc)];
  if (field && doc?.[field]) return doc[field];
  const any = ANY_NUMBER_FIELDS.find((f) => doc?.[f]);
  return any ? doc[any] : 'This document';
};

/** docstatus of a document; one saved before docstatus existed gets the value its business status implies */
const docstatusOf = (doc, modelName) => {
  if (doc && Number.isInteger(doc.docstatus)) return doc.docstatus;
  const rule = DOCSTATUS_FROM_STATUS[modelName || modelNameOf(doc)];
  return rule && doc ? rule(doc) : DOCSTATUS.DRAFT;
};

const isLegalMove = (from, to) => from === to || (from === 0 && (to === 1 || to === 2)) || (from === 1 && to === 2);

/** Refuse 1 -> 0 and anything out of 2 (ERPNext check_docstatus_transition) */
const assertTransition = (from, to, label = 'This document') => {
  const froms = Array.isArray(from) ? from : [from];
  froms.forEach((f) => {
    if (isLegalMove(f, to)) return;
    if (f === 2) throw ApiError.badRequest(`${label} is cancelled; it cannot be changed any more. Amend it to make a corrected copy.`);
    throw ApiError.badRequest(`${label} is submitted; it cannot go back to draft. Cancel and amend it to change it.`);
  });
};

/**
 * Throw unless the document may be edited: drafts always; submitted documents only when every changed field is
 * an "allow on submit" field (ERPNext validate_update_after_submit); cancelled documents never.
 * @param {Object} doc
 * @param {Object} options - label (number for the message), modelName, allowOnSubmit: [field], changes: [field],
 *                           canAmend (false for documents without an Amend action: the message then says so)
 */
const assertEditable = (doc, { label, modelName, allowOnSubmit = [], changes, canAmend = true } = {}) => {
  const status = docstatusOf(doc, modelName);
  if (status === DOCSTATUS.DRAFT) return;
  const name = label || numberOf(doc, modelName);
  if (status === DOCSTATUS.CANCELLED) {
    throw ApiError.badRequest(`${name} is cancelled; it cannot be changed.${canAmend ? ' Amend it to make a corrected copy.' : ''}`);
  }
  const changed = (changes || []).filter(Boolean);
  if (allowOnSubmit.length && changed.length && changed.every((f) => allowOnSubmit.includes(f))) return;
  throw ApiError.badRequest(canAmend
    ? `${name} is submitted; cancel and amend it to change it.`
    : `${name} is submitted, so it can no longer be changed.`);
};

/** Filter part matching the given docstatus value(s); documents without the field (not backfilled yet) match too */
const docstatusFilter = (from) => ({ docstatus: { $in: [...(Array.isArray(from) ? from : [from]), null] } });

/**
 * Move a document's docstatus with one conditional update (two clicks / two users cannot both apply it).
 * @param {Model} Model
 * @param {*} id
 * @param {number|number[]} from - docstatus the document must have now
 * @param {number} to
 * @param {Object} extraSet - more fields to $set in the same write
 * @param {ClientSession} session
 * @param {Object} options - filter (more conditions, e.g. the business status), update (more operators, e.g. $push),
 *                           label (for messages), conflictMessage, error (ApiError to throw instead when nothing matched)
 * @returns {Promise<Document>} the updated document
 */
const transitionDocstatus = async (Model, id, from, to, extraSet = {}, session = null, options = {}) => {
  const label = options.label || 'This document';
  assertTransition(from, to, label);
  const { $set: moreSet, ...otherOps } = options.update || {};
  const doc = await Model.findOneAndUpdate(
    { _id: id, ...docstatusFilter(from), ...(options.filter || {}) },
    { ...otherOps, $set: { ...(moreSet || {}), ...extraSet, docstatus: to } },
    { new: true, ...(session ? { session } : {}) }
  );
  if (!doc) throw options.error || ApiError.conflict(options.conflictMessage || `${label} changed in the meantime. Reload and try again.`);
  return doc;
};

/** Number of an amendment: PO-2026-0001 -> PO-2026-0001-1 -> PO-2026-0001-2 (ERPNext _set_amended_name) */
const amendName = (number) => {
  const text = String(number || '').trim();
  const match = text.match(/^(.+-\d{4}-\d+)-(\d+)$/);
  return match ? `${match[1]}-${Number(match[2]) + 1}` : `${text}-1`;
};

// What an amendment does not copy: workflow / approval / sending history and the quantities other documents
// recorded on the original (they belong to the cancelled document)
const AMEND_OMIT = {
  common: ['_id', '__v', 'id', 'createdAt', 'updatedAt', 'docstatus', 'amendedFrom', 'status', 'createdBy', 'updatedBy'],
  MaterialRequisition: {
    fields: ['mrStatus', 'submittedAt', 'approvedBy', 'approvedAt', 'rejectedBy', 'rejectedAt', 'rejectionReason', 'approvalComment',
      'reviewStartedAt', 'reviewedBy', 'reviewHistory', 'purchaseOrders', 'materialIssues', 'rfqLock',
      'cancelReason', 'cancelledBy', 'cancelledAt', 'closedAt', 'closedBy', 'closeReason', 'awaitingRfqSend', 'rejectedOpen', 'linesInReview', 'sentForRfqAt', 'sentForRfqBy',
      // The order increase the original made (it grew the Job Card; its cancel shrank it back): the copy made none.
      // supplementaryReason stays: a supplementary MR keeps its reason (wastage / re-order stay outside the paper limit)
      'orderIncrease'],
    // A fresh draft: no review, send-for-RFQ state or rejection history on its lines
    lines: ['_id', 'issuedQty', 'poQty', 'reorderedQty', 'review', 'rfqSendPending', 'rfqSentAt', 'stockAtReview', 'rejectionLog'],
  },
  PurchaseOrder: {
    fields: ['poStatus', 'submittedAt', 'approvedBy', 'approvedAt', 'rejectedBy', 'rejectedAt', 'rejectionReason', 'sentToVendorAt',
      'sentVia', 'waTo', 'waStatus', 'waMessageId', 'waError', 'waSentAt', 'waDeliveredAt', 'waReadAt', 'waCount', 'emailTo',
      'emailStatus', 'emailError', 'emailSentAt', 'emailCount', 'supplierFirstViewedAt', 'supplierLastViewedAt', 'supplierViewCount',
      'supplierResponse', 'confirmedDeliveryDate', 'communicationLog', 'vendorAcknowledgedAt', 'revision', 'revisionReason', 'revisedAt',
      'revisedBy', 'revisions', 'vendorReferenceNo', 'cancelledBy', 'cancelledAt', 'cancellationReason', 'grns',
      'isFullyReceived', 'isPartiallyReceived', 'receivedValue', 'hold', 'holdHistory'],
    lines: ['_id', 'receivedQty', 'pendingQty', 'shortClosedQty'],
  },
  // The amendment is a fresh draft: not sent to QC yet (the rest of its QC / posting state is reset by grn.service)
  GRN: {
    fields: ['qcSubmittedAt', 'qcSubmittedBy'],
    lines: ['_id'],
  },
};

/** Plain copy of a document for its amendment (no ids, no workflow state, no derived quantities) */
const amendmentCopy = (modelName, original) => {
  const plain = typeof original.toObject === 'function' ? original.toObject({ depopulate: true, virtuals: false }) : { ...original };
  const config = AMEND_OMIT[modelName] || { fields: [], lines: ['_id'] };
  const copy = { ...plain };
  [...AMEND_OMIT.common, ...config.fields].forEach((f) => delete copy[f]);
  if (Array.isArray(copy.items)) {
    copy.items = copy.items.map((line) => {
      const next = { ...line };
      config.lines.forEach((f) => delete next[f]);
      return next;
    });
  }
  return copy;
};

/**
 * Create the amendment of a cancelled document: a draft copy (docstatus 0) numbered <number>-N, with
 * amendedFrom pointing at the original. A cancelled document is amended once (amend the amendment after
 * cancelling it, for the next correction).
 * @param {Model} Model
 * @param {Document|Object} original - the cancelled document
 * @param {Object} overrides - fields to set on the copy (e.g. createdBy, recalculated amounts)
 * @param {ClientSession} session
 * @returns {Promise<Document>} the new draft
 */
/** Throw unless the document is cancelled and not amended yet (checked first by services, again on create) */
const assertAmendable = async (Model, original, session = null) => {
  const modelName = Model.modelName;
  const numberField = NUMBER_FIELDS[modelName];
  const label = numberOf(original, modelName);
  if (docstatusOf(original, modelName) !== DOCSTATUS.CANCELLED) {
    throw ApiError.badRequest(`${label} is not cancelled. Only a cancelled document can be amended.`);
  }
  const existingQuery = Model.findOne({ amendedFrom: original._id, status: { $ne: 2 } }).select(numberField || '_id').lean();
  if (session) existingQuery.session(session);
  const existing = await existingQuery;
  if (existing) throw ApiError.badRequest(`${label} was already amended as ${existing[numberField] || existing._id}.`);
};

const createAmendment = async (Model, original, overrides = {}, session = null) => {
  const modelName = Model.modelName;
  const numberField = NUMBER_FIELDS[modelName];
  await assertAmendable(Model, original, session);

  // Next free amended number (normally the first try)
  let number = amendName(original[numberField]);
  for (let i = 0; i < 50; i += 1) {
    const takenQuery = Model.exists({ [numberField]: number });
    if (session) takenQuery.session(session);
    // eslint-disable-next-line no-await-in-loop
    if (!(await takenQuery)) break;
    number = amendName(number);
  }

  const [created] = await Model.create([{
    ...amendmentCopy(modelName, original),
    ...overrides,
    [numberField]: number,
    docstatus: DOCSTATUS.DRAFT,
    amendedFrom: original._id,
    status: 1,
  }], session ? { session } : {});
  return created;
};

/** Schema fields every lifecycle document gets (added to the models) */
const lifecycleFields = (modelName) => ({
  // 0 = draft, 1 = submitted (in effect), 2 = cancelled; see core/utils/docLifecycle.js
  docstatus: { type: Number, enum: [0, 1, 2], default: 0 },
  // The cancelled document this one amends (its number is <that number>-N)
  amendedFrom: { type: require('mongoose').Schema.Types.ObjectId, ref: modelName },
});

module.exports = {
  DOCSTATUS,
  NUMBER_FIELDS,
  DOCSTATUS_FROM_STATUS,
  numberOf,
  docstatusOf,
  isLegalMove,
  assertTransition,
  assertEditable,
  docstatusFilter,
  transitionDocstatus,
  amendName,
  amendmentCopy,
  assertAmendable,
  createAmendment,
  lifecycleFields,
};
