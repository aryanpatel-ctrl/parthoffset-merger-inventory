/**
 * Inventory Module Service
 * Handles all inventory management API calls:
 * - Locations, Stock, Settings (Phase 1)
 * - Material Requisition, Purchase Order, GRN (Phase 2)
 * - Material Issue (Phase 3)
 * - Stock Adjustment, Inventory Audit, Vendor RFQ (Phase 4)
 * - Reports & Dashboard (Phase 5)
 */

import apiClient, { buildHeaders } from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';
import { API_BASE_URL } from '../../config/constants';

// ============================================
// INVENTORY LOCATION SERVICE
// ============================================
/**
 * Inventory Location Service
 * Manages warehouse locations (warehouse, zone, rack, shelf)
 * @property {Function} getAll - Get all locations with pagination
 * @property {Function} getById - Get location by ID
 * @property {Function} create - Create new location
 * @property {Function} update - Update existing location
 * @property {Function} delete - Delete location
 * @property {Function} getDropdown - Get locations for dropdown
 * @property {Function} getGrouped - Get locations grouped by warehouse
 * @property {Function} toggleActive - Toggle location active status
 */
export const inventoryLocationService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_LOCATION.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.INVENTORY_LOCATION.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.INVENTORY_LOCATION.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.INVENTORY_LOCATION.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.INVENTORY_LOCATION.DELETE(id)),
  getDropdown: async () => apiClient.get(ENDPOINTS.INVENTORY_LOCATION.DROPDOWN),
  getGrouped: async () => apiClient.get(ENDPOINTS.INVENTORY_LOCATION.GROUPED),
  toggleActive: async (id) => apiClient.post(ENDPOINTS.INVENTORY_LOCATION.TOGGLE_ACTIVE(id)),
};

// ============================================
// INVENTORY STOCK SERVICE
// ============================================
/**
 * Inventory Stock Service
 * Manages stock levels, transactions, and adjustments
 * @property {Function} getAll - Get all stock records with pagination
 * @property {Function} getById - Get stock by ID
 * @property {Function} getLowStock - Get items below reorder level
 * @property {Function} getSummary - Get stock summary statistics
 * @property {Function} getByItem - Get stock by item type and ID
 * @property {Function} getTransactions - Get stock transaction history
 * @property {Function} adjustStock - Create stock adjustment
 * @property {Function} updateLevels - Update reorder/safety levels
 */
export const inventoryStockService = {
  // A batch's retest or expiry extension by QC (the item page's lot: { itemType, ref, location, batch, ... })
  retestBatch: async (data) => apiClient.post('/inventory/stock/batch/retest', data),
  extendBatchExpiry: async (data) => apiClient.post('/inventory/stock/batch/extend-expiry', data),
  // Goods held in quarantine, with age and source (#48); ledger-vs-balance integrity (#67)
  getQuarantine: async (options) => apiClient.get('/inventory/stock/quarantine', options),
  getIntegrity: async (options) => apiClient.get('/inventory/stock/integrity', options),
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_STOCK.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.INVENTORY_STOCK.DETAIL(id), options),
  getLowStock: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_STOCK.LOW_STOCK}${queryString}`);
  },
  getSummary: async (params = {}) => apiClient.get(`${ENDPOINTS.INVENTORY_STOCK.SUMMARY}${buildQueryParams(params)}`),
  // Stock per item (Stock Balance) and one item's page: lots, reservations, coming in, movements
  getItem: async (itemType, ref, options) => apiClient.get(`/inventory/stock/items/${itemType}/${encodeURIComponent(ref)}`, options),
  // Batch trace: one batch both ways ({ itemType, ref, batch }), the search, backward from a job
  traceBatch: async (params, options) => apiClient.get(`/inventory/stock/batch-trace${buildQueryParams(params)}`, options),
  searchBatchTrace: async (q, options) => apiClient.get(`/inventory/stock/batch-trace/search${buildQueryParams({ q })}`, options),
  traceJob: async (id, options) => apiClient.get(`/inventory/stock/batch-trace/job/${id}`, options),
  getByItem: async (itemType, itemId) => apiClient.get(ENDPOINTS.INVENTORY_STOCK.BY_ITEM(itemType, itemId)),
  getTransactions: async (id, params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_STOCK.TRANSACTIONS(id)}${queryString}`);
  },
  adjustStock: async (data) => apiClient.post(ENDPOINTS.INVENTORY_STOCK.ADJUST, data),
  updateLevels: async (id, data) => apiClient.put(ENDPOINTS.INVENTORY_STOCK.UPDATE_LEVELS(id), data),
  // Stock rows whose quantity differs from the stock ledger: { checkedAt, stockRows, matched, mismatches }
  reconcile: async (options) => apiClient.get(ENDPOINTS.INVENTORY_STOCK.RECONCILE, options),
  // Set one stock row's quantity to what its ledger says
  rebuild: async (id) => apiClient.post(ENDPOINTS.INVENTORY_STOCK.REBUILD(id)),
};

// ============================================
// INVENTORY SETTINGS SERVICE
// ============================================
/**
 * Inventory Settings Service
 * Manages inventory module configuration settings
 * @property {Function} getAll - Get all settings
 * @property {Function} getSetting - Get setting by key
 * @property {Function} updateSetting - Update single setting
 * @property {Function} updateBulk - Update multiple settings
 * @property {Function} getByCategory - Get settings by category
 * @property {Function} seedDefaults - Initialize default settings
 */
export const inventorySettingsService = {
  getAll: async () => apiClient.get(ENDPOINTS.INVENTORY_SETTINGS.LIST),
  getSetting: async (key) => apiClient.get(ENDPOINTS.INVENTORY_SETTINGS.DETAIL(key)),
  // GST options of the money screens ({ roundOff }), readable by any signed-in user
  getGst: async () => apiClient.get(ENDPOINTS.INVENTORY_SETTINGS.GST),
  // Option lists and status vocabularies with labels, from the server (see hooks/useInventoryEnums)
  getEnums: async (config = {}) => apiClient.get(ENDPOINTS.INVENTORY_SETTINGS.ENUMS, config),
  getApprovalRules: async (config = {}) => apiClient.get(ENDPOINTS.INVENTORY_SETTINGS.APPROVAL_RULES, config),
  updateSetting: async (key, data) => apiClient.put(ENDPOINTS.INVENTORY_SETTINGS.UPDATE(key), data),
  updateBulk: async (data) => apiClient.put(ENDPOINTS.INVENTORY_SETTINGS.UPDATE_BULK, data),
  getByCategory: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_SETTINGS.BY_CATEGORY}${queryString}`);
  },
  seedDefaults: async () => apiClient.post(ENDPOINTS.INVENTORY_SETTINGS.SEED_DEFAULTS),
};

// ============================================
// INVENTORY TRANSACTION SERVICE
// ============================================
/**
 * Inventory Transaction Service
 * Manages inventory transaction audit log (read-only)
 * @property {Function} getAll - Get all transactions with pagination
 * @property {Function} getById - Get transaction by ID
 * @property {Function} getStats - Get transaction stats
 * @property {Function} getByItem - Get transactions for a specific stock item
 */
export const inventoryTransactionService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_TRANSACTION.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.INVENTORY_TRANSACTION.DETAIL(id), options),
  getStats: async (options) => apiClient.get(ENDPOINTS.INVENTORY_TRANSACTION.STATS, options),
  getByItem: async (stockId, params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_TRANSACTION.BY_ITEM(stockId)}${queryString}`);
  },
};

// ============================================
// MATERIAL REQUISITION SERVICE
// ============================================
/**
 * Material Requisition Service
 * Manages material requisition workflow (create → submit → approve/reject)
 * @property {Function} getAll - Get all MRs with pagination
 * @property {Function} getById - Get MR by ID
 * @property {Function} create - Create new MR (draft)
 * @property {Function} update - Update MR
 * @property {Function} delete - Delete MR
 * @property {Function} getDropdownForPO - Get approved MRs for PO creation
 * @property {Function} getPendingApprovals - Get MRs pending approval
 * @property {Function} getApproved - Get approved MRs
 * @property {Function} getByJobCard - Get MRs by job card
 * @property {Function} submit - Submit MR for approval
 * @property {Function} approve - Approve MR
 * @property {Function} reject - Reject MR with reason
 * @property {Function} cancel - Cancel MR with reason
 */
/** Save a file the server sends (signed-in download: the token goes in the headers, never in the address) */
const saveDownload = async (url, fileName) => {
  const response = await fetch(url, { headers: buildHeaders() });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || "Could not download the file");
  }
  const href = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = href;
  link.download = fileName || "file";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
};

/** Files attached to an MR / RFQ / PO (docType: mr | rfq | po; user decision 2026-10-24) */
export const attachmentService = {
  list: async (docType, id, options) => apiClient.get(`/inventory/attachments/${docType}/${id}`, options),
  upload: async (docType, id, file) => {
    const form = new FormData();
    form.append("file", file);
    return apiClient.upload(`/inventory/attachments/${docType}/${id}`, form);
  },
  remove: async (docType, id, attachmentId) => apiClient.delete(`/inventory/attachments/${docType}/${id}/${attachmentId}`),
  download: async (docType, id, file) => saveDownload(`${API_BASE_URL}/inventory/attachments/${docType}/${id}/${file._id}/download`, file.fileName),
};

export const materialRequisitionService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.MATERIAL_REQUISITION.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.MATERIAL_REQUISITION.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.MATERIAL_REQUISITION.DELETE(id)),
  getDropdownForPO: async () => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.DROPDOWN_FOR_PO),
  getPendingApprovals: async () => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.PENDING_APPROVALS),
  getApproved: async () => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.APPROVED),
  getByJobCard: async (jobCardId) => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.BY_JOB_CARD(jobCardId)),
  createFromJobCard: async (jobCardId, data = {}) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.FROM_JOB_CARD(jobCardId), data),
  createSimpleFromJobCard: async (jobCardId, data = {}) => apiClient.post(`/inventory/material-requisition/simple-from-job-card/${jobCardId}`, data),
  // A Job Card's material lines as the server builds them (paper named + linked to its master, inks)
  jobCardLines: async (jobCardId, options) => apiClient.get(`/inventory/material-requisition/job-card-lines/${jobCardId}`, options),
  submit: async (id) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.SUBMIT(id)),
  // Stock review workflow
  getStockReviewData: async (id) => apiClient.get(`/inventory/material-requisition/${id}/stock-review`),
  // data: { comment } (required by the backend)
  approve: async (id, data = {}) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.APPROVE(id), data),
  reject: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.REJECT(id), data),
  // Per-line review: { comment, lines: [{ lineId, decision: approved | hold | rejected, approvedQty?, reason? }] }
  reviewLines: async (id, data) => apiClient.post(`/inventory/material-requisition/${id}/review-lines`, data),
  // Edit decisions (Review, approved MR): the changed lines { reviewVersion, lines: [{ lineId, decision, approvedQty?, reason? }] }
  editDecisions: async (id, data) => apiClient.put(`/inventory/material-requisition/${id}/review-lines/edit`, data),
  // What Edit decisions may change: { open, selfLocked, lines: [{ lineId, locked }] } (locked: why, e.g. "In RFQ-…: cancel it first")
  getDecisionLocks: async (id, config = {}) => apiClient.get(`/inventory/material-requisition/${id}/decision-locks`, config),
  // Inventory › Review step 3: the approved MR goes to the RFQ list ("Waiting to buy")
  // lineIds: only these lines (step 3: a Send for RFQ button on each approved line)
  sendForRfq: async (id, lineIds) => apiClient.post(`/inventory/material-requisition/${id}/send-for-rfq`, lineIds ? { lineIds } : {}),
  // MR page: rejected items resubmitted (with a quantity) or accepted { lines: [{ lineId, action, quantity? }] }
  resolveRejectedLines: async (id, lines) => apiClient.post(`/inventory/material-requisition/${id}/rejected-lines`, { lines }),
  // Buyer (RFQ page, a "Waiting to buy" row): back to Review with the reason { itemType | lineIds, reason }
  sendBack: async (id, data) => apiClient.post(`/inventory/material-requisition/${id}/send-back`, data),
  // Approver (Review step 3): a sent line back to "not sent" { lineIds }
  undoSend: async (id, lineIds) => apiClient.post(`/inventory/material-requisition/${id}/undo-send`, { lineIds }),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.CANCEL(id), data),
  // Cancelled MR -> a new draft copy (<number>-1, amendedFrom = this one)
  amend: async (id) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.AMEND(id)),
  getStats: async (options) => apiClient.get('/inventory/material-requisition/stats', options),
  // Review queue (Inventory > Review); reviewStatus = pending | approved | rejected | all
  getReviewQueue: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.MATERIAL_REQUISITION.REVIEW_QUEUE}${queryString}`);
  },
  getReviewStats: async (options) => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.REVIEW_STATS, options),
  // Per item: quantity still needing an RFQ (+ RFQs already raised for this MR)
  getRfqPlan: async (id, options) => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.RFQ_PLAN(id), options),
  // Re-order MR after a debit note: the old RFQ's runner-up quotes / a new RFQ
  shortfallSourcing: async (id, options) => apiClient.get(`${ENDPOINTS.MATERIAL_REQUISITION.DETAIL(id)}/shortfall-sourcing`, options),
  // The earlier RFQ in full (why, who was asked, every quote, what was decided, what happened after) for Create RFQ
  earlierRfq: async (id, options) => apiClient.get(`${ENDPOINTS.MATERIAL_REQUISITION.DETAIL(id)}/earlier-rfq`, options),
  // The sales order grew (SOB page): what the Job Card / MR lack, and "Create supplementary MR" (2026-10-23)
  orderIncrease: async (sobId, options) => apiClient.get(`/inventory/material-requisition/order-increase/${sobId}`, options),
  // expected: what the panel showed ({ mode, to, extraSheets }); the server refuses when it has changed meanwhile
  applyOrderIncrease: async (sobId, expected) => apiClient.post(`/inventory/material-requisition/order-increase/${sobId}`, expected ? { expected } : {}),
  undoOrderIncrease: async (sobId) => apiClient.post(`/inventory/material-requisition/order-increase/${sobId}/undo`),
  // { onHand, reserved, free, reservedFor } of one item; free = not reserved for open Job Card MRs
  // Close an approved MR whose remaining quantity is no longer needed / re-open it
  close: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.CLOSE(id), data),
  reopen: async (id) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.REOPEN(id)),
  // Accept a substitute material for part of an approved line: { lineId, quantity, reason, substitute: { itemName, gsm, ... } }
  substitute: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.SUBSTITUTE(id), data),
  // Production sign-off on a substitute line: { lineId, approve, note }
  signOffSubstitute: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_REQUISITION.SUBSTITUTE_SIGNOFF(id), data),
  // Sales Orders (SOB) a new MR can be raised for: { sobNo, client, hasJobCard, openMr }
  getFreeStock: async (params = {}) => apiClient.get(`${ENDPOINTS.MATERIAL_REQUISITION.FREE_STOCK}${buildQueryParams(params)}`),
  // Linked documents (counts + numbers) and the amendment of a cancelled MR, for the MR page's Connections tab
  getConnections: async (id, options) => apiClient.get(ENDPOINTS.MATERIAL_REQUISITION.CONNECTIONS(id), options),
};

// ============================================
// PURCHASE ORDER SERVICE
// ============================================
/**
 * Purchase Order Service
 * Manages PO workflow (create → submit → approve → send to vendor → receive)
 * @property {Function} getAll - Get all POs with pagination
 * @property {Function} getById - Get PO by ID
 * @property {Function} create - Create new PO
 * @property {Function} update - Update PO
 * @property {Function} delete - Delete PO
 * @property {Function} getDropdownForGRN - Get POs ready for GRN
 * @property {Function} getPendingApprovals - Get POs pending approval
 * @property {Function} getPendingReceipt - Get POs awaiting receipt
 * @property {Function} getByVendor - Get POs by vendor
 * @property {Function} submit - Submit PO for approval
 * @property {Function} approve - Approve PO
 * @property {Function} reject - Reject PO
 * @property {Function} sendToVendor - Send PO to vendor
 * @property {Function} cancel - Cancel PO
 */
export const purchaseOrderService = {
  // A PO straight from an approved MR: lines still to buy in the item's locked purchase unit, master rate, last rate
  prefillFromMr: async (mrId, itemType) => apiClient.get(`/inventory/purchase-order/prefill/${mrId}${itemType ? `?itemType=${encodeURIComponent(itemType)}` : ""}`),
  // Re-order after a debit note: a draft PO from one of the old RFQ's other quotes (no new RFQ)
  fromOldQuote: async (data) => apiClient.post("/inventory/purchase-order/from-old-quote", data),
  // "Create PO" on a waiting row of the RFQ list: first the draft unsaved (preview saves nothing), then Confirm
  // creates it { materialRequisition, itemType, expected: the preview's fingerprint }
  previewFromMr: async (data) => apiClient.post("/inventory/purchase-order/from-mr/preview", data),
  createFromMr: async (data) => apiClient.post("/inventory/purchase-order/from-mr", data),
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.PURCHASE_ORDER.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.PURCHASE_ORDER.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.PURCHASE_ORDER.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.PURCHASE_ORDER.DELETE(id)),
  getDropdownForGRN: async () => apiClient.get(ENDPOINTS.PURCHASE_ORDER.DROPDOWN_FOR_GRN),
  getPendingApprovals: async () => apiClient.get(ENDPOINTS.PURCHASE_ORDER.PENDING_APPROVALS),
  getPendingReceipt: async () => apiClient.get(ENDPOINTS.PURCHASE_ORDER.PENDING_RECEIPT),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.PURCHASE_ORDER.BY_VENDOR(vendorId)),
  submit: async (id) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.SUBMIT(id)),
  approve: async (id) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.APPROVE(id)),
  reject: async (id, data) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.REJECT(id), data),
  // sendVia: "email" (PDF + confirm link) or "manual"
  sendToVendor: async (id, data = {}) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.SEND_TO_VENDOR(id), data),
  resendEmail: async (id, data) => apiClient.post(`/inventory/purchase-order/${id}/resend-email`, data || {}),
  resendWhatsApp: async (id) => apiClient.post(`/inventory/purchase-order/${id}/resend-whatsapp`),
  // Change order: keeps the sent version, opens the PO for editing as the next revision
  revise: async (id, data) => apiClient.post(`/inventory/purchase-order/${id}/revise`, data),
  discardRevision: async (id) => apiClient.post(`/inventory/purchase-order/${id}/discard-revision`),
  // Send a PO the supplier rejected again, unchanged, with a note
  reopen: async (id, data) => apiClient.post(`/inventory/purchase-order/${id}/reopen`, data),
  getSupplierLink: async (id) => apiClient.get(`/inventory/purchase-order/${id}/supplier-link`),
  // Download the PO PDF (needs the login token, so it is fetched and saved as a file)
  downloadPdf: async (id, poNumber = "purchase-order") => {
    const response = await fetch(`${API_BASE_URL}/inventory/purchase-order/${id}/pdf`, { headers: buildHeaders() });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.message || "Could not download the PDF");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${poNumber}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  cancel: async (id, data) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.CANCEL(id), data),
  // Cancelled PO -> a new draft copy (<number>-1). A PO still with the supplier uses revise instead.
  amend: async (id) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.AMEND(id)),
  // Close what is still open on a partially received PO: { lines: [{ poItemId, qty }], reason }
  shortClose: async (id, data) => apiClient.post(ENDPOINTS.PURCHASE_ORDER.SHORT_CLOSE(id), data),
  // On hold (e.g. the client's payment is pending): { reason } / resume: { note }
  hold: async (id, data) => apiClient.post(`/inventory/purchase-order/${id}/hold`, data),
  resume: async (id, data = {}) => apiClient.post(`/inventory/purchase-order/${id}/resume`, data),
  remindDelivery: async (id, data = {}) => apiClient.post(`/inventory/purchase-order/${id}/remind-delivery`, data),
  // The supplier confirmed by phone: { confirmedDeliveryDate, contactName, referenceNo, remarks, revision }
  getStats: async (options) => apiClient.get('/inventory/purchase-order/stats', options),
};

// ============================================
// GRN SERVICE
// ============================================
/**
 * Goods Receipt Note (GRN) Service
 * Manages goods receipt workflow (create → QC → post to stock)
 * @property {Function} getAll - Get all GRNs with pagination
 * @property {Function} getById - Get GRN by ID
 * @property {Function} create - Create new GRN
 * @property {Function} update - Update GRN
 * @property {Function} delete - Delete GRN
 * @property {Function} getPendingQC - Get GRNs pending quality check
 * @property {Function} getReadyToPost - Get GRNs ready to post
 * @property {Function} getByPO - Get GRNs by purchase order
 * @property {Function} getByVendor - Get GRNs by vendor
 * @property {Function} submitQC - Submit for QC
 * @property {Function} completeQC - Complete QC with results
 * @property {Function} skipQC - Skip QC (if allowed)
 * @property {Function} post - Post GRN to stock
 * @property {Function} cancel - Cancel GRN
 */
export const grnService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.GRN.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.GRN.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.GRN.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.GRN.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.GRN.DELETE(id)),
  getPendingQC: async () => apiClient.get(ENDPOINTS.GRN.PENDING_QC),
  getReadyToPost: async () => apiClient.get(ENDPOINTS.GRN.READY_TO_POST),
  getByPO: async (poId) => apiClient.get(ENDPOINTS.GRN.BY_PO(poId)),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.GRN.BY_VENDOR(vendorId)),
  submitQC: async (id) => apiClient.post(ENDPOINTS.GRN.SUBMIT_QC(id)),
  completeQC: async (id, data) => apiClient.post(ENDPOINTS.GRN.COMPLETE_QC(id), data),
  skipQC: async (id) => apiClient.post(ENDPOINTS.GRN.SKIP_QC(id)),
  post: async (id) => apiClient.post(ENDPOINTS.GRN.POST(id)),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.GRN.CANCEL(id), data),
  resetQC: async (id) => apiClient.post(ENDPOINTS.GRN.RESET_QC(id)),
  // Cancelled GRN -> a new draft copy
  amend: async (id) => apiClient.post(ENDPOINTS.GRN.AMEND(id)),
  getStats: async (options) => apiClient.get('/inventory/grn/stats', options),
  // Per status (+ retest / sent to QC), for the GRN and Quality Check list buttons
  getCounts: async (options) => apiClient.get('/inventory/grn/counts', options),
};

// ============================================
// MATERIAL ISSUE SERVICE
// ============================================
/**
 * Material Issue Service
 * Manages material issue to production (issue → return)
 * @property {Function} getAll - Get all issues with pagination
 * @property {Function} getById - Get issue by ID
 * @property {Function} create - Create new issue
 * @property {Function} update - Update issue
 * @property {Function} delete - Delete issue
 * @property {Function} getPending - Get pending issues
 * @property {Function} getPendingReturns - Get pending returns
 * @property {Function} getByJobCard - Get issues by job card
 * @property {Function} getByMR - Get issues by material requisition
 * @property {Function} confirmIssue - Confirm material issued
 * @property {Function} recordReturn - Record material return
 * @property {Function} cancel - Cancel issue
 */
export const materialIssueService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.MATERIAL_ISSUE.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.MATERIAL_ISSUE.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.MATERIAL_ISSUE.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.MATERIAL_ISSUE.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.MATERIAL_ISSUE.DELETE(id)),
  getPending: async () => apiClient.get(ENDPOINTS.MATERIAL_ISSUE.PENDING),
  getPendingReturns: async () => apiClient.get(ENDPOINTS.MATERIAL_ISSUE.PENDING_RETURNS),
  getByJobCard: async (jobCardId) => apiClient.get(ENDPOINTS.MATERIAL_ISSUE.BY_JOB_CARD(jobCardId)),
  getByMR: async (mrId) => apiClient.get(ENDPOINTS.MATERIAL_ISSUE.BY_MR(mrId)),
  confirmIssue: async (id) => apiClient.post(ENDPOINTS.MATERIAL_ISSUE.ISSUE(id)),
  recordReturn: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_ISSUE.RETURN(id), data),
  cancelReturn: async (id, returnIndex, data) => apiClient.post(ENDPOINTS.MATERIAL_ISSUE.CANCEL_RETURN(id, returnIndex), data),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.MATERIAL_ISSUE.CANCEL(id), data),
  // Cancelled issue -> a new draft copy (POST /inventory/material-issue/:id/amend)
  amend: async (id) => apiClient.post(`${ENDPOINTS.MATERIAL_ISSUE.DETAIL(id)}/amend`),
  getStats: async (options) => apiClient.get('/inventory/material-issue/stats', options),
  getCounts: async (options) => apiClient.get('/inventory/material-issue/counts', options),
};

// ============================================
// STOCK ADJUSTMENT SERVICE
// ============================================
/**
 * Stock Adjustment Service
 * Manages stock adjustments (damage, loss, found, correction)
 * @property {Function} getAll - Get all adjustments with pagination
 * @property {Function} getById - Get adjustment by ID
 * @property {Function} create - Create new adjustment
 * @property {Function} update - Update adjustment
 * @property {Function} delete - Delete adjustment
 * @property {Function} getPendingApprovals - Get adjustments pending approval
 * @property {Function} getSummaryByReason - Get summary grouped by reason
 * @property {Function} getByAudit - Get adjustments from audit
 * @property {Function} submit - Submit for approval
 * @property {Function} approve - Approve adjustment
 * @property {Function} reject - Reject adjustment
 * @property {Function} post - Post to stock
 * @property {Function} cancel - Cancel adjustment
 */
// Gate entries (#29): the delivery at the gate before the GRN; unordered deliveries (#34)
export const gateEntryService = {
  getAll: async (params = {}, options) => apiClient.get(`/inventory/gate-entries${buildQueryParams(params)}`, options),
  getById: async (id, options) => apiClient.get(`/inventory/gate-entries/${id}`, options),
  create: async (data) => apiClient.post('/inventory/gate-entries', data),
  update: async (id, data) => apiClient.put(`/inventory/gate-entries/${id}`, data),
  linkPo: async (id, data) => apiClient.post(`/inventory/gate-entries/${id}/link-po`, data),
  returnAtGate: async (id, data) => apiClient.post(`/inventory/gate-entries/${id}/return`, data),
  cancel: async (id, data) => apiClient.post(`/inventory/gate-entries/${id}/cancel`, data),
  getCounts: async (options) => apiClient.get('/inventory/gate-entries/counts', options),
};

// Supplier terms (F5): item terms (MOQ / pack size, #14), rate contracts (#27), vendor rating (#23)
export const supplierTermsService = {
  listItems: async (params = {}, options) => apiClient.get(`/inventory/supplier-terms/items${buildQueryParams(params)}`, options),
  saveItem: async (data, id) => (id ? apiClient.put(`/inventory/supplier-terms/items/${id}`, data) : apiClient.post('/inventory/supplier-terms/items', data)),
  deleteItem: async (id) => apiClient.delete(`/inventory/supplier-terms/items/${id}`),
  listContracts: async (params = {}, options) => apiClient.get(`/inventory/supplier-terms/contracts${buildQueryParams(params)}`, options),
  getContract: async (id, options) => apiClient.get(`/inventory/supplier-terms/contracts/${id}`, options),
  saveContract: async (data, id) => (id ? apiClient.put(`/inventory/supplier-terms/contracts/${id}`, data) : apiClient.post('/inventory/supplier-terms/contracts', data)),
  activateContract: async (id) => apiClient.post(`/inventory/supplier-terms/contracts/${id}/activate`),
  closeContract: async (id, data) => apiClient.post(`/inventory/supplier-terms/contracts/${id}/close`, data),
  rating: async (supplierIds = [], options) => apiClient.get(`/inventory/supplier-terms/rating?suppliers=${supplierIds.join(",")}`, options),
};

// Stock transfers (#58): putaway, bin transfer, release from quarantine, scrap
export const stockTransferService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.STOCK_TRANSFER.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.STOCK_TRANSFER.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.STOCK_TRANSFER.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.STOCK_TRANSFER.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.STOCK_TRANSFER.DELETE(id)),
  submit: async (id) => apiClient.post(ENDPOINTS.STOCK_TRANSFER.SUBMIT(id)),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.STOCK_TRANSFER.CANCEL(id), data),
  getCounts: async (options) => apiClient.get('/inventory/stock-transfers/counts', options),
};

export const stockAdjustmentService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.STOCK_ADJUSTMENT.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.STOCK_ADJUSTMENT.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.STOCK_ADJUSTMENT.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.STOCK_ADJUSTMENT.DELETE(id)),
  getPendingApprovals: async () => apiClient.get(ENDPOINTS.STOCK_ADJUSTMENT.PENDING_APPROVALS),
  getSummaryByReason: async () => apiClient.get(ENDPOINTS.STOCK_ADJUSTMENT.SUMMARY_BY_REASON),
  getByAudit: async (auditId) => apiClient.get(ENDPOINTS.STOCK_ADJUSTMENT.BY_AUDIT(auditId)),
  submit: async (id) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.SUBMIT(id)),
  approve: async (id) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.APPROVE(id)),
  reject: async (id, data) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.REJECT(id), data),
  post: async (id) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.POST(id)),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.CANCEL(id), data),
  // Cancelled adjustment -> a new draft copy
  amend: async (id) => apiClient.post(ENDPOINTS.STOCK_ADJUSTMENT.AMEND(id)),
  getCounts: async (options) => apiClient.get('/inventory/adjustments/counts', options),
};

// ============================================
// INVENTORY AUDIT SERVICE
// ============================================
/**
 * Inventory Audit Service
 * Manages physical inventory counts and variance analysis
 * @property {Function} getAll - Get all audits with pagination
 * @property {Function} getById - Get audit by ID
 * @property {Function} create - Create new audit
 * @property {Function} update - Update audit
 * @property {Function} delete - Delete audit
 * @property {Function} getPendingReview - Get audits pending review
 * @property {Function} getInProgress - Get audits in progress
 * @property {Function} initialize - Initialize audit with items
 * @property {Function} start - Start counting
 * @property {Function} recordCount - Record item count
 * @property {Function} recordRecount - Record recount
 * @property {Function} bulkCount - Bulk count update
 * @property {Function} submit - Submit audit
 * @property {Function} complete - Complete audit
 * @property {Function} generateAdjustments - Generate stock adjustments
 * @property {Function} getVarianceSummary - Get variance report
 * @property {Function} cancel - Cancel audit
 */
export const inventoryAuditService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_AUDIT.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.INVENTORY_AUDIT.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.INVENTORY_AUDIT.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.INVENTORY_AUDIT.DELETE(id)),
  getPendingReview: async () => apiClient.get(ENDPOINTS.INVENTORY_AUDIT.PENDING_REVIEW),
  getInProgress: async () => apiClient.get(ENDPOINTS.INVENTORY_AUDIT.IN_PROGRESS),
  initialize: async (id) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.INITIALIZE(id)),
  start: async (id) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.START(id)),
  recordCount: async (id, itemIndex, data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.COUNT(id, itemIndex), data),
  recordRecount: async (id, itemIndex, data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.RECOUNT(id, itemIndex), data),
  bulkCount: async (id, data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.BULK_COUNT(id), data),
  submit: async (id) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.SUBMIT(id)),
  complete: async (id, data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.COMPLETE(id), data),
  generateAdjustments: async (id) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.GENERATE_ADJUSTMENTS(id)),
  getVarianceSummary: async (id) => apiClient.get(ENDPOINTS.INVENTORY_AUDIT.VARIANCE_SUMMARY(id)),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.INVENTORY_AUDIT.CANCEL(id), data),
};

// ============================================
// VENDOR RFQ SERVICE
// ============================================
/**
 * Vendor RFQ (Request for Quotation) Service
 * Manages quotation requests and vendor quote comparison
 * @property {Function} getAll - Get all RFQs with pagination
 * @property {Function} getById - Get RFQ by ID
 * @property {Function} create - Create new RFQ
 * @property {Function} update - Update RFQ
 * @property {Function} delete - Delete RFQ
 * @property {Function} getPending - Get pending RFQs
 * @property {Function} getByVendor - Get RFQs by vendor
 * @property {Function} getQuote - Get quote details
 * @property {Function} updateQuote - Update quote
 * @property {Function} send - Send RFQ to vendors
 * @property {Function} recordQuote - Record vendor quote
 * @property {Function} selectQuote - Select winning quote
 * @property {Function} generatePO - Generate PO from RFQ
 * @property {Function} cancel - Cancel RFQ
 */
export const vendorRFQService = {
  /** A file the supplier attached to its quotation (on the supplier page) */
  downloadQuoteAttachment: async (quoteId, file) => saveDownload(`${API_BASE_URL}/inventory/rfq/quote/${quoteId}/attachments/${file._id}`, file.fileName),
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.VENDOR_RFQ.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.VENDOR_RFQ.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.VENDOR_RFQ.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.VENDOR_RFQ.DELETE(id)),
  getPending: async () => apiClient.get(ENDPOINTS.VENDOR_RFQ.PENDING),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.VENDOR_RFQ.BY_VENDOR(vendorId)),
  getQuote: async (quoteId) => apiClient.get(ENDPOINTS.VENDOR_RFQ.QUOTE_DETAIL(quoteId)),
  updateQuote: async (quoteId, data) => apiClient.put(ENDPOINTS.VENDOR_RFQ.QUOTE_UPDATE(quoteId), data),
  send: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.SEND(id), data),
  recordQuote: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.RECORD_QUOTE(id), data),
  selectQuote: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.SELECT_QUOTE(id), data),
  // acceptSubstitutes: also accept the quote's alternate offers on the MR (needs the MR approve permission)
  generatePO: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.GENERATE_PO(id), data),
  // Undo the supplier selection before any PO is made from the RFQ; data { reason }
  undoSelection: async (id, data) => apiClient.post(`/inventory/rfq/${id}/undo-selection`, data),
  removeQuote: async (id, quoteId, data) => apiClient.post(`/inventory/rfq/${id}/quotes/${quoteId}/remove`, data),
  // L2 fallback: quotations an open award can go to (released from a cancelled / short-closed PO, or of an
  // expired quotation), the re-award itself, and releasing the open quantity to a new RFQ (#16 / #22)
  fallbackOptions: async (id, source) => {
    const { purchaseOrderId, fromQuoteId } = typeof source === "string" ? { purchaseOrderId: source } : source || {};
    const query = purchaseOrderId ? `purchaseOrderId=${purchaseOrderId}` : `fromQuoteId=${fromQuoteId}`;
    return apiClient.get(`${ENDPOINTS.VENDOR_RFQ.FALLBACK_OPTIONS(id)}?${query}`);
  },
  reaward: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.REAWARD(id), data),
  dropAward: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.DROP_AWARD(id), data),
  // Quotation validity (#12): ask the supplier to extend, record an extension, reopen a supplier for revision
  requestExtension: async (id, quoteId, data = {}) => apiClient.post(ENDPOINTS.VENDOR_RFQ.REQUEST_EXTENSION(id, quoteId), data),
  extendQuote: async (id, quoteId, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.EXTEND_QUOTE(id, quoteId), data),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.VENDOR_RFQ.CANCEL(id), data),
  getStats: async (options) => apiClient.get('/inventory/rfq/stats', options),
  // Supplier communication (email, quotation links, reminders, deadline)
  getEmailStatus: async () => apiClient.get('/inventory/rfq/email-status'),
  remind: async (id, entryIds = []) => apiClient.post(`/inventory/rfq/${id}/remind`, { entryIds }),
  resendEmail: async (id, entryId) => apiClient.post(`/inventory/rfq/${id}/suppliers/${entryId}/resend`),
  getSupplierLink: async (id, entryId) => apiClient.get(`/inventory/rfq/${id}/suppliers/${entryId}/link`),
  regenerateSupplierLink: async (id, entryId, data = {}) => apiClient.post(`/inventory/rfq/${id}/suppliers/${entryId}/regenerate-link`, data),
  changeDeadline: async (id, data) => apiClient.patch(`/inventory/rfq/${id}/deadline`, data),
  addSuppliers: async (id, data) => apiClient.post(`/inventory/rfq/${id}/suppliers`, data),
  sendWhatsApp: async (id, entryId) => apiClient.post(`/inventory/rfq/${id}/suppliers/${entryId}/whatsapp`),
  withdrawSupplier: async (id, entryId, data = {}) => apiClient.post(`/inventory/rfq/${id}/suppliers/${entryId}/withdraw`, data),
};

// ============================================
// QUOTATION REVIEW (COMPARATIVE STATEMENT) SERVICE
// ============================================
/**
 * Quotation Review (CS): the buyer sends an RFQ's quotes for review from the RFQ's Compare step; the reviewer
 * selects (single or split), sends back or cancels, and sends the selection for PO (draft POs). The quotes are
 * frozen in the CS's snapshot when sent (point-in-time rule); the RFQ's quotes are locked while it is in review.
 */
// Is WhatsApp switched on on this server (WHATSAPP_ENABLED)? Any signed-in user
export const whatsappService = {
  enabled: async (options) => apiClient.get('/inventory/whatsapp/enabled', options),
};

export const quotationReviewService = {
  // params: { status, search, page, limit }
  getAll: async (params = {}, options) => apiClient.get(`${ENDPOINTS.QUOTATION_REVIEW.LIST}${buildQueryParams(params)}`, options),
  // { pending_review, selected, sent_for_po, returned, cancelled }
  getCounts: async (options) => apiClient.get(ENDPOINTS.QUOTATION_REVIEW.COUNTS, options),
  // { cs, rfq (live, as GET /rfq/:id), quotes (live), canSelect, reasonCannotSelect }
  getById: async (id, options) => apiClient.get(ENDPOINTS.QUOTATION_REVIEW.DETAIL(id), options),
  sendFromRfq: async (rfqId, data = {}) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.SEND_FROM_RFQ(rfqId), data),
  // Same body as POST /rfq/:id/select-quote: { quoteId, selectionReason } or { awards, selectionReason }
  select: async (id, data) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.SELECT(id), data),
  undoSelection: async (id, data = {}) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.UNDO_SELECTION(id), data),
  // -> { purchaseOrders }
  sendForPo: async (id, data = {}) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.SEND_FOR_PO(id), data),
  sendBack: async (id, data) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.SEND_BACK(id), data),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.CANCEL(id), data),
  // After a PO is cancelled / an award released (same bodies as the RFQ's drop-award / reaward)
  dropAward: async (id, data) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.DROP_AWARD(id), data),
  reaward: async (id, data) => apiClient.post(ENDPOINTS.QUOTATION_REVIEW.REAWARD(id), data),
  // The quotations an open award can go to (source: { purchaseOrderId } | { fromQuoteId })
  fallbackOptions: async (id, { purchaseOrderId, fromQuoteId } = {}) => apiClient.get(`${ENDPOINTS.QUOTATION_REVIEW.FALLBACK_OPTIONS(id)}?${purchaseOrderId ? `purchaseOrderId=${purchaseOrderId}` : `fromQuoteId=${fromQuoteId}`}`),
};

// ============================================
// INVENTORY REPORTS SERVICE
// ============================================
/**
 * Inventory Reports Service
 * Generates various inventory reports and analytics
 * @property {Function} getStockSummary - Stock summary report
 * @property {Function} getStockMovement - Stock movement report
 * @property {Function} getLowStock - Low stock report
 * @property {Function} getDeadStock - Dead/slow-moving stock report
 * @property {Function} getTransactionHistory - Transaction history report
 * @property {Function} getVendorPurchase - Vendor purchase analysis
 * @property {Function} getConsumption - Consumption report
 */
export const inventoryReportsService = {
  getStockSummary: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.STOCK_SUMMARY}${queryString}`);
  },
  getStockMovement: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.STOCK_MOVEMENT}${queryString}`);
  },
  getLowStock: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.LOW_STOCK}${queryString}`);
  },
  getDeadStock: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.DEAD_STOCK}${queryString}`);
  },
  getStockAging: async (params = {}, config = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.STOCK_AGING}${queryString}`, config);
  },
  getTransactionHistory: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.TRANSACTION_HISTORY}${queryString}`);
  },
  getVendorPurchase: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.VENDOR_PURCHASE}${queryString}`);
  },
  getConsumption: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_REPORTS.CONSUMPTION}${queryString}`);
  },
};

// ============================================
// INVENTORY DASHBOARD SERVICE
// ============================================
/**
 * Inventory Dashboard Service
 * Provides dashboard widgets and KPIs
 * @property {Function} getAll - Get all dashboard data
 * @property {Function} getStockSummary - Stock summary widget
 * @property {Function} getPendingApprovals - Pending approvals count
 * @property {Function} getRecentTransactions - Recent transactions list
 * @property {Function} getLowStockCount - Low stock alert count
 * @property {Function} getStockByCategory - Stock by category chart
 * @property {Function} getMonthlyTrend - Monthly trend chart
 * @property {Function} getTodayActivity - Today's activity summary
 * @property {Function} getDocumentCounts - Document status counts
 * @property {Function} getTopItems - Top moving items
 * @property {Function} getExpiringItems - Expiring items alert
 */
export const inventoryDashboardService = {
  getAll: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.ALL),
  getStockSummary: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.STOCK_SUMMARY),
  getPendingApprovals: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.PENDING_APPROVALS),
  getRecentTransactions: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_DASHBOARD.RECENT_TRANSACTIONS}${queryString}`);
  },
  getLowStockCount: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.LOW_STOCK_COUNT),
  getStockByCategory: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.STOCK_BY_CATEGORY),
  getMonthlyTrend: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_DASHBOARD.MONTHLY_TREND}${queryString}`);
  },
  getTodayActivity: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.TODAY_ACTIVITY),
  getDocumentCounts: async () => apiClient.get(ENDPOINTS.INVENTORY_DASHBOARD.DOCUMENT_COUNTS),
  getTopItems: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_DASHBOARD.TOP_ITEMS}${queryString}`);
  },
  getExpiringItems: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.INVENTORY_DASHBOARD.EXPIRING_ITEMS}${queryString}`);
  },
};

// ============================================
// PURCHASE RETURN SERVICE
// ============================================
export const purchaseReturnService = {
  // Material review of rejected goods: { note, lines: [{ lineId, keep, retest, scrap }] }; retest result: { note, lines: [{ lineId, passed, failed }] }
  review: async (id, data) => apiClient.post(`/inventory/purchase-return/${id}/review`, data),
  retestResult: async (id, data) => apiClient.post(`/inventory/purchase-return/${id}/retest-result`, data),
  // #47: uphold the rejection or accept the supplier's dispute (goods kept)
  resolveSupplierDispute: async (id, data) => apiClient.post(`/inventory/purchase-return/${id}/resolve-supplier-dispute`, data),
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.PURCHASE_RETURN.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.DETAIL(id), options),
  update: async (id, data) => apiClient.put(ENDPOINTS.PURCHASE_RETURN.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.PURCHASE_RETURN.DELETE(id)),
  getPending: async () => apiClient.get(ENDPOINTS.PURCHASE_RETURN.PENDING),
  getStats: async (options) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.STATS, options),
  getCounts: async (options) => apiClient.get('/inventory/purchase-return/counts', options),
  getByGRN: async (grnId) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.BY_GRN(grnId)),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.BY_VENDOR(vendorId)),
  canCreateFromGRN: async (grnId) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.CAN_CREATE(grnId)),
  sendToVendor: async (id, data = {}) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.SEND_TO_VENDOR(id), data),
  cancel: async (id, data = {}) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.CANCEL(id), data),
  // Return flow
  getFull: async (id, options) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.FULL(id), options),
  getSupplierLink: async (id) => apiClient.get(ENDPOINTS.PURCHASE_RETURN.SUPPLIER_LINK(id)),
  resendEmail: async (id) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.RESEND_EMAIL(id)),
  recordDecision: async (id, data) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.DECISION(id), data),
  switchToDebitNote: async (id, reason) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.SWITCH_TO_DEBIT_NOTE(id), { reason }),
  remind: async (id) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.REMIND(id)),
  recordGoodsReturned: async (id, data) => apiClient.post(ENDPOINTS.PURCHASE_RETURN.GOODS_RETURNED(id), data),
};

// ============================================
// DEBIT NOTE SERVICE
// ============================================
export const debitNoteService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.DEBIT_NOTE.LIST}${queryString}`);
  },
  getById: async (id, options) => apiClient.get(ENDPOINTS.DEBIT_NOTE.DETAIL(id), options),
  create: async (data) => apiClient.post(ENDPOINTS.DEBIT_NOTE.CREATE, data),
  update: async (id, data) => apiClient.put(ENDPOINTS.DEBIT_NOTE.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.DEBIT_NOTE.DELETE(id)),
  getPending: async () => apiClient.get(ENDPOINTS.DEBIT_NOTE.PENDING),
  getStats: async (options) => apiClient.get(ENDPOINTS.DEBIT_NOTE.STATS, options),
  getCounts: async (options) => apiClient.get('/inventory/debit-note/counts', options),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.DEBIT_NOTE.BY_VENDOR(vendorId)),
  getByPurchaseReturn: async (prId) => apiClient.get(ENDPOINTS.DEBIT_NOTE.BY_PURCHASE_RETURN(prId)),
  send: async (id) => apiClient.post(ENDPOINTS.DEBIT_NOTE.SEND(id)),
  accept: async (id) => apiClient.post(ENDPOINTS.DEBIT_NOTE.ACCEPT(id)),
  settle: async (id, data) => apiClient.post(ENDPOINTS.DEBIT_NOTE.SETTLE(id), data),
  dispute: async (id, data = {}) => apiClient.post(ENDPOINTS.DEBIT_NOTE.DISPUTE(id), data),
  resolveDispute: async (id, data = {}) => apiClient.post(ENDPOINTS.DEBIT_NOTE.RESOLVE_DISPUTE(id), data),
  cancel: async (id, data = {}) => apiClient.post(ENDPOINTS.DEBIT_NOTE.CANCEL(id), data),
};

// ============================================
// REORDER LEVELS / LOW STOCK (2026-10-26)
// ============================================
/**
 * Reorder levels per item and Stock › Low stock: the items whose projected stock is at or below their level, the
 * projected stock of one item (MR form hint, item stock page) and one draft MR for the ticked items
 */
export const reorderService = {
  getRules: async (params = {}, options) => apiClient.get(`/inventory/reorder/rules${buildQueryParams(params)}`, options),
  getLow: async (params = {}, options) => apiClient.get(`/inventory/reorder/low${buildQueryParams(params)}`, options),
  getCount: async (options) => apiClient.get('/inventory/reorder/count', options),
  // { itemType, item | itemName, unit, excludeMrId }
  getProjected: async (params = {}, options) => apiClient.get(`/inventory/reorder/projected${buildQueryParams(params)}`, options),
  createRule: async (data) => apiClient.post('/inventory/reorder/rules', data),
  updateRule: async (id, data) => apiClient.put(`/inventory/reorder/rules/${id}`, data),
  deleteRule: async (id) => apiClient.delete(`/inventory/reorder/rules/${id}`),
  // { lines: [{ ruleId, quantity }] } -> the draft MR
  createMr: async (data) => apiClient.post('/inventory/reorder/create-mr', data),
};

// ============================================
// COMBINED EXPORT
// ============================================
export const inventoryModuleService = {
  location: inventoryLocationService,
  stock: inventoryStockService,
  settings: inventorySettingsService,
  materialRequisition: materialRequisitionService,
  purchaseOrder: purchaseOrderService,
  grn: grnService,
  materialIssue: materialIssueService,
  stockAdjustment: stockAdjustmentService,
  inventoryAudit: inventoryAuditService,
  vendorRFQ: vendorRFQService,
  quotationReview: quotationReviewService,
  reports: inventoryReportsService,
  dashboard: inventoryDashboardService,
  purchaseReturn: purchaseReturnService,
  debitNote: debitNoteService,
  reorder: reorderService,
};

export default inventoryModuleService;
