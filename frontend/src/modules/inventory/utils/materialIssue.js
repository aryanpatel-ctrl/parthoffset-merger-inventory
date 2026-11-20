/**
 * Material Issue line figures from the MR line (B8), the same the server uses
 * (materialIssue.service assertWithinMr). Pure functions so `node scripts/material-issue.smoke.mjs` can run them.
 *
 *   remainingOf({ quantity: 10, replacedQty: 3, issuedQty: 2 })                       5
 *   stockHint(2, { unit: "Ream", stockUom: "Sheets", conversionFactor: 500 })          "= 1,000 Sheets"
 */

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v) => Math.round(v * 1e6) / 1e6;
const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

/**
 * Left to issue on an MR line, in the MR line's unit: the quantity less what was handed to a re-order MR (that MR
 * issues it) and what was already issued
 */
export const remainingOf = (mrLine) =>
  round(Math.max(0, num(mrLine?.quantity) - num(mrLine?.replacedQty) - num(mrLine?.issuedQty)));

/**
 * The most an issue may give the line, in its unit: the server's figure (what it still needs and the over-issue
 * allowance, System Settings › Stock), else what remains
 */
export const issueMaxOf = (mrLine) => (mrLine?.issueMax === undefined || mrLine?.issueMax === null ? remainingOf(mrLine) : round(Math.max(0, num(mrLine.issueMax))));

/** "= 1,000 Sheets": what a quantity in the MR line's unit takes from stock, when the stock unit differs ("" otherwise) */
export const stockHint = (qty, mrLine) => {
  const factor = num(mrLine?.conversionFactor);
  const stockUom = mrLine?.stockUom;
  if (!stockUom || same(stockUom, mrLine?.unit) || !(factor > 0) || !(num(qty) > 0)) return "";
  return `= ${round(num(qty) * factor).toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${stockUom}`;
};
