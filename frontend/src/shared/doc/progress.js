/**
 * The arithmetic of a progress bar (ProgressBar), pure so the node smoke test loads it (npm run test:progress).
 * ERPNext's Work Order shows its quantity as one bar of parts: produced, in process, lost (work_order.js
 * show_progress_for_items). A part is never below 0; parts above the total fill the bar and say by how much.
 *
 *   progressOf({ total: 1000, parts: [{ key: "made", value: 800 }, { key: "lost", value: 50 }] })
 *     → { total: 1000, parts: [{ key: "made", value: 800, pct: 80 }, { key: "lost", value: 50, pct: 5 }], rest: 150, restPct: 15, over: 0 }
 */
const amount = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export const progressOf = ({ total, parts = [] }) => {
  const whole = amount(total);
  const shown = parts.map((p) => ({ ...p, value: amount(p.value) }));
  const sum = shown.reduce((t, p) => t + p.value, 0);
  // The bar's width is the total, or what the parts reach when they pass it
  const span = Math.max(whole, sum);
  const pct = (v) => (span > 0 ? (v / span) * 100 : 0);
  const rest = Math.max(0, whole - sum);
  return {
    total: whole,
    parts: shown.filter((p) => p.value > 0).map((p) => ({ ...p, pct: pct(p.value) })),
    rest,
    restPct: pct(rest),
    over: Math.max(0, sum - whole),
  };
};

/** The bar in words, for its label and a screen reader: "800 received, 50 lost of 1,000 Pcs" */
export const progressWords = (progress, { unit = "", format = (n) => new Intl.NumberFormat("en-IN").format(n) } = {}) => {
  const of = `${format(progress.total)}${unit ? ` ${unit}` : ""}`;
  const parts = progress.parts.map((p) => `${format(p.value)} ${p.label ?? p.key}`);
  const said = parts.length ? `${parts.join(", ")} of ${of}` : `None of ${of} yet`;
  return progress.over > 0 ? `${said} (${format(progress.over)} over)` : said;
};
