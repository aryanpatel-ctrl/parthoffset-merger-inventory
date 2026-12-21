/**
 * Each document type's page, by the platform's type code (backend documents.doc_type): where a link to a document of
 * that type opens (the timeline's "made PO-2026-0004", "created this from MR-…"). A type with no page of its own
 * (a product's card under a gang run) has none: its label shows without a link
 */
const PAGES = {
  CPO: () => "/admin/customer-pos",
  OR: (id) => `/admin/order-received/view/${id}`,
  SOB: (id) => `/admin/sales-order-booking/view/${id}`,
  AW: (id) => `/admin/art-work/view/${id}`,
  JS: (id) => `/admin/job-sheet-preparation/view/${id}`,
  JC: (id) => `/admin/manufacturing/jobs/${id}`,
  MR: (id) => `/admin/inventory/material-requisition/${id}`,
  JMD: (id) => `/admin/inventory/material-requisition/${id}`,
  PRQ: (id) => `/admin/inventory/material-requisition/${id}`,
  RFQ: (id) => `/admin/inventory/vendor-rfq/${id}`,
  QR: (id) => `/admin/inventory/quotation-review/${id}`,
  PO: (id) => `/admin/inventory/purchase-order/${id}`,
  GATE: (id) => `/admin/inventory/gate-entry/edit/${id}`,
  GRN: (id) => `/admin/inventory/grn/${id}`,
  MI: (id) => `/admin/inventory/material-issue/${id}`,
  ADJ: (id) => `/admin/inventory/stock-adjustment/${id}`,
  STE: (id) => `/admin/inventory/stock-entry/${id}`,
  TRF: (id) => `/admin/inventory/stock-transfer/edit/${id}`,
  PR: (id) => `/admin/inventory/purchase-return/${id}`,
  DN: (id) => `/admin/inventory/debit-note/${id}`,
  OPC: (id) => `/admin/manufacturing/operation-cards/${id}`,
  PRD: (id) => `/admin/manufacturing/receipts/${id}`,
  FQC: (id) => `/admin/manufacturing/quality/${id}`,
  PQC: (id) => `/admin/manufacturing/in-process-checks/${id}`,
  JWC: (id) => `/admin/manufacturing/job-work/${id}`,
  DTE: (id) => `/admin/manufacturing/downtime/${id}`,
  RJN: (id) => `/admin/manufacturing/rejection-note/${id}`,
  LCL: (id) => `/admin/manufacturing/loss-claim/${id}`,
  SCO: (id) => `/admin/manufacturing/subcontracting-order/${id}`,
  IPQC: () => "/admin/manufacturing/ipqc-requests",
  WTR: () => "/admin/manufacturing/wip-transfers",
  SCS: () => "/admin/manufacturing/scrap",
  DSP: () => "/admin/dispatch",
  QH: (id) => `/admin/inventory/quality-hold/${id}`,
};

/** The page of a document of that type, or null */
export const docPageOf = (docType, id) => (PAGES[docType] && id ? PAGES[docType](id) : null);
