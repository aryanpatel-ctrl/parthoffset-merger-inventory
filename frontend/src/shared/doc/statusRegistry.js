/**
 * Status registry: the only place document status labels and colours live (UI standard §6.1 / §7).
 * Every screen (list, document page, review) asks getIndicator(docType, doc) for the one status pill, so the
 * words and colours cannot drift between screens. Pure (no React): node smoke tests import it.
 *
 *   registry[docType] = {
 *     field:   business status field ("mrStatus"),
 *     resolve: (doc) => state key (maps legacy combinations, e.g. MR partially_fulfilled before / after approval),
 *     states:  { key: { label, color, value? } }   value = the stored status a state key filters on
 *   }
 *
 * Colours (meaning, use only for this): gray = no effect yet / neutral, orange = waiting on someone,
 * yellow = partly done, blue = in effect and open, green = done, red = stopped / negative.
 * purple / cyan are reserved (at most once per doctype).
 */

export const INDICATOR_COLORS = ["gray", "orange", "yellow", "blue", "green", "red", "purple", "cyan"];

/** Dirty or new document: overrides every status */
export const NOT_SAVED = Object.freeze({ label: "Not saved", color: "orange" });

/** A server's status word as a state key: "Partially Ordered" → partially_ordered */
const wordKey = (word) => String(word).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** ERPNext's Purchase Order words that are a state of their own here */
const PO_WORDS = { draft: "draft", pending_approval: "pending_approval", to_receive: "to_receive", completed: "completed", on_hold: "on_hold", closed: "closed", cancelled: "cancelled" };
/** ERPNext's Sales Order words as the order's states */
const ORDER_WORDS = { draft: "pending", to_deliver: "complete", completed: "completed", on_hold: "on_hold", closed: "closed", cancelled: "cancelled" };

const REGISTRY = {
  // Material Requisition
  mr: {
    field: "mrStatus",
    // ERPNext's Material Request words (report 2026-12-01 item 19), kept by the server as its POs, receipts and issues
    // move (statusWord); the browser only reads it. Without one (an older answer), its own status
    resolve: (doc) => {
      if (doc?.statusWord) return wordKey(doc.statusWord);
      const status = doc?.mrStatus || "draft";
      return status === "partially_fulfilled" ? "partially_issued" : status;
    },
    states: {
      draft: { label: "Draft", color: "gray" },
      pending_approval: { label: "Pending Approval", color: "orange" },
      under_review: { label: "In Review", color: "orange" },
      // The words a submitted MR moves through (ERPNext: Pending → Partially Ordered → Ordered → … → Issued)
      in_review: { label: "In Review", color: "orange", value: "under_review", displayOnly: true },
      approved: { label: "Approved", color: "blue" },
      pending: { label: "Pending", color: "orange", value: "approved", displayOnly: true },
      partially_ordered: { label: "Partially Ordered", color: "yellow", value: "approved", displayOnly: true },
      ordered: { label: "Ordered", color: "blue", value: "approved", displayOnly: true },
      partially_received: { label: "Partially Received", color: "yellow", value: "approved", displayOnly: true },
      received: { label: "Received", color: "green", value: "fulfilled", displayOnly: true },
      partially_issued: { label: "Partially Issued", color: "yellow", value: "partially_fulfilled" },
      issued: { label: "Issued", color: "green", value: "fulfilled", displayOnly: true },
      fulfilled: { label: "Fulfilled", color: "green" },
      rejected: { label: "Rejected", color: "red" },
      // A Job Card's MR sent back at its review: its Job Card is corrected, then it waits again (owner 2026-11-11)
      sent_back: { label: "Sent Back", color: "red" },
      cancelled: { label: "Cancelled", color: "red" },
      // Approved MR whose remaining quantity is no longer needed (the server's word for it: Stopped, as ERPNext)
      closed: { label: "Closed", color: "gray" },
      stopped: { label: "Stopped", color: "gray", value: "closed", displayOnly: true },
    },
  },
  // Linked documents shown on the MR page (their own pages move to the standard in the rollout)
  rfq: {
    field: "rfqStatus",
    // Released (same rule as vendorRFQ.service isReleased): closed with nothing awarded and never sent for PO, after
    // its award was released to a new RFQ; it stays "closed" underneath
    // Handed to Quotation Review (user decision 2026-10-25): its live CS waits, has a supplier selected or was sent
    // for PO; from the RFQ's side that is all "Sent for Quotation Review" (a CS sent back is the buyer's again)
    // (Released stays "Released": its PO failed and the award went back, which the buyer needs to see). Cancelled
    // always reads "Cancelled": a review sent for PO stays in the history after its PO and then the RFQ were cancelled
    resolve: (doc) => (doc?.rfqStatus === "cancelled" ? "cancelled"
      : doc?.rfqStatus === "closed" && !(doc.awards || []).length && !doc.purchaseOrderGenerated ? "released"
      : ["pending_review", "selected", "sent_for_po"].includes(doc?.quotationReview?.status) ? "sent_for_review" : doc?.rfqStatus || null),
    states: {
      draft: { label: "Draft", color: "gray" },
      sent: { label: "Sent", color: "orange" },
      partially_received: { label: "Quotes coming in", color: "yellow" },
      all_received: { label: "All quotes in", color: "blue" },
      closed: { label: "Supplier selected", color: "blue" },
      released: { label: "Released", color: "orange", value: "closed", displayOnly: true },
      sent_for_review: { label: "Sent for Quotation Review", color: "green", displayOnly: true },
      po_generated: { label: "Sent for PO", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // Quotation Review (Comparative Statement) of an RFQ's quotes: the reviewer selects and sends for PO
  quotationReview: {
    field: "status",
    states: {
      pending_review: { label: "Pending review", color: "orange" },
      selected: { label: "Supplier selected", color: "blue" },
      sent_for_po: { label: "Sent for PO", color: "green" },
      returned: { label: "Sent back", color: "yellow" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  po: {
    field: "poStatus",
    // ERPNext's Purchase Order words when the server gives them (statusWord: Draft, Pending Approval, To Receive,
    // Completed, On Hold, Closed, Cancelled); else its own status. On hold: it keeps its status underneath
    resolve: (doc) => {
      if (doc?.statusWord) return PO_WORDS[wordKey(doc.statusWord)] || wordKey(doc.statusWord);
      return doc.hold?.active ? "on_hold" : doc.poStatus || null;
    },
    states: {
      on_hold: { label: "On Hold", color: "purple", displayOnly: true },
      to_receive: { label: "To Receive", color: "blue", value: "sent_to_vendor", displayOnly: true },
      completed: { label: "Completed", color: "green", value: "received", displayOnly: true },
      draft: { label: "Draft", color: "gray" },
      pending_approval: { label: "Pending approval", color: "orange" },
      approved: { label: "Approved", color: "blue" },
      // Sent = accepted (user decision 2026-10-23: the price and terms were agreed in the RFQ quotation); goods can
      // be received. The supplier may still confirm on its link: shown, never waited for
      sent_to_vendor: { label: "Sent to supplier", color: "blue" },
      acknowledged: { label: "Confirmed by supplier", color: "blue" },
      partially_received: { label: "Partly received", color: "yellow" },
      received: { label: "Received", color: "green" },
      closed: { label: "Closed", color: "green" },
      supplier_rejected: { label: "Supplier rejected", color: "red" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  grn: {
    field: "grnStatus",
    states: {
      draft: { label: "Draft", color: "gray" },
      pending_qc: { label: "Pending QC", color: "orange" },
      // Set whenever anything was accepted, also when some quantity was rejected: "QC done", not "passed"
      qc_passed: { label: "QC done", color: "blue" },
      qc_failed: { label: "QC failed", color: "red" },
      posted: { label: "Posted", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  adjustment: {
    field: "adjustmentStatus",
    states: {
      draft: { label: "Draft", color: "gray" },
      pending_approval: { label: "Pending approval", color: "orange" },
      approved: { label: "Approved", color: "blue" },
      rejected: { label: "Rejected", color: "red" },
      posted: { label: "Posted", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  purchaseReturn: {
    field: "returnStatus",
    states: {
      draft: { label: "Not sent", color: "gray" },
      submitted: { label: "Not sent", color: "gray" },
      sent_to_vendor: { label: "Waiting for supplier", color: "orange" },
      acknowledged: { label: "Waiting for supplier", color: "orange" },
      disputed: { label: "Disputed by supplier", color: "red" },
      replacement_pending: { label: "Replacement expected", color: "blue" },
      debit_note_raised: { label: "Debit note raised", color: "blue" },
      replacement_received: { label: "Replaced", color: "green" },
      credit_received: { label: "Credit received", color: "green" },
      closed: { label: "Closed", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  debitNote: {
    field: "debitNoteStatus",
    states: {
      draft: { label: "Draft", color: "gray" },
      sent: { label: "Sent", color: "orange" },
      accepted: { label: "Accepted", color: "blue" },
      disputed: { label: "Disputed", color: "red" },
      partially_settled: { label: "Partly settled", color: "yellow" },
      settled: { label: "Settled", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  issue: {
    field: "issueStatus",
    states: {
      draft: { label: "Draft", color: "gray" },
      issued: { label: "Issued", color: "green" },
      partially_returned: { label: "Partly returned", color: "yellow" },
      returned: { label: "Returned", color: "gray" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // The order flow (owner 2026-11-09, one status registry): each list and page reads its words and colours here only.
  // `status` is the document's own; a state worked out from more (a Job Card made) is resolved from the row or page
  cpo: {
    field: "status",
    // ERPNext's Sales Order words (report 2026-12-01 item 17): Draft, To Deliver, Completed, Closed, Cancelled; a held
    // PO reads On Hold (it keeps its status underneath)
    resolve: (doc) => (doc?.onHold || doc?.statusWord === "On Hold" ? "on_hold" : doc?.status || null),
    states: {
      received: { label: "Draft", color: "gray" },
      accepted: { label: "To Deliver", color: "orange" },
      completed: { label: "Completed", color: "green" },
      on_hold: { label: "On Hold", color: "purple", displayOnly: true },
      closed: { label: "Closed", color: "gray" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  order: {
    field: "status",
    // ERPNext's Sales Order words from the server (statusWord); else its own status (closed: delivered in full)
    resolve: (doc) => {
      if (doc?.statusWord) return ORDER_WORDS[wordKey(doc.statusWord)] || wordKey(doc.statusWord);
      if (doc?.onHold) return "on_hold";
      return doc?.status === "closed" ? "completed" : doc?.status || null;
    },
    states: {
      pending: { label: "Draft", color: "gray" },
      // Its SOB made: in effect while it is made and delivered
      complete: { label: "To Deliver", color: "orange" },
      completed: { label: "Completed", color: "green", value: "closed", displayOnly: true },
      on_hold: { label: "On Hold", color: "purple", displayOnly: true },
      closed: { label: "Closed", color: "gray" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  sob: {
    field: "status",
    states: {
      pending: { label: "Pending", color: "orange" },
      pending_approval: { label: "Waiting for approval", color: "orange" },
      complete: { label: "Complete", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  artwork: {
    field: "status",
    states: {
      pending: { label: "To design", color: "orange" },
      approval_pending: { label: "With the client", color: "yellow" },
      correction_required: { label: "Changes asked", color: "red" },
      rejected: { label: "Rejected", color: "red" },
      approved: { label: "Approved", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  jobSheet: {
    field: "status",
    // A complete sheet whose Job Card is made reads so (the list's row: jobCardId; the page: jobCard)
    resolve: (doc) => (doc?.status === "complete" && (doc.jobCardId || doc.jobCard) ? "card_made" : doc?.status || null),
    states: {
      pending: { label: "Pending", color: "orange" },
      complete: { label: "Complete", color: "blue" },
      card_made: { label: "Job Card made", color: "green", value: "complete", displayOnly: true },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Job Card's status (backend/docs/manufacturing-erp-flow.md; ERPNext's Work Order): open, then submitted to
  // production: not started, in process (F3), stopped; completed by its final receipt (F5), as a finished job the move brought;
  // closed (F8), its figures frozen
  job: {
    field: "status",
    states: {
      open: { label: "Open", color: "gray" },
      // ERPNext's Work Order list colours (work_order_list.js): Not Started red, In Process orange, Stopped red, Completed green
      not_started: { label: "Not started", color: "red" },
      in_process: { label: "In process", color: "orange" },
      stopped: { label: "Stopped", color: "red" },
      completed: { label: "Completed", color: "green" },
      closed: { label: "Closed", color: "gray" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // An FG Quality Check (ERPNext: Quality Inspection): decided, cancelled
  fgQualityCheck: {
    field: "status",
    states: {
      decided: { label: "Decided", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Production Receipt (ERPNext: a Manufacture stock entry): posted, cancelled
  productionReceipt: {
    field: "status",
    states: {
      // Owner 2026-12-02: a draft first (drafted when the job's production finished), Submit posts it
      draft: { label: "Draft", color: "red" },
      posted: { label: "Submitted", color: "blue" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Job Work Challan (GST Rule 55): at the job worker, partly back, all back, cancelled
  jobWork: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "gray" },
      sent: { label: "At job worker", color: "orange" },
      partly_received: { label: "Partly received", color: "yellow" },
      received: { label: "Received", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Packing Slip (ERPNext: Packing Slip, owner 2026-12-02): draft, submitted, cancelled (ERPNext's docstatus colours)
  packingSlip: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "red" },
      submitted: { label: "Submitted", color: "blue" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Subcontracting Order (ERPNext's, owner 2026-12-02): ERPNext's list colours (subcontracting_order_list.js)
  subcontractingOrder: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "red" },
      open: { label: "Open", color: "orange" },
      partial_material_transferred: { label: "Partial Material Transferred", color: "purple" },
      material_transferred: { label: "Material Transferred", color: "blue" },
      partially_received: { label: "Partially Received", color: "yellow" },
      completed: { label: "Completed", color: "green" },
      closed: { label: "Closed", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Subcontracting Receipt: draft, completed (submitted), cancelled
  subcontractingReceipt: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "red" },
      completed: { label: "Completed", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Rejection Note (owner 2026-12-04: QC's rejected job work decided): draft, submitted, cancelled
  rejectionNote: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "orange" },
      submitted: { label: "Submitted", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Quality Hold of a material lot (owner 2026-12-21, plan.txt step 25): draft, on hold, released or rejected
  qualityHold: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "gray" },
      on_hold: { label: "On Hold", color: "orange" },
      released: { label: "Released", color: "green" },
      rejected: { label: "Rejected", color: "red" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A WIP Transfer (owner 2026-12-14, the final flow): accepted output sent to the next step, then taken in there
  wipTransfer: {
    field: "status",
    states: {
      in_transit: { label: "In Transit", color: "orange" },
      received: { label: "Received", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // An IPQC Request (owner 2026-12-14): a production entry's output waiting for its in-process check
  ipqcRequest: {
    field: "status",
    states: {
      pending: { label: "Pending", color: "orange" },
      inspected: { label: "Inspected", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A job worker Loss Claim (owner 2026-12-13): draft, submitted (sent to the job worker), settled, cancelled
  lossClaim: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "orange" },
      submitted: { label: "Submitted", color: "blue" },
      settled: { label: "Settled", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Shipment (ERPNext: Shipment, owner 2026-12-02): draft, submitted, cancelled (ERPNext's docstatus colours)
  shipment: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "red" },
      submitted: { label: "Submitted", color: "blue" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Delivery Trip (ERPNext: Delivery Trip, owner 2026-12-02): ERPNext's list colours (delivery_trip_list.js)
  deliveryTrip: {
    field: "status",
    states: {
      draft: { label: "Draft", color: "red" },
      scheduled: { label: "Scheduled", color: "orange" },
      in_transit: { label: "In Transit", color: "orange" },
      completed: { label: "Completed", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // A Downtime Entry (F9; ERPNext: Downtime Entry): running while the machine is down, ended, cancelled
  downtime: {
    field: "status",
    states: {
      running: { label: "Down now", color: "orange" },
      ended: { label: "Ended", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  // An Operation Card (ERPNext: Job Card), one step of a submitted job: open; work in progress once started or entered;
  // on hold while paused; completed by its final entry. ERPNext's Job Card list colours (job_card_list.js)
  operationCard: {
    field: "status",
    states: {
      open: { label: "Open", color: "red" },
      work_in_progress: { label: "Work in progress", color: "orange" },
      on_hold: { label: "On hold", color: "blue" },
      completed: { label: "Completed", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
  stockTransfer: {
    field: "transferStatus",
    states: {
      draft: { label: "Draft", color: "gray" },
      // Submitted = the stock moved between the bins
      submitted: { label: "Posted", color: "green" },
      cancelled: { label: "Cancelled", color: "red" },
    },
  },
};

/** Sentence-case fallback label for an unknown status value ("sent_to_vendor" -> "Sent to vendor") */
const labelOf = (value) => {
  const text = String(value || "").replace(/_/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : "";
};

/** The registry entry of a doctype (undefined when it has none) */
export const registryOf = (docType) => REGISTRY[docType];

/** State key of a document (after legacy mapping) */
export const stateOf = (docType, doc) => {
  const entry = REGISTRY[docType];
  if (!entry || !doc) return null;
  return entry.resolve ? entry.resolve(doc) : doc[entry.field] || null;
};

/**
 * The one status pill of a document: { label, color, key, filter: { field, value } } or null.
 * dirty / isNew -> "Not saved" (orange), whatever the status.
 */
export const getIndicator = (docType, doc, { dirty = false, isNew = false } = {}) => {
  if (dirty || isNew) return { ...NOT_SAVED, key: "not_saved", filter: null };
  const entry = REGISTRY[docType];
  if (!entry || !doc) return null;
  const key = stateOf(docType, doc);
  if (!key) return null;
  const state = entry.states[key];
  if (!state) return { label: labelOf(key), color: "gray", key, filter: { field: entry.field, value: key } };
  return { label: state.label, color: state.color, key, filter: { field: entry.field, value: state.value || key } };
};

/**
 * Status pill on the MR's own page and the MR list: the outcome for the requester, in plain words (user decision
 * 2026-10-26, was "Submitted for approval" for everything after the submit). Buying itself (RFQ, PO) stays on its
 * own pages:
 *   Submitted for approval: not approved yet (also every item on hold)
 *   Partly approved: approved, but an item still waits for the approver (on hold, resubmitted or sent back)
 *   Approved: every item decided and approved (also while it is being bought and issued)
 *   Stock Complete: approved and all a job's MR still needs held in stock for it (the server works it out): the job can go
 *   Partly rejected: a rejected item waits for the requester (resubmit or accept)
 *   Fulfilled: everything issued (an advance purchase: everything received)
 *   Draft / Rejected / Closed / Cancelled: their own words
 */
const MR_PAGE_WORDS = {
  submitted: { key: "submitted", label: "Submitted for approval", color: "orange" },
  partly_approved: { key: "partly_approved", label: "Partly approved", color: "yellow" },
  approved: { key: "approved", label: "Approved", color: "blue" },
  stock_complete: { key: "stock_complete", label: "Stock Complete", color: "green" },
  partly_rejected: { key: "partly_rejected", label: "Partly rejected", color: "red" },
  fulfilled: { key: "fulfilled", label: "Fulfilled", color: "green" },
};
export const mrPageIndicator = (doc, opts) => {
  const ind = getIndicator("mr", doc, opts);
  if (!ind || ind.key === "not_saved" || !doc) return ind;
  const status = doc.mrStatus;
  if (["draft", "rejected", "cancelled", "closed"].includes(status)) return ind;
  const word = (key) => ({ ...ind, ...MR_PAGE_WORDS[key] });
  if (doc.approvedAt && Number(doc.rejectedOpen) > 0) return word("partly_rejected");
  if (!doc.approvedAt) return word("submitted");
  if (status === "fulfilled") return word("fulfilled");
  const waiting = Number(doc.linesInReview) > 0 || (doc.items || []).some((l) => l?.review?.decision === "hold");
  if (waiting) return word("partly_approved");
  return word(doc.stockComplete ? "stock_complete" : "approved");
};

/**
 * Inventory › Review status of an MR, from the items inside (user decision 2026-10-23; the server's review scopes use
 * the same rule): Pending review (nothing decided) · In process (any mix: an item on hold, an open rejection, or
 * waiting again) · Approved (every item approved; a rejection the requester accepted no longer counts) · Rejected
 * (every item rejected). Closed / cancelled MRs keep their own word.
 */
export const REVIEW_WORDS = {
  pending: { key: "pending_review", label: "Pending review", color: "orange" },
  in_process: { key: "in_process", label: "In process", color: "yellow" },
  approved: { key: "approved", label: "Approved", color: "green" },
  rejected: { key: "rejected", label: "Rejected", color: "red" },
};
const unfinishedItem = (i) => ["hold", "pending"].includes(i?.review?.decision) || (i?.review?.decision === "rejected" && !i?.review?.rejectionAccepted);
// A substitute line (split off a decided line on the buying side) is not a review item of its own: it has no decision
const reviewItemsOf = (mr) => (mr?.items || []).filter((i) => !i?.substituteOf);
export const reviewIndicatorOf = (mr) => {
  if (!mr) return null;
  const status = mr.mrStatus;
  if (status === "rejected") return REVIEW_WORDS.rejected;
  if (["cancelled", "closed", "draft"].includes(status)) return getIndicator("mr", mr);
  const items = reviewItemsOf(mr);
  if (!mr.approvedAt) return items.some((i) => i?.review?.decision) ? REVIEW_WORDS.in_process : REVIEW_WORDS.pending;
  return items.some(unfinishedItem) ? REVIEW_WORDS.in_process : REVIEW_WORDS.approved;
};

/** "3 approved · 3 on hold · 2 rejected" (only the decisions present; a dropped item counts as rejected) */
export const reviewCountsText = (mr) => {
  const n = { approved: 0, hold: 0, rejected: 0, waiting: 0 };
  reviewItemsOf(mr).forEach((i) => {
    const d = i?.review?.decision;
    if (d === "approved") n.approved += 1;
    else if (d === "hold") n.hold += 1;
    else if (d === "rejected") n.rejected += 1;
    else if (mr?.approvedAt || d === "pending") n.waiting += 1;
  });
  return [n.approved && `${n.approved} approved`, n.hold && `${n.hold} on hold`, n.rejected && `${n.rejected} rejected`, n.waiting && `${n.waiting} waiting`].filter(Boolean).join(" · ");
};

/** Indicator of a bare status value (linked-document lists that only carry { status }) */
export const indicatorForStatus = (docType, status) => {
  const entry = REGISTRY[docType];
  if (!status) return null;
  const state = entry?.states?.[status];
  return state ? { label: state.label, color: state.color, key: status } : { label: labelOf(status), color: "gray", key: status };
};

/** Options for a Status filter: [{ value, label, color }] (value = the stored status) */
export const statusOptions = (docType) => {
  const entry = REGISTRY[docType];
  if (!entry) return [];
  // A display-only state (e.g. MR "Received" = fulfilled advance purchase) is not a separate filter option
  return Object.entries(entry.states).filter(([, s]) => !s.displayOnly).map(([key, s]) => ({ value: s.value || key, label: s.label, color: s.color }));
};

/** Urgency of an MR as text (not a pill): Normal shows plain, High orange text, Critical red text */
export const URGENCY = Object.freeze({
  normal: { label: "Normal", color: null },
  high: { label: "High", color: "orange" },
  critical: { label: "Critical", color: "red" },
});
export const urgencyOf = (level) => URGENCY[level] || (level ? { label: labelOf(level), color: null } : URGENCY.normal);
