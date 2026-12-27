// Node smoke test (npm run test:quotes) for the RFQ quote comparison helpers (src/modules/inventory/utils/quoteCompare.js)
import { setItemTypeWords } from "../src/modules/inventory/utils/materialRequisition.js";
import assert from "node:assert/strict";
const q = await import(new URL("../src/modules/inventory/utils/quoteCompare.js", import.meta.url).href);

// ---------------------------------------------------------------- money and quantities
assert.equal(q.formatMoney(9.5), "₹9.50");
assert.equal(q.formatMoney(9.01), "₹9.01");
assert.equal(q.formatMoney(12923.2), "₹12,923.20");
assert.equal(q.formatMoney(1200000), "₹12,00,000.00");
assert.equal(q.formatMoney(undefined), "₹0.00");
assert.equal(q.formatMoney("abc"), "₹0.00");
assert.equal(q.formatQtyUnit(1000, "Sheets"), "1,000 sheets");
assert.equal(q.formatQtyUnit(2.5, "KG"), "2.5 kg");
assert.equal(q.formatQtyUnit("", "Sheets"), "");

// The item types' names come from the server (its lists): set here as the app sets them when they arrive
setItemTypeWords([{ value: "paper", label: "Paper" }, { value: "ink", label: "Ink & chemicals" }]);

// ---------------------------------------------------------------- sizes and specs
assert.equal(q.formatSize("30.00 (762.00 mm)", "20.00 (508.00 mm)"), "30 × 20 in");
assert.equal(q.formatSize("23.50", "36"), "23.5 × 36 in");
assert.equal(q.formatSize("762 mm", "508 mm"), "762 × 508 mm");
assert.equal(q.formatSize("30", ""), "");
assert.equal(q.formatSize(null, "20"), "");
const paper = { itemName: "Art card 300", itemType: "paper", quantity: 1000, unit: "Sheets", requestedGsm: 300, requestedSizeLength: "30.00 (762.00 mm)", requestedSizeWidth: "20.00 (508.00 mm)" };
assert.equal(q.requestedSpec(paper), "300 GSM · 30 × 20 in");
assert.equal(q.requestedSpecLine(paper), "Paper · 300 GSM · 30 × 20 in");
assert.equal(q.requestedSpecLine({ itemType: "ink", specification: "Pantone 485" }), "Ink & chemicals · Pantone 485");
assert.equal(q.requestedSpecLine({}), "");

// alternate spec: only what differs, plus the reason
assert.equal(q.alternateSpecText({ hasAlternateSpec: false, offeredGsm: 280 }, paper), "");
assert.equal(q.alternateSpecText({ hasAlternateSpec: true, offeredGsm: 280, alternateSpecReason: "300 out of stock" }, paper), "Alt: 280 GSM — 300 out of stock");
assert.equal(
  q.alternateSpecText({ hasAlternateSpec: true, offeredGsm: 300, offeredSizeLength: "28", offeredSizeWidth: "20" }, paper),
  "Alt: 28 × 20 in"
);
assert.equal(q.alternateSpecText({ hasAlternateSpec: true, offeredGsm: 300, offeredSizeLength: "30.00", offeredSizeWidth: "20" }, paper), "Alt spec", "same spec in other words is not an alternate");

// ---------------------------------------------------------------- lines and coverage
const items = [paper, { ...paper, itemName: "Art card 300", requestedSizeLength: "23", requestedSizeWidth: "36" }];
const line = (i, rate, extra = {}) => ({ rfqItemIndex: i, itemName: "Art card 300", rate, quotedQty: 1000, isAvailable: true, deliveryDays: 5, ...extra });
// two RFQ lines share a name: the index decides
const byIndex = { items: [line(1, 8), line(0, 9)] };
assert.equal(q.findQuoteItem(byIndex, 0, items[0]).rate, 9);
assert.equal(q.findQuoteItem(byIndex, 1, items[1]).rate, 8);
// old quotes without indexes: by name, then by position
const legacy = { items: [{ itemName: "Other", rate: 1 }, { itemName: "Art card 300", rate: 2 }] };
assert.equal(q.findQuoteItem(legacy, 0, items[0]).rate, 2);
assert.equal(q.findQuoteItem({ items: [{ itemName: "X", rate: 3 }] }, 0, { itemName: "Y" }).rate, 3);
assert.equal(q.findQuoteItem({ items: [] }, 0, items[0]), undefined);

assert.equal(q.isLineQuoted(line(0, 9)), true);
assert.equal(q.isLineQuoted(line(0, 0)), false);
assert.equal(q.isLineQuoted(line(0, 9, { isAvailable: false })), false);
assert.equal(q.isLineQuoted(undefined), false);

const A = { _id: "a", grandTotal: 21000, items: [line(0, 9), line(1, 8, { deliveryDays: 7 })] };
const B = { _id: "b", grandTotal: 20500, items: [line(0, 9.5), line(1, 7.5, { deliveryDays: 5 })] };
const C = { _id: "c", grandTotal: 9000, items: [line(0, 9), line(1, 0, { isAvailable: false, deliveryDays: 30 })] };
assert.equal(q.itemsQuotedCount(C, items), 1);
assert.equal(q.isQuoteComplete(A, items), true);
assert.equal(q.isQuoteComplete(C, items), false);

// ---------------------------------------------------------------- lowest (same rule in the grid and the panel)
assert.equal(q.lowestCompleteTotal([A, B, C], items), 20500, "incomplete C is cheaper but never lowest");
assert.equal(q.isLowestQuote(B, 20500, items), true);
assert.equal(q.isLowestQuote(C, 20500, items), false);
assert.equal(q.lowestCompleteTotal([A], items), null, "one quote is not lowest of anything");
assert.equal(q.lowestCompleteTotal([A, C], items), 21000);
assert.equal(q.lowestCompleteTotal([C, { ...C, _id: "d" }], items), null, "no complete quote: no tag");
assert.equal(q.lowestCompleteTotal([A, { _id: "z", grandTotal: 0, items: [] }], items), null, "zero totals do not count");
assert.equal(q.isLowestQuote(A, null, items), false);
assert.deepEqual(q.sortQuotesForCompare([A, C, B], items).map((x) => x._id), ["b", "a", "c"]);

// landed cost decides, not the grand total: an unregistered supplier's 0% GST must not beat GST that is claimed back
// (RFQ-2026-0002, 2026-11-06: Abstract ₹26.04 + GST ₹30.72 against Toyo ₹27.90 at 0%)
const abstract = { _id: "abstract", grandTotal: 30.72, landedTotal: 26.04, items: A.items };
const toyo = { _id: "toyo", grandTotal: 27.9, landedTotal: 27.9, items: A.items };
assert.equal(q.lowestCompleteTotal([toyo, abstract], items), 26.04);
assert.equal(q.isLowestQuote(abstract, 26.04, items), true);
assert.equal(q.isLowestQuote(toyo, 26.04, items), false);
assert.equal(q.sortQuotesForCompare([toyo, abstract], items)[0]._id, "abstract");
// a quote with no landed figure falls back to its grand total; a landed cost of 0 still counts as a figure
assert.equal(q.comparedTotalOf({ grandTotal: 500 }), 500);
assert.equal(q.comparedTotalOf({ grandTotal: 500, landedTotal: 0 }), 0);

// partial quantity (a supplier may quote less than asked): priced, but not complete, so never "Lowest"
assert.equal(q.coversLine(line(0, 9), items[0]), true);
assert.equal(q.coversLine(line(0, 9, { quotedQty: 100 }), items[0]), false);
assert.equal(q.coversLine(line(0, 0), items[0]), false, "unpriced line covers nothing");
const P = { _id: "p", grandTotal: 2000, items: [line(0, 9, { quotedQty: 100 }), line(1, 8, { quotedQty: 1000 })] };
assert.equal(q.itemsQuotedCount(P, items), 2, "still priced on both lines");
assert.equal(q.isQuoteComplete(P, items), false);
assert.equal(q.lowestCompleteTotal([A, B, P], items), 20500, "the partial quote is cheaper only because it covers less");
assert.equal(q.isLowestQuote(P, 20500, items), false);
// the review finding's case: 1000 Kg @50 = 59,000 vs 100 Kg @80 = 9,440 → the full quote is the lowest
const kg = [{ itemName: "Glue", quantity: 1000, unit: "Kg" }];
const full = { _id: "full", grandTotal: 59000, items: [{ rfqItemIndex: 0, rate: 50, quotedQty: 1000 }] };
const part = { _id: "part", grandTotal: 9440, items: [{ rfqItemIndex: 0, rate: 80, quotedQty: 100 }] };
assert.equal(q.lowestCompleteTotal([full, part], kg), 59000);
assert.equal(q.isLowestQuote(part, 59000, kg), false);
assert.deepEqual(q.sortQuotesForCompare([part, full], kg).map((x) => x._id), ["full", "part"]);

// ---------------------------------------------------------------- lead time and validity
assert.deepEqual(q.leadTimeRange(A), { min: 5, max: 7 });
assert.equal(q.leadTimeText(A), "5–7 days");
assert.equal(q.leadTimeText(B), "5 days");
assert.equal(q.leadTimeText(C), "5 days", "unavailable lines do not count");
assert.equal(q.leadTimeText({ items: [line(0, 9, { deliveryDays: 1 })] }), "1 day");
assert.equal(q.leadTimeText({ items: [line(0, 9, { deliveryDays: null })] }), "");
assert.equal(q.leadTimeText(null), "");
assert.deepEqual(q.leadTimeLines(A), ["Art card 300: 5 days", "Art card 300: 7 days"]);

const now = new Date("2026-10-16T10:00:00+05:30").getTime();
assert.equal(q.isQuoteExpired("2026-10-16T00:00:00.000Z", now), false, "valid for the whole day");
assert.equal(q.isQuoteExpired("2026-10-15T00:00:00.000Z", now), true);
assert.equal(q.isQuoteExpired(null, now), false);
assert.equal(q.validUntilText("2026-10-20"), "20 Oct 2026");

// ---------------------------------------------------------------- supplier tax line and responses
assert.equal(q.supplierTaxLine({ state: "Gujarat" }, "Gujarat"), "Gujarat · CGST + SGST");
assert.equal(q.supplierTaxLine({ state: { name: "Maharashtra" } }, "gujarat"), "Maharashtra · IGST");
assert.equal(q.supplierTaxLine({ supplierName: "No state" }), "", "unknown state: nothing guessed");
assert.equal(q.responseOf({ quoteReceived: true }), "quoted");
assert.equal(q.responseOf({ responseStatus: "withdrawn", quoteReceived: true }), "withdrawn");
assert.equal(
  q.responseSummaryText(2, [{ responseStatus: "quoted" }, { quoteReceived: true }, { responseStatus: "pending" }, { responseStatus: "withdrawn" }]),
  "2 quotes · 2 of 3 suppliers answered"
);
assert.equal(q.responseSummaryText(1, [{ responseStatus: "declined" }]), "1 quote · 1 of 1 supplier answered");
assert.equal(q.responseSummaryText(0, []), "0 quotes");

console.log("quote-compare smoke: ok");
