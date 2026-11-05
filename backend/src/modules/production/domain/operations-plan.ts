import { OPERATION_KINDS, OperationKind, operationsAsked, ProcessAsked, Side } from '../../masters/domain/operations';
import { resolveFigures, STANDARD_FIGURE_LABELS, StandardRow } from '../../masters/domain/standard-values';

/**
 * The operations a Job Card runs through (manufacturing spec D2; M1b), planned from its routing and what its SOBs ask.
 * Rules only, no database:
 *   - the sheet's operations (sheeting, printing, coating … the cut into pieces) from the routing of the card's first row,
 *     the pieces' operations (stripping, pasting … packing) from each row's own routing, for that row's SOB;
 *   - a routing step is planned when the job asks it (its SOB) or the step is required; an operation the job asks that its
 *     routing lacks blocks the release (owner 2026-11-02), as a step with no work centre does;
 *   - one operation per printed side (owner 2026-11-02), a side printed in passes when it has more colours than its
 *     machine prints at once; a step the routing lists twice runs twice;
 *   - quantities flow: each operation takes what the one before it gives, less its allowance (make-ready waste per plate
 *     change, running waste %), the cut into pieces gives good sheets × the sheet's UPS, the pieces' operations each
 *     SOB's pieces (its rows' UPS); minutes from the make-ready time and speed;
 *   - each figure the machine's own, else the plant's standard value for the operation, else every plant's (D365's
 *     operation relations); a figure that is the ERP's estimate is listed on the operation (estimates).
 * The plan is the baseline frozen at release; the live sequence may change after it (M1d).
 */

/** A step's minutes on a machine: its make-ready, and its quantity at the machine's speed */
export const timeOf = (f: { makeReadyMinutes: number | null; speedPerHour: number | null }, plannedIn: number) => ({
  setupMinutes: f.makeReadyMinutes,
  runMinutes: f.speedPerHour ? Math.round((plannedIn / f.speedPerHour) * 60 * 100) / 100 : null,
});

export interface PlanStep { seq: number; operation: OperationKind; required: boolean; workCentreId: string | null; mayRunOutside: boolean }

/**
 * Where a routing's steps run (D365: a resource found by its capability; the Machine master says what each place does): a
 * step with no machine of its own takes the plant's place that runs it, ours before a job worker's, and may run outside
 * when a job worker does it. The press is the job's own, chosen on its page
 */
export const placedSteps = (steps: PlanStep[], places: { id: string; operationKinds: string[]; outside: boolean }[]): PlanStep[] => steps.map((s) => {
  if (s.operation === 'printing') return s;
  const runs = places.filter((m) => m.operationKinds.includes(s.operation));
  return { ...s, workCentreId: s.workCentreId ?? (runs.find((m) => !m.outside) ?? runs[0])?.id ?? null, mayRunOutside: s.mayRunOutside || runs.some((m) => m.outside) };
});
export interface PlanWorkCentre {
  id: string; name: string; outside: boolean; supplierId: string | null; operationKinds: string[]; maxColours: number | null; speedPerHour: number | null;
  makeReadyMinutes: number | null; makeReadyWasteSheets: number | null; runningWastePct: number | null;
}
export interface PlanRow { sobId: string; sobNumber: string; ups: number; productionQty: number; routing: { id: string; steps: PlanStep[] } | null; routingName: string }

export interface PlanInput {
  cardNumber: string;
  paperCut: number;
  /** Paper sheets the job uses (its MR's), and the printing sheets with their wastage */
  paperSheets: number;
  printingSheets: number;
  process: ProcessAsked;
  rows: PlanRow[];
  workCentres: Map<string, PlanWorkCentre>;
  /** The press the job is printed on, chosen on its Job Sheet: it runs the printing steps, whatever the routing's default */
  printingMachineId?: string | null;
  /** The card's plant and the standard values its operations take (its own and every plant's) */
  plantId?: string | null;
  standards?: StandardRow[];
}

export interface PlannedOperation {
  seq: number;
  operation: OperationKind;
  side: Side | null;
  pass: number;
  /** The SOB a pieces' operation is for (null: the whole sheet) */
  sobId: string | null;
  required: boolean;
  routingStepSeq: number;
  workCentreId: string | null;
  outside: boolean;
  supplierId: string | null;
  mayRunOutside: boolean;
  unitIn: 'Sheets' | 'Pcs';
  unitOut: 'Sheets' | 'Pcs';
  plannedIn: number;
  allowance: number;
  plannedOut: number;
  setupMinutes: number | null;
  runMinutes: number | null;
  /** The process steps that make its tools (plates, the die, the blocks) */
  toolSteps: string[];
  colours: number | null;
  /** The figures taken from the ERP's estimates, not the factory's (speed, make-ready time, make-ready waste, running waste) */
  estimates: string[];
}

const SHEET_STAGES = ['cut', 'sheet', 'convert'];
const coloursOn = (process: ProcessAsked, side: Side) => {
  const sides = process.sobs.map((s) => s[side]);
  const cmyk = ['c', 'm', 'y', 'k'].filter((c) => sides.some((x) => x.colors?.[c])).length;
  const pantones = new Set(sides.flatMap((x) => x.pantoneInkIds ?? [])).size || (sides.some((x) => x.colors?.pantone) ? 1 : 0);
  return cmyk + pantones;
};
const round = (n: number) => Math.round(n);

export const planOperations = (input: PlanInput): { operations: PlannedOperation[]; blocks: string[] } => {
  const blocks: string[] = [];
  const { operations: asked } = operationsAsked(input.process);
  const askedOf = (k: OperationKind) => asked.find((a) => a.operation === k);
  const first = input.rows[0];
  for (const r of input.rows) if (!r.routing) blocks.push(`${r.sobNumber}: ${r.routingName} has no active routing at this plant`);
  if (!first?.routing) return { operations: [], blocks };

  // An operation the job asks that the routings lack (owner: the release is refused)
  const sheetSteps = first.routing.steps.filter((s) => SHEET_STAGES.includes(OPERATION_KINDS[s.operation].stage));
  for (const a of asked) {
    const stage = OPERATION_KINDS[a.operation].stage;
    if (SHEET_STAGES.includes(stage)) {
      if (!sheetSteps.some((s) => s.operation === a.operation)) blocks.push(`${first.routingName}'s routing has no step for ${OPERATION_KINDS[a.operation].label} (asked by its SOB): add it to the routing first`);
    } else {
      for (const r of input.rows.filter((x) => a.sobIds.includes(x.sobId) && x.routing)) {
        if (!(r.routing as { steps: PlanStep[] }).steps.some((s) => s.operation === a.operation)) blocks.push(`${r.routingName}'s routing has no step for ${OPERATION_KINDS[a.operation].label} (asked by ${r.sobNumber}): add it to the routing first`);
      }
    }
  }

  const out: PlannedOperation[] = [];
  const wcOf = (step: PlanStep) => {
    const id = (step.operation === 'printing' && input.printingMachineId) || step.workCentreId;
    return id ? input.workCentres.get(id) ?? null : null;
  };
  const figuresOf = (operation: OperationKind, wc: PlanWorkCentre | null) => resolveFigures(operation, wc && {
    speedPerHour: wc.speedPerHour, makeReadyMinutes: wc.makeReadyMinutes, makeReadyWaste: wc.makeReadyWasteSheets, runningWastePct: wc.runningWastePct,
  }, input.plantId ?? null, input.standards ?? []);
  const allowanceOf = (f: ReturnType<typeof figuresOf>, plannedIn: number, plates: number) =>
    round((f.makeReadyWaste ?? 0) * Math.max(1, plates) + (plannedIn * (f.runningWastePct ?? 0)) / 100);
  const push = (step: PlanStep, o: { side: Side | null; pass: number; sobId: string | null; plannedIn: number; plates: number; colours: number | null; unitOut?: 'Sheets' | 'Pcs'; outOf?: (good: number) => number }) => {
    const wc = wcOf(step);
    const named = `${OPERATION_KINDS[step.operation].label}${o.side ? ` (${o.side})` : ''}`;
    if (!wc) blocks.push(step.operation === 'printing' ? `${named}: no press (choose it on the job's page)` : `${named}: no work centre (give a machine or job worker this step on the Machine master)`);
    // A routing's machine was checked when it was saved; the Job Sheet's press only here
    else if (step.operation === 'printing' && wc.id === input.printingMachineId && !wc.operationKinds.includes('printing')) blocks.push(`${named}: ${wc.name} does not run it (add it to the machine's operations)`);
    const figures = figuresOf(step.operation, wc);
    const allowance = allowanceOf(figures, o.plannedIn, o.plates);
    const good = Math.max(0, o.plannedIn - allowance);
    out.push({
      seq: out.length + 1, operation: step.operation, side: o.side, pass: o.pass, sobId: o.sobId, required: step.required, routingStepSeq: step.seq,
      workCentreId: wc?.id ?? null, outside: wc?.outside ?? false, supplierId: wc?.supplierId ?? null, mayRunOutside: step.mayRunOutside,
      unitIn: OPERATION_KINDS[step.operation].unitIn, unitOut: o.unitOut ?? OPERATION_KINDS[step.operation].unitOut,
      plannedIn: o.plannedIn, allowance, plannedOut: o.outOf ? o.outOf(good) : good, ...timeOf(figures, o.plannedIn),
      toolSteps: [...OPERATION_KINDS[step.operation].tools], colours: o.colours, estimates: figures.estimates.map((f) => STANDARD_FIGURE_LABELS[f]),
    });
    return o.outOf ? o.outOf(good) : good;
  };

  // The sheet: sheeting (paper sheets into printing sheets), its operations per side and pass, the cut into pieces
  let sheets = input.printingSheets;
  let goodSheetsAtCut = sheets;
  const upsOnSheet = input.rows.reduce((t, r) => t + r.ups, 0);
  for (const step of sheetSteps) {
    const kind = OPERATION_KINDS[step.operation];
    const a = askedOf(step.operation);
    if (!a && !step.required) continue;
    if (kind.stage === 'cut') {
      const made = push(step, { side: null, pass: 1, sobId: null, plannedIn: input.paperSheets, plates: 0, colours: null, outOf: (good) => good * input.paperCut });
      sheets = Math.min(sheets, made);
      continue;
    }
    if (kind.stage === 'convert') {
      // The rows' pieces come from the good sheets the cut gives (after its own allowance)
      push(step, { side: null, pass: 1, sobId: null, plannedIn: sheets, plates: 0, colours: null, outOf: (good) => { goodSheetsAtCut = good; return good * upsOnSheet; } });
      continue;
    }
    const sides: (Side | null)[] = kind.perSide ? (a?.sides.length ? a.sides : ['front']) : [null];
    for (const side of sides) {
      if (step.operation === 'printing' && side) {
        const colours = coloursOn(input.process, side);
        const per = wcOf(step)?.maxColours ?? colours;
        const passes = Math.max(1, Math.ceil(colours / Math.max(1, per)));
        for (let pass = 1; pass <= passes; pass += 1) {
          const inPass = Math.min(per, colours - (pass - 1) * per);
          sheets = push(step, { side, pass, sobId: null, plannedIn: sheets, plates: inPass, colours: inPass });
        }
      } else {
        sheets = push(step, { side, pass: 1, sobId: null, plannedIn: sheets, plates: step.operation === 'coating' ? 1 : 0, colours: null });
      }
    }
  }
  if (!sheetSteps.some((s) => OPERATION_KINDS[s.operation].stage === 'convert' && (askedOf(s.operation) || s.required))) goodSheetsAtCut = sheets;

  // The pieces: each row's SOB from its own routing, on its pieces (good sheets at the cut × its UPS)
  for (const r of input.rows) {
    if (!r.routing) continue;
    let pieces = goodSheetsAtCut * r.ups;
    for (const step of r.routing.steps.filter((s) => !SHEET_STAGES.includes(OPERATION_KINDS[s.operation].stage))) {
      const a = askedOf(step.operation);
      if (!(a?.sobIds.includes(r.sobId)) && !step.required) continue;
      pieces = push(step, { side: null, pass: 1, sobId: r.sobId, plannedIn: pieces, plates: 0, colours: null });
    }
  }
  return { operations: out, blocks: [...new Set(blocks)] };
};
