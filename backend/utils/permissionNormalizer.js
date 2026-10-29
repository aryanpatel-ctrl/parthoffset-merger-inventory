const LEGACY_PERMISSION_BASE_MAP = {
  art_work: "artWork",
  art_work_report: "artWorkReport",
  artwork: "artWork",
  artworkreport: "artWorkReport",
  audit_logs: "deletelogs",
  coating_plate: "coatingPlate",
  coating_plate_report: "coatingPlateReport",
  die_drawing: "dieDrawing",
  die_drawing_report: "dieDrawingReport",
  emboss_block: "embossBlock",
  foils_blocks: "foilsBlock",
  goods_receipt_grn: "grn",
  ink_and_chemical: "inkAndChemical",
  inventory_dashboard: "inventoryDashboard",
  inventory_tracking: "inventoryStock",
  job_card: "jobcardgenerate",
  job_card_scheduling: "jobcardgenerate",
  job_sheet_preparation: "jobSheetPreparation",
  job_work_inward: "jobWorkInward",
  job_work_outward: "jobWorkOutward",
  material_issue: "materialIssue",
  material_requisition: "materialRequisition",
  offset_die: "offsetDie",
  order_received: "orderReceived",
  paper_type: "paperType",
  papertype: "paperType",
  pending_qty_report: "pendingQtyReportUpdated",
  printing_plate: "printingPlate",
  printing_plate_report: "printingPlateReport",
  purchase_order: "purchaseOrder",
  sales_order_booking: "salesOrderBooking",
  sales_order_booking_report: "salesOrderBookingReport",
  vendor_rfq: "vendorRFQ",
  notifications: "notifications",
};

const PERMISSION_ACTIONS = [
  "read",
  "create",
  "update",
  "delete",
  "approve",
  "adjust",
  "post",
  "receive",
  "close",
  "settle",
];

const toCamelCase = (value = "") =>
  value.replace(/_([a-z])/g, (_, char) => char.toUpperCase());

const getPermissionVariants = (permission) => {
  if (typeof permission !== "string") return [];

  const trimmed = permission.trim();
  if (!trimmed) return [];

  const variants = new Set([trimmed]);
  const lower = trimmed.toLowerCase();
  if (lower === "papertype" || lower === "paper_type") {
    [
      "paperType", "paperType_read", "paperType_create", "paperType_update", "paperType_delete",
      "papertype", "papertype_read", "papertype_create", "papertype_update", "papertype_delete",
    ].forEach((p) => variants.add(p));
  }
  if (!trimmed.includes("_")) return Array.from(variants);

  const parts = trimmed.split("_");
  const action = parts[parts.length - 1];
  if (!PERMISSION_ACTIONS.includes(action)) return Array.from(variants);

  const base = parts.slice(0, -1).join("_").toLowerCase();
  const canonicalBase = LEGACY_PERMISSION_BASE_MAP[base] || toCamelCase(base);
  variants.add(`${canonicalBase}_${action}`);

  if (canonicalBase === "orderReceived") {
    variants.add(`orderreceivedreport_${action}`);
  }

  if (canonicalBase === "deletelogs") {
    variants.add(`deleteLogs_${action}`);
  }

  if (canonicalBase === "pendingQtyReportUpdated") {
    variants.add(`pendingQty_${action}`);
  }

  return Array.from(variants);
};

const addPermissionVariants = (permissionSet, permission) => {
  getPermissionVariants(permission).forEach((variant) => permissionSet.add(variant));
};

const hasPermissionVariants = (permissionSet, requiredPermission) => {
  const requiredPermissions = Array.isArray(requiredPermission)
    ? requiredPermission
    : [requiredPermission];

  return requiredPermissions.some((permission) => {
    return getPermissionVariants(permission).some((variant) => permissionSet.has(variant));
  });
};

module.exports = {
  addPermissionVariants,
  getPermissionVariants,
  hasPermissionVariants,
};
