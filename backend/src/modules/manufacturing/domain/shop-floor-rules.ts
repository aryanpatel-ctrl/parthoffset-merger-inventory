import { roundTo } from '../../../common/numbers';

/**
 * The Shop Floor's rules (manufacturing step 8; the 40-page PDF pages 10-11, Operation start and the shop floor cycle),
 * pure so they are tested alone. An operation is started in house once its readiness checks pass, paused and resumed
 * with a downtime reason, its output recorded entry by entry and finished once its input is accounted for
 */

export const RUN_STATUSES = ['running', 'paused', 'done'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RUN_WORDS: Record<RunStatus, string> = { running: 'Running', paused: 'Paused', done: 'Done' };

/** Where a run stands in the new flow (owner 2026-12-28: Make Ready, then Production, then its count) */
export const PHASE_WORDS = { make_ready: 'Make Ready', ready: 'Make Ready done', production: 'Running', count: 'To count', counted: 'Counted' } as const;

/** What a step's figures read as: its input (in its in unit) for an output (in its out unit) */
export interface OpFigures { inQty: number; outQty: number }

/** The input an output used (good + waste in the out unit, back in the in unit: a die cut of 2 up uses half a sheet a piece) */
export const inputFor = (op: OpFigures, good: number, waste: number): number => {
  const made = good + waste;
  if (!(op.outQty > 0) || !(op.inQty > 0)) return made;
  return roundTo((made * op.inQty) / op.outQty, 3);
};

/**
 * What an entry uses of a material line by default: its planned quantity for the step's whole input, in proportion to
 * the input this entry used, in the line's unit decimals; never more than is left to use (left)
 */
export const defaultUse = (lineQty: number, opInQty: number, inputUsed: number, decimals: number, left: number): number => {
  if (!(opInQty > 0) || !(lineQty > 0)) return 0;
  const share = roundTo((lineQty * inputUsed) / opInQty, decimals);
  return roundTo(Math.max(0, Math.min(share, left)), decimals);
};

/** The readiness facts of one operation (PDF page 10 step 03), read now */
export interface StartFacts {
  woNumber: string;
  woStatus: string;
  label: string;
  started: boolean;
  /** Released on its card on the Shop Floor (owner 2026-12-24: operation by operation) */
  released: boolean;
  /**
   * Placed outside (job work) on the Shop Floor: the shop floor runs only what is done in house; in house or
   * outside is decided once, when it is placed (owner 2026-12-25), not again at the start
   */
  outside: boolean;
  /** The ops it comes after: their labels, their good output so far, whether each is finished */
  before: { seq: number; label: string; good: number; done: boolean; sorting?: number }[];
  /** When it may start: once those before are finished (owner 2026-12-24), or once they have good output (a setting) */
  nextStarts: 'finished' | 'output';
  /** Its order on hold (owner 2027-01-01): what it says; what is running goes on, no operation starts */
  held?: string | null;
  /** What those before made that still dries, and what of it is still at a job worker (owner 2027-01-01) */
  drying?: string[]; away?: { number: string; supplierName: string; left: number }[]; inUnit?: string;
  /** Its store-kept material lines (board): each issued or not yet */
  storeLines: { itemName: string; issuedQty: number }[];
  /** Its tools: those it needs, each ready or not, with what it says */
  tools: { label: string; ready: boolean; says: string }[];
  /**
   * What it uses from the production floor (inks, coatings, glue), when the start waits for the floor (a setting): each
   * with what it still needs, what the floor has now and the draft transfers already asking the store for it
   */
  floor: { itemName: string; uom: string; need: number; there: number; asked: string[] }[];
  /** Its machine (none: by hand) and the operation running on it now, if any */
  machineName: string | null;
  machineBusyWith: string | null;
  /** Its machine's breakdown not released yet (step 11): its number; none */
  machineDown?: string | null;
}

/** Why it can't start now (each with what to do); none: it may */
export const startWhy = (f: StartFacts): string[] => {
  const out: string[] = [];
  if (!['released', 'running'].includes(f.woStatus)) {
    out.push(`${f.woNumber} is ${f.woStatus.replace(/_/g, ' ')}: an operation starts once its work order is released`);
    return out;
  }
  if (f.started) { out.push(`${f.label} is started already`); return out; }
  if (!f.released) { out.push(`${f.label} is not released yet: release it on its card on the Shop Floor`); return out; }
  if (f.outside) { out.push(`${f.label} is placed at a job worker on its card: it runs there (Job Work), not on a machine here. To run it in house, take it back to scheduling and place it on a machine`); return out; }
  if (f.held) out.push(f.held);
  for (const b of f.before) {
    if (f.nextStarts === 'finished' ? !b.done : !(b.good > 0)) out.push(f.nextStarts === 'finished' ? `Waiting for ${b.seq} ${b.label}: it starts once ${b.label} is finished` : `Waiting for ${b.seq} ${b.label}: no good output from it yet`);
    else if (b.sorting) out.push(`Waiting for ${b.seq} ${b.label}: ${b.sorting} Sorting pieces of this sales order are checked first`);
  }
  for (const d of f.drying ?? []) out.push(d);
  for (const a of f.away ?? []) out.push(`${a.left} ${f.inUnit ?? ''} are still at ${a.supplierName} (${a.number}): press Came here on it once they are here, or send them on from there as job work`);
  // Its own store material (the board of the first, the film of a lamination later on) is issued before it starts
  for (const l of f.storeLines) if (!(l.issuedQty > 0)) out.push(`"${l.itemName}" is not issued yet: ask the store (Send for material issue, on its Shop Floor card)`);
  for (const t of f.tools) if (!t.ready) out.push(`${t.label}: ${t.says}`);
  for (const m of f.floor) {
    if (m.there >= m.need) continue;
    out.push(`"${m.itemName}": ${m.there} ${m.uom} on the floor, it needs ${m.need} ${m.uom}: ${m.asked.length ? `${m.asked.join(', ')} asks the store for it, the store posts it (Stores › Stock Transfer)` : 'ask the store (Floor supply)'}`);
  }
  if (f.machineDown) out.push(`${f.machineName} is down (${f.machineDown}): it runs again once maintenance releases it`);
  if (f.machineBusyWith) out.push(`${f.machineName} is running ${f.machineBusyWith}: finish or pause that first`);
  return out;
};

/**
 * The input an operation may still use: the first one, what of its store material was issued (in proportion: half the
 * board issued, half its input); a later one, the good output of the ones before it (the smallest of them). Less what
 * it used already
 */
export const inputReady = (op: OpFigures & { before: number[] }, f: { storeLines: { quantity: number; issuedQty: number }[]; beforeGood: number[]; used: number }): number => {
  let ready: number;
  if (op.before.length) ready = f.beforeGood.length ? Math.min(...f.beforeGood) : 0;
  else if (f.storeLines.length) ready = Math.min(...f.storeLines.map((l) => (l.quantity > 0 ? (op.inQty * l.issuedQty) / l.quantity : op.inQty)));
  else ready = op.inQty;
  return roundTo(Math.max(0, ready - f.used), 3);
};
