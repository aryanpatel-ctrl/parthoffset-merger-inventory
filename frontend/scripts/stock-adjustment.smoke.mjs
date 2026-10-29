// Node smoke test (node scripts/stock-adjustment.smoke.mjs) for the Stock Adjustment line maths
// (src/modules/inventory/utils/stockAdjustment.js, B5): the sign follows the type, a correction keeps each line's.
import assert from "node:assert/strict";
const a = await import(new URL("../src/modules/inventory/utils/stockAdjustment.js", import.meta.url).href);

// ---------------------------------------------------------------- sign rules
assert.equal(a.signRuleOf("increase"), "plus");
assert.equal(a.signRuleOf("opening"), "plus");
assert.equal(a.signRuleOf("decrease"), "minus");
assert.equal(a.signRuleOf("write_off"), "minus");
assert.equal(a.signRuleOf("correction"), "line");
assert.equal(a.signRuleOf("audit"), "line");
assert.equal(a.signedQty("increase", -3), 3);
assert.equal(a.signedQty("decrease", 3), -3);
assert.equal(a.signedQty("write_off", -3), -3);
assert.equal(a.signedQty("correction", -3), -3);
assert.equal(a.signedQty("correction", 3), 3);
assert.equal(a.signedQty("correction", ""), 0);

// ---------------------------------------------------------------- typing
assert.equal(a.applyTyped("correction", "add", "3"), 3);
assert.equal(a.applyTyped("correction", "remove", "3"), -3);
assert.equal(a.applyTyped("correction", "add", "-3"), -3, "a typed minus removes");
assert.equal(a.applyTyped("correction", "remove", "+3"), 3, "a typed plus adds");
assert.equal(a.applyTyped("decrease", "add", "3"), -3, "decrease is always minus");
assert.equal(a.applyTyped("increase", "remove", "-3"), 3, "increase is always plus");

// ---------------------------------------------------------------- previews
const row = { stock: "s1", currentQuantity: 10, rate: 5, adjustmentQuantity: 0, direction: "add" };
assert.deepEqual(
  (({ adjustmentQuantity, direction, newQuantity, value }) => ({ adjustmentQuantity, direction, newQuantity, value }))(a.withQty(row, -3)),
  { adjustmentQuantity: -3, direction: "remove", newQuantity: 7, value: 15 }
);
assert.equal(a.withQty({ ...row, direction: "remove" }, 0).direction, "remove", "Remove survives clearing the amount");
assert.equal(a.newQtyOf(0.1, 0.2), 0.3);

// ---------------------------------------------------------------- an audit correction (mixed signs) round-trips unchanged
const audit = [
  { stock: "a", itemName: "Ink", currentQuantity: 10, rate: 2, adjustmentQuantity: -4, direction: a.directionOf(-4) },
  { stock: "b", itemName: "Paper", currentQuantity: 100, rate: 1, adjustmentQuantity: 6, direction: a.directionOf(6) },
];
const payload = a.payloadItems("correction", audit);
assert.deepEqual(payload.map((l) => l.adjustmentQty), [-4, 6], "Edit + save keeps each stored sign");
assert.deepEqual(payload.map((l) => l.newQty), [6, 106]);
assert.deepEqual(payload.map((l) => l.value), [8, 6]);
assert.equal(payload[0].inventoryStock, "a");

// ---------------------------------------------------------------- changing the type
assert.deepEqual(a.retype(audit, "increase").map((l) => [l.adjustmentQuantity, l.direction, l.newQuantity]), [[4, "add", 14], [6, "add", 106]]);
assert.deepEqual(a.retype(audit, "decrease").map((l) => [l.adjustmentQuantity, l.direction, l.newQuantity]), [[-4, "remove", 6], [-6, "remove", 94]]);
assert.deepEqual(a.retype(a.retype(audit, "decrease"), "correction").map((l) => l.adjustmentQuantity), [-4, -6], "a correction keeps the signs it is given");
assert.deepEqual(a.payloadItems("decrease", [{ ...audit[1] }]).map((l) => l.adjustmentQty), [-6]);

// ---------------------------------------------------------------- checks and labels
assert.deepEqual(a.belowZero("correction", [{ itemName: "x", currentQuantity: 2, adjustmentQuantity: -3 }]).map((l) => l.itemName), ["x"]);
assert.deepEqual(a.belowZero("increase", [{ itemName: "x", currentQuantity: 2, adjustmentQuantity: -3 }]), [], "increase makes it +3");
assert.equal(a.rateEditable({ stock: "s1" }), false, "an existing stock row keeps its rate");
assert.equal(a.rateEditable({ stock: "" }), true);
assert.equal(a.qtyColumnLabel("increase"), "Qty to Add");
assert.equal(a.qtyColumnLabel("write_off"), "Qty to Remove");
assert.equal(a.qtyColumnLabel("correction"), "Adjust (+ / −)");

console.log("stock-adjustment smoke: all assertions passed");
