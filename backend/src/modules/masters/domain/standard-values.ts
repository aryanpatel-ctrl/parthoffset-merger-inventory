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
  blanking: { speedPerHour: 5000, makeReadyMinutes: 0, makeReadyWaste: 0, runningWastePct: 0 },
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
/** The type words a factory work area and a job worker's place are made with (display only: their kind is machines.place_kind) */
export const WORK_AREA_TYPE = 'Work Area';
export const JOB_WORKER_TYPE = 'Job Worker';

/** A plain place inside the factory for a process no machine or job worker runs (owner 2026-11-05). The press is the job's own */
export const BASELINE_WORK_AREAS: { name: string; operations: OperationKind[] }[] = [
  { name: 'Cutting', operations: ['sheeting', 'guillotine'] },
  { name: 'Coating', operations: ['coating'] },
  { name: 'Lamination', operations: ['lamination'] },
  { name: 'Foil Stamping', operations: ['foil'] },
  { name: 'Spot UV', operations: ['spot_uv'] },
  { name: 'Emboss', operations: ['emboss'] },
  { name: 'Die Cutting', operations: ['die_cut', 'die_cut_emboss'] },
  { name: 'Blanking', operations: ['blanking'] },
  { name: 'Stripping', operations: ['stripping'] },
  { name: 'Pasting', operations: ['pasting'] },
  { name: 'Folding', operations: ['folding'] },
  { name: 'Binding', operations: ['binding'] },
  { name: 'Packing', operations: ['packing'] },
];

/** The starting reasons (the floor renames or adds its own; "Other" needs a note) */
export const BASELINE_REASONS: { kind: ReasonKind; code: string; label: string; needsNote: boolean }[] = [
  // Waste worked out from the sheets run less the good (owner 2026-12-25: nobody types the waste) takes this one unless another is chosen
  { kind: 'waste', code: 'PROCESS', label: 'Process waste', needsNote: false },
  { kind: 'waste', code: 'MAKE_READY', label: 'Make-ready spoilage', needsNote: false },
  { kind: 'waste', code: 'COLOUR', label: 'Colour variation', needsNote: false },
  { kind: 'waste', code: 'REGISTER', label: 'Out of register', needsNote: false },
  { kind: 'waste', code: 'SET_OFF', label: 'Set-off / smudge', needsNote: false },
  { kind: 'waste', code: 'MACHINE_FAULT', label: 'Machine fault', needsNote: false },
  { kind: 'waste', code: 'PAPER', label: 'Paper defect', needsNote: false },
  { kind: 'waste', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'downtime', code: 'POWER', label: 'Power cut', needsNote: false },
  { kind: 'downtime', code: 'BREAKDOWN', label: 'Machine breakdown', needsNote: true },
  { kind: 'downtime', code: 'NO_MATERIAL', label: 'Waiting for material', needsNote: false },
  { kind: 'downtime', code: 'NO_TOOL', label: 'Waiting for plate, die or block', needsNote: false },
  { kind: 'downtime', code: 'NO_OPERATOR', label: 'No operator', needsNote: false },
  // The operator's phone (owner 2026-12-26): a short break asks no count, the end of the shift or day does
  { kind: 'downtime', code: 'BREAK', label: 'Tea / lunch break', needsNote: false },
  { kind: 'downtime', code: 'SHIFT_OVER', label: 'Shift over', needsNote: false },
  { kind: 'downtime', code: 'DAY_OVER', label: 'Day over', needsNote: false },
  // A run stopped because its order was put on hold (owner 2027-01-02)
  { kind: 'downtime', code: 'ORDER_HOLD', label: 'Order on hold', needsNote: false },
  { kind: 'extra_material', code: 'SPOILED', label: 'Sheets spoiled', needsNote: false },
  { kind: 'extra_material', code: 'SHORT', label: 'Less was given', needsNote: false },
  { kind: 'extra_material', code: 'MORE', label: 'More is needed', needsNote: false },
  { kind: 'extra_material', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'downtime', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'qc_reject', code: 'COLOUR', label: 'Colour not matching the approved proof', needsNote: false },
  { kind: 'qc_reject', code: 'PRINT', label: 'Print defect (spots, scratches, missing print)', needsNote: false },
  { kind: 'qc_reject', code: 'REGISTER', label: 'Out of register', needsNote: false },
  { kind: 'qc_reject', code: 'SIZE', label: 'Wrong size', needsNote: false },
  { kind: 'qc_reject', code: 'SETTING', label: 'Machine setting not right', needsNote: false },
  { kind: 'qc_reject', code: 'PLATE_DIE', label: 'Plate or die problem', needsNote: false },
  { kind: 'qc_reject', code: 'PAPER', label: 'Paper defect', needsNote: false },
  { kind: 'qc_reject', code: 'CUTTING', label: 'Cutting or creasing defect', needsNote: false },
  { kind: 'qc_reject', code: 'PASTING', label: 'Pasting defect', needsNote: false },
  { kind: 'qc_reject', code: 'OTHER', label: 'Other', needsNote: true },
  // Whose the rejected sheets are (owner 2026-12-26: QC's decision on a rejected lot names its cause)
  { kind: 'qc_cause', code: 'MACHINE', label: 'Our machine', needsNote: false },
  { kind: 'qc_cause', code: 'OPERATOR', label: 'Our operator', needsNote: false },
  { kind: 'qc_cause', code: 'STEP_BEFORE', label: 'The step before', needsNote: false },
  { kind: 'qc_cause', code: 'MATERIAL', label: 'Material (supplier)', needsNote: false },
  { kind: 'qc_cause', code: 'JOB_WORKER', label: 'Job worker', needsNote: false },
  { kind: 'qc_cause', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'close_short', code: 'PAPER_SHORT', label: 'Paper finished', needsNote: true },
  { kind: 'close_short', code: 'CUSTOMER', label: 'Customer took less', needsNote: true },
  { kind: 'close_short', code: 'OTHER', label: 'Other', needsNote: true },
  { kind: 'job_stop', code: 'CUSTOMER_CANCELLED', label: 'Customer cancelled the order', needsNote: false },
  { kind: 'job_stop', code: 'DESIGN_CHANGED', label: 'Design or order changed', needsNote: false },
  { kind: 'job_stop', code: 'QUALITY', label: 'Quality problem, made again', needsNote: true },
  { kind: 'job_stop', code: 'OTHER', label: 'Other', needsNote: true },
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

/**
 * The starting reasons of the kinds that were lists in the code (owner 2026-11-21: "all the thing from the master"):
 * each company's Reasons master holds them (its own words, more, or fewer); a kind with none of its own uses these.
 * Codes are what documents keep (a stock adjustment's "damaged", a GRN line's "transit_shortage": lower-cased)
 */
export const LISTED_REASONS: { kind: ReasonKind; code: string; label: string; needsNote: boolean; appliesTo: string[]; needsPerson?: boolean }[] = [
  { kind: 'rate_change', code: 'PRICE_HIKE', label: "Price Hike", needsNote: false, appliesTo: [] },
  { kind: 'rate_change', code: 'GSM_CHANGE', label: "GSM Change", needsNote: false, appliesTo: [] },
  { kind: 'rate_change', code: 'PAPER_CHANGE', label: "Paper Change", needsNote: false, appliesTo: [] },
  { kind: 'rate_change', code: 'PROCESS_CHANGE', label: "Process Change", needsNote: false, appliesTo: [] },
  { kind: 'rate_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'gsm_change', code: 'CLIENT_REQUEST', label: "Client Request", needsNote: false, appliesTo: [] },
  { kind: 'gsm_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'DAMAGED', label: "Damaged", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'LOST', label: "Lost", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'FOUND', label: "Found", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'EXPIRED', label: "Expired", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'CORRECTION', label: "Correction", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'OPENING', label: "Opening stock", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'TRANSFER', label: "Transfer", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'AUDIT', label: "Stock count", needsNote: false, appliesTo: [] },
  { kind: 'stock_adjustment', code: 'OTHER', label: "Other", needsNote: false, appliesTo: [] },
  { kind: 'grn_variance', code: 'TRANSIT_SHORTAGE', label: "Transit shortage", needsNote: false, appliesTo: [] },
  { kind: 'grn_variance', code: 'TRANSIT_DAMAGE', label: "Transit damage", needsNote: false, appliesTo: [] },
  { kind: 'grn_variance', code: 'EXCESS_SUPPLIED', label: "Excess supplied", needsNote: false, appliesTo: [] },
  { kind: 'grn_variance', code: 'COUNTING_ERROR', label: "Challan counting error", needsNote: false, appliesTo: [] },
  { kind: 'grn_variance', code: 'OTHER', label: "Other", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'PRICE_INCREASE', label: "Price increase expected", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'BULK_DISCOUNT', label: "Bulk discount", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'SAFETY_STOCK', label: "Safety stock", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'LONG_LEAD_TIME', label: "Long lead time", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'REORDER_LEVEL', label: "Reorder level", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'MRP', label: "Material Planning", needsNote: false, appliesTo: [] },
  { kind: 'mr_purpose', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'mr_supplementary', code: 'WASTAGE', label: "Wastage (extra sheets for make-ready / spoilage)", needsNote: false, appliesTo: [] },
  { kind: 'mr_supplementary', code: 'ORDER_INCREASE', label: "Order increase", needsNote: false, appliesTo: [] },
  { kind: 'mr_supplementary', code: 'OTHER', label: "Other extra requirement", needsNote: true, appliesTo: [] },
  { kind: 'order_close', code: 'OVER_PRINTED', label: "Over Quantity Printed Mistake", needsNote: false, appliesTo: [], needsPerson: true },
  { kind: 'order_close', code: 'PRODUCTION_ADJUST', label: "Production Adjustment", needsNote: false, appliesTo: [] },
  { kind: 'order_close', code: 'MATERIAL_LOSS', label: "Material / Operational Loss", needsNote: false, appliesTo: [] },
  { kind: 'order_close', code: 'SYSTEM_MIGRATION', label: "System Migration", needsNote: false, appliesTo: [] },
  { kind: 'order_close', code: 'TESTING', label: "Testing", needsNote: false, appliesTo: [] },
  { kind: 'order_close', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'quantity_change', code: 'CLIENT_REQUEST', label: "Client Change Request", needsNote: false, appliesTo: [] },
  { kind: 'quantity_change', code: 'QUANTITY_EXPANSION', label: "Order Quantity Expansion", needsNote: false, appliesTo: [] },
  { kind: 'quantity_change', code: 'SPEC_ADJUSTMENT', label: "Specification / Production Adjustment", needsNote: false, appliesTo: [] },
  { kind: 'quantity_change', code: 'CORRECTION_DATA_FIX', label: "Correction / Data Fix", needsNote: false, appliesTo: [] },
  { kind: 'quantity_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'process_change', code: 'BY_MISTAKE', label: "By Mistake Selected", needsNote: false, appliesTo: [] },
  { kind: 'process_change', code: 'CLIENT_UPDATED', label: "Client Updated", needsNote: false, appliesTo: [] },
  { kind: 'process_change', code: 'WRONG_INFORMATION', label: "Received Wrong Information", needsNote: false, appliesTo: [] },
  { kind: 'process_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'artwork_change', code: 'WRONG_ARTWORK', label: "Wrong Artwork", needsNote: false, appliesTo: [] },
  { kind: 'artwork_change', code: 'BATCH_NUMBER_UPDATE', label: "Batch number Update", needsNote: false, appliesTo: [] },
  { kind: 'artwork_change', code: 'SIZE_CHANGE', label: "Size Change", needsNote: false, appliesTo: [] },
  { kind: 'artwork_change', code: 'TEXT_CORRECTION', label: "Text Matter corrction", needsNote: false, appliesTo: [] },
  { kind: 'artwork_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'approval_cancel', code: 'ORDER_CANCEL', label: "Order Cancel", needsNote: false, appliesTo: [] },
  { kind: 'approval_cancel', code: 'CLIENT_CORRECTIONS', label: "Client Need Corrections", needsNote: false, appliesTo: [] },
  { kind: 'approval_cancel', code: 'ARTWORK_CHANGED', label: "Artwork Changed", needsNote: false, appliesTo: [] },
  { kind: 'approval_cancel', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'step_edit', code: 'DESIGNER_MISTAKE', label: "Designer Mistake", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'WRONG_FILE_SENT', label: "Wrong File Sent", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'QUALITY_ISSUE_FOUND', label: "Quality Issue Found After Approval", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'VENDOR_MISTAKE', label: "Vendor Mistake", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'CLIENT_CORRECTION', label: "Client Requested Correction", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'DAMAGE_IN_PRODUCTION', label: "Damage in Production", needsNote: false, appliesTo: [] },
  { kind: 'step_edit', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'die_drawing_change', code: 'MISTAKE_BY_DESIGNER', label: "Mistake by Designer", needsNote: false, appliesTo: [] },
  { kind: 'die_drawing_change', code: 'MISTAKE_BY_CLIENT', label: "Mistake by Client", needsNote: false, appliesTo: [] },
  { kind: 'die_drawing_change', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'extra_plate', code: 'VENDOR_MISTAKE', label: "Vendor Mistake", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'MANUFACTURING_DEFECT', label: "Manufacturing Defect", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'SEPARATION_PROBLEM', label: "Separation Problem", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'WRONG_GRIPPER', label: "Wrong Gripper", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'WRONG_ARTWORK', label: "Wrong Artwork", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'ARTWORK_MISMATCH', label: "Artwork Not Match With the Approval", needsNote: false, appliesTo: [] },
  { kind: 'extra_plate', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'record_cancel', code: 'ORDER_HOLD', label: "Order Hold", needsNote: false, appliesTo: ["orderReceived", "salesOrderBooking", "artWork", "jobSheetPreparation", "jobCardGenerate"] },
  { kind: 'record_cancel', code: 'QUANTITY_UPDATE', label: "Quantity Update", needsNote: false, appliesTo: ["orderReceived", "salesOrderBooking", "artWork", "jobSheetPreparation", "jobCardGenerate"] },
  { kind: 'record_cancel', code: 'ORDER_CANCEL', label: "Order Cancel", needsNote: false, appliesTo: ["orderReceived", "salesOrderBooking", "artWork", "jobSheetPreparation", "jobCardGenerate"] },
  { kind: 'record_cancel', code: 'OTHER', label: "Other", needsNote: true, appliesTo: ["orderReceived", "salesOrderBooking", "artWork", "jobSheetPreparation", "jobCardGenerate", "materialRequisition", "purchaseOrder", "vendorRFQ", "grn", "materialIssue", "stockAdjustment", "jobWorkChallan", "inventoryAudit", "user", "inkAndChemical", "paper", "category", "paperType", "machine", "product", "client", "vendor", "supplier", "department", "designation"] },
  { kind: 'record_cancel', code: 'ARTWORK_NOT_RECEIVED', label: "Artwork Not Received", needsNote: false, appliesTo: ["salesOrderBooking"] },
  { kind: 'record_cancel', code: 'PAYMENT_ISSUE', label: "Payment Issue", needsNote: false, appliesTo: ["salesOrderBooking"] },
  { kind: 'record_cancel', code: 'ARTWORK_CHANGED', label: "Artwork Changed", needsNote: false, appliesTo: ["artWork", "jobSheetPreparation", "jobCardGenerate"] },
  { kind: 'record_cancel', code: 'REQUIREMENTS_CHANGED', label: "Requirements Changed", needsNote: false, appliesTo: ["materialRequisition", "vendorRFQ"] },
  { kind: 'record_cancel', code: 'DUPLICATE_ENTRY', label: "Duplicate Entry", needsNote: false, appliesTo: ["materialRequisition"] },
  { kind: 'record_cancel', code: 'JOB_CARD_CANCELLED', label: "Work Order Cancelled", needsNote: false, appliesTo: ["materialRequisition"] },
  { kind: 'record_cancel', code: 'WRONG_ITEM_SELECTED', label: "Wrong Item Selected", needsNote: false, appliesTo: ["materialRequisition"] },
  { kind: 'record_cancel', code: 'QUANTITY_ERROR', label: "Quantity Error", needsNote: false, appliesTo: ["materialRequisition", "materialIssue"] },
  { kind: 'record_cancel', code: 'VENDOR_ISSUE', label: "Vendor Issue", needsNote: false, appliesTo: ["purchaseOrder", "jobWorkChallan"] },
  { kind: 'record_cancel', code: 'PRICE_MISMATCH', label: "Price Mismatch", needsNote: false, appliesTo: ["purchaseOrder"] },
  { kind: 'record_cancel', code: 'DELIVERY_DELAY', label: "Delivery Delay", needsNote: false, appliesTo: ["purchaseOrder", "jobWorkChallan"] },
  { kind: 'record_cancel', code: 'ORDER_CANCELLED', label: "Order Cancelled", needsNote: false, appliesTo: ["purchaseOrder"] },
  { kind: 'record_cancel', code: 'DUPLICATE_PO', label: "Duplicate PO", needsNote: false, appliesTo: ["purchaseOrder"] },
  { kind: 'record_cancel', code: 'BUDGET_CONSTRAINT', label: "Budget Constraint", needsNote: false, appliesTo: ["purchaseOrder"] },
  { kind: 'record_cancel', code: 'NO_VENDOR_RESPONSE', label: "No Response from Vendor", needsNote: false, appliesTo: ["vendorRFQ"] },
  { kind: 'record_cancel', code: 'BETTER_QUOTE', label: "Better Quote Received", needsNote: false, appliesTo: ["vendorRFQ"] },
  { kind: 'record_cancel', code: 'RFQ_EXPIRED', label: "RFQ Expired", needsNote: false, appliesTo: ["vendorRFQ"] },
  { kind: 'record_cancel', code: 'QUALITY_ISSUE', label: "Quality Issue", needsNote: false, appliesTo: ["grn"] },
  { kind: 'record_cancel', code: 'WRONG_ITEMS_RECEIVED', label: "Wrong Items Received", needsNote: false, appliesTo: ["grn"] },
  { kind: 'record_cancel', code: 'QUANTITY_MISMATCH', label: "Quantity Mismatch", needsNote: false, appliesTo: ["grn"] },
  { kind: 'record_cancel', code: 'DAMAGED_GOODS', label: "Damaged Goods", needsNote: false, appliesTo: ["grn"] },
  { kind: 'record_cancel', code: 'PO_CANCELLED', label: "PO Cancelled", needsNote: false, appliesTo: ["grn"] },
  { kind: 'record_cancel', code: 'WRONG_MATERIAL', label: "Wrong Material Issued", needsNote: false, appliesTo: ["materialIssue"] },
  { kind: 'record_cancel', code: 'JOB_CANCELLED', label: "Job Cancelled", needsNote: false, appliesTo: ["materialIssue", "jobWorkChallan"] },
  { kind: 'record_cancel', code: 'MATERIAL_RETURNED', label: "Material Returned", needsNote: false, appliesTo: ["materialIssue"] },
  { kind: 'record_cancel', code: 'COUNTING_ERROR', label: "Counting Error", needsNote: false, appliesTo: ["stockAdjustment"] },
  { kind: 'record_cancel', code: 'DAMAGE_WASTAGE', label: "Damage/Wastage", needsNote: false, appliesTo: ["stockAdjustment"] },
  { kind: 'record_cancel', code: 'SYSTEM_ERROR', label: "System Error", needsNote: false, appliesTo: ["stockAdjustment"] },
  { kind: 'record_cancel', code: 'THEFT_LOSS', label: "Theft/Loss", needsNote: false, appliesTo: ["stockAdjustment"] },
  { kind: 'record_cancel', code: 'EXPIRED_ITEMS', label: "Expired Items", needsNote: false, appliesTo: ["stockAdjustment"] },
  { kind: 'record_cancel', code: 'QUALITY_PROBLEM', label: "Quality Problem", needsNote: false, appliesTo: ["jobWorkChallan"] },
  { kind: 'record_cancel', code: 'PROCESS_CHANGED', label: "Process Changed", needsNote: false, appliesTo: ["jobWorkChallan"] },
  { kind: 'record_cancel', code: 'AUDIT_RESCHEDULED', label: "Audit Rescheduled", needsNote: false, appliesTo: ["inventoryAudit"] },
  { kind: 'record_cancel', code: 'INCORRECT_COUNT', label: "Incorrect Count", needsNote: false, appliesTo: ["inventoryAudit"] },
  { kind: 'record_cancel', code: 'SYSTEM_ISSUE', label: "System Issue", needsNote: false, appliesTo: ["inventoryAudit"] },
  { kind: 'record_cancel', code: 'AUDIT_CANCELLED', label: "Audit Cancelled", needsNote: false, appliesTo: ["inventoryAudit"] },
  // Owner 2026-11-22 (Het's master pages): why a master record is deactivated, each master its own
  { kind: 'record_cancel', code: 'LEFT_THE_COMPANY', label: "Left the company", needsNote: false, appliesTo: ["user"] },
  { kind: 'record_cancel', code: 'ROLE_CHANGED', label: "Role changed", needsNote: false, appliesTo: ["user"] },
  { kind: 'record_cancel', code: 'ON_LEAVE', label: "On leave", needsNote: false, appliesTo: ["user"] },
  { kind: 'record_cancel', code: 'ACCOUNT_NOT_NEEDED', label: "Account no longer needed", needsNote: false, appliesTo: ["user"] },
  { kind: 'record_cancel', code: 'NO_LONGER_USED', label: "No longer used", needsNote: false, appliesTo: ["inkAndChemical", "category", "paperType", "department", "designation"] },
  { kind: 'record_cancel', code: 'REPLACED_MATERIAL', label: "Replaced by another material", needsNote: false, appliesTo: ["inkAndChemical"] },
  { kind: 'record_cancel', code: 'CREATED_BY_MISTAKE', label: "Created by mistake", needsNote: false, appliesTo: ["inkAndChemical", "paper", "category", "paperType", "machine", "product", "client", "vendor", "supplier", "department", "designation"] },
  { kind: 'record_cancel', code: 'NO_LONGER_BOUGHT', label: "No longer bought", needsNote: false, appliesTo: ["paper"] },
  { kind: 'record_cancel', code: 'REPLACED_PAPER', label: "Replaced by another paper", needsNote: false, appliesTo: ["paper"] },
  { kind: 'record_cancel', code: 'REPLACED_CATEGORY', label: "Replaced by another category", needsNote: false, appliesTo: ["category"] },
  { kind: 'record_cancel', code: 'REPLACED_PAPER_TYPE', label: "Replaced by another paper type", needsNote: false, appliesTo: ["paperType"] },
  { kind: 'record_cancel', code: 'SOLD_OR_SCRAPPED', label: "Sold or scrapped", needsNote: false, appliesTo: ["machine"] },
  { kind: 'record_cancel', code: 'OUT_OF_SERVICE', label: "Out of service", needsNote: false, appliesTo: ["machine"] },
  { kind: 'record_cancel', code: 'NO_LONGER_MADE', label: "No longer made", needsNote: false, appliesTo: ["product"] },
  { kind: 'record_cancel', code: 'REPLACED_PRODUCT', label: "Replaced by another product", needsNote: false, appliesTo: ["product"] },
  { kind: 'record_cancel', code: 'NO_LONGER_OUR_CLIENT', label: "No longer our client", needsNote: false, appliesTo: ["client"] },
  { kind: 'record_cancel', code: 'MERGED_CLIENT', label: "Merged with another client", needsNote: false, appliesTo: ["client"] },
  { kind: 'record_cancel', code: 'NO_LONGER_WORKS', label: "No longer works with us", needsNote: false, appliesTo: ["vendor"] },
  { kind: 'record_cancel', code: 'MERGED_VENDOR', label: "Merged with another vendor", needsNote: false, appliesTo: ["vendor"] },
  { kind: 'record_cancel', code: 'NO_LONGER_SUPPLIES', label: "No longer supplies us", needsNote: false, appliesTo: ["supplier"] },
  { kind: 'record_cancel', code: 'MERGED_SUPPLIER', label: "Merged with another supplier", needsNote: false, appliesTo: ["supplier"] },
  { kind: 'record_cancel', code: 'REPLACED_DEPARTMENT', label: "Replaced by another department", needsNote: false, appliesTo: ["department"] },
  { kind: 'record_cancel', code: 'REPLACED_DESIGNATION', label: "Replaced by another designation", needsNote: false, appliesTo: ["designation"] },
  { kind: 'record_cancel', code: 'DUPLICATE_RECORD', label: "The same record was created more than once.", needsNote: false, appliesTo: ["default"] },
  { kind: 'record_cancel', code: 'WRONG_INFORMATION', label: "Wrong information was entered (e.g., wrong quantity, amount, customer name).", needsNote: false, appliesTo: ["default"] },
  { kind: 'record_cancel', code: 'RECREATING', label: "Recreating the record with correct details.", needsNote: false, appliesTo: ["default"] },
  { kind: 'record_cancel', code: 'CANCELLED_ORDER', label: "The order or transaction was cancelled.", needsNote: false, appliesTo: ["default"] },
  { kind: 'record_cancel', code: 'TESTING', label: "Record was created for testing purposes.", needsNote: false, appliesTo: ["default"] },
  // Owner 2026-11-22: why finished goods are written off (Rejected Goods)
  { kind: 'fg_write_off', code: 'DAMAGED', label: "Damaged in store", needsNote: false, appliesTo: [] },
  { kind: 'fg_write_off', code: 'REJECTED', label: "Rejected at QC, not reworked", needsNote: false, appliesTo: [] },
  { kind: 'fg_write_off', code: 'OBSOLETE', label: "Obsolete artwork", needsNote: false, appliesTo: [] },
  { kind: 'fg_write_off', code: 'COUNT_SHORT', label: "Counted short", needsNote: false, appliesTo: [] },
  { kind: 'fg_write_off', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  // Owner 2026-11-22: why a customer sent pieces back (Customer Return)
  // Owner 2026-11-23: why incoming material promised to another job is taken for this one (Review › Stock ▸)
  { kind: 'supply_reassign', code: 'URGENT_ORDER', label: "Urgent order for the client", needsNote: false, appliesTo: [] },
  { kind: 'supply_reassign', code: 'EARLIER_DELIVERY', label: "This job delivers earlier", needsNote: false, appliesTo: [] },
  { kind: 'supply_reassign', code: 'OTHER_JOB_ON_HOLD', label: "The other job is on hold", needsNote: false, appliesTo: [] },
  { kind: 'supply_reassign', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  // Owner 2026-11-23: why another paper of the same Paper Type is used (Review › Stock ▸)
  { kind: 'paper_alternative', code: 'BIGGER_SIZE', label: "Same paper, bigger size (cut down)", needsNote: false, appliesTo: [] },
  { kind: 'paper_alternative', code: 'NEAR_GSM', label: "Near GSM, the job allows it", needsNote: false, appliesTo: [] },
  { kind: 'paper_alternative', code: 'CUSTOMER_PAPER', label: "The customer gave the paper", needsNote: false, appliesTo: [] },
  { kind: 'paper_alternative', code: 'URGENT', label: "Urgent: the asked paper is not in stock", needsNote: false, appliesTo: [] },
  { kind: 'paper_alternative', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  // Owner 2026-11-23: why less than asked is approved (Review › Stock ▸)
  { kind: 'mr_cut', code: 'ENOUGH_FOR_JOB', label: "Enough for the job", needsNote: false, appliesTo: [] },
  { kind: 'mr_cut', code: 'OVER_ESTIMATED', label: "Asked more than needed", needsNote: false, appliesTo: [] },
  { kind: 'mr_cut', code: 'SPARE_ON_FLOOR', label: "Spare already on the floor", needsNote: false, appliesTo: [] },
  { kind: 'mr_cut', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  { kind: 'customer_return', code: 'TRANSIT_DAMAGE', label: "Damaged in transit", needsNote: false, appliesTo: [] },
  { kind: 'customer_return', code: 'QUALITY', label: "Quality complaint", needsNote: false, appliesTo: [] },
  { kind: 'customer_return', code: 'WRONG_PRODUCT', label: "Wrong product or artwork", needsNote: false, appliesTo: [] },
  { kind: 'customer_return', code: 'EXCESS', label: "More than ordered", needsNote: false, appliesTo: [] },
  { kind: 'customer_return', code: 'OTHER', label: "Other", needsNote: true, appliesTo: [] },
  // An employee's role on the floor (the operator runs the machine; planning offers operators first)
  { kind: 'floor_role', code: 'OPERATOR', label: "Operator", needsNote: false, appliesTo: [] },
  { kind: 'floor_role', code: 'ASSISTANT', label: "Assistant operator", needsNote: false, appliesTo: [] },
  { kind: 'floor_role', code: 'HELPER', label: "Helper", needsNote: false, appliesTo: [] },
  { kind: 'floor_role', code: 'SUPERVISOR', label: "Supervisor", needsNote: false, appliesTo: [] },
  // A machine's plate type and an offset die's type (0215: were typed text; a typed one the list lacks is added)
  { kind: 'plate_type', code: 'CTP', label: "CTP", needsNote: false, appliesTo: [] },
  { kind: 'plate_type', code: 'PS', label: "PS", needsNote: false, appliesTo: [] },
  { kind: 'die_type', code: 'FLAT', label: "Flat", needsNote: false, appliesTo: [] },
  { kind: 'die_type', code: 'ROTARY', label: "Rotary", needsNote: false, appliesTo: [] },
  // (The payment terms are Master › Payment Terms since 0216: purchasing/domain/payment-terms STARTING_PAYMENT_TERMS)
  // How a PO's goods come
  { kind: 'transport_mode', code: 'ROAD', label: "Road", needsNote: false, appliesTo: [] },
  { kind: 'transport_mode', code: 'RAIL', label: "Rail", needsNote: false, appliesTo: [] },
  { kind: 'transport_mode', code: 'AIR', label: "Air", needsNote: false, appliesTo: [] },
  { kind: 'transport_mode', code: 'SEA', label: "Sea", needsNote: false, appliesTo: [] },
  { kind: 'transport_mode', code: 'COURIER', label: "Courier", needsNote: false, appliesTo: [] },
  { kind: 'transport_mode', code: 'OTHER', label: "Other", needsNote: false, appliesTo: [] },
  // The return lists that were fixed words in the code (audit 2026-11-30; fixed-reasons FIXED_REASON_KINDS): the
  // platform's codes with the words the screens showed
  { kind: 'return_decision', code: 'REPLACEMENT', label: "Send replacement goods", needsNote: false, appliesTo: [] },
  { kind: 'return_decision', code: 'DEBIT_NOTE', label: "Accept a debit note", needsNote: false, appliesTo: [] },
  { kind: 'return_disposition', code: 'KEPT', label: "Kept", needsNote: false, appliesTo: [] },
  { kind: 'return_disposition', code: 'SCRAPPED', label: "Scrapped", needsNote: false, appliesTo: [] },
  { kind: 'issue_return_target', code: 'STOCK', label: "Back to stock (usable)", needsNote: false, appliesTo: [] },
  { kind: 'issue_return_target', code: 'QUARANTINE', label: "Quarantine (rejected at the machine)", needsNote: false, appliesTo: [] },
  { kind: 'qc_status', code: 'PENDING', label: "Not checked", needsNote: false, appliesTo: [] },
  { kind: 'qc_status', code: 'PASSED', label: "Accepted", needsNote: false, appliesTo: [] },
  { kind: 'qc_status', code: 'PARTIAL', label: "Partly rejected", needsNote: false, appliesTo: [] },
  { kind: 'qc_status', code: 'FAILED', label: "Rejected", needsNote: false, appliesTo: [] },
  { kind: 'issue_type', code: 'FULL', label: "Full", needsNote: false, appliesTo: [] },
  { kind: 'issue_type', code: 'PARTIAL', label: "Partial", needsNote: false, appliesTo: [] },
  { kind: 'return_type', code: 'REJECTION', label: "Rejected at quality check", needsNote: false, appliesTo: [] },
  { kind: 'debit_note_type', code: 'REJECTION', label: "Rejected goods", needsNote: false, appliesTo: [] },
  { kind: 'debit_note_type', code: 'DISCOUNT', label: "Discount on goods kept", needsNote: false, appliesTo: [] },
];
