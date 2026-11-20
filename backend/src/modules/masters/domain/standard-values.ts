import { DomainError } from '../../../core/domain-error';
import { GRN_REJECT_BUILT_IN, ReasonKind } from './floor';
import { BuiltInKind, OperationCatalogue, OperationKind, RoutingStepInput } from './operations';
import { minutesOf, percentOf, speedOf, wholeOf } from './production-masters';

/**
 * Standard values per operation (SAP: a routing operation's standard values; D365: operation relations for all items)
 * and the manufacturing baseline (SAP Best Practices content: the starting values a plant is set up with). Rules only,
 * no database.
 */

export interface StandardFigures { speedPerHour: number | null; makeReadyMinutes: number | null; makeReadyWaste: number | null; runningWastePct: number | null }
export const STANDARD_SOURCES = ['estimate', 'factory'] as const;
export type StandardSource = (typeof STANDARD_SOURCES)[number];
export const STANDARD_FIGURES = ['speedPerHour', 'makeReadyMinutes', 'makeReadyWaste', 'runningWastePct'] as const;
export type StandardFigure = (typeof STANDARD_FIGURES)[number];
export const STANDARD_FIGURE_LABELS: Record<StandardFigure, string> = {
  speedPerHour: 'speed', makeReadyMinutes: 'make-ready time', makeReadyWaste: 'make-ready waste', runningWastePct: 'running waste',
};

/** An operation's figures as given (each blank, or a number in its range) */
export const standardFiguresOf = (input: Partial<Record<StandardFigure, unknown>>): StandardFigures => ({
  speedPerHour: speedOf(input.speedPerHour),
  makeReadyMinutes: minutesOf(input.makeReadyMinutes, 'The make-ready time'),
  makeReadyWaste: wholeOf(input.makeReadyWaste, 'The make-ready waste', 0, 100000),
  runningWastePct: percentOf(input.runningWastePct, 'The running waste'),
});

export const standardSourceOf = (value: unknown): StandardSource => {
  if (value === undefined || value === null || value === '') return 'factory';
  if (!STANDARD_SOURCES.includes(value as StandardSource)) throw new DomainError(`The source is estimate or factory (not ${String(value)})`, 422);
  return value as StandardSource;
};

/** A standard as one level keeps it (a plant's own, or every plant's) */
export interface StandardRow extends StandardFigures { operation: OperationKind; plantId: string | null; source: StandardSource }
/** The figure an operation takes and where it came from: the machine's, its plant's standard, the tenant's */
export type FigureFrom = 'machine' | 'plant standard' | 'standard';
export interface ResolvedFigures extends StandardFigures {
  from: Partial<Record<StandardFigure, FigureFrom>>;
  /** The figures that are the ERP's estimates, not the factory's (the plan says so) */
  estimates: StandardFigure[];
}

/**
 * An operation's figures on a machine: each figure the machine's own when it has it, else its plant's standard, else
 * every plant's (D365: the most specific operation relation wins). A figure taken from an estimate is listed.
 */
export const resolveFigures = (operation: OperationKind, machine: Partial<StandardFigures> | null, plantId: string | null, standards: StandardRow[]): ResolvedFigures => {
  const own = standards.find((s) => s.operation === operation && s.plantId !== null && s.plantId === plantId);
  const all = standards.find((s) => s.operation === operation && s.plantId === null);
  const out: ResolvedFigures = { speedPerHour: null, makeReadyMinutes: null, makeReadyWaste: null, runningWastePct: null, from: {}, estimates: [] };
  for (const f of STANDARD_FIGURES) {
    const m = machine?.[f];
    if (m !== null && m !== undefined) {
      out[f] = m;
      out.from[f] = 'machine';
      continue;
    }
    const s = own && own[f] !== null ? own : all && all[f] !== null ? all : null;
    if (!s) continue;
    out[f] = s[f];
    out.from[f] = s === own ? 'plant standard' : 'standard';
    if (s.source === 'estimate') out.estimates.push(f);
  }
  return out;
};

/**
 * The ERP's starting estimates (owner 2026-11-02: "take the values according to you"; lead's figures): typical of a
 * mid-size sheet-fed offset carton plant, NOT measured at the factory. Loaded as source 'estimate' for every plant;
 * a machine's own figure or the factory's standard replaces them. Speeds in the operation's input unit (sheets; pieces
 * from stripping on); make-ready waste per plate change on printing (and the coating plate), else per make-ready.
 * Colours in one pass have no estimate: a machine fact, a wrong guess would split the printing passes wrongly.
 */
export const ESTIMATED_STANDARDS: Record<BuiltInKind, StandardFigures> = {
  sheeting: { speedPerHour: 5000, makeReadyMinutes: 10, makeReadyWaste: 0, runningWastePct: 0 },
  printing: { speedPerHour: 7000, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1 },
  coating: { speedPerHour: 4000, makeReadyMinutes: 20, makeReadyWaste: 20, runningWastePct: 0.5 },
  gang_separation: { speedPerHour: 5000, makeReadyMinutes: 10, makeReadyWaste: 0, runningWastePct: 0 },
  lamination: { speedPerHour: 2500, makeReadyMinutes: 15, makeReadyWaste: 10, runningWastePct: 0.5 },
  foil: { speedPerHour: 1500, makeReadyMinutes: 45, makeReadyWaste: 30, runningWastePct: 1 },
  spot_uv: { speedPerHour: 1500, makeReadyMinutes: 30, makeReadyWaste: 20, runningWastePct: 1 },
  emboss: { speedPerHour: 2000, makeReadyMinutes: 40, makeReadyWaste: 30, runningWastePct: 1 },
  die_cut: { speedPerHour: 3000, makeReadyMinutes: 60, makeReadyWaste: 30, runningWastePct: 0.5 },
  die_cut_emboss: { speedPerHour: 3000, makeReadyMinutes: 60, makeReadyWaste: 30, runningWastePct: 0.5 },
  guillotine: { speedPerHour: 5000, makeReadyMinutes: 10, makeReadyWaste: 0, runningWastePct: 0 },
  stripping: { speedPerHour: 5000, makeReadyMinutes: 0, makeReadyWaste: 0, runningWastePct: 0.5 },
  pasting: { speedPerHour: 10000, makeReadyMinutes: 30, makeReadyWaste: 50, runningWastePct: 1 },
  folding: { speedPerHour: 8000, makeReadyMinutes: 15, makeReadyWaste: 20, runningWastePct: 0.5 },
  binding: { speedPerHour: 1000, makeReadyMinutes: 30, makeReadyWaste: 10, runningWastePct: 1 },
  packing: { speedPerHour: 10000, makeReadyMinutes: 0, makeReadyWaste: 0, runningWastePct: 0 },
};

/** The operations the owner sends to job workers (decision 8, 2026-11-02): their steps may run outside */
export const MAY_RUN_OUTSIDE: readonly BuiltInKind[] = ['lamination', 'foil', 'die_cut', 'die_cut_emboss'];
/** A step that may run at a job worker: those, and the factory's own process types (often done outside) */
export const mayRunOutside = (operation: OperationKind, kinds: OperationCatalogue) => !kinds.def(operation).builtIn || (MAY_RUN_OUTSIDE as readonly string[]).includes(operation);

/**
 * The plant's standard routing (SAP: a reference routing; D365: a route for all items), for a category with none of
 * its own: every operation in the floor's order, each only when the job asks it, packing always; a step's default work
 * centre the one machine of the plant that runs it (none when none or several: the planner then asks for it). The
 * factory's own active process types too, each only when the job asks it
 */
export const standardRoutingSteps = (machines: { id: string; operationKinds: string[]; outside: boolean }[], kinds: OperationCatalogue): RoutingStepInput[] =>
  kinds.codes({ activeOnly: true }).map((operation) => {
    const outsideOk = mayRunOutside(operation, kinds);
    const runs = machines.filter((m) => m.operationKinds.includes(operation) && (!m.outside || outsideOk));
    const inside = runs.filter((m) => !m.outside);
    const only = inside.length === 1 ? inside[0] : inside.length === 0 && runs.length === 1 ? runs[0] : null;
    return { operation, required: kinds.def(operation).stage === 'pack', workCentreId: only?.id ?? null, mayRunOutside: outsideOk };
  });

/** The rows of the machines table that are no machine: what the Process Master keeps behind its screen */
export const WORK_AREA_TYPE = 'Work Area';
export const JOB_WORKER_TYPE = 'Job Worker';

/** A plain place inside the factory for a process no machine or job worker runs (owner 2026-11-05). The press is the job's own */
export const BASELINE_WORK_AREAS: { name: string; operations: OperationKind[] }[] = [
  { name: 'Cutting', operations: ['sheeting', 'gang_separation', 'guillotine'] },
  { name: 'Coating', operations: ['coating'] },
  { name: 'Lamination', operations: ['lamination'] },
  { name: 'Foil Stamping', operations: ['foil'] },
  { name: 'Spot UV', operations: ['spot_uv'] },
  { name: 'Emboss', operations: ['emboss'] },
  { name: 'Die Cutting', operations: ['die_cut', 'die_cut_emboss'] },
  { name: 'Stripping', operations: ['stripping'] },
  { name: 'Pasting', operations: ['pasting'] },
  { name: 'Folding', operations: ['folding'] },
  { name: 'Binding', operations: ['binding'] },
  { name: 'Packing', operations: ['packing'] },
];

/** The starting reasons (the floor renames or adds its own; "Other" needs a note) */
export const BASELINE_REASONS: { kind: ReasonKind; code: string; label: string; needsNote: boolean }[] = [
  { kind: 'waste', code: 'MAKE_READY', label: 'Make-ready spoilage', needsNote: false },
  { kind: 'waste', code: 'COLOUR', label: 'Colour variation', needsNote: false },
  { kind: 'waste', code: 'REGISTER', label: 'Out of register', needsNote: false },
  { kind: 'waste', code: 'SET_OFF', label: 'Set-off / smudge', needsNote: false },
  { kind: 'waste', code: 'PAPER', label: 'Paper defect', needsNote: false },
  { kind: 'waste', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'downtime', code: 'POWER', label: 'Power cut', needsNote: false },
  { kind: 'downtime', code: 'BREAKDOWN', label: 'Machine breakdown', needsNote: true },
  { kind: 'downtime', code: 'NO_MATERIAL', label: 'Waiting for material', needsNote: false },
  { kind: 'downtime', code: 'NO_TOOL', label: 'Waiting for plate, die or block', needsNote: false },
  { kind: 'downtime', code: 'NO_OPERATOR', label: 'No operator', needsNote: false },
  { kind: 'downtime', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'qc_reject', code: 'COLOUR', label: 'Colour not matching the approved proof', needsNote: false },
  { kind: 'qc_reject', code: 'PRINT', label: 'Print defect (spots, scratches, missing print)', needsNote: false },
  { kind: 'qc_reject', code: 'CUTTING', label: 'Cutting or creasing defect', needsNote: false },
  { kind: 'qc_reject', code: 'PASTING', label: 'Pasting defect', needsNote: false },
  { kind: 'qc_reject', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'close_short', code: 'PAPER_SHORT', label: 'Paper finished', needsNote: true },
  { kind: 'close_short', code: 'CUSTOMER', label: 'Customer took less', needsNote: true },
  { kind: 'close_short', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'reprint', code: 'QC_REJECT', label: 'Rejected at QC', needsNote: false },
  { kind: 'reprint', code: 'CUSTOMER', label: 'Customer changed the artwork', needsNote: true },
  { kind: 'reprint', code: 'OTHER', label: 'Other', needsNote: true },
  // The GRN QC's reject reasons (the ten the app had built in)
  ...Object.entries(GRN_REJECT_BUILT_IN).map(([code, label]) => ({ kind: 'grn_reject' as ReasonKind, code: code.toUpperCase(), label, needsNote: code === 'other' })),
];

/** The starting shifts of a plant with none: two of twelve hours, the night one past midnight */
export const BASELINE_SHIFTS = [
  { name: 'Day', startsAt: '08:00', endsAt: '20:00' },
  { name: 'Night', startsAt: '20:00', endsAt: '08:00' },
];
