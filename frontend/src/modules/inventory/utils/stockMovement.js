/**
 * Stock movements in plain words, and the page of the document behind each one. One place for the item page's
 * Movements / Activity tabs, and the links from documents to the items they moved.
 */
import { docUrlOf } from "./docLifecycle";

// What physically happened (the ledger's movementType; transactionType for older entries)
const MOVEMENT_LABELS = {
  receipt: "Receipt",
  putaway: "Put away",
  issue: "Issued to production",
  issue_return: "Returned from production",
  transfer: "Transfer",
  to_quarantine: "To quarantine",
  from_quarantine: "Released from quarantine",
  qc_sample_destroyed: "QC sample used",
  scrap: "Scrapped",
  return_to_supplier: "Returned to supplier",
  adjustment: "Adjustment",
  opening: "Opening balance",
  job_work_out: "Sent for job work",
  job_work_in: "Back from job work",
  // older entries (transactionType only)
  grn: "Receipt",
  return: "Returned from production",
};

/** "Receipt", "Issued to production"… for a ledger entry */
export const movementLabel = (m) => MOVEMENT_LABELS[m?.movementType] || MOVEMENT_LABELS[m?.transactionType] || "Movement";

// The document behind an entry: its kind in words and its page
const REFERENCE = {
  GRN: { label: "Goods receipt", url: (id) => docUrlOf("grn", id) },
  GoodsReceiptNote: { label: "Goods receipt", url: (id) => docUrlOf("grn", id) },
  MaterialIssue: { label: "Material issue", url: (id) => docUrlOf("issue", id) },
  StockAdjustment: { label: "Stock adjustment", url: (id) => docUrlOf("adjustment", id) },
  StockTransfer: { label: "Stock transfer", url: (id) => `/admin/inventory/stock-transfer/edit/${id}` },
  PurchaseReturn: { label: "Purchase return", url: (id) => docUrlOf("purchaseReturn", id) },
  Opening: { label: "Opening balance", url: () => null },
  InventoryAudit: { label: "Physical count", url: () => null },
  // Manufacturing's documents that post stock
  OperationCard: { label: "Operation card", url: (id) => `/admin/manufacturing/operation-cards/${id}` },
  ProductionReceipt: { label: "Production receipt", url: (id) => `/admin/manufacturing/receipts/${id}` },
  JobWorkChallan: { label: "Job work challan", url: (id) => `/admin/manufacturing/job-work/${id}` },
  FgQualityCheck: { label: "FG quality check", url: (id) => `/admin/manufacturing/quality/${id}` },
  WorkOrder: { label: "Work order", url: (id) => `/admin/manufacturing/jobs/${id}` },
  ScrapSale: { label: "Scrap sale", url: () => null },
  Dispatch: { label: "Dispatch", url: () => null },
  CustomerReturn: { label: "Customer return", url: () => null },
  FgStockMove: { label: "Finished goods move", url: () => null },
};

/** { label, url } of the document behind an entry (url null when it has no page) */
export const referenceOf = (m) => {
  const ref = REFERENCE[m?.referenceType];
  if (!ref) return { label: m?.referenceType || "", url: null };
  return { label: ref.label, url: m.referenceId ? ref.url(m.referenceId) : null };
};

/** In / out of a signed quantity */
export const directionOf = (qty) => ((Number(qty) || 0) >= 0 ? "in" : "out");

/** The item page of a stock row or an item-list row */
export const itemPageUrl = (row) => {
  if (!row) return null;
  if (row._id && String(row._id).includes("/")) return `/admin/inventory/stock/item/${row._id}`;
  const ref = row.item ? String(row.item?._id || row.item) : `~${String(row.itemName || "").trim()}`;
  return `/admin/inventory/stock/item/${row.itemType}/${encodeURIComponent(ref)}`;
};

/**
 * A document's Connections → "Stock movements": one link per item on its lines, to the item's page in Stock
 * Balance (its Movements tab lists every movement, this document's included). "chemical" lines are stock type "ink".
 */
export const stockItemDocs = (lines = []) => {
  const seen = new Map();
  (lines || []).forEach((line) => {
    if (!line || (!line.item && !line.itemName)) return;
    const itemType = String(line.itemType || "other").toLowerCase() === "chemical" ? "ink" : line.itemType || "other";
    const url = itemPageUrl({ itemType, item: line.item, itemName: line.itemName });
    if (!seen.has(url)) seen.set(url, { label: line.itemName || "Item", to: `${url}?tab=movements` });
  });
  return [...seen.values()];
};
