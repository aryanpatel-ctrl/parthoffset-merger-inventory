const purchaseOrderService = require('../services/purchaseOrder.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');
const { HTTP_STATUS } = require('../../../core/config/constants');
const { poLabel } = require('../services/poLabel');

/**
 * Purchase Order Controller
 * Handles HTTP requests for purchase orders
 */

/**
 * Create a new purchase order
 * POST /admin/inventory/purchase-order
 */
const create = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.create(req.body, req.user._id);
  res
    .status(HTTP_STATUS.CREATED)
    .json(ApiResponse.success('Purchase order created successfully', po));
});

/**
 * Get all purchase orders with pagination
 * GET /admin/inventory/purchase-order
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await purchaseOrderService.getAll(req.query);
  res.json(ApiResponse.success('Purchase orders retrieved successfully', result));
});

/**
 * Get purchase order by ID
 * GET /admin/inventory/purchase-order/:id
 */
const getById = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.getById(req.params.id);
  res.json(ApiResponse.success('Purchase order retrieved successfully', po));
});

/**
 * Update purchase order
 * PUT /admin/inventory/purchase-order/:id
 */
const update = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.update(req.params.id, req.body, req.user._id);
  res.json(ApiResponse.success('Purchase order updated successfully', po));
});

/**
 * Soft delete purchase order
 * DELETE /admin/inventory/purchase-order/:id
 */
const remove = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.delete(req.params.id, req.user._id);
  res.json(ApiResponse.success('Purchase order deleted successfully', po));
});

/**
 * Submit PO for approval
 * POST /admin/inventory/purchase-order/:id/submit
 */
const submitForApproval = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.submitForApproval(req.params.id, req.user._id);
  // No PO approval (user decision 2026-10-23): submitted = approved, with its PO number
  res.json(ApiResponse.success(`${po.poNumber} is ready to send to the supplier`, po));
});

/**
 * Approve PO
 * POST /admin/inventory/purchase-order/:id/approve
 */
const approve = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.approve(req.params.id, req.user._id);
  res.json(ApiResponse.success('Purchase order approved', po));
});

/**
 * Reject PO
 * POST /admin/inventory/purchase-order/:id/reject
 */
const reject = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const po = await purchaseOrderService.reject(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Purchase order rejected', po));
});

/**
 * Send PO to vendor
 * POST /admin/inventory/purchase-order/:id/send-to-vendor
 */
const sendToVendor = asyncHandler(async (req, res) => {
  const { po, email, whatsapp, fallback, sending } = await purchaseOrderService.sendToVendor(req.params.id, req.user._id, req.body?.sendVia || 'manual', { cc: req.body?.cc });
  res.json(ApiResponse.success(sentMessage({ email, whatsapp, fallback, sending, po }), { ...(po.toObject ? po.toObject() : po), emailResult: email, whatsappResult: whatsapp, sending }));
});

/** What happened when the PO went out, for the toast */
const sentMessage = ({ email, whatsapp, fallback, sending, po }) => {
  // The email / WhatsApp go out in the background: the PO page shows each one's status as it goes
  if (sending) return `${po?.poNumber || 'Purchase order'} sent. The ${po?.waStatus === 'sending' && po?.emailStatus === 'sending' ? 'WhatsApp and email are' : po?.waStatus === 'sending' ? 'WhatsApp is' : 'email is'} going out now; the status shows on the page.`;
  if (!email && !whatsapp) return 'Purchase order marked as sent. Share it with the supplier.';
  const parts = [];
  if (whatsapp?.success) parts.push(`sent on WhatsApp to +${whatsapp.number}`);
  else if (whatsapp) parts.push(`WhatsApp failed (${whatsapp.error})`);
  if (email?.success) parts.push(`${fallback ? 'emailed instead to' : 'emailed to'} ${email.email}${email.cc?.length ? ` (cc: ${email.cc.join(', ')})` : ''} with the PDF`);
  else if (email) parts.push(`email failed (${email.error}); use "Email PO again"`);
  const text = parts.join('; ');
  return `Purchase order ${text}.`;
};

/** POST /admin/inventory/purchase-order/:id/resend-whatsapp */
const resendWhatsApp = asyncHandler(async (req, res) => {
  const result = await require('../services/poCommunication.service').resendOrderWhatsApp(req.params.id, req.user._id);
  res.json(ApiResponse.success(`Purchase order sent on WhatsApp to +${result.number}`, result));
});

/** POST /admin/inventory/purchase-order/:id/revise { reason } */
const revise = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.revise(req.params.id, req.user._id, req.body.reason);
  res.json(ApiResponse.success(`${po.poNumber} is now revision ${po.revision}. Make the changes, then submit and send it again.`, po));
});

/** POST /admin/inventory/purchase-order/:id/discard-revision */
const discardRevision = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.discardRevision(req.params.id, req.user._id);
  res.json(ApiResponse.success(`Revision discarded. ${po.poNumber} is back to the version the supplier has.`, po));
});

/** POST /admin/inventory/purchase-order/:id/reopen { note } - send a rejected PO again unchanged */
const reopen = asyncHandler(async (req, res) => {
  const { po, email, whatsapp } = await purchaseOrderService.reopen(req.params.id, req.user._id, req.body.note);
  const message = email || whatsapp
    ? `${sentMessage({ email, whatsapp }).replace('Purchase order', 'Sent again with your note:')} The supplier can confirm the order now.`
    : 'Sent to the supplier again. They can confirm the order now.';
  res.json(ApiResponse.success(message, { ...(po.toObject ? po.toObject() : po), emailResult: email, whatsappResult: whatsapp }));
});

// ---------------------------------------------------------------- supplier communication
const poCommunication = require('../services/poCommunication.service');
const { buildPoPdf, versionOf } = require('../services/poPdf.service');

/** POST /admin/inventory/purchase-order/:id/remind-delivery: remind the supplier about goods still due */
const remindDelivery = asyncHandler(async (req, res) => {
  const result = await poCommunication.sendDeliveryReminder(req.params.id, req.user._id, { note: req.body?.note });
  const message = result.noted
    ? 'Noted in the PO history: remind the supplier by phone (this PO was not sent by email or WhatsApp)'
    : result.failed.length && !result.sent ? `Reminder not sent: ${result.failed.join('; ')}`
      : `Supplier reminded${result.failed.length ? ` (not sent: ${result.failed.join('; ')})` : ''}`;
  res.json(ApiResponse.success(message, result));
});

/** POST /admin/inventory/purchase-order/:id/resend-email */
const resendEmail = asyncHandler(async (req, res) => {
  const result = await poCommunication.resendOrderEmail(req.params.id, req.user._id, { cc: req.body?.cc });
  res.json(ApiResponse.success(`Purchase order emailed to ${result.email}${result.cc?.length ? ` (cc: ${result.cc.join(', ')})` : ''}`, result));
});

/** GET /admin/inventory/purchase-order/:id/supplier-link */
const getSupplierLink = asyncHandler(async (req, res) => {
  res.json(ApiResponse.success('Supplier link', await poCommunication.getSupplierLink(req.params.id, req.user._id)));
});

/**
 * GET /admin/inventory/purchase-order/:id/pdf[?version=N]
 * version: an earlier version (revision N) exactly as it was sent, built from its kept snapshot
 */
const downloadPdf = asyncHandler(async (req, res) => {
  const current = await poCommunication.loadPoFull(req.params.id);
  const asked = req.query?.version;
  const wanted = asked !== undefined && asked !== '' && Number(asked) !== (current.revision || 0) ? Number(asked) : null;
  if (wanted !== null && !Number.isInteger(wanted)) throw ApiError.badRequest('version must be a revision number');
  const po = wanted === null ? current : versionOf(current, wanted);
  if (!po) throw ApiError.notFound(`${current.poNumber || 'This PO'} has no version ${wanted}`);
  const pdf = await buildPoPdf(po);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${po.poNumber}${po.revision ? `-R${po.revision}` : ''}.pdf"`);
  res.send(pdf);
});

/**
 * Cancel PO
 * POST /admin/inventory/purchase-order/:id/cancel
 */
/**
 * Put a PO on hold / resume it
 * POST /admin/inventory/purchase-order/:id/hold { reason }   ·   POST /:id/resume { note }
 */
const hold = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.hold(req.params.id, req.user._id, req.body.reason);
  res.json(ApiResponse.success(po.sentToVendorAt ? `${poLabel(po)} is on hold; the supplier is told not to dispatch it` : `${poLabel(po)} is on hold`, po));
});
const resume = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.resume(req.params.id, req.user._id, req.body.note);
  res.json(ApiResponse.success(po.sentToVendorAt ? `${poLabel(po)} is resumed; the supplier is told to go ahead` : `${poLabel(po)} is resumed`, po));
});

const cancel = asyncHandler(async (req, res) => {
  const { reason } = req.body;
  const po = await purchaseOrderService.cancel(req.params.id, req.user._id, reason);
  res.json(ApiResponse.success('Purchase order cancelled', po));
});

/**
 * Close the rest of a partially received PO short
 * POST /admin/inventory/purchase-order/:id/short-close { lines: [{ poItemId, qty }], reason }
 */
const shortClose = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.shortClose(req.params.id, req.user._id, req.body);
  res.json(ApiResponse.success(po.poStatus === 'received' ? `${po.poNumber} closed: nothing more is expected from the supplier` : `Closed short on ${po.poNumber}`, po));
});

/**
 * Amend a cancelled PO (new draft <number>-1 that replaces it)
 * POST /admin/inventory/purchase-order/:id/amend
 */
const amend = asyncHandler(async (req, res) => {
  const po = await purchaseOrderService.amend(req.params.id, req.user._id);
  res.status(HTTP_STATUS.CREATED).json(ApiResponse.success(`Amendment ${po.poNumber} created as a draft`, po));
});

/**
 * Get pending approvals
 * GET /admin/inventory/purchase-order/pending-approvals
 */
const getPendingApprovals = asyncHandler(async (req, res) => {
  const result = await purchaseOrderService.getPendingApprovals(req.query);
  res.json(ApiResponse.success('Pending approvals retrieved successfully', result));
});

/**
 * Get POs by supplier
 * GET /admin/inventory/purchase-order/by-supplier/:supplierId
 */
const getBySupplier = asyncHandler(async (req, res) => {
  const result = await purchaseOrderService.getBySupplier(req.params.supplierId, req.query);
  res.json(ApiResponse.success('POs by supplier retrieved successfully', result));
});

/**
 * Get POs pending receipt (for GRN creation)
 * GET /admin/inventory/purchase-order/pending-receipt
 */
const getPendingReceipt = asyncHandler(async (req, res) => {
  const result = await purchaseOrderService.getPendingReceipt(req.query);
  res.json(ApiResponse.success('POs pending receipt retrieved successfully', result));
});

/**
 * Get dropdown list for GRN creation
 * GET /admin/inventory/purchase-order/dropdown-for-grn
 */
const getDropdownForGRN = asyncHandler(async (req, res) => {
  const { supplierId } = req.query;
  const result = await purchaseOrderService.getDropdownForGRN(supplierId);
  res.json(ApiResponse.success('PO dropdown retrieved successfully', result));
});

/**
 * Get PO statistics for KPI cards
 * GET /admin/inventory/purchase-order/stats
 */
const getStats = asyncHandler(async (req, res) => {
  const stats = await purchaseOrderService.getStats();
  res.json(ApiResponse.success('PO statistics retrieved successfully', stats));
});

module.exports = {
  hold,
  resume,
  shortClose,
  resendEmail,
  remindDelivery,
  resendWhatsApp,
  getSupplierLink,
  downloadPdf,
  create,
  getAll,
  getById,
  update,
  remove,
  submitForApproval,
  approve,
  reject,
  sendToVendor,
  cancel,
  amend,
  revise,
  discardRevision,
  reopen,
  getPendingApprovals,
  getBySupplier,
  getPendingReceipt,
  getDropdownForGRN,
  getStats,
};
