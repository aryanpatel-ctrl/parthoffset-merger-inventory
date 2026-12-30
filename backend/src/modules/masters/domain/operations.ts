import { DomainError } from '../../../core/domain-error';
import { ITEM_TYPES, PURCHASED_ITEM_TYPES, PurchasedItemType } from './item-types';
import type { FloorUnit } from './units';

/**
 * The operations a job runs through (manufacturing spec, operation kinds; SAP: operation control / standard text keys).
 * Each has its stage on the floor, the unit it takes and gives, whether it runs per printed side, the process steps
 * that make its tools (an entry waits for them: decision 19), and what of the SOB switches it on. The stages run in
 * order: the paper cut into printing sheets, the sheet's own operations, the one that turns sheets into pieces (die-cut
 * or guillotine), the pieces' operations, packing.
 *
 * Two kinds of process type (owner 2026-11-17: a new process without a developer): the 16 built in below, whose SOB
 * fields switch them on, and the factory's own (Setup › Process Types: window patching, braille …), a sheet's or the
 * pieces' operation the SOB asks by ticking it (its Other processes) or a routing makes required. The rules below take
 * the tenant's list (an OperationCatalogue: OperationTypesService.catalogue) so a custom code is known wherever a
 * built-in one is.
 */
export const STAGES = ['cut', 'sheet', 'convert', 'piece', 'pack'] as const;
export type Stage = (typeof STAGES)[number];
export type Side = 'front' | 'back';
/** The stages a factory's own process type may stand in (the paper is cut, made into pieces and packed in one way) */
export const CUSTOM_STAGES = ['sheet', 'piece'] as const satisfies readonly Stage[];
export type CustomStage = (typeof CUSTOM_STAGES)[number];
/** Where a process runs, in the factory's words (one list: the Process Master, the process types and their forms) */
export const STAGE_LABELS: Readonly<Record<Stage, string>> = {
  cut: 'Paper cut into printing sheets', sheet: 'On the sheet (before die-cut / cutting)', convert: 'Sheets made into pieces', piece: 'On the pieces (after die-cut / cutting)', pack: 'Packing',
};

/**
 * What a process needs before it can start (owner 2026-11-19, the Process Master: "printing needs paper and ink, and a
 * plate"): the material types it takes (the item types: the exact items come from the job) and the tools it needs,
 * each tool made by its process step (a printing plate by the Printing Plate step, the die by the Die Drawing …). The
 * factory changes both per process; these are the defaults while it hasn't
 */
export type NeededMaterial = PurchasedItemType;
export const NEEDED_MATERIALS: readonly NeededMaterial[] = PURCHASED_ITEM_TYPES;
export const NEEDED_TOOLS = {
  printing_plate: 'Printing plate',
  coating_plate: 'Coating plate',
  die_drawing: 'Die',
  foils: 'Foils block',
  emboss: 'Emboss block',
  spot_uv_film: 'Spot UV film',
} as const;
export type NeededTool = keyof typeof NEEDED_TOOLS;
/**
 * The tools no pre-press step makes (owner 2026-11-26: Spot UV's film): kept in the Tool master under the same code
 * (a tool kind), chosen for the step on Production Planning; the step waits until one is chosen
 */
export const KEPT_TOOLS: readonly NeededTool[] = ['spot_uv_film'];

/**
 * The factory's own Back to Back process (owner 2026-11-26: done outside, its own step): while it is on the list, the
 * SOB's "back to back pesting" asks it instead of Pasting. Its code comes from its name (Back to Back) and never changes
 */
export const BACK_TO_BACK = 'back_to_back';
export const isKeptTool = (t: string): boolean => (KEPT_TOOLS as readonly string[]).includes(t);
export const neededMaterialLabel = (t: string): string => (ITEM_TYPES as Record<string, { label: string }>)[t]?.label ?? t;
export const neededToolLabel = (t: string): string => (NEEDED_TOOLS as Record<string, string>)[t] ?? t;

interface KindDef {
  label: string;
  stage: Stage;
  unitIn: FloorUnit;
  unitOut: FloorUnit;
  perSide: boolean;
  /** The process steps (their kind) that make its tools: plates, the die, the blocks */
  tools: readonly NeededTool[];
  /** The material types it takes (the default of what it needs) */
  materials: readonly NeededMaterial[];
  /** What switches it on, in words (operationsAsked reads it from the SOB) */
  askedWhen: string;
}

export const OPERATION_KINDS = {
  sheeting: { label: 'Sheeting', stage: 'cut', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, materials: ['paper'], tools: [], askedWhen: 'the paper cut is 2 or more (paper sheets cut into printing sheets)' },
  printing: { label: 'Printing', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, materials: ['paper', 'ink'], tools: ['printing_plate'], askedWhen: 'a side is printed (its colours)' },
  coating: { label: 'Coating', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, materials: ['ink'], tools: ['coating_plate'], askedWhen: 'a side has a coating' },
  gang_separation: { label: 'Gang separation', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, materials: [], tools: [], askedWhen: 'an older sheet of several products is separated into them (off the list since 2026-12-02: a Job Sheet is for one product)' },
  lamination: { label: 'Lamination', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, materials: ['films'], tools: [], askedWhen: 'a side has a lamination' },
  foil: { label: 'Foil stamping', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, materials: ['other'], tools: ['foils'], askedWhen: 'a side has foils' },
  spot_uv: { label: 'Spot UV', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, materials: [], tools: [], askedWhen: 'a side has spot UV' },
  emboss: { label: 'Emboss', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, materials: [], tools: ['emboss'], askedWhen: 'emboss (with a die-cut too, unless the die-cut takes the emboss block)' },
  die_cut: { label: 'Die-cut', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, materials: [], tools: ['die_drawing'], askedWhen: 'die cut' },
  die_cut_emboss: { label: 'Die-cut with emboss', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, materials: [], tools: ['die_drawing', 'emboss'], askedWhen: 'die cut with emboss (one pass)' },
  guillotine: { label: 'Guillotine cutting', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'cutting (printed sheets cut to size)' },
  blanking: { label: 'Blanking', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'after a die-cut, always: the sheets become pieces and every sales order goes on by itself' },
  stripping: { label: 'Stripping', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'die cut (the waste stripped from the pieces)' },
  pasting: { label: 'Pasting', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, materials: ['ink'], tools: [], askedWhen: 'a pasting option (side, back to back, window)' },
  folding: { label: 'Folding', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'folding' },
  binding: { label: 'Binding', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'a binding option' },
  packing: { label: 'Packing', stage: 'pack', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, materials: [], tools: [], askedWhen: 'always' },
} as const satisfies Record<string, KindDef>;
/** A built-in process type's code */
export type BuiltInKind = keyof typeof OPERATION_KINDS;
/** A process type's code: a built-in one, or one of the factory's own (Setup › Process Types) */
export type OperationKind = string;
/** The built-in codes, in the floor's order */
export const OPERATION_KIND_LIST = Object.keys(OPERATION_KINDS) as BuiltInKind[];
export const isBuiltInKind = (v: unknown): v is BuiltInKind => typeof v === 'string' && Object.prototype.hasOwnProperty.call(OPERATION_KINDS, v);

/** A process type as the rules read it: a built-in one's definition, or the factory's own as Setup › Process Types keeps it */
export interface OperationDef extends KindDef {
  code: OperationKind;
  builtIn: boolean;
  /** Not offered for new routings, machines or SOBs; the jobs that have it still read it */
  active: boolean;
  /** It takes a material (glue, film, foil): the Job Card reminds to type it in its Material for this job box */
  usesMaterial: boolean;
  /**
   * Its output passes to the next step only once an in-process quality check of it is accepted (owner 2026-11-21;
   * ERPNext: the operation's Quality Inspection Required). Off unless the Process Master ticks it
   */
  inProcessCheck: boolean;
  /** It takes nothing until the step before it has its final entry (owner 2026-12-13); off: steps overlap */
  waitsForPrevious: boolean;
  /** The press: tools for the steps after it may still be made while it runs (default: Printing) */
  isPress: boolean;
  /** The step that reworks rejected finished goods of a job with no step of its own (default: Packing; one at a time) */
  defaultRework: boolean;
  /** Its QC (owner 2026-12-14, the final flow): the QC template its QC reads (null: the check list that fits the product) */
  qcTemplateId: string | null;
  /** QC may send its pieces to rework (else only accepted, rejected or on hold) */
  reworkAllowed: boolean;
  /** Where it runs: asked on each job, always in house, always at a job worker */
  execution: Execution;
  /** Accepted output goes to the next step in part batches; off: only once the step is completed (Option A) */
  partialTransfer: boolean;
  /** First-piece QC (owner 2026-12-20): its good output waits until QC passed a first piece of the step */
  firstPieceCheck: boolean;
  /** Its first sheet, checked by the operator on the phone, waits for QC to pass it */
  firstPieceByQc: boolean;
  /** Minimum transfer quantity (owner 2026-12-21): a part batch sends at least this, in the step's unit out; null: any */
  minTransfer: number | null;
}

export const EXECUTIONS = ['ask', 'internal', 'external'] as const;
export type Execution = (typeof EXECUTIONS)[number];
export const EXECUTION_LABELS: Record<Execution, string> = { ask: 'Ask on each job', internal: 'In house', external: 'At a job worker' };
/** The process's QC defaults until the Process Master sets them */
const QC_DEFAULTS = { qcTemplateId: null, reworkAllowed: true, execution: 'ask' as Execution, partialTransfer: true, firstPieceCheck: false, firstPieceByQc: false, minTransfer: null };

/** The built-in processes the two Process Master flags are on for until the factory changes them */
const PRESS_DEFAULT = 'printing';
const REWORK_DEFAULT = 'packing';

/** One of the factory's own process types, as stored (OperationTypesService) */
export interface CustomOperationType { code: string; label: string; stage: CustomStage; perSide: boolean; usesMaterial: boolean; active: boolean }

/**
 * What the factory changed of a process (the Process Master); a process with none keeps its defaults. A built-in one
 * also carries its Operation master row's name (label: "Cutting" for Sheeting) and list place (active false, owner
 * 2026-11-26: "use this one process list"; 0214: operation_types is the master of every operation, built-in ones too);
 * the factory's own keep their name and status there as custom types
 */
export interface OperationNeeds {
  code: string; materials: readonly string[]; tools: readonly string[]; inProcessCheck?: boolean; waitsForPrevious?: boolean; label?: string | null; active?: boolean | null; isPress?: boolean | null; defaultRework?: boolean | null;
  qcTemplateId?: string | null; reworkAllowed?: boolean; execution?: Execution; partialTransfer?: boolean; firstPieceCheck?: boolean; firstPieceByQc?: boolean; minTransfer?: number | null;
}

/**
 * The built-in processes the job flow can't do without, so they stay on the Process Master's list: the paper cut
 * (asked when a paper sheet gives 2 or more printing sheets), printing, the die-cut that makes pieces, the gang
 * separation of a Gang Job, and packing. Each says why
 */
export const ALWAYS_ON: Partial<Record<BuiltInKind, string>> = {
  sheeting: 'it cuts the paper sheets into printing sheets whenever a paper sheet gives 2 or more',
  printing: 'every job is printed',
  die_cut: 'it makes the pieces of a die-cut job',
  blanking: 'it parts the sales orders of every die-cut job',
  packing: 'every job is packed',
};

/**
 * Material types a job's own figures give a process (no one types them on the Job Card): the paper, and the inks of
 * printing. The others it needs are typed in the Job Card's Material for this job box, so the card reminds of them
 */
export const calculatedMaterial = (code: string, material: string): boolean => material === 'paper' || (material === 'ink' && code === 'printing');
const typesMaterial = (code: string, materials: readonly string[]) => materials.some((m) => !calculatedMaterial(code, m));

/**
 * The tenant's process types: the built-in ones and the factory's own (inactive ones too, so an old job still reads
 * its label), each with what it needs (the factory's choice, else the defaults). def() refuses a code it does not
 * know; list() is the floor's order (by stage, built-in ones first)
 */
export class OperationCatalogue {
  private readonly defs = new Map<string, OperationDef>();
  constructor(custom: readonly CustomOperationType[] = [], needs: readonly OperationNeeds[] = []) {
    const changed = new Map(needs.map((n) => [n.code, n]));
    const withNeeds = (d: OperationDef): OperationDef => {
      const n = changed.get(d.code);
      if (!n) return d;
      const materials = NEEDED_MATERIALS.filter((m) => n.materials.includes(m));
      // A built-in one's own name and place on the list, as the factory keeps them (one that can't be off stays on)
      const named = d.builtIn ? { label: n.label?.trim() || d.label, active: n.active === false && !(d.code in ALWAYS_ON) ? false : d.active } : {};
      return {
        ...d, ...named, materials, inProcessCheck: !!n.inProcessCheck, waitsForPrevious: !!n.waitsForPrevious, tools: (Object.keys(NEEDED_TOOLS) as NeededTool[]).filter((t) => n.tools.includes(t)), usesMaterial: typesMaterial(d.code, materials),
        // The two flags as the Process Master set them (none: the default)
        isPress: n.isPress ?? d.isPress, defaultRework: n.defaultRework ?? d.defaultRework,
        qcTemplateId: n.qcTemplateId ?? null, reworkAllowed: n.reworkAllowed ?? true, execution: n.execution ?? 'ask', partialTransfer: n.partialTransfer ?? true, firstPieceCheck: !!n.firstPieceCheck, firstPieceByQc: !!n.firstPieceByQc, minTransfer: n.minTransfer ?? null,
      };
    };
    for (const k of OPERATION_KIND_LIST) {
      const d = OPERATION_KINDS[k];
      this.defs.set(k, withNeeds({ ...d, code: k, builtIn: true, active: true, usesMaterial: typesMaterial(k, d.materials), inProcessCheck: false, waitsForPrevious: false, isPress: k === PRESS_DEFAULT, defaultRework: k === REWORK_DEFAULT, ...QC_DEFAULTS }));
    }
    for (const c of custom) {
      if (this.defs.has(c.code)) continue;
      const unit = c.stage === 'sheet' ? 'Sheets' : 'Pcs';
      this.defs.set(c.code, withNeeds({
        code: c.code, label: c.label, stage: c.stage, unitIn: unit, unitOut: unit, perSide: c.stage === 'sheet' && c.perSide, materials: [], tools: [], builtIn: false, active: c.active, usesMaterial: c.usesMaterial, inProcessCheck: false, waitsForPrevious: false, isPress: false, defaultRework: false, ...QC_DEFAULTS,
        askedWhen: c.code === BACK_TO_BACK ? 'the SOB ticks back to back pesting (or Other processes)' : 'the SOB ticks it (Other processes), or the routing makes it required',
      }));
    }
  }
  has(code: unknown): code is OperationKind { return typeof code === 'string' && this.defs.has(code); }
  def(code: OperationKind): OperationDef {
    const d = this.defs.get(code);
    if (!d) throw new DomainError(`There is no process type "${code}" (Setup › Process Types)`, 422);
    return d;
  }
  /** Its label; a code not known any more (a removed custom type) as it is */
  label(code: OperationKind): string { return this.defs.get(code)?.label ?? code; }
  stageIndex(code: OperationKind): number { return STAGES.indexOf(this.def(code).stage); }
  /** Every type in the floor's order (stage, then built-in order, then the factory's own by label); active only when asked */
  list({ activeOnly = false }: { activeOnly?: boolean } = {}): OperationDef[] {
    const all = [...this.defs.values()].filter((d) => !activeOnly || d.active);
    const builtInOrder = (d: OperationDef) => (d.builtIn ? OPERATION_KIND_LIST.indexOf(d.code as BuiltInKind) : Number.MAX_SAFE_INTEGER);
    return all.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || builtInOrder(a) - builtInOrder(b) || a.label.localeCompare(b.label));
  }
  codes(opts?: { activeOnly?: boolean }): OperationKind[] { return this.list(opts).map((d) => d.code); }
  /** The factory's own active types (what a SOB may tick) */
  custom(): OperationDef[] { return this.list({ activeOnly: true }).filter((d) => !d.builtIn); }
  /** The active process that reworks rejected finished goods by default (Process Master); none: it is asked */
  reworkDefault(): OperationKind | null { return this.list({ activeOnly: true }).find((d) => d.defaultRework)?.code ?? null; }
}

/** The built-in types only (a tenant with none of its own; the data move; tests) */
export const BUILT_IN_CATALOGUE = new OperationCatalogue();

/** The stages whose operations may run more than once on a job */
const REPEATABLE: readonly Stage[] = ['sheet', 'piece'];

/** An operation kind, in our words (die_cut) or spaced / dashed (die-cut, "Die cut"); for a new use, an active one */
export const operationKindOf = (value: unknown, kinds: OperationCatalogue, { forNew = true }: { forNew?: boolean } = {}): OperationKind => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
  if (!kinds.has(v)) throw new DomainError(`An operation is one of: ${kinds.codes({ activeOnly: true }).join(', ')}${value ? ` (not ${String(value)})` : ''}`, 422);
  if (forNew && !kinds.def(v).active) throw new DomainError(`${kinds.def(v).label} is inactive (Setup › Process Types): it is not used for new work`, 422);
  return v;
};

/** The operations a work centre can run: known kinds, each once, in the floor's order */
export const operationKindsOf = (value: unknown, kinds: OperationCatalogue): OperationKind[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError('The operations a machine runs are a list', 422);
  const asked = value.map((v) => operationKindOf(v, kinds, { forNew: false }));
  return kinds.codes().filter((k) => asked.includes(k));
};

/**
 * The operations a machine of this type usually runs (the current app's machine types), as a first guess the
 * production head checks: a printing machine prints, a die cutting machine die-cuts (with or without emboss), a
 * pesting machine pastes and folds; a plate making machine runs none (plates are process steps)
 */
export const kindsForMachineType = (type: string | null | undefined): BuiltInKind[] => {
  const t = (type ?? '').toLowerCase();
  if (!t || /plate/.test(t)) return [];
  const out = new Set<BuiltInKind>();
  if (/print|offset/.test(t)) out.add('printing');
  if (/coat|varnish/.test(t)) out.add('coating');
  if (/\buv\b|spot/.test(t)) out.add('spot_uv');
  if (/lamin/.test(t)) out.add('lamination');
  if (/foil/.test(t)) out.add('foil');
  if (/die/.test(t)) { out.add('die_cut'); out.add('die_cut_emboss'); }
  else if (/emboss/.test(t)) out.add('emboss');
  if (/guillotine|cutting|cutter|polar/.test(t) && !/die/.test(t)) { out.add('sheeting'); out.add('guillotine'); }
  if (/blank/.test(t)) out.add('blanking');
  if (/strip/.test(t)) out.add('stripping');
  if (/past|pest|glu/.test(t)) out.add('pasting');
  if (/fold/.test(t)) out.add('folding');
  if (/bind/.test(t)) out.add('binding');
  if (/pack/.test(t)) out.add('packing');
  return OPERATION_KIND_LIST.filter((k) => out.has(k));
};

export interface RoutingStepInput { operation?: unknown; required?: unknown; workCentreId?: unknown; mayRunOutside?: unknown }
export interface RoutingStep { seq: number; operation: OperationKind; required: boolean; workCentreId: string | null; mayRunOutside: boolean }

/**
 * A routing's steps (spec: ordered operations; required or only when the SOB asks; a default work centre; may run at a
 * job worker): at least one, in the floor's stage order (sheeting first, the sheet's operations, the one that makes
 * pieces, the pieces', packing last); a sheet's or the pieces' operation may come more than once (a second coat or
 * printing pass), sheeting, the cut into pieces and packing once; stripping only after a die-cut. Numbered 1, 2, …
 */
export const routingStepsOf = (value: unknown, kinds: OperationCatalogue): (Omit<RoutingStep, 'workCentreId'> & { workCentreId: unknown })[] => {
  if (!Array.isArray(value) || !value.length) throw new DomainError('A routing has at least one step', 422);
  const steps = (value as RoutingStepInput[]).map((s, i) => {
    if (!s || typeof s !== 'object') throw new DomainError(`Step ${i + 1}: an operation and its settings`, 422);
    const operation = operationKindOf(s.operation, kinds, { forNew: false });
    if (s.required !== undefined && typeof s.required !== 'boolean') throw new DomainError(`Step ${i + 1}: required is true or false`, 422);
    if (s.mayRunOutside !== undefined && typeof s.mayRunOutside !== 'boolean') throw new DomainError(`Step ${i + 1}: mayRunOutside is true or false`, 422);
    return { seq: i + 1, operation, required: s.required === true, workCentreId: s.workCentreId ?? null, mayRunOutside: s.mayRunOutside === true };
  });
  const seen = new Set<OperationKind>();
  steps.forEach((s, i) => {
    // A sheet's or the pieces' operation may run again (a second coat, a second printing pass, a second pasting); the
    // paper is cut once, made into pieces once and packed once
    if (seen.has(s.operation) && !REPEATABLE.includes(kinds.def(s.operation).stage)) throw new DomainError(`${kinds.label(s.operation)} runs once on a job: it is in the routing twice`, 422);
    seen.add(s.operation);
    const before = steps[i - 1];
    if (before && kinds.stageIndex(s.operation) < kinds.stageIndex(before.operation)) {
      throw new DomainError(`${kinds.label(s.operation)} can't come after ${kinds.label(before.operation)}: sheeting first, then the sheet's operations, the one that makes pieces, the pieces' operations, packing last`, 422);
    }
  });
  // A ganged sheet is parted once, after its shared printing; only such a sheet needs it, so no routing makes it required
  const parted = steps.filter((s) => s.operation === 'gang_separation');
  if (parted.length > 1) throw new DomainError(`${OPERATION_KINDS.gang_separation.label} runs once on a job: it is in the routing twice`, 422);
  if (parted[0]?.required) throw new DomainError(`${OPERATION_KINDS.gang_separation.label} runs only on a ganged sheet that is separated: it can't be required on every job`, 422);
  if (parted[0] && steps.some((s) => s.operation === 'printing' && s.seq > parted[0].seq)) throw new DomainError(`${OPERATION_KINDS.gang_separation.label} comes after printing: the shared sheet is printed first`, 422);
  const strip = steps.findIndex((s) => s.operation === 'stripping');
  if (strip >= 0 && !steps.slice(0, strip).some((s) => s.operation === 'die_cut' || s.operation === 'die_cut_emboss')) {
    throw new DomainError('Stripping comes after a die-cut: add the die-cut before it', 422);
  }
  return steps;
};

/** What a job's process says, as the SOB keeps it (structural: the Job Card's process, the SOB) */
interface SideAsked { colors?: Record<string, boolean>; pantoneInkIds?: string[]; coatingIds?: string[]; laminationIds?: string[]; foils?: boolean; spotUv?: boolean }
export interface ProcessAsked {
  paperCut: number;
  sobs: { sobId: string; sobNumber: string; processSide: string | null; front: SideAsked; back: SideAsked; finishing: Record<string, unknown> }[];
}
export interface AskedOperation {
  operation: OperationKind;
  /** The sides it runs on (per-side operations) */
  sides: Side[];
  /** The SOBs that ask it (a piece operation runs for their rows only) */
  sobIds: string[];
}

export const sidesOf = (processSide: string | null): Side[] => (processSide === 'back' ? ['back'] : processSide === 'both' ? ['front', 'back'] : ['front']);
const printed = (s: SideAsked) => Object.values(s.colors ?? {}).some(Boolean) || (s.pantoneInkIds ?? []).length > 0;
const SIDE_ASKS: Partial<Record<BuiltInKind, (s: SideAsked) => string | null>> = {
  printing: (s) => (printed(s) ? 'printed' : null),
  coating: (s) => ((s.coatingIds ?? []).length ? [...(s.coatingIds ?? [])].sort().join('+') : null),
  lamination: (s) => ((s.laminationIds ?? []).length ? [...(s.laminationIds ?? [])].sort().join('+') : null),
  foil: (s) => (s.foils ? 'foils' : null),
  spot_uv: (s) => (s.spotUv ? 'spot UV' : null),
};

/**
 * The operations a job asks (spec: the operation kinds switched on by the SOB). One ganged sheet takes one sheet
 * finish: a sheet operation one SOB on it asks per side differently from another (one laminated, one not; matt and
 * gloss) is a clash, said (review M16: refused at the Job Sheet); printing may differ (the plates carry every
 * artwork). The piece operations run for the rows whose SOB asks them. The factory's own process types: those its SOB
 * ticks (finishing.otherOperations), a sheet's one on the sides it prints and for the whole sheet
 */
export const operationsAsked = (job: ProcessAsked, kinds: OperationCatalogue): { operations: AskedOperation[]; clashes: string[]; off: string[] } => {
  const asked = new Map<OperationKind, { sides: Set<Side>; sobIds: Set<string> }>();
  // A built-in process off the Process Master's list (owner 2026-11-26) isn't run: die-cut with emboss is then the
  // die-cut and the emboss, stripping is left out (the die-cut asks it by itself), any other one the SOB asks is named
  // in `off` (the SOB refuses it: untick it, or put it back on the list)
  const off = new Set<string>();
  const ask = (k: OperationKind, sobId: string | null, side?: Side): void => {
    const d = kinds.has(k) ? kinds.def(k) : null;
    if (d?.builtIn && !d.active) {
      if (k === 'die_cut_emboss') { ask('die_cut', sobId); ask('emboss', sobId); return; }
      if (k !== 'stripping') off.add(d.label);
      return;
    }
    const a = asked.get(k) ?? { sides: new Set<Side>(), sobIds: new Set<string>() };
    if (side) a.sides.add(side);
    if (sobId) a.sobIds.add(sobId);
    asked.set(k, a);
  };
  const clashes: string[] = [];
  if (job.paperCut >= 2) ask('sheeting', null);
  for (const [kind, of] of Object.entries(SIDE_ASKS) as [BuiltInKind, (s: SideAsked) => string | null][]) {
    for (const side of ['front', 'back'] as Side[]) {
      const values = job.sobs.map((sob) => ({ sob, v: sidesOf(sob.processSide).includes(side) ? of(sob[side]) : null }));
      values.filter((x) => x.v).forEach((x) => ask(kind, x.sob.sobId, side));
      if (kind === 'printing' || job.sobs.length < 2) continue;
      if (new Set(values.map((x) => x.v ?? 'none')).size < 2) continue;
      const numbers = (xs: typeof values) => xs.map((x) => x.sob.sobNumber).join(', ');
      const without = values.filter((x) => !x.v);
      clashes.push(`${kinds.label(kind)} on the ${side}: ${without.length
        ? `${numbers(values.filter((x) => x.v))} ${values.filter((x) => x.v).length > 1 ? 'have' : 'has'} it, ${numbers(without)} not`
        : `${numbers(values)} ask different ones`} (one sheet takes one finish)`);
    }
  }
  const finishing = (sob: ProcessAsked['sobs'][number], key: string) => sob.finishing[key] === true || (typeof sob.finishing[key] === 'string' && !!sob.finishing[key]);
  for (const sob of job.sobs) {
    if (finishing(sob, 'dieCutEmboss')) ask('die_cut_emboss', sob.sobId);
    else if (finishing(sob, 'dieCut')) {
      ask('die_cut', sob.sobId);
      // Die-cut and Emboss both ticked (owner 2026-12-02, JOB-021126 lost its emboss): two passes, unless the factory's
      // die-cut takes the emboss block itself (its tools in the Process Master): then the die-cut embosses as it cuts
      if (finishing(sob, 'emboss') && !(kinds.has('die_cut') && kinds.def('die_cut').tools.includes('emboss'))) ask('emboss', sob.sobId);
    } else if (finishing(sob, 'emboss')) ask('emboss', sob.sobId);
    if (finishing(sob, 'cutting') && !finishing(sob, 'dieCut') && !finishing(sob, 'dieCutEmboss')) ask('guillotine', sob.sobId);
    if (finishing(sob, 'dieCut') || finishing(sob, 'dieCutEmboss')) ask('stripping', sob.sobId);
    // Back to back: the factory's own Back to Back step while it is on the list, else a pasting as before
    const backToBack = finishing(sob, 'backToBackPesting') && kinds.has(BACK_TO_BACK) && !kinds.def(BACK_TO_BACK).builtIn && kinds.def(BACK_TO_BACK).active;
    if (finishing(sob, 'pestingId') || finishing(sob, 'windowPesting') || (finishing(sob, 'backToBackPesting') && !backToBack)) ask('pasting', sob.sobId);
    if (backToBack) {
      if (kinds.def(BACK_TO_BACK).perSide) sidesOf(sob.processSide).forEach((side) => ask(BACK_TO_BACK, sob.sobId, side));
      else ask(BACK_TO_BACK, sob.sobId);
    }
    if (finishing(sob, 'folding')) ask('folding', sob.sobId);
    if (finishing(sob, 'bindingId')) ask('binding', sob.sobId);
    // The factory's own, ticked on the SOB (a type since removed is no longer asked)
    const others = Array.isArray(sob.finishing.otherOperations) ? (sob.finishing.otherOperations as unknown[]) : [];
    for (const code of others) {
      if (!kinds.has(code) || kinds.def(code).builtIn) continue;
      const d = kinds.def(code);
      if (d.perSide) sidesOf(sob.processSide).forEach((side) => ask(code, sob.sobId, side));
      else ask(code, sob.sobId);
    }
    ask('packing', sob.sobId);
  }
  // The sheet's own operations and the one that makes pieces run for the whole sheet: every SOB on it the same
  if (job.sobs.length > 1) {
    const wholeSheet = [...(['die_cut', 'die_cut_emboss', 'emboss', 'guillotine'] as OperationKind[]), ...kinds.list().filter((d) => !d.builtIn && d.stage === 'sheet').map((d) => d.code)];
    for (const k of wholeSheet) {
      const a = asked.get(k);
      if (a && a.sobIds.size !== job.sobs.length) {
        clashes.push(`${kinds.label(k)}: asked by ${job.sobs.filter((s) => a.sobIds.has(s.sobId)).map((s) => s.sobNumber).join(', ')}, not by ${job.sobs.filter((s) => !a.sobIds.has(s.sobId)).map((s) => s.sobNumber).join(', ')} (one sheet is cut one way)`);
      }
    }
  }
  const operations = kinds.codes().filter((k) => asked.has(k)).map((k) => {
    const a = asked.get(k) as { sides: Set<Side>; sobIds: Set<string> };
    return { operation: k, sides: kinds.def(k).perSide ? (['front', 'back'] as Side[]).filter((s) => a.sides.has(s)) : [], sobIds: job.sobs.filter((s) => a.sobIds.has(s.sobId)).map((s) => s.sobId) };
  });
  return { operations, clashes, off: [...off] };
};
