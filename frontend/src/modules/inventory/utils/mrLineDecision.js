import { formatNumber } from "../../../shared/doc";

// Per-line review of an MR: the decisions, their rules (the same as the server's) and the payload
export const LINE_DECISIONS = [
  { key: "approved", label: "Approve", colorScheme: "green" },
  { key: "hold", label: "Hold", colorScheme: "orange" },
  { key: "rejected", label: "Reject", colorScheme: "red" },
];

export const asked = (row) => Number(row.quantity) || 0;
export const approvedOf = (d, row) => (d.approvedQty === undefined || d.approvedQty === null || d.approvedQty === "" ? asked(row) : Number(d.approvedQty));
export const isCut = (d, row) => d.decision === "approved" && approvedOf(d, row) < asked(row) - 1e-9;

/** What is wrong with an approved quantity, at once while typing (0 / negative, or more than asked), or "" */
export const qtyError = (d, row) => {
  if (d?.decision !== "approved") return "";
  if (d.approvedQty === undefined || d.approvedQty === null || d.approvedQty === "") return "";
  const qty = Number(d.approvedQty);
  if (!Number.isFinite(qty) || !(qty > 0)) return "Approve more than 0, or reject the item";
  if (qty > asked(row) + 1e-9) return `More than the ${formatNumber(asked(row))} asked`;
  return "";
};

/** What is wrong with one line's decision, or "" (the same rules as the server) */
export const decisionError = (d, row) => {
  if (!d?.decision) return "Choose Approve, Hold or Reject";
  const reason = String(d.reason || "").trim();
  if (d.decision === "approved") {
    const qty = approvedOf(d, row);
    if (!(qty > 0)) return "Approve more than 0, or reject the item";
    if (qty > asked(row) + 1e-9) return `More than the ${formatNumber(asked(row))} asked`;
    if (isCut(d, row) && reason.length < 5) return "Give the reason for approving less";
    return "";
  }
  if (d.decision === "rejected" && reason.length < 5) return "Give the reason for rejecting it";
  return "";
};

/** The payload line for the server */
export const decisionPayload = (lineId, d, row) => ({
  lineId,
  decision: d.decision,
  ...(isCut(d, row) ? { approvedQty: approvedOf(d, row) } : {}),
  ...(d.decision !== "hold" && String(d.reason || "").trim() ? { reason: String(d.reason).trim() } : {}),
});

/** Counts for the confirm dialog: "2 approved (1 for less), 1 on hold, 1 rejected" */
export const decisionSummary = (rows, decisions) => {
  const c = { approved: 0, cut: 0, hold: 0, rejected: 0 };
  rows.forEach((row) => {
    const d = decisions[String(row._id)];
    if (!d) return;
    c[d.decision] += 1;
    if (isCut(d, row)) c.cut += 1;
  });
  return [
    c.approved && `${c.approved} approved${c.cut ? ` (${c.cut} for less)` : ""}`,
    c.hold && `${c.hold} on hold`,
    c.rejected && `${c.rejected} rejected`,
  ].filter(Boolean).join(", ");
};

/** What is wrong with one rejected line's choice, or "" (a resubmitted quantity must be above 0) */
export const rejectedChoiceError = (choice) => {
  if (!choice?.action) return "Choose Resubmit or Accept rejection";
  if (choice.action === "resubmit") {
    const qty = Number(choice.quantity);
    if (choice.quantity === "" || !Number.isFinite(qty) || !(qty > 0)) return "Enter a quantity above 0";
  }
  return "";
};

// ---------------------------------------------------------------- Edit decisions (Review, an approved MR)

const round6 = (n) => Math.round(Number(n) * 1e6) / 1e6;

/**
 * The line's decision as it stands, where Edit decisions starts from (user decision 2026-10-25): approved (approved
 * less: the quantity it counts for now), on hold or rejected; a resubmitted / sent-back line: nothing chosen. A line
 * approved before line review has no decision: approved. The reason starts empty (a change asks its own).
 */
export const currentDecisionOf = (row) => {
  const r = row?.review || {};
  if (r.decision === "pending") return {};
  if (r.decision === "hold" || r.decision === "rejected") return { decision: r.decision };
  const qty = asked(row);
  const approved = r.decision === "approved" && r.approvedQty !== undefined && r.approvedQty !== null && r.approvedQty !== ""
    ? Math.min(qty, round6(Number(r.approvedQty) - Math.max(0, (Number(r.askedQty) || qty) - qty)))
    : qty;
  return approved < qty - 1e-9 ? { decision: "approved", approvedQty: approved } : { decision: "approved" };
};

/** Changed from where it stands (approved: for another quantity); a resubmitted line once a decision is chosen */
export const isDecisionChanged = (d, initial, row) => {
  if (!d?.decision) return false;
  if (!initial?.decision || d.decision !== initial.decision) return true;
  return d.decision === "approved" && Math.abs(approvedOf(d, row) - approvedOf(initial, row)) > 1e-9;
};

/** A changed line needs its reason: hold / reject / approve less (a resubmitted line put on hold: none, as at a first review) */
export const editDecisionError = (d, initial, row) => {
  if (!isDecisionChanged(d, initial, row)) return "";
  const base = decisionError(d, row);
  if (base) return base;
  if (d.decision === "hold" && row?.review?.decision !== "pending" && String(d.reason || "").trim().length < 5) return "Give the reason for putting it on hold";
  return "";
};

/** The payload line for PUT …/review-lines/edit (a hold keeps its reason) */
export const editDecisionPayload = (lineId, d, row) => ({
  lineId,
  decision: d.decision,
  ...(isCut(d, row) ? { approvedQty: approvedOf(d, row) } : {}),
  ...(String(d.reason || "").trim() ? { reason: String(d.reason).trim() } : {}),
});
