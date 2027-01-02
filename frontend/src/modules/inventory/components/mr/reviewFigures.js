/**
 * The decision on an MR line as it was taken (point-in-time rule, user decision 2026-10-24; the server's
 * services/mrLineReview.js): a substitute accepted later lowers the line's quantity, never the decision's asked /
 * approved figures; what the line counts for now is derived from them.
 */
import { formatDateTime } from "../../../../shared/doc";

const isNum = (v) => v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v));

/** The quantity the decision was taken on: review.askedQty (saved with it), else the line's quantity */
export const askedAtDecision = (row) => (isNum(row?.review?.askedQty) ? Number(row.review.askedQty) : Number(row?.quantity) || 0);

/** Taken off the line as a substitute after the decision (0 for decisions saved before askedQty existed) */
export const substitutedQty = (row) => (isNum(row?.review?.askedQty)
  ? Math.max(0, Math.round((Number(row.review.askedQty) - (Number(row?.quantity) || 0)) * 1e6) / 1e6)
  : 0);

/** What the line counts for now: asked (what is left after a substitute), approved less the substitute when cut, 0 when rejected */
export const allowedNow = (row) => {
  const qty = Number(row?.quantity) || 0;
  const r = row?.review || {};
  if (r.decision === "rejected") return 0;
  return r.decision === "approved" && isNum(r.approvedQty)
    ? Math.max(0, Math.min(qty, Number(r.approvedQty) - substitutedQty(row)))
    : qty;
};

/** Approved for less than asked (by the decision itself, not by a later substitute) */
export const isCutAtDecision = (row) => row?.review?.decision === "approved" && isNum(row.review.approvedQty)
  && Number(row.review.approvedQty) < askedAtDecision(row) - 1e-9;

/**
 * Available / To RFQ of a line in Inventory › Review, and when they are from:
 *  - kind "review": saved with the decision (stockAtReview), at = its time
 *  - kind "substitute": a substitute line's own figures, saved when the substitute was accepted
 *  - kind "now": not decided yet (or decided before the figures were saved): from the stock now, what the line
 *    counts for less what was issued, less the usable stock and what is already coming (an advance purchase buys
 *    its full quantity; the shortage of an item bought for stock (inks, glue) is on the Low stock list, never to RFQ)
 * RFQs and POs raised later do not lower them.
 * @returns {{ available: number|null, toRfq: number|null, kind: "review"|"substitute"|"now", at: string|null }}
 */
export const reviewFigures = (r, advance) => {
  // A resubmitted line is undecided again: today's figures, not the ones saved with its rejection
  const saved = r.review?.decision === "pending" ? null : r.stockAtReview;
  if (saved && isNum(saved.toRfq)) {
    return { available: Number(saved.available) || 0, toRfq: Number(saved.toRfq) || 0, kind: saved.step === "substitute" ? "substitute" : "review", at: saved.at || null };
  }
  if (r.availableStock === undefined || r.availableStock === null) return { available: null, toRfq: null, kind: "now", at: null };
  const open = Math.max(0, (isNum(r.chosenQty) ? Number(r.chosenQty) : allowedNow(r)) - (Number(r.issuedQty) || 0));
  const available = Math.max(0, Number(r.availableStock) || 0);
  return { available, toRfq: advance ? open : Number(r.onBuyingList) > 0 ? 0 : Math.max(0, open - available - (Number(r.comingQty) || 0)), kind: "now", at: null };
};

/** "at review · 23 Oct 2026, 10:15 am" / "at substitute · …" / "now" */
export const figuresWhen = (f, { short = false } = {}) => {
  if (!f || f.kind === "now") return "now";
  const word = f.kind === "substitute" ? "at substitute" : "at review";
  return short || !f.at ? word : `${word} · ${formatDateTime(f.at)}`;
};

/**
 * Projected stock of the line's item without this MR (user decision 2026-10-26), next to Available in Inventory ›
 * Review: frozen with the decision (stockAtReview.projected, in the line's unit, and its breakdown in the item's stock
 * unit), else the live figure of the RFQ plan (kind "now", with the documents behind each figure). A decision saved
 * before the projected stock existed shows the live figure, said to be "now".
 * @returns {{ value: number|null, breakdown: Object|null, unit: string, kind: "review"|"substitute"|"now", at: string|null }}
 */
export const projectedFigure = (r) => {
  const saved = r.review?.decision === "pending" ? null : r.stockAtReview;
  if (saved && isNum(saved.projected)) {
    return {
      value: Number(saved.projected), breakdown: saved.projection || null, unit: saved.projection?.unit || r.unit || "",
      kind: saved.step === "substitute" ? "substitute" : "review", at: saved.at || null,
    };
  }
  const live = r.projected;
  if (!live || !isNum(live.inLineUnit)) return { value: null, breakdown: null, unit: r.unit || "", kind: "now", at: null };
  return { value: Number(live.inLineUnit), breakdown: live, unit: live.unit || r.unit || "", kind: "now", at: null };
};
