/**
 * The route worked backwards from the packing target (owner 2026-12-13, the workflow PDF: "each step's input = the next
 * step's input + its loss; sheets become pieces at the cut; the allowance once"). Rules only, no database.
 *
 * From the last step back: what a step must give out (the target for the last; the next step's input for the rest) is
 * turned into the good it must make in its own unit (÷ the cut's paper cut, ÷ the die-cut's UPS), then into what it
 * must take in: the smallest input whose allowance (make-ready waste per plate change + running waste %, rounded as the
 * forward plan rounds it) still leaves that good. A sheet step whose output the next piece step takes with no convert
 * step between them converts by the UPS. The first step's input is the paper sheets the target needs.
 */
export interface BackwardStep {
  seq: number;
  unitIn: string;
  unitOut: string;
  plannedIn: number;
  plannedOut: number;
  wasteFixed: number;
  wastePct: number;
  perGood: number;
}
export interface BackwardRow { seq: number; needOut: number; needIn: number; plannedIn: number; plannedOut: number; short: boolean }

/** The forward plan's allowance on an input (operations-plan.ts allowanceOf) */
const allowanceOn = (s: Pick<BackwardStep, 'wasteFixed' | 'wastePct'>, input: number) => Math.round(s.wasteFixed + (input * s.wastePct) / 100);

/** The smallest input that leaves `good` after the step's allowance */
export const inputFor = (s: Pick<BackwardStep, 'wasteFixed' | 'wastePct'>, good: number): number => {
  if (good <= 0) return 0;
  if (s.wastePct >= 100) return Number.POSITIVE_INFINITY;
  let input = Math.max(good, Math.ceil((good + s.wasteFixed) / (1 - s.wastePct / 100)) - 2);
  while (input - allowanceOn(s, input) < good) input += 1;
  // Never more than needed: step down while one less still leaves enough
  while (input > good && input - 1 - allowanceOn(s, input - 1) >= good) input -= 1;
  return input;
};

export const backwardPlan = (steps: BackwardStep[], target: number, ups: number): { rows: BackwardRow[]; firstIn: number } | null => {
  if (!steps.length || !(target > 0)) return null;
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  const rows = new Map<number, BackwardRow>();
  let need = Math.ceil(target);
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const s = ordered[i];
    const next = ordered[i + 1];
    // A sheet step's output taken as pieces by the next with no convert step between: × UPS (the forward plan's goodAtCut ?? sheets)
    const needOut = next && s.unitOut !== next.unitIn && ups > 0 ? Math.ceil(need / ups) : need;
    const good = Math.ceil(needOut / (s.perGood > 0 ? s.perGood : 1));
    const needIn = inputFor(s, good);
    if (!Number.isFinite(needIn)) return null;
    rows.set(s.seq, { seq: s.seq, needOut, needIn, plannedIn: s.plannedIn, plannedOut: s.plannedOut, short: s.plannedIn < needIn });
    need = needIn;
  }
  return { rows: ordered.map((s) => rows.get(s.seq) as BackwardRow), firstIn: need };
};

/**
 * The Extra Sheet the planner enters for the target (the Job Sheet's sheets + extra = the printing sheets; paper sheets =
 * ⌈printing sheets ÷ paper cut⌉): enough printing sheets for the step after the cut, and enough paper for the cut
 */
export const extraSheetsFor = (f: { sheetQuantity: number; paperCut: number; printingNeeded: number; paperNeeded: number }): number =>
  Math.max(0, f.printingNeeded - f.sheetQuantity, (f.paperNeeded - 1) * f.paperCut + 1 - f.sheetQuantity);
