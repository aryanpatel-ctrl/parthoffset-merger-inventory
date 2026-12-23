/**
 * The timeline's words (DocTimeline.jsx; Frappe: version_timeline_content_builder.js), as plain functions so a node
 * smoke test reads them (npm run test:timeline). Each entry is one sentence after the person's name:
 *   created this · created this from MR-2026-0012
 *   submitted this · sent this for RFQ · cancelled this · restored this        (the lifecycle action's own label)
 *   changed Rate from 14 to 14.5, Freight from 0 to 500 and 2 more
 *   added line 3: Gum tape (Quantity 20) to Items · removed line 2 … from Items · changed Quantity of line 1 … from 1,000 to 1,200
 *   entered 4,800 Sheets good, 120 Sheets waste (entry 5) · reversed entry 5 … (the event's own words)
 *   printed this · emailed "PO-2026-0004" to a@b.in · attached spec.pdf · made PO-2026-0004
 */
import { formatDate, formatNumber } from "./format.js";

const IRREGULAR = { send: "sent", hold: "held", make: "made", put: "put", set: "set", stop: "stopped", run: "ran", take: "took", give: "gave", get: "got", begin: "began", split: "split", ship: "shipped", plan: "planned", drop: "dropped", submit: "submitted", resubmit: "resubmitted", commit: "committed", admit: "admitted", permit: "permitted", omit: "omitted", refer: "referred", transfer: "transferred" };

/** "Submit" → "submitted", "Approve" → "approved", "Send" → "sent", "Reopen" → "reopened", "Cancel" → "cancelled" */
export const pastTense = (word) => {
  const w = String(word || "").toLowerCase();
  if (!w) return "";
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (w === "cancel") return "cancelled";
  if (w.endsWith("e")) return `${w}d`;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ied`;
  return `${w}ed`;
};

/** A field name with no label (older history rows): "deliveryDate" → "Delivery date", "freight_charges" → "Freight charges" */
export const humanize = (field) => {
  const s = String(field || "").replace(/[_.]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A value as words: a number grouped, a date as a date, blank as "empty", yes / no; an id, a list or an object can't
 * be said (null: the sentence names the field only)
 */
export const valueText = (value) => {
  if (value === null || value === undefined || value === "") return "empty";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "string") {
    if (UUID.test(value)) return null;
    if (ISO_DAY.test(value) || ISO_TIME.test(value)) return formatDate(value);
    return value.replace(/_/g, " ");
  }
  return null;
};

/** A status as words: "partially_received" → "Partially received" */
export const statusText = (status) => humanize(status);

/** One field change as words: "Rate from 14 to 14.5"; "Delivery date to 16 Nov 2026"; "Remarks" when it can't be said */
const fieldWords = (c) => {
  const label = c.label || humanize(c.field);
  const from = valueText(c.from);
  const to = valueText(c.to);
  if (from === null || to === null) return label;
  if (from === "empty") return `${label} to ${to}`;
  return `${label} from ${from} to ${to}`;
};

/** A line's change as words */
const rowWords = (c) => {
  if (c.op === "added") return `added ${c.row}${c.to ? ` (${c.to})` : ""} to ${c.table}`;
  if (c.op === "removed") return `removed ${c.row}${c.from ? ` (${c.from})` : ""} from ${c.table}`;
  const from = valueText(c.from);
  const to = valueText(c.to);
  return from === null || to === null ? `changed ${c.label} of ${c.row}` : `changed ${c.label} of ${c.row} from ${from} to ${to}`;
};

/**
 * A save's changes as phrases: the header fields first as one "changed A from x to y, B …", then one phrase per line
 * change. The status and number of a lifecycle step are said by the step, not here
 */
export const changePhrases = (changes = []) => {
  const fields = changes.filter((c) => !c.op && c.field !== "status" && c.field !== "number");
  const rows = changes.filter((c) => c.op);
  const out = [];
  if (fields.length) out.push(...fields.map((c, i) => (i === 0 ? `changed ${fieldWords(c)}` : fieldWords(c))));
  out.push(...rows.map(rowWords));
  return out;
};

/** Phrases joined: "a, b and c"; past `max`, "and N more" (shown in full when asked) */
export const joinPhrases = (phrases, max = 3) => {
  const shown = phrases.slice(0, max);
  const more = phrases.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length <= 1) return shown[0] || "";
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
};

const PREPOSITION = /^(for|to|on|from|back|as|into|in|with|at|off|up|out|over|under)\b/;

/** The step's words: its action's label ("Send for RFQ" → "sent this for RFQ"); an older row's status change */
export const stepWords = (entry) => {
  const label = entry.actionLabel || (entry.action && entry.action !== entry.kind ? entry.action : "");
  const status = (entry.changes || []).find((c) => c.field === "status");
  // A step named by the status it moves to (a Subcontracting Order following its goods: "partially received") is
  // said as the move, never made past again ("partiallied received", ERP deep dive 2026-12-22)
  if (label && status && humanize(label).toLowerCase() === statusText(status.to).toLowerCase()) return `moved this to ${statusText(status.to)}`;
  if (label) {
    const [first, ...rest] = String(label).replace(/_/g, " ").split(/\s+/);
    const tail = rest.join(" ").toLowerCase().replace(/\brfq\b/g, "RFQ").replace(/\bpo\b/g, "PO").replace(/\bqc\b/g, "QC");
    // "this" before a preposition ("sent this for RFQ", "put this on hold"); else the label's own words ("received all")
    if (!tail) return `${pastTense(first)} this`;
    return PREPOSITION.test(tail) ? `${pastTense(first)} this ${tail}` : `${pastTense(first)} ${tail}`;
  }
  if (entry.kind === "cancel") return "cancelled this";
  return status ? `moved this from ${statusText(status.from)} to ${statusText(status.to)}` : "changed this";
};

/**
 * The whole sentence after the name, and the linked document's label when the sentence ends on one ("created this
 * from" + MR-2026-0012, "made" + PO-2026-0004)
 */
export const entryWords = (entry, { expanded = false } = {}) => {
  switch (entry.kind) {
    case "created": return { text: entry.link ? "created this from" : "created this", link: entry.link || null };
    case "transition":
    case "cancel": return { text: entry.kind === "cancel" ? "cancelled this" : stepWords(entry), link: null };
    case "update": {
      const phrases = changePhrases(entry.changes);
      return { text: phrases.length ? joinPhrases(phrases, expanded ? phrases.length : 3) : "edited this", link: null, more: Math.max(0, phrases.length - 3) };
    }
    case "event": return { text: entry.text || humanize(entry.action) || "did something on this", link: null };
    case "print": return { text: "printed this", link: null };
    case "comment": return { text: "commented", link: null };
    case "email": return { text: `emailed "${entry.text}" to ${entry.reason}${entry.state === "failed" ? " (not sent)" : ""}`, link: null };
    case "whatsapp": return { text: `sent "${entry.text}" on WhatsApp to ${entry.reason}${entry.state === "failed" ? " (not sent)" : ""}`, link: null };
    case "attachment": return { text: `attached ${entry.text}`, link: null };
    case "made": return { text: "made", link: entry.link || null };
    case "delete": return { text: "deleted this", link: null };
    default: return { text: humanize(entry.kind), link: null };
  }
};

/** The workflow-level entries (Frappe's "Show all activity" off): steps, creation, comments, what was made */
export const MAJOR_KINDS = ["created", "transition", "cancel", "comment", "made", "event"];
