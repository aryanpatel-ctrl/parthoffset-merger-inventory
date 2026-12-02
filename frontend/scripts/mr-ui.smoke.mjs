// Node smoke test (npm run test:mr-ui) for the MR pilot's pure parts: status registry, MR notice line, formatting
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { getIndicator, statusOptions, indicatorForStatus, urgencyOf, NOT_SAVED } = await import(`${SRC}/shared/doc/statusRegistry.js`);
const { mrNotice, mrFlags, itemSpecOf, isAwaitingReview, jobCardNoOf, sobNumbersOf, getSobNumbers, mrItemsAsAsked } = await import(`${SRC}/modules/inventory/utils/materialRequisition.js`);
const { formatNumber, formatQty, formatDate, timeAgo, plural, withoutFullStop } = await import(`${SRC}/shared/doc/format.js`);

// ---------------------------------------------------------------- status registry (doc §6.1)
const ind = (doc, opts) => getIndicator("mr", doc, opts);
assert.deepEqual([ind({ mrStatus: "draft" }).label, ind({ mrStatus: "draft" }).color], ["Draft", "gray"]);
assert.deepEqual([ind({ mrStatus: "pending_approval" }).label, ind({ mrStatus: "pending_approval" }).color], ["Pending Approval", "orange"]);
assert.deepEqual([ind({ mrStatus: "under_review" }).label, ind({ mrStatus: "under_review" }).color], ["In Review", "orange"]);
// ERPNext's Material Request words, kept by the server (statusWord, report 2026-12-01 item 19); without one, its status
assert.deepEqual([ind({ mrStatus: "partially_fulfilled" }).label, ind({ mrStatus: "partially_fulfilled" }).color], ["Partially Issued", "yellow"]);
assert.deepEqual(ind({ mrStatus: "partially_fulfilled" }).filter, { field: "mrStatus", value: "partially_fulfilled" });
for (const [word, color] of [["Pending", "orange"], ["Partially Ordered", "yellow"], ["Ordered", "blue"], ["Partially Received", "yellow"], ["Received", "green"],
  ["Partially Issued", "yellow"], ["Issued", "green"], ["Stopped", "gray"], ["Cancelled", "red"], ["Sent Back", "red"], ["In Review", "orange"], ["Pending Approval", "orange"], ["Rejected", "red"], ["Draft", "gray"]]) {
  assert.deepEqual([ind({ mrStatus: "approved", statusWord: word }).label, ind({ mrStatus: "approved", statusWord: word }).color], [word, color], word);
}
assert.equal(ind({ mrStatus: "approved", statusWord: "partially ordered" }).label, "Partially Ordered", "any case");
assert.deepEqual(ind({ mrStatus: "approved", statusWord: "Ordered" }).filter, { field: "mrStatus", value: "approved" });
assert.equal(ind({ mrStatus: "approved", items: [{ review: { decision: "hold" } }] }).label, "Approved", "no longer worked out in the browser");
assert.deepEqual([ind({ mrStatus: "approved" }).label, ind({ mrStatus: "approved" }).color], ["Approved", "blue"]);
assert.deepEqual([ind({ mrStatus: "fulfilled" }).label, ind({ mrStatus: "fulfilled" }).color], ["Fulfilled", "green"]);
assert.deepEqual([ind({ mrStatus: "rejected" }).label, ind({ mrStatus: "rejected" }).color], ["Rejected", "red"]);
assert.deepEqual([ind({ mrStatus: "cancelled" }).label, ind({ mrStatus: "cancelled" }).color], ["Cancelled", "red"]);
assert.equal(ind({ mrStatus: "approved" }, { dirty: true }).label, NOT_SAVED.label, "dirty overrides");
assert.equal(ind(null, { isNew: true }).color, "orange", "new = Not saved");
assert.equal(ind(null), null);
assert.equal(ind({ mrStatus: "weird_state" }).label, "Weird state", "unknown -> sentence case, gray");
// The MR's words are ERPNext's own (owner 2026-12-01: Pending Approval, Partially Issued …): never ALL CAPS
for (const o of statusOptions("mr")) {
  assert.ok(o.label !== o.label.toUpperCase(), `not upper: ${o.label}`);
}
assert.equal(statusOptions("mr").length, 10);
// every doctype's registry: sentence case, unique labels per colour meaning, counts match the backend enums
for (const [type, count] of [["po", 10], ["rfq", 7], ["grn", 6], ["issue", 5], ["adjustment", 6], ["purchaseReturn", 11], ["debitNote", 7], ["stockTransfer", 3]]) {
  const options = statusOptions(type);
  assert.equal(options.length, count, `${type} states`);
  for (const o of options) {
    assert.ok(o.label !== o.label.toUpperCase(), `${type} not upper: ${o.label}`);
    assert.ok(!/\s[A-Z](?![A-Z])/.test(o.label.replace(/\b(PO|QC|GRN|RFQ)\b/g, "")), `${type} sentence case: ${o.label}`);
  }
}
assert.equal(indicatorForStatus("adjustment", "posted").color, "green");
// GRN: qc_passed is set whenever anything was accepted (also with some rejected): "QC done", not "QC passed"
assert.equal(indicatorForStatus("grn", "qc_passed").label, "QC done");
assert.equal(indicatorForStatus("issue", "partially_returned").label, "Partly returned");
// Stock transfer: submitted = the stock moved ("Posted")
assert.deepEqual([indicatorForStatus("stockTransfer", "submitted").label, indicatorForStatus("stockTransfer", "submitted").color], ["Posted", "green"]);
assert.equal(indicatorForStatus("purchaseReturn", "replacement_pending").label, "Replacement expected");
assert.equal(indicatorForStatus("debitNote", "partially_settled").color, "yellow");
assert.equal(indicatorForStatus("rfq", "po_generated").label, "Sent for PO");
assert.equal(indicatorForStatus("po", "partially_received").color, "yellow");
assert.equal(urgencyOf("critical").color, "red");
assert.equal(urgencyOf("normal").color, null);
assert.equal(urgencyOf(undefined).label, "Normal");

// ---------------------------------------------------------------- helpers
assert.equal(isAwaitingReview({ mrStatus: "partially_fulfilled" }), true, "the review queue's own rule (not the status pill)");
assert.equal(isAwaitingReview({ mrStatus: "partially_fulfilled", approvedAt: "x" }), false);
const jcMr = { jobCard: { _id: "j1", jobCardNo: { jobCardNo: "JC-0451", artWorkDetails: [{ sobNo: "SOB-1" }, { sobNo: "SOB-2" }, { sobNo: "SOB-1" }] } } };
assert.equal(jobCardNoOf(jcMr), "JC-0451");
assert.equal(sobNumbersOf(jcMr), "SOB-1, SOB-2");
assert.equal(getSobNumbers({}), "-");
assert.equal(itemSpecOf({ itemType: "paper", itemName: "Art card", gsm: 300, length: "23", width: "36", paperType: "Maplitho" }), "300 GSM · 23×36 in (58.42×91.44 cm) · Maplitho"); // size in inches, with cm
assert.equal(itemSpecOf({ itemType: "films", filmType: "Gloss", width: "300" }), "Gloss · 300 mm");
assert.equal(itemSpecOf({ itemType: "other", description: "Blue" }), "Blue");

// ---------------------------------------------------------------- notice line (doc §6.4)
const item = (over) => ({ quantity: 100, issuedQty: 0, need: 0, toRfq: 0, rfqQty: 0, onOrder: 0, receivedQty: 0, ...over });
const plan = (items, summary = {}, rfqs = []) => ({ items, rfqs, summary: { isAdvancePurchase: false, hasJobCard: true, itemsToRfq: items.filter((i) => i.toRfq > 0).length, ...summary } });
const advPlan = (items, rfqs) => plan(items, { isAdvancePurchase: true, hasJobCard: false }, rfqs);
const text = (...a) => mrNotice(...a)?.text ?? null;
const color = (...a) => mrNotice(...a)?.color ?? null;

// 1 cancelled
const cancelled = { mrStatus: "cancelled", cancelledBy: { name: "Asha" }, cancelledAt: "2026-10-16T10:00:00Z", cancelReason: "Job dropped." };
assert.equal(text(cancelled, null), "Cancelled by Asha on 16 Oct 2026: Job dropped.");
assert.equal(color(cancelled, null), "red");
assert.equal(text({ ...cancelled, cancelReason: "" }, null), "Cancelled by Asha on 16 Oct 2026.");
assert.equal(text({ mrStatus: "cancelled", remarks: "Cancelled: Old reason", updatedAt: "2026-10-01T10:00:00Z" }, null), "Cancelled on 01 Oct 2026: Old reason.", "legacy reason from remarks");
// 2 rejected
assert.equal(text({ mrStatus: "rejected", rejectedBy: { name: "Ravi" }, rejectionReason: "Wrong GSM" }, null), "Rejected by Ravi: Wrong GSM. Change the items and submit again.");
assert.equal(color({ mrStatus: "rejected" }, null), "red");
// 3 draft Job Card MR, editable (rejected wins over it)
assert.equal(text({ mrStatus: "draft", ...jcMr }, null, { editable: true }), "Items come from Job Card JC-0451 and can't be changed here.");
assert.equal(text({ mrStatus: "draft", ...jcMr }, null, { editable: false }), null, "read-only draft: no notice");
assert.equal(text({ mrStatus: "draft" }, plan([item()]), { editable: true }), null, "advance draft: none");
assert.equal(text(null, null, { jobCardNo: "JC-9" }), "Items come from Job Card JC-9 and can't be changed here.");
assert.equal(text(null, null), null);
// 4-6 pending
const pending = { mrStatus: "pending_approval", ...jcMr };
assert.equal(text(pending, plan([item(), item()])), "Everything requested is in stock.");
assert.equal(color(pending, plan([item()])), "green");
assert.equal(text(pending, plan([item({ need: 5 }), item(), item(), item()])), "1 of 4 items is short in stock. Approving sends the shortfall to purchase.");
assert.equal(text(pending, plan([item({ need: 5 }), item({ need: 1 }), item()])), "2 of 3 items are short in stock. Approving sends the shortfall to purchase.");
assert.equal(text(pending, plan([item({ need: 5 })])), "1 of 1 item is short in stock. Approving sends the shortfall to purchase.");
assert.equal(color(pending, plan([item({ need: 5 })])), "orange");
assert.equal(text({ mrStatus: "under_review" }, advPlan([item({ need: 100 })])), "Advance purchase: the full quantity will be bought.");
assert.ok(!/short/.test(text({ mrStatus: "pending_approval" }, advPlan([item({ need: 100 })]))), "never 'short' for advance purchase");
assert.equal(text(pending, null), null, "plan still loading");
// 7-9 approved advance purchase
const approvedAdv = { mrStatus: "approved", approvedAt: "2026-10-10" };
assert.equal(text(approvedAdv, advPlan([item({ need: 100, toRfq: 100 }), item({ need: 100 })])), "1 of 2 items is not in an RFQ yet.");
assert.equal(text(approvedAdv, advPlan([item({ need: 100, onOrder: 100 })])), "All items are in an RFQ or on order.");
const n8 = mrNotice(approvedAdv, advPlan([item({ need: 100, rfqQty: 100 })], [{ _id: "r1", rfqNumber: "VRFQ-0004" }]));
assert.equal(n8.text, "All items are in VRFQ-0004 or on order.");
assert.deepEqual(n8.segments[1], { label: "VRFQ-0004", to: "/admin/inventory/vendor-rfq/r1" });
assert.equal(mrNotice(approvedAdv, advPlan([item({ need: 1 })], [{ _id: "a", rfqNumber: "A" }, { _id: "b", rfqNumber: "B" }, { _id: "c", rfqNumber: "C" }])).text, "All items are in A, B and C or on order.");
assert.equal(text(approvedAdv, advPlan([item({ need: 100, onOrder: 100, receivedQty: 100 })])), "All items have been received into stock.");
assert.equal(color(approvedAdv, advPlan([item({ need: 100, onOrder: 100, receivedQty: 100 })])), "green");
assert.equal(text(approvedAdv, advPlan([item({ need: 100, onOrder: 100, receivedQty: 40 })])), "40 of 100 received into stock; 60 still to come on order.", "part received");
// After a debit note 30 of the 100 moved to a re-order MR: 70 received is all this MR still had to receive
assert.equal(text(approvedAdv, advPlan([item({ need: 70, onOrder: 70, receivedQty: 70, replacedQty: 30 })])), "All items have been received into stock. 30 moved to a re-order MR after a debit note.", "received after a debit note");
assert.equal(text(approvedAdv, advPlan([item({ need: 70, onOrder: 70, receivedQty: 40, replacedQty: 30 })])), "40 of 70 received into stock; 30 still to come on order. 30 moved to a re-order MR after a debit note.", "part received after a debit note");
// 10-12 approved Job Card MR
const approvedJc = { mrStatus: "approved", approvedAt: "2026-10-10", ...jcMr };
assert.equal(text(approvedJc, plan([item({ need: 10, toRfq: 10 }), item(), item()])), "1 of 3 items is short and not in an RFQ yet.");
assert.equal(text(approvedJc, plan([item(), item()])), "Everything is in stock and ready to issue.");
assert.equal(text({ ...approvedJc, mrStatus: "partially_fulfilled" }, plan([item({ issuedQty: 40 }), item()])), "The rest is in stock and ready to issue.");
assert.equal(text(approvedJc, plan([item({ need: 10, rfqQty: 10 })])), "The short items are in an RFQ or on order. Issue them once they arrive.");
assert.equal(mrFlags(approvedJc, plan([item({ need: 10, rfqQty: 10 })])).isWaitingPurchase, true);
assert.equal(mrFlags(approvedJc, plan([item()])).isReadyForIssue, true);
assert.equal(mrFlags(approvedAdv, advPlan([item({ need: 100 })])).isReadyForIssue, false, "advance purchase is never issued from the MR");
// none
assert.equal(text({ mrStatus: "fulfilled", approvedAt: "x", ...jcMr }, plan([item({ issuedQty: 100 })])), null);
// every notice is one sentence and never mentions the status alone
for (const t of [text(pending, plan([item()])), text(approvedJc, plan([item()]))]) assert.ok(/\.$/.test(t) && t.split(". ").length <= 2);

// ---------------------------------------------------------------- formatting
assert.equal(formatNumber(1200000), "12,00,000");
assert.equal(formatNumber(1.5), "1.5");
assert.equal(formatNumber("1.000"), "1");
assert.equal(formatNumber(""), "");
assert.equal(formatQty(1200, "Sheets"), "1,200 Sheets");
assert.equal(formatDate("2026-10-16"), "16 Oct 2026");
assert.equal(plural(1, "item"), "1 item");
assert.equal(plural(3, "item"), "3 items");
assert.equal(plural(0, "item"), "0 items");
assert.equal(withoutFullStop("Done. "), "Done");
const now = Date.parse("2026-10-16T12:00:00Z");
assert.equal(timeAgo("2026-10-16T11:59:30Z", { now }), "just now");
assert.equal(timeAgo("2026-10-16T11:55:00Z", { now }), "5 minutes ago");
assert.equal(timeAgo("2026-10-15T11:00:00Z", { now }), "yesterday");
assert.equal(timeAgo("2026-10-13T12:00:00Z", { now }), "3 days ago");
assert.equal(timeAgo("2026-10-02T12:00:00Z", { now }), "2 weeks ago");
assert.equal(timeAgo("2026-10-13T12:00:00Z", { now, mini: true }), "3 d");

// ---------------------------------------------------------------- "Received" for a complete advance purchase (the server says so)
assert.equal(ind({ mrStatus: "fulfilled", statusWord: "Received", items: [{ issuedQty: 0 }] }).label, "Received");
assert.equal(ind({ mrStatus: "fulfilled", items: [{ issuedQty: 0 }] }).label, "Fulfilled");
assert.equal(ind({ mrStatus: "fulfilled", jobCard: "jc1", items: [{ issuedQty: 5 }] }).label, "Fulfilled");

// ---------------------------------------------------------------- late delivery against "Required by"
const { poLateNote, mrLateNote, withLateNote } = await import(`${SRC}/modules/inventory/utils/lateDelivery.js`);
const latePo = { poStatus: "acknowledged", expectedDeliveryDate: "2026-10-27T00:00:00Z", confirmedDeliveryDate: "2026-10-30T00:00:00Z", materialRequisition: { requisitionNo: "MR-1", requiredDate: "2026-10-28T00:00:00Z" } };
assert.equal(poLateNote(latePo), `Delivers ${formatDate("2026-10-30T00:00:00Z")}, 2 days after MR-1 needs it (${formatDate("2026-10-28T00:00:00Z")}).`);
assert.equal(poLateNote({ ...latePo, confirmedDeliveryDate: "2026-10-28T00:00:00Z" }), "", "on the day it is needed is not late");
assert.equal(poLateNote({ ...latePo, poStatus: "received" }), "", "a received PO is not late any more");
assert.equal(mrLateNote({ requiredDate: "2026-10-28T00:00:00Z" }, { summary: { latePos: [{ poNumber: "PO-9", date: "2026-10-29T00:00:00Z", daysLate: 1 }] } }), `PO-9 arrives ${formatDate("2026-10-29T00:00:00Z")}, 1 day after Required by (${formatDate("2026-10-28T00:00:00Z")}).`);
assert.deepEqual(withLateNote({ color: "green", text: "Confirmed." }, "Late."), { color: "orange", text: "Confirmed. Late." });
assert.deepEqual(withLateNote({ color: "blue", text: "x", segments: ["x"] }, "y").segments, ["x", " y"]);
assert.deepEqual(withLateNote({ color: "red", text: "Stop." }, "Late."), { color: "red", text: "Stop. Late." });

// The MR page shows the lines as asked: a substitute (here 5,000 of 350 GSM taken from 20,000 of 340 GSM) folds back
const asked = mrItemsAsAsked([
  { _id: "p340", itemName: "SBS Board - 340 GSM", quantity: 15000 },
  { _id: "cyan", itemName: "Process Cyan", quantity: 1 },
  { _id: "p350", itemName: "SBS Board - 350 GSM 20×29", quantity: 5000, substituteOf: "p340" },
]);
assert.deepEqual(asked.map((l) => [l.itemName, l.quantity]), [["SBS Board - 340 GSM", 20000], ["Process Cyan", 1]]);
const plain = [{ _id: "a", quantity: 3 }];
assert.equal(mrItemsAsAsked(plain), plain, "nothing substituted: the same list");
assert.deepEqual(mrItemsAsAsked(null), []);
// A substitute of a substitute: 100 asked = 60 + 30 (B) + 10 (C, taken from B)
assert.deepEqual(mrItemsAsAsked([
  { _id: "A", quantity: 60 }, { _id: "B", quantity: 30, substituteOf: "A" }, { _id: "C", quantity: 10, substituteOf: "B" },
]).map((l) => [l._id, l.quantity]), [["A", 100]]);
// A line fully taken by its substitute (quantity 0) shows its full asked quantity again
assert.deepEqual(mrItemsAsAsked([{ _id: "x", quantity: 0 }, { _id: "y", quantity: 7, substituteOf: { _id: "x" } }]).map((l) => l.quantity), [7]);

console.log("MR UI smoke test: OK");
