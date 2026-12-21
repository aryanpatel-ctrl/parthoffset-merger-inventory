/**
 * A run handed over mid-way (owner 2026-12-12: the good all went to the operator who pressed Complete): what it gave is
 * shared between its operators by the minutes each ran, each one's share on that operator's last part of the run; the
 * rounding left over goes on the run's last part. One operator only: everything on the last part, as before. Rules only
 */
export interface RunPart { operatorId: string | null; minutes: number }
export interface WasteLine { phase?: string; reasonId?: string; quantity?: number }

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/** Shares of a whole (whole numbers when it is whole) by weights, the largest remainders first; their sum is the whole */
export const shareOut = (whole: number, weights: number[]): number[] => {
  const total = weights.reduce((t, w) => t + Math.max(0, w), 0);
  if (!(whole > 0) || !weights.length) return weights.map(() => 0);
  if (total <= 0) return weights.map((_, i) => (i === weights.length - 1 ? whole : 0));
  const step = Number.isInteger(whole) ? 1 : 0.001;
  const exact = weights.map((w) => (whole * Math.max(0, w)) / total);
  const base = exact.map((e) => Math.floor(e / step) * step);
  let left = Math.round((whole - base.reduce((t, b) => t + b, 0)) / step);
  const order = exact.map((e, i) => ({ i, r: e - base[i] })).sort((a, b) => b.r - a.r || b.i - a.i);
  for (const { i } of order) {
    if (left <= 0) break;
    base[i] += step;
    left -= 1;
  }
  return base.map(q3);
};

/** Per part: the good and waste it carries (only an operator's last part carries any; the run's last part the rest) */
export const splitByOperator = (parts: RunPart[], good: number, waste: WasteLine[]): { good: number; waste: WasteLine[] }[] => {
  const ops = [...new Set(parts.map((p) => p.operatorId ?? ''))];
  const last = parts.length - 1;
  if (ops.length <= 1) return parts.map((_, i) => (i === last ? { good, waste } : { good: 0, waste: [] }));
  const minutes = ops.map((o) => parts.filter((p) => (p.operatorId ?? '') === o).reduce((t, p) => t + Math.max(0, p.minutes), 0));
  // Each operator's last part; the run's last part is its operator's
  const carrier = ops.map((o) => parts.map((p, i) => ((p.operatorId ?? '') === o ? i : -1)).reduce((a, b) => Math.max(a, b), -1));
  const goods = shareOut(good, minutes);
  const wastes = waste.map((w) => shareOut(Number(w.quantity ?? 0), minutes));
  return parts.map((_, i) => {
    const k = carrier.indexOf(i);
    if (k === -1) return { good: 0, waste: [] };
    return { good: goods[k], waste: waste.map((w, j) => ({ ...w, quantity: wastes[j][k] })).filter((w) => (w.quantity ?? 0) > 0) };
  });
};
