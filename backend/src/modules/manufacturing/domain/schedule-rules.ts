import { DomainError } from '../../../core/domain-error';
import { OPERATION_KINDS, OperationKind } from '../../masters/domain/operations';

/**
 * The schedule of a released job (M1d; manufacturing spec D3). Rules only, no database. The order of its steps follows the
 * job: paper is cut first, the sheet's operations, the cut into pieces, the pieces' steps, packing last; a side is printed
 * before its finishes and its passes run in order. Anything else is the planner's choice (print the front, coat it, then
 * print the back). A day that runs ahead of the step before it, or a machine over its hours, is said, not refused: the
 * planner knows the floor (SAP: infinite capacity planning with the overload shown).
 */
export interface OrderedStep { operation: string; label: string; side: string | null; passNo: number; sobId: string | null; baselineSeq: number }
export interface ScheduledStep { operation: string; label: string; sobId: string | null; liveSeq: number; plannedDay: string | null }

const STAGES = ['cut', 'sheet', 'convert', 'piece', 'pack'];
const stageOf = (operation: string) => STAGES.indexOf(OPERATION_KINDS[operation as OperationKind].stage);
const named = (s: OrderedStep) => `${s.label}${s.side ? ` (${s.side}${s.passNo > 1 ? `, pass ${s.passNo}` : ''})` : ''}`;

/** Must this step run before that one, whatever the planner asks? */
const mustPrecede = (a: OrderedStep, b: OrderedStep) => {
  const pieces = a.sobId !== null && b.sobId !== null && a.sobId !== b.sobId;
  if (pieces) return false;
  if (stageOf(a.operation) !== stageOf(b.operation)) return stageOf(a.operation) < stageOf(b.operation);
  if (a.sobId === null && b.sobId !== null) return true;
  if (a.operation === b.operation) return a.side === b.side && a.passNo < b.passNo;
  // A side's printing before its finishes, as the routing has them; a finish of no side after all the printing
  if (a.operation === 'printing' && (b.side === null || b.side === a.side)) return a.baselineSeq < b.baselineSeq;
  return false;
};

/** The steps in the order asked, refused if the job can't run them so */
export const checkOrder = (steps: OrderedStep[]) => {
  steps.forEach((later, i) => {
    const first = steps.slice(i + 1).find((s) => mustPrecede(s, later));
    if (first) throw new DomainError(`${named(later)} can't run before ${named(first)}`, 422);
  });
};

/** A step planned before the step it waits for, in words */
export const dayWarnings = (steps: ScheduledStep[]): string[] => {
  const out: string[] = [];
  const sorted = [...steps].sort((a, b) => a.liveSeq - b.liveSeq);
  sorted.forEach((s, i) => {
    if (!s.plannedDay) return;
    const before = sorted.slice(0, i).filter((p) => p.plannedDay && (p.sobId === null || p.sobId === s.sobId));
    const late = before.find((p) => (p.plannedDay as string) > (s.plannedDay as string));
    if (late) out.push(`${s.label} is planned on ${s.plannedDay}, before ${late.label} on ${late.plannedDay}`);
  });
  return out;
};

const GROUPS: [string, (kinds: string[]) => boolean][] = [
  ['Cutting', (k) => k.includes('sheeting')],
  ['Printing', (k) => k.includes('printing')],
  ['Sheet finishing', (k) => k.some((o) => OPERATION_KINDS[o as OperationKind]?.stage === 'sheet')],
  ['Die-cutting', (k) => k.some((o) => OPERATION_KINDS[o as OperationKind]?.stage === 'convert')],
  ['Finishing', (k) => k.some((o) => OPERATION_KINDS[o as OperationKind]?.stage === 'piece')],
  ['Packing', (k) => k.includes('packing')],
];
/** Where a machine sits on the board, in the order of the work; a job worker's after the plant's own */
export const machineGroupOf = (m: { operationKinds: string[]; outside: boolean }) => {
  if (m.outside) return { rank: GROUPS.length + 1, group: 'Job workers' };
  const at = GROUPS.findIndex(([, has]) => has(m.operationKinds));
  return at < 0 ? { rank: GROUPS.length, group: 'Other' } : { rank: at, group: GROUPS[at][0] };
};

/** The minutes a step takes on its machine */
export const minutesOf = (s: { setupMinutes: unknown; runMinutes: unknown }) => Math.round((Number(s.setupMinutes) || 0) + (Number(s.runMinutes) || 0));

/** A real day, as YYYY-MM-DD */
export const isDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** The days from..to, both included */
export const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d = new Date(d.getTime() + 864e5)) out.push(d.toISOString().slice(0, 10));
  return out;
};
