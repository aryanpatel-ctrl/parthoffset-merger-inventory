const purchaseReturnService = require('../services/purchaseReturn.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const flow = require('../services/purchaseReturnFlow.service');
const { PurchaseReturn, PurchaseOrder } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { assertEditable } = require('../../../core/utils/docLifecycle');
const { showOwnSupplier } = require('../services/inboundParty');

/**
 * Purchase Return Controller
 * Handles HTTP requests for purchase returns
 */

/**
 * Get all purchase returns with pagination
 * GET /admin/inventory/purchase-return
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await purchaseReturnService.getAll(req.query);
  res.json(ApiResponse.success('Purchase returns retrieved successfully', result));
});

/**
 * Get purchase return by ID
 * GET /admin/inventory/purchase-return/:id
 */
const getById = asyncHandler(async (req, res) => {
  const pr = await purchaseReturnService.getById(req.params.id);
  // The supplier as on the return (its copy), not the master as it is now; the email to reach it stays live
  res.json(ApiResponse.success('Purchase return retrieved successfully', showOwnSupplier(pr)));
});

/**
 * Update purchase return
 * PUT /admin/inventory/purchase-return/:id
 */
const update = asyncHandler(async (req, res) => {
  // Quantities, rates and reasons come from the GRN's QC; only the remarks can change (also once sent: an
  // "allow on submit" field), never on a cancelled return
  const current = await PurchaseReturn.findOne({ _id: req.params.id, status: { $ne: 2 } }).select('returnNumber returnStatus docstatus').lean();
  if (!current) throw ApiError.notFound('Purchase return not found');
  assertEditable(current, { modelName: 'PurchaseReturn', allowOnSubmit: ['remarks'], changes: ['remarks'], canAmend: false });
  const r = await PurchaseReturn.updateOne({ _id: req.params.id, docstatus: { $ne: 2 } }, { $set: { remarks: String(req.body?.remarks ?? '').trim(), updatedBy: req.user._id } });
  if (!r.matchedCount) throw ApiError.notFound('Purchase return not found');
  res.json(ApiResponse.success('Remarks saved', await flow.loadFull(req.params.id)));
});

/**
 * Delete purchase return (soft delete)
 * DELETE /admin/inventory/purchase-return/:id
 */
const remove = asyncHandler(async () => {
  // A return is part of the GRN's record: it is cancelled (before sending), never deleted
  throw ApiError.badRequest('A purchase return cannot be deleted. Use Cancel (before it is sent to the supplier).');
});

/**
 * Send to vendor
 * POST /admin/inventory/purchase-return/:id/send-to-vendor
 */
const sendToVendor = asyncHandler(async (req, res) => {
  const { pr, email } = await flow.sendToSupplier(req.params.id, req.user._id, { sendVia: req.body?.sendVia || 'email', note: req.body?.note });
  const message = !email
    ? 'Marked as sent. Share the return link with the supplier, or record its answer.'
    : email.success ? `Return emailed to ${email.email}. The supplier can now choose replacement or debit note.` : `Marked as sent, but the email failed: ${email.error}. Use "Email again".`;
  res.json(ApiResponse.success(message, { ...pr, emailResult: email }));
});

/** GET /:id/full - the return with everything the screen needs */
const getFull = asyncHandler(async (req, res) => {
  const pr = await flow.loadFull(req.params.id);
  // Proposed charge recovery for a debit note (the PO's freight share on the rejected goods), editable on screen
  let proposedRecoveredCharges = { freight: 0, unloading: 0 };
  // ...and what the debit note would be raised at for the goods (the decision dialog shows it)
  let debitNotePreview = null;
  if (pr && pr.purchaseOrder && !pr.decision?.type) {
    const po = await PurchaseOrder.findById(pr.purchaseOrder._id || pr.purchaseOrder).select('items freightCharges').lean();
    if (po) proposedRecoveredCharges = flow.proposedRecoveredCharges(pr, po, (pr.items || []).map((item) => ({ item, qty: Math.max(0, (item.returnQty || 0) - (item.replacedQty || 0)) })));
    debitNotePreview = await flow.debitNotePreview(pr, po);
  }
  res.json(ApiResponse.success('Purchase return', { ...showOwnSupplier(pr), proposedRecoveredCharges, debitNotePreview }));
});

/** POST /:id/resend-email */
const resendEmail = asyncHandler(async (req, res) => {
  const result = await flow.resendEmail(req.params.id, req.user._id);
  res.json(ApiResponse.success(`Return emailed again to ${result.email}`, result));
});

/** GET /:id/supplier-link */
const getSupplierLink = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Supplier link', await flow.getSupplierLink(req.params.id, req.user._id)));
});

/** POST /:id/decision { type, promisedDate?, remarks?, byName? } - the supplier answered by phone / email */
const recordDecision = asyncHandler(async (req, res) => {
  const pr = await flow.recordDecision(req.params.id, req.body, { via: 'staff', userId: req.user._id });
  const message = pr.decision.type === 'replacement'
    ? 'Replacement recorded. The quantity stays open on the PO until the replacement goods are received.'
    : `Debit note ${pr.debitNote?.debitNoteNumber} raised for ₹${Number(pr.debitNote?.totalAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}; urgent ${pr.urgentRequisition?.requisitionNo} created to buy elsewhere.`;
  res.json(ApiResponse.success(message, pr));
});

/** POST /:id/switch-to-debit-note { reason } */
const switchToDebitNote = asyncHandler(async (req, res) => {
  const pr = await flow.switchToDebitNote(req.params.id, req.user._id, req.body?.reason);
  res.json(ApiResponse.success(`Switched to debit note ${pr.debitNote?.debitNoteNumber}; urgent ${pr.urgentRequisition?.requisitionNo} created to buy elsewhere.`, pr));
});

/** POST /:id/remind */
const remindReplacement = asyncHandler(async (req, res) => {
  const result = await flow.remindReplacement(req.params.id, req.user._id);
  res.json(ApiResponse.success(`Reminder emailed to ${result.email}`, result));
});

/** POST /:id/goods-returned { dispatchDate, dispatchChallanNo, vehicleNumber, transporterName, lrNumber } */
const recordGoodsReturned = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Goods sent back recorded', await flow.recordGoodsReturned(req.params.id, req.user._id, req.body || {})));
});

/**
 * Cancel purchase return (not sent yet)
 * POST /admin/inventory/purchase-return/:id/cancel { reason, disposition: 'kept' | 'scrapped' }
 */
/**
 * Review of rejected goods / retest result
 * POST /admin/inventory/purchase-return/:id/review { lines: [{ lineId, keep, retest, scrap }], note }
 * POST /admin/inventory/purchase-return/:id/retest-result { lines: [{ lineId, passed, failed }], note }
 */
const review = asyncHandler(async (req, res) => {
  const pr = await flow.reviewRejected(req.params.id, req.user._id, req.body);
  res.json(ApiResponse.success(pr.returnStatus === 'closed' ? 'Reviewed: nothing is left to return, the return is closed' : 'Reviewed', pr));
});
const retestResult = asyncHandler(async (req, res) => {
  const pr = await flow.recordRetestResult(req.params.id, req.user._id, req.body);
  res.json(ApiResponse.success(pr.returnStatus === 'closed' ? 'Retest recorded: nothing is left to return, the return is closed' : 'Retest recorded', pr));
});

const cancel = asyncHandler(async (req, res) => {
  const pr = await flow.cancel(req.params.id, req.user._id, req.body?.reason, req.body?.disposition);
  res.json(ApiResponse.success(req.body?.disposition === 'kept' ? 'Purchase return cancelled; the goods were taken into stock' : 'Purchase return cancelled; the PO no longer waits for the scrapped quantity', pr));
});

/**
 * Get pending purchase returns
 * GET /admin/inventory/purchase-return/pending
 */
const getPending = asyncHandler(async (req, res) => {
  const result = await purchaseReturnService.getPending(req.query);
  res.json(ApiResponse.success('Pending purchase returns retrieved', result));
});

/**
 * Get purchase returns by GRN
 * GET /admin/inventory/purchase-return/by-grn/:grnId
 */
const getByGRN = asyncHandler(async (req, res) => {
  const result = await purchaseReturnService.getByGRN(req.params.grnId);
  res.json(ApiResponse.success('Purchase returns by GRN retrieved', result));
});

/**
 * Get purchase returns by supplier
 * GET /admin/inventory/purchase-return/by-supplier/:supplierId
 */
const getBySupplier = asyncHandler(async (req, res) => {
  const result = await purchaseReturnService.getBySupplier(req.params.supplierId, req.query);
  res.json(ApiResponse.success('Purchase returns by supplier retrieved', result));
});

/**
 * Get statistics
 * GET /admin/inventory/purchase-return/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await purchaseReturnService.getStats();
  res.json(ApiResponse.success('Purchase return statistics retrieved', stats));
});

/**
 * Check if can create from GRN
 * GET /admin/inventory/purchase-return/can-create/:grnId
 */
const canCreateFromGRN = asyncHandler(async (req, res) => {
  const result = await purchaseReturnService.canCreateFromGRN(req.params.grnId);
  res.json(ApiResponse.success('Check completed', result));
});

/** GET …/counts → { total, byStatus: { <status>: n } }: the list's status buttons */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Purchase return counts', await purchaseReturnService.counts()));
});

module.exports = {
  getCounts,
  review,
  retestResult,
  getFull,
  resendEmail,
  getSupplierLink,
  recordDecision,
  switchToDebitNote,
  remindReplacement,
  recordGoodsReturned,
  getAll,
  getById,
  update,
  remove,
  sendToVendor,
  cancel,
  getPending,
  getByGRN,
  getBySupplier,
  getStats,
  canCreateFromGRN,
};
