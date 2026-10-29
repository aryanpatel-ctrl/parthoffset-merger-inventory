/**
 * Quotation Review (Comparative Statement, CS) helpers, shared by the CS page, the CS list and the RFQ page.
 * Pure functions (no React, explicit ".js" imports) so node smoke tests can load them.
 *
 * Point-in-time rule: the CS shows the quotes as they were sent for review (cs.snapshot, frozen with its version);
 * where a live quotation differs now, the grid shows a small "now: …" hint next to the frozen figure.
 */

import { findQuoteItem, formatMoney, isQuoteExpired } from "./quoteCompare.js";
import { formatDate, formatDateTime } from "../../../shared/doc/format.js";

export const CS_BASE = "/admin/inventory/quotation-review";

/** The CS statuses in their list order (the tabs of the Quotation Review list) */
export const CS_VIEWS = [
  { key: "pending_review", label: "Pending review" },
  { key: "selected", label: "Supplier selected" },
  { key: "sent_for_po", label: "Sent for PO" },
  { key: "returned", label: "Sent back" },
  { key: "cancelled", label: "Cancelled" },
];
export const CS_STATUS_LABEL = Object.fromEntries(CS_VIEWS.map((v) => [v.key, v.label]));
/** A CS that still holds the RFQ (its quotes and suppliers are locked): pending review or supplier selected */
export const CS_LOCKING = ["pending_review", "selected"];

const idOf = (v) => (v && typeof v === "object" ? v._id : v) || null;
const sameId = (a, b) => !!idOf(a) && String(idOf(a)) === String(idOf(b));
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/** "as sent for review 25 Oct 2026, 10:42 (v 2)" */
export const snapshotLabel = (cs) => {
  const snap = cs?.snapshot || {};
  const at = snap.at || cs?.sentAt;
  const version = snap.version ?? cs?.version;
  return `as sent for review${at ? ` ${formatDateTime(at)}` : ""}${version ? ` (v ${version})` : ""}`;
};

/**
 * The quotations as the CS froze them, in the shape the comparison grid reads (QuoteComparisonTable): one quote per
 * snapshot supplier, its lines from snapshot.lines. Fields the snapshot does not hold (tax basis, alternate spec,
 * remarks, charges split, award withdrawn) come from the live quotation; every figure comes from the snapshot.
 * Validity: the live one (an extension recorded after the review was sent counts when selecting), else the frozen one.
 * @param {Object} cs - with snapshot { lines, suppliers }
 * @param {Array} liveQuotes - the RFQ's quotations now
 * @param {Array} rfqItems - the RFQ's lines
 */
export const snapshotQuotesOf = (cs, liveQuotes = [], rfqItems = []) => {
  const snap = cs?.snapshot;
  if (!snap?.suppliers?.length) return [];
  const lines = snap.lines || [];
  return snap.suppliers.map((s) => {
    const live = liveQuotes.find((q) => sameId(q._id, s.quoteId)) || {};
    const frozenValid = s.validUntil || lines.map((l) => (l.quotes || []).find((q) => sameId(q.quoteId, s.quoteId))?.validUntil).find(Boolean) || null;
    const items = lines.map((line) => {
      const index = Number.isInteger(line.rfqItemIndex) ? line.rfqItemIndex : lines.indexOf(line);
      const frozen = (line.quotes || []).find((q) => sameId(q.quoteId, s.quoteId));
      const liveLine = findQuoteItem(live, index, rfqItems[index] || { itemName: line.itemName }) || {};
      if (!frozen) return { ...liveLine, rfqItemIndex: index, itemName: line.itemName, isAvailable: false, rate: 0, quotedQty: 0 };
      return {
        ...liveLine,
        rfqItemIndex: index,
        itemName: line.itemName,
        quotedQty: frozen.quotedQty,
        rate: frozen.rate,
        gstPercent: frozen.gstPercent,
        amount: frozen.amount,
        deliveryDays: frozen.deliveryDays,
        isAvailable: frozen.available !== false,
      };
    });
    const liveCharges = Number(live.freightCharges || 0) + Number(live.packingCharges || 0) + Number(live.otherCharges || 0);
    const charges = num(s.charges);
    // The live split of the charges when it adds up to the frozen total, else the frozen total as one figure
    const chargeFields = charges === null || Math.abs(charges - liveCharges) < 0.005
      ? {}
      : { freightCharges: charges, packingCharges: 0, otherCharges: 0 };
    return {
      ...live,
      _id: idOf(s.quoteId) || live._id,
      quoteNumber: s.quoteNumber || live.quoteNumber,
      supplier: live.supplier || s.supplier,
      supplierName: s.supplierName || live.supplierName,
      items,
      subtotal: s.subtotal,
      totalGst: s.gstAmount,
      grandTotal: s.grandTotal,
      landedTotal: s.landedTotal ?? live.landedTotal,
      ...chargeFields,
      validUntil: live.validUntil || frozenValid,
      frozenValidUntil: frozenValid,
    };
  });
};

const differs = (a, b) => {
  const x = num(a);
  const y = num(b);
  if (x === null || y === null) return false;
  return Math.abs(x - y) > 0.005;
};

/**
 * "now: …" hints of one frozen quotation against the live one: { rate(index), grand, valid } (each "" when equal).
 * A live quotation that was removed after the CS was sent: { removed: true }.
 */
export const liveHintsOf = (frozenQuote, liveQuotes = [], rfqItems = []) => {
  const live = liveQuotes.find((q) => sameId(q._id, frozenQuote?._id));
  if (!live) return { removed: true, rate: () => "", grand: "", valid: "" };
  return {
    removed: false,
    rate: (index) => {
      const mine = findQuoteItem(frozenQuote, index, rfqItems[index]);
      const now = findQuoteItem(live, index, rfqItems[index]);
      if (!mine || !now) return "";
      return differs(mine.rate, now.rate) ? `now: ${formatMoney(now.rate)}` : "";
    },
    grand: differs(frozenQuote.grandTotal, live.grandTotal ?? live.totalAmount) ? `now: ${formatMoney(live.grandTotal ?? live.totalAmount)}` : "",
    valid: frozenQuote.frozenValidUntil && live.validUntil && formatDate(frozenQuote.frozenValidUntil) !== formatDate(live.validUntil)
      ? `now: ${formatDate(live.validUntil)}${isQuoteExpired(live.validUntil) ? " (expired)" : ""}`
      : "",
  };
};

/** The CS of an RFQ (rfq.quotationReview { _id, csNumber, status }) or null */
export const rfqReviewOf = (rfq) => {
  const cs = rfq?.quotationReview;
  return cs && typeof cs === "object" && cs._id ? cs : null;
};

/**
 * The RFQ was handed to Quotation Review (user decision 2026-10-25): its live CS is waiting, has a supplier selected
 * or was sent for PO. From the RFQ's side it is "Sent for Quotation Review" (the server's HANDED_OFF); a CS sent back
 * is the buyer's again (Compare)
 */
export const CS_HANDED_OFF = ["pending_review", "selected", "sent_for_po"];
export const isRfqSentForReview = (rfq) => CS_HANDED_OFF.includes(rfqReviewOf(rfq)?.status);

/** The RFQ is held by its CS: quotes and suppliers cannot change (pending review / supplier selected) */
export const isRfqLockedByReview = (rfq) => CS_LOCKING.includes(rfqReviewOf(rfq)?.status);

/** History entry wording on the CS page ("Sent for review (v 2)"); types as the server writes them */
export const HISTORY_TEXT = {
  sent_for_review: "Sent for review",
  selected: "Supplier selected",
  selection_undone: "Selection undone",
  sent_back: "Sent back to the buyer",
  sent_for_po: "Sent for PO",
  cancelled: "Cancelled",
  award_dropped: "Award released to a new RFQ",
  reawarded: "Re-awarded",
  // The status followed the RFQ (a draft PO deleted, a PO cancelled, the only award released): the comment says how
  status_changed: "Status followed the RFQ",
};
export const historyText = (entry) => {
  const base = HISTORY_TEXT[entry?.type] || String(entry?.type || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  return `${base}${entry?.version ? ` (v ${entry.version})` : ""}`;
};

/** The latest history entry of these types, or null */
export const lastHistory = (cs, types) => {
  const list = (cs?.history || []).filter((h) => types.includes(h.type));
  return list.length ? list.reduce((a, b) => (new Date(b.at) >= new Date(a.at) ? b : a)) : null;
};
