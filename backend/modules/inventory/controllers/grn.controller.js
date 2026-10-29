const grnService = require('../services/grn.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');
const { showOwnSupplier } = require('../services/inboundParty');

/**
 * GRN Controller
 * Handles HTTP requests for Goods Receipt Notes
 */

/**
 * Create a new GRN
 * POST /admin/inventory/grn
 */
const create = asyncHandler(async (req, res) => {
  const grn = await grnService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('GRN created successfully', grn));
});

/**
 * Get all GRNs with pagination
 * GET /admin/inventory/grn
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await grnService.getAll(req.query);
  res.json(ApiResponse.success('GRNs retrieved successfully', result));
});

/**
 * Get GRN by ID
 * GET /admin/inventory/grn/:id
 */
const getById = asyncHandler(async (req, res) => {
  const grn = await grnService.getById(req.params.id);
  // What the accepted goods are worth in stock (landed: rate + freight share), from the stock ledger
  const stockValue = grn ? await grnService.stockValueOf(grn) : null;
  // The supplier as at receipt (the GRN's copy), not the master as it is now
  const shown = grn ? showOwnSupplier(grn) : grn;
  // What happened to the rejected goods after QC (kept, retested, scrapped, returned, replaced), from the purchase
  // return(s): the QC result itself stays as recorded
  const afterQc = grn ? await require('../services/grnAfterQc').afterQcOf(grn) : null;
  res.json(ApiResponse.success('GRN retrieved successfully', shown ? { ...shown, ...(stockValue ? { stockValue } : {}), afterQc } : shown));
});

/**
 * Update GRN
 * PUT /admin/inventory/grn/:id
 */
const update = asyncHandler(async (req, res) => {
  const grn = await grnService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('GRN updated successfully', grn));
});

/**
 * Soft delete GRN
 * DELETE /admin/inventory/grn/:id
 */
const remove = asyncHandler(async (req, res) => {
  const grn = await grnService.delete(req.params.id, req.user._id);
  res.json(ApiResponse.success('GRN deleted successfully', grn));
});

/**
 * Submit GRN for Quality Check
 * POST /admin/inventory/grn/:id/submit-qc
 */
const submitForQC = asyncHandler(async (req, res) => {
  const grn = await grnService.submitForQC(req.params.id, req.user._id);
  res.json(ApiResponse.success('GRN submitted for quality check', grn));
});

/**
 * Complete Quality Check
 * POST /admin/inventory/grn/:id/complete-qc
 */
const completeQualityCheck = asyncHandler(async (req, res) => {
  const grn = await grnService.completeQualityCheck(req.params.id, req.body, req.user._id);
  res.json(await afterQc(req, grn, 'Quality check completed'));
});

/**
 * Skip Quality Check
 * POST /admin/inventory/grn/:id/skip-qc
 */
const skipQC = asyncHandler(async (req, res) => {
  const grn = await grnService.skipQC(req.params.id, req.user._id);
  res.json(await afterQc(req, grn, 'Quality check skipped'));
});

/**
 * Post GRN to Inventory
 * POST /admin/inventory/grn/:id/post
 */
/** "GRN-… completed: 50 accepted added to stock; 10 rejected: purchase return PR-… created." */
const postedMessage = ({ grn, purchaseReturn, replaced }) => {
  const accepted = grn.items.reduce((s, i) => s + (i.acceptedQty || 0), 0);
  const rejected = grn.items.reduce((s, i) => s + (i.rejectedQty || 0), 0);
  const parts = [accepted > 0 ? `${accepted.toLocaleString('en-IN')} accepted added to stock` : 'nothing added to stock'];
  if (purchaseReturn) parts.push(`${rejected.toLocaleString('en-IN')} rejected: purchase return ${purchaseReturn.returnNumber} created`);
  if (replaced?.length) parts.push(`counted as replacement for ${replaced.join(', ')}`);
  return `${grn.grnNumber} completed: ${parts.join('; ')}.`;
};
const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);

/** After QC (completed / skipped): posted in the same action when the user may post, else it waits (grn.service) */
const afterQc = async (req, qcGrn, done) => {
  const result = await grnService.postAfterQc(req.params.id, req.user._id);
  if (result.posted) return ApiResponse.success(postedMessage(result), { ...plain(result.grn), purchaseReturn: result.purchaseReturn, replaced: result.replaced, posted: true });
  return ApiResponse.success(`${done}. Not posted to stock yet: ${result.postError}`, { ...plain(qcGrn), posted: false, postError: result.postError });
};

const postToInventory = asyncHandler(async (req, res) => {
  const result = await grnService.postToInventory(req.params.id, req.user._id);
  res.json(ApiResponse.success(postedMessage(result), { ...plain(result.grn), purchaseReturn: result.purchaseReturn, replaced: result.replaced }));
});

/**
 * Cancel GRN
 * POST /admin/inventory/grn/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  // mayPost: the route noted whether the user holds grn_post; a posted GRN's cancel needs it (decided by the service)
  const grn = await grnService.cancel(req.params.id, req.user._id, reason, { mayPost: req.mayPost === true });
  const c = grn.cancellation;
  const message = c
    ? `${grn.grnNumber} cancelled: its stock was taken back out (${c.reversed} ledger reversal${c.reversed === 1 ? '' : 's'}) and the PO received quantities recalculated${c.purchaseReturn ? `; purchase return ${c.purchaseReturn} cancelled` : ''}.`
    : 'GRN cancelled';
  res.json(ApiResponse.success(message, grn));
});

/**
 * Amend a cancelled GRN: new draft <number>-1 against the same PO for the cancelled quantities
 * POST /admin/inventory/grn/:id/amend
 */
const amend = asyncHandler(async (req, res) => {
  const grn = await grnService.amend(req.params.id, req.user._id);
  res.status(HTTP_STATUS.CREATED).json(ApiResponse.success(`${grn.grnNumber} created as a draft amendment`, grn));
});

/**
 * Reset QC - Revert GRN from qc_passed/qc_failed back to pending_qc
 * POST /admin/inventory/grn/:id/reset-qc
 */
const resetQC = asyncHandler(async (req, res) => {
  const grn = await grnService.resetQC(req.params.id, req.user._id);
  res.json(ApiResponse.success('GRN QC reset successfully', grn));
});

/**
 * Get GRNs by Purchase Order
 * GET /admin/inventory/grn/by-po/:poId
 */
const getByPurchaseOrder = asyncHandler(async (req, res) => {
  const result = await grnService.getByPurchaseOrder(req.params.poId);
  res.json(ApiResponse.success('GRNs by PO retrieved successfully', result));
});

/**
 * Get GRNs by Supplier
 * GET /admin/inventory/grn/by-supplier/:supplierId
 */
const getBySupplier = asyncHandler(async (req, res) => {
  const result = await grnService.getBySupplier(req.params.supplierId, req.query);
  res.json(ApiResponse.success('GRNs by supplier retrieved successfully', result));
});

/**
 * Get GRNs pending QC
 * GET /admin/inventory/grn/pending-qc
 */
const getPendingQC = asyncHandler(async (req, res) => {
  const result = await grnService.getPendingQC(req.query);
  res.json(ApiResponse.success('GRNs pending QC retrieved successfully', result));
});

/**
 * Get GRNs ready to post
 * GET /admin/inventory/grn/ready-to-post
 */
const getReadyToPost = asyncHandler(async (req, res) => {
  const result = await grnService.getReadyToPost(req.query);
  res.json(ApiResponse.success('GRNs ready to post retrieved successfully', result));
});

/**
 * Get GRN statistics for KPI cards
 * GET /admin/inventory/grn/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await grnService.getStats();
  res.json(ApiResponse.success('GRN statistics retrieved successfully', stats));
});

/** GET …/counts → { total, byStatus: { <status>: n } }: the list's status buttons */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('GRN counts', await grnService.counts()));
});

module.exports = {
  getCounts,
  create,
  getAll,
  getById,
  update,
  remove,
  submitForQC,
  completeQualityCheck,
  skipQC,
  postToInventory,
  cancel,
  amend,
  resetQC,
  getByPurchaseOrder,
  getBySupplier,
  getPendingQC,
  getReadyToPost,
  getStats,
};
