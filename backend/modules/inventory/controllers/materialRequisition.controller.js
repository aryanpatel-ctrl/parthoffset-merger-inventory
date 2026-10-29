const materialRequisitionService = require('../services/materialRequisition.service');
const planning = require('../services/mrPlanning.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Material Requisition Controller
 * Handles HTTP requests for material requisitions
 */

/**
 * Create a new material requisition
 * POST /admin/inventory/material-requisition
 */
const create = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Material requisition created successfully', mr));
});

/**
 * Get all material requisitions with pagination
 * GET /admin/inventory/material-requisition
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getAll(req.query);
  res.json(ApiResponse.success('Material requisitions retrieved successfully', result));
});

/**
 * Get material requisition by ID
 * GET /admin/inventory/material-requisition/:id
 */
const getById = asyncHandler(async (req, res) => {
  const found = await materialRequisitionService.getById(req.params.id);
  const mr = found && typeof found.toObject === 'function' ? found.toObject({ virtuals: true }) : found;
  // replacedQty per line: the part its debit-note re-order MRs cover (worked out from them, never stored here)
  if (mr) {
    const reorderCover = require('../services/reorderCover');
    mr.items = reorderCover.itemsWithCover(mr, await reorderCover.coverOfMr(mr));
  }
  res.json(ApiResponse.success('Material requisition retrieved successfully', mr));
});

/**
 * Update material requisition
 * PUT /admin/inventory/material-requisition/:id
 */
const update = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Material requisition updated successfully', mr));
});

/**
 * Soft delete material requisition
 * DELETE /admin/inventory/material-requisition/:id
 */
const remove = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.delete(req.params.id, req.user._id);
  res.json(ApiResponse.success('Material requisition deleted successfully', mr));
});

/**
 * Submit MR for approval
 * POST /admin/inventory/material-requisition/:id/submit
 */
const submitForApproval = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.submitForApproval(req.params.id, req.user._id);
  res.json(ApiResponse.success('Material requisition submitted for approval', mr));
});

/**
 * Get stock review data for an MR in under_review status
 * GET /admin/inventory/material-requisition/:id/stock-review
 */
const getStockReviewData = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getStockReviewData(req.params.id);
  res.json(ApiResponse.success('Stock review data retrieved', result));
});

/**
 * Approve MR (only from under_review status)
 * POST /admin/inventory/material-requisition/:id/approve
 */
const approve = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.approve(req.params.id, req.user._id, req.body.comment, { reviewVersion: req.body.reviewVersion });
  const shortCount = result.stockShortfalls.length;
  const message = shortCount
    ? `Material requisition approved. ${shortCount} item(s) are short in stock: send them for RFQ in step 3 (Approved).`
    : 'Material requisition approved. Stock is available: ready for Material Issue.';
  res.json(ApiResponse.success(message, result));
});

/**
 * Decide line by line: approve (in full or less), reject or hold each item; on an approved MR, its held items
 * POST /admin/inventory/material-requisition/:id/review-lines
 */
const reviewLines = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.reviewLines(req.params.id, req.user._id, req.body);
  const { approved, hold, rejected } = result.counts;
  const parts = [approved && `${approved} approved`, hold && `${hold} on hold`, rejected && `${rejected} rejected`].filter(Boolean).join(', ');
  const message = {
    approved: `Material requisition approved (${parts}).${result.stockShortfalls.length ? ` ${result.stockShortfalls.length} item(s) are short in stock: send them for RFQ in step 3 (Approved).` : ''}`,
    held: `Every item is on hold: the MR stays in review until they are released (${parts}).`,
    rejected: 'Every item was rejected: the MR went back to the requester.',
    released: `Held items decided (${parts}).`,
  }[result.outcome];
  res.json(ApiResponse.success(message, result));
});

/**
 * Edit decisions on an approved MR: PUT /admin/inventory/material-requisition/:id/review-lines/edit
 * { lines: [{ lineId, decision, approvedQty?, reason? }], reviewVersion }
 */
const editDecisions = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.editDecisions(req.params.id, req.user._id, req.body);
  const n = result.changed;
  const message = result.outcome === 'rejected'
    ? 'Every item is rejected now: the MR went back to the requester.'
    : `${n} decision${n === 1 ? '' : 's'} changed.`;
  res.json(ApiResponse.success(message, result));
});

/**
 * What Edit decisions may change: GET /admin/inventory/material-requisition/:id/decision-locks
 */
const getDecisionLocks = asyncHandler(async (req, res) => {
  const locks = await materialRequisitionService.decisionLocks(req.params.id, req.user._id);
  res.json(ApiResponse.success('Decision locks', locks));
});

/**
 * Send back to Review (buyer): POST /admin/inventory/material-requisition/:id/send-back { lineIds? | itemType?, reason }
 */
/** Line ids from a body (validated: a list, or one id on its own); null when none was given */
const lineIdsOf = (value) => {
  if (value === undefined || value === null) return null;
  return (Array.isArray(value) ? value : [value]).slice(0, 500).map(String);
};

const sendBackToReview = asyncHandler(async (req, res) => {
  const { lineIds, itemType, reason } = req.body || {};
  const ids = lineIdsOf(lineIds);
  const mr = await materialRequisitionService.sendBackToReview(req.params.id, req.user._id, {
    lineIds: ids && ids.length ? ids : null,
    itemType: typeof itemType === 'string' && /^[a-z]{2,20}$/.test(itemType) ? itemType : null,
    reason,
  });
  res.json(ApiResponse.success(`Sent back to Review: ${mr.requisitionNo} waits for the approver's decision.`, mr));
});

/**
 * Undo send (approver): POST /admin/inventory/material-requisition/:id/undo-send { lineIds }
 */
const undoSendForRfq = asyncHandler(async (req, res) => {
  const lineIds = lineIdsOf(req.body?.lineIds) || [];
  const mr = await materialRequisitionService.undoSendForRfq(req.params.id, req.user._id, { lineIds });
  res.json(ApiResponse.success('Taken back: not sent for RFQ any more.', mr));
});

/**
 * Rejected items on an approved MR: resubmit (changed) for review, or accept the rejection
 * POST /admin/inventory/material-requisition/:id/rejected-lines  { lines: [{ lineId, action, quantity?, ... }] }
 */
const resolveRejectedLines = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.resolveRejectedLines(req.params.id, req.user._id, req.body || {});
  const waiting = mr.linesInReview || 0;
  res.json(ApiResponse.success(waiting ? `${mr.requisitionNo}: ${waiting} item(s) sent back for review.` : `${mr.requisitionNo}: rejection accepted.`, mr));
});

/**
 * Send an approved MR for RFQ (it then shows on the RFQ list, "Waiting for RFQ")
 * POST /admin/inventory/material-requisition/:id/send-for-rfq
 */
const sendForRfq = asyncHandler(async (req, res) => {
  // A single id sends that line only; no ids (or an empty list): every line waiting to be sent
  const ids = lineIdsOf(req.body?.lineIds);
  const lineIds = ids && ids.length ? ids : null;
  const mr = await materialRequisitionService.sendForRfq(req.params.id, req.user._id, { lineIds });
  res.json(ApiResponse.success(lineIds ? 'Sent for RFQ: it is now waiting on the RFQ page.' : `${mr.requisitionNo} sent for RFQ: it is now waiting on the RFQ page.`, mr));
});

/**
 * Reject MR
 * POST /admin/inventory/material-requisition/:id/reject
 */
const reject = asyncHandler(async (req, res) => {
  const { reason, reviewVersion } = req.body;
  const mr = await materialRequisitionService.reject(req.params.id, req.user._id, reason, { reviewVersion });
  res.json(ApiResponse.success('Material requisition rejected', mr));
});

/**
 * Cancel MR
 * POST /admin/inventory/material-requisition/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const mr = await materialRequisitionService.cancel(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Material requisition cancelled', mr));
});

/**
 * Amend a cancelled MR (new draft <number>-1 that replaces it)
 * POST /admin/inventory/material-requisition/:id/amend
 */
const amend = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.amend(req.params.id, req.user._id);
  res.status(HTTP_STATUS.CREATED).json(ApiResponse.success(`Amendment ${mr.requisitionNo} created as a draft`, mr));
});

/**
 * Get pending approvals
 * GET /admin/inventory/material-requisition/pending-approvals
 */
const getPendingApprovals = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getPendingApprovals(req.query);
  res.json(ApiResponse.success('Pending approvals retrieved successfully', result));
});

/**
 * Review queue for approvers
 * GET /admin/inventory/material-requisition/review-queue
 */
const getReviewQueue = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getReviewQueue(req.query);
  res.json(ApiResponse.success('Review queue retrieved successfully', result));
});

/**
 * RFQ plan for an MR (how much of each item still needs an RFQ)
 * GET /admin/inventory/material-requisition/:id/rfq-plan
 */
const getRfqPlan = asyncHandler(async (req, res) => {
  // With each item's projected stock (MR page, Inventory › Review): the MR's own screens read one source
  const plan = await planning.getRfqPlan(req.params.id, { withProjected: true });
  res.json(ApiResponse.success('RFQ plan retrieved successfully', plan));
});

/**
 * Linked documents of an MR (counts + numbers) for the document page's Connections tab
 * GET /admin/inventory/material-requisition/:id/connections
 */
const getConnections = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getConnections(req.params.id);
  res.json(ApiResponse.success('Linked documents retrieved successfully', result));
});

/**
 * Review KPI counts
 * GET /admin/inventory/material-requisition/review-stats
 */
const getReviewStats = asyncHandler(async (req, res) => {
  const stats = await materialRequisitionService.getReviewStats();
  res.json(ApiResponse.success('Review statistics retrieved successfully', stats));
});

/**
 * Get approved MRs (for PO/Issue creation)
 * GET /admin/inventory/material-requisition/approved
 */
const getApproved = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getApprovedMRs(req.query);
  res.json(ApiResponse.success('Approved MRs retrieved successfully', result));
});

/**
 * Get dropdown list for PO creation
 * GET /admin/inventory/material-requisition/dropdown-for-po
 */
const getDropdownForPO = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getDropdownForPO();
  res.json(ApiResponse.success('MR dropdown retrieved successfully', result));
});

/**
 * Get MRs by Job Card
 * GET /admin/inventory/material-requisition/by-job-card/:jobCardId
 */
/** GET /:id/shortfall-sourcing: how a re-order MR (after a debit note) can be bought: runner-up quote or new RFQ */
// The sales order grew: GET what the Job Card / MR lack, POST grows the Job Card and makes the supplementary MR
const sobIdOf = (req) => {
  const { sobId } = req.params;
  if (!/^[0-9a-fA-F]{24}$/.test(String(sobId || ''))) throw require('../../../core/utils/ApiError').badRequest('Choose the Sales Order Booking');
  return sobId;
};
const orderIncreaseStatus = asyncHandler(async (req, res) => {
  const data = await require('../services/orderIncrease.service').statusForSob(sobIdOf(req));
  res.json(ApiResponse.success('Order increase', data));
});
const applyOrderIncrease = asyncHandler(async (req, res) => {
  // What the page showed (mode, new order quantity, sheets): a click on an out-of-date page is refused
  const seen = req.body && req.body.expected;
  const expected = seen && typeof seen === 'object' ? { mode: String(seen.mode || ''), to: Number(seen.to), extraSheets: Number(seen.extraSheets) } : null;
  const { mr, jobCard, extraSheets, from, to, mode } = await require('../services/orderIncrease.service').applyIncrease(sobIdOf(req), req.user._id, expected);
  const n = (v) => v.toLocaleString('en-IN');
  const jcName = jobCard.jobCardNo || 'The Job Card';
  res.status(HTTP_STATUS.CREATED).json(ApiResponse.success(
    mode === 'increase'
      ? `${jcName} now has ${n(to)} (was ${n(from)}); ${mr.requisitionNo} asks for ${n(extraSheets)} more sheets. Check it and submit it for approval.`
      : `${mr.requisitionNo} asks for the ${n(extraSheets)} sheets ${jcName} still needs. Check it and submit it for approval.`,
    mr
  ));
});
const undoOrderIncrease = asyncHandler(async (req, res) => {
  const { mrs, jobCard, from, to } = await require('../services/orderIncrease.service').undoIncrease(sobIdOf(req), req.user._id);
  const done = mrs.map((m) => `${m.requisitionNo} is ${m.mrStatus === 'cancelled' ? 'cancelled' : 'deleted'}`).join(', ');
  res.json(ApiResponse.success(
    `${done}; ${jobCard.jobCardNo || 'the Job Card'} is back to ${to.toLocaleString('en-IN')} (was ${from.toLocaleString('en-IN')}).`,
    mrs
  ));
});

const shortfallSourcing = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Shortfall sourcing', await materialRequisitionService.shortfallSourcing(req.params.id)));
});

const earlierRfq = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Earlier RFQ', await materialRequisitionService.earlierRfq(req.params.id, req.user._id)));
});

const getByJobCard = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getByJobCard(req.params.jobCardId);
  res.json(ApiResponse.success('MRs by job card retrieved successfully', result));
});

/**
 * Get MR statistics for KPI cards
 * GET /admin/inventory/material-requisition/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await materialRequisitionService.getStats();
  res.json(ApiResponse.success('MR statistics retrieved successfully', stats));
});

/**
 * Create MR from Job Card shortfall items (Phase 1)
 * POST /admin/inventory/material-requisition/from-job-card/:jobCardId
 */
const createFromJobCard = asyncHandler(async (req, res) => {
  const { jobCardId } = req.params;
  const additionalData = req.body || {};

  const mr = await materialRequisitionService.createFromJobCard(
    jobCardId,
    req.user._id,
    additionalData
  );

  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Material requisition created from job card successfully', mr));
});

/**
 * Create simple MR from Job Card paper and printing data
 * POST /admin/inventory/material-requisition/simple-from-job-card/:jobCardId
 */
const jobCardLines = asyncHandler(async (req, res) => {
  const { items } = await materialRequisitionService.jobCardLines(req.params.jobCardId);
  res.json(ApiResponse.success('Job Card material lines', items));
});

const createSimpleFromJobCard = asyncHandler(async (req, res) => {
  const { jobCardId } = req.params;
  const additionalData = req.body || {};

  const mr = await materialRequisitionService.createSimpleFromJobCard(
    jobCardId,
    req.user._id,
    additionalData
  );

  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Material requisition created from job card successfully', mr));
});

/**
 * Sync poQty for all MRs based on linked POs
 * POST /admin/inventory/material-requisition/sync-po-qty
 */
const syncPoQty = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.syncPoQty();
  res.json(ApiResponse.success('MR poQty synced successfully', result));
});

/**
 * GET /admin/inventory/material-requisition/free-stock?itemType=&item=&itemName=
 * On hand, reserved for open Job Card MRs (oldest approval first) and free stock of one item
 */
const getFreeStock = asyncHandler(async (req, res) => {
  const result = await materialRequisitionService.getFreeStock(req.query);
  res.json(ApiResponse.success('Free stock', result));
});

/** POST /:id/close { reason } - the remaining quantity is no longer needed */
const close = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.close(req.params.id, req.user._id, req.body?.reason);
  res.json(ApiResponse.success(`${mr.requisitionNo} closed: nothing more will be bought or reserved for it`, mr));
});

/** POST /:id/substitute: accept a substitute for part of a line */
const substitute = asyncHandler(async (req, res) => {
  const { mr, index } = await materialRequisitionService.substitute(req.params.id, req.user._id, req.body);
  const line = mr.items[index];
  res.json(ApiResponse.success(`${line.itemName} added as a substitute line on ${mr.requisitionNo}`, mr));
});

/** POST /:id/substitute-signoff: production approves or refuses a substitute line */
const signOffSubstitute = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.signOffSubstitute(req.params.id, req.body.lineId, { approve: req.body.approve, note: req.body.note }, req.user._id);
  res.json(ApiResponse.success(req.body.approve ? 'Substitute signed off: it can be bought now' : 'Substitute refused', mr));
});

/** POST /:id/reopen */
const reopen = asyncHandler(async (req, res) => {
  const mr = await materialRequisitionService.reopen(req.params.id, req.user._id);
  res.json(ApiResponse.success(`${mr.requisitionNo} re-opened`, mr));
});

module.exports = {
  sendForRfq,
  resolveRejectedLines,
  sendBackToReview,
  undoSendForRfq,
  reviewLines,
  editDecisions,
  getDecisionLocks,
  jobCardLines,
  close,
  substitute,
  signOffSubstitute,
  reopen,
  getFreeStock,
  create,
  getAll,
  getById,
  update,
  remove,
  submitForApproval,
  getStockReviewData,
  approve,
  reject,
  cancel,
  amend,
  getPendingApprovals,
  getReviewQueue,
  getReviewStats,
  getRfqPlan,
  getConnections,
  getApproved,
  getDropdownForPO,
  getByJobCard,
  shortfallSourcing,
  earlierRfq,
  orderIncreaseStatus,
  undoOrderIncrease,
  applyOrderIncrease,
  createFromJobCard,
  createSimpleFromJobCard,
  getStats,
  syncPoQty,
};
