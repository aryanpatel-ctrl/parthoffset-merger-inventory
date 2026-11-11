import { DomainError } from '../../../core/domain-error';

/**
 * The operations a job runs through (manufacturing spec, operation kinds: a fixed list in code, like units; SAP:
 * operation control / standard text keys). Each has its stage on the floor, the unit it takes and gives, whether it
 * runs per printed side, the process steps that make its tools (an entry waits for them: decision 19), and what of
 * the SOB switches it on. The stages run in order: the paper cut into printing sheets, the sheet's own operations,
 * the one that turns sheets into pieces (die-cut or guillotine), the pieces' operations, packing.
 */
export const STAGES = ['cut', 'sheet', 'convert', 'piece', 'pack'] as const;
export type Stage = (typeof STAGES)[number];
export type Side = 'front' | 'back';

interface KindDef {
  label: string;
  stage: Stage;
  unitIn: 'Sheets' | 'Pcs';
  unitOut: 'Sheets' | 'Pcs';
  perSide: boolean;
  /** The process steps (their kind) that make its tools: plates, the die, the blocks */
  tools: readonly ('printing_plate' | 'coating_plate' | 'die_drawing' | 'foils' | 'emboss')[];
  /** What switches it on, in words (operationsAsked reads it from the SOB) */
  askedWhen: string;
}

export const OPERATION_KINDS = {
  sheeting: { label: 'Sheeting', stage: 'cut', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, tools: [], askedWhen: 'the paper cut is 2 or more (paper sheets cut into printing sheets)' },
  printing: { label: 'Printing', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, tools: ['printing_plate'], askedWhen: 'a side is printed (its colours)' },
  coating: { label: 'Coating', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, tools: ['coating_plate'], askedWhen: 'a side has a coating' },
  gang_separation: { label: 'Gang separation', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, tools: [], askedWhen: 'a ganged sheet is separated into its products (nothing asks it yet: its streams come with the Job Sheet rows)' },
  lamination: { label: 'Lamination', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, tools: [], askedWhen: 'a side has a lamination' },
  foil: { label: 'Foil stamping', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, tools: ['foils'], askedWhen: 'a side has foils' },
  spot_uv: { label: 'Spot UV', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: true, tools: [], askedWhen: 'a side has spot UV' },
  emboss: { label: 'Emboss', stage: 'sheet', unitIn: 'Sheets', unitOut: 'Sheets', perSide: false, tools: ['emboss'], askedWhen: 'emboss, without die-cut' },
  die_cut: { label: 'Die-cut', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, tools: ['die_drawing'], askedWhen: 'die cut' },
  die_cut_emboss: { label: 'Die-cut with emboss', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, tools: ['die_drawing', 'emboss'], askedWhen: 'die cut with emboss (one pass)' },
  guillotine: { label: 'Guillotine cutting', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'cutting (printed sheets cut to size)' },
  stripping: { label: 'Stripping', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'die cut (the waste stripped from the pieces)' },
  pasting: { label: 'Pasting', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'a pasting option (side, back to back, window)' },
  folding: { label: 'Folding', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'folding' },
  binding: { label: 'Binding', stage: 'piece', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'a binding option' },
  packing: { label: 'Packing', stage: 'pack', unitIn: 'Pcs', unitOut: 'Pcs', perSide: false, tools: [], askedWhen: 'always' },
} as const satisfies Record<string, KindDef>;
export type OperationKind = keyof typeof OPERATION_KINDS;
export const OPERATION_KIND_LIST = Object.keys(OPERATION_KINDS) as OperationKind[];

const isKind = (v: unknown): v is OperationKind => typeof v === 'string' && v in OPERATION_KINDS;
/** The stages whose operations may run more than once on a job */
const REPEATABLE: readonly Stage[] = ['sheet', 'piece'];
const stageIndex = (k: OperationKind) => STAGES.indexOf(OPERATION_KINDS[k].stage);

/** An operation kind, in our words (die_cut) or spaced / dashed (die-cut, "Die cut") */
export const operationKindOf = (value: unknown): OperationKind => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
  if (!isKind(v)) throw new DomainError(`An operation is one of: ${OPERATION_KIND_LIST.join(', ')}${value ? ` (not ${String(value)})` : ''}`, 422);
  return v;
};

/** The operations a work centre can run: known kinds, each once, in the floor's order */
export const operationKindsOf = (value: unknown): OperationKind[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError('The operations a machine runs are a list', 422);
  const kinds = value.map(operationKindOf);
  return OPERATION_KIND_LIST.filter((k) => kinds.includes(k));
};

/**
 * The operations a machine of this type usually runs (the current app's machine types), as a first guess the
 * production head checks: a printing machine prints, a die cutting machine die-cuts (with or without emboss), a
 * pesting machine pastes and folds; a plate making machine runs none (plates are process steps)
 */
export const kindsForMachineType = (type: string | null | undefined): OperationKind[] => {
  const t = (type ?? '').toLowerCase();
  if (!t || /plate/.test(t)) return [];
  const out = new Set<OperationKind>();
  if (/print|offset/.test(t)) out.add('printing');
  if (/coat|varnish/.test(t)) out.add('coating');
  if (/\buv\b|spot/.test(t)) out.add('spot_uv');
  if (/lamin/.test(t)) out.add('lamination');
  if (/foil/.test(t)) out.add('foil');
  if (/die/.test(t)) { out.add('die_cut'); out.add('die_cut_emboss'); }
  else if (/emboss/.test(t)) out.add('emboss');
  if (/guillotine|cutting|cutter|polar/.test(t) && !/die/.test(t)) { out.add('sheeting'); out.add('guillotine'); }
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
export const routingStepsOf = (value: unknown): (Omit<RoutingStep, 'workCentreId'> & { workCentreId: unknown })[] => {
  if (!Array.isArray(value) || !value.length) throw new DomainError('A routing has at least one step', 422);
  const steps = (value as RoutingStepInput[]).map((s, i) => {
    if (!s || typeof s !== 'object') throw new DomainError(`Step ${i + 1}: an operation and its settings`, 422);
    const operation = operationKindOf(s.operation);
    if (s.required !== undefined && typeof s.required !== 'boolean') throw new DomainError(`Step ${i + 1}: required is true or false`, 422);
    if (s.mayRunOutside !== undefined && typeof s.mayRunOutside !== 'boolean') throw new DomainError(`Step ${i + 1}: mayRunOutside is true or false`, 422);
    return { seq: i + 1, operation, required: s.required === true, workCentreId: s.workCentreId ?? null, mayRunOutside: s.mayRunOutside === true };
  });
  const seen = new Set<OperationKind>();
  steps.forEach((s, i) => {
    // A sheet's or the pieces' operation may run again (a second coat, a second printing pass, a second pasting); the
    // paper is cut once, made into pieces once and packed once
    if (seen.has(s.operation) && !REPEATABLE.includes(OPERATION_KINDS[s.operation].stage)) throw new DomainError(`${OPERATION_KINDS[s.operation].label} runs once on a job: it is in the routing twice`, 422);
    seen.add(s.operation);
    const before = steps[i - 1];
    if (before && stageIndex(s.operation) < stageIndex(before.operation)) {
      throw new DomainError(`${OPERATION_KINDS[s.operation].label} can't come after ${OPERATION_KINDS[before.operation].label}: sheeting first, then the sheet's operations, the one that makes pieces, the pieces' operations, packing last`, 422);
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

const sidesOf = (processSide: string | null): Side[] => (processSide === 'back' ? ['back'] : processSide === 'both' ? ['front', 'back'] : ['front']);
const printed = (s: SideAsked) => Object.values(s.colors ?? {}).some(Boolean) || (s.pantoneInkIds ?? []).length > 0;
const SIDE_ASKS: Partial<Record<OperationKind, (s: SideAsked) => string | null>> = {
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
 * artwork). The piece operations run for the rows whose SOB asks them
 */
export const operationsAsked = (job: ProcessAsked): { operations: AskedOperation[]; clashes: string[] } => {
  const asked = new Map<OperationKind, { sides: Set<Side>; sobIds: Set<string> }>();
  const ask = (k: OperationKind, sobId: string | null, side?: Side) => {
    const a = asked.get(k) ?? { sides: new Set<Side>(), sobIds: new Set<string>() };
    if (side) a.sides.add(side);
    if (sobId) a.sobIds.add(sobId);
    asked.set(k, a);
  };
  const clashes: string[] = [];
  if (job.paperCut >= 2) ask('sheeting', null);
  for (const [kind, of] of Object.entries(SIDE_ASKS) as [OperationKind, (s: SideAsked) => string | null][]) {
    for (const side of ['front', 'back'] as Side[]) {
      const values = job.sobs.map((sob) => ({ sob, v: sidesOf(sob.processSide).includes(side) ? of(sob[side]) : null }));
      values.filter((x) => x.v).forEach((x) => ask(kind, x.sob.sobId, side));
      if (kind === 'printing' || job.sobs.length < 2) continue;
      if (new Set(values.map((x) => x.v ?? 'none')).size < 2) continue;
      const numbers = (xs: typeof values) => xs.map((x) => x.sob.sobNumber).join(', ');
      const without = values.filter((x) => !x.v);
      clashes.push(`${OPERATION_KINDS[kind].label} on the ${side}: ${without.length
        ? `${numbers(values.filter((x) => x.v))} ${values.filter((x) => x.v).length > 1 ? 'have' : 'has'} it, ${numbers(without)} not`
        : `${numbers(values)} ask different ones`} (one sheet takes one finish)`);
    }
  }
  const finishing = (sob: ProcessAsked['sobs'][number], key: string) => sob.finishing[key] === true || (typeof sob.finishing[key] === 'string' && !!sob.finishing[key]);
  for (const sob of job.sobs) {
    if (finishing(sob, 'dieCutEmboss')) ask('die_cut_emboss', sob.sobId);
    else if (finishing(sob, 'dieCut')) ask('die_cut', sob.sobId);
    else if (finishing(sob, 'emboss')) ask('emboss', sob.sobId);
    if (finishing(sob, 'cutting') && !finishing(sob, 'dieCut') && !finishing(sob, 'dieCutEmboss')) ask('guillotine', sob.sobId);
    if (finishing(sob, 'dieCut') || finishing(sob, 'dieCutEmboss')) ask('stripping', sob.sobId);
    if (finishing(sob, 'pestingId') || finishing(sob, 'backToBackPesting') || finishing(sob, 'windowPesting')) ask('pasting', sob.sobId);
    if (finishing(sob, 'folding')) ask('folding', sob.sobId);
    if (finishing(sob, 'bindingId')) ask('binding', sob.sobId);
    ask('packing', sob.sobId);
  }
  // The sheet's own operations and the one that makes pieces run for the whole sheet: every SOB on it the same
  if (job.sobs.length > 1) {
    for (const k of ['die_cut', 'die_cut_emboss', 'emboss', 'guillotine'] as OperationKind[]) {
      const a = asked.get(k);
      if (a && a.sobIds.size !== job.sobs.length) {
        clashes.push(`${OPERATION_KINDS[k].label}: asked by ${job.sobs.filter((s) => a.sobIds.has(s.sobId)).map((s) => s.sobNumber).join(', ')}, not by ${job.sobs.filter((s) => !a.sobIds.has(s.sobId)).map((s) => s.sobNumber).join(', ')} (one sheet is cut one way)`);
      }
    }
  }
  const operations = OPERATION_KIND_LIST.filter((k) => asked.has(k)).map((k) => {
    const a = asked.get(k) as { sides: Set<Side>; sobIds: Set<string> };
    return { operation: k, sides: OPERATION_KINDS[k].perSide ? (['front', 'back'] as Side[]).filter((s) => a.sides.has(s)) : [], sobIds: job.sobs.filter((s) => a.sobIds.has(s.sobId)).map((s) => s.sobId) };
  });
  return { operations, clashes };
};
