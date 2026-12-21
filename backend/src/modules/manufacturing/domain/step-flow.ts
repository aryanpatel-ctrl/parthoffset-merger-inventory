/**
 * What a job's steps may take and give (manufacturing F4; ERPNext: a Job Card can't complete more than the operation
 * before it). Rules only, no database. Quantities between steps are operation figures, not stock.
 *
 * - A step's source: the nearest earlier step of the job (by its order) that is sheet-level (no product) or of the same
 *   product; none: the paper issued to the job (its first step).
 * - What a step gives of its good: good × its own conversion, read from its frozen plan: planned out ÷ (planned in − its
 *   allowance): sheeting gives the paper cut, die-cut the UPS, the others 1.
 * - What a step may take (its available): what its source gave, scaled as its plan was (planned in ÷ the source's planned
 *   out: 1 in a plain chain, a ganged sheet's sheets per parent after separation), less what it already took. Its first
 *   step's source is the paper issued to the job, scaled the same way against the job's paper sheets.
 * - What a step took: its entries' good, waste and what a final entry did not account for; a final entry closes it.
 */
export interface StepFacts {
  id: string;
  seq: number;
  sobId: string | null;
  plannedIn: number;
  allowance: number;
  plannedOut: number;
  /** Its live entries, summed */
  good: number;
  waste: number;
  notAccounted: number;
  final: boolean;
  /** Its output waits for its in-process quality check (domain/in-process-check.ts): it gives the next step nothing yet */
  held?: boolean;
  /** Good its corrective cards made of what it wasted (owner 2026-12-12), in its output's unit: it goes on as its own */
  reworked?: number;
  /**
   * QC by quantity (owner 2026-12-13; domain/in-process-check.ts): of its good, what may go on (in its unit in): its
   * checks' accepted (and what is still to inspect under Warn). Unset: all its good
   */
  passed?: number;
  /** Its process waits for the step before it to finish (owner 2026-12-13): nothing to take until that step's final entry */
  waitsForPrevious?: boolean;
  /** Run at a job worker (its challans move its work; no WIP Transfer into it) */
  outside?: boolean;
  /**
   * The final flow (owner 2026-12-14, domain/in-process-check.ts PROCESS_FLOW): what WIP Transfers brought it, received,
   * in its source's unit out. Set: it may take only that (an in-house step with a step before it); unset: what its source gave
   */
  received?: number;
  /**
   * The final flow's cutover (PROCESS_FLOW_FROM): what its entries made before it handed on with no WIP Transfer, in its
   * unit out (their good less what checks made then failed or held). The next step has it as received; it is not transferable
   */
  handedOn?: number;
  /** The cutover: its good entered before it, and what checks made before it counted (accepted, failed, on hold), in its unit in */
  before?: { good: number; checked: number };
  /** The final flow: its live WIP Transfers out (in transit and received), in its unit out; of them, still in transit */
  transferredOut?: number;
  inTransitOut?: number;
}

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The final flow (owner 2026-12-14): what a step may still send to the next step on a WIP Transfer, in its unit out:
 * what it gave (its accepted output, and what its corrective cards reworked), less what it handed on before the cutover
 * and its live transfers. With part batches
 * off (the Process Master), nothing until its final entry
 */
export const transferableFrom = (step: StepFacts, opts: { partialTransfer: boolean; minTransfer?: number | null }) => {
  if (!opts.partialTransfer && !step.final) return 0;
  const left = Math.max(0, Math.floor(q3(givenBy(step) - (step.handedOn ?? 0) - (step.transferredOut ?? 0)) * 1000) / 1000);
  // Minimum transfer quantity (owner 2026-12-21): a part batch waits until that much is accepted; the last (completed) may be less
  return !step.final && opts.minTransfer && left < opts.minTransfer ? 0 : left;
};

/**
 * Why a WIP Transfer of `asked` is refused by the process's minimum transfer quantity (null: it may go): a part batch
 * sends at least the minimum; once the step is completed its last batch is all that is left, whatever it is
 */
export const minTransferRefusal = (step: Pick<StepFacts, 'final'>, asked: number, available: number, opts: { minTransfer?: number | null; label: string; unit: string }) => {
  const min = opts.minTransfer;
  if (!min || asked >= min - 0.0005) return null;
  const words = (n: number) => q3(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (!step.final) return `${opts.label} sends at least ${words(min)} ${opts.unit} at a time (Process Master: minimum transfer quantity); its last batch, once completed, may be less`;
  return asked < available - 0.0005 ? `${opts.label} sends at least ${words(min)} ${opts.unit} at a time: its last batch is all that is left (${words(available)} ${opts.unit})` : null;
};

/** Out per good unit in, from the frozen plan */
export const conversionOf = (s: Pick<StepFacts, 'plannedIn' | 'allowance' | 'plannedOut'>) => {
  const good = s.plannedIn - s.allowance;
  return good > 0 && s.plannedOut > 0 ? s.plannedOut / good : 1;
};

export const sourceOf = (steps: StepFacts[], step: StepFacts): StepFacts | null =>
  [...steps].filter((s) => s.seq < step.seq && (s.sobId === null || s.sobId === step.sobId)).sort((a, b) => b.seq - a.seq)[0] ?? null;

/**
 * A step's final entry while the step before it is still open is refused: more is still to come to it, and closing it
 * would close it on nothing (ERPNext: a Job Card is not completed with no quantity). The step before it, else null
 */
export const finalTooEarly = (steps: StepFacts[], step: StepFacts): StepFacts | null => {
  const source = sourceOf(steps, step);
  return source && !source.final ? source : null;
};

/**
 * What may still come to a step from the step before it once that step has its own final entry (plan.txt walk
 * 2026-12-20: 30 reworked sheets passed QC after the next step, at a job worker, had finished, and were left behind):
 * its output waiting for QC, on hold, put in rework, and (the final flow) accepted but not sent on, or on its way. A step
 * takes its final entry once none is left; each has its way out (inspect and send on, Decide hold, a Rejection Note).
 * In the step before's unit in (QC) and in what this step takes (sent on). `entering`: the final entry's good and waste
 */
export const stillComing = (steps: StepFacts[], step: StepFacts, opts: { flow: boolean; entering: number }) => {
  const source = sourceOf(steps, step);
  if (!source || !source.final) return null;
  const s = source as StepFacts & { toInspect?: number; onHold?: number; reworkWaiting?: number };
  const scale = source.plannedOut > 0 ? step.plannedIn / source.plannedOut : 1;
  // An outside step is sent its work on challans: what the step before accepted that never went is what it gave less
  // what this step took; an in-house step of the final flow takes what WIP Transfers brought it
  const notSent = step.outside ? Math.max(0, Math.floor(q3(givenBy(source) * scale - takenBy(step) - opts.entering)))
    : opts.flow && step.received !== undefined ? Math.floor(transferableFrom(source, { partialTransfer: true })) : 0;
  const coming = {
    source, toInspect: q3(s.toInspect ?? 0), onHold: q3(s.onHold ?? 0), rework: q3(s.reworkWaiting ?? 0), notSent,
    inTransit: opts.flow && !step.outside ? q3(source.inTransitOut ?? 0) : 0,
  };
  return coming.toInspect > 0 || coming.onHold > 0 || coming.rework > 0 || coming.notSent > 0 || coming.inTransit > 0 ? coming : null;
};

export const takenBy = (s: Pick<StepFacts, 'good' | 'waste' | 'notAccounted'>) => q3(s.good + s.waste + s.notAccounted);
/**
 * What a step gives on: its good (what its quantity checks passed of it) × its conversion, and what its corrective cards reworked of its waste (never more than
 * that waste gave up: its waste × its conversion)
 */
export const givenBy = (s: StepFacts) => q3((s.passed ?? s.good) * conversionOf(s) + Math.min(Math.max(0, s.reworked ?? 0), Math.max(0, s.waste * conversionOf(s))));

/** What the step may still take now (0 once it has its final entry) */
export const availableTo = (steps: StepFacts[], step: StepFacts, job: { paperIssued: number; paperSheets: number }) => {
  if (step.final) return 0;
  const source = sourceOf(steps, step);
  // The final flow: only what it received on WIP Transfers (its source's QC and transfer are done already)
  const reach = source && step.received !== undefined ? (step.waitsForPrevious && !source.final ? 0 : step.received * (source.plannedOut > 0 ? step.plannedIn / source.plannedOut : 1))
    : source?.held || (step.waitsForPrevious && source && !source.final) ? 0
    : source
    ? givenBy(source) * (source.plannedOut > 0 ? step.plannedIn / source.plannedOut : 1)
    : job.paperIssued * (job.paperSheets > 0 ? step.plannedIn / job.paperSheets : 1);
  return Math.max(0, Math.floor(q3(reach - takenBy(step)) * 1000) / 1000);
};

/** The later steps fed by this one (directly) */
export const fedBy = (steps: StepFacts[], step: StepFacts) => steps.filter((s) => sourceOf(steps, s)?.id === step.id);

/**
 * Whether the step may lose this much of what it gave (its latest entry reversed): never below what the steps it feeds
 * took, scaled as their plan was
 */
export const reversalRefusal = (steps: StepFacts[], step: StepFacts, lessGood: number): string | null => {
  const after = { ...step, good: q3(step.good - lessGood) };
  // The final flow: never below what its WIP Transfers sent on
  if ((step.transferredOut ?? 0) > 0 && q3((step.transferredOut ?? 0) - givenBy({ ...after, passed: after.passed === undefined ? undefined : Math.min(after.passed, after.good) })) > 0) {
    return `it sent ${q3(step.transferredOut ?? 0)} on to the next step already on WIP Transfers (cancel or reverse them first)`;
  }
  for (const next of fedBy(steps, step)) {
    const reach = givenBy(after) * (step.plannedOut > 0 ? next.plannedIn / step.plannedOut : 1);
    if (q3(takenBy(next) - reach) > 0) return `the next step has already taken ${takenBy(next)}, more than this step would give without it (${q3(reach)})`;
  }
  return null;
};
