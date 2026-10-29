const vendorRFQService = require('../services/vendorRFQ.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

/**
 * Vendor RFQ Controller
 * Handles HTTP requests for vendor RFQs and quotes
 */

/**
 * Create RFQ
 * POST /admin/inventory/rfq
 */
const create = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Vendor RFQ created successfully', rfq));
});

/**
 * Get all RFQs with pagination
 * GET /admin/inventory/rfq
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.getAll(req.query);
  res.json(ApiResponse.success('Vendor RFQs retrieved successfully', result));
});

/**
 * Get RFQ by ID
 * GET /admin/inventory/rfq/:id
 */
const getById = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.getById(req.params.id);
  res.json(ApiResponse.success('Vendor RFQ retrieved successfully', rfq));
});

/**
 * Update RFQ (draft only)
 * PUT /admin/inventory/rfq/:id
 */
const update = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Vendor RFQ updated successfully', rfq));
});

/**
 * Delete RFQ (soft delete - draft only)
 * DELETE /admin/inventory/rfq/:id
 */
const remove = asyncHandler(async (req, res) => {
  const reason = req.query.reason || 'No reason provided';
  const rfq = await vendorRFQService.delete(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Vendor RFQ deleted successfully', rfq));
});

/**
 * Send RFQ to suppliers
 * POST /admin/inventory/rfq/:id/send
 */
const sendToSuppliers = asyncHandler(async (req, res) => {
  const { sendVia } = req.body;
  const rfq = await vendorRFQService.sendToSuppliers(
    req.params.id,
    req.user._id,
    sendVia || 'manual'
  );
  const summary = rfq.emailSummary;
  let message = 'RFQ marked as sent. Share the quotation links with the suppliers.';
  if (summary) message = `RFQ sent. ${describeDelivery(summary)}`;
  // The messages go out in the background: each supplier's status shows on the RFQ page as it goes
  else if (rfq.sending) message = `RFQ sent. Sending it to ${plural(rfq.sending)} now; each one's status shows below.`;
  res.json(ApiResponse.success(message, rfq));
});

const plural = (n, word) => `${n} supplier${n === 1 ? '' : 's'}${word ? ` ${word}` : ''}`;
/** "Emailed 2 suppliers; on WhatsApp to 1; 1 could not be reached (see Responses)." */
const describeDelivery = (summary) => {
  const total = summary.sent + summary.failed;
  const parts = [];
  if (summary.emailed) parts.push(`emailed ${plural(summary.emailed)}`);
  if (summary.whatsapped) parts.push(`sent on WhatsApp to ${plural(summary.whatsapped)}`);
  if (summary.fallbacks) parts.push(`${summary.fallbacks} got the email instead of WhatsApp`);
  let text = parts.length ? `${parts.join('; ')}.` : '';
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (summary.failed) text += ` ${summary.failed} of ${total} could not be reached; see the Responses section.`;
  return text.trim() || 'Nothing could be sent; see the Responses section.';
};

// ---------------------------------------------------------------- supplier communication
const communication = require('../services/rfqCommunication.service');

/** GET /admin/inventory/rfq/email-status: can the server email suppliers right now? */
const getEmailStatus = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Email status', await communication.getEmailStatus()));
});

/** POST /admin/inventory/rfq/:id/suppliers/:entryId/whatsapp: send the RFQ to one supplier on WhatsApp */
const sendWhatsAppInvitation = asyncHandler(async (req, res) => {
  const result = await communication.sendWhatsAppInvitation(req.params.id, req.params.entryId, req.user._id);
  res.json(ApiResponse.success(`RFQ sent on WhatsApp to ${result.supplierName}`, result));
});

/** POST /admin/inventory/rfq/:id/remind { entryIds? } */
const sendReminders = asyncHandler(async (req, res) => {
  const result = await communication.sendReminders(req.params.id, req.user._id, req.body.entryIds || []);
  const message = result.failed
    ? `Reminder sent to ${result.sent} supplier${result.sent === 1 ? '' : 's'}; ${result.failed} not sent.`
    : `Reminder sent to ${result.sent} supplier${result.sent === 1 ? '' : 's'}.`;
  res.json(ApiResponse.success(message, result));
});

/** POST /admin/inventory/rfq/:id/suppliers/:entryId/resend */
const resendInvitation = asyncHandler(async (req, res) => {
  const result = await communication.resendInvitation(req.params.id, req.params.entryId, req.user._id);
  res.json(ApiResponse.success(`RFQ emailed to ${result.supplierName} (${result.email})`, result));
});

/** GET /admin/inventory/rfq/:id/suppliers/:entryId/link */
const getSupplierLink = asyncHandler(async (req, res) => {
  const result = await communication.getSupplierLink(req.params.id, req.params.entryId, req.user._id);
  res.json(ApiResponse.success('Quotation link', result));
});

/** POST /admin/inventory/rfq/:id/suppliers/:entryId/regenerate-link { sendEmail } */
const regenerateSupplierLink = asyncHandler(async (req, res) => {
  const result = await communication.regenerateSupplierLink(req.params.id, req.params.entryId, req.user._id, req.body);
  res.json(ApiResponse.success('A new quotation link was created. The previous link no longer works.', result));
});

/** PATCH /admin/inventory/rfq/:id/deadline { validUntil, reason, notifySuppliers } */
const changeDeadline = asyncHandler(async (req, res) => {
  const result = await communication.changeDeadline(req.params.id, req.user._id, req.body);
  const n = result.notified;
  let message = 'Deadline updated.';
  if (n?.skipped) message = `Deadline updated. Suppliers were not emailed: ${n.skipped}`;
  else if (n) message = `Deadline updated and ${n.sent} supplier${n.sent === 1 ? '' : 's'} informed${n.failed ? ` (${n.failed} failed)` : ''}.`;
  res.json(ApiResponse.success(message, result));
});

/** POST /admin/inventory/rfq/:id/suppliers { supplierIds, sendVia, validUntil?, deadlineReason?, notifyExisting? } */
// Undo the supplier selection (no PO made from the RFQ yet); body { reason }
const undoSelection = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.undoSelection(req.params.id, req.user._id, req.body?.reason);
  res.json(ApiResponse.success('Selection undone: compare the quotes and select again', rfq));
});

const addSuppliers = asyncHandler(async (req, res) => {
  const result = await communication.addSuppliers(req.params.id, req.user._id, req.body);
  const names = result.added.join(', ');
  const e = result.email;
  let message = `${names} added to the RFQ.`;
  if (e) message = `${names} added. ${describeDelivery(e)}`;
  else if (result.sending) message = `${names} added. Sending the RFQ to ${plural(result.sending)} now; the status shows below.`;
  res.json(ApiResponse.success(message, result));
});

/** POST /admin/inventory/rfq/:id/suppliers/:entryId/withdraw { reason?, notifySupplier? } */
const withdrawSupplier = asyncHandler(async (req, res) => {
  const result = await communication.withdrawSupplier(req.params.id, req.params.entryId, req.user._id, req.body);
  let message = `${result.supplierName} was withdrawn from the RFQ.`;
  if (result.email?.success) message += ' The supplier was told by email.';
  else if (result.email) message += ` The email to the supplier failed: ${result.email.error}`;
  res.json(ApiResponse.success(message, result));
});

/**
 * Record supplier quote
 * POST /admin/inventory/rfq/:id/quote
 */
const recordQuote = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.recordQuote(
    req.params.id,
    req.body,
    req.user._id
  );
  // An already expired quotation is recorded with a warning (data.warning) the screen shows
  res.json(ApiResponse.success(result.warning ? `Supplier quote recorded. ${result.warning}` : 'Supplier quote recorded successfully', result));
});

/**
 * Select supplier quote
 * POST /admin/inventory/rfq/:id/select-quote
 */
const selectQuote = asyncHandler(async (req, res) => {
  const { quoteId, selectionReason, awards } = req.body;
  const rfq = await vendorRFQService.selectQuote(req.params.id, quoteId, req.user._id, selectionReason, awards);
  const suppliers = new Set((rfq.awards || []).map((a) => String(a.supplier?._id || a.supplier)));
  res.json(ApiResponse.success(suppliers.size > 1 ? `Award split over ${suppliers.size} suppliers` : 'Supplier quote selected successfully', rfq));
});

/** POST /admin/inventory/rfq/:id/reaward: give a cancelled PO's open award to another supplier's quotation (L2 fallback) */
const reaward = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.reaward(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Quantity awarded to the other supplier. Create the PO next.', rfq));
});

/** POST /admin/inventory/rfq/:id/drop-award: release an open award so the MR can go to a new RFQ (#16) */
const dropAward = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.dropAward(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Open quantity released. Raise a new RFQ for it from the MR.', rfq));
});

/** POST /admin/inventory/rfq/:id/quotes/:quoteId/remove: remove a recorded quotation (supplier back to waiting) */
const removeQuote = asyncHandler(async (req, res) => {
  const rfq = await vendorRFQService.removeQuote(req.params.id, req.params.quoteId, req.user._id, req.body?.reason);
  res.json(ApiResponse.success('Quotation removed: the supplier is waiting for a quote again', rfq));
});

/** POST /admin/inventory/rfq/:id/quotes/:quoteId/request-extension: email the supplier to extend its quotation */
const requestExtension = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.requestExtension(req.params.id, req.params.quoteId, req.body, req.user._id);
  res.json(ApiResponse.success(`Extension request emailed to ${result.supplierName}`, result));
});

/** POST /admin/inventory/rfq/:id/quotes/:quoteId/extend: record an extension the supplier confirmed */
const extendQuoteValidity = asyncHandler(async (req, res) => {
  const quote = await vendorRFQService.extendQuoteValidity(req.params.id, req.params.quoteId, req.body, req.user._id);
  res.json(ApiResponse.success('Quotation validity extended', quote));
});

/** POST /admin/inventory/rfq/:id/suppliers/:entryId/reopen: let one supplier revise its quotation until a date */
const reopenSupplier = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.reopenSupplier(req.params.id, req.params.entryId, req.body, req.user._id);
  res.json(ApiResponse.success(result.email?.success ? `Quotation reopened; link emailed to ${result.email.supplierName}` : `Quotation reopened${result.email?.error ? ` (email not sent: ${result.email.error})` : ''}`, result));
});

/** GET /admin/inventory/rfq/:id/fallback-options?purchaseOrderId= : quotations the open award can go to */
const fallbackOptions = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Fallback options', await vendorRFQService.fallbackOptions(req.params.id, req.query.purchaseOrderId, req.query.fromQuoteId)));
});

/**
 * Generate PO from selected quote
 * POST /admin/inventory/rfq/:id/generate-po
 */
const generatePurchaseOrder = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.generatePurchaseOrder(
    req.params.id,
    req.user._id,
    { acceptSubstitutes: req.body?.acceptSubstitutes === true }
  );
  const n = (result.purchaseOrders || []).length;
  // Drafts without a number wait in Purchase Orders › Draft; the number is given when the buyer submits one
  res.json(ApiResponse.success(n > 1 ? `Sent for PO: ${n} draft purchase orders wait in Purchase Orders` : 'Sent for PO: the draft purchase order waits in Purchase Orders', result));
});

/**
 * Cancel RFQ
 * POST /admin/inventory/rfq/:id/cancel
 */
const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const rfq = await vendorRFQService.cancel(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Vendor RFQ cancelled', rfq));
});

/**
 * Get pending RFQs
 * GET /admin/inventory/rfq/pending
 */
/**
 * Approved MRs waiting for an RFQ
 * GET /admin/inventory/rfq/ready-for-rfq
 */
const getReadyForRfq = asyncHandler(async (req, res) => {
  const materialRequisitionService = require('../services/materialRequisition.service');
  const result = await materialRequisitionService.getReadyForRfq(req.query);
  res.json(ApiResponse.success('MRs ready for RFQ retrieved successfully', result));
});

const getPendingRFQs = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.getPendingRFQs(req.query);
  res.json(ApiResponse.success('Pending RFQs retrieved successfully', result));
});

/**
 * Get RFQs by supplier
 * GET /admin/inventory/rfq/by-supplier/:supplierId
 */
const getBySupplier = asyncHandler(async (req, res) => {
  const result = await vendorRFQService.getBySupplier(req.params.supplierId, req.query);
  res.json(ApiResponse.success('RFQs by supplier retrieved successfully', result));
});

/**
 * Get quote by ID
 * GET /admin/inventory/rfq/quote/:quoteId
 */
const getQuoteById = asyncHandler(async (req, res) => {
  const quote = await vendorRFQService.getQuoteById(req.params.quoteId);
  res.json(ApiResponse.success('Supplier quote retrieved successfully', quote));
});

/**
 * Update quote
 * PUT /admin/inventory/rfq/quote/:quoteId
 */
const updateQuote = asyncHandler(async (req, res) => {
  const quote = await vendorRFQService.updateQuote(
    req.params.quoteId,
    req.body,
    req.user._id
  );
  res.json(ApiResponse.success(quote.warning ? `Supplier quote updated. ${quote.warning}` : 'Supplier quote updated successfully', quote));
});

/**
 * Download an attachment of a supplier quotation
 * GET /admin/inventory/rfq/quote/:quoteId/attachments/:attachmentId
 */
const downloadQuoteAttachment = asyncHandler(async (req, res) => {
  const portal = require('../services/vendorPortal.service');
  const file = await portal.getAttachmentForStaff(req.params.quoteId, req.params.attachmentId);
  res.setHeader('Cache-Control', 'private, no-store');
  await portal.sendQuoteFile(res, file);
});

/**
 * Get RFQ statistics for KPI cards
 * GET /admin/inventory/rfq/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await vendorRFQService.getStats();
  res.json(ApiResponse.success('RFQ statistics retrieved successfully', stats));
});

module.exports = {
  reaward,
  fallbackOptions,
  dropAward,
  requestExtension,
  removeQuote,
  extendQuoteValidity,
  reopenSupplier,
  getEmailStatus,
  sendWhatsAppInvitation,
  sendReminders,
  resendInvitation,
  getSupplierLink,
  regenerateSupplierLink,
  changeDeadline,
  addSuppliers,
  undoSelection,
  withdrawSupplier,
  getReadyForRfq,
  create,
  getAll,
  getById,
  update,
  remove,
  sendToSuppliers,
  recordQuote,
  selectQuote,
  generatePurchaseOrder,
  cancel,
  getPendingRFQs,
  getBySupplier,
  getQuoteById,
  updateQuote,
  downloadQuoteAttachment,
  getStats,
};
