/**
 * Route path constants
 * Centralized place for all route definitions
 */

// Base paths
export const BASE = {
  ROOT: '/',
  ADMIN: '/admin',
  AUTH: '/auth',
};

// Authentication routes
export const AUTH_ROUTES = {
  LOGIN: '/',
  FORGOT_PASSWORD: '/forgot-password',
  RESET_PASSWORD: '/reset-password',
};

// Admin routes - matches Admin.Routes.jsx
export const ADMIN_ROUTES = {
  // Dashboard & Profile
  DASHBOARD: '/admin/dashboard',
  PROFILE: '/admin/profile',

  // Permission Management
  PERMISSION: {
    LIST: '/admin/permission',
    CREATE: '/admin/permission/create',
    UPDATE: (id) => `/admin/permission/update/${id}`,
  },

  // Role Management
  ROLE: {
    LIST: '/admin/role',
    CREATE: '/admin/role/create',
    UPDATE: (id) => `/admin/role/update/${id}`,
  },

  // User Management
  USER: {
    LIST: '/admin/user',
    CREATE: '/admin/user/create',
    UPDATE: (id) => `/admin/user/update/${id}`,
  },

  // Department
  DEPARTMENT: {
    LIST: '/admin/department',
    CREATE: '/admin/department/create',
    UPDATE: (id) => `/admin/department/update/${id}`,
  },

  // Designation
  DESIGNATION: {
    LIST: '/admin/designation',
    CREATE: '/admin/designation/create',
    UPDATE: (id) => `/admin/designation/update/${id}`,
  },

  // Supplier
  SUPPLIER: {
    LIST: '/admin/supplier',
    CREATE: '/admin/supplier/create',
    UPDATE: (id) => `/admin/supplier/update/${id}`,
  },

  // Vendor
  VENDOR: {
    LIST: '/admin/vendor',
    CREATE: '/admin/vendor/create',
    UPDATE: (id) => `/admin/vendor/update/${id}`,
  },

  // Client
  CLIENT: {
    LIST: '/admin/client',
    CREATE: '/admin/client/create',
    UPDATE: (id) => `/admin/client/update/${id}`,
  },

  // Machine
  MACHINE: {
    LIST: '/admin/machine',
    CREATE: '/admin/machine/create',
    UPDATE: (id) => `/admin/machine/update/${id}`,
  },

  // Order Received
  ORDER_RECEIVED: {
    LIST: '/admin/order-received',
    CREATE: '/admin/order-received/create',
    UPDATE: (id) => `/admin/order-received/update/${id}`,
  },

  // Product
  PRODUCT: {
    LIST: '/admin/product',
    HISTORY: '/admin/product-history',
    CREATE: '/admin/product/create',
    UPDATE: (id) => `/admin/product/update/${id}`,
  },

  // Paper
  PAPER: {
    LIST: '/admin/paper',
    CREATE: '/admin/paper/create',
    UPDATE: (id) => `/admin/paper/update/${id}`,
  },

  // Ink and Chemical
  INK_AND_CHEMICAL: {
    LIST: '/admin/ink-and-chemical',
    CREATE: '/admin/ink-and-chemical/create',
    UPDATE: (id) => `/admin/ink-and-chemical/update/${id}`,
  },

  // Offset Die
  OFFSET_DIE: {
    LIST: '/admin/offset-die',
    CREATE: '/admin/offset-die/create',
    UPDATE: (id) => `/admin/offset-die/update/${id}`,
  },

  // Emboss Block
  EMBOSS_BLOCK: {
    LIST: '/admin/emboss-block',
    CREATE: '/admin/emboss-block/create',
    UPDATE: (id) => `/admin/emboss-block/update/${id}`,
  },

  // Foils Block
  FOILS_BLOCK: {
    LIST: '/admin/foils-block',
    CREATE: '/admin/foils-block/create',
    UPDATE: (id) => `/admin/foils-block/update/${id}`,
  },

  // Sales Order Booking
  SALES_ORDER_BOOKING: {
    LIST: '/admin/sales-order-booking',
    CREATE: '/admin/sales-order-booking/create',
    UPDATE: (id) => `/admin/sales-order-booking/update/${id}`,
  },

  // Art Work
  ART_WORK: {
    LIST: '/admin/art-work',
    CREATE: '/admin/art-work/create',
    UPDATE: (id) => `/admin/art-work/update/${id}`,
  },

  // Job Sheet Preparation
  JOB_SHEET_PREPARATION: {
    LIST: '/admin/job-sheet-preparation',
    CREATE: '/admin/job-sheet-preparation/create',
    UPDATE: (id) => `/admin/job-sheet-preparation/update/${id}`,
  },

  // Process Approval - Emboss
  EMBOSS: {
    LIST: '/admin/emboss',
    CREATE: '/admin/emboss/create',
    UPDATE: (id) => `/admin/emboss/update/${id}`,
  },

  // Process Approval - Foils
  FOILS: {
    LIST: '/admin/foils',
    CREATE: '/admin/foils/create',
    UPDATE: (id) => `/admin/foils/update/${id}`,
  },

  // Process Approval - Die Drawing
  DIE_DRAWING: {
    LIST: '/admin/die-drawing',
    CREATE: '/admin/die-drawing/create',
    UPDATE: (id) => `/admin/die-drawing/update/${id}`,
  },

  // Process Approval - Printing Plate
  PRINTING_PLATE: {
    LIST: '/admin/printing-plate',
    CREATE: '/admin/printing-plate/create',
    UPDATE: (id) => `/admin/printing-plate/update/${id}`,
  },

  // Process Approval - Coating Plate
  COATING_PLATE: {
    LIST: '/admin/coating-plate',
    CREATE: '/admin/coating-plate/create',
    UPDATE: (id) => `/admin/coating-plate/update/${id}`,
  },

  // Job Card Scheduling
  JOB_CARD_GENERATE: {
    LIST: '/admin/job-card-generate',
    CREATE: '/admin/job-card-generate/create',
    UPDATE: (id) => `/admin/job-card-generate/update/${id}`,
  },

  // Shipping Label Generator
  SHIPPING_LABEL: {
    LIST: '/admin/shipping-label',
    CREATE: '/admin/shipping-label/create',
    UPDATE: (id) => `/admin/shipping-label/update/${id}`,
  },

   // Dispatch Module
  DISPATCH: {
    LIST: '/admin/dispatch',
    CREATE: '/admin/dispatch/create',
    UPDATE: (id) => `/admin/dispatch/update/${id}`,
  },
  
  // Pending Views
  PENDING_LISTING: {
    BASE: '/admin/pending-listing',
  },

  // Audit Logs
  AUDIT_LOGS: {
    LIST: '/admin/audit-logs',
  },

  // Reports
  REPORTS: {
    ORDER_RECEIVED: '/admin/report/order-received',
    SALES_ORDER_BOOKING: '/admin/report/sales-order-booking',
    JOB_SHEET_PREPARATION: '/admin/report/job-sheet-preparation',
    ART_WORK: '/admin/report/art-work',
    FOILS: '/admin/report/foils',
    EMBOSS: '/admin/report/emboss',
    DIE_DRAWING: '/admin/report/die-drawing',
    PRINTING_PLATE: '/admin/report/printing-plate',
    COATING_PLATE: '/admin/report/coating-plate',
    PENDING_QTY: '/admin/report/pending-qty',
  },

  // Inventory
  INVENTORY: {
    DASHBOARD: '/admin/inventory-dashboard',
    MATERIAL_REQUISITION: '/admin/inventory/material-requisition',
    VENDOR_RFQ: '/admin/inventory/vendor-rfq',
    PURCHASE_ORDER: '/admin/inventory/purchase-order',
    GOODS_RECEIPT: '/admin/inventory/goods-receipt-note',
    MATERIAL_ISSUE: '/admin/inventory/material-issue',
    AUDITS: '/admin/inventory/audits',
    VENDOR_MANAGEMENT: '/admin/inventory/vendor-management',
    REPORTS: '/admin/inventory/reports',
    DOCUMENTS: '/admin/inventory/documents',
    APPROVALS: '/admin/inventory/approvals',
    SETTINGS: '/admin/inventory/settings',
  },

  // Manufacturing
  MANUFACTURING: {
    JOB_WORK_OUTWARD: '/admin/manufacturing/job-work-outward',
    JOB_WORK_INWARD: '/admin/manufacturing/job-work-inward',
    TRACKING: '/admin/manufacturing/tracking',
  },
};

// Navigation helper - get breadcrumb paths
export const getBreadcrumb = (path) => {
  const segments = path.split('/').filter(Boolean);
  return segments.map((segment, index) => ({
    label: segment.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
    path: '/' + segments.slice(0, index + 1).join('/'),
  }));
};

// Default export
export default {
  BASE,
  AUTH_ROUTES,
  ADMIN_ROUTES,
  getBreadcrumb,
};
