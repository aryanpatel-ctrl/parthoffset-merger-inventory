/**
 * Stock Adjustment line maths, shared by StockAdjustmentForm (B5). Pure functions (no React, explicit ".js"
 * imports) so `node scripts/stock-adjustment.smoke.mjs` can run them.
 *
 * The sign of a line's quantity:
 *   increase, opening          always + (the user types how much to add)
 *   decrease, write_off        always − (the user types how much to remove)
 *   correction, audit, other   each line carries its own sign (Add / Remove per line, or a typed −3)
 * A line loaded from a saved adjustment keeps its stored sign exactly; an audit-generated correction with
 * mixed signs saves back unchanged.
 *
 *   signRuleOf("decrease")                  "minus"
 *   signedQty("decrease", 3)                -3
 *   signedQty("correction", -3)             -3     (its own sign)
 *   applyTyped("correction", "remove", 3)   -3     (a typed amount with the line's Add / Remove choice)
 *   retype(items, "increase")               every line's quantity made + (newQuantity / value follow)
 */

const RULES = { increase: "plus", opening: "plus", decrease: "minus", write_off: "minus" };

/** "plus" / "minus" (the type fixes the sign) or "line" (each line has its own) */
export const signRuleOf = (type) => RULES[type] || "line";

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v) => Math.round(v * 1e6) / 1e6;

/** A quantity with the sign the adjustment type allows (a "line" type keeps the sign given) */
export const signedQty = (type, qty) => {
  const n = num(qty);
  const rule = signRuleOf(type);
  if (rule === "plus") return Math.abs(n);
  if (rule === "minus") return -Math.abs(n);
  return n;
};

/** "add" / "remove": a line's direction, from its signed quantity (0 counts as add) */
export const directionOf = (qty) => (num(qty) < 0 ? "remove" : "add");

/**
 * The signed quantity of what the user typed. A typed sign always wins on a "line" type ("-3" removes 3);
 * otherwise the line's Add / Remove choice gives it. A "plus" / "minus" type ignores both.
 */
export const applyTyped = (type, direction, typed) => {
  const rule = signRuleOf(type);
  const text = String(typed ?? "").trim();
  const n = num(text);
  if (rule !== "line") return signedQty(type, n);
  if (text.startsWith("-")) return -Math.abs(n);
  if (text.startsWith("+")) return Math.abs(n);
  return direction === "remove" ? -Math.abs(n) : Math.abs(n);
};

/** New quantity after the line */
export const newQtyOf = (current, signed) => round(num(current) + num(signed));

/** Value of the line (always positive: the money moved, in or out) */
export const lineValueOf = (signed, rate) => round(Math.abs(num(signed)) * num(rate));

/**
 * A line with its quantity set (signed) and the preview figures that follow. The direction follows the sign;
 * at 0 it stays what the line had (or `direction` when given), so "Remove" survives clearing the amount.
 */
export const withQty = (item, signed, direction) => {
  const n = num(signed);
  return {
    ...item,
    adjustmentQuantity: n,
    direction: n < 0 ? "remove" : n > 0 ? "add" : direction || item.direction || "add",
    newQuantity: newQtyOf(item.currentQuantity, n),
    value: lineValueOf(n, item.rate),
  };
};

/** Lines after the adjustment type changed: a type that fixes the sign forces it, a "line" type keeps each line's */
export const retype = (items, type) => {
  const rule = signRuleOf(type);
  const forced = rule === "plus" ? "add" : rule === "minus" ? "remove" : undefined;
  return (items || []).map((item) => withQty({ ...item, direction: forced || item.direction }, signedQty(type, item.adjustmentQuantity)));
};

/**
 * The Rate cell is read-only on a line that adjusts an existing stock row: the server takes that row's rate
 * (stockAdjustment.service _processItems / postToInventory) and ignores a typed one. Only a line without a
 * stock row (an increase creating one) brings its own rate.
 */
export const rateEditable = (item) => !item?.stock;

/** Header of the quantity column */
export const qtyColumnLabel = (type) => {
  const rule = signRuleOf(type);
  if (rule === "plus") return "Qty to Add";
  if (rule === "minus") return "Qty to Remove";
  return "Adjust (+ / −)";
};

/** Request lines for the API: the quantity signed by the type (or the line's own sign) */
export const payloadItems = (type, items) =>
  (items || []).map((item) => {
    const current = num(item.currentQuantity);
    const signed = signedQty(type, item.adjustmentQuantity);
    return {
      inventoryStock: item.stock || null,
      // A found-stock line (no stock row): its item of the master, the bin and batch it was found in
      ...(!item.stock && item.item ? { item: item.item } : {}),
      itemType: item.itemType || "other",
      itemName: item.itemName || "Item",
      itemCode: item.itemCode || null,
      specification: item.specification || null,
      unit: item.unit || "Pcs",
      rate: num(item.rate),
      systemQty: current,
      adjustmentQty: signed,
      newQty: newQtyOf(current, signed),
      value: lineValueOf(signed, item.rate),
      location: item.location || null,
      batchNumber: item.batchNumber || null,
      remarks: item.notes || null,
    };
  });

/** Lines that would take stock below zero */
export const belowZero = (type, items) =>
  (items || []).filter((item) => newQtyOf(item.currentQuantity, signedQty(type, item.adjustmentQuantity)) < 0);
