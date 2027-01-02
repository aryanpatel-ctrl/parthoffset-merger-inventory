/**
 * Each document type's page, by the platform's type code (backend documents.doc_type): where a link to a document of
 * that type opens (the timeline's "made PO-2026-0004", "created this from MR-…"). A type with no page of its own
 * (a product's card under a gang run) has none: its label shows without a link
 */
const PAGES = {
  CPO: () => "/admin/customer-pos",
  OR: (id) => `/admin/order-received/update/${id}`,
  SOB: (id) => `/admin/sales-order-booking/view/${id}`,
  AW: (id) => `/admin/art-work/view/${id}`,
  JS: (id) => `/admin/job-sheet-preparation/view/${id}`,
  MR: (id) => `/admin/inventory/material-requisition/${id}`,
  PRQ: (id) => `/admin/inventory/material-requisition/${id}`,
  RFQ: (id) => `/admin/inventory/vendor-rfq/${id}`,
  QR: (id) => `/admin/inventory/quotation-review/${id}`,
  PO: (id) => `/admin/inventory/purchase-order/${id}`,
  GATE: (id) => `/admin/inventory/gate-entry/edit/${id}`,
  GRN: (id) => `/admin/inventory/grn/${id}`,
  MI: (id) => `/admin/manufacturing/material-issue/${id}`,
  ADJ: (id) => `/admin/inventory/stock-adjustment/${id}`,
  STE: (id) => `/admin/inventory/stock-entry/${id}`,
  CP: () => "/admin/inventory/customer-paper",
  TRF: (id) => `/admin/inventory/stock-transfer/edit/${id}`,
  PR: (id) => `/admin/inventory/purchase-return/${id}`,
  DN: (id) => `/admin/inventory/debit-note/${id}`,
  DSP: () => "/admin/dispatch",
  QH: (id) => `/admin/inventory/quality-hold/${id}`,
  JP: (id) => `/admin/job-plan/view/${id}`,
  WO: (id) => `/admin/work-order/view/${id}`,
  JWO: (id) => `/admin/manufacturing/job-work/view/${id}`,
  // A Job Work Order's challan and receipts open their order (0367)
  JWC: (id) => `/admin/manufacturing/job-work/view/${id}`,
  JWR: (id) => `/admin/manufacturing/job-work/view/${id}`,
  MDT: (id) => `/admin/manufacturing/downtime/view/${id}`,
  // Scrap Notes and Scrap Sales are rows of the Scrap Yard
  SCN: () => "/admin/manufacturing/scrap",
  SCS: () => "/admin/manufacturing/scrap",
};

/** Each type's name, as its page calls it (the Connections panel's group names) */
const NAMES = {
  CPO: "Customer PO", OR: "Order", SOB: "SOB", AW: "ArtWork", JS: "Job Sheet",
  MR: "Material Requisition", PRQ: "Purchase Requisition", RFQ: "Vendor RFQ", QR: "Quotation Review", PO: "Purchase Order",
  GATE: "Gate Entry", GRN: "Goods Receipt", MI: "Material Issue", ADJ: "Stock Reconciliation", STE: "Stock Entry",
  CP: "Customer Paper", TRF: "Stock Transfer", PR: "Purchase Return", DN: "Debit Note",
  DSP: "Dispatch", QH: "Quality Hold", QT: "Supplier Quotation", PS: "Packing Slip", SHP: "Shipment",
  JP: "Job Plan", WO: "Work Order", JWO: "Job Work Order", JWC: "Job Work Challan", JWR: "Job Work Receipt", MDT: "Machine Downtime", SCN: "Scrap Note", SCS: "Scrap Sale", FGR: "Finished Goods Receipt",
};

/** The flow's order of the types (a panel lists them in it) */
export const DOC_TYPE_ORDER = Object.keys(PAGES);

/** A type's name, else its code */
export const docTypeName = (docType) => NAMES[docType] ?? docType;

/** The page of a document of that type, or null */
export const docPageOf = (docType, id) => (PAGES[docType] && id ? PAGES[docType](id) : null);
