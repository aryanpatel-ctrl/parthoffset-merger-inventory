/**
 * Utilities for permission matrix UI (Role/User forms).
 */

const CRUD_ACTIONS = new Set(['read', 'create', 'update', 'delete']);
const EXTENDED_ACTIONS = new Set(['approve', 'adjust', 'post', 'receive', 'close']);
const INVENTORY_MODULES = new Set([
  'inventoryDashboard',
  'inventoryLocation',
  'inventoryStock',
  'materialRequisition',
  'purchaseOrder',
  'grn',
  'materialIssue',
  'jobWorkChallan',
  'jobWorkOutward',
  'jobWorkInward',
  'stockAdjustment',
  'inventoryAudit',
  'vendorRFQ',
  'purchaseReturn',
  'debitNote',
  'inventoryReport',
  'inventoryReports',
  'inventorySettings',
  'vendorManagement',
  'documentManagement',
  'inventoryApprovals',
]);

/**
 * Extract module base key from a permission string.
 * e.g. "jobcardgenerate_stock_read" -> "jobcardgenerate_stock"
 */
export function extractModuleBase(permissionValue) {
  if (!permissionValue || typeof permissionValue !== 'string') return null;
  const parts = permissionValue.split('_');
  const last = parts[parts.length - 1];
  if (CRUD_ACTIONS.has(last) || EXTENDED_ACTIONS.has(last)) {
    parts.pop();
    return parts.join('_') || null;
  }
  return parts.join('_') || null;
}

/**
 * Format camelCase module key for display (matches backend seed).
 */
export function formatModuleDisplayName(moduleKey) {
  if (!moduleKey) return '';
  return moduleKey
    .replace(/([A-Z])/g, ' $1')
    .replace(/^./, (str) => str.toUpperCase())
    .trim();
}

/**
 * Known display labels for modules whose auto-format is misleading.
 */
const MODULE_LABEL_OVERRIDES = {
  orderreceivedreport: 'Order Received Report',
  orderReceivedReport: 'Order Received Report',
  salesOrderBookingReport: 'Sales Order Booking Report',
  artWorkReport: 'Art Work Report',
  jobSheetPreparationReport: 'Job Sheet Preparation Report',
  dieDrawingReport: 'Die Drawing Report',
  printingPlateReport: 'Printing Plate Report',
  coatingPlateReport: 'Coating Plate Report',
  embossReport: 'Emboss Report',
  foilsReport: 'Foils Report',
  pendingQtyReportUpdated: 'Pending Qty Report',
  pendingQty: 'Pending Qty',
  deletelogs: 'Delete Logs',
  deleteLogs: 'Delete Logs',
  jobcardgenerate: 'Job Card Generate',
  jobcardgenerate_stock: 'Job Card Stock Verification',
  jobSheetPreparation: 'Job Sheet Preparation',
  salesOrderBooking: 'Sales Order Booking',
  artWork: 'Art Work',
  orderReceived: 'Order Received',
  inkAndChemical: 'Ink And Chemical',
  paperType: 'Paper Type',
  inventoryDashboard: 'Inventory Dashboard',
  inventoryLocation: 'Inventory Location',
  inventoryStock: 'Inventory Stock',
  materialRequisition: 'Material Requisition',
  purchaseOrder: 'Purchase Order',
  materialIssue: 'Material Issue',
  jobWorkChallan: 'Job Work Challan',
  jobWorkOutward: 'Job Work Outward',
  jobWorkInward: 'Job Work Inward',
  stockAdjustment: 'Stock Adjustment',
  inventoryAudit: 'Inventory Audit',
  vendorRFQ: 'Vendor RFQ',
  inventoryReport: 'Inventory Report',
  inventoryReports: 'Inventory Reports',
  inventorySettings: 'Inventory Settings',
  vendorManagement: 'Vendor Management',
  documentManagement: 'Document Management',
  inventoryApprovals: 'Inventory Approvals',
};

/**
 * Resolve display label for a permission module row.
 */
export function getPermissionDisplayName(perm) {
  if (!perm) return '';
  const value = perm.value || perm.moduleName;
  if (value && MODULE_LABEL_OVERRIDES[value]) {
    return MODULE_LABEL_OVERRIDES[value];
  }
  if (perm.name && typeof perm.name === 'string') {
    const trimmed = perm.name.trim();
    if (trimmed && !trimmed.includes('_')) {
      return trimmed;
    }
  }
  return formatModuleDisplayName(value);
}

export function resolvePermissionCategory(permission) {
  const explicitCategory = permission?.permissionCategory;
  if (explicitCategory === 'general' || explicitCategory === 'inventory') {
    return explicitCategory;
  }

  const base = permission?.value || permission?.moduleName;
  return INVENTORY_MODULES.has(base) ? 'inventory' : 'general';
}

/**
 * Normalize API response from GET /permission/all into module rows.
 */
export function normalizePermissionModulesResponse(response) {
  if (!response?.status) return [];

  const payload = response.data;
  const list =
    (Array.isArray(payload?.data) && payload.data) ||
    (Array.isArray(payload) && payload) ||
    [];

  const seen = new Set();
  const rows = [];

  for (const item of list) {
    const value = item?.value ?? item?.moduleName;
    if (!value || seen.has(value)) continue;
    seen.add(value);
    rows.push({
      value,
      name: item?.name || getPermissionDisplayName({ value, name: item?.name }),
      permissionCategory: resolvePermissionCategory(item),
    });
  }

  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
