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
}

const q3 = (n: number) => Math.round(n * 1000) / 1000;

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

export const takenBy = (s: Pick<StepFacts, 'good' | 'waste' | 'notAccounted'>) => q3(s.good + s.waste + s.notAccounted);
export const givenBy = (s: StepFacts) => q3(s.good * conversionOf(s));

/** What the step may still take now (0 once it has its final entry) */
export const availableTo = (steps: StepFacts[], step: StepFacts, job: { paperIssued: number; paperSheets: number }) => {
  if (step.final) return 0;
  const source = sourceOf(steps, step);
  const reach = source?.held ? 0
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
  for (const next of fedBy(steps, step)) {
    const reach = givenBy(after) * (step.plannedOut > 0 ? next.plannedIn / step.plannedOut : 1);
    if (q3(takenBy(next) - reach) > 0) return `the next step has already taken ${takenBy(next)}, more than this step would give without it (${q3(reach)})`;
  }
  return null;
};
