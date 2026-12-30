/**
 * The Job Plan (manufacturing step 1, backend/docs/manufacturing-plan-2026-12-24.md; the owner's PDF "Job sheet to
 * shop floor", pages 2, 15, 18, 23, 37): what a completed Job Sheet needs to be made — its route (the processes in
 * order), the quantity each step takes and gives, and its material lines, each Complete or Incomplete. In house or at a
 * job worker, and which machine or job worker, are chosen when the step starts on the floor (owner 2026-12-24), not here.
 *
 * Rules of the PDF kept here:
 *  - a missing rate, coverage or conversion makes the line Incomplete; it is never taken as zero (page 2)
 *  - sheets and pieces are whole numbers; every quantity keeps its unit (page 19)
 *  - the route has no circle and no step that leads nowhere (page 18, test 04)
 *  - a combined allowance (the Job Sheet's wastage) is not deducted again by the steps' own losses (page 2)
 * Rules only, no database
 */

export type Stage = 'cut' | 'sheet' | 'convert' | 'piece' | 'pack';

/** How the plan counts the losses: the Job Sheet's wastage as one combined allowance, or each step's yield and setup loss */
export type AllowanceMode = 'job_sheet' | 'steps';
export const ALLOWANCE_MODES: readonly AllowanceMode[] = ['job_sheet', 'steps'];

export interface PlanStep {
  seq: number;
  operation: string;
  label: string;
  stage: Stage;
  /** The steps it comes after (their seq); none: a first step */
  after: number[];
  /** Good output out of its input, % (above 0, at most 100) */
  yieldPct: number;
  /** Fixed setup waste, once, in its input unit */
  setupLoss: number;
}

export type Unit = 'paper sheets' | 'sheets' | 'pcs';
/** The unit a stage takes and gives: sheeting cuts paper sheets into printing sheets, the die-cut makes pieces */
export const unitIn = (stage: Stage): Unit => (stage === 'cut' ? 'paper sheets' : stage === 'sheet' || stage === 'convert' ? 'sheets' : 'pcs');
export const unitOut = (stage: Stage): Unit => (stage === 'cut' || stage === 'sheet' ? 'sheets' : 'pcs');

const n = (v: number) => v.toLocaleString('en-IN');
const nameOf = (s: PlanStep) => `step ${s.seq} (${s.label})`;

/** The steps in an order where each comes after the ones it follows; null when they go round in a circle */
export const stepOrder = (steps: PlanStep[]): PlanStep[] | null => {
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  const waiting = new Map(steps.map((s) => [s.seq, s.after.filter((a) => bySeq.has(a)).length]));
  const ready = steps.filter((s) => waiting.get(s.seq) === 0).map((s) => s.seq).sort((a, b) => a - b);
  const out: PlanStep[] = [];
  while (ready.length) {
    const seq = ready.shift() as number;
    out.push(bySeq.get(seq) as PlanStep);
    for (const next of steps.filter((s) => s.after.includes(seq)).sort((a, b) => a.seq - b.seq)) {
      const left = (waiting.get(next.seq) as number) - 1;
      waiting.set(next.seq, left);
      if (left === 0) ready.push(next.seq);
    }
  }
  return out.length === steps.length ? out : null;
};

/** The process that turns die-cut sheets into pieces and parts the sales orders (owner 2026-12-28) */
export const BLANKING = 'blanking';
const DIE_CUTS = ['die_cut', 'die_cut_emboss'];
/**
 * A route with Blanking on it makes its pieces there: the die-cut (and a cutting) before it gives sheets, not pieces.
 * A route from before Blanking makes them at its die-cut, as it did
 */
export const withBlanking = <T extends { operation: string; stage: Stage }>(steps: T[]): T[] =>
  (steps.some((s) => s.operation === BLANKING) ? steps.map((s) => (s.stage === 'convert' && s.operation !== BLANKING ? { ...s, stage: 'sheet' as Stage } : s)) : steps);
/**
 * Operation codes with Blanking after the die-cut, when it is not there (compulsory, owner 2026-12-28). Its waste is
 * stripped there: no Stripping of its own by itself (one may still be added to the plan)
 */
export const addBlanking = (ops: string[]): string[] => {
  const cut = Math.max(...DIE_CUTS.map((d) => ops.lastIndexOf(d)));
  return cut < 0 || ops.includes(BLANKING) ? ops : [...ops.slice(0, cut + 1), BLANKING, ...ops.slice(cut + 1).filter((o) => o !== 'stripping')];
};
/** Why a route is refused for its Blanking: a die-cut with none after it; null: fine */
export const blankingWhy = (steps: { operation: string; label: string }[]): string | null => {
  const cut = steps.find((s) => DIE_CUTS.includes(s.operation));
  return cut && !steps.some((s) => s.operation === BLANKING) ? `Add Blanking after ${cut.label}: the sheets become pieces there and every sales order goes on by itself` : null;
};

/** One circle of the route, in words ("Printing → Die-cut → Printing"), for the refusal */
const circleOf = (steps: PlanStep[]): string => {
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  for (const start of steps) {
    const path: number[] = [];
    const walk = (seq: number): number[] | null => {
      if (path.includes(seq)) return [...path.slice(path.indexOf(seq)), seq];
      path.push(seq);
      for (const a of bySeq.get(seq)?.after ?? []) {
        if (!bySeq.has(a)) continue;
        const found = walk(a);
        if (found) return found;
      }
      path.pop();
      return null;
    };
    const found = walk(start.seq);
    if (found) return found.reverse().map((s) => bySeq.get(s)?.label ?? String(s)).join(' → ');
  }
  return '';
};

/**
 * What is wrong with a route (PDF page 18 Route editor, page 23 Quantities): empty, a step twice, a step after one that
 * is not there or after itself, a circle (test 04), more than one last step or a step that leads nowhere, a sheet step
 * after pieces are made, a yield outside 0–100 % or a setup loss that is not a whole
 * number. Empty: the route is good
 */
export const routeProblems = (steps: PlanStep[]): string[] => {
  if (!steps.length) return ['The route has no steps'];
  const out: string[] = [];
  const seqs = steps.map((s) => s.seq);
  for (const s of steps) {
    if (seqs.filter((x) => x === s.seq).length > 1 && seqs.indexOf(s.seq) !== steps.indexOf(s)) out.push(`Step ${s.seq} is on the route twice`);
    if (s.after.includes(s.seq)) out.push(`${nameOf(s)} cannot come after itself`);
    for (const a of s.after) if (a !== s.seq && !seqs.includes(a)) out.push(`${nameOf(s)} comes after step ${a}, which is not on the route`);
    if (!(s.yieldPct > 0 && s.yieldPct <= 100)) out.push(`${nameOf(s)}: the yield must be above 0 and at most 100 %`);
    if (!Number.isInteger(s.setupLoss) || s.setupLoss < 0) out.push(`${nameOf(s)}: the setup loss must be a whole number, 0 or more`);
  }
  if (out.length) return out;
  const order = stepOrder(steps);
  if (!order) return [`The route goes round in a circle: ${circleOf(steps)}`];
  const last = steps.filter((s) => !steps.some((x) => x.after.includes(s.seq)));
  if (last.length !== 1) out.push(`The route must end in one step (now: ${last.map((s) => s.label).join(', ')})`);
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  for (const s of steps) {
    for (const a of s.after) {
      const before = bySeq.get(a) as PlanStep;
      if (unitOut(before.stage) !== unitIn(s.stage)) out.push(`${s.label} takes ${unitIn(s.stage)} but comes after ${before.label}, which gives ${unitOut(before.stage)}`);
    }
  }
  return out;
};

export interface StepQuantity { seq: number; inQty: number; inUnit: Unit; outQty: number; outUnit: Unit; how: string }
export interface PlanFigures {
  /** Finished pieces to make (the Job Sheet's production) */
  target: number;
  /** Pieces on one printing sheet */
  ups: number;
  /** Printing sheets cut from one paper sheet */
  paperCut: number;
  allowance: AllowanceMode;
  /** The Job Sheet's printing sheets with its wastage (the combined allowance), for allowance 'job_sheet' */
  grossSheets: number;
  /** The sheets that give every sales order of the sheet its whole quantity (the largest of quantity ÷ UPS); none: target ÷ ups */
  needSheets?: number;
}
export interface PlannedQuantities {
  steps: StepQuantity[];
  /** Net printing sheets (target ÷ ups, up) and the printing sheets planned with every allowance */
  netSheets: number;
  printingSheets: number;
  /** Paper sheets of the board line */
  paperSheets: number;
  problems: string[];
}

/** Whole sheets for pieces: up, never a part sheet */
export const sheetsFor = (pieces: number, ups: number) => Math.ceil(pieces / ups);

/**
 * Each step's quantity in and out (PDF page 2 step 03).
 *  - allowance 'job_sheet' (test 01): the Job Sheet's gross sheets go through every sheet step as they are (its wastage
 *    is the combined allowance, not deducted again); the die-cut gives gross × ups pieces, which go on to the end
 *  - allowance 'steps': backwards from the target, each step's input = its required good output ÷ its yield, up, plus
 *    its setup loss once; the die-cut turns the pieces it must give into sheets first
 * The route must be good (routeProblems empty)
 */
export const planQuantities = (steps: PlanStep[], f: PlanFigures): PlannedQuantities => {
  const problems: string[] = [];
  if (!(Number.isInteger(f.target) && f.target > 0)) problems.push('The Job Sheet has no production to plan');
  if (!(Number.isInteger(f.ups) && f.ups > 0)) problems.push('The Job Sheet has no UPS');
  if (!(Number.isInteger(f.paperCut) && f.paperCut > 0)) problems.push('The Job Sheet has no paper cut');
  const order = stepOrder(steps);
  if (problems.length || !order) return { steps: [], netSheets: 0, printingSheets: 0, paperSheets: 0, problems: problems.length ? problems : ['The route goes round in a circle'] };
  const netSheets = Math.max(sheetsFor(f.target, f.ups), f.needSheets ?? 0);
  // Orders of uneven quantity: the sheets the largest needs give the others some extra
  const pieces = netSheets > sheetsFor(f.target, f.ups) ? netSheets * f.ups : f.target;
  const out = new Map<number, StepQuantity>();

  if (f.allowance === 'job_sheet') {
    const gross = f.grossSheets;
    if (!(Number.isInteger(gross) && gross >= netSheets)) problems.push(`The Job Sheet's ${n(gross)} sheets are fewer than the ${n(netSheets)} the production needs`);
    for (const s of order) {
      const inUnit = unitIn(s.stage); const outUnit = unitOut(s.stage);
      const inQty = inUnit === 'paper sheets' ? Math.ceil(gross / f.paperCut) : inUnit === 'sheets' ? gross : gross * f.ups;
      const outQty = outUnit === 'sheets' ? gross : gross * f.ups;
      const how = s.stage === 'convert' ? `${n(gross)} sheets × ${n(f.ups)} UPS` : s.stage === 'cut' ? `${n(gross)} sheets ÷ ${n(f.paperCut)} a paper sheet, up` : 'the Job Sheet\'s sheets with their wastage';
      out.set(s.seq, { seq: s.seq, inQty, inUnit, outQty, outUnit, how });
    }
  } else {
    for (const s of [...order].reverse()) {
      const next = steps.filter((x) => x.after.includes(s.seq)).map((x) => out.get(x.seq) as StepQuantity);
      const outUnit = unitOut(s.stage);
      // The last step gives the target (in sheets when the job ends as sheets); a step before others gives what the most demanding one takes
      const outQty = next.length ? Math.max(...next.map((q) => q.inQty)) : outUnit === 'pcs' ? pieces : netSheets;
      const y = s.yieldPct / 100;
      let inQty: number; let how: string;
      if (s.stage === 'convert') {
        const sheets = sheetsFor(outQty, f.ups);
        inQty = Math.ceil(sheets / y) + s.setupLoss;
        how = `${n(outQty)} pcs ÷ ${n(f.ups)} UPS = ${n(sheets)} sheets ÷ ${s.yieldPct} % + ${n(s.setupLoss)} setup`;
      } else if (s.stage === 'cut') {
        const sheets = Math.ceil(outQty / y) + s.setupLoss;
        inQty = Math.ceil(sheets / f.paperCut);
        how = `${n(outQty)} sheets ÷ ${s.yieldPct} % + ${n(s.setupLoss)} setup = ${n(sheets)} ÷ ${n(f.paperCut)} a paper sheet`;
      } else {
        inQty = Math.ceil(outQty / y) + s.setupLoss;
        how = `${n(outQty)} ÷ ${s.yieldPct} % + ${n(s.setupLoss)} setup`;
      }
      out.set(s.seq, { seq: s.seq, inQty, inUnit: unitIn(s.stage), outQty, outUnit, how });
    }
  }
  const quantities = order.map((s) => out.get(s.seq) as StepQuantity);
  // The printing sheets: what the first step on sheets takes; the board: the sheeting's paper sheets, else those sheets ÷ the paper cut
  const firstOnSheets = quantities.find((q) => q.inUnit === 'sheets');
  const cut = quantities.find((q) => q.inUnit === 'paper sheets');
  const printingSheets = firstOnSheets ? firstOnSheets.inQty : f.allowance === 'job_sheet' ? f.grossSheets : netSheets;
  const paperSheets = cut ? cut.inQty : Math.ceil(printingSheets / f.paperCut);
  return { steps: quantities, netSheets, printingSheets, paperSheets, problems };
};

// ------------------------------------------------------------------ material lines

/** The materials a plan works out; no packing (owner 2026-12-24: packing material is not managed in the platform) */
export type LineKind = 'board' | 'ink' | 'coating' | 'film' | 'glue';
export const LINE_KIND_WORDS: Record<LineKind, string> = { board: 'Board', ink: 'Ink', coating: 'Coating', film: 'Film', glue: 'Glue' };
export type LineStatus = 'complete' | 'incomplete';

export interface MaterialLine {
  kind: LineKind;
  /** The step that takes it (its seq); null: none on the route yet */
  stepSeq: number | null;
  itemId: string | null;
  itemName: string | null;
  /** In its unit; null while Incomplete (never 0 in its place) */
  quantity: number | null;
  unit: string;
  /** How it is worked out, in words */
  how: string;
  status: LineStatus;
  /** What is missing, named (Incomplete only) */
  missing: string[];
  /** The one sales order that uses it (its glue); none: the whole sheet's */
  orderId?: string | null;
}

/**
 * A line as it stands: Complete only with its item, a quantity above 0 and nothing missing; otherwise Incomplete with
 * what is missing named and no quantity (PDF page 2 and exception 12: no one may enter zero to pass the check)
 */
export const lineOf = (l: Omit<MaterialLine, 'status' | 'missing'> & { missing?: string[] }): MaterialLine => {
  const missing = [...(l.missing ?? [])];
  if (!l.itemId && !missing.length) missing.push('no stock item is set for it');
  if (!missing.length && !(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) missing.push('it works out to nothing: check its rate');
  return missing.length ? { ...l, quantity: null, status: 'incomplete', missing: [...new Set(missing)] } : { ...l, status: 'complete', missing: [] };
};

/** Glue in grams: the pasting step's input pieces × grams a piece (test 03: 10,300 × 0.2 g = 2,060 g); the finished quantity never stands in for the step's input */
export const glueGrams = (pastingInputPieces: number, gramsPerPiece: number) => Math.round(pastingInputPieces * gramsPerPiece * 1000) / 1000;

/** The plan's calculation status: Complete only when every line is (PDF page 15: Incomplete blocks approval and release) */
export const calcStatusOf = (lines: MaterialLine[]): LineStatus => (lines.length && lines.every((l) => l.status === 'complete') ? 'complete' : 'incomplete');

/** Each Incomplete line in words ("Glue: no glue rate on the pasting option"), for the blocked Approve button */
export const incompleteWords = (lines: MaterialLine[]): string[] => lines.filter((l) => l.status === 'incomplete')
  .map((l) => `${LINE_KIND_WORDS[l.kind]}${l.itemName ? ` (${l.itemName})` : ''}: ${l.missing.join('; ')}`);

/**
 * Why the plan may not be approved now, every reason (empty: it may): it is not a draft, the Job Sheet was changed since
 * (its revision), the route is wrong, the quantities fail, a line is
 * Incomplete, or the maker
 * approves their own plan when the setting says they may not (PDF page 17: the maker of a record cannot approve it)
 */
export const approvalBlockers = (p: {
  status: string; revision: number; sheetRevision: number; steps: PlanStep[]; quantities: PlannedQuantities; lines: MaterialLine[];
  madeBy: string | null; userId: string; makerMayApprove: boolean;
}): string[] => {
  if (p.status !== 'draft') return [`It is ${p.status === 'approved' ? 'approved already' : p.status}`];
  const out: string[] = [];
  if (p.sheetRevision !== p.revision) out.push(`The Job Sheet was changed (revision ${p.sheetRevision}): make the plan again from it`);
  out.push(...routeProblems(p.steps));
  if (!out.length) out.push(...p.quantities.problems);
  out.push(...incompleteWords(p.lines));
  if (!p.lines.length) out.push('It has no material lines');
  if (!p.makerMayApprove && p.madeBy && p.madeBy === p.userId) out.push('The one who made the plan cannot approve it');
  return out;
};

/** One product's pieces on an older sheet of several products: its UPS's share of them, up (a sheet of one product: all) */
export function shareOf(pieces: number, ups: number, allUps: number): number {
  if (!(allUps > 0) || ups >= allUps) return pieces;
  return Math.ceil((pieces * ups) / allUps);
}

/** The ways a paper sheet is cut (the old card's pictures): the pieces of each, and the word that tells it from another of the same pieces */
export const PAPER_CUTS: Record<string, { pieces: number; word?: string }> = {
  '1x1': { pieces: 1 }, '1/2': { pieces: 2 }, '1x3': { pieces: 3, word: 'vertical' }, '2x2': { pieces: 4 }, lshape: { pieces: 3, word: 'L shape' }, '3rows': { pieces: 3, word: 'horizontal' }, '2x3': { pieces: 6 }, '2x4': { pieces: 8 },
};

/** The paper cut in words: "2", "3 (horizontal)" */
export const paperCutWords = (cut: number, pattern: string | null): string => {
  const word = pattern ? PAPER_CUTS[pattern]?.word : undefined;
  return word ? `${cut} (${word})` : String(cut);
};
