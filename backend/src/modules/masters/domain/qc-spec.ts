import type { QcParameter } from '../../../db/schema';

const fmt = (n: number) => String(Math.round(n * 10000) / 10000);

/** What the parameter asks, in words: "2.5 to 3 mm", "at least 2", "Matches the OK sheet" */
export const specOf = (p: QcParameter) => {
  const more = [p.numeric && p.target != null ? `target ${fmt(p.target)}` : '', p.numeric && (p.samples ?? 1) > 1 ? `${p.samples} samples` : '', p.numeric && p.instrument ? `by ${p.instrument}` : ''].filter(Boolean).join(', ');
  const base = rangeOf(p);
  return more ? `${base} (${more})` : base;
};

const rangeOf = (p: QcParameter) => {
  const unit = p.unit ? ` ${p.unit}` : '';
  if (!p.numeric) return p.expected ? `Is "${p.expected}"` : 'Judged by hand';
  const lo = p.min ?? null;
  const hi = p.max ?? null;
  if (lo !== null && hi !== null) return `${fmt(lo)} to ${fmt(hi)}${unit}`;
  if (lo !== null) return `At least ${fmt(lo)}${unit}`;
  if (hi !== null) return `At most ${fmt(hi)}${unit}`;
  return `Measured${unit}`;
};

