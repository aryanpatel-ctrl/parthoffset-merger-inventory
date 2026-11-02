// Node smoke test (npm run test:job-card-status): what the Job Card form still does about its status after a save
// (reported 2026-11-02: completing a card said "This Job Card is already complete")
import assert from "node:assert/strict";
const SRC = new URL("../src", import.meta.url).href;
const { statusActionAfterSave: act } = await import(`${SRC}/modules/process_approval/utils/jobCardStatusAction.js`);

const store = { canVerifyStock: true };

// A new card: the server saves it pending, the form then runs the action
assert.equal(act({ before: "pending", after: "complete", savedStatus: "pending" }), "complete");
assert.equal(act({ before: "pending", after: "stock_available", savedStatus: "pending", ...store }), "verify");

// An edit to Complete: both servers complete within the save; never a second Complete (the reported error)
assert.equal(act({ before: "pending", after: "complete", savedStatus: "complete" }), null);
assert.equal(act({ before: "stock_available", after: "complete", savedStatus: "complete" }), null);
// A save that did not complete (an older server): the form completes it
assert.equal(act({ before: "pending", after: "complete", savedStatus: "pending" }), "complete");

// An edit to a stock status: the current app's server applies it within the save, the platform does not
assert.equal(act({ before: "pending", after: "stock_shortfall", savedStatus: "stock_shortfall", ...store }), null);
assert.equal(act({ before: "pending", after: "stock_shortfall", savedStatus: "pending", ...store }), "verify");
// Without the verify-stock right the form never verifies
assert.equal(act({ before: "pending", after: "stock_shortfall", savedStatus: "pending", canVerifyStock: false }), null);

// Only the shortfall rows or the remarks changed (same status): the save does not keep them, Verify Stock does
assert.equal(act({ before: "stock_shortfall", after: "stock_shortfall", savedStatus: "stock_shortfall", stockDetailsChanged: true, ...store }), "verify");
assert.equal(act({ before: "stock_shortfall", after: "stock_shortfall", savedStatus: "stock_shortfall", stockDetailsChanged: true, canVerifyStock: false }), null);
// Nothing changed: nothing to do
assert.equal(act({ before: "stock_available", after: "stock_available", savedStatus: "stock_available", ...store }), null);
assert.equal(act({ before: "complete", after: "complete", savedStatus: "complete" }), null);
assert.equal(act({ before: "pending", after: "pending", savedStatus: "pending" }), null);

// Back to pending after stock verification: refused
assert.throws(() => act({ before: "stock_available", after: "pending", savedStatus: "stock_available" }), /cannot change from "stock_available" back to "pending"/);

console.log("job card status after save: all checks passed");
