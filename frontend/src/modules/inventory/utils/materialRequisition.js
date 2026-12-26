/**
 * Material Requisition helpers shared by the MR list, the MR document page and the Review screen.
 * Pure functions (no React, explicit ".js" imports) so `npm run test:mr-ui` can run them in node.
 *
 * Every availability / procurement number comes from ONE source, the RFQ plan
 * (GET /inventory/material-requisition/:id/rfq-plan): plan.items[i] has index, quantity, unit, issuedQty, poQty,
 * availableStock, need, rfqQty, onOrder, toRfq, receivedQty; plan.summary has isAdvancePurchase, hasJobCard,
 * totalItems, itemsToRfq, isApproved; plan.rfqs lists the open RFQs.
 */

import { formatDate, withoutFullStop } from "../../../shared/doc/format.js";
import { viewUrlOf } from "./docLifecycle.js";

/**
 * True while an MR is waiting for the reviewer's decision (Approve / Reject).
 * under_review and unapproved partially_fulfilled come from the older Start Review flow.
 * partially_fulfilled also happens after approval (partial issue), so approvedAt tells the two apart.
 * Mirrors the backend REVIEWABLE_STATUSES / pending scope in materialRequisition.service.js.
 */
export const isAwaitingReview = (mr) =>
  !!mr &&
  (mr.mrStatus === "pending_approval" ||
    (["under_review", "partially_fulfilled"].includes(mr.mrStatus) && !mr.approvedAt));

/** Approved and still open for purchasing / issue (approved, or partly issued after approval) */
export const isApprovedOpen = (mr) => !!mr?.approvedAt && ["approved", "partially_fulfilled"].includes(mr?.mrStatus);

/** SOB numbers of the MR's linked Job Card (a Job Card can combine several SOBs), or "" */
export const sobNumbersOf = (mr) => {
  const artWorks = mr?.jobCard?.artWorkDetails?.length
    ? mr.jobCard.artWorkDetails
    : mr?.jobCard?.jobCardNo?.artWorkDetails || [];
  const fromJobCard = [...new Set(artWorks.map((a) => a?.sobNo).filter(Boolean))].join(", ");
  // An MR raised for a Sales Order before its Job Card keeps the SOB number itself
  return fromJobCard || mr?.sobNo || "";
};

/** SOB numbers for list cells: "-" when there are none */
export const getSobNumbers = (mr) => sobNumbersOf(mr) || "-";

/** Job Card number of an MR ("JC-0451"); the populated chain is MR.jobCard (JobCardGenerate) -> jobCardNo (Job Sheet) */
export const jobCardNoOf = (mr) => {
  const jc = mr?.jobCard;
  if (!jc || typeof jc !== "object") return "";
  if (jc.jobCardNo && typeof jc.jobCardNo === "object") return jc.jobCardNo.jobCardNo || "";
  return typeof jc.jobCardNo === "string" ? jc.jobCardNo : "";
};

/** Customer of an MR: its own field, else the Job Card's artwork client */
export const customerOf = (mr) =>
  mr?.customerName
  || mr?.jobCard?.artWorkDetails?.[0]?.clientName
  || mr?.jobCard?.jobCardNo?.artWorkDetails?.[0]?.clientName
  || "";

// ---------------------------------------------------------------- items

// An item type in words: the server's (its lists, owner 2026-11-22: never typed here), set as soon as they arrive
let itemTypeWords = {};
export const setItemTypeWords = (list) => {
  if (Array.isArray(list)) itemTypeWords = Object.fromEntries(list.map((t) => [t.value, t.label]));
};
export const itemTypeLabel = (type) => itemTypeWords[type] || (type ? String(type).replace(/_/g, " ") : "");

/** One line describing an MR item beyond its name: paper "300 GSM · 23×36 · Maplitho", ink spec / colour, ... */
// Paper sizes are entered in inches (as in the paper master): the same size in cm, for display (1 in = 2.54 cm)
export const inchToCm = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? String(Math.round(n * 2.54 * 100) / 100) : "";
};

export const itemSpecOf = (item) => {
  if (!item) return "";
  const parts = [];
  switch (item.itemType) {
    case "paper":
      if (item.gsm) parts.push(`${item.gsm} GSM`);
      if (item.length && item.width) {
        const [l, w] = [inchToCm(item.length), inchToCm(item.width)];
        parts.push(l && w ? `${item.length}×${item.width} in (${l}×${w} cm)` : `${item.length}×${item.width}`);
      }
      else if (item.size) parts.push(item.size);
      if (item.paperType && String(item.paperType).trim().toLowerCase() !== String(item.itemName || "").trim().toLowerCase()) parts.push(item.paperType);
      break;
    case "ink":
      if (item.specification) parts.push(item.specification);
      else if (item.colour || item.color) parts.push(item.colour || item.color);
      if (item.itemCode) parts.push(item.itemCode);
      break;
    case "films":
      if (item.filmType) parts.push(item.filmType);
      if (item.width) parts.push(`${item.width} mm`);
      // A film worked out from Master › Coating & Lamination says how, as an ink does (owner 2026-12-14)
      if (item.specification) parts.push(String(item.specification).split("; ").map((x) => x.replace(/^[^:]*\): /, "")).join(" "));
      break;
    case "packing":
      if (item.specification) parts.push(item.specification);
      break;
    default:
      if (item.description) parts.push(item.description);
      else if (item.specification) parts.push(item.specification);
  }
  return parts.join(" · ");
};

/** Quantity still to issue on an MR line */
export const remainingOf = (item) => (Number(item?.quantity) || 0) - (Number(item?.issuedQty) || 0);

/**
 * Undo send (Inventory › Review): a line sent for RFQ that can still be taken back. Approved (not on hold, resubmitted
 * or rejected), sent (not waiting for its Send for RFQ, not a line stock covered at the review that was never sent) and
 * nothing raised from it yet (no RFQ, PO or issue): the server's rule (materialRequisition.service undoSendForRfq /
 * assertNotBeingBought), which checks again and names any RFQ / PO. row: the MR line with its RFQ-plan figures
 */
export const canUndoSend = (row) => {
  if (!row || ["hold", "pending", "rejected"].includes(row.review?.decision) || row.rfqSendPending === true) return false;
  const at = row.stockAtReview;
  if (row.rfqSendPending === false && !row.rfqSentAt && at && at.toRfq !== null && Number(at.toRfq) === 0) return false;
  return !(Number(row.rfqQty) > 0) && !(Number(row.onOrder) > 0) && !(Number(row.poQty) > 0) && !(Number(row.issuedQty) > 0);
};

// ---------------------------------------------------------------- state from MR + plan

/**
 * Derived state of an MR (doc §6): one place for the rules the header, notice line and grid use.
 * plan may be null (still loading / new document).
 */
/** A line's own quantity: what it asks less what its debit-note re-order MRs cover (replacedQty, worked out by the server) */
const ownQtyOf = (line) => Math.max(0, (Number(line?.quantity) || 0) - (Number(line?.replacedQty) || 0));

export const mrFlags = (mr, plan) => {
  const status = mr?.mrStatus || "draft";
  const items = plan?.items || [];
  const summary = plan?.summary || {};
  // A re-order (urgent MR after a debit note) buys the full quantity like an advance purchase
  const isAdvancePurchase = plan ? !!summary.isAdvancePurchase : !mr?.jobCard || !!mr?.isReorder;
  const hasJobCard = !isAdvancePurchase;
  const approvedOpen = isApprovedOpen(mr);
  const awaiting = isAwaitingReview(mr);
  const itemsToRfq = Number(summary.itemsToRfq) || 0;
  const isPartlyIssued = items.some((i) => (Number(i.issuedQty) || 0) > 0)
    || (mr?.items || []).some((i) => (Number(i.issuedQty) || 0) > 0);
  const isReadyForIssue = hasJobCard && approvedOpen && items.length > 0
    && items.some((i) => remainingOf(i) > 0) && items.every((i) => (Number(i.need) || 0) === 0);
  const isWaitingPurchase = approvedOpen && !!plan && itemsToRfq === 0 && items.some((i) => (Number(i.need) || 0) > 0);
  // What a line still buys itself: its quantity less what was handed to a re-order MR (after a debit note)
  const allReceived = items.length > 0 && items.every((i) => (Number(i.receivedQty) || 0) >= ownQtyOf(i));
  const shortCount = items.filter((i) => (Number(i.need) || 0) > 0).length;
  return {
    status, isAdvancePurchase, hasJobCard, approvedOpen, awaiting, itemsToRfq, isPartlyIssued,
    isReadyForIssue, isWaitingPurchase, allReceived, shortCount, totalItems: items.length || (mr?.items || []).length,
  };
};

const nOfM = (n, m, verbSingular, verbPlural) =>
  `${n} of ${m} ${m === 1 ? "item" : "items"} ${n === 1 ? verbSingular : verbPlural}`;

/** Legacy cancel reason: older MRs kept it as remarks "Cancelled: <reason>" */
const cancelReasonOf = (mr) => {
  if (mr?.cancelReason) return mr.cancelReason;
  const match = /^Cancelled:\s*(.*)$/s.exec(String(mr?.remarks || ""));
  return match ? match[1].trim() : "";
};

/**
 * The notice line of an MR (doc §6.4, first match wins): { color, text, segments? } or null.
 * segments: the same sentence as text, with links ({ label, to }) for the RFQ numbers.
 * @param {Object|null} mr - the saved MR (null for a new one)
 * @param {Object|null} plan - its RFQ plan
 * @param {Object} opts - editable (the form can be edited now), jobCardNo (new MR from a Job Card),
 *   requirementOnly (the MR's own page: only the notes about the requirement itself)
 */
export const mrNotice = (mr, plan, { editable = false, jobCardNo = "", requirementOnly = false } = {}) => {
  // New MR from a Job Card: the items are the Job Card's
  if (!mr) {
    const jc = jobCardNo;
    return jc ? { color: "blue", text: `Items come from Job Plan ${jc} and can't be changed here.` } : null;
  }
  const status = mr.mrStatus;

  // 1. Cancelled
  if (status === "cancelled") {
    const name = mr.cancelledBy?.name;
    const date = formatDate(mr.cancelledAt || (mr.cancelReason || /^Cancelled:/.test(mr.remarks || "") ? mr.updatedAt : null));
    const reason = withoutFullStop(cancelReasonOf(mr));
    const who = `Cancelled${name ? ` by ${name}` : ""}${date ? ` on ${date}` : ""}`;
    return { color: "red", text: reason ? `${who}: ${reason}.` : `${who}.` };
  }

  // 2. Rejected
  if (status === "rejected") {
    const name = mr.rejectedBy?.name;
    const reason = withoutFullStop(mr.rejectionReason);
    const who = `Rejected${name ? ` by ${name}` : ""}`;
    return { color: "red", text: `${reason ? `${who}: ${reason}` : who}. Change the items and submit again.` };
  }

  // 2b. Closed: the rest is no longer needed (not on the MR's own page: closing happens after approval)
  if (status === "closed" && !requirementOnly) {
    const name = mr.closedBy?.name;
    const date = formatDate(mr.closedAt);
    const why = withoutFullStop(mr.closeReason);
    return { color: "gray", text: `Closed${name ? ` by ${name}` : ""}${date ? ` on ${date}` : ""}${why ? `: ${why}` : ""}. Nothing more is bought or reserved for it; what was already ordered can still be received and issued.` };
  }

  // 2c. The Job Card changed after this MR (worked out each time, like an SAP exception message)
  const paper = plan?.summary?.jobCardPaper;
  const open = ["draft", "pending_approval", "under_review", "approved", "partially_fulfilled", "rejected"].includes(status);
  if (paper && open && paper.excess > 0) {
    return {
      color: "orange",
      text: `The Job Plan now needs ${paper.need.toLocaleString("en-IN")} sheets of paper, but its MRs ask ${paper.requested.toLocaleString("en-IN")} (${paper.excess.toLocaleString("en-IN")} more than needed). ${requirementOnly ? "Reduce a draft MR." : "Reduce a draft MR, or close this MR once what is needed is ordered."}`,
    };
  }
  if (paper && paper.more > 0 && ["approved", "partially_fulfilled"].includes(status) && mr.mrType !== "supplementary") {
    return {
      color: "blue",
      text: `The Job Plan now needs ${paper.more.toLocaleString("en-IN")} more sheets than its MRs ask. Raise a supplementary MR for them.`,
    };
  }

  // 3. Draft Job Card MR that can be edited: its items are locked
  const jc = jobCardNoOf(mr) || jobCardNo;
  if (status === "draft" && editable && mr.jobCard && !mr.isReorder) {
    return { color: "blue", text: `Items come from Job Plan${jc ? ` ${jc}` : ""} and can't be changed here.` };
  }

  // The MR's own page stops here: stock, approval and purchasing are not its business (user decision 2026-10-22)
  if (requirementOnly || !plan) return null;
  const f = mrFlags(mr, plan);
  const m = f.totalItems;

  // Sales Order MR still waiting for its Job Card
  const waitingForJobCard = mr.origin === "sales_order" && !mr.jobCard;

  // 4-6. Waiting for the approver
  if (f.awaiting) {
    if (waitingForJobCard) return { color: "blue", text: `For ${mr.sobNo || "the Sales Order"} before its Job Plan: the full quantity will be bought and kept for this order.` };
    if (f.isAdvancePurchase) return { color: "blue", text: "Advance purchase: the full quantity will be bought." };
    if (f.shortCount === 0) return { color: "green", text: "Everything requested is in stock." };
    return {
      color: "orange",
      text: `${nOfM(f.shortCount, m, "is", "are")} short in stock. Approving sends the shortfall to purchase.`,
    };
  }

  if (!f.approvedOpen) return null;

  // Approved Sales Order MR: bought and kept for the order; issued once linked to its Job Card
  if (waitingForJobCard) {
    if (f.itemsToRfq > 0) return { color: "orange", text: `${nOfM(f.itemsToRfq, m, "is", "are")} not in an RFQ yet.` };
    return { color: "blue", text: `Kept for ${mr.sobNo || "the Sales Order"}. It is linked to the Work Order when that is made, and can then be issued.` };
  }

  // 7-9. Approved advance purchase
  if (f.isAdvancePurchase) {
    if (f.itemsToRfq > 0) return { color: "orange", text: `${nOfM(f.itemsToRfq, m, "is", "are")} not in an RFQ yet.` };
    // Quantity handed to a re-order MR after a debit note: not this MR's to receive any more
    const planLines = plan?.items || [];
    const reordered = planLines.reduce((t, i) => t + (Number(i.replacedQty) || 0), 0);
    const unitText = planLines.length === 1 && planLines[0].unit ? ` ${planLines[0].unit}` : "";
    const movedNote = reordered > 0
      ? ` ${Number(reordered).toLocaleString("en-IN", { maximumFractionDigits: 3 })}${unitText} moved to a re-order MR after a debit note.`
      : "";
    if (f.allReceived && status === "approved") return { color: "green", text: `All items have been received into stock.${movedNote}` };
    // Part arrived: say how much, so "Ordered" next to "Received" is not read as all still to come
    const lines = plan?.items || [];
    const arrived = lines.filter((i) => (Number(i.receivedQty) || 0) > 0);
    if (arrived.length) {
      if (lines.length === 1) {
        const [l] = lines;
        const qty = ownQtyOf(l);
        const got = Number(l.receivedQty) || 0;
        const fmt = (v) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 });
        return { color: "blue", text: `${fmt(got)} of ${fmt(qty)}${l.unit ? ` ${l.unit}` : ""} received into stock; ${fmt(Math.max(0, qty - got))} still to come on order.${movedNote}` };
      }
      return { color: "blue", text: `${nOfM(arrived.length, m, "is", "are")} partly or fully received into stock; the rest is on order.` };
    }
    const rfqs = plan.rfqs || [];
    if (!rfqs.length) return { color: "blue", text: "All items are in an RFQ or on order." };
    const segments = ["All items are in "];
    rfqs.forEach((r, i) => {
      if (i > 0) segments.push(i === rfqs.length - 1 ? " and " : ", ");
      segments.push({ label: r.rfqNumber, to: viewUrlOf("rfq", r._id) });
    });
    segments.push(" or on order.");
    return { color: "blue", text: segments.map((s) => (typeof s === "string" ? s : s.label)).join(""), segments };
  }

  // 10-12. Approved Job Card MR
  if (f.itemsToRfq > 0) {
    // One short line that already had receipts: say where the shortfall comes from (received vs usable in stock)
    const short = (plan?.items || []).filter((i) => (Number(i.toRfq) || 0) > 0);
    if (short.length === 1 && (Number(short[0].receivedQty) || 0) > 0) {
      const [l] = short;
      const fmt = (v) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 });
      const unit = l.unit ? ` ${l.unit}` : "";
      return { color: "orange", text: `${fmt(l.toRfq)}${unit} of ${l.itemName} short and not in an RFQ yet: ${fmt(l.receivedQty)}${unit} received, ${fmt(l.availableStock || 0)}${unit} usable in stock.` };
    }
    return { color: "orange", text: `${nOfM(f.itemsToRfq, m, "is", "are")} short and not in an RFQ yet.` };
  }
  if (f.isReadyForIssue) {
    return {
      color: "blue",
      text: f.isPartlyIssued ? "The rest is in stock and ready to issue." : "Everything is in stock and ready to issue.",
    };
  }
  if (f.isWaitingPurchase) return { color: "blue", text: "The short items are in an RFQ or on order. Issue them once they arrive." };
  return null;
};

/**
 * A debit-note re-order MR: where it comes from (the MR it re-orders for, the debit note and PO, the old RFQ whose
 * other quotes the new RFQ can reuse). Shown before the MR's own notice.
 */
export const mrReorderNote = (plan, { requirementOnly = false } = {}) => {
  const r = plan?.reorderOf;
  if (!r?.mr) return "";
  const dn = r.debitNote ? ` after debit note ${r.debitNote.debitNoteNumber}` : "";
  const po = r.purchaseOrder ? ` on ${r.purchaseOrder.poNumber}` : "";
  // The MR's own page: where the re-order comes from, not how it is bought
  const rfq = r.rfq && !requirementOnly ? ` The new RFQ can reuse the other suppliers' quotes from ${r.rfq.rfqNumber}.` : "";
  return `Re-order of ${r.mr.requisitionNo}${dn}${po}.${rfq}`;
};

/** A notice with an extra sentence in front (its colour kept; blue when there was no notice) */
export const withLeadNote = (notice, note) => {
  if (!note) return notice;
  if (!notice) return { color: "blue", text: note };
  return { ...notice, text: `${note} ${notice.text}`, ...(notice.segments ? { segments: [`${note} `, ...notice.segments] } : {}) };
};

// RFQ status badges used by the classic MR create/edit form (MaterialRequisitionForm)


/**
 * The MR's lines as they were asked (the MR's own page, user decision 2026-10-22): a substitute accepted later on the
 * buying side (RFQ / "Accept substitute") split a line into the original material and a substitute line; here the
 * substitute's quantity goes back on its original line and the substitute line is not shown. The saved MR, RFQ, PO
 * and Inventory › Review keep the real split lines.
 * @param {Array} items - the MR's saved items
 * @returns {Array} the lines as asked (same objects where nothing was substituted)
 */
export const mrItemsAsAsked = (items = []) => {
  const lines = items || [];
  const idOf = (v) => String(v?._id || v);
  const byId = new Map(lines.map((l) => [idOf(l?._id), l]));
  // A substitute of a substitute goes back to the line that was asked (followed up the chain; a loop stops it)
  const rootOf = (l) => {
    let cur = l;
    const seen = new Set();
    while (cur?.substituteOf && !seen.has(idOf(cur._id))) {
      seen.add(idOf(cur._id));
      const parent = byId.get(idOf(cur.substituteOf));
      if (!parent) return idOf(cur.substituteOf);
      cur = parent;
    }
    return idOf(cur?._id);
  };
  const moved = new Map();
  lines.forEach((l) => {
    if (!l?.substituteOf) return;
    const key = rootOf(l);
    moved.set(key, (moved.get(key) || 0) + (Number(l.quantity) || 0));
  });
  if (!moved.size) return lines;
  return lines
    .filter((l) => !l?.substituteOf)
    .map((l) => {
      const extra = moved.get(String(l._id));
      return extra ? { ...l, quantity: Math.round(((Number(l.quantity) || 0) + extra) * 1e6) / 1e6 } : l;
    });
};
