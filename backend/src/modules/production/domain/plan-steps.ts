import { DomainError } from '../../../core/domain-error';
import { calculatedMaterial, OperationCatalogue, OperationKind, routingStepsOf } from '../../masters/domain/operations';
import type { PlanStep } from './operations-plan';

/**
 * A Job Card's own operations (Production Planning, owner 2026-11-19; ERPNext: the Work Order's Operations table,
 * copied from the routing and changed while it is a draft). Rules only, no database:
 *   - the card copies its routings the first time the planner changes the plan: the sheet's steps (sheeting … the cut
 *     into pieces) from its first row's routing, each product's pieces' steps (stripping … packing) from its own;
 *   - the planner puts them in another order, within the floor's order (the paper is cut first, made into pieces once,
 *     packed last: the routing's own rule), adds a process (always planned, and only the planner's may be removed), and
 *     chooses a machine, an operator and tools for each;
 *   - the planner sees only the steps that run on this job (the job asks them, or they are required or added); the
 *     others stay where they were, behind the step before them, so a later SOB change still finds them.
 */
export interface CardStep {
  id: string | null;
  seq: number;
  operation: OperationKind;
  /** A pieces' step's product (its SOB); a sheet's step: null */
  sobId: string | null;
  required: boolean;
  added: boolean;
  mayRunOutside: boolean;
  machineId: string | null;
  /** Its Workstation Type (0235): its machine is the free one of the type, found when it is booked */
  machineTypeId?: string | null;
  operatorId: string | null;
  toolIds: string[];
}

const SHEET_STAGES = ['cut', 'sheet', 'convert'];
export const isSheetStep = (operation: OperationKind, kinds: OperationCatalogue) => SHEET_STAGES.includes(kinds.def(operation).stage);

/** The card's steps copied from its rows' routings: the first row's sheet steps, then each row's pieces' steps */
export const copiedSteps = (rows: { sobId: string; routing: { steps: PlanStep[] } | null }[], kinds: OperationCatalogue): CardStep[] => {
  const first = rows.find((r) => r.routing);
  if (!first?.routing) return [];
  const of = (s: PlanStep, sobId: string | null): Omit<CardStep, 'seq'> => ({
    id: null, operation: s.operation, sobId, required: s.required, added: false, mayRunOutside: s.mayRunOutside, machineId: s.workCentreId, operatorId: null, toolIds: [],
  });
  const steps: Omit<CardStep, 'seq'>[] = [...first.routing.steps].sort((a, b) => a.seq - b.seq).filter((s) => isSheetStep(s.operation, kinds)).map((s) => of(s, null));
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.routing || seen.has(r.sobId)) continue;
    seen.add(r.sobId);
    steps.push(...[...r.routing.steps].sort((a, b) => a.seq - b.seq).filter((s) => !isSheetStep(s.operation, kinds)).map((s) => of(s, r.sobId)));
  }
  return steps.map((s, i) => ({ ...s, seq: i + 1 }));
};

/** A row's routing from the card's steps: the sheet's and its own product's, in the card's order */
export const rowStepsOf = (steps: CardStep[], sobId: string): PlanStep[] => [...steps].sort((a, b) => a.seq - b.seq)
  .filter((s) => s.sobId === null || s.sobId === sobId)
  .map((s) => ({
    seq: s.seq, operation: s.operation, required: s.required || s.added, workCentreId: s.machineId, workCentreTypeId: s.machineTypeId ?? null, mayRunOutside: s.mayRunOutside,
    planStepId: s.id, operatorId: s.operatorId, toolIds: s.toolIds,
  }));

/**
 * The card's steps in the planner's new order: the steps it listed (the ones that run), in its order, each followed by
 * the steps that don't run which followed it before (those before the first listed one stay first); numbered again
 */
export const reordered = (before: CardStep[], listed: CardStep[]): CardStep[] => {
  const ordered = [...before].sort((a, b) => a.seq - b.seq);
  const listedIds = new Set(listed.map((s) => s.id).filter(Boolean));
  const hiddenAfter = new Map<string | null, CardStep[]>();
  let anchor: string | null = null;
  for (const s of ordered) {
    if (s.id && listedIds.has(s.id)) { anchor = s.id; continue; }
    if (s.added) continue; // the planner's own, not listed: removed
    hiddenAfter.set(anchor, [...(hiddenAfter.get(anchor) ?? []), s]);
  }
  const out: CardStep[] = [...(hiddenAfter.get(null) ?? [])];
  for (const s of listed) out.push(s, ...((s.id && hiddenAfter.get(s.id)) || []));
  return out.map((s, i) => ({ ...s, seq: i + 1 }));
};

/**
 * The new order checked as a routing is, for the sheet with each product's steps: the floor's order of stages, a
 * process that runs once listed once, gang separation after printing, stripping after a die-cut. Refused in words,
 * the product named when the job has several
 */
export const checkOrder = (steps: CardStep[], sobs: { sobId: string; label: string }[], kinds: OperationCatalogue) => {
  for (const s of steps) {
    if (s.sobId === null && !isSheetStep(s.operation, kinds)) throw new DomainError(`${kinds.label(s.operation)} runs on the pieces: it is a product's step, not the sheet's`, 422);
    if (s.sobId !== null && isSheetStep(s.operation, kinds)) throw new DomainError(`${kinds.label(s.operation)} runs on the sheet: it is the sheet's step, not a product's`, 422);
  }
  for (const sob of sobs) {
    const own = [...steps].sort((a, b) => a.seq - b.seq).filter((s) => s.sobId === null || s.sobId === sob.sobId);
    try {
      routingStepsOf(own.map((s) => ({ operation: s.operation, required: s.required })), kinds);
    } catch (e) {
      if (e instanceof DomainError && sobs.length > 1) throw new DomainError(`${sob.label}: ${e.message}`, e.httpStatus);
      throw e;
    }
  }
};

/**
 * The process a job's material line is for (owner 2026-11-19): the one chosen on the Job Card (inks: printing), else
 * the first of the job's processes (in order) that takes its type; a typed line skips one that has that type
 * calculated (glue goes to pasting, not to printing's inks). None: no process of the job takes it
 */
export const materialStepOf = (line: { itemType: string; operation: string | null; from: 'calculated' | 'entered' }, operations: OperationKind[], kinds: OperationCatalogue): OperationKind | null => {
  if (line.operation && operations.includes(line.operation)) return line.operation;
  const typed = line.from === 'entered';
  return operations.find((op) => kinds.def(op).materials.includes(line.itemType as never) && !(typed && calculatedMaterial(op, line.itemType))) ?? null;
};
