// Node smoke test (npm run test:steps) for the step bar's pure parts: ?step parsing, clickable / past rules,
// step lists and labels (unchanged from the original stepper), who / when per step, reached step of a cancelled document, unsaved-changes check
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const {
  STEP_PARAM, DEFAULT_STEPS, STATUS_CONFIGS, getStepForStatus, isErrorStatus, displayStepsFor,
  parseStepParam, lastClickableStep, isStepClickable, isPastStep, resolveViewStep,
  stepMetaOf, reachedStepOf, mrStepOf, mrPageStepsOf, mrReviewStepsOf, rfqPageStepsOf, grnPageStepsOf, personName,
} = await import(`${SRC}/modules/inventory/utils/stepView.js`);
const { mrPageIndicator } = await import(`${SRC}/shared/doc/statusRegistry.js`);
const { hasUnsavedChanges, stableStringify, snapshotOf } = await import(`${SRC}/modules/inventory/utils/unsavedChanges.js`);

assert.equal(STEP_PARAM, "step");

// ---------------------------------------------------------------- ?step=<n> parsing
assert.equal(parseStepParam("2"), 2);
assert.equal(parseStepParam(" 3 "), 3);
assert.equal(parseStepParam(null), null);
assert.equal(parseStepParam(undefined), null);
for (const junk of ["", "0", "-1", "1.5", "abc", "2x", "1e2", "NaN"]) assert.equal(parseStepParam(junk), null, `junk: ${junk}`);

// ---------------------------------------------------------------- clickable rules
const at3 = { currentStep: 3, maxStep: 4 };
assert.equal(lastClickableStep(at3), 3);
assert.deepEqual([1, 2, 3, 4, 0, 5].map((n) => isStepClickable(n, at3)), [true, true, true, false, false, false], "finished + current only");
assert.deepEqual([1, 2, 3].map((n) => isPastStep(n, at3)), [true, true, false], "the current step is not the past");
// create page: nothing clickable
assert.equal(lastClickableStep({ currentStep: 1, isCreate: true }), 0);
assert.equal(isStepClickable(1, { currentStep: 1, isCreate: true }), false);
// every step done (one past the last): the last step is a past step, nothing beyond maxStep
const allDone = { currentStep: 5, maxStep: 4 };
assert.equal(lastClickableStep(allDone), 4);
assert.equal(isPastStep(4, allDone), true);
assert.equal(isStepClickable(5, allDone), false);
// cancelled: the steps reached before the cancel stay clickable, all of them are "past"
const cancelled = { currentStep: 0, maxStep: 4, reachedStep: 2, isCancelled: true };
assert.deepEqual([1, 2, 3].map((n) => isStepClickable(n, cancelled)), [true, true, false]);
assert.equal(isPastStep(2, cancelled), true);
assert.equal(lastClickableStep({ currentStep: 0, isCancelled: true }), 0, "cancelled with nothing reached");
// rejected (error at the current step): earlier steps clickable, the rejected step is current
const rejected = { currentStep: getStepForStatus("rejected", "po"), maxStep: 4 };
assert.equal(rejected.currentStep, 3);
assert.equal(isPastStep(2, rejected), true);
assert.equal(isPastStep(3, rejected), false);

// ---------------------------------------------------------------- resolveViewStep (clamping)
assert.equal(resolveViewStep(null, { ...at3 }), null);
assert.equal(resolveViewStep(2, { ...at3 }), 2);
assert.equal(resolveViewStep(3, { ...at3 }), null, "current step -> current view");
assert.equal(resolveViewStep(4, { ...at3 }), null, "not reached -> current view");
assert.equal(resolveViewStep(9, { ...allDone }), null, "beyond the last step");
assert.equal(resolveViewStep(2, { ...at3, loaded: false }), 2, "trusted until the document loads");
assert.equal(resolveViewStep(2, { ...at3, isCreate: true, loaded: false }), null, "create page ignores ?step");
assert.equal(resolveViewStep(2, { ...cancelled }), 2);
assert.equal(resolveViewStep(3, { ...cancelled }), null);

// ---------------------------------------------------------------- status -> step, labels
assert.equal(getStepForStatus("pending_qc", "grn"), 2);
assert.equal(getStepForStatus("cancelled", "grn"), 0);
assert.equal(getStepForStatus("unknown", "grn"), 1);
assert.equal(getStepForStatus("returned", "issue"), 4, "returned = every step done");
assert.equal(getStepForStatus("settled", "debitNote"), 4);
assert.equal(isErrorStatus("qc_failed", "grn"), true);
assert.equal(isErrorStatus("cancelled", "grn"), true);
assert.equal(isErrorStatus("qc_passed", "grn"), false);
assert.equal(STATUS_CONFIGS.grn.find((c) => c.key === "qc_passed").label, "QC done", "qc_passed also covers a partly rejected receipt");
assert.equal(displayStepsFor("po", "rejected")[2].label, "Rejected");
assert.equal(displayStepsFor("po", "rejected")[2].status, "rejected");
assert.equal(displayStepsFor("mr", "rejected")[2].label, "Rejected");
assert.equal(displayStepsFor("mr", "draft", { linkedDoc: { _id: "x" } })[2].label, "PO Created");
assert.equal(displayStepsFor("rfq", "draft", { showFinalStep: false }).length, 4);
assert.equal(displayStepsFor("po", "approved")[2].label, "Approved");
assert.equal(DEFAULT_STEPS.po[2].label, "Approved", "displayStepsFor copies, never changes the shared list");
// labels and step numbers unchanged from the original stepper (user decision 2026-10-16: keep its look)
assert.deepEqual(DEFAULT_STEPS.grn.map((x) => x.label), ["Create GRN", "QC Inspection", "QC Result", "Stock Updated"]);
// MR: no separate review step (the approver decides from "Submitted"; start-review was removed)
assert.deepEqual(DEFAULT_STEPS.mr.map((x) => x.label), ["Fill Form", "Submitted", "Approved"]);
assert.equal(STATUS_CONFIGS.po.find((c) => c.key === "received").label, "GRN Complete");

// ---------------------------------------------------------------- Material Requisition steps
assert.equal(mrStepOf(null), 1);
assert.equal(mrStepOf({ mrStatus: "pending_approval" }), 2);
assert.equal(mrStepOf({ mrStatus: "under_review" }), 2, "old data: under_review still waits for the decision");
assert.equal(mrStepOf({ mrStatus: "partially_fulfilled" }), 2, "old flow: not approved yet = waiting for the decision");
assert.equal(mrStepOf({ mrStatus: "partially_fulfilled", approvedAt: "2026-10-14" }), 4, "partly issued: every step done");
assert.equal(mrStepOf({ mrStatus: "approved" }), 3);
assert.equal(mrStepOf({ mrStatus: "rejected" }), 3);
assert.equal(mrStepOf({ mrStatus: "fulfilled" }), 4);
assert.equal(mrStepOf({ mrStatus: "closed" }), 4, "closed: every step done");
assert.equal(isErrorStatus("closed", "mr"), false);

// MR's own page: Fill Form → Submitted for approval (→ Rejected); approved and after it = both steps done
const pageLabels = (mr) => mrPageStepsOf(mr).steps.map((x) => x.label);
assert.deepEqual(pageLabels({ mrStatus: "draft" }), ["Fill Form", "Submitted for approval"]);
assert.deepEqual(pageLabels({ mrStatus: "approved" }), ["Fill Form", "Submitted for approval"], "no Approved step on the MR page");
assert.deepEqual(pageLabels({ mrStatus: "rejected" }), ["Fill Form", "Submitted for approval", "Rejected"]);
assert.deepEqual([null, "draft", "pending_approval", "under_review", "approved", "partially_fulfilled", "fulfilled", "closed", "rejected", "cancelled"]
  .map((s) => mrPageStepsOf(s ? { mrStatus: s, approvedAt: s === "partially_fulfilled" ? "2026-10-14" : undefined } : null).currentStep),
[1, 1, 2, 2, 3, 3, 3, 3, 3, 0]);
assert.equal(mrPageStepsOf({ mrStatus: "approved" }).maxStep, 2);
assert.equal(mrPageStepsOf({ mrStatus: "rejected" }).maxStep, 3);
// Partly rejected: a third, red step with the rejected items; resubmitted: back to step 2
assert.deepEqual([pageLabels({ mrStatus: "approved", approvedAt: "x", rejectedOpen: 2 }), mrPageStepsOf({ mrStatus: "approved", approvedAt: "x", rejectedOpen: 2 }).currentStep],
  [["Fill Form", "Submitted for approval", "Rejected items (2)"], 3]);
assert.equal(mrPageStepsOf({ mrStatus: "approved", approvedAt: "x", rejectedOpen: 0, linesInReview: 1 }).currentStep, 2);
// The Rejected items step stays (traceability): resubmitted → current, not red; all settled → done (clickable)
const resub = { mrStatus: "approved", approvedAt: "x", rejectedOpen: 0, linesInReview: 1, items: [{ review: { decision: "pending" }, rejectionLog: [{ event: "rejected" }, { event: "resubmitted" }] }, { review: { decision: "approved" } }] };
assert.deepEqual([mrPageStepsOf(resub).steps[2], mrPageStepsOf(resub).currentStep], [{ step: 3, label: "Rejected items (1)", status: "resubmitted" }, 3]);
const settled = { mrStatus: "approved", approvedAt: "x", rejectedOpen: 0, linesInReview: 0, items: [{ review: { decision: "approved" }, rejectionLog: [{ event: "rejected" }, { event: "resubmitted" }, { event: "approved" }] }] };
assert.deepEqual([mrPageStepsOf(settled).steps.length, mrPageStepsOf(settled).currentStep], [3, 4]);
assert.equal(mrReviewStepsOf({ mrStatus: "approved", approvedAt: "x", linesInReview: 1 }).currentStep, 3, "Review: resubmitted items are decided on step 3, the approved items stay reachable");
assert.equal(mrReviewStepsOf({ mrStatus: "approved", approvedAt: "x", items: [{ review: { decision: "hold" } }] }).currentStep, 3, "an item on hold keeps step 3 current");
// Inventory › Review: Fill Form → Review → Approved (Send for RFQ); a pending MR opens on Review
const rv = (mr) => mrReviewStepsOf(mr);
assert.deepEqual(rv({ mrStatus: "pending_approval" }).steps.map((x) => x.label), ["Fill Form", "Review", "Approved"]);
assert.equal(rv({ mrStatus: "pending_approval" }).currentStep, 2);
assert.equal(rv({ mrStatus: "under_review" }).currentStep, 2, "items on hold: still in review");
assert.equal(rv({ mrStatus: "approved", approvedAt: "x", awaitingRfqSend: true }).currentStep, 3, "approved, not sent: Send for RFQ");
assert.equal(rv({ mrStatus: "approved", approvedAt: "x", awaitingRfqSend: false }).currentStep, 4, "sent: every step done");
assert.equal(rv({ mrStatus: "approved", approvedAt: "x" }).currentStep, 4, "approved before the rule: counts as sent");
assert.equal(rv({ mrStatus: "fulfilled", approvedAt: "x", awaitingRfqSend: true }).currentStep, 4);
assert.deepEqual([rv({ mrStatus: "rejected" }).steps[2].label, rv({ mrStatus: "rejected" }).currentStep], ["Rejected", 3]);
assert.equal(rv({ mrStatus: "cancelled" }).currentStep, 0);
// Vendor RFQ page: Draft → Send → Responses → Compare → Sent for Quotation Review (review on, the default since
// 2026-10-25); with review off the last step is still "Sent for PO"
const rf = (rfq) => rfqPageStepsOf(rfq).currentStep;
assert.deepEqual(rfqPageStepsOf({ rfqStatus: "draft" }).steps.map((x) => x.label), ["Draft", "Send", "Responses", "Compare", "Sent for Quotation Review"]);
assert.deepEqual(rfqPageStepsOf({ rfqStatus: "draft" }, { reviewOn: false }).steps.map((x) => x.label), ["Draft", "Send", "Responses", "Compare", "Sent for PO"]);
assert.equal(rf({ rfqStatus: "all_received", quotationReview: { _id: "cs1", status: "pending_review" } }), 6, "handed to Quotation Review: every RFQ step done");
assert.equal(rf({ rfqStatus: "closed", quotationReview: { _id: "cs1", status: "selected" } }), 6);
assert.equal(rf({ rfqStatus: "draft" }), 2, "a draft opens on Send");
assert.equal(rf({ rfqStatus: "sent", suppliers: [{ quoteReceived: false }] }), 3);
assert.equal(rf({ rfqStatus: "partially_received", suppliers: [{ quoteReceived: true }, {}] }), 4, "Compare from the first quote");
assert.equal(rf({ rfqStatus: "partially_received", suppliers: [{ responseStatus: "declined" }] }), 3, "a decline is not a quote");
assert.equal(rf({ rfqStatus: "closed" }), 4);
assert.equal(rf({ rfqStatus: "po_generated" }), 6, "Sent for PO: every step done");
assert.equal(rf({ rfqStatus: "cancelled" }), 0);
const pageWord = (doc) => mrPageIndicator(doc)?.label;
assert.equal(pageWord({ mrStatus: "draft" }), "Draft");
// The requester's outcome in plain words (user decision 2026-10-26, was "Submitted for approval" for everything after
// the submit): Submitted for approval → Partly approved / Approved / Partly rejected → Fulfilled
assert.equal(pageWord({ mrStatus: "pending_approval" }), "Submitted for approval");
assert.equal(pageWord({ mrStatus: "under_review", items: [{ review: { decision: "hold" } }] }), "Submitted for approval", "every item on hold: not approved yet");
assert.equal(pageWord({ mrStatus: "approved", approvedAt: "x" }), "Approved");
assert.equal(pageWord({ mrStatus: "approved", approvedAt: "x", items: [{ review: { decision: "approved" } }, { review: { decision: "hold" } }] }), "Partly approved");
assert.equal(pageWord({ mrStatus: "approved", approvedAt: "x", linesInReview: 1 }), "Partly approved", "a resubmitted / sent-back item waits for the approver");
assert.equal(pageWord({ mrStatus: "partially_fulfilled", approvedAt: "2026-10-14" }), "Approved", "being issued: still Approved");
assert.equal(pageWord({ mrStatus: "fulfilled", approvedAt: "x" }), "Fulfilled");
assert.equal(pageWord({ mrStatus: "rejected" }), "Rejected");
assert.equal(pageWord({ mrStatus: "approved", approvedAt: "x", rejectedOpen: 1, items: [{ review: { decision: "rejected" } }] }), "Partly rejected");
assert.equal(pageWord({ mrStatus: "approved", approvedAt: "x", rejectedOpen: 0, items: [{ review: { decision: "rejected", rejectionAccepted: true } }] }), "Approved");
assert.equal(pageWord({ mrStatus: "cancelled" }), "Cancelled");
assert.equal(pageWord({ mrStatus: "closed", approvedAt: "x" }), "Closed");
assert.equal(mrPageIndicator({ mrStatus: "approved" }, { dirty: true }).label, "Not saved");

// ---------------------------------------------------------------- who / when
assert.equal(personName({ name: "Aryan" }), "Aryan");
assert.equal(personName({ firstName: "A", lastName: "P" }), "A P");
assert.equal(personName("64b7f0c2a1b2c3d4e5f60718"), "", "a bare id is not a name");
assert.equal(personName(null), "");
const mr = { createdAt: "2026-10-12", createdBy: { name: "Aryan" }, submittedAt: "2026-10-13", requestedBy: { name: "Ravi" }, reviewStartedAt: "2026-10-13T12:00", reviewedBy: { name: "Store" }, approvedAt: "2026-10-14", approvedBy: { name: "Meera" } };
assert.deepEqual(stepMetaOf("mr", mr, 1), { at: "2026-10-12", by: "Aryan" });
assert.deepEqual(stepMetaOf("mr", mr, 2), { at: "2026-10-13", by: "Ravi" });
assert.deepEqual(stepMetaOf("mr", mr, 3), { at: "2026-10-14", by: "Meera" });
assert.deepEqual(stepMetaOf("mr", { rejectedAt: "2026-10-15", rejectedBy: { name: "Meera" } }, 3), { at: "2026-10-15", by: "Meera" });
assert.deepEqual(stepMetaOf("grn", null, 1), { at: null, by: "" });
assert.deepEqual(stepMetaOf("nope", mr, 1), { at: null, by: "" });
const rfq = { suppliers: [{ sentAt: "2026-10-05T10:00:00Z", respondedAt: "2026-10-07T00:00:00Z" }, { sentAt: "2026-10-04T10:00:00Z", respondedAt: "2026-10-08T00:00:00Z" }] };
assert.equal(new Date(stepMetaOf("rfq", rfq, 2).at).toISOString(), "2026-10-04T10:00:00.000Z", "RFQ sent = first send");
assert.equal(new Date(stepMetaOf("rfq", rfq, 3).at).toISOString(), "2026-10-08T00:00:00.000Z", "responses = last answer");
assert.equal(stepMetaOf("issue", { returns: [{ returnDate: "2026-10-01" }, { returnDate: "2026-10-09", returnedBy: { name: "Store" } }] }, 3).by, "Store");

// ---------------------------------------------------------------- reached step of a cancelled document
assert.equal(reachedStepOf("po", { createdAt: "x", submittedAt: "x", approvedAt: "x" }), 3);
assert.equal(reachedStepOf("po", { createdAt: "x" }), 1);
assert.equal(reachedStepOf("grn", { createdAt: "x" }), 2, "a GRN is only cancelled after the draft");
assert.equal(reachedStepOf("grn", { createdAt: "x", qualityCheckDate: "x", postedAt: "x" }), 4);
assert.equal(reachedStepOf("mr", { createdAt: "x", submittedAt: "x", approvedAt: "x" }), 3);
assert.equal(reachedStepOf("debitNote", { createdAt: "x", sentToVendorAt: "x" }), 2);
assert.equal(reachedStepOf("purchaseReturn", { createdAt: "x", decision: { at: "x" } }), 3);
assert.equal(reachedStepOf("rfq", null), 1);

// ---------------------------------------------------------------- GRN document page: Create GRN → Sent to QC (2026-10-25)
assert.deepEqual(grnPageStepsOf({ grnStatus: "draft" }).steps.map((x) => x.label), ["Create GRN", "Sent to QC"]);
assert.equal(grnPageStepsOf(null).currentStep, 1);
for (const s of ["pending_qc", "qc_passed", "qc_failed"]) assert.equal(grnPageStepsOf({ grnStatus: s }).currentStep, 2, `${s}: in Quality Check`);
assert.equal(grnPageStepsOf({ grnStatus: "posted" }).currentStep, 3, "posted: both steps done");
assert.equal(grnPageStepsOf({ grnStatus: "qc_failed", postedToInventory: true }).currentStep, 3);
assert.deepEqual(grnPageStepsOf({ grnStatus: "cancelled", createdAt: "x", qualityCheckDate: "x", postedAt: "x" }), { steps: grnPageStepsOf(null).steps, currentStep: 0, maxStep: 2, reachedStep: 2 });
assert.deepEqual(DEFAULT_STEPS.grn.map((x) => x.label), ["Create GRN", "QC Inspection", "QC Result", "Stock Updated"], "the GRN form keeps its steps");

// ---------------------------------------------------------------- unsaved changes
const loaded = { remarks: "", qty: 5, items: [{ id: "a", qty: 2 }], date: "2026-10-16" };
assert.equal(hasUnsavedChanges(loaded, null), false, "nothing loaded yet");
assert.equal(hasUnsavedChanges({ ...loaded }, loaded), false, "same values");
assert.equal(hasUnsavedChanges({ ...loaded, qty: "5" }, loaded), false, "typed number text = number");
assert.equal(hasUnsavedChanges({ ...loaded, remarks: undefined }, loaded), false, "blank = missing");
assert.equal(hasUnsavedChanges({ date: "2026-10-16", items: [{ qty: 2, id: "a" }], qty: 5 }, loaded), false, "key order ignored");
assert.equal(hasUnsavedChanges({ ...loaded, remarks: "x" }, loaded), true);
assert.equal(hasUnsavedChanges({ ...loaded, items: [{ id: "a", qty: 3 }] }, loaded), true);
assert.equal(hasUnsavedChanges({ ...loaded, items: [] }, loaded), true, "row removed");
assert.equal(hasUnsavedChanges({ ...loaded, other: "x" }, loaded, (f) => ({ remarks: f.remarks })), false, "pick: only the relevant fields");
assert.equal(stableStringify({ b: 1, a: [null, 2] }), '{"a":["","2"],"b":"1"}');
// the snapshot is detached: a row changed in place does not change it
const snap = snapshotOf(loaded);
const form = { ...loaded, items: loaded.items };
form.items[0].qty = 9;
assert.equal(snap.items[0].qty, 2);
assert.equal(hasUnsavedChanges(form, snap), true, "in-place row edit is seen");
assert.equal(snapshotOf(null), null);

console.log("steps smoke: all assertions passed");
