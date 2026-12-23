// Node smoke test (npm run test:timeline) for the timeline's words (shared/doc/timelineWords.js)
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { pastTense, humanize, valueText, changePhrases, joinPhrases, stepWords, entryWords } = await import(`${SRC}/shared/doc/timelineWords.js`);

// Verbs from the lifecycle's labels
assert.deepEqual(["Submit", "Approve", "Send", "Reopen", "Cancel", "Stop", "Hold", "Verify"].map(pastTense), ["submitted", "approved", "sent", "reopened", "cancelled", "stopped", "held", "verified"]);
assert.equal(stepWords({ kind: "transition", actionLabel: "Send for RFQ" }), "sent this for RFQ");
assert.equal(stepWords({ kind: "transition", actionLabel: "Submit" }), "submitted this");
assert.equal(stepWords({ kind: "transition", actionLabel: "Receive all" }), "received all");
assert.equal(stepWords({ kind: "transition", actionLabel: "Put on hold" }), "put this on hold");
// A step named by its status (a Subcontracting Order following its goods), old rows and new: never "partiallied received"
assert.equal(stepWords({ kind: "transition", actionLabel: "partially received", changes: [{ field: "status", from: "open", to: "partially_received" }] }), "moved this to Partially received");
assert.equal(stepWords({ kind: "transition", actionLabel: "completed", changes: [{ field: "status", from: "partially_received", to: "completed" }] }), "moved this to Completed");
assert.equal(stepWords({ kind: "transition", actionLabel: "move to material transferred", changes: [{ field: "status", from: "open", to: "material_transferred" }] }), "moved this to material transferred");
// An older row (no action kept): its status change
assert.equal(stepWords({ kind: "transition", changes: [{ field: "status", from: "draft", to: "pending_approval" }] }), "moved this from Draft to Pending approval");

// Field names and values
assert.equal(humanize("deliveryDate"), "Delivery date");
assert.equal(humanize("freight_charges"), "Freight charges");
assert.equal(valueText(1200000), "12,00,000");
assert.equal(valueText("2026-11-16"), "16 Nov 2026");
assert.equal(valueText(null), "empty");
assert.equal(valueText("6a6eedf0-0557-c00a-faa4-2a5500000000"), null);
assert.equal(valueText([1, 2]), null);

// A save: header fields in one phrase, each line change in its own
const phrases = changePhrases([
  { field: "rate", label: "Rate", from: 14, to: 14.5 },
  { field: "deliveryDate", from: "2026-11-20", to: "2026-11-25" },
  { field: "remarks", from: null, to: "urgent" },
  { field: "lines", label: "Items", table: "Items", row: "line 3: Gum tape", op: "added", from: null, to: "Quantity 20" },
  { field: "lines.quantity", label: "Quantity", table: "Items", row: "line 1: Kraft", op: "changed", from: 1000, to: 1200 },
  { field: "status", from: "draft", to: "draft" },
]);
assert.deepEqual(phrases, [
  "changed Rate from 14 to 14.5", "Delivery date from 20 Nov 2026 to 25 Nov 2026", "Remarks to urgent",
  "added line 3: Gum tape (Quantity 20) to Items", "changed Quantity of line 1: Kraft from 1,000 to 1,200",
]);
assert.equal(joinPhrases(phrases.slice(0, 2)), "changed Rate from 14 to 14.5 and Delivery date from 20 Nov 2026 to 25 Nov 2026");
assert.equal(joinPhrases(phrases), "changed Rate from 14 to 14.5, Delivery date from 20 Nov 2026 to 25 Nov 2026, Remarks to urgent and 2 more");
// An id can't be said: the field is named only
assert.deepEqual(changePhrases([{ field: "supplierId", from: "6a6eedf0-0557-c00a-faa4-2a5500000000", to: "7b6eedf0-0557-c00a-faa4-2a5500000000" }]), ["changed Supplier id"]);

// Whole entries
assert.deepEqual(entryWords({ kind: "created", link: { label: "MR-2026-0012" } }), { text: "created this from", link: { label: "MR-2026-0012" } });
assert.equal(entryWords({ kind: "cancel", changes: [] }).text, "cancelled this");
assert.equal(entryWords({ kind: "event", text: "entered 300 Pcs good (entry 1)" }).text, "entered 300 Pcs good (entry 1)");
assert.equal(entryWords({ kind: "print" }).text, "printed this");
assert.equal(entryWords({ kind: "email", text: "PO-2026-0004", reason: "a@b.in", state: "failed" }).text, 'emailed "PO-2026-0004" to a@b.in (not sent)');
assert.equal(entryWords({ kind: "update", changes: [] }).text, "edited this");
assert.equal(entryWords({ kind: "update", changes: [{ field: "a", from: 1, to: 2 }, { field: "b", from: 1, to: 2 }, { field: "c", from: 1, to: 2 }, { field: "d", from: 1, to: 2 }] }).more, 1);

console.log("timeline smoke: all assertions passed");
