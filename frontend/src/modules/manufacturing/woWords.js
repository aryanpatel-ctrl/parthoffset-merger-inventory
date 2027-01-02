/** The Work Order's words and colours (its list tabs and badges; the Job Sheet list's look) */
export const WO_TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["created", "material_pending", "ready_to_schedule", "released", "running", "completed", "closed", "cancelled"] },
  created: { label: "Created", color: "#F6AD55", statuses: ["created"] },
  material_pending: { label: "Material pending", color: "#8950FC", statuses: ["material_pending"] },
  ready_to_schedule: { label: "Ready to schedule", color: "#1BC5BD", statuses: ["ready_to_schedule"] },
  released: { label: "Released", color: "#0BB783", statuses: ["released"] },
  running: { label: "Running", color: "#3699FF", statuses: ["running"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
  closed: { label: "Closed", color: "#0BB783", statuses: ["closed"] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
};
export const PRIORITY_WORDS = { normal: "Normal", high: "High", urgent: "Urgent" };
/** An MR line's status as the work order shows it (no stock figures) */
export const LINE_TABS = {
  Open: { label: "Open", color: "#F6AD55" },
  Decided: { label: "Decided", color: "#3699FF" },
  "Sent for RFQ": { label: "Sent for RFQ", color: "#3699FF" },
  "On Buying List": { label: "On Buying List", color: "#3699FF" },
  "On the way": { label: "On the way", color: "#8950FC" },
  "Part reserved": { label: "Part reserved", color: "#FFA800" },
  "Fully reserved": { label: "Fully reserved", color: "#1BC5BD" },
  Issued: { label: "Issued", color: "#0BB783" },
  // Another paper taken in its place (Review › Stock ▸)
  "Other paper used": { label: "Other paper used", color: "#7E8299" },
  // A closed MR: a line it never gave out (or a floor item the job never used)
  "Not issued": { label: "Not issued", color: "#7E8299" },
  "Not used": { label: "Not used", color: "#7E8299" },
  Held: { label: "Held", color: "#8950FC" },
  Rejected: { label: "Rejected", color: "#F64E60" },
};
/** A Process Approval step's page, by its kind */
export const STEP_PAGES = { printing_plate: "printing-plate", coating_plate: "coating-plate", die_drawing: "die-drawing", foils: "foils", emboss: "emboss" };
/** Tooling Requests (PDF pages 3, 19): the tabs, each state's colour, and the right that raises a kind's request */
export const TOOL_TABS = {
  all: { label: "All", color: "#275B9B" },
  to_request: { label: "To request", color: "#F64E60" },
  in_progress: { label: "In the works", color: "#8950FC" },
  not_ready: { label: "Made, not ready", color: "#FFA800" },
  ready: { label: "Ready", color: "#1BC5BD" },
};
export const TOOL_STATE_COLOURS = {
  not_requested: "#F64E60", requested: "#F6AD55", with_vendor: "#8950FC", to_review: "#3699FF", correction: "#F64E60",
  not_registered: "#FFA800", inspect: "#FFA800", issued: "#6c757d", damaged: "#F64E60", retired: "#6c757d", ready: "#1BC5BD",
};
export const STEP_RIGHTS = { printing_plate: "printingPlate", coating_plate: "coatingPlate", die_drawing: "dieDrawing", foils: "foils", emboss: "emboss" };
/** The Shop Floor (PDF pages 10-11): its tabs and each operation's state colour */
export const FLOOR_TABS = {
  all: { label: "All", color: "#275B9B" },
  schedule: { label: "To schedule", color: "#8950FC" },
  ready: { label: "Ready", color: "#1BC5BD" },
  waiting: { label: "Waiting", color: "#F6AD55" },
  running: { label: "Running", color: "#3699FF" },
  done: { label: "Done", color: "#0BB783" },
};
export const floorStateColour = (state = "") =>
  state === "Placed" ? "#8950FC" : state === "Rejected" ? "#F64E60" : state === "Ready" ? "#1BC5BD" : ["Running", "Make Ready"].includes(state) ? "#3699FF" : ["Make Ready done", "To count"].includes(state) ? "#1BC5BD" : state === "Counted" ? "#F6AD55" : state === "With QC" ? "#F6AD55" : state.startsWith("Paused") ? "#FFA800" : state === "Done" ? "#0BB783" : "#6c757d";

/** The In-process QC page's tabs (step 9): QC's queue of first sheets and lots */
export const QC_TABS = {
  all: { label: "All", color: "#275B9B" },
  waiting: { label: "Waiting for QC", color: "#F6AD55" },
  held: { label: "Held", color: "#FFA800" },
  rework: { label: "Rework", color: "#8950FC" },
  // Rejected sheets waiting for QC's decision (owner 2026-12-26)
  rejected: { label: "Rejected: to decide", color: "#F64E60" },
  done: { label: "Done", color: "#0BB783" },
};
export const qcTabColour = (tab = "") => QC_TABS[tab]?.color || "#6c757d";

/** Job work orders (step 10; PDF page 13): the list's tabs and each status's colour */
export const JWO_TABS = {
  all: { label: "All", color: "#275B9B" },
  draft: { label: "Draft", color: "#6c757d" },
  challan: { label: "Challan", color: "#3699FF" },
  inward: { label: "Inward Receipt", color: "#8950FC" },
  closed: { label: "Closed", color: "#0BB783" },
  cancelled: { label: "Cancelled", color: "#F64E60" },
};
export const jwoColour = (status = "") => (status === "sent" ? "#3699FF" : JWO_TABS[status]?.color || "#6c757d");

/** Machine breakdowns (step 11; PDF page 14): Open > Under repair > Tested > Released > Closed */
export const DOWNTIME_TABS = {
  all: { label: "All", color: "#275B9B" },
  open: { label: "Open", color: "#F64E60" },
  under_repair: { label: "Under repair", color: "#FFA800" },
  tested: { label: "Tested", color: "#8950FC" },
  released: { label: "Released", color: "#1BC5BD" },
  closed: { label: "Closed", color: "#0BB783" },
  cancelled: { label: "Cancelled", color: "#6c757d" },
};
export const downtimeColour = (status = "") => DOWNTIME_TABS[status]?.color || "#6c757d";
/** Planned Maintenance: a time a machine is kept free, then done or cancelled */
export const MAINTENANCE_TABS = {
  planned: { label: "Planned", color: "#FFA800" },
  done: { label: "Done", color: "#0BB783" },
  cancelled: { label: "Cancelled", color: "#6c757d" },
  all: { label: "All", color: "#275B9B" },
};
export const maintenanceColour = (status = "") => MAINTENANCE_TABS[status]?.color || "#6c757d";
/** CAPA: corrective and preventive action records */
export const CAPA_TABS = {
  open: { label: "Open", color: "#FFA800" },
  overdue: { label: "Overdue", color: "#F64E60" },
  done: { label: "Done", color: "#0BB783" },
  cancelled: { label: "Cancelled", color: "#6c757d" },
  all: { label: "All", color: "#275B9B" },
};
/** The Scrap Yard: scrap in (Scrap Notes), out (Scrap Sales), cancelled */
export const SCRAP_TABS = {
  all: { label: "All", color: "#275B9B" },
  in: { label: "In", color: "#FFA800" },
  out: { label: "Sold", color: "#0BB783" },
  cancelled: { label: "Cancelled", color: "#6c757d" },
};
/** Reusable Waste: lots with sheets still there, lots used up */
export const REUSABLE_TABS = {
  there: { label: "There", color: "#FFA800" },
  used: { label: "Used up", color: "#6c757d" },
  all: { label: "All", color: "#275B9B" },
};
/** Work in Process: where what lies between the steps stands */
export const WIP_TABS = {
  all: { label: "All", color: "#275B9B" },
  passed: { label: "Waiting for the next step", color: "#275B9B" },
  withQc: { label: "With QC", color: "#8950FC" },
  rework: { label: "In rework", color: "#FFA800" },
  rejected: { label: "Rejected, to decide", color: "#F64E60" },
  outside: { label: "At a job worker", color: "#D97706" },
};
export const capaColour = (status = "") => CAPA_TABS[status]?.color || "#6c757d";
/** Seconds as h:mm:ss (a running clock), or in words for a report: 1 h 5 min, 4 min, 20 s */
export const clockWords = (s = 0) => { const t = Math.max(0, Math.floor(s)); return `${Math.floor(t / 3600) ? `${Math.floor(t / 3600)}:` : ""}${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
export const timeWords = (s) => (s === null || s === undefined ? "-" : s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min` : `${Math.floor(s)} s`);
/** Minutes as hours and minutes */
export const minutesWords = (m = 0) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/** Rejected Goods (owner 2026-12-26): finished pieces in quarantine, to decide, at rework, decided */
export const REJECTED_TABS = {
  decide: { label: "To decide", color: "#F64E60" },
  rework: { label: "At rework", color: "#8950FC" },
  done: { label: "Decided", color: "#0BB783" },
};

const holdTime = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
/** An order's hold on the work under way: which, since when, why, and who stopped (owner 2027-01-02) */
export const holdWords = (h, asksStop = true) => `${h.orders.join(", ")} since ${holdTime(h.since)}${h.reason ? `: ${h.reason}` : ""}${!asksStop ? "" : h.stopped ? ` · Stopped ${holdTime(h.stopped.at)}${h.stopped.by ? ` by ${h.stopped.by}` : ""}` : " · Not stopped yet"}`;
