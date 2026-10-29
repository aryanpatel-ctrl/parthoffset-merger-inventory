/**
 * Application-wide constants
 * Centralized place for magic numbers and strings
 */

module.exports = {
  // Status values (soft delete pattern)
  STATUS: {
    INACTIVE: 0,
    ACTIVE: 1,
    DELETED: 2,
  },

  // Status labels for display
  STATUS_LABELS: {
    0: 'Inactive',
    1: 'Active',
    2: 'Deleted',
  },

  // Pagination defaults
  PAGINATION: {
    DEFAULT_PAGE: 1,
    DEFAULT_LIMIT: 10,
    MAX_LIMIT: 100000,
  },

  // Sort options
  SORT: {
    ASC: 1,
    DESC: -1,
    DEFAULT: '-createdAt', // Most recent first
  },

  // Order statuses
  ORDER_STATUS: {
    PENDING: 'pending',
    COMPLETE: 'complete',
    CANCELLED: 'cancelled',
  },

  // Artwork statuses
  ARTWORK_STATUS: {
    PENDING: 'pending',
    IN_PROGRESS: 'in_progress',
    COMPLETE: 'complete',
    APPROVED: 'approved',
    REJECTED: 'rejected',
  },

  // Job statuses
  JOB_STATUS: {
    PENDING: 'pending',
    IN_PROGRESS: 'in_progress',
    COMPLETE: 'complete',
    ON_HOLD: 'on_hold',
  },

  // Inventory - Material Requisition statuses
  MR_STATUS: {
    DRAFT: 'draft',
    PENDING_APPROVAL: 'pending_approval',
    UNDER_REVIEW: 'under_review',
    APPROVED: 'approved',
    REJECTED: 'rejected',
    PARTIALLY_FULFILLED: 'partially_fulfilled',
    FULFILLED: 'fulfilled',
    CANCELLED: 'cancelled',
    // Approved MR whose remaining quantity is no longer needed (ERPNext "Stop / Close"): nothing more is bought
    // or reserved for it; what was already ordered can still be received and issued
    CLOSED: 'closed',
  },

  // Inventory - Purchase Order statuses
  PO_STATUS: {
    DRAFT: 'draft',
    PENDING_APPROVAL: 'pending_approval',
    APPROVED: 'approved',
    SENT_TO_VENDOR: 'sent_to_vendor',
    ACKNOWLEDGED: 'acknowledged',
    // The supplier said it cannot accept the order: the buyer revises, resends or cancels it
    SUPPLIER_REJECTED: 'supplier_rejected',
    PARTIALLY_RECEIVED: 'partially_received',
    RECEIVED: 'received',
    // Nothing open any more, but part of the order was closed short (debit note, scrap, buyer's short close)
    CLOSED: 'closed',
    CANCELLED: 'cancelled',
  },

  // Inventory - GRN statuses
  GRN_STATUS: {
    DRAFT: 'draft',
    PENDING_QC: 'pending_qc',
    QC_PASSED: 'qc_passed',
    QC_FAILED: 'qc_failed',
    POSTED: 'posted',
    CANCELLED: 'cancelled',
  },

  // Inventory - Material Issue statuses
  ISSUE_STATUS: {
    DRAFT: 'draft',
    ISSUED: 'issued',
    PARTIALLY_RETURNED: 'partially_returned',
    RETURNED: 'returned',
    CANCELLED: 'cancelled',
  },

  // Inventory - Job Work Challan statuses
  CHALLAN_STATUS: {
    DRAFT: 'draft',
    SENT: 'sent',
    ACKNOWLEDGED: 'acknowledged',
    IN_PROCESS: 'in_process',
    READY: 'ready',
    RECEIVED: 'received',
    CLOSED: 'closed',
    CANCELLED: 'cancelled',
  },

  // Inventory - Transaction types
  TRANSACTION_TYPE: {
    GRN: 'grn',
    ISSUE: 'issue',
    RETURN: 'return',
    ADJUSTMENT: 'adjustment',
    JOB_WORK_OUT: 'job_work_out',
    JOB_WORK_IN: 'job_work_in',
    TRANSFER: 'transfer',
    OPENING: 'opening',
    PURCHASE_RETURN: 'purchase_return',
  },

  // Inventory - Item types (Standardized)
  ITEM_TYPE: {
    PAPER: 'paper',
    INK: 'ink',         // Includes Ink & Chemicals
    FILMS: 'films',
    PACKING: 'packing',
    OTHER: 'other',
  },

  // Inventory - Urgency levels
  URGENCY_LEVEL: {
    NORMAL: 'normal',
    HIGH: 'high',
    CRITICAL: 'critical',
  },

  // Inventory - Requesting Department (for Material Requisition)
  REQUESTING_DEPARTMENT: {
    PRE_PRESS: 'pre-press',
    PRINTING: 'printing',
    POST_PRESS: 'post-press',
    PACKING: 'packing',
    OTHER: 'other',
  },

  // Inventory - Issue Type (for Material Issue)
  ISSUE_TYPE: {
    FULL: 'full',
    PARTIAL: 'partial',
  },

  // Inventory - Transport Mode (for Purchase Order)
  TRANSPORT_MODE: {
    ROAD: 'road',
    RAIL: 'rail',
    AIR: 'air',
    SEA: 'sea',
    COURIER: 'courier',
    OTHER: 'other',
  },

  // Inventory - Process Type (for Job Work Challan)
  PROCESS_TYPE: {
    LAMINATION: 'lamination',
    DIE_CUTTING: 'die_cutting',
    FOIL_STAMPING: 'foil_stamping',
    EMBOSSING: 'embossing',
    UV_COATING: 'uv_coating',
    BINDING: 'binding',
    VARNISHING: 'varnishing',
    OTHER: 'other',
  },

  // Inventory - QC Status (for GRN items)
  QC_STATUS: {
    PENDING: 'pending',
    PASSED: 'passed',
    FAILED: 'failed',
    PARTIAL: 'partial',
  },

  // Inventory - Audit Type
  AUDIT_TYPE: {
    FULL: 'full',
    CYCLE_COUNT: 'cycle_count',
    SPOT_CHECK: 'spot_check',
  },

  // Inventory - Stock Adjustment statuses
  ADJUSTMENT_STATUS: {
    DRAFT: 'draft',
    PENDING_APPROVAL: 'pending_approval',
    APPROVED: 'approved',
    REJECTED: 'rejected',
    POSTED: 'posted',
    CANCELLED: 'cancelled',
  },

  // Inventory - Stock Adjustment reason codes
  ADJUSTMENT_REASON: {
    DAMAGED: 'damaged',
    LOST: 'lost',
    FOUND: 'found',
    EXPIRED: 'expired',
    CORRECTION: 'correction',
    OPENING: 'opening',
    TRANSFER: 'transfer',
    AUDIT: 'audit',
    OTHER: 'other',
  },

  // Inventory - Audit statuses
  AUDIT_STATUS: {
    DRAFT: 'draft',
    IN_PROGRESS: 'in_progress',
    PENDING_REVIEW: 'pending_review',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
  },

  // Inventory - RFQ statuses
  RFQ_STATUS: {
    DRAFT: 'draft',
    SENT: 'sent',
    PARTIALLY_RECEIVED: 'partially_received',
    ALL_RECEIVED: 'all_received',
    CLOSED: 'closed',
    PO_GENERATED: 'po_generated',
    CANCELLED: 'cancelled',
  },

  // Inventory - Quotation Review (comparative statement, CS-YYYY-NNNN) statuses (user decision 2026-10-25)
  QUOTATION_REVIEW_STATUS: {
    PENDING_REVIEW: 'pending_review',
    SELECTED: 'selected',
    SENT_FOR_PO: 'sent_for_po',
    RETURNED: 'returned',
    CANCELLED: 'cancelled',
  },

  // Inventory - Vendor Quote statuses
  QUOTE_STATUS: {
    PENDING: 'pending',
    RECEIVED: 'received',
    SELECTED: 'selected',
    REJECTED: 'rejected',
    EXPIRED: 'expired',
  },

  // Inventory - Purchase Return statuses
  PURCHASE_RETURN_STATUS: {
    DRAFT: 'draft',
    SUBMITTED: 'submitted',
    SENT_TO_VENDOR: 'sent_to_vendor',
    ACKNOWLEDGED: 'acknowledged',
    CREDIT_RECEIVED: 'credit_received',
    REPLACEMENT_RECEIVED: 'replacement_received',
    // The supplier chose to send replacement goods (waiting for them)
    REPLACEMENT_PENDING: 'replacement_pending',
    // The supplier chose a debit note (debit note raised; the quantity is re-ordered elsewhere)
    DEBIT_NOTE_RAISED: 'debit_note_raised',
    CLOSED: 'closed',
    CANCELLED: 'cancelled',
    // The supplier disputes the rejection (#47): the buyer upholds it or accepts the goods after all
    DISPUTED: 'disputed',
  },

  // Inventory - Purchase Return disposition
  RETURN_DISPOSITION: {
    RETURN_TO_VENDOR: 'return_to_vendor',
    SCRAP: 'scrap',
    REWORK: 'rework',
    HOLD: 'hold',
  },

  // Inventory - Debit Note statuses
  DEBIT_NOTE_STATUS: {
    DRAFT: 'draft',
    SENT: 'sent',
    ACCEPTED: 'accepted',
    PARTIALLY_SETTLED: 'partially_settled',
    SETTLED: 'settled',
    DISPUTED: 'disputed',
    CANCELLED: 'cancelled',
  },

  // Inventory - Debit Note types
  DEBIT_NOTE_TYPE: {
    GOODS_RETURN: 'goods_return',
    PRICE_DIFFERENCE: 'price_difference',
    QUALITY_CLAIM: 'quality_claim',
    SHORTAGE: 'shortage',
  },

  // Permission actions
  PERMISSION_ACTIONS: {
    CREATE: 'create',
    READ: 'read',
    UPDATE: 'update',
    DELETE: 'delete',
  },

  // Error codes
  ERROR_CODES: {
    // Authentication errors (1xxx)
    UNAUTHORIZED: 'ERR_1001',
    INVALID_TOKEN: 'ERR_1002',
    TOKEN_EXPIRED: 'ERR_1003',
    FORBIDDEN: 'ERR_1004',

    // Validation errors (2xxx)
    VALIDATION_ERROR: 'ERR_2001',
    INVALID_ID: 'ERR_2002',
    MISSING_FIELD: 'ERR_2003',

    // Resource errors (3xxx)
    NOT_FOUND: 'ERR_3001',
    ALREADY_EXISTS: 'ERR_3002',
    CONFLICT: 'ERR_3003',
    // The document was changed by someone else after the client loaded it (optimistic concurrency, #63)
    VERSION_CONFLICT: 'ERR_3004',

    // Server errors (5xxx)
    INTERNAL_ERROR: 'ERR_5001',
    DATABASE_ERROR: 'ERR_5002',
    EXTERNAL_SERVICE_ERROR: 'ERR_5003',
  },

  // HTTP status codes
  HTTP_STATUS: {
    OK: 200,
    CREATED: 201,
    NO_CONTENT: 204,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    CONFLICT: 409,
    UNPROCESSABLE: 422,
    TOO_MANY_REQUESTS: 429,
    INTERNAL_ERROR: 500,
  },

  // Token settings
  TOKEN: {
    ACCESS_EXPIRY: '7d',
    REFRESH_EXPIRY: '30d',
    COOKIE_MAX_AGE: 7 * 24 * 60 * 60 * 1000, // 7 days in ms
  },

  // File upload settings
  UPLOAD: {
    MAX_FILE_SIZE: 50 * 1024 * 1024, // 50MB
    ALLOWED_IMAGE_TYPES: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    ALLOWED_DOC_TYPES: ['application/pdf', 'application/msword'],
  },

  // Regex patterns
  PATTERNS: {
    OBJECT_ID: /^[0-9a-fA-F]{24}$/,
    EMAIL: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    PHONE: /^[0-9]{10,15}$/,
  },
};
