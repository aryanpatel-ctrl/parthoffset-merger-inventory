/**
 * Purchase Order money on the screen: the server's own GST engine (gstEngine.js is generated from
 * main:backend/modules/inventory/services/gstEngine.js), so the form shows exactly what will be saved.
 * Line: taxable = qty x rate - discount; GST at the line's own % (0% stays 0%): CGST + SGST (half the rate
 *       each) for a supplier in our state, IGST for another state; each tax rounded once on the PO total.
 * PO:   total = taxable + GST + freight + packing + other charges. Rounded to paise.
 */
import { calculateDocument, round2, gstOf } from "./gstEngine";

export { round2, gstOf };


// GST state codes (the first two digits of a GSTIN), as the server's supplierTax.js
const STATE_CODES = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", 10: "Bihar", 11: "Sikkim", 12: "Arunachal Pradesh", 13: "Nagaland",
  14: "Manipur", 15: "Mizoram", 16: "Tripura", 17: "Meghalaya", 18: "Assam", 19: "West Bengal", 20: "Jharkhand", 21: "Odisha",
  22: "Chhattisgarh", 23: "Madhya Pradesh", 24: "Gujarat", 25: "Dadra and Nagar Haveli and Daman and Diu", 26: "Dadra and Nagar Haveli and Daman and Diu",
  27: "Maharashtra", 28: "Andhra Pradesh", 29: "Karnataka", 30: "Goa", 31: "Lakshadweep", 32: "Kerala", 33: "Tamil Nadu", 34: "Puducherry",
  35: "Andaman and Nicobar Islands", 36: "Telangana", 37: "Andhra Pradesh", 38: "Ladakh", 97: "Other Territory",
};
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const norm = (name) => String(name || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");

/** The state of a GST state code ("24" → Gujarat), or null */
export const stateOfCode = (code) => (code === undefined || code === null || code === "" ? null : STATE_CODES[String(code).padStart(2, "0")] || STATE_CODES[Number(code)] || null);

/** Our company's GST state (owner 2026-11-21: from the company master's state code or GSTIN, never typed here) */
export const companyStateOf = (company) => stateOfCode(company?.stateCode) || stateOfGstin(company?.gstin);

/** The state a GSTIN belongs to (its first two digits), or null when it is not a valid GSTIN */
export const stateOfGstin = (gstin) => {
  const g = String(gstin || "").trim().toUpperCase();
  if (!GSTIN_RE.test(g)) return null;
  return STATE_CODES[g.slice(0, 2)] || STATE_CODES[Number(g.slice(0, 2))] || null;
};

/**
 * IGST applies when the place of supply is known and differs from our state. The place of supply is decided the way
 * the server decides it (supplierTax.js): the GSTIN first (the GSTIN on the PO when given, else the supplier's), then
 * the PO's own place of supply, then the state on the supplier master. Our state: the company master's (companyStateOf).
 * @param {Object} supplier - supplier master ({ state, gstNo })
 * @param {{ gstNo?: string, placeOfSupply?: string }} [own] - the PO's own GSTIN / place of supply
 */
export const isInterStateSupplier = (supplier, own = {}, companyState = null) => {
  const gstNo = own.gstNo !== undefined && own.gstNo !== null ? own.gstNo : supplier?.gstNo;
  const raw = supplier?.state;
  const masterState = typeof raw === "string" ? raw : raw?.name;
  const ownPlace = ["Import", "SEZ"].includes(own.placeOfSupply) ? null : own.placeOfSupply;
  if (supplier?.gstRegistrationType === "sez" || own.placeOfSupply === "SEZ") return true;
  if (supplier?.gstRegistrationType === "overseas" || own.placeOfSupply === "Import") return false;
  const name = stateOfGstin(gstNo) || ownPlace || masterState;
  // Our own state unknown (still loading): the server decides on save
  if (!name || !String(name).trim() || !companyState) return false;
  return norm(name) !== norm(companyState);
};

const filled = (v) => v !== undefined && v !== null && v !== "";

/** A form row (unitPrice / taxPercent / discount, or rate / gstPercent / discountPercent) as an engine line */
const toLine = (item) => ({
  quantity: item.quantity,
  rate: filled(item.unitPrice) ? item.unitPrice : item.rate,
  discountPercent: item.discount !== undefined ? item.discount : item.discountPercent,
  gstPercent: filled(item.taxPercent) ? item.taxPercent : item.gstPercent,
});

/** Totals of a PO from its form items and charges; items[i] = the amounts of row i (as the server saves them) */
export const calculatePoTotals = (items = [], { discountPercent = 0, freightCharges = 0, packingCharges = 0, otherCharges = 0, isInterState = false, roundOff = false } = {}) => {
  const money = calculateDocument({ items: items.map(toLine), discountPercent, freightCharges, packingCharges, otherCharges, isInterState, roundOff });
  return {
    items: money.items.map((line) => ({
      taxableAmount: line.taxableAmount,
      cgstAmount: line.cgstAmount,
      sgstAmount: line.sgstAmount,
      igstAmount: line.igstAmount,
      gst: line.gstAmount,
      amount: line.amount,
    })),
    subtotal: money.subtotal,
    discountAmount: money.discountAmount,
    taxableAmount: money.taxableAmount,
    cgstAmount: money.cgstAmount,
    sgstAmount: money.sgstAmount,
    igstAmount: money.igstAmount,
    totalGstAmount: money.totalGstAmount,
    chargesAmount: money.chargesAmount,
    totalAmount: money.totalAmount,
    isInterState: !!isInterState,
  };
};

/** Amounts of one row on its own (a PO's rows are shown from calculatePoTotals, which splits GST exactly) */
export const priceLine = (item, isInterState = false, roundOff = false) => calculatePoTotals([item], { isInterState, roundOff }).items[0];

/** Quantity still open on a PO line: ordered − received − already closed short */
export const openQtyOf = (line) =>
  Math.max(0, Math.round(((Number(line?.quantity) || 0) - (Number(line?.receivedQty) || 0) - (Number(line?.shortClosedQty) || 0)) * 1000) / 1000);
