/**
 * RFQ quote comparison helpers, shared by the comparison grid (QuoteComparisonTable) and the supplier
 * responses panel (SupplierResponsesPanel), so both agree on "Lowest", lead times and money.
 * Pure functions (no React, explicit ".js" imports) so `npm run test:quotes` can run them in node.
 *
 *   formatMoney(12923.2)                       "₹12,923.20"
 *   formatSize("30.00 (762.00 mm)", "20.00")   "30 × 20 in"
 *   requestedSpecLine(rfqItem)                 "Paper · 300 GSM · 30 × 20 in"
 *   leadTimeText(quote)                        "5 days" / "5–7 days" / ""
 *   lowestCompleteTotal(quotes, rfqItems)      landed cost of the cheapest quote that prices every item in full
 */

import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { itemTypeLabel } from "./materialRequisition.js";
import { companyTimeZone, endOfDayIn } from "../../../utils/companyTime.js";

// ---------------------------------------------------------------- money

const MONEY = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "₹9,010.00": en-IN grouping, always 2 decimals; blank / not a number counts as 0 */
export const formatMoney = (value) => {
  const n = Number(value);
  return `₹${MONEY.format(Number.isFinite(n) ? n : 0)}`;
};

// ---------------------------------------------------------------- quantities and specs

/** "1,000 sheets" (units read in lower case: "Sheets" -> "sheets", "KG" -> "kg") */
export const formatQtyUnit = (value, unit) => {
  const n = formatNumber(value);
  if (!n) return "";
  return unit ? `${n} ${String(unit).trim().toLowerCase()}` : n;
};

/** "30.00" -> "30", "30.50" -> "30.5" */
const trimNumber = (text) => {
  const n = Number(text);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : String(text).trim();
};

/**
 * One size side as stored: "30.00 (762.00 mm)" (inches with the mm in brackets, from the paper master),
 * "30" (inches), or "762 mm". Returns { value, unit } or null.
 */
const parseSide = (raw) => {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const mm = text.match(/^([\d.]+)\s*mm\b/i);
  if (mm) return { value: trimNumber(mm[1]), unit: "mm" };
  const num = text.match(/^([\d.]+)/);
  if (num) return { value: trimNumber(num[1]), unit: "in" };
  return { value: text, unit: "" };
};

/** "30 × 20 in" (unit once, no mm duplicate); "" when either side is missing */
export const formatSize = (length, width) => {
  const l = parseSide(length);
  const w = parseSide(width);
  if (!l || !w) return "";
  const unit = l.unit === w.unit ? l.unit : "";
  if (unit) return `${l.value} × ${w.value} ${unit}`;
  return `${l.value}${l.unit ? ` ${l.unit}` : ""} × ${w.value}${w.unit ? ` ${w.unit}` : ""}`;
};

const sameSize = (aLength, aWidth, bLength, bWidth) => formatSize(aLength, aWidth) === formatSize(bLength, bWidth);

/** Requested spec of an RFQ line, without the type: "300 GSM · 30 × 20 in" */
export const requestedSpec = (rfqItem = {}) => {
  const parts = [];
  if (rfqItem.requestedGsm) parts.push(`${trimNumber(rfqItem.requestedGsm)} GSM`);
  const size = formatSize(rfqItem.requestedSizeLength, rfqItem.requestedSizeWidth);
  if (size) parts.push(size);
  if (!parts.length && rfqItem.specification) parts.push(String(rfqItem.specification).trim());
  return parts.join(" · ");
};

/** Muted line under an item name: "Paper · 300 GSM · 30 × 20 in" */
export const requestedSpecLine = (rfqItem = {}) =>
  [rfqItem.itemType ? itemTypeLabel(rfqItem.itemType) : "", requestedSpec(rfqItem)].filter(Boolean).join(" · ");

/**
 * The alternate spec a supplier offered, against the requested one: "280 GSM · 28 × 20 in" (only what
 * differs), "" when the line is not an alternate. The reason is separate (alternateSpecText adds it).
 */
export const offeredSpec = (quoteItem, rfqItem = {}) => {
  if (!quoteItem?.hasAlternateSpec) return "";
  const parts = [];
  const reqGsm = quoteItem.requestedGsm || rfqItem.requestedGsm;
  if (quoteItem.offeredGsm && Number(quoteItem.offeredGsm) !== Number(reqGsm)) parts.push(`${trimNumber(quoteItem.offeredGsm)} GSM`);
  const reqLength = quoteItem.requestedSizeLength || rfqItem.requestedSizeLength;
  const reqWidth = quoteItem.requestedSizeWidth || rfqItem.requestedSizeWidth;
  const offeredSize = formatSize(quoteItem.offeredSizeLength, quoteItem.offeredSizeWidth);
  if (offeredSize && !sameSize(quoteItem.offeredSizeLength, quoteItem.offeredSizeWidth, reqLength, reqWidth)) parts.push(offeredSize);
  return parts.join(" · ");
};

/** "Alt: 280 GSM — 300 out of stock" / "Alt spec — reason" / "" */
export const alternateSpecText = (quoteItem, rfqItem) => {
  if (!quoteItem?.hasAlternateSpec) return "";
  const spec = offeredSpec(quoteItem, rfqItem);
  const reason = String(quoteItem.alternateSpecReason || "").trim();
  return `${spec ? `Alt: ${spec}` : "Alt spec"}${reason ? ` — ${reason}` : ""}`;
};

// ---------------------------------------------------------------- quote lines

const hasIndex = (line) => line?.rfqItemIndex !== undefined && line?.rfqItemIndex !== null;

/**
 * Quote line for RFQ line `index`: by line index; for quotes saved without indexes, by name, then by
 * position (two RFQ lines can share a name, e.g. the same paper in two sizes, so the index wins).
 */
export const findQuoteItem = (quote, index, rfqItem = {}) => {
  const lines = quote?.items || [];
  return (
    lines.find((line) => line.rfqItemIndex === index) ||
    lines.find((line) => !hasIndex(line) && rfqItem.itemName && line.itemName === rfqItem.itemName) ||
    (lines[index] && !hasIndex(lines[index]) ? lines[index] : undefined)
  );
};

/** A line counts as quoted when it is available and has a rate */
export const isLineQuoted = (line) => !!line && line.isAvailable !== false && (Number(line.rate) || 0) > 0;

/** How many RFQ lines the quote prices */
export const itemsQuotedCount = (quote, rfqItems = []) =>
  rfqItems.filter((rfqItem, i) => isLineQuoted(findQuoteItem(quote, i, rfqItem))).length;

/**
 * The line is quoted for the full RFQ quantity (quotes are in the RFQ line's unit). A supplier may quote less (partial
 * supply): that line is priced but not covered.
 */
export const coversLine = (line, rfqItem = {}) =>
  isLineQuoted(line) && Number(line.quotedQty) >= (Number(rfqItem?.quantity) || 0) - 1e-9;

/**
 * The quote prices every RFQ line for its full quantity (the backend's frozen comparison sheet uses the same rule,
 * quotationReview.service buildSnapshot): a quote for part of the quantity is cheaper only because it covers less
 */
export const isQuoteComplete = (quote, rfqItems = []) =>
  rfqItems.every((rfqItem, i) => coversLine(findQuoteItem(quote, i, rfqItem), rfqItem));

export const grandTotalOf = (quote) => Number(quote?.grandTotal || quote?.totalAmount || 0);

/**
 * What quotes are compared on: the server's landed cost (GST left out where it is claimed back, and in where it can't
 * be), the same figure the server ranks by; the grand total only for a quote that has none
 */
export const comparedTotalOf = (quote) => {
  const landed = quote?.landedTotal;
  return landed === null || landed === undefined ? grandTotalOf(quote) : Number(landed);
};

export const chargesOf = (quote) =>
  Number(quote?.freightCharges || 0) + Number(quote?.packingCharges || 0) + Number(quote?.otherCharges || 0);

/**
 * "Lowest": the smallest landed cost among quotes that price every item for its full quantity. A quote that leaves
 * items out, or quotes less than asked, is cheaper only because it covers less, so it never gets the tag. Needs at least two quotes in
 * (one quote is not "lowest" of anything). Returns that cost, or null when no quote qualifies.
 */
export const lowestCompleteTotal = (quotes = [], rfqItems = []) => {
  const quotesIn = quotes.filter((q) => q && grandTotalOf(q) > 0);
  if (quotesIn.length < 2) return null;
  const complete = quotesIn.filter((q) => isQuoteComplete(q, rfqItems));
  return complete.length ? Math.min(...complete.map(comparedTotalOf)) : null;
};

/** The quote gets the "Lowest" tag (same rule everywhere) */
export const isLowestQuote = (quote, lowestTotal, rfqItems = []) =>
  lowestTotal !== null && lowestTotal !== undefined && comparedTotalOf(quote) === lowestTotal && isQuoteComplete(quote, rfqItems);

/** Quotes for the comparison: complete quotes first, then by landed cost (cheapest first) */
export const sortQuotesForCompare = (quotes = [], rfqItems = []) =>
  quotes
    .map((quote, order) => ({ quote, order, complete: isQuoteComplete(quote, rfqItems) }))
    .sort((a, b) => (a.complete !== b.complete ? (a.complete ? -1 : 1) : comparedTotalOf(a.quote) - comparedTotalOf(b.quote) || a.order - b.order))
    .map((entry) => entry.quote);

// ---------------------------------------------------------------- lead time and validity

/** "1 day" / "5 days" */
export const daysText = (n) => `${formatNumber(n) || "0"} ${Number(n) === 1 ? "day" : "days"}`;

/** Lead times (days) of the quote's available lines: { min, max } or null */
export const leadTimeRange = (quote) => {
  const days = (quote?.items || [])
    .filter((line) => line.isAvailable !== false && line.deliveryDays !== null && line.deliveryDays !== undefined && line.deliveryDays !== "")
    .map((line) => Number(line.deliveryDays))
    .filter(Number.isFinite);
  return days.length ? { min: Math.min(...days), max: Math.max(...days) } : null;
};

/** "5 days" when every line says the same, "5–7 days" for a range, "" when none given */
export const leadTimeText = (quote) => {
  const range = leadTimeRange(quote);
  if (!range) return "";
  return range.min === range.max ? daysText(range.min) : `${formatNumber(range.min)}–${daysText(range.max)}`;
};

/** One line per available item with a lead time: ["Art paper 300: 5 days", ...] (tooltips) */
export const leadTimeLines = (quote) =>
  (quote?.items || [])
    .filter((line) => line.isAvailable !== false && line.deliveryDays !== null && line.deliveryDays !== undefined && line.deliveryDays !== "")
    .map((line) => `${line.itemName || "Item"}: ${daysText(line.deliveryDays)}`);

/** A quote "valid until" a date stays valid for that whole day (India time) */
export const isQuoteExpired = (validUntil, now = Date.now()) => {
  if (!validUntil) return false;
  const d = new Date(validUntil);
  if (Number.isNaN(d.getTime())) return false;
  const day = d.toLocaleDateString("en-CA", { timeZone: companyTimeZone() });
  return endOfDayIn(day) < now;
};

export const validUntilText = (validUntil) => formatDate(validUntil);

// ---------------------------------------------------------------- supplier and responses

const stateName = (supplier) => {
  const raw = supplier?.state;
  const name = typeof raw === "string" ? raw : raw?.name;
  return name && String(name).trim() ? String(name).trim() : "";
};

/**
 * "Gujarat · CGST + SGST" / "Maharashtra · IGST" from the supplier's state against ours;
 * "" when the supplier's state is not known (nothing is guessed).
 */
// Owner 2026-11-21: our state is the company master's (poCalc companyStateOf), passed in; never a typed default
export const supplierTaxLine = (supplier, companyState = null) => {
  const state = stateName(supplier);
  if (!state) return "";
  const inter = state.toLowerCase() !== String(companyState || "").trim().toLowerCase();
  return `${state} · ${inter ? "IGST" : "CGST + SGST"}`;
};

/**
 * The tax line of a quotation from the basis it was priced on (taxBasis, frozen when it was recorded):
 * "Gujarat · CGST + SGST" / "Maharashtra · IGST" / "Gujarat · no GST". An older quote without a basis shows only
 * its stored mode ("CGST + SGST"): the supplier master's state today may not be what it was priced on.
 */
export const quoteTaxLine = (quote) => {
  const basis = quote?.taxBasis || {};
  const inter = typeof quote?.isInterState === "boolean" ? quote.isInterState : typeof basis.isInterState === "boolean" ? basis.isInterState : null;
  if (inter === null) return "";
  const mode = basis.chargesGst === false ? "no GST" : inter ? "IGST" : "CGST + SGST";
  const state = basis.at && basis.placeOfSupply ? String(basis.placeOfSupply).trim() : "";
  return state ? `${state} · ${mode}` : mode;
};

/** The supplier name a document shows: its own copy (the server sends supplierName from it), else the master's */
export const partyNameOf = (doc) => doc?.supplierName || doc?.supplierSnapshot?.name || doc?.supplier?.supplierName || "";

/**
 * Awarded and ordered on one RFQ line for one quotation: awarded = frozen at the award (awardedQty; older awards:
 * their quantity), ordered = what the awards on a PO hold now (it follows the PO line). hasPo: any of them is on a PO.
 */
export const awardFigures = (awards = [], index, quoteId) => {
  const mine = awards.filter((a) => a.rfqItemIndex === index && (quoteId === undefined || String(a.quote?._id || a.quote) === String(quoteId)));
  const awarded = mine.reduce((t, a) => t + (Number(a.awardedQty ?? a.quantity) || 0), 0);
  const ordered = mine.filter((a) => a.purchaseOrder).reduce((t, a) => t + (Number(a.quantity) || 0), 0);
  return { awarded, ordered, hasPo: mine.some((a) => a.purchaseOrder) };
};

/** "Awarded 60 sheets (ordered 50)" once on a PO, else "Awarded 60 sheets": the award as decided, the PO quantity now */
export const awardText = ({ awarded, ordered, hasPo }, unit) => {
  // The unit as the rest of the pages write it ("Kg", "Sheets")
  const u = unit ? ` ${String(unit).trim()}` : "";
  return `Awarded ${formatNumber(awarded) || "0"}${u}${hasPo ? ` (ordered ${formatNumber(ordered) || "0"})` : ""}`;
};

/** An RFQ supplier entry's response: quoted / declined / withdrawn / pending */
export const responseOf = (entry) => {
  if (entry?.responseStatus === "withdrawn") return "withdrawn";
  if (entry?.quoteReceived || entry?.responseStatus === "quoted") return "quoted";
  if (entry?.responseStatus === "declined") return "declined";
  return "pending";
};

/** "2 quotes · 2 of 3 suppliers answered" (withdrawn suppliers do not count) */
export const responseSummaryText = (quoteCount, supplierEntries = []) => {
  const active = supplierEntries.filter((s) => responseOf(s) !== "withdrawn");
  const answered = active.filter((s) => ["quoted", "declined"].includes(responseOf(s))).length;
  const quotes = `${formatNumber(quoteCount) || "0"} ${Number(quoteCount) === 1 ? "quote" : "quotes"}`;
  if (!active.length) return quotes;
  return `${quotes} · ${answered} of ${active.length} ${active.length === 1 ? "supplier" : "suppliers"} answered`;
};
