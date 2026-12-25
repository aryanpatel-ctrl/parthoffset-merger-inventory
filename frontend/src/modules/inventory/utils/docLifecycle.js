/**
 * Document lifecycle of the inventory documents (same rules as backend core/utils/docLifecycle.js):
 *
 *   docstatus 0 Draft      editable / deletable, no effect yet
 *   docstatus 1 Submitted  in effect: content frozen (only a few "allow on submit" fields change)
 *   docstatus 2 Cancelled  final; "Amend" makes a corrected draft copy (<number>-1, amendedFrom = original)
 *
 * The business statuses (mrStatus, poStatus...) still drive the workflow buttons; docstatus decides whether
 * a document can still be edited / deleted.
 */

export const DOCSTATUS = Object.freeze({ DRAFT: 0, SUBMITTED: 1, CANCELLED: 2 });

export const DOCSTATUS_META = {
  0: { label: "Draft", colorScheme: "gray", bg: "#f0f4f8", color: "#4a5568" },
  1: { label: "Submitted", colorScheme: "blue", bg: "#dbeafe", color: "#1e40af" },
  2: { label: "Cancelled", colorScheme: "red", bg: "#fee2e2", color: "#991b1b" },
};

// docType -> number field, list route (the list opens ?viewId=<id> as a popup), business status field.
// docPage: the doctype has its own document page at <route>/<id> (UI standard: one URL per document)
// formEdit: a draft is edited on the classic form at <route>/edit/<id> (the page's "Edit" opens it)
//   (PO: <route>/edit/<id> redirects to its page in edit mode, ?edit=1; the classic form only creates)
/** A PO's name on screen: its number, or "Draft PO" before it is submitted (a draft gets no number; 2026-10-23) */
export const poLabelOf = (po) => po?.poNumber || "Draft PO";

export const DOC_TYPES = {
  mr: { numberField: "requisitionNo", route: "/admin/inventory/material-requisition", statusField: "mrStatus", docPage: true },
  rfq: { numberField: "rfqNumber", route: "/admin/inventory/vendor-rfq", statusField: "rfqStatus", docPage: true, formEdit: true },
  po: { numberField: "poNumber", route: "/admin/inventory/purchase-order", statusField: "poStatus", docPage: true, formEdit: true },
  quotationReview: { numberField: "csNumber", route: "/admin/inventory/quotation-review", statusField: "status", docPage: true },
  grn: { numberField: "grnNumber", route: "/admin/inventory/grn", statusField: "grnStatus", docPage: true, formEdit: true },
  issue: { numberField: "issueNumber", route: "/admin/manufacturing/material-issue", statusField: "issueStatus", docPage: true, formEdit: true },
  adjustment: { numberField: "adjustmentNumber", route: "/admin/inventory/stock-adjustment", statusField: "adjustmentStatus", docPage: true, formEdit: true },
  purchaseReturn: { numberField: "returnNumber", route: "/admin/inventory/purchase-return", statusField: "returnStatus", docPage: true },
  debitNote: { numberField: "debitNoteNumber", route: "/admin/inventory/debit-note", statusField: "debitNoteStatus", docPage: true },
};

// docstatus implied by the business status, for documents saved before docstatus existed (backend backfills them)
const FROM_STATUS = {
  mr: (d) => {
    if (d.mrStatus === "cancelled") return 2;
    if (["approved", "fulfilled"].includes(d.mrStatus)) return 1;
    if (d.mrStatus === "partially_fulfilled" && d.approvedAt) return 1;
    return 0;
  },
  rfq: (d) => (d.rfqStatus === "cancelled" ? 2 : d.rfqStatus === "draft" || !d.rfqStatus ? 0 : 1),
  po: (d) => {
    if (d.poStatus === "cancelled") return 2;
    if (["approved", "sent_to_vendor", "acknowledged", "supplier_rejected", "partially_received", "received", "closed"].includes(d.poStatus)) return 1;
    return (d.revision || 0) > 0 ? 1 : 0;
  },
  purchaseReturn: (d) => (d.returnStatus === "cancelled" ? 2 : ["draft", "submitted"].includes(d.returnStatus) || !d.returnStatus ? 0 : 1),
  debitNote: (d) => {
    if (d.debitNoteStatus === "cancelled") return 2;
    if (["accepted", "partially_settled", "settled"].includes(d.debitNoteStatus)) return 1;
    if (d.debitNoteStatus === "disputed" && d.vendorAcknowledgedAt) return 1;
    return 0;
  },
  grn: (d) => (d.grnStatus === "cancelled" ? 2 : d.grnStatus === "posted" ? 1 : 0),
  issue: (d) => (d.issueStatus === "cancelled" ? 2 : ["issued", "partially_returned", "returned"].includes(d.issueStatus) ? 1 : 0),
  adjustment: (d) => (d.adjustmentStatus === "cancelled" ? 2 : d.adjustmentStatus === "posted" ? 1 : 0),
};

/** docstatus of a document (0 / 1 / 2); null when there is no document */
export const docstatusOf = (doc, docType) => {
  if (!doc) return null;
  if (Number.isInteger(doc.docstatus)) return doc.docstatus;
  const rule = FROM_STATUS[docType];
  return rule ? rule(doc) : DOCSTATUS.DRAFT;
};

export const isDraftDoc = (doc, docType) => docstatusOf(doc, docType) === DOCSTATUS.DRAFT;
export const isSubmittedDoc = (doc, docType) => docstatusOf(doc, docType) === DOCSTATUS.SUBMITTED;
export const isCancelledDoc = (doc, docType) => docstatusOf(doc, docType) === DOCSTATUS.CANCELLED;

const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;

/**
 * The document this one was amended from: { id, number } or null.
 * amendedFrom is an id (or a populated document); the number is the populated one's, else this document's
 * number without its amendment suffix (PO-2026-0001-1 -> PO-2026-0001).
 */
export const amendedFromOf = (doc, docType) => {
  const ref = doc?.amendedFrom;
  const id = idOf(ref);
  if (!id) return null;
  const field = DOC_TYPES[docType]?.numberField;
  let number = typeof ref === "object" && field ? ref[field] : null;
  if (!number && field && typeof doc[field] === "string") {
    const stripped = doc[field].replace(/-\d+$/, "");
    if (stripped !== doc[field]) number = stripped;
  }
  return { id: String(id), number: number || "previous version" };
};

/** URL of a document's own page (doctypes with docPage), e.g. /admin/inventory/material-requisition/<id> */
export const docUrlOf = (docType, id) => `${DOC_TYPES[docType]?.route || "/admin/inventory"}/${id}`;

/** URL that shows a document: its page (docPage doctypes), else the list opening it in the view popup */
export const viewUrlOf = (docType, id) =>
  DOC_TYPES[docType]?.docPage ? docUrlOf(docType, id) : `${DOC_TYPES[docType]?.route || "/admin/inventory"}?viewId=${id}`;

/** Edit URL of a document (e.g. the draft an Amend created): the classic form (formEdit), else its page */
export const editUrlOf = (docType, id) =>
  DOC_TYPES[docType]?.docPage && !DOC_TYPES[docType]?.formEdit ? docUrlOf(docType, id) : `${DOC_TYPES[docType]?.route || "/admin/inventory"}/edit/${id}`;

/** Id of the document an action returned ({ status, message, data: doc }) */
export const returnedDocId = (response) => {
  const data = response?.data;
  return idOf(data?.data && data.data._id ? data.data : data);
};

/**
 * An approved PO (first version or a revision) not sent to the supplier yet, with nothing received: it can still
 * be edited; saving it sends it back to draft and clears the approval (backend purchaseOrder.service update()).
 */
export const isApprovedPoEditable = (po) =>
  !!po && po.poStatus === "approved" && !isCancelledDoc(po, "po") && !(po.items || []).some((line) => (line.receivedQty || 0) > 0);

/** A PO that can be opened for editing: a draft (or revision draft), or an approved PO not sent yet */
export const isPoEditable = (po) => !!po && !isCancelledDoc(po, "po") && (po.poStatus === "draft" || isApprovedPoEditable(po));

/**
 * Toast after a PO submit: the server approves at once a PO within the approval limit (poStatus "approved"),
 * so "submitted for approval" would be wrong then.
 */
export const poSubmitMessage = (response) =>
  response?.data?.poStatus && response.data.poStatus !== "pending_approval"
    ? "PO approved (within the approval limit, no approval needed)"
    : "PO submitted for approval";

// ---------------- Vendor RFQ ----------------

/** RFQ statuses still waiting for quotes (sent, some or all answers in) */
export const RFQ_OPEN_STATUSES = ["sent", "partially_received", "all_received"];
/** Shortest cancel reason the screens accept for an RFQ (the RFQ page and the list ask the same) */
export const RFQ_CANCEL_REASON_MIN = 5;

/**
 * Whether a submitted MR can be cancelled from the MR list (backend materialRequisition.service cancel()): waiting
 * for approval, approved, or in review while never approved. The server also refuses while an RFQ / PO is open on
 * it (it names them). A draft is deleted instead.
 */
export const isMrCancellable = (mr) => !!mr && (["pending_approval", "approved"].includes(mr.mrStatus) || (mr.mrStatus === "under_review" && !mr.approvedAt));

/**
 * Whether an RFQ can still be cancelled (backend vendorRFQ.service cancel()): a draft, an open RFQ or one with its
 * supplier selected, as long as no PO was made from it (a split award may have POs on some lines). An older RFQ
 * that only has `purchaseOrder` also counts as having a PO.
 */
export const isRfqCancellable = (rfq) => {
  if (!rfq) return false;
  const status = rfq.rfqStatus || "draft";
  const hasLivePo = !!rfq.purchaseOrderGenerated || (rfq.awards || []).some((a) => a?.purchaseOrder)
    || (rfq.purchaseOrders || []).filter(Boolean).length > 0 || !!rfq.purchaseOrder;
  return ["draft", ...RFQ_OPEN_STATUSES, "closed"].includes(status) && !hasLivePo;
};

/** A draft RFQ (docstatus 0, status draft): the only kind the classic RFQ form edits */
export const isRfqDraft = (rfq) => !!rfq && isDraftDoc(rfq, "rfq") && (rfq.rfqStatus || "draft") === "draft";

// ---------------- Purchase Order ----------------

/** PO statuses in which the supplier has the order and goods are expected */
export const PO_RECEIVING_STATUSES = ["sent_to_vendor", "acknowledged", "partially_received"];
const PO_REVISION_STAGES = ["draft", "pending_approval", "approved"];

/**
 * Goods can be received against the PO now: the supplier has it, also while a revision of it is prepared (the
 * server's isOpenForReceipt in purchaseOrder.service: the version in force is the last one sent, its status in the
 * last revision snapshot). Used by the PO page (Create ▸ GRN) and the PO list (Create GRN row action).
 */
export const isPoOpenForReceipt = (po) => {
  // A PO on hold receives nothing until it is resumed (server: purchaseOrder.service isOpenForReceipt)
  if (!po || po.hold?.active) return false;
  if (PO_RECEIVING_STATUSES.includes(po.poStatus)) return true;
  if (!((po.revision || 0) > 0 && PO_REVISION_STAGES.includes(po.poStatus))) return false;
  const last = (po.revisions || [])[(po.revisions || []).length - 1];
  return PO_RECEIVING_STATUSES.includes(last?.snapshot?.poStatus);
};
