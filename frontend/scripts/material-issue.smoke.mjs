// Node smoke test (node scripts/material-issue.smoke.mjs) for the Material Issue line figures
// (src/modules/inventory/utils/materialIssue.js, B8)
import assert from "node:assert/strict";
const m = await import(new URL("../src/modules/inventory/utils/materialIssue.js", import.meta.url).href);

assert.equal(m.remainingOf({ quantity: 10, issuedQty: 2 }), 8);
assert.equal(m.remainingOf({ quantity: 10, replacedQty: 3, issuedQty: 2 }), 5, "re-ordered quantity is not issued here");
assert.equal(m.remainingOf({ quantity: 2, replacedQty: 1, issuedQty: 2 }), 0, "never below zero");
assert.equal(m.remainingOf({}), 0);
assert.equal(m.stockHint(2, { unit: "Ream", stockUom: "Sheets", conversionFactor: 500 }), "= 1,000 Sheets");
assert.equal(m.stockHint(2, { unit: "Kg", stockUom: "kg", conversionFactor: 1 }), "", "same unit: no hint");
assert.equal(m.stockHint(0, { unit: "Ream", stockUom: "Sheets", conversionFactor: 500 }), "");
assert.equal(m.stockHint(2, { unit: "Ream" }), "");

console.log("material-issue smoke: all assertions passed");
