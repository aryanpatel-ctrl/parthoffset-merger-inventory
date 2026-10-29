/**
 * Per-line review of a Material Requisition (SAP item-wise release / PeopleSoft line approval): the approver
 * approves, rejects or holds each line, and may approve less than was asked. The one place that says what a
 * decision means for the quantities, used by planning, reservation, issue, completion and RFQ / PO checks:
 *  - allowedQty: what the line counts for: the asked quantity, the approved quantity when the approver cut it,
 *    0 when rejected. A line on hold keeps its quantity: its stock reservation stays while buying waits.
 *  - isOnHold: nothing is bought for it (no RFQ / PO) until the approver releases it.
 * Lines without a decision (MRs from before line review) count in full. A substitute accepted after the decision
 * leaves the decision as it was (asked / approved) and lowers the line's quantity; allowedQty takes the moved part off.
 * After a rejection (SAP item-wise release, user decision 2026-10-23) the requester either accepts it (the line is
 * dropped) or changes the line and resubmits it: decision "pending", waiting for the approver again (like a hold:
 * its quantity counts, nothing is bought). An approved line is bought only once sent for RFQ (rfqSendPending).
 */
const DECISIONS = ['approved', 'rejected', 'hold'];

const decisionOf = (line) => line?.review?.decision || null;

/**
 * The quantity a decision was taken on: review.askedQty (saved with the decision since 2026-10-24), else the line's
 * quantity (decisions saved before it, and lines nobody decided)
 */
const askedAtDecision = (line) => {
  const asked = line?.review?.askedQty;
  return asked !== undefined && asked !== null && Number.isFinite(Number(asked)) ? Number(asked) : Number(line?.quantity) || 0;
};

/**
 * Taken off the line as a substitute after the decision (point-in-time rule, 2026-10-24): the decision keeps its
 * figures (asked, approved) and the line's quantity is what is left, so the part moved is asked at the decision less
 * the quantity now. Decisions saved before askedQty existed: 0 (their approvedQty was lowered with the split)
 */
const substitutedQty = (line) => {
  const asked = line?.review?.askedQty;
  if (asked === undefined || asked === null || !Number.isFinite(Number(asked))) return 0;
  return Math.max(0, Math.round((Number(asked) - (Number(line?.quantity) || 0)) * 1e6) / 1e6);
};

const allowedQty = (line) => {
  const qty = Number(line?.quantity) || 0;
  const decision = decisionOf(line);
  if (decision === 'rejected') return 0;
  const approved = line?.review?.approvedQty;
  // Approved for less: what was approved, less what went to a substitute since (never more than the line has left)
  return decision === 'approved' && approved !== undefined && approved !== null && Number.isFinite(Number(approved))
    ? Math.max(0, Math.min(qty, Math.round((Number(approved) - substitutedQty(line)) * 1e6) / 1e6))
    : qty;
};

const isOnHold = (line) => decisionOf(line) === 'hold';
/** Resubmitted after a rejection: waiting for the approver's review again */
const isPendingReview = (line) => decisionOf(line) === 'pending';
/** Not decided (on hold, or resubmitted): nothing is bought or issued for it */
const isBlocked = (line) => isOnHold(line) || isPendingReview(line);
/** Rejected and not yet accepted or resubmitted by the requester */
const isRejectedOpen = (line) => decisionOf(line) === 'rejected' && !line?.review?.rejectionAccepted;
/** Approved, not sent for RFQ yet */
const isSendPending = (line) => line?.rfqSendPending === true;

/**
 * Approved, never sent for RFQ, and nothing to buy when it was decided (stock covered it then): it did not wait for a
 * Send for RFQ. If it needs buying later (that stock went to an older MR), it waits for a Send for RFQ like any
 * approved line (needsSendAgain), never straight to the RFQ list.
 * rfqSentAt is the Send for RFQ of the line's CURRENT decision: the MR service clears it whenever the line is decided
 * again (review, release, edit decisions, approve, resubmit) or taken back (send back, undo send), so a Send of an
 * earlier decision never puts the line on the RFQ list by itself
 */
const coveredAtReview = (line) => decisionOf(line) !== 'rejected' && !isBlocked(line) && !isSendPending(line)
  && !line?.rfqSentAt && line?.stockAtReview?.toRfq !== undefined && line?.stockAtReview?.toRfq !== null && Number(line.stockAtReview.toRfq) <= 0;

/** Covered by stock at its review and something to buy now (toBuy, from the plan): waits for its Send for RFQ */
const needsSendAgain = (line, toBuy) => coveredAtReview(line) && Number(toBuy) > 1e-9;

/**
 * A line's rejection history (rejectionLog). Lines decided before the log existed get theirs from the review fields:
 * a rejection (reason), or a resubmit after one (previous reason, then resubmitted)
 */
const rejectionTrail = (line) => {
  const log = line?.rejectionLog;
  if (Array.isArray(log) && log.length) return log.map((e) => (e?.toObject ? e.toObject() : { ...e }));
  const r = line?.review || {};
  if (r.decision === 'rejected') return [{ event: 'rejected', at: r.at, by: r.by, reason: r.reason }];
  if (r.decision === 'pending') {
    return [{ event: 'rejected', reason: r.previousReason }, { event: 'resubmitted', at: r.resubmittedAt, by: r.resubmittedBy, quantityTo: line.quantity }];
  }
  return [];
};

/** The MR-level counters kept in step with the lines (lists, review queue, MR status word) */
const lineFlags = (items = [], { approved = true } = {}) => ({
  awaitingRfqSend: items.some(isSendPending),
  rejectedOpen: approved ? items.filter(isRejectedOpen).length : 0,
  linesInReview: items.filter(isPendingReview).length,
});

/** Why a line cannot be bought now (RFQ / PO): on hold or rejected; null when it can */
const buyBlock = (mr, index) => {
  const line = mr?.items?.[index];
  const decision = decisionOf(line);
  if (decision === 'hold') {
    return `"${line.itemName}" on ${mr.requisitionNo} is on hold${line.review.reason ? ` (${line.review.reason})` : ''}; it cannot be bought until the approver releases it.`;
  }
  if (decision === 'rejected') return `"${line.itemName}" on ${mr.requisitionNo} was rejected by the approver; it cannot be bought.`;
  if (decision === 'pending') return `"${line.itemName}" on ${mr.requisitionNo} was changed after a rejection and is waiting for the approver's review; it cannot be bought yet.`;
  if (isSendPending(line)) return `"${line.itemName}" on ${mr.requisitionNo} is approved but not sent for RFQ yet (Inventory › Review).`;
  return null;
};

/** Counts for notices and history: { approved, cut, rejected, hold } */
const countsOf = (items = []) => items.reduce((c, line) => {
  const decision = decisionOf(line);
  if (decision === 'rejected') c.rejected += 1;
  else if (decision === 'hold') c.hold += 1;
  else if (decision === 'pending') c.pending += 1;
  else {
    c.approved += 1;
    if (allowedQty(line) < (Number(line.quantity) || 0)) c.cut += 1;
  }
  return c;
}, { approved: 0, cut: 0, rejected: 0, hold: 0, pending: 0 });

module.exports = {
  DECISIONS, decisionOf, allowedQty, askedAtDecision, substitutedQty, isOnHold, isPendingReview, isBlocked, isRejectedOpen, isSendPending, lineFlags, buyBlock, countsOf,
  rejectionTrail, coveredAtReview, needsSendAgain,
};
