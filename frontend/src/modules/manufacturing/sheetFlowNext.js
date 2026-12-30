/**
 * The next step of an operation in the Make Ready > Production > count flow (owner 2026-12-28); null: the operation
 * page's own (Start, QC, Finish), or this operation runs the flow before it
 */
export const sheetFlowNext = ({ c, noRight, noQcRight, post, ask, firstSheet }) => {
  const f = c.flow;
  if (!f || !f.phase || !c.run) return null;
  if (c.run.status === "paused") return null;
  if (f.phase === "make_ready") {
    // Its plate or die, then its first sheet, then Stop
    if (f.tools.length && !f.toolsOkAt) return { label: `${[...new Set(f.tools.map((t) => t.label))].join(", ")} OK`, why: noRight, go: () => post("make-ready/tools-ok", {}), testId: "op-tools-ok", busy: true };
    if (["waiting", "rejected"].includes(f.firstSheet)) return firstSheet;
    return { label: "Stop Make Ready", why: noRight || f.stopMakeReadyWhy || "", go: () => post("make-ready/stop", {}), testId: "op-make-ready-stop", busy: true };
  }
  if (f.phase === "ready") return { label: "Start Production", why: noRight, go: () => post("production/start", {}), testId: "op-production-start", busy: true };
  if (f.phase === "production") return { label: "Stop Production", why: noRight, go: () => post("production/stop", {}), testId: "op-production-stop", busy: true };
  if (f.phase === "count") return { label: "Enter what came out", why: noRight, go: () => ask("count"), testId: "op-count" };
  // Counted: Blanking's Sorting pieces checked, a sales order each
  if (f.sorting.some((s) => s.good === null)) return { label: "Check Sorting pieces", why: noQcRight, go: () => ask("sorting"), testId: "op-sorting" };
  return null;
};
