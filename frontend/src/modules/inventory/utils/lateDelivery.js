/**
 * Late delivery against the MR's "Required by": a PO whose date (promised by the supplier, else expected) is after
 * the date its MR needs the goods. Shown on the PO and on the MR as an extra sentence on the notice line.
 */
import { formatDate, plural } from "../../../shared/doc/format.js";
import { dayNumber } from "../../../utils/companyTime.js";

// Whole calendar days in India time
const istDay = (d) => dayNumber(d);
/** Days `a` is after `b` (0 when either is missing) */
export const daysAfter = (a, b) => (a && b ? istDay(a) - istDay(b) : 0);

const STILL_DELIVERING = ["draft", "pending_approval", "approved", "sent_to_vendor", "acknowledged", "partially_received", "supplier_rejected"];

/** PO page: "Delivers 30 Oct 2026, 2 days after MR-2026-0001 needs it (28 Oct 2026)." or "" */
export const poLateNote = (po) => {
  if (!po || !STILL_DELIVERING.includes(po.poStatus)) return "";
  const delivers = po.confirmedDeliveryDate || po.expectedDeliveryDate;
  const mrs = [po.materialRequisition, ...(po.materialRequisitions || [])].filter((m) => m && typeof m === "object" && m.requiredDate);
  const neededBy = mrs.sort((a, b) => new Date(a.requiredDate) - new Date(b.requiredDate))[0];
  const late = neededBy ? daysAfter(delivers, neededBy.requiredDate) : 0;
  if (late <= 0) return "";
  return `Delivers ${formatDate(delivers)}, ${plural(late, "day")} after ${neededBy.requisitionNo || "its MR"} needs it (${formatDate(neededBy.requiredDate)}).`;
};

/** MR page, from plan.summary.latePos: "PO-2026-0001 arrives 30 Oct 2026, 2 days after Required by (28 Oct 2026)." */
export const mrLateNote = (mr, plan) => {
  const late = plan?.summary?.latePos || [];
  if (!late.length || !mr?.requiredDate) return "";
  return late.map((p) => `${p.poNumber} arrives ${formatDate(p.date)}, ${plural(p.daysLate, "day")} after Required by (${formatDate(mr.requiredDate)}).`).join(" ");
};

/** The notice with the late sentence added (orange unless it was already red) */
/**
 * Overdue PO (user decision 2026-10-24), from the server's po.overdue: "Overdue: due 21 Oct 2026, 3 days late; goods
 * still to come. Last reminded 22 Oct 2026." or "".
 */
export const poOverdueNote = (po) => {
  if (!po?.overdue) return "";
  const last = [...(po.communicationLog || [])].reverse().find((e) => /^delivery_reminder_(sent|noted)$/.test(e?.type));
  return `Overdue: due ${formatDate(po.overdue.dueDate)}, ${plural(po.overdue.daysLate, "day")} late; goods still to come.${last ? ` Last reminded ${formatDate(last.at || last.createdAt)}.` : " Click Edit, then Remind supplier."}`;
};
/** The notice with the overdue sentence first, in red */
export const withOverdueNote = (notice, po) => {
  const note = poOverdueNote(po);
  if (!note) return notice;
  if (!notice) return { color: "red", text: note };
  return { ...notice, color: "red", text: `${note} ${notice.text}`, ...(notice.segments ? { segments: [`${note} `, ...notice.segments] } : {}) };
};

export const withLateNote = (notice, note) => {
  if (!note) return notice;
  if (!notice) return { color: "orange", text: note };
  return {
    ...notice,
    color: notice.color === "red" ? "red" : "orange",
    text: `${notice.text} ${note}`,
    ...(notice.segments ? { segments: [...notice.segments, ` ${note}`] } : {}),
  };
};

/**
 * Lines bought for a job (or an MR) since cancelled, still due: what the buyer may do, by the PO's state. Nothing is
 * cancelled for them; left as it is, the goods come in as free stock
 */
export const poJobCancelledNote = (po) => {
  const open = (po?.items || []).filter((l) => l.jobCancelled && (Number(l.pendingQty) || 0) > 0 && l.lineStatus !== "cancelled");
  if (!open.length) return null;
  const what = open.map((l) => `line ${l.lineNo} (${l.itemName}, ${Number(l.pendingQty).toLocaleString("en-IN")} ${l.unit || ""} due) was for ${l.jobCancelled.job || l.jobCancelled.mr || "a requirement"}`.replace(" )", ")")).join("; ");
  const status = po.poStatus || "draft";
  const lines = (po.items || []).filter((l) => (Number(l.pendingQty) || 0) > 0);
  const all = lines.length === open.length;
  const how = status === "partially_received" ? "Close those lines short (Close short…)"
    : status === "draft" || status === "pending_approval" ? "Take those lines off before it is sent"
    : all ? "Cancel the PO (nothing of it is still needed)"
    : "Revise the PO to take those lines off (Revise…)";
  return `Its job is cancelled: ${what}. ${how}, or let the goods come in as free stock.`;
};

export const withJobCancelledNote = (notice, po) => {
  const note = poJobCancelledNote(po);
  if (!note) return notice;
  if (!notice) return { color: "orange", text: note };
  return { ...notice, color: notice.color === "red" ? "red" : "orange", text: `${note} ${notice.text}`, ...(notice.segments ? { segments: [`${note} `, ...notice.segments] } : {}) };
};
