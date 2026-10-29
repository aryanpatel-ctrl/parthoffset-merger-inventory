/**
 * API Endpoint Constants
 * All backend API endpoints in one place
 * Base URL is handled by the API client
 */

// Helper to create standard CRUD endpoints
const createCrudEndpoints = (basePath) => ({
  LIST: basePath,
  CREATE: basePath,
  DETAIL: (id) => `${basePath}/${id}`,
  UPDATE: (id) => `${basePath}/${id}`,
  DELETE: (id) => `${basePath}/${id}`,
});

export const ENDPOINTS = {
  // Authentication
  AUTH: {
    LOGIN: '/login',
    LOGOUT: '/logout',
    REFRESH_TOKEN: '/refresh-token',
    CURRENT_USER: '/auth/current-user',
    CHANGE_PASSWORD: '/auth/change-password',
    FORGOT_PASSWORD: '/forgot-password',
    RESET_PASSWORD: '/reset-password',
  },

  // Dashboard
  DASHBOARD: {
    STATS: '/dashboard',
    CHARTS: '/dashboard/charts',
  },

  // User Management
  USER: {
    ...createCrudEndpoints('/user'),
    PROFILE: '/user/profile',
    UPDATE_STATUS: (id) => `/user/${id}/status`,
  },

  // Role Management
  ROLE: {
    ...createCrudEndpoints('/role'),
    UPDATE_PERMISSIONS: (id) => `/role/${id}/permissions`,
  },

  // Permission Management
  PERMISSION: {
    ...createCrudEndpoints('/permission'),
    ALL: '/permission/all', // No pagination endpoint
  },

  // Department
  DEPARTMENT: createCrudEndpoints('/department'),

  // Designation
  DESIGNATION: createCrudEndpoints('/designation'),

  // Client
  CLIENT: createCrudEndpoints('/client'),

  // Supplier
  SUPPLIER: createCrudEndpoints('/supplier'),

  // Vendor
  VENDOR: createCrudEndpoints('/vendor'),

  // Product
  PRODUCT: createCrudEndpoints('/product'),

  // Category
  CATEGORY: createCrudEndpoints('/category'),

  // Machine
  MACHINE: createCrudEndpoints('/machine'),

  // Order Received
  ORDER_RECEIVED: {
    ...createCrudEndpoints('/order-received'),
    BY_CLIENT: (clientId) => `/order-received/by-client/${clientId}`,
  },

  // Order Mode
  ORDER_MODE: createCrudEndpoints('/order-mode'),

  // Sales Order Booking
  SALES_ORDER_BOOKING: {
    ...createCrudEndpoints('/sales-order-booking'),
    BY_ORDER: (orderId) => `/sales-order-booking/by-order/${orderId}`,
  },

    // Art Work
  ART_WORK: {
    ...createCrudEndpoints('/art-work'),
    BY_SALES_ORDER: (salesOrderId) => `/art-work/by-sales-order/${salesOrderId}`,
    BATCHES_FOR_JOB_SHEET: '/art-work/batches-for-job-sheet',
  },

  // Job Sheet Preparation
  JOB_SHEET_PREPARATION: {
    ...createCrudEndpoints('/job-sheet-preparation'),
    BY_ART_WORK: (artWorkId) => `/job-sheet-preparation/by-art-work/${artWorkId}`,
  },

  // Job Card Scheduling
  JOB_CARD_GENERATE: {
    ...createCrudEndpoints('/job-card-generate'),
    BY_JOB_SHEET: (jobSheetId) => `/job-card-generate/by-job-sheet/${jobSheetId}`,
    VERIFY_STOCK: (id) => `/job-card-generate/${id}/verify-stock`,
    AUTO_VERIFY_STOCK: (id) => `/job-card-generate/${id}/auto-verify-stock`,
    STOCK_STATS: '/job-card-generate/stock-stats',
    FULL_DETAILS: (id) => `/job-card-generate/${id}/full-details`,
  },

  // Paper
  PAPER: createCrudEndpoints('/paper'),

  // Paper Type
  PAPER_TYPE: createCrudEndpoints('/paper-type'),

  // Ink and Chemical
  INK_AND_CHEMICAL: createCrudEndpoints('/ink-and-chemical'),

  // Offset Die
  OFFSET_DIE: createCrudEndpoints('/offset-die'),

  // Emboss Block
  EMBOSS_BLOCK: createCrudEndpoints('/emboss-block'),

  // Foils Block
  FOILS_BLOCK: createCrudEndpoints('/foils-block'),

  // Coating
  COATING: createCrudEndpoints('/coating'),

  // Lamination
  LAMINATION: createCrudEndpoints('/lamination'),

  // Pesting
  PESTING: createCrudEndpoints('/pesting'),

  // Binding
  BINDING: createCrudEndpoints('/binding'),

  // Process Approval - Emboss
  EMBOSS: createCrudEndpoints('/emboss'),

  // Process Approval - Foils
  FOILS: createCrudEndpoints('/foils'),

  // Process Approval - Die Drawing
  DIE_DRAWING: createCrudEndpoints('/die-drawing'),

  // Process Approval - Printing Plate
  PRINTING_PLATE: createCrudEndpoints('/printing-plate'),

  // Process Approval - Coating Plate
  COATING_PLATE: createCrudEndpoints('/coating-plate'),

  // GST
  GST: createCrudEndpoints('/gst'),

  // Audit Logs (replaced old Delete Logs)
  AUDIT_LOGS: {
    LIST: '/audit-logs',
    DETAIL: (id) => `/audit-logs/${id}`,
    MODULES: '/audit-logs/modules',
    STATISTICS: '/audit-logs/statistics',
    DOCUMENT_HISTORY: (documentId) => `/audit-logs/document/${documentId}`,
  },

  // Reports
  REPORTS: {
    ORDER_RECEIVED: '/reports/order-received',
    SALES_ORDER_BOOKING: '/reports/sales-order-booking',
    ART_WORK: '/reports/art-work',
    JOB_SHEET_PREPARATION: '/reports/job-sheet-preparation',
    FOILS: '/reports/foils',
    EMBOSS: '/reports/emboss',
    DIE_DRAWING: '/reports/die-drawing',
    PRINTING_PLATE: '/reports/printing-plate',
    COATING_PLATE: '/reports/coating-plate',
    PENDING_QTY: '/reports/pending-qty',
  },

  // Countries (static data)
  COUNTRIES: {
    LIST: '/countries',
    STATES: (countryId) => `/countries/${countryId}/states`,
    CITIES: (stateId) => `/states/${stateId}/cities`,
  },

  // ============================================
  // INVENTORY MODULE ENDPOINTS
  // ============================================

  // Inventory Locations
  INVENTORY_LOCATION: {
    ...createCrudEndpoints('/inventory/locations'),
    DROPDOWN: '/inventory/locations/dropdown',
    GROUPED: '/inventory/locations/grouped',
    TOGGLE_ACTIVE: (id) => `/inventory/locations/${id}/toggle-active`,
  },

  // Inventory Stock
  INVENTORY_STOCK: {
    LIST: '/inventory/stock',
    DETAIL: (id) => `/inventory/stock/${id}`,
    LOW_STOCK: '/inventory/stock/low-stock',
    SUMMARY: '/inventory/stock/summary',
    BY_ITEM: (itemType, itemId) => `/inventory/stock/item/${itemType}/${itemId}`,
    TRANSACTIONS: (id) => `/inventory/stock/${id}/transactions`,
    ADJUST: '/inventory/stock/adjust',
    UPDATE_LEVELS: (id) => `/inventory/stock/${id}/levels`,
    // Stock rows against the stock ledger (report) and the explicit repair of one row
    RECONCILE: '/inventory/stock/reconcile',
    REBUILD: (id) => `/inventory/stock/${id}/rebuild`,
  },

  // Inventory Transactions (Audit Log)
  INVENTORY_TRANSACTION: {
    LIST: '/inventory/transaction',
    DETAIL: (id) => `/inventory/transaction/${id}`,
    STATS: '/inventory/transaction/stats',
    BY_ITEM: (stockId) => `/inventory/transaction/by-item/${stockId}`,
  },

  // Inventory Settings
  INVENTORY_SETTINGS: {
    LIST: '/inventory/settings',
    DETAIL: (key) => `/inventory/settings/${key}`,
    UPDATE: (key) => `/inventory/settings/${key}`,
    UPDATE_BULK: '/inventory/settings',
    BY_CATEGORY: '/inventory/settings/by-category',
    SEED_DEFAULTS: '/inventory/settings/seed-defaults',
    GST: '/inventory/settings/gst',
    ENUMS: '/inventory/settings/enums',
    APPROVAL_RULES: '/inventory/settings/approval-rules',
  },

  // Material Requisition
  MATERIAL_REQUISITION: {
    ...createCrudEndpoints('/inventory/material-requisition'),
    DROPDOWN_FOR_PO: '/inventory/material-requisition/dropdown-for-po',
    PENDING_APPROVALS: '/inventory/material-requisition/pending-approvals',
    APPROVED: '/inventory/material-requisition/approved',
    REVIEW_QUEUE: '/inventory/material-requisition/review-queue',
    REVIEW_STATS: '/inventory/material-requisition/review-stats',
    RFQ_PLAN: (id) => `/inventory/material-requisition/${id}/rfq-plan`,
    FREE_STOCK: '/inventory/material-requisition/free-stock',
    CLOSE: (id) => `/inventory/material-requisition/${id}/close`,
    REOPEN: (id) => `/inventory/material-requisition/${id}/reopen`,
    SUBSTITUTE: (id) => `/inventory/material-requisition/${id}/substitute`,
    SUBSTITUTE_SIGNOFF: (id) => `/inventory/material-requisition/${id}/substitute-signoff`,
    CONNECTIONS: (id) => `/inventory/material-requisition/${id}/connections`,
    BY_JOB_CARD: (jobCardId) => `/inventory/material-requisition/by-job-card/${jobCardId}`,
    FROM_JOB_CARD: (jobCardId) => `/inventory/material-requisition/from-job-card/${jobCardId}`,
    SUBMIT: (id) => `/inventory/material-requisition/${id}/submit`,
    APPROVE: (id) => `/inventory/material-requisition/${id}/approve`,
    REJECT: (id) => `/inventory/material-requisition/${id}/reject`,
    CANCEL: (id) => `/inventory/material-requisition/${id}/cancel`,
    AMEND: (id) => `/inventory/material-requisition/${id}/amend`,
  },

  // Purchase Order
  PURCHASE_ORDER: {
    ...createCrudEndpoints('/inventory/purchase-order'),
    DROPDOWN_FOR_GRN: '/inventory/purchase-order/dropdown-for-grn',
    PENDING_APPROVALS: '/inventory/purchase-order/pending-approvals',
    PENDING_RECEIPT: '/inventory/purchase-order/pending-receipt',
    BY_VENDOR: (vendorId) => `/inventory/purchase-order/by-supplier/${vendorId}`,
    SUBMIT: (id) => `/inventory/purchase-order/${id}/submit`,
    APPROVE: (id) => `/inventory/purchase-order/${id}/approve`,
    REJECT: (id) => `/inventory/purchase-order/${id}/reject`,
    SEND_TO_VENDOR: (id) => `/inventory/purchase-order/${id}/send-to-vendor`,
    CANCEL: (id) => `/inventory/purchase-order/${id}/cancel`,
    AMEND: (id) => `/inventory/purchase-order/${id}/amend`,
    SHORT_CLOSE: (id) => `/inventory/purchase-order/${id}/short-close`,
  },

  // Goods Receipt Note (GRN)
  GRN: {
    ...createCrudEndpoints('/inventory/grn'),
    PENDING_QC: '/inventory/grn/pending-qc',
    READY_TO_POST: '/inventory/grn/ready-to-post',
    BY_PO: (poId) => `/inventory/grn/by-po/${poId}`,
    BY_VENDOR: (vendorId) => `/inventory/grn/by-supplier/${vendorId}`,
    SUBMIT_QC: (id) => `/inventory/grn/${id}/submit-qc`,
    COMPLETE_QC: (id) => `/inventory/grn/${id}/complete-qc`,
    SKIP_QC: (id) => `/inventory/grn/${id}/skip-qc`,
    POST: (id) => `/inventory/grn/${id}/post`,
    CANCEL: (id) => `/inventory/grn/${id}/cancel`,
    RESET_QC: (id) => `/inventory/grn/${id}/reset-qc`,
    AMEND: (id) => `/inventory/grn/${id}/amend`,
  },

  // Material Issue
  MATERIAL_ISSUE: {
    ...createCrudEndpoints('/inventory/material-issue'),
    PENDING: '/inventory/material-issue/pending',
    PENDING_RETURNS: '/inventory/material-issue/pending-returns',
    BY_JOB_CARD: (jobCardId) => `/inventory/material-issue/by-job-card/${jobCardId}`,
    BY_MR: (mrId) => `/inventory/material-issue/by-mr/${mrId}`,
    ISSUE: (id) => `/inventory/material-issue/${id}/issue`,
    RETURN: (id) => `/inventory/material-issue/${id}/return`,
    // One return cancelled again (returnIndex = its position in the issue's returns): its goods go back to the floor
    CANCEL_RETURN: (id, returnIndex) => `/inventory/material-issue/${id}/returns/${returnIndex}/cancel`,
    CANCEL: (id) => `/inventory/material-issue/${id}/cancel`,
  },

  // Job Work Challan
  JOB_WORK_CHALLAN: {
    LIST: '/manufacturing/job-work',
    DETAIL: (id) => `/manufacturing/job-work/${id}`,
    UPDATE: (id) => `/manufacturing/job-work/${id}`,
    DELETE: (id) => `/manufacturing/job-work/${id}`,
    CREATE_OUTWARD: '/manufacturing/job-work/outward',
    CREATE_INWARD: '/manufacturing/job-work/inward',
    PENDING_OUTWARD: '/manufacturing/job-work/pending-outward',
    READY_FOR_INWARD: '/manufacturing/job-work/ready-for-inward',
    BY_VENDOR: (vendorId) => `/manufacturing/job-work/by-vendor/${vendorId}`,
    BY_JOB_CARD: (jobCardId) => `/manufacturing/job-work/by-job-card/${jobCardId}`,
    // Job Work Reservation System endpoints
    JOB_CARDS_WITH_ITEMS: '/manufacturing/job-work/job-cards-with-items',
    AVAILABLE_ITEMS: (jobCardId) => `/manufacturing/job-work/available-items/${jobCardId}`,
    MATERIAL_ISSUES: (jobCardId) => `/manufacturing/job-work/material-issues/${jobCardId}`,
    VALIDATE: (id) => `/manufacturing/job-work/${id}/validate`,
    SEND: (id) => `/manufacturing/job-work/${id}/send`,
    ACKNOWLEDGE: (id) => `/manufacturing/job-work/${id}/acknowledge`,
    UPDATE_STATUS: (id) => `/manufacturing/job-work/${id}/update-status`,
    RECEIVE: (id) => `/manufacturing/job-work/${id}/receive`,
    CLOSE: (id) => `/manufacturing/job-work/${id}/close`,
    CANCEL: (id) => `/manufacturing/job-work/${id}/cancel`,
  },

  STOCK_TRANSFER: {
    ...createCrudEndpoints('/inventory/stock-transfers'),
    SUBMIT: (id) => `/inventory/stock-transfers/${id}/submit`,
    CANCEL: (id) => `/inventory/stock-transfers/${id}/cancel`,
  },
  STOCK_ADJUSTMENT: {
    ...createCrudEndpoints('/inventory/adjustments'),
    PENDING_APPROVALS: '/inventory/adjustments/pending-approvals',
    SUMMARY_BY_REASON: '/inventory/adjustments/summary-by-reason',
    BY_AUDIT: (auditId) => `/inventory/adjustments/by-audit/${auditId}`,
    SUBMIT: (id) => `/inventory/adjustments/${id}/submit`,
    APPROVE: (id) => `/inventory/adjustments/${id}/approve`,
    REJECT: (id) => `/inventory/adjustments/${id}/reject`,
    POST: (id) => `/inventory/adjustments/${id}/post`,
    CANCEL: (id) => `/inventory/adjustments/${id}/cancel`,
    AMEND: (id) => `/inventory/adjustments/${id}/amend`,
  },

  // Inventory Audit
  INVENTORY_AUDIT: {
    ...createCrudEndpoints('/inventory/audits'),
    PENDING_REVIEW: '/inventory/audits/pending-review',
    IN_PROGRESS: '/inventory/audits/in-progress',
    INITIALIZE: (id) => `/inventory/audits/${id}/initialize`,
    START: (id) => `/inventory/audits/${id}/start`,
    COUNT: (id, itemIndex) => `/inventory/audits/${id}/count/${itemIndex}`,
    RECOUNT: (id, itemIndex) => `/inventory/audits/${id}/recount/${itemIndex}`,
    BULK_COUNT: (id) => `/inventory/audits/${id}/bulk-count`,
    SUBMIT: (id) => `/inventory/audits/${id}/submit`,
    COMPLETE: (id) => `/inventory/audits/${id}/complete`,
    GENERATE_ADJUSTMENTS: (id) => `/inventory/audits/${id}/generate-adjustments`,
    VARIANCE_SUMMARY: (id) => `/inventory/audits/${id}/variance-summary`,
    CANCEL: (id) => `/inventory/audits/${id}/cancel`,
  },

  // Vendor RFQ
  VENDOR_RFQ: {
    ...createCrudEndpoints('/inventory/rfq'),
    PENDING: '/inventory/rfq/pending',
    BY_VENDOR: (vendorId) => `/inventory/rfq/by-supplier/${vendorId}`,
    QUOTE_DETAIL: (quoteId) => `/inventory/rfq/quote/${quoteId}`,
    QUOTE_UPDATE: (quoteId) => `/inventory/rfq/quote/${quoteId}`,
    SEND: (id) => `/inventory/rfq/${id}/send`,
    RECORD_QUOTE: (id) => `/inventory/rfq/${id}/quote`,
    SELECT_QUOTE: (id) => `/inventory/rfq/${id}/select-quote`,
    GENERATE_PO: (id) => `/inventory/rfq/${id}/generate-po`,
    FALLBACK_OPTIONS: (id) => `/inventory/rfq/${id}/fallback-options`,
    REAWARD: (id) => `/inventory/rfq/${id}/reaward`,
    DROP_AWARD: (id) => `/inventory/rfq/${id}/drop-award`,
    REQUEST_EXTENSION: (id, quoteId) => `/inventory/rfq/${id}/quotes/${quoteId}/request-extension`,
    EXTEND_QUOTE: (id, quoteId) => `/inventory/rfq/${id}/quotes/${quoteId}/extend`,
    CANCEL: (id) => `/inventory/rfq/${id}/cancel`,
  },

  // Quotation Review (Comparative Statement, CS): the RFQ's quotes frozen for a reviewer, who selects and sends for PO
  QUOTATION_REVIEW: {
    LIST: '/inventory/quotation-review',
    COUNTS: '/inventory/quotation-review/counts',
    DETAIL: (id) => `/inventory/quotation-review/${id}`,
    SEND_FROM_RFQ: (rfqId) => `/inventory/rfq/${rfqId}/send-for-review`,
    SELECT: (id) => `/inventory/quotation-review/${id}/select`,
    UNDO_SELECTION: (id) => `/inventory/quotation-review/${id}/undo-selection`,
    SEND_FOR_PO: (id) => `/inventory/quotation-review/${id}/send-for-po`,
    SEND_BACK: (id) => `/inventory/quotation-review/${id}/send-back`,
    CANCEL: (id) => `/inventory/quotation-review/${id}/cancel`,
    DROP_AWARD: (id) => `/inventory/quotation-review/${id}/drop-award`,
    REAWARD: (id) => `/inventory/quotation-review/${id}/reaward`,
    FALLBACK_OPTIONS: (id) => `/inventory/quotation-review/${id}/fallback-options`,
  },

  // Inventory Reports
  INVENTORY_REPORTS: {
    STOCK_SUMMARY: '/inventory/reports/stock-summary',
    STOCK_MOVEMENT: '/inventory/reports/stock-movement',
    LOW_STOCK: '/inventory/reports/low-stock',
    DEAD_STOCK: '/inventory/reports/dead-stock',
    STOCK_AGING: '/inventory/reports/stock-aging',
    TRANSACTION_HISTORY: '/inventory/reports/transaction-history',
    VENDOR_PURCHASE: '/inventory/reports/supplier-purchase',
    CONSUMPTION: '/inventory/reports/consumption',
  },

  // Inventory Dashboard
  INVENTORY_DASHBOARD: {
    ALL: '/inventory/dashboard',
    STOCK_SUMMARY: '/inventory/dashboard/stock-summary',
    PENDING_APPROVALS: '/inventory/dashboard/pending-approvals',
    RECENT_TRANSACTIONS: '/inventory/dashboard/recent-transactions',
    LOW_STOCK_COUNT: '/inventory/dashboard/low-stock-count',
    STOCK_BY_CATEGORY: '/inventory/dashboard/stock-by-category',
    MONTHLY_TREND: '/inventory/dashboard/monthly-trend',
    TODAY_ACTIVITY: '/inventory/dashboard/today-activity',
    DOCUMENT_COUNTS: '/inventory/dashboard/document-counts',
    TOP_ITEMS: '/inventory/dashboard/top-items',
    EXPIRING_ITEMS: '/inventory/dashboard/expiring-items',
  },

  // Purchase Return
  PURCHASE_RETURN: {
    ...createCrudEndpoints('/inventory/purchase-return'),
    PENDING: '/inventory/purchase-return/pending',
    STATS: '/inventory/purchase-return/stats',
    BY_GRN: (grnId) => `/inventory/purchase-return/by-grn/${grnId}`,
    BY_VENDOR: (vendorId) => `/inventory/purchase-return/by-supplier/${vendorId}`,
    CAN_CREATE: (grnId) => `/inventory/purchase-return/can-create/${grnId}`,
    SEND_TO_VENDOR: (id) => `/inventory/purchase-return/${id}/send-to-vendor`,
    CANCEL: (id) => `/inventory/purchase-return/${id}/cancel`,
    FULL: (id) => `/inventory/purchase-return/${id}/full`,
    SUPPLIER_LINK: (id) => `/inventory/purchase-return/${id}/supplier-link`,
    RESEND_EMAIL: (id) => `/inventory/purchase-return/${id}/resend-email`,
    DECISION: (id) => `/inventory/purchase-return/${id}/decision`,
    SWITCH_TO_DEBIT_NOTE: (id) => `/inventory/purchase-return/${id}/switch-to-debit-note`,
    REMIND: (id) => `/inventory/purchase-return/${id}/remind`,
    GOODS_RETURNED: (id) => `/inventory/purchase-return/${id}/goods-returned`,
  },

  // Debit Note
  DEBIT_NOTE: {
    ...createCrudEndpoints('/inventory/debit-note'),
    PENDING: '/inventory/debit-note/pending',
    STATS: '/inventory/debit-note/stats',
    BY_VENDOR: (vendorId) => `/inventory/debit-note/by-vendor/${vendorId}`,
    BY_PURCHASE_RETURN: (prId) => `/inventory/debit-note/by-purchase-return/${prId}`,
    SEND: (id) => `/inventory/debit-note/${id}/send`,
    ACCEPT: (id) => `/inventory/debit-note/${id}/accept`,
    SETTLE: (id) => `/inventory/debit-note/${id}/settle`,
    DISPUTE: (id) => `/inventory/debit-note/${id}/dispute`,
    RESOLVE_DISPUTE: (id) => `/inventory/debit-note/${id}/resolve-dispute`,
    CANCEL: (id) => `/inventory/debit-note/${id}/cancel`,
  },
   // Dispatch Management
  DISPATCH: createCrudEndpoints('/dispatch'),
};

// Query parameter helpers
export const buildQueryParams = (params) => {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      if (Array.isArray(value)) {
        value.forEach(v => searchParams.append(key, v));
      } else {
        searchParams.append(key, value);
      }
    }
  });

  const queryString = searchParams.toString();
  return queryString ? `?${queryString}` : '';
};

// Standard pagination params
export const getPaginationParams = (page = 1, limit = 10, sortBy = '-createdAt') => ({
  page,
  limit,
  sortBy,
});

// Standard filter params for active records
export const getActiveFilterParams = () => ({
  status: 1, // Active status
});

// Default export
export default {
  ENDPOINTS,
  buildQueryParams,
  getPaginationParams,
  getActiveFilterParams,
};
