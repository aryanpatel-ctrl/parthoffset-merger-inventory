/**
 * Document names in words for messages the server words with its internal model names (pure module).
 *   humanModelName("PurchaseOrder") -> "Purchase Order"; humanModelName("VendorRFQ") -> "Vendor RFQ"
 *   humanizeServerMessage("MaterialRequisition not found") -> "Material Requisition not found"
 */

// Model names that do not read as the document's name once split into words
const MODEL_NAMES = {
  GRN: "Goods Receipt Note",
  InventoryStock: "Stock row",
  VendorQuote: "Quote",
};

/** "PurchaseOrder" -> "Purchase Order", "VendorRFQ" -> "Vendor RFQ", "GRN" -> "Goods Receipt Note" */
export const humanModelName = (name) =>
  MODEL_NAMES[name] || String(name || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

/** A server message naming an internal model ("PurchaseOrder not found") in words ("Purchase Order not found") */
export const humanizeServerMessage = (message) =>
  typeof message === "string"
    ? message.replace(/\b(GRN|[A-Z][a-z]+(?:[A-Z][A-Za-z]*)+)(?= not found)/g, (m) => humanModelName(m))
    : message;

/** What a failed load of one document means: "notFound" (404, a malformed id: 400, no data), "error" (anything else) */
export const docLoadProblem = ({ error, missing = false } = {}) => {
  if (missing) return "notFound";
  if (!error) return null;
  return [400, 404].includes(error.status) ? "notFound" : "error";
};
