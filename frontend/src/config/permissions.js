/**
 * Permission constants - mirrors backend permission structure
 * Format: {MODULE}_{ACTION}
 * Actions: create, read, update, delete
 */

// Permission Actions
export const ACTIONS = {
  CREATE: 'create',
  READ: 'read',
  UPDATE: 'update',
  DELETE: 'delete',
};

// Module Definitions (matches backend MODULE_PERMISSIONS)
export const MODULES = {
  // Dashboard & Core
  DASHBOARD: 'dashboard',

  // Main Modules
  ORDER_RECEIVED: 'orderReceived',
  SALES_ORDER_BOOKING: 'salesOrderBooking',

  // Production Modules
  ART_WORK: 'artWork',
  JOB_CARD: 'jobCard',
  JOB_SHEET_PREPARATION: 'jobSheetPreparation',
  PROCESS_APPROVAL: 'processApproval',

  // Production - Coating & Printing
  COATING: 'coating',
  COATING_PLATE: 'coatingPlate',
  PRINTING_PLATE: 'printingPlate',
  EMBOSS: 'emboss',
  EMBOSS_BLOCK: 'embossBlock',
  FOILS: 'foils',
  FOILS_BLOCK: 'foilsBlock',
  LAMINATION: 'lamination',

  // Die & Offset
  DIE_DRAWING: 'dieDrawing',
  OFFSET_DIE: 'offsetDie',

  // Materials & Resources
  PAPER: 'paper',
  PAPER_TYPE: 'paperType',
  INK_AND_CHEMICAL: 'inkAndChemical',

  // Master Data
  CLIENT: 'client',
  SUPPLIER: 'supplier',
  VENDOR: 'vendor',
  PRODUCT: 'product',
  CATEGORY: 'category',
  MACHINE: 'machine',

  // Admin & Organization
  DEPARTMENT: 'department',
  DESIGNATION: 'designation',
  USER: 'user',
  ROLE: 'role',
  PERMISSION: 'permission',

  // Reports
  ORDER_RECEIVED_REPORT: 'orderReceivedReport',
  SALES_ORDER_BOOKING_REPORT: 'salesOrderBookingReport',
  ART_WORK_REPORT: 'artWorkReport',
  JOB_SHEET_PREPARATION_REPORT: 'jobSheetPreparationReport',
  DIE_DRAWING_REPORT: 'dieDrawingReport',
  PRINTING_PLATE_REPORT: 'printingPlateReport',
  COATING_PLATE_REPORT: 'coatingPlateReport',
  EMBOSS_REPORT: 'embossReport',
  FOILS_REPORT: 'foilsReport',
  PENDING_QTY_REPORT: 'pendingQtyReport',

  // Logs & Audit
  DELETE_LOGS: 'deleteLogs',
  IMPERSONATION_LOG: 'impersonationLog',
};

// All Permissions - Full list for reference
export const PERMISSIONS = {
  // Dashboard (read only)
  DASHBOARD_READ: 'dashboard_read',

  // Order Received
  ORDER_RECEIVED_CREATE: 'orderReceived_create',
  ORDER_RECEIVED_READ: 'orderReceived_read',
  ORDER_RECEIVED_UPDATE: 'orderReceived_update',
  ORDER_RECEIVED_DELETE: 'orderReceived_delete',

  // Sales Order Booking
  SALES_ORDER_BOOKING_CREATE: 'salesOrderBooking_create',
  SALES_ORDER_BOOKING_READ: 'salesOrderBooking_read',
  SALES_ORDER_BOOKING_UPDATE: 'salesOrderBooking_update',
  SALES_ORDER_BOOKING_DELETE: 'salesOrderBooking_delete',

  // Art Work
  ART_WORK_CREATE: 'artWork_create',
  ART_WORK_READ: 'artWork_read',
  ART_WORK_UPDATE: 'artWork_update',
  ART_WORK_DELETE: 'artWork_delete',

  // Job Card
  JOB_CARD_CREATE: 'jobCard_create',
  JOB_CARD_READ: 'jobCard_read',
  JOB_CARD_UPDATE: 'jobCard_update',
  JOB_CARD_DELETE: 'jobCard_delete',

  // Job Card Stock (separate module for stock verification)
  JOB_CARD_STOCK_CREATE: 'jobcardgenerate_stock_create',
  JOB_CARD_STOCK_READ: 'jobcardgenerate_stock_read',
  JOB_CARD_STOCK_UPDATE: 'jobcardgenerate_stock_update',
  JOB_CARD_STOCK_DELETE: 'jobcardgenerate_stock_delete',

  // Job Sheet Preparation
  JOB_SHEET_PREPARATION_CREATE: 'jobSheetPreparation_create',
  JOB_SHEET_PREPARATION_READ: 'jobSheetPreparation_read',
  JOB_SHEET_PREPARATION_UPDATE: 'jobSheetPreparation_update',
  JOB_SHEET_PREPARATION_DELETE: 'jobSheetPreparation_delete',

  // Process Approval
  PROCESS_APPROVAL_CREATE: 'processApproval_create',
  PROCESS_APPROVAL_READ: 'processApproval_read',
  PROCESS_APPROVAL_UPDATE: 'processApproval_update',
  PROCESS_APPROVAL_DELETE: 'processApproval_delete',

  // Coating
  COATING_CREATE: 'coating_create',
  COATING_READ: 'coating_read',
  COATING_UPDATE: 'coating_update',
  COATING_DELETE: 'coating_delete',

  // Coating Plate
  COATING_PLATE_CREATE: 'coatingPlate_create',
  COATING_PLATE_READ: 'coatingPlate_read',
  COATING_PLATE_UPDATE: 'coatingPlate_update',
  COATING_PLATE_DELETE: 'coatingPlate_delete',

  // Printing Plate
  PRINTING_PLATE_CREATE: 'printingPlate_create',
  PRINTING_PLATE_READ: 'printingPlate_read',
  PRINTING_PLATE_UPDATE: 'printingPlate_update',
  PRINTING_PLATE_DELETE: 'printingPlate_delete',

  // Emboss
  EMBOSS_CREATE: 'emboss_create',
  EMBOSS_READ: 'emboss_read',
  EMBOSS_UPDATE: 'emboss_update',
  EMBOSS_DELETE: 'emboss_delete',

  // Emboss Block
  EMBOSS_BLOCK_CREATE: 'embossBlock_create',
  EMBOSS_BLOCK_READ: 'embossBlock_read',
  EMBOSS_BLOCK_UPDATE: 'embossBlock_update',
  EMBOSS_BLOCK_DELETE: 'embossBlock_delete',

  // Foils
  FOILS_CREATE: 'foils_create',
  FOILS_READ: 'foils_read',
  FOILS_UPDATE: 'foils_update',
  FOILS_DELETE: 'foils_delete',

  // Foils Block
  FOILS_BLOCK_CREATE: 'foilsBlock_create',
  FOILS_BLOCK_READ: 'foilsBlock_read',
  FOILS_BLOCK_UPDATE: 'foilsBlock_update',
  FOILS_BLOCK_DELETE: 'foilsBlock_delete',

  // Lamination
  LAMINATION_CREATE: 'lamination_create',
  LAMINATION_READ: 'lamination_read',
  LAMINATION_UPDATE: 'lamination_update',
  LAMINATION_DELETE: 'lamination_delete',

  // Die Drawing
  DIE_DRAWING_CREATE: 'dieDrawing_create',
  DIE_DRAWING_READ: 'dieDrawing_read',
  DIE_DRAWING_UPDATE: 'dieDrawing_update',
  DIE_DRAWING_DELETE: 'dieDrawing_delete',

  // Offset Die
  OFFSET_DIE_CREATE: 'offsetDie_create',
  OFFSET_DIE_READ: 'offsetDie_read',
  OFFSET_DIE_UPDATE: 'offsetDie_update',
  OFFSET_DIE_DELETE: 'offsetDie_delete',

  // Paper
  PAPER_CREATE: 'paper_create',
  PAPER_READ: 'paper_read',
  PAPER_UPDATE: 'paper_update',
  PAPER_DELETE: 'paper_delete',

  // Paper Type
  PAPER_TYPE_CREATE: 'paperType_create',
  PAPER_TYPE_READ: 'paperType_read',
  PAPER_TYPE_UPDATE: 'paperType_update',
  PAPER_TYPE_DELETE: 'paperType_delete',

  // Ink and Chemical
  INK_AND_CHEMICAL_CREATE: 'inkAndChemical_create',
  INK_AND_CHEMICAL_READ: 'inkAndChemical_read',
  INK_AND_CHEMICAL_UPDATE: 'inkAndChemical_update',
  INK_AND_CHEMICAL_DELETE: 'inkAndChemical_delete',

  // Client
  CLIENT_CREATE: 'client_create',
  CLIENT_READ: 'client_read',
  CLIENT_UPDATE: 'client_update',
  CLIENT_DELETE: 'client_delete',

  // Supplier
  SUPPLIER_CREATE: 'supplier_create',
  SUPPLIER_READ: 'supplier_read',
  SUPPLIER_UPDATE: 'supplier_update',
  SUPPLIER_DELETE: 'supplier_delete',

  // Vendor
  VENDOR_CREATE: 'vendor_create',
  VENDOR_READ: 'vendor_read',
  VENDOR_UPDATE: 'vendor_update',
  VENDOR_DELETE: 'vendor_delete',

  // Product
  PRODUCT_CREATE: 'product_create',
  PRODUCT_READ: 'product_read',
  PRODUCT_UPDATE: 'product_update',
  PRODUCT_DELETE: 'product_delete',

  // Category
  CATEGORY_CREATE: 'category_create',
  CATEGORY_READ: 'category_read',
  CATEGORY_UPDATE: 'category_update',
  CATEGORY_DELETE: 'category_delete',

  // Machine
  MACHINE_CREATE: 'machine_create',
  MACHINE_READ: 'machine_read',
  MACHINE_UPDATE: 'machine_update',
  MACHINE_DELETE: 'machine_delete',

  // Department
  DEPARTMENT_CREATE: 'department_create',
  DEPARTMENT_READ: 'department_read',
  DEPARTMENT_UPDATE: 'department_update',
  DEPARTMENT_DELETE: 'department_delete',

  // Designation
  DESIGNATION_CREATE: 'designation_create',
  DESIGNATION_READ: 'designation_read',
  DESIGNATION_UPDATE: 'designation_update',
  DESIGNATION_DELETE: 'designation_delete',

  // User
  USER_CREATE: 'user_create',
  USER_READ: 'user_read',
  USER_UPDATE: 'user_update',
  USER_DELETE: 'user_delete',

  // Role
  ROLE_CREATE: 'role_create',
  ROLE_READ: 'role_read',
  ROLE_UPDATE: 'role_update',
  ROLE_DELETE: 'role_delete',

  // Permission
  PERMISSION_CREATE: 'permission_create',
  PERMISSION_READ: 'permission_read',
  PERMISSION_UPDATE: 'permission_update',
  PERMISSION_DELETE: 'permission_delete',

  // Reports
  ORDER_RECEIVED_REPORT_READ: 'orderReceivedReport_read',
  ORDER_RECEIVED_REPORT_CREATE: 'orderReceivedReport_create',
  ORDER_RECEIVED_REPORT_UPDATE: 'orderReceivedReport_update',
  ORDER_RECEIVED_REPORT_DELETE: 'orderReceivedReport_delete',

  SALES_ORDER_BOOKING_REPORT_READ: 'salesOrderBookingReport_read',
  SALES_ORDER_BOOKING_REPORT_CREATE: 'salesOrderBookingReport_create',
  SALES_ORDER_BOOKING_REPORT_UPDATE: 'salesOrderBookingReport_update',
  SALES_ORDER_BOOKING_REPORT_DELETE: 'salesOrderBookingReport_delete',

  ART_WORK_REPORT_READ: 'artWorkReport_read',
  ART_WORK_REPORT_CREATE: 'artWorkReport_create',
  ART_WORK_REPORT_UPDATE: 'artWorkReport_update',
  ART_WORK_REPORT_DELETE: 'artWorkReport_delete',

  JOB_SHEET_PREPARATION_REPORT_READ: 'jobSheetPreparationReport_read',
  JOB_SHEET_PREPARATION_REPORT_CREATE: 'jobSheetPreparationReport_create',
  JOB_SHEET_PREPARATION_REPORT_UPDATE: 'jobSheetPreparationReport_update',
  JOB_SHEET_PREPARATION_REPORT_DELETE: 'jobSheetPreparationReport_delete',

  DIE_DRAWING_REPORT_READ: 'dieDrawingReport_read',
  DIE_DRAWING_REPORT_CREATE: 'dieDrawingReport_create',
  DIE_DRAWING_REPORT_UPDATE: 'dieDrawingReport_update',
  DIE_DRAWING_REPORT_DELETE: 'dieDrawingReport_delete',

  PRINTING_PLATE_REPORT_READ: 'printingPlateReport_read',
  PRINTING_PLATE_REPORT_CREATE: 'printingPlateReport_create',
  PRINTING_PLATE_REPORT_UPDATE: 'printingPlateReport_update',
  PRINTING_PLATE_REPORT_DELETE: 'printingPlateReport_delete',

  COATING_PLATE_REPORT_READ: 'coatingPlateReport_read',
  COATING_PLATE_REPORT_CREATE: 'coatingPlateReport_create',
  COATING_PLATE_REPORT_UPDATE: 'coatingPlateReport_update',
  COATING_PLATE_REPORT_DELETE: 'coatingPlateReport_delete',

  EMBOSS_REPORT_READ: 'embossReport_read',
  EMBOSS_REPORT_CREATE: 'embossReport_create',
  EMBOSS_REPORT_UPDATE: 'embossReport_update',
  EMBOSS_REPORT_DELETE: 'embossReport_delete',

  FOILS_REPORT_READ: 'foilsReport_read',
  FOILS_REPORT_CREATE: 'foilsReport_create',
  FOILS_REPORT_UPDATE: 'foilsReport_update',
  FOILS_REPORT_DELETE: 'foilsReport_delete',

  PENDING_QTY_REPORT_READ: 'pendingQtyReport_read',
  PENDING_QTY_REPORT_CREATE: 'pendingQtyReport_create',
  PENDING_QTY_REPORT_UPDATE: 'pendingQtyReport_update',
  PENDING_QTY_REPORT_DELETE: 'pendingQtyReport_delete',

  // Logs
  DELETE_LOGS_READ: 'deleteLogs_read',
  DELETE_LOGS_CREATE: 'deleteLogs_create',
  DELETE_LOGS_UPDATE: 'deleteLogs_update',
  DELETE_LOGS_DELETE: 'deleteLogs_delete',

  IMPERSONATION_LOG_READ: 'impersonationLog_read',

  // Special permissions
  SUPER_ADMIN_ONLY: 'SUPER_ADMIN_ONLY',
};

// Frontend-specific permission mappings (where they differ from backend)
export const FRONTEND_PERMISSION_MAP = {
  // Order Received uses lowercase in frontend routes
  'orderreceivedreport_read': PERMISSIONS.ORDER_RECEIVED_READ,
  'orderreceivedreport_create': PERMISSIONS.ORDER_RECEIVED_CREATE,
  'orderreceivedreport_update': PERMISSIONS.ORDER_RECEIVED_UPDATE,
  'orderreceivedreport_delete': PERMISSIONS.ORDER_RECEIVED_DELETE,

  // Job Card Scheduling uses lowercase
  'jobcardgenerate_read': PERMISSIONS.JOB_CARD_READ,
  'jobcardgenerate_create': PERMISSIONS.JOB_CARD_CREATE,
  'jobcardgenerate_update': PERMISSIONS.JOB_CARD_UPDATE,
  'jobcardgenerate_delete': PERMISSIONS.JOB_CARD_DELETE,

  // Job Card Stock permissions
  'jobcardgenerate_stock_read': PERMISSIONS.JOB_CARD_STOCK_READ,
  'jobcardgenerate_stock_create': PERMISSIONS.JOB_CARD_STOCK_CREATE,
  'jobcardgenerate_stock_update': PERMISSIONS.JOB_CARD_STOCK_UPDATE,
  'jobcardgenerate_stock_delete': PERMISSIONS.JOB_CARD_STOCK_DELETE,

  // Delete Logs uses lowercase
  'deletelogs_read': PERMISSIONS.DELETE_LOGS_READ,
  'deletelogs_create': PERMISSIONS.DELETE_LOGS_CREATE,
  'deletelogs_update': PERMISSIONS.DELETE_LOGS_UPDATE,
  'deletelogs_delete': PERMISSIONS.DELETE_LOGS_DELETE,

  // Paper Type variants
  'Papertype': PERMISSIONS.PAPER_TYPE_READ,
  'papertype': PERMISSIONS.PAPER_TYPE_READ,
  'paper_type': PERMISSIONS.PAPER_TYPE_READ,
  'papertype_read': PERMISSIONS.PAPER_TYPE_READ,
  'papertype_create': PERMISSIONS.PAPER_TYPE_CREATE,
  'papertype_update': PERMISSIONS.PAPER_TYPE_UPDATE,
  'papertype_delete': PERMISSIONS.PAPER_TYPE_DELETE,
  'paper_type_read': PERMISSIONS.PAPER_TYPE_READ,
  'paper_type_create': PERMISSIONS.PAPER_TYPE_CREATE,
  'paper_type_update': PERMISSIONS.PAPER_TYPE_UPDATE,
  'paper_type_delete': PERMISSIONS.PAPER_TYPE_DELETE,
};

// Helper function to check permission
export const hasPermission = (userPermissions, requiredPermission) => {
  if (!userPermissions || !requiredPermission) return false;

  if (Array.isArray(requiredPermission)) {
    if (requiredPermission.some(p => p.endsWith("_create") || p.endsWith("_update") || p.endsWith("_edit"))) {
      return requiredPermission.every(p => userPermissions.includes(p));
    }
    return requiredPermission.some(p => userPermissions.includes(p));
  }

  return userPermissions.includes(requiredPermission);
};

// Helper function to get CRUD permissions for a module
export const getModulePermissions = (moduleName) => ({
  create: `${moduleName}_create`,
  read: `${moduleName}_read`,
  update: `${moduleName}_update`,
  delete: `${moduleName}_delete`,
});

// Default export
export default {
  ACTIONS,
  MODULES,
  PERMISSIONS,
  FRONTEND_PERMISSION_MAP,
  hasPermission,
  getModulePermissions,
};
