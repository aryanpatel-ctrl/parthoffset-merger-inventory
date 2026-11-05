/** Pieces the manufacturing pages share: where a job opens, its stage in words, the time, and the band of figures */
export const jobPath = (id, tab) => `/admin/manufacturing/jobs/${id}${tab ? `?tab=${tab}` : ""}`;

const STAGES = {
  ready: { label: "Ready to release", color: "blue" },
  waiting: { label: "Waiting", color: "orange" },
  open: { label: "Open", color: "gray" },
  released: { label: "Released", color: "cyan" },
  hold: { label: "On hold", color: "yellow" },
  in_production: { label: "In production", color: "purple" },
  produced: { label: "Produced", color: "green" },
  complete: { label: "Complete", color: "gray" },
  cancelled: { label: "Cancelled", color: "red" },
};

/** An open job reads as ready or waiting once its check is known; a hold shows over its stage */
export const stageOf = (status, readiness, hold) => {
  if (hold) return STAGES.hold;
  if (status === "open" && readiness) return readiness.ready ? STAGES.ready : STAGES.waiting;
  return STAGES[status] ?? { label: String(status || "").replace(/_/g, " "), color: "gray" };
};

export const timeText = (minutes) => {
  const m = Math.round(Number(minutes) || 0);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
};

/** The same, where a board has no room: 5h46 */
export const timeShort = (minutes) => {
  const m = Math.round(Number(minutes) || 0);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, "0") : ""}`;
};

export const shortDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });

export const stepWords = (s) => `${s.label}${s.side ? ` (${s.side})` : ""}`;
