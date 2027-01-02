import { roundTo } from '../../../common/numbers';

/**
 * The shop floor's sheet flow (owner 2026-12-28), pure so it is tested alone: one Job Sheet runs many sales orders
 * together; every machine step is Make Ready, then Production; the sheets go from step to step as Good, Sorting (to
 * check) and Scrap (bad). Scrap stays with the process that made it and never goes into Production: it is counted as reusable
 * waste (good for a setting) and final scrap, and the Make Ready of a process ticked in the Process Master uses the
 * reusable waste (owner 2027-01-01). Blanking turns the sheets into pieces, and every sales order goes on by
 * itself from there
 */

export interface Sheets { good: number; sorting: number; scrap: number }
export const CATEGORIES = ['good', 'sorting', 'scrap'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_WORDS: Record<Category, string> = { good: 'Good', sorting: 'Sorting', scrap: 'Scrap' };
export const NO_SHEETS: Sheets = { good: 0, sorting: 0, scrap: 0 };
export const totalOf = (s: Sheets) => roundTo(s.good + s.sorting + s.scrap, 3);

/** The step that makes pieces of sheets (Blanking; a cutting on a route without a die) */
export const makesPieces = (o: { inUnit: string; outUnit: string }) => o.inUnit !== 'pcs' && o.outUnit === 'pcs';

/** What one unit in gives out: a sheet its pieces, a paper sheet its printing sheets, else one for one */
export const perUnit = (o: { inUnit: string; outUnit: string }, f: { ups: number; paperCut: number }) =>
  (o.inUnit === o.outUnit ? 1 : makesPieces(o) ? f.ups * (o.inUnit === 'paper sheets' ? f.paperCut : 1) : o.inUnit === 'paper sheets' ? f.paperCut : 1);

// ------------------------------------------------------------------ one operation a sales order after Blanking

export interface FanStep { seq: number; operation: string; after: number[]; inQty: number; inUnit: string; outQty: number; outUnit: string }
export interface FanOrder { orderId: string; ups: number }
export interface FanOp extends FanStep { planSeq: number; orderId: string | null }

/**
 * The plan's steps as the work order's operations: on sheets one for the whole job; after the step that makes pieces one
 * for each sales order (only those that ask the step; all, when none names it), its quantity the order's share by UPS.
 * Step by step, so a single order keeps the plan's numbers. No such step on the route: the steps as they are
 */
export const fanOut = (steps: FanStep[], orders: FanOrder[], asks: (orderId: string, operation: string) => boolean): FanOp[] => {
  const convert = steps.find(makesPieces);
  const plain = steps.map((s) => ({ ...s, planSeq: s.seq, orderId: null }));
  if (!convert || !orders.length) return plain;
  // Every step that comes after it, however far
  const later = new Set<number>();
  for (let grew = true; grew;) {
    grew = false;
    for (const s of steps) if (!later.has(s.seq) && s.after.some((a) => a === convert.seq || later.has(a))) { later.add(s.seq); grew = true; }
  }
  const allUps = orders.reduce((t, o) => t + o.ups, 0) || 1;
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  const does = (s: FanStep, orderId: string) => {
    const named = orders.filter((o) => asks(o.orderId, s.operation));
    return !named.length || named.some((o) => o.orderId === orderId);
  };
  const seqs = new Map<string, number>();
  const out: { op: FanOp; step: FanStep }[] = [];
  const key = (seq: number, orderId: string | null) => `${seq}|${orderId ?? ''}`;
  let n = 0;
  for (const s of [...steps].sort((a, b) => a.seq - b.seq)) {
    if (!later.has(s.seq)) {
      n += 1;
      seqs.set(key(s.seq, null), n);
      out.push({ step: s, op: { ...s, seq: n, planSeq: s.seq, orderId: null } });
      continue;
    }
    for (const o of orders) {
      if (!does(s, o.orderId)) continue;
      n += 1;
      seqs.set(key(s.seq, o.orderId), n);
      const share = (q: number) => Math.ceil(roundTo((q * o.ups) / allUps, 6));
      out.push({ step: s, op: { ...s, seq: n, planSeq: s.seq, orderId: o.orderId, inQty: share(s.inQty), outQty: share(s.outQty) } });
    }
  }
  // What each comes after: the order's own step before it; one the order does not have, the step before that
  const before = (seq: number, orderId: string | null): number[] => {
    const own = seqs.get(key(seq, later.has(seq) ? orderId : null));
    return own !== undefined ? [own] : (bySeq.get(seq)?.after ?? []).flatMap((a) => before(a, orderId));
  };
  return out.map(({ op, step }) => ({ ...op, after: [...new Set(step.after.flatMap((a) => before(a, op.orderId)))].sort((a, b) => a - b) }));
};

/**
 * Split pieces over a Job Sheet's rows by their UPS (each printing sheet gives every row its UPS of pieces): the rows'
 * shares of everything received so far, less what each was given before, so rounding never drifts; the remainder to
 * the first rows. Exported for its unit test
 */
export const splitByUps = (rows: { ups: number }[], before: number[], total: number): number[] => {
  const ups = rows.reduce((t, r) => t + Math.max(0, r.ups), 0);
  if (!rows.length) return [];
  const all = total + before.reduce((t, b) => t + b, 0);
  const shares = rows.map((r) => (ups > 0 ? Math.floor((all * Math.max(0, r.ups)) / ups) : 0));
  let left = all - shares.reduce((t, s) => t + s, 0);
  for (let i = 0; left > 0; i = (i + 1) % rows.length, left -= 1) shares[i] += 1;
  const now = shares.map((s, i) => Math.max(0, s - (before[i] ?? 0)));
  // Never more than this receipt: a row given more before than its share keeps it, the others give way, the last first
  let over = now.reduce((t, s) => t + s, 0) - total;
  for (let i = now.length - 1; over > 0 && i >= 0; i -= 1) {
    const take = Math.min(over, now[i]);
    now[i] -= take;
    over -= take;
  }
  return now;
};

// ------------------------------------------------------------------ Make Ready and the count

/** fromSeq: the operation whose scrap it is (not of this one's input); again: kept as scrap (a run from before 2026-12-31) */
export interface MakeReadyUse { category: Category; quantity: number; again: boolean; fromSeq?: number | null }

/** What a step has: what the one before gave, less what is no longer there (at a job worker, or done already), the good first */
export const openingOf = (gave: Sheets, ready: number): Sheets => {
  let gone = Math.max(0, roundTo(totalOf(gave) - ready, 3));
  const out = { ...gave };
  for (const c of CATEGORIES) {
    const take = Math.min(gone, out[c]);
    out[c] = roundTo(out[c] - take, 3);
    gone = roundTo(gone - take, 3);
  }
  // More than was counted before it (board issued on top): good sheets
  if (ready > totalOf(gave)) out.good = roundTo(out.good + ready - totalOf(gave), 3);
  return out;
};

/** What is left of it for Production after the Make Ready: an earlier process's scrap takes nothing of it */
export const leftAfter = (opening: Sheets, uses: MakeReadyUse[]): Sheets => {
  const out = { ...opening };
  for (const u of uses) {
    if (u.fromSeq) continue;
    out[u.category] = roundTo(out[u.category] - u.quantity, 3);
    if (u.again) out.scrap = roundTo(out.scrap + u.quantity, 3);
  }
  return out;
};
export const wastedIn = (uses: MakeReadyUse[]) => uses.filter((u) => !u.again && !u.fromSeq).reduce((t, u) => t + u.quantity, 0);

/** Which sheets a setup takes first: scrap, then sorting, then good ones */
export const setupTakes = (left: Sheets): Category => (left.scrap > 0 ? 'scrap' : left.sorting > 0 ? 'sorting' : 'good');

export interface Count { good: number; sorting: number; scrap: number; waste: number }
/** Why a count can't be saved: it must make what went in (owner 2026-12-28); null: it can */
export const countWhy = (c: Count, must: number, unit: string, what = ''): string | null => {
  const sum = c.good + c.sorting + c.scrap + c.waste;
  return sum === must ? null : `${what ? `${what}: ` : ''}the count makes ${sum}, it must make ${must} ${unit}: ${sum < must ? `${must - sum} missing` : `${sum - must} too many`}`;
};

// ------------------------------------------------------------------ time

export interface Span { from: Date | string; to: Date | string | null }
const ms = (d: Date | string | null, now: number) => (d === null ? now : new Date(d).getTime());
/** Seconds of the spans less the pauses that fall in them */
export const workedSeconds = (spans: Span[], pauses: Span[], now: Date): { worked: number; paused: number } => {
  const n = now.getTime();
  let all = 0; let off = 0;
  for (const s of spans) {
    const a = ms(s.from, n); const b = ms(s.to, n);
    all += Math.max(0, b - a);
    for (const p of pauses) off += Math.max(0, Math.min(b, ms(p.to, n)) - Math.max(a, ms(p.from, n)));
  }
  return { worked: Math.max(0, Math.round((all - off) / 1000)), paused: Math.round(off / 1000) };
};

/** Seconds covered by the spans ([from, to] in milliseconds), a time in two of them counted once */
export const unionSeconds = (spans: [number, number][]): number => {
  let covered = 0; let end = -Infinity;
  for (const [a, b] of spans.filter(([x, y]) => y > x).sort((x, y) => x[0] - y[0])) {
    covered += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return Math.round(covered / 1000);
};
