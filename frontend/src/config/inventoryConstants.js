/**
 * Inventory Module Constants
 * Centralized constants for all inventory forms
 *
 * Usage: import { ITEM_TYPES, UNITS } from '../../config/inventoryConstants';
 * Or: import { ITEM_TYPES, UNITS } from '../../config';
 */

// ============================================
// ITEM TYPES
// ============================================

/**
 * Standardized Item types for all inventory modules
 * Note: "ink" includes Ink & Chemicals combined
 */
export const ITEM_TYPES = [
  { value: "paper", label: "Paper" },
  { value: "ink", label: "Ink & Chemicals" },
  { value: "films", label: "Films" },
  { value: "packing", label: "Packing Material" },
  { value: "other", label: "Other" },
];

/**
 * Item types for Purchase Order (uses same standardized list)
 * @deprecated Use ITEM_TYPES instead - kept for backward compatibility
 */
export const PO_ITEM_TYPES = ITEM_TYPES;

// ============================================
// UNITS
// ============================================

/**
 * Unit values (string array for simple dropdowns)
 */
/** Units the stock is kept in (backend services/uom.js CANONICAL_UOMS); screens read them from the server
 * (useInventoryEnums().options("units")); this is the fallback until it answers */
export const STOCK_UNITS = ["Sheets", "Ream", "Kg", "g", "Ltr", "ml", "Pcs", "Box", "Bag", "Roll", "Can", "Drum", "m", "sqm", "Ton"];

/** Older spellings, kept for the Job Work screens (manufacturing) */
export const UNITS = [
  "Sheets", "Reams", "Kgs", "Liters", "Pieces", "Boxes", "Rolls", "Sets", "Meters", "Units"
];

/**
 * Unit options for dropdowns (value/label format)
 */
export const UNIT_OPTIONS = [
  { value: "Pcs", label: "Pcs" },
  { value: "Sheets", label: "Sheets" },
  { value: "Kg", label: "Kg" },
  { value: "Gm", label: "Gm" },
  { value: "Mtr", label: "Mtr" },
  { value: "Ltr", label: "Ltr" },
  { value: "Box", label: "Box" },
  { value: "Roll", label: "Roll" },
  { value: "Packet", label: "Packet" },
  { value: "Bundle", label: "Bundle" },
];

// ============================================
// QUALITY CONTROL STATUS
// ============================================

/**
 * QC Status options for GRN
 */
export const QC_STATUS_OPTIONS = [
  { value: "pending", label: "Pending", color: "gray" },
  { value: "passed", label: "Passed", color: "green" },
  { value: "failed", label: "Failed", color: "red" },
  { value: "partial", label: "Partial", color: "orange" },
];

/**
 * Quality status options for Job Work Challan
 */
export const QUALITY_STATUS_OPTIONS = [
  { value: "pending", label: "Pending QC" },
  { value: "passed", label: "Passed" },
  { value: "failed", label: "Failed" },
  { value: "partial", label: "Partially Accepted" },
];

// ============================================
// REJECTION REASONS
// ============================================

/**
 * Common rejection reasons for GRN (simple list for backward compatibility)
 */
export const REJECTION_REASONS = [
  "GSM not matching",
  "Size incorrect",
  "Physical damage",
  "Wrong shade/colour",
  "Moisture content high",
  "Poor surface quality",
  "Wrong brand",
  "Expired",
  "Quantity mismatch",
  "Other",
];

/**
 * Detailed rejection reasons for GRN with codes (for dropdown)
 */
export const REJECTION_REASON_OPTIONS = [
  { value: "gsm_not_matching", label: "GSM not matching", category: "paper" },
  { value: "size_incorrect", label: "Size incorrect", category: "all" },
  { value: "physical_damage", label: "Physical damage", category: "all" },
  { value: "wrong_shade", label: "Wrong shade/colour", category: "all" },
  { value: "moisture_high", label: "Moisture content high", category: "paper" },
  { value: "poor_surface", label: "Poor surface quality", category: "paper" },
  { value: "wrong_brand", label: "Wrong brand", category: "all" },
  { value: "expired", label: "Expired", category: "ink" },
  { value: "quantity_mismatch", label: "Quantity mismatch", category: "all" },
  { value: "other", label: "Other", category: "all" },
];

/**
 * Weight unit options
 */
export const WEIGHT_UNITS = [
  { value: "kg", label: "Kg" },
  { value: "gm", label: "Gm" },
  { value: "ton", label: "Ton" },
];

/**
 * Attachment type options for GRN
 */
export const GRN_ATTACHMENT_TYPES = [
  { value: "inspection_report", label: "Inspection Report" },
  { value: "photo", label: "Photo" },
  { value: "supplier_invoice", label: "Supplier Invoice" },
  { value: "coa", label: "Certificate of Analysis (COA)" },
  { value: "other", label: "Other" },
];

// ============================================
// STOCK ADJUSTMENT
// ============================================

/**
 * Reason codes for stock adjustments
 */
export const ADJUSTMENT_REASON_CODES = [
  { value: "damaged", label: "Damaged Stock" },
  { value: "lost", label: "Lost/Stolen" },
  { value: "found", label: "Found/Recovered" },
  { value: "expired", label: "Expired Stock" },
  { value: "correction", label: "Stock Correction" },
  { value: "opening", label: "Opening Balance" },
  { value: "transfer", label: "Transfer Between Locations" },
  { value: "audit", label: "Inventory Audit Adjustment" },
  { value: "other", label: "Other" },
];

// ============================================
// TRANSPORT
// ============================================

/**
 * Transport modes for Purchase Order
 */
export const TRANSPORT_MODES = [
  { value: "road", label: "Road" },
  { value: "rail", label: "Rail" },
  { value: "air", label: "Air" },
  { value: "sea", label: "Sea" },
  { value: "courier", label: "Courier" },
  { value: "other", label: "Other" },
];

// ============================================
// DEPARTMENTS
// ============================================

/**
 * Fallback departments when API fails
 */
export const FALLBACK_DEPARTMENTS = [
  { value: "pre-press", label: "Pre-Press" },
  { value: "printing", label: "Printing" },
  { value: "post-press", label: "Post-Press" },
  { value: "packing", label: "Packing" },
  { value: "production", label: "Production" },
  // MRs raised from Stock › Low stock (reorder levels)
  { value: "store", label: "Store" },
  { value: "other", label: "Other" },
];

// ============================================
// PAPER SPECIFIC
// ============================================

/**
 * Paper finish options
 */
export const PAPER_FINISHES = [
  "Matte", "Gloss", "Silk", "Uncoated", "Embossed", "Textured", "Other"
];

/**
 * Number of colours options
 */
export const NO_OF_COLOURS = [
  { value: "1C", label: "1 Colour (1C)" },
  { value: "2C", label: "2 Colours (2C)" },
  { value: "4C", label: "4 Colours (4C)" },
  { value: "4C+1", label: "4C + 1 Special" },
  { value: "4C+2", label: "4C + 2 Special" },
  { value: "other", label: "Other" },
];

// ============================================
// JOB WORK
// ============================================

/**
 * Challan types for Job Work
 */
export const CHALLAN_TYPES = [
  { value: "inward", label: "Inward" },
  { value: "outward", label: "Outward" },
];

// ============================================
// PRIORITY
// ============================================

/**
 * Priority options for requisitions
 */
export const PRIORITY_OPTIONS = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

// ============================================
// MATERIAL ISSUE
// ============================================

/**
 * Issue type options for Material Issue
 */
export const ISSUE_TYPE_OPTIONS = [
  { value: "full", label: "Full Issue" },
  { value: "partial", label: "Partial Issue" },
];

// ============================================
// INVENTORY AUDIT
// ============================================

/**
 * Audit types for Inventory Audit
 */
export const AUDIT_TYPES = [
  { value: "full", label: "Full Audit" },
  { value: "partial", label: "Partial Audit" },
  { value: "cycle", label: "Cycle Count" },
  { value: "spot", label: "Spot Check" },
];

// ============================================
// PROCESS TYPES (Job Work)
// ============================================

/**
 * Process types for Job Work Challan
 */
export const PROCESS_TYPES = [
  { value: "lamination", label: "Lamination" },
  { value: "die_cutting", label: "Die Cutting" },
  { value: "foil_stamping", label: "Foil Stamping" },
  { value: "embossing", label: "Embossing" },
  { value: "uv_coating", label: "UV Coating" },
  { value: "binding", label: "Binding" },
  { value: "varnishing", label: "Varnishing" },
  { value: "other", label: "Other" },
];

// ============================================
// GST RATES
// ============================================

/**
 * Standard GST rates in India
 */
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40].map((value) => ({ value, label: `${value}%` }));

/**
 * GST rates as simple number array
 */
export const GST_RATE_VALUES = GST_RATES.map((r) => r.value);

// ============================================
// PAYMENT TERMS
// ============================================

/**
 * Payment terms options for PO/Invoice
 */
// Same list and labels as the server (main:backend/modules/inventory/services/enums.js PAYMENT_TERMS)
export const PAYMENT_TERMS = [
  { value: "advance", label: "Advance" },
  { value: "cod", label: "Cash on delivery" },
  { value: "immediate", label: "Immediate" },
  { value: "net_7", label: "Net 7 days" },
  { value: "net_15", label: "Net 15 days" },
  { value: "net_30", label: "Net 30 days" },
  { value: "net_45", label: "Net 45 days" },
  { value: "net_60", label: "Net 60 days" },
  { value: "net_90", label: "Net 90 days" },
];

// ============================================
// DEFAULT EXPORT
// ============================================

export default {
  ITEM_TYPES,
  PO_ITEM_TYPES,
  UNITS,
  UNIT_OPTIONS,
  QC_STATUS_OPTIONS,
  QUALITY_STATUS_OPTIONS,
  REJECTION_REASONS,
  REJECTION_REASON_OPTIONS,
  WEIGHT_UNITS,
  GRN_ATTACHMENT_TYPES,
  ADJUSTMENT_REASON_CODES,
  TRANSPORT_MODES,
  FALLBACK_DEPARTMENTS,
  PAPER_FINISHES,
  NO_OF_COLOURS,
  CHALLAN_TYPES,
  PRIORITY_OPTIONS,
  ISSUE_TYPE_OPTIONS,
  AUDIT_TYPES,
  PROCESS_TYPES,
  GST_RATES,
  GST_RATE_VALUES,
  PAYMENT_TERMS,
};
