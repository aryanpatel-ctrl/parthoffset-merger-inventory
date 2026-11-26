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

// ============================================
// UNITS
// ============================================

/**
 * Unit values (string array for simple dropdowns)
 */

// ============================================
// QUALITY CONTROL STATUS
// ============================================

// ============================================
// STOCK ADJUSTMENT
// ============================================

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

// ============================================
// PAPER SPECIFIC
// ============================================

// ============================================
// JOB WORK
// ============================================

// ============================================
// PRIORITY
// ============================================

// ============================================
// MATERIAL ISSUE
// ============================================

// ============================================
// INVENTORY AUDIT
// ============================================

// ============================================
// PROCESS TYPES (Job Work)
// ============================================

// ============================================
// GST RATES
// ============================================

/**
 * Standard GST rates in India
 */
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40].map((value) => ({ value, label: `${value}%` }));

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

