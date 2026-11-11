import { DomainError } from '../../../core/domain-error';
import { OPERATION_KINDS, OperationKind, operationsAsked, ProcessAsked, Side } from './operations';

/**
 * Material rules (decision 18; review M14): for an operation, or one of its options (a lamination, a coating, a
 * pasting, a binding), the material it uses and how much, so a Job Card's MR asks film, foil, varnish, glue and plates
 * besides its paper and inks. The quantity is per printing sheet, per square metre of printing sheet, per piece, or per
 * plate (a colour on a printed side; a coated side), in one of the item's units; an operation run on both sides counts
 * each. Rules only, no database.
 */
export const NORM_BASES = {
  per_sheet: 'per printing sheet',
  per_sqm: 'per m² of printing sheet',
  per_piece: 'per piece',
  per_plate: 'per plate',
  // One pass through the machine: sheets × passes × sides
  per_impression: 'per impression',
  // One amount a job, whatever its run: a wash-up
  fixed_setup: 'per job (fixed setup)',
  // By the weight of the job's sheets (their area × the paper's GSM)
  per_kg: 'per Kg of sheets',
} as const;
export type NormBasis = keyof typeof NORM_BASES;

/** The operations whose option a rule may name, and that option's kind (the production options' kinds) */
export const OPTION_KIND_OF: Partial<Record<OperationKind, 'coating' | 'lamination' | 'pesting' | 'binding'>> = {
  coating: 'coating', lamination: 'lamination', pasting: 'pesting', binding: 'binding',
};

export const normBasisOf = (value: unknown): NormBasis => {
  if (typeof value !== 'string' || !(value in NORM_BASES)) throw new DomainError(`The quantity is ${Object.keys(NORM_BASES).join(', ')}${value ? ` (not ${String(value)})` : ''}`, 422);
  return value as NormBasis;
};

/** A plate is made for printing (one per colour on a side) and for coating (one per coated side) only */
export const checkBasis = (operation: OperationKind, basis: NormBasis) => {
  if (basis === 'per_plate' && operation !== 'printing' && operation !== 'coating') {
    throw new DomainError(`${OPERATION_KINDS[operation].label} makes no plates: its quantity is per sheet, per m² or per piece`, 422);
  }
};

/** What the quantity is for: one of the basis or 1,000. A plate or a job is counted one at a time */
export const ratePerOf = (value: unknown, basis: string): number => {
  const n = value === undefined || value === null || value === '' ? 1 : Number(value);
  if (n !== 1 && n !== 1000) throw new DomainError('The quantity is for 1 or for 1,000', 422);
  if (n === 1000 && (basis === 'per_plate' || basis === 'fixed_setup')) throw new DomainError('A quantity per plate or per job is for 1, not 1,000', 422);
  return n;
};

/** An allowance on top of the quantity: empty is none, up to 100% */
export const wastePctOf = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new DomainError('The waste allowance is a percent from 0 to 100', 422);
  return n;
};

/** The quantity per basis: more than 0, up to 6 decimals */
export const normQuantityOf = (value: unknown): number => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!(typeof n === 'number' && Number.isFinite(n) && n > 0)) throw new DomainError('The quantity per basis is a number above 0', 422);
  if (Math.round(n * 1e6) !== n * 1e6) throw new DomainError('The quantity per basis has at most 6 decimals', 422);
  if (n > 1e6) throw new DomainError('The quantity per basis is at most 10,00,000', 422);
  return n;
};

export interface MaterialRule {
  id: string;
  operation: OperationKind;
  processOptionId: string | null;
  optionName: string | null;
  itemId: string;
  itemName: string;
  basis: NormBasis;
  quantity: number;
  uom: string;
  /** The quantity is for this many of the basis: 1 or 1000 (none: 1) */
  ratePer?: number;
  /** An allowance on top of the quantity (none: 0) */
  wastePct?: number | null;
}

/** A job's figures the norms multiply (a Job Card's: its sheets, the printing sheet's area, each SOB's pieces) */
export interface JobFigures {
  /** Printing sheets: the sheet quantity and its wastage */
  printingSheets: number;
  /** The printing sheet's area in m² (the paper's size divided by its cut); null when the paper has no size */
  sheetAreaSqm: number | null;
  process: ProcessAsked;
  /** The pieces each SOB's rows make on the sheet */
  piecesBySob: Map<string, number>;
  /** The colours the job's press prints in one pass (none known: one pass a side) */
  coloursPerPass?: number | null;
  /** The weight of the job's sheets; null when the paper has no size or GSM */
  sheetsKg?: number | null;
  /** Operations its routing runs whatever the SOB asks (a required step): their rules apply too, on every row */
  planned?: OperationKind[];
}

export interface NormLine { ruleId: string; itemId: string; quantity: number; uom: string; for: string }

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
/**
 * The plates one printed side of a sheet takes: one per colour any of its artworks prints there (the plates carry every
 * artwork of a ganged sheet): the process colours used, each Pantone ink once (a Pantone without its ink named: one)
 */
const platesOfSide = (sobs: ProcessAsked['sobs'], side: Side) => {
  const sideOf = sobs.map((s) => s[side]);
  const process = ['c', 'm', 'y', 'k'].filter((c) => sideOf.some((x) => x.colors?.[c])).length;
  const named = new Set(sideOf.flatMap((x) => x.pantoneInkIds ?? [])).size;
  const unnamed = !named && sideOf.some((x) => x.colors?.pantone) ? 1 : 0;
  return process + named + unnamed;
};

/**
 * The material lines a job's rules ask: each rule whose operation (and option) the job asks, its quantity × what it is
 * per (sheets, m², pieces of the SOBs that ask it, plates), on each side it runs; the rules that can't be worked out
 * (no sheet size for a per-m² rule) are said instead
 */
export const materialsFor = (job: JobFigures, rules: MaterialRule[]): { lines: NormLine[]; skipped: string[] } => {
  const { operations } = operationsAsked(job.process);
  const lines: NormLine[] = [];
  const skipped: string[] = [];
  for (const rule of rules) {
    const asked = operations.find((o) => o.operation === rule.operation)
      ?? (job.planned?.includes(rule.operation) ? { operation: rule.operation, sides: ['front' as Side], sobIds: job.process.sobs.map((x) => x.sobId) } : undefined);
    if (!asked) continue;
    const label = `${OPERATION_KINDS[rule.operation].label}${rule.optionName ? ` (${rule.optionName})` : ''}`;
    // The sides (per-side operations) and the SOBs that ask it, with the option when the rule names one
    let sides: Side[] = asked.sides;
    let sobIds = asked.sobIds;
    if (rule.processOptionId) {
      const option = rule.processOptionId;
      if (rule.operation === 'coating' || rule.operation === 'lamination') {
        const key = rule.operation === 'coating' ? 'coatingIds' : 'laminationIds';
        sides = sides.filter((side) => job.process.sobs.some((s) => (s[side][key] ?? []).includes(option)));
        sobIds = job.process.sobs.filter((s) => sides.some((side) => (s[side][key] ?? []).includes(option))).map((s) => s.sobId);
      } else {
        const key = rule.operation === 'pasting' ? 'pestingId' : 'bindingId';
        sobIds = sobIds.filter((id) => job.process.sobs.find((s) => s.sobId === id)?.finishing[key] === option);
      }
      if (!sobIds.length || (OPERATION_KINDS[rule.operation].perSide && !sides.length)) continue;
    }
    const sideCount = OPERATION_KINDS[rule.operation].perSide ? sides.length : 1;
    let per: number;
    let what: string;
    if (rule.basis === 'per_sheet') {
      per = job.printingSheets * sideCount;
      what = `${job.printingSheets.toLocaleString('en-IN')} sheets${sideCount > 1 ? ' × 2 sides' : ''}`;
    } else if (rule.basis === 'per_sqm') {
      if (job.sheetAreaSqm === null) { skipped.push(`${label}: ${rule.itemName} is per m², and the paper has no sheet size`); continue; }
      per = job.printingSheets * job.sheetAreaSqm * sideCount;
      what = `${round6(job.printingSheets * job.sheetAreaSqm).toLocaleString('en-IN')} m²${sideCount > 1 ? ' × 2 sides' : ''}`;
    } else if (rule.basis === 'per_piece') {
      per = sobIds.length ? sobIds.reduce((t, id) => t + (job.piecesBySob.get(id) ?? 0), 0) : [...job.piecesBySob.values()].reduce((t, n) => t + n, 0);
      what = `${per.toLocaleString('en-IN')} pieces`;
    } else if (rule.basis === 'per_impression') {
      // Printing: the passes each side takes on the job's press; any other operation one pass a side
      const each = rule.operation === 'printing' && job.coloursPerPass ? sides.reduce((t, side) => t + Math.max(1, Math.ceil(platesOfSide(job.process.sobs, side) / (job.coloursPerPass as number))), 0) : sideCount;
      per = job.printingSheets * each;
      what = `${job.printingSheets.toLocaleString('en-IN')} sheets × ${each} ${each === 1 ? 'pass' : 'passes'}`;
    } else if (rule.basis === 'fixed_setup') {
      per = 1;
      what = 'this job';
    } else if (rule.basis === 'per_kg') {
      if (job.sheetsKg === null || job.sheetsKg === undefined) { skipped.push(`${label}: ${rule.itemName} is per Kg, and the paper has no size or GSM`); continue; }
      per = job.sheetsKg;
      what = `${round6(job.sheetsKg).toLocaleString('en-IN')} Kg`;
    } else {
      // Plates: each colour on each printed side (printing); each coated side (coating)
      per = rule.operation === 'printing'
        ? sides.reduce((t, side) => t + platesOfSide(job.process.sobs, side), 0)
        : sideCount;
      what = `${per} plates`;
    }
    const waste = rule.wastePct ?? 0;
    const each = rule.ratePer ?? 1;
    const quantity = round6((rule.quantity / each) * per * (1 + waste / 100));
    if (quantity <= 0) continue;
    lines.push({ ruleId: rule.id, itemId: rule.itemId, quantity, uom: rule.uom, for: `${label}: ${rule.quantity} ${rule.uom} ${each === 1 ? NORM_BASES[rule.basis] : `${NORM_BASES[rule.basis]}, for each 1,000`} × ${what}${waste ? ` + ${waste}% allowance` : ''}` });
  }
  return { lines, skipped };
};

/** The operations that use up a bought material, so a job asking one needs a rule for it (a die or a plate is tooling, ink comes from the PDF) */
export const USES_MATERIAL: readonly OperationKind[] = ['coating', 'lamination', 'foil', 'pasting'];

/** What a job asks that no approved rule answers: flagged for technical review, never assumed */
export const unanswered = (asked: OperationKind[], answered: (string | null)[]) => USES_MATERIAL.filter((op) => asked.includes(op) && !answered.includes(op));
