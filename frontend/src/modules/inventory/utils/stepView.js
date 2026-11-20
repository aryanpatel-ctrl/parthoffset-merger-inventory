/**
 * Step bar of the inventory documents (user decision 2026-10-16: "clickable steps everywhere").
 * Pure: no React, no JSX, so `npm run test:steps` can load it in node.
 *
 *   STATUS_CONFIGS / DEFAULT_STEPS   status -> step number, and the steps each doctype shows
 *   getStepForStatus(status, type)   step a status is at (cancelled = 0, "all done" = one past the last step)
 *   displayStepsFor(type, status)    the steps to draw (a rejected document: "Approved" -> "Rejected")
 *   parseStepParam / resolveViewStep / isStepClickable / isPastStep   the ?step=<n> rules
 *   stepMetaOf(type, doc, step)      who / when for a step, from fields the document already has
 *   reachedStepOf(type, doc)         last step a cancelled document had reached (those stay clickable)
 *   mrStepOf(mr)                     Material Requisition step (the approval date decides "partially fulfilled")
 */

export const STEP_PARAM = "step";

// Status -> step and the steps each document type shows: unchanged from the original StatusFlowStepper
// (user decision 2026-10-16: keep the stepper's look, labels included).
// Status configurations for different document types
export const STATUS_CONFIGS = {
  // Material Requisition
  // There is no separate review step: the approver decides from "Submitted". An MR stored as under_review
  // (old data, no longer produced) still waits for that decision, so it stands at "Submitted".
  mr: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "pending_approval", label: "Submitted", step: 2 },
    { key: "under_review", label: "In review", step: 2 },
    { key: "approved", label: "Approved", step: 3, isSuccess: true },
    { key: "rejected", label: "Rejected", step: 3, isError: true },
    { key: "partially_fulfilled", label: "Partial Fulfillment", step: 4 },
    { key: "fulfilled", label: "Fulfilled", step: 4, isSuccess: true },
    { key: "closed", label: "Closed", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Purchase Order (matches backend PO_STATUS)
  po: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "pending_approval", label: "Pending Approval", step: 2 },
    { key: "approved", label: "Approved", step: 3, isSuccess: true },
    { key: "rejected", label: "Rejected", step: 3, isError: true },
    { key: "sent_to_vendor", label: "Sent to Supplier", step: 4, isSuccess: true },
    { key: "acknowledged", label: "Acknowledged", step: 4, isSuccess: true },
    { key: "supplier_rejected", label: "Rejected by Supplier", step: 4, isError: true },
    { key: "partially_received", label: "Partial GRN", step: 4, isSuccess: true },
    { key: "received", label: "GRN Complete", step: 4, isSuccess: true },
    { key: "closed", label: "Closed", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Vendor RFQ (matches backend RFQ_STATUS constants)
  rfq: [
    { key: "draft", label: "Draft", step: 1 },
    // Same words as the status pill (shared/doc/statusRegistry.js rfq)
    { key: "sent", label: "Sent", step: 2 },
    { key: "partially_received", label: "Quotes coming in", step: 3 },
    { key: "all_received", label: "All quotes in", step: 3, isSuccess: true },
    { key: "closed", label: "Supplier selected", step: 4, isSuccess: true },
    { key: "po_generated", label: "Sent for PO", step: 5, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Goods Receipt Note (matches backend GRN_STATUS)
  grn: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "pending_qc", label: "QC Pending", step: 2 },
    // Set whenever anything was accepted, also with some quantity rejected: "QC done", not "passed"
    { key: "qc_passed", label: "QC done", step: 3, isSuccess: true },
    { key: "qc_failed", label: "QC Failed", step: 3, isError: true },
    { key: "posted", label: "Posted to Stock", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Material Issue (matches backend ISSUE_STATUS; returned = every step done)
  issue: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "issued", label: "Issued", step: 2, isSuccess: true },
    { key: "partially_returned", label: "Partly Returned", step: 3 },
    { key: "returned", label: "Returned", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Stock Adjustment
  adjustment: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "pending_approval", label: "Pending Approval", step: 2 },
    { key: "approved", label: "Approved", step: 3, isSuccess: true },
    { key: "rejected", label: "Rejected", step: 3, isError: true },
    { key: "posted", label: "Posted to Stock", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Purchase Return (rejected goods -> supplier's decision -> settlement; step 4 = all done)
  purchaseReturn: [
    { key: "draft", label: "Not sent", step: 1 },
    { key: "submitted", label: "Not sent", step: 1 },
    { key: "sent_to_vendor", label: "Waiting for supplier", step: 2 },
    { key: "acknowledged", label: "Waiting for supplier", step: 2 },
    { key: "replacement_pending", label: "Replacement awaited", step: 3 },
    { key: "debit_note_raised", label: "Debit note raised", step: 3 },
    { key: "credit_received", label: "Credit Received", step: 4, isSuccess: true },
    { key: "replacement_received", label: "Replaced", step: 4, isSuccess: true },
    { key: "closed", label: "Closed", step: 4, isSuccess: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
  // Debit Note
  debitNote: [
    { key: "draft", label: "Draft", step: 1 },
    { key: "sent", label: "Sent", step: 2 },
    { key: "accepted", label: "Accepted", step: 3 },
    { key: "partially_settled", label: "Partial Settlement", step: 4 },
    { key: "settled", label: "Settled", step: 4, isSuccess: true },
    { key: "disputed", label: "Disputed", step: 3, isError: true },
    { key: "cancelled", label: "Cancelled", step: 0, isError: true },
  ],
};

// Default display steps for each document type
export const DEFAULT_STEPS = {
  mr: [
    { step: 1, label: "Fill Form", status: "draft" },
    { step: 2, label: "Submitted", status: "pending_approval" },
    { step: 3, label: "Approved", status: "approved" },
  ],
  po: [
    { step: 1, label: "Create PO", status: "draft" },
    { step: 2, label: "Pending Approval", status: "pending_approval" },
    { step: 3, label: "Approved", status: "approved" },
    { step: 4, label: "Sent to Supplier", status: "sent_to_vendor" },
  ],
  rfq: [
    { step: 1, label: "Create RFQ", status: "draft" },
    { step: 2, label: "Sent", status: "sent" },
    { step: 3, label: "Responses", status: "all_received" },
    { step: 4, label: "Compare", status: "closed" },
    { step: 5, label: "Sent for PO", status: "po_generated" },
  ],
  grn: [
    { step: 1, label: "Create GRN", status: "draft" },
    { step: 2, label: "QC Inspection", status: "pending_qc" },
    { step: 3, label: "QC Result", status: "qc_passed" },
    { step: 4, label: "Stock Updated", status: "posted" },
  ],
  issue: [
    { step: 1, label: "Create", status: "draft" },
    { step: 2, label: "Issued", status: "issued" },
    { step: 3, label: "Returned", status: "returned" },
  ],
  adjustment: [
    { step: 1, label: "Create", status: "draft" },
    { step: 2, label: "Pending Approval", status: "pending_approval" },
    { step: 3, label: "Approved", status: "approved" },
    { step: 4, label: "Posted to Stock", status: "posted" },
  ],
  purchaseReturn: [
    { step: 1, label: "Rejected Goods", status: "draft" },
    { step: 2, label: "Supplier's Decision", status: "sent_to_vendor" },
    { step: 3, label: "Settlement", status: "replacement_pending" },
  ],
  debitNote: [
    { step: 1, label: "Create DN", status: "draft" },
    { step: 2, label: "Sent", status: "sent" },
    { step: 3, label: "Accepted", status: "accepted" },
    { step: 4, label: "Settled", status: "settled" },
  ],
};

const configOf = (status, docType) => (STATUS_CONFIGS[docType] || STATUS_CONFIGS.mr).find((s) => s.key === status);

/** Step a status is at; 1 for an unknown status, 0 for cancelled */
export const getStepForStatus = (status, docType = "mr") => {
  const config = configOf(status, docType);
  return config ? config.step : 1;
};

/** Rejected, failed, disputed... (the current step is drawn red) */
export const isErrorStatus = (status, docType = "mr") => !!configOf(status, docType)?.isError;

/**
 * The steps to draw for a document (same as the original StatusFlowStepper): a rejected document shows its
 * "Approved" step as "Rejected"; an MR with a linked PO calls its last step "PO Created"; showFinalStep false
 * drops the fifth step. Each step is a copy: DEFAULT_STEPS is shared by every page.
 */
export const displayStepsFor = (docType, status, { linkedDoc = null, showFinalStep = true } = {}) => {
  const steps = (DEFAULT_STEPS[docType] || DEFAULT_STEPS.mr).map((s) => ({ ...s }));
  if (status === "rejected") {
    const approved = steps.find((s) => s.status === "approved");
    if (approved) {
      approved.label = "Rejected";
      approved.status = "rejected";
    }
  }
  if (docType === "mr" && linkedDoc) steps[steps.length - 1].label = "PO Created";
  if (!showFinalStep && steps.length > 4) steps.pop();
  return steps;
};

// ------------------------------------------------------------------ ?step=<n> rules

/** "3" -> 3; anything that is not a whole number >= 1 -> null */
export const parseStepParam = (raw) => {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 ? n : null;
};

/**
 * Last step that can be opened.
 *   create page (no document yet): none
 *   cancelled: the steps reached before the cancel
 *   otherwise: up to the current step (currentStep may be one past the last step: every step done)
 */
export const lastClickableStep = ({ currentStep = 1, maxStep = Infinity, reachedStep = 0, isCancelled = false, isCreate = false }) => {
  if (isCreate) return 0;
  const last = isCancelled ? reachedStep || 0 : currentStep || 0;
  return Math.max(0, Math.min(last, maxStep));
};

/** A step can be clicked: finished or current (future steps are not reached yet) */
export const isStepClickable = (step, opts) => Number.isInteger(step) && step >= 1 && step <= lastClickableStep(opts);

/** Opening this step shows the past (not what the document is doing now) */
export const isPastStep = (step, opts) => {
  if (!isStepClickable(step, opts)) return false;
  return opts.isCancelled ? true : step < (opts.currentStep || 0);
};

/**
 * The step being viewed (null = the current one).
 * Until the document has loaded the step from the URL is trusted (the page opens read-only at once);
 * after that a current, future or unknown step falls back to the current view.
 */
export const resolveViewStep = (step, { loaded = true, ...opts }) => {
  if (step === null || step === undefined || opts.isCreate) return null;
  if (!loaded) return step;
  return isPastStep(step, opts) ? step : null;
};

// ------------------------------------------------------------------ who / when per step

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/** Display name of a populated user (or a plain name); "" for a bare id */
export const personName = (u) => {
  if (!u) return "";
  if (typeof u === "string") return OBJECT_ID.test(u) ? "" : u;
  return u.name || u.fullName || u.userName || u.username
    || [u.firstName, u.lastName].filter(Boolean).join(" ")
    || u.email || "";
};

const meta = (at, by) => ({ at: at || null, by: personName(by) });
const times = (list, key) => (list || []).map((x) => x?.[key]).filter(Boolean).map((v) => new Date(v)).filter((d) => !Number.isNaN(d.getTime()));
const earliest = (list, key) => { const t = times(list, key); return t.length ? new Date(Math.min(...t)) : null; };
const latest = (list, key) => { const t = times(list, key); return t.length ? new Date(Math.max(...t)) : null; };
const decided = (d) => (d?.approvedAt ? meta(d.approvedAt, d.approvedBy) : d?.rejectedAt ? meta(d.rejectedAt, d.rejectedBy) : meta(null));

// docType -> step -> (doc) => { at, by }. A step with no date of its own shows only its name.
const STEP_META = {
  mr: {
    1: (d) => meta(d.createdAt, d.createdBy || d.requestedBy),
    2: (d) => meta(d.submittedAt, d.requestedBy || d.createdBy),
    3: decided,
  },
  po: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: (d) => meta(d.submittedAt, null),
    3: decided,
    4: (d) => meta(d.sentToVendorAt, null),
  },
  rfq: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: (d) => meta(earliest(d.suppliers, "sentAt"), null),
    3: (d) => meta(latest(d.suppliers, "respondedAt"), null),
    4: (d) => meta(d.selectedAt, d.selectedBy),
    5: (d) => meta(d.purchaseOrder?.createdAt, d.purchaseOrder?.createdBy),
  },
  grn: {
    1: (d) => meta(d.createdAt, d.receivedBy || d.createdBy),
    // Recorded when it is sent (older GRNs: none)
    2: (d) => meta(d.qcSubmittedAt, d.qcSubmittedBy),
    3: (d) => meta(d.qualityCheckDate, d.qualityCheckedBy),
    4: (d) => meta(d.postedAt, d.postedBy),
  },
  issue: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: (d) => meta(d.issuedAt, d.issuedBy),
    3: (d) => {
      const last = [...(d.returns || [])].sort((a, b) => new Date(b.returnDate) - new Date(a.returnDate))[0];
      return meta(last?.returnDate, last?.returnedBy);
    },
  },
  adjustment: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: () => meta(null),
    3: decided,
    4: (d) => meta(d.postedAt, d.postedBy),
  },
  purchaseReturn: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: (d) => meta(d.sentToVendorAt, d.sentToVendorBy),
    3: (d) => meta(d.decision?.at, d.decision?.byName || d.decision?.by),
  },
  debitNote: {
    1: (d) => meta(d.createdAt, d.createdBy),
    2: (d) => meta(d.sentToVendorAt, d.sentToVendorBy),
    3: (d) => meta(d.vendorAcknowledgedAt, null),
    4: (d) => meta(d.settledDate, d.settledBy),
  },
};

/** { at, by } of a step (at: date or null, by: name or "") */
export const stepMetaOf = (docType, doc, step) => {
  const fn = doc && STEP_META[docType]?.[step];
  return fn ? fn(doc) : meta(null);
};

// A cancelled document had at least reached this step (GRN, stock adjustment: only cancelled after the draft)
const CANCEL_MIN_STEP = { grn: 2, adjustment: 4, issue: 2 };

/** Last step a (cancelled) document reached: the latest step with a date of its own, at least the doctype's minimum */
export const reachedStepOf = (docType, doc) => {
  const table = STEP_META[docType];
  if (!doc || !table) return 1;
  let reached = 1;
  Object.keys(table).map(Number).forEach((step) => {
    if (table[step](doc).at) reached = Math.max(reached, step);
  });
  return Math.max(reached, CANCEL_MIN_STEP[docType] || 1);
};

/**
 * Material Requisition step: Fill Form 1, Submitted 2 (also an old MR stored as under_review, or the old flow's
 * "partially_fulfilled" before approval: both still wait for the decision), Approved / Rejected 3;
 * partly issued / fulfilled / closed = 4 (every step done).
 */
export const mrStepOf = (mr) => {
  const status = mr?.mrStatus || "draft";
  if (status === "partially_fulfilled" && !mr?.approvedAt) return 2;
  return getStepForStatus(status, "mr");
};

/**
 * Vendor RFQ page (user decision 2026-10-23): Draft (what the form saved) → Send → Responses → Compare → step 5. A
 * draft opens on Send; once sent, Responses; from the first quote, Compare.
 * Step 5 with Quotation Review on (user decision 2026-10-25): "Sent for Quotation Review", the RFQ's last step; it is
 * done once the review holds it (waiting, supplier selected or sent for PO: all the review's). A review sent back is
 * the buyer's again (Compare). Off (small teams): "Sent for PO", what the RFQ page's own Send for PO made.
 * @param {Object} rfq - with suppliers[].quoteReceived and quotationReview (its live CS)
 * @param {Object} [options] - reviewOn: the Quotation Review setting (default on)
 * @returns {{ steps: Array, currentStep: number, maxStep: number }}
 *
 * rfqUsesReview: whether the RFQ goes (or went) through Quotation Review; an RFQ selected / ordered on its own page
 * (made before the review, or while it was off) keeps "Sent for PO"
 */
export const rfqUsesReview = (rfq, reviewOn = true) => {
  const status = rfq?.rfqStatus;
  // Selected / ordered on the RFQ page itself (before the review existed, or with it off then): its own words stay
  const direct = ["closed", "po_generated"].includes(status) && !(rfq?.quotationReview && typeof rfq.quotationReview === "object" && rfq.quotationReview._id);
  return !!reviewOn && !direct;
};

export const rfqPageStepsOf = (rfq, { reviewOn: settingOn = true } = {}) => {
  const status = rfq?.rfqStatus || "draft";
  const reviewOn = rfqUsesReview(rfq, settingOn);
  const handedOff = ["pending_review", "selected", "sent_for_po"].includes(rfq?.quotationReview?.status);
  const steps = [
    { step: 1, label: "Draft", status: "draft" },
    { step: 2, label: "Send", status: "sent" },
    { step: 3, label: "Responses", status: "partially_received" },
    { step: 4, label: "Compare", status: "closed" },
    reviewOn
      ? { step: 5, label: "Sent for Quotation Review", status: "sent_for_review" }
      // What Send for PO made: the draft PO(s), their supplier, items, amount and where each PO stands now (2026-10-23)
      : { step: 5, label: "Sent for PO", status: "po_generated" },
  ];
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 5 };
  if (status === "draft") return { steps, currentStep: 2, maxStep: 5 };
  if (reviewOn ? handedOff || status === "po_generated" : status === "po_generated") return { steps, currentStep: 6, maxStep: 5 };
  const quoted = (rfq?.suppliers || []).some((s) => s?.quoteReceived && s?.responseStatus !== "withdrawn");
  return { steps, currentStep: quoted || status === "closed" ? 4 : 3, maxStep: 5 };
};

/**
 * PO page (user decision 2026-10-23): Draft PO (no number; checked and changed here) → Sent to supplier (it gets its
 * number when sent; no approval and no confirmation step: the supplier, rates and terms were agreed in the RFQ).
 * An old PO waiting for approval stays on step 1; an approved PO not sent yet (e.g. its email failed) is on step 2.
 * @returns {{ steps: Array, currentStep: number, maxStep: number, reachedStep: number }}
 */
export const poPageStepsOf = (po) => {
  const status = po?.poStatus || "draft";
  const steps = [
    { step: 1, label: "Draft PO", status: "draft" },
    { step: 2, label: "Sent to supplier", status: "sent_to_vendor" },
  ];
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 2, reachedStep: po?.sentToVendorAt ? 2 : 1 };
  // Waiting for its approval, or approved and not sent yet (an Approval Rule, owner 2026-11-17): still the Draft PO step
  if (["draft", "pending_approval"].includes(status) || (status === "approved" && !po?.sentToVendorAt)) return { steps, currentStep: 1, maxStep: 2, reachedStep: 1 };
  if (["received", "closed"].includes(status)) return { steps, currentStep: 3, maxStep: 2, reachedStep: 2 };
  return { steps, currentStep: 2, maxStep: 2, reachedStep: 2 };
};

/**
 * GRN document page (user decision 2026-10-25): Create GRN → Sent to QC. The inspection, its result and posting to
 * stock are Quality Check's steps (QualityCheckDoc), not this page's: in QC (pending, QC done, not posted) step 2 is
 * the current one; posted: both steps done. A GRN is only cancelled after it was sent, so both steps stay clickable.
 * DEFAULT_STEPS.grn (the GRN form's step bar) is unchanged.
 * @returns {{ steps: Array, currentStep: number, maxStep: number, reachedStep: number }}
 */
export const grnPageStepsOf = (grn) => {
  const status = grn?.grnStatus || "draft";
  const steps = [
    { step: 1, label: "Create GRN", status: "draft" },
    { step: 2, label: "Sent to QC", status: "pending_qc" },
  ];
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 2, reachedStep: Math.min(reachedStepOf("grn", grn), 2) };
  if (status === "draft") return { steps, currentStep: 1, maxStep: 2, reachedStep: 1 };
  if (status === "posted" || grn?.postedToInventory) return { steps, currentStep: 3, maxStep: 2, reachedStep: 2 };
  return { steps, currentStep: 2, maxStep: 2, reachedStep: 2 };
};

/**
 * Quotation Review page (user decision 2026-10-25): Review (compare the quotes as sent, select the supplier, Send for
 * PO) → Sent for PO (what Send for PO made). Pending / supplier selected / sent back: Review is current. Sent for PO:
 * both steps done, unless part of the award needs a decision again (its PO failed): then Sent for PO stays current.
 * @param {Object} cs - the CS (status, history)
 * @param {Object} [options] - needsDecision: an award to give to another supplier or release (RfqFallbackPanel)
 * @returns {{ steps: Array, currentStep: number, maxStep: number, reachedStep: number }}
 */
export const csPageStepsOf = (cs, { needsDecision = false } = {}) => {
  const status = cs?.status || "pending_review";
  const steps = [
    { step: 1, label: "Review", status: "pending_review" },
    { step: 2, label: "Sent for PO", status: "sent_for_po" },
  ];
  const sent = (cs?.history || []).some((h) => h.type === "sent_for_po");
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 2, reachedStep: sent ? 2 : 1 };
  if (status === "sent_for_po") return { steps, currentStep: needsDecision ? 2 : 3, maxStep: 2, reachedStep: 2 };
  return { steps, currentStep: 1, maxStep: 2, reachedStep: 1 };
};

/**
 * Inventory › Review (user decision 2026-10-22): Fill Form (the MR as filled, with stock) → Review (Approve / Hold /
 * Reject each line; a pending MR opens here) → Approved (the approved lines and Send for RFQ). Rejected takes the
 * third step's place. Sent for RFQ (or approved before that rule) and everything after it: every step done.
 * @returns {{ steps: Array, currentStep: number, maxStep: number }}
 */
export const mrReviewStepsOf = (mr) => {
  const status = mr?.mrStatus || "draft";
  const steps = [
    { step: 1, label: "Fill Form", status: "draft" },
    { step: 2, label: "Review", status: "pending_approval" },
    status === "rejected" ? { step: 3, label: "Rejected", status: "rejected" } : { step: 3, label: "Approved", status: "approved" },
  ];
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 3 };
  if (status === "rejected") return { steps, currentStep: 3, maxStep: 3 };
  const step = mrStepOf(mr);
  // Approved: step 3 stays the current one while anything is left there: items to send for RFQ, items on hold, or
  // items the requester resubmitted (decided on step 3, so the approved items stay reachable, user decision
  // 2026-10-23); nothing left: every step done
  if (step >= 3) {
    const open = ["approved", "partially_fulfilled"].includes(status);
    const waiting = mr?.awaitingRfqSend === true || Number(mr?.linesInReview) > 0 || (mr?.items || []).some((l) => l?.review?.decision === "hold");
    return { steps, currentStep: open && waiting ? 3 : 4, maxStep: 3 };
  }
  return { steps, currentStep: step, maxStep: 3 };
};

/**
 * The MR's own page (user decision 2026-10-22): only Fill Form → Submitted for approval, plus Rejected when the
 * approver rejects it in Inventory › Review. The approval itself and what follows it (RFQ, PO, issue) are not steps
 * of this page: an approved MR stands with both steps done. Inventory › Review keeps the full mrStepOf flow.
 * @returns {{ steps: Array, currentStep: number, maxStep: number }}
 */
export const mrPageStepsOf = (mr) => {
  const status = mr?.mrStatus || "draft";
  const steps = [
    { step: 1, label: "Fill Form", status: "draft" },
    { step: 2, label: "Submitted for approval", status: "pending_approval" },
  ];
  if (status === "rejected") {
    return { steps: [...steps, { step: 3, label: "Rejected", status: "rejected" }], currentStep: 3, maxStep: 3 };
  }
  if (status === "cancelled") return { steps, currentStep: 0, maxStep: 2 };
  // Approved MR with items that were rejected (SAP item-wise release): a third step "Rejected items" that stays, so what
  // happened to each stays traceable (user decision 2026-10-23). Red and current while the requester has to act
  // (resubmit or accept); current while resubmitted items wait for the approver; done once everything is settled
  const open = Number(mr?.rejectedOpen) || 0;
  // Lines rejected at some point (a line the buyer sent back to Review was not rejected: not here)
  const traced = (mr?.items || []).filter((l) => (l?.rejectionLog || []).some((e) => e?.event === "rejected")
    || l?.review?.decision === "rejected" || (l?.review?.decision === "pending" && !l?.review?.sentBack)).length;
  if (mr?.approvedAt && (open > 0 || traced > 0)) {
    const third = { step: 3, label: `Rejected items (${Math.max(open, traced)})`, status: open > 0 ? "rejected" : "resubmitted" };
    const waiting = open > 0 || Number(mr?.linesInReview) > 0;
    return { steps: [...steps, third], currentStep: waiting ? 3 : 4, maxStep: 3 };
  }
  // Draft 1, waiting for the decision 2 (also resubmitted, sent-back or held items waiting for the approver: user
  // check 2026-10-26, a held line waits like a sent-back one); approved and after it: both done
  const heldOpen = ["approved", "partially_fulfilled"].includes(status) && (mr?.items || []).some((l) => l?.review?.decision === "hold");
  if (mr?.approvedAt && (Number(mr?.linesInReview) > 0 || heldOpen)) return { steps, currentStep: 2, maxStep: 2 };
  const step = mrStepOf(mr);
  return { steps, currentStep: Math.min(step, 3), maxStep: 2 };
};
