const quotationReviewService = require('../services/quotationReview.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Quotation Review (comparative statement, CS) controller
 * Base path: /admin/inventory (send-for-review is on the RFQ: /rfq/:id/send-for-review)
 */

/** POST /admin/inventory/rfq/:id/send-for-review { remarks? } */
const sendForReview = asyncHandler(async (req, res) => {
  const result = await quotationReviewService.sendForReview(req.params.id, req.user._id, req.body || {});
  const { cs } = result;
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success(`Sent for Quotation Review ${cs.csNumber}${cs.version > 1 ? ` (version ${cs.version})` : ''}: the reviewer selects the supplier`, cs));
});

/** GET /admin/inventory/quotation-review?status=&search=&page=&limit= */
const getAll = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quotation reviews retrieved successfully', await quotationReviewService.getAll(req.query)));
});

/** GET /admin/inventory/quotation-review/counts */
const getCounts = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quotation review counts', await quotationReviewService.counts()));
});

/** GET /admin/inventory/quotation-review/:id → { cs, rfq, quotes, canSelect, reasonCannotSelect, actions } */
const getById = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quotation review retrieved successfully', await quotationReviewService.getById(req.params.id, req.user._id)));
});

/** POST /admin/inventory/quotation-review/:id/select { quoteId } | { awards, selectionReason } */
const select = asyncHandler(async (req, res) => {
  const result = await quotationReviewService.select(req.params.id, req.body || {}, req.user._id);
  const names = result.cs.selectedSuppliers || [];
  res.json(ApiResponse.success(names.length > 1 ? `Award split over ${names.length} suppliers: send for PO next` : `${names[0] || 'Supplier'} selected: send for PO next`, result));
});

/** POST /admin/inventory/quotation-review/:id/undo-selection { reason? } */
const undoSelection = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Selection undone: compare the quotations and select again', await quotationReviewService.undoSelection(req.params.id, req.user._id, req.body?.reason)));
});

/** POST /admin/inventory/quotation-review/:id/send-for-po { acceptSubstitutes? } → { purchaseOrders, skipped, cs, ... } */
const sendForPo = asyncHandler(async (req, res) => {
  const result = await quotationReviewService.sendForPo(req.params.id, req.user._id, { acceptSubstitutes: req.body?.acceptSubstitutes === true });
  const n = (result.purchaseOrders || []).length;
  res.json(ApiResponse.success(n > 1 ? `Sent for PO: ${n} draft purchase orders wait in Purchase Orders for the buyer` : 'Sent for PO: the draft purchase order waits in Purchase Orders for the buyer', result));
});

/** POST /admin/inventory/quotation-review/:id/send-back { remark } */
const sendBack = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Sent back to the buyer: the RFQ can be changed and sent for review again', await quotationReviewService.sendBack(req.params.id, req.user._id, req.body?.remark)));
});

/** POST /admin/inventory/quotation-review/:id/cancel { reason } */
const cancel = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quotation review cancelled', await quotationReviewService.cancel(req.params.id, req.user._id, req.body?.reason)));
});

/** GET /admin/inventory/quotation-review/:id/fallback-options?purchaseOrderId=&fromQuoteId= */
const fallbackOptions = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Fallback options', await quotationReviewService.fallbackOptions(req.params.id, req.query)));
});

/** POST /admin/inventory/quotation-review/:id/drop-award (body as POST /rfq/:id/drop-award) */
const dropAward = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Open quantity released. Raise a new RFQ for it from the MR.', await quotationReviewService.dropAward(req.params.id, req.body || {}, req.user._id)));
});

/** POST /admin/inventory/quotation-review/:id/reaward (body as POST /rfq/:id/reaward) */
const reaward = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Quantity awarded to the other supplier: send it for PO next', await quotationReviewService.reaward(req.params.id, req.body || {}, req.user._id)));
});

module.exports = { sendForReview, getAll, getCounts, getById, select, undoSelection, sendForPo, sendBack, cancel, fallbackOptions, dropAward, reaward };
