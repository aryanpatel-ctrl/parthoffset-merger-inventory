const debitNoteService = require('../services/debitNote.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { showOwnSupplier } = require('../services/inboundParty');

/**
 * Debit Note Controller
 * Handles HTTP requests for debit notes
 */

/**
 * Get all debit notes with pagination
 * GET /admin/inventory/debit-note
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await debitNoteService.getAll(req.query);
  res.json(ApiResponse.success('Debit notes retrieved successfully', result));
});

/**
 * Get debit note by ID
 * GET /admin/inventory/debit-note/:id
 */
const getById = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.getById(req.params.id);
  const doc = dn && typeof dn.toObject === 'function' ? dn.toObject({ virtuals: true }) : dn;
  // What was bought to replace the goods (re-order MR -> RFQ -> PO -> GRN), shown on the debit note
  const replacement = doc ? await debitNoteService.replacementOf(doc) : null;
  // The supplier as on the debit note (name, GSTIN, email it was raised for), not the master as it is now
  res.json(ApiResponse.success('Debit note retrieved successfully', doc ? { ...showOwnSupplier(doc, { withEmail: true }), replacement } : doc));
});

/**
 * Create debit note
 * POST /admin/inventory/debit-note
 */
const create = asyncHandler(async () => {
  // Debit notes come only from a purchase return, when the supplier (or staff for them) chooses "debit note"
  throw ApiError.badRequest('Debit notes are raised automatically from a purchase return when the supplier chooses a debit note. Open the purchase return to record the decision.');
});

/**
 * Update debit note
 * PUT /admin/inventory/debit-note/:id
 */
const update = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Debit note updated successfully', dn));
});

/**
 * Delete debit note (soft delete)
 * DELETE /admin/inventory/debit-note/:id
 */
const remove = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.delete(req.params.id, req.user._id);
  res.json(ApiResponse.success('Debit note deleted successfully', dn));
});

/**
 * Send debit note to vendor
 * POST /admin/inventory/debit-note/:id/send
 */
const send = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.send(req.params.id, req.user._id);
  res.json(ApiResponse.success('Debit note sent to vendor', dn));
});

/**
 * Record vendor acceptance
 * POST /admin/inventory/debit-note/:id/accept
 */
const accept = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.recordAcceptance(req.params.id, req.user._id);
  res.json(ApiResponse.success('Vendor acceptance recorded', dn));
});

/**
 * Record settlement
 * POST /admin/inventory/debit-note/:id/settle
 */
const settle = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.recordSettlement(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Settlement recorded', dn));
});

/**
 * Mark as disputed
 * POST /admin/inventory/debit-note/:id/dispute
 */
const dispute = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const dn = await debitNoteService.markDisputed(req.params.id, reason, req.user._id);
  res.json(ApiResponse.success('Debit note marked as disputed', dn));
});

/**
 * Settle a dispute: accept (the supplier agreed) or cancel (withdraw; its purchase return opens again)
 * POST /admin/inventory/debit-note/:id/resolve-dispute { action: 'accept' | 'cancel', reason }
 */
const resolveDispute = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.resolveDispute(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success(req.body.action === 'accept'
    ? 'Dispute settled: the debit note is accepted again'
    : `Debit note cancelled${dn.purchaseReturn ? '; its purchase return is open again for the supplier\'s decision' : ''}`, dn));
});

/**
 * Cancel debit note
 * POST /admin/inventory/debit-note/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const dn = await debitNoteService.cancel(req.params.id, reason, req.user._id);
  res.json(ApiResponse.success('Debit note cancelled', dn));
});

/**
 * Get pending debit notes
 * GET /admin/inventory/debit-note/pending
 */
const getPending = asyncHandler(async (req, res) => {
  const result = await debitNoteService.getPending(req.query);
  res.json(ApiResponse.success('Pending debit notes retrieved', result));
});

/**
 * Get debit notes by vendor
 * GET /admin/inventory/debit-note/by-vendor/:vendorId
 */
const getByVendor = asyncHandler(async (req, res) => {
  const result = await debitNoteService.getByVendor(req.params.vendorId, req.query);
  res.json(ApiResponse.success('Debit notes by vendor retrieved', result));
});

/**
 * Get debit note by purchase return
 * GET /admin/inventory/debit-note/by-purchase-return/:prId
 */
const getByPurchaseReturn = asyncHandler(async (req, res) => {
  const dn = await debitNoteService.getByPurchaseReturn(req.params.prId);
  res.json(ApiResponse.success('Debit note retrieved', dn));
});

/**
 * Get statistics
 * GET /admin/inventory/debit-note/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await debitNoteService.getStats();
  res.json(ApiResponse.success('Debit note statistics retrieved', stats));
});

/** GET …/counts → { total, byStatus: { <status>: n } }: the list's status buttons */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Debit note counts', await debitNoteService.counts()));
});

module.exports = {
  getCounts,
  resolveDispute,
  getAll,
  getById,
  create,
  update,
  remove,
  send,
  accept,
  settle,
  dispute,
  cancel,
  getPending,
  getByVendor,
  getByPurchaseReturn,
  getStats,
};
