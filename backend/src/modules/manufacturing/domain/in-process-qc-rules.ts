import type { QcPointMark } from '../../../db/schema';

/**
 * In-process QC's rules (manufacturing step 9; the 40-page PDF pages 11-12, 25 and 32), pure so they are tested alone.
 * QC fills the operation's template (Master › QC Check Lists, an in-process list) for the run's first sheet and for
 * each lot (an output entry). Every check point is marked: a Pass / Fail point, or a number within its min and max.
 * All passed gives Approved, any failed Rejected. A lot's good count is split into accepted, held (with why), rework
 * and rejected; only accepted goes on to the next operation. What was held or sent to rework is checked again later
 * (recheck), until nothing is left waiting
 */

export const QC_KINDS = ['first_sheet', 'lot', 'recheck'] as const;
export type QcKind = (typeof QC_KINDS)[number];
export const RECHECK_FROM = ['held', 'rework'] as const;
export type RecheckFrom = (typeof RECHECK_FROM)[number];
export type QcResult = 'approved' | 'rejected';

/** One check point of the template as QC is asked it */
export interface TemplatePoint { parameter: string; numeric: boolean; min: number | null; max: number | null; expected: string | null; unit: string | null;
  /** 0368: the target aimed at, the instrument it is read with, how many samples are read (1 when not said) */
  target?: number | null; instrument?: string | null; instrumentId?: string | null; samples?: number }

/** The readings given for a measured point: a number, several in a list, or typed with commas or spaces between */
export const readingsOf = (raw: unknown): number[] => {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,;]+/) : [raw];
  return parts.filter((x) => x !== undefined && x !== null && String(x).trim() !== '').map((x) => Number(x));
};

/** What a Pass / Fail point takes: pass or fail (any case) */
const passWord = (v: unknown): boolean | null => {
  const t = typeof v === 'string' ? v.trim().toLowerCase() : typeof v === 'boolean' ? (v ? 'pass' : 'fail') : '';
  return t === 'pass' || t === 'ok' || t === 'yes' ? true : t === 'fail' || t === 'not ok' || t === 'no' ? false : null;
};

/**
 * The points marked (PDF page 25 QC form: every point filled; a number outside its limits is a Fail): each with its
 * value and whether it passed, the points left empty or not readable, and the result
 */
export const markPoints = (points: TemplatePoint[], given: { parameter?: unknown; value?: unknown }[]): { marks: QcPointMark[]; missing: string[]; result: QcResult } => {
  const byName = new Map(given.filter((g) => typeof g?.parameter === 'string').map((g) => [String(g.parameter).trim().toLowerCase(), g.value]));
  const marks: QcPointMark[] = [];
  const missing: string[] = [];
  for (const p of points) {
    const raw = byName.get(p.parameter.trim().toLowerCase());
    if (p.numeric) {
      // Every sample asked is read (0368); each reading within the limits, or the point fails
      const readings = readingsOf(raw);
      const samples = Math.max(1, p.samples ?? 1);
      if (readings.length !== samples || readings.some((n) => !Number.isFinite(n))) { missing.push(samples > 1 ? `${p.parameter} (${samples} readings)` : p.parameter); continue; }
      const pass = readings.every((n) => (p.min === null || n >= p.min) && (p.max === null || n <= p.max));
      const average = Math.round((readings.reduce((t, n) => t + n, 0) / readings.length) * 10000) / 10000;
      marks.push({ ...p, value: readings.join(', '), pass, ...(samples > 1 || p.target != null || p.instrument ? { readings, average } : {}) });
    } else {
      const pass = passWord(raw);
      if (pass === null) { missing.push(p.parameter); continue; }
      marks.push({ ...p, value: pass ? 'Pass' : 'Fail', pass });
    }
  }
  return { marks, missing, result: marks.length && marks.every((m) => m.pass) && !missing.length ? 'approved' : 'rejected' };
};

/** A QC record on a lot as its standing reads it */
export interface LotRecord { kind: 'lot' | 'recheck'; fromBucket: RecheckFrom | null; quantity: number; accepted: number; held: number; rework: number; rejected: number; sorting?: number; sortingRejected?: number }

/**
 * A decision on rejected sheets (owner 2026-12-26): what it takes up of the lot's rejected, split into sorted good
 * (accepted), use as is (accepted under a concession), rework (back to rework) and scrap
 */
export interface LotDecision { quantity: number; sorted: number; useAsIs: number; rework: number; scrap: number }

/**
 * Where a lot stands: not inspected yet, accepted (with what sorting found good and what is used as is), held, in rework,
 * rejected and not decided yet, scrapped; and its word
 */
export interface LotStanding { good: number; pending: number; accepted: number; held: number; rework: number; rejected: number; sorted: number; useAsIs: number; scrapped: number; word: string;
  /** Its Sorting, checked with its good (owner 2026-12-31): how many, still to check, rejected (scrap at once) */
  sorting: number; sortingPending: number; sortingRejected: number }

export const lotStanding = (good: number, records: LotRecord[], decisions: LotDecision[] = [], sorting = 0): LotStanding => {
  let pending = good; let accepted = 0; let held = 0; let rework = 0; let rejected = 0; let sorted = 0; let useAsIs = 0; let scrapped = 0;
  for (const r of records) {
    if (r.kind === 'lot') pending -= r.quantity;
    else if (r.fromBucket === 'held') held -= r.quantity;
    else rework -= r.quantity;
    accepted += r.accepted; held += r.held; rework += r.rework; rejected += r.rejected;
  }
  const sorts = records.filter((r) => (r.sorting ?? 0) > 0);
  const sortingPending = sorts.length ? 0 : sorting;
  const sortingRejected = sorts.reduce((t, r) => t + (r.sortingRejected ?? 0), 0);
  // What was decided of the rejected (owner 2026-12-26): sorted good and used as is go on, rework is checked again
  for (const d of decisions) {
    rejected -= d.quantity;
    accepted += d.sorted + d.useAsIs; sorted += d.sorted; useAsIs += d.useAsIs;
    rework += d.rework; scrapped += d.scrap;
  }
  const parts = [
    accepted && `${accepted} accepted${useAsIs ? ` (${useAsIs} used as is)` : ''}`, held && `${held} held`, rework && `${rework} in rework`,
    rejected && `${rejected} rejected`, scrapped && `${scrapped} scrapped`,
    sorts.length && `${sorting - sortingRejected} sorting${sortingRejected ? `, ${sortingRejected} of the sorting scrapped` : ''}`,
  ].filter(Boolean);
  const word = pending > 0 || sortingPending > 0 ? 'Waiting for QC' : held > 0 ? `Held (${parts.join(', ')})` : rework > 0 ? `Rework (${parts.join(', ')})`
    : rejected > 0 ? `Rejected: decide (${parts.join(', ')})` : parts.join(', ') || 'Nothing good to inspect';
  return { good, pending, accepted, held, rework, rejected, sorted, useAsIs, scrapped, word, sorting, sortingPending, sortingRejected };
};

/** A split asked of QC: how much it takes up, and how it is split */
export interface SplitAsk {
  kind: QcKind; result: QcResult;
  /** What it may take up: a lot's count not inspected yet, or what is held / in rework */
  available: number;
  quantity: number; accepted: number; held: number; rework: number; rejected: number;
  holdReason: string | null;
  reworkAllowed: boolean;
}

const whole = (n: number) => Number.isInteger(n) && n >= 0;

/** Why the split can't be saved (PDF page 32: only the accepted quantity moves; a hold says why); null: it can */
export const splitWhy = (a: SplitAsk): string | null => {
  if (a.kind === 'first_sheet') return null;
  for (const [what, n] of [['The quantity', a.quantity], ['Accepted', a.accepted], ['Held', a.held], ['Rework', a.rework], ['Rejected', a.rejected]] as const) {
    if (!whole(n)) return `${what} is a whole number, 0 or more`;
  }
  if (a.available <= 0) return a.kind === 'lot' ? 'Nothing of this lot is waiting for QC' : 'Nothing of it is left to check again';
  if (a.quantity <= 0) return 'Give the quantity checked';
  if (a.quantity > a.available) return `Only ${a.available} ${a.available === 1 ? 'is' : 'are'} waiting for this check (${a.quantity} given)`;
  if (a.accepted + a.held + a.rework + a.rejected !== a.quantity) return `Accepted, held, rework and rejected add up to ${a.accepted + a.held + a.rework + a.rejected}: they must make the ${a.quantity} checked`;
  if (a.result === 'rejected' && a.accepted > 0) return 'A check point failed: nothing can be accepted on this record (hold, rework or reject it)';
  if (a.held > 0 && !(a.holdReason && a.holdReason.trim().length >= 3)) return 'Say why it is held (at least 3 characters)';
  if (a.rework > 0 && !a.reworkAllowed) return 'This process sends nothing to rework (Process Master): hold or reject it';
  return null;
};

/** Why an operation under QC can't be finished yet (PDF page 11 step 05: complete only after every quantity is accounted for) */
export const qcFinishWhy = (lots: { entryNo: number; standing: LotStanding }[]): string | null => {
  const waiting = lots.filter((l) => l.standing.pending > 0);
  const sorting = lots.filter((l) => l.standing.sortingPending > 0);
  const held = lots.filter((l) => l.standing.held > 0);
  const rework = lots.filter((l) => l.standing.rework > 0);
  // Rejected sheets wait for QC's decision (owner 2026-12-26): sort, rework, use as is or scrap
  const rejected = lots.filter((l) => l.standing.rejected > 0);
  const parts = [
    waiting.length && `${waiting.reduce((t, l) => t + l.standing.pending, 0)} wait for QC (entry ${waiting.map((l) => l.entryNo).join(', ')})`,
    sorting.length && `${sorting.reduce((t, l) => t + l.standing.sortingPending, 0)} sorting wait for QC (entry ${sorting.map((l) => l.entryNo).join(', ')})`,
    held.length && `${held.reduce((t, l) => t + l.standing.held, 0)} held (entry ${held.map((l) => l.entryNo).join(', ')})`,
    rework.length && `${rework.reduce((t, l) => t + l.standing.rework, 0)} in rework (entry ${rework.map((l) => l.entryNo).join(', ')})`,
    rejected.length && `${rejected.reduce((t, l) => t + l.standing.rejected, 0)} rejected wait for a decision (entry ${rejected.map((l) => l.entryNo).join(', ')})`,
  ].filter(Boolean);
  return parts.length ? `QC first: ${parts.join('; ')}` : null;
};

/** A decision asked of QC on a lot's rejected sheets */
export interface DecisionAsk {
  /** The lot's rejected not decided yet */
  available: number;
  quantity: number; sorted: number; useAsIs: number; rework: number; scrap: number;
  concession: string | null;
  reworkAllowed: boolean;
}

/** Why the decision can't be saved (owner 2026-12-26: every rejected sheet is sorted, reworked, used as is or scrapped); null: it can */
export const decisionWhy = (a: DecisionAsk): string | null => {
  for (const [what, n] of [['The quantity', a.quantity], ['Sorted good', a.sorted], ['Use as is', a.useAsIs], ['Rework', a.rework], ['Scrap', a.scrap]] as const) {
    if (!whole(n)) return `${what} is a whole number, 0 or more`;
  }
  if (a.available <= 0) return 'Nothing rejected on this lot waits for a decision';
  if (a.quantity <= 0) return 'Give the rejected quantity decided';
  if (a.quantity > a.available) return `Only ${a.available} rejected ${a.available === 1 ? 'waits' : 'wait'} for a decision (${a.quantity} given)`;
  if (a.sorted + a.useAsIs + a.rework + a.scrap !== a.quantity) return `Sorted good, use as is, rework and scrap add up to ${a.sorted + a.useAsIs + a.rework + a.scrap}: they must make the ${a.quantity} rejected`;
  if (a.useAsIs > 0 && !(a.concession && a.concession.trim().length >= 3)) return 'Say why it is used as is (the concession, at least 3 characters)';
  if (a.rework > 0 && !a.reworkAllowed) return 'This process sends nothing to rework (Process Master): sort, use as is or scrap it';
  return null;
};

/**
 * Finished pieces a scrap leaves the job short (owner 2026-12-26): its sheets at the operation's output, as the last
 * operation's output (the plan's: an operation giving 1,000 sheets for 8,000 cartons makes 8 a sheet), rounded up
 */
export const piecesShort = (scrap: number, opOut: number, lastOut: number): number =>
  scrap <= 0 ? 0 : opOut > 0 && lastOut > 0 ? Math.ceil((scrap * lastOut) / opOut - 1e-9) : scrap;

/** A plan's figure for a make-up work order of `target` pieces (the plan made `planned`): its share, rounded up */
export const makeUpShare = (quantity: number, target: number, planned: number, whole: boolean): number => {
  if (planned <= 0 || target === planned) return quantity;
  const q = (quantity * target) / planned;
  return whole ? Math.ceil(q - 1e-9) : Math.ceil(q * 1000 - 1e-6) / 1000;
};
