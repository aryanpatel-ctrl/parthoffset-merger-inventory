import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';
import { InkSide, kgOfGrams } from './ink-rules';

/**
 * The coating and lamination a job needs, worked out as its ink is (owner 2026-12-12: "everything from the PDF", the
 * owner's coating and lamination document). Its two masters, Master › Coating & Lamination:
 *
 *   Coating:  Net Kg = sheet m² × covered % × g/m² × sheets ÷ 1000;   Kg = Net × (1 + wastage %) + dead-load Kg
 *   Film:     Net Kg = sheet m² × µm × g/cm³ × sheets ÷ 1000;          Kg = Net × (1 + spoilage %) + setup Kg
 *   Wet glue: Kg = sheet m² × g/m² × sheets ÷ 1000 (the whole sheet)
 *
 * The g/m² of a coat is the paper's: coated or uncoated board, as the ink calculator decides it. A drip-off's primer
 * covers the sheet less its gloss (the job's PDF: its varnish / UV / gloss plate). The dead-load and setup Kg are
 * once a job for each item, and not for more sheets of a job already running. Rules only, no database.
 */
export type FinishKind = 'coating' | 'lamination';
export const COATING_COVERS = { full: 'The whole sheet', outside_gloss: 'The sheet less its gloss (a drip-off primer)' } as const;
export type CoatingCovers = keyof typeof COATING_COVERS;

/** A row of the coating master */
export interface CoatingStandard { id: string; name: string; covers: CoatingCovers; coatedGsm: number; uncoatedGsm: number; wastagePct: number; deadLoadKg: number; itemId: string | null; drainRecoveryPct?: number }
/** A row of the lamination film master */
export interface FilmStandard { id: string; name: string; microns: number; density: number; spoilagePct: number; setupKg: number; wetGlueGsm: number; filmItemId: string | null; glueItemId: string | null; rollWidthsMm?: number[] }

/**
 * Film is bought in roll widths (the PDF): a job takes the narrowest stocked roll at least `minOverMm` wider than its
 * printing sheet's feeding side, best within `maxOverMm`; its film is that roll's width × the sheet's other side
 */
export interface FilmRollRule { minOverMm: number; maxOverMm: number; across: 'shorter' | 'longer' }
export const DEFAULT_FILM_ROLL: FilmRollRule = { minOverMm: 10, maxOverMm: 20, across: 'shorter' };
const MM_PER_IN = 25.4;
const mm = (n: number) => `${roundTo(n, 1).toLocaleString('en-IN')} mm`;

/** The roll for a sheet: its feeding side and the other (mm), the roll chosen (null: none wide enough), and whether it is within the margin */
export const rollFor = (sheet: PaperSize, widthsMm: number[], rule: FilmRollRule) => {
  const [a, b] = [sheet.widthIn * MM_PER_IN, sheet.lengthIn * MM_PER_IN];
  const acrossMm = rule.across === 'shorter' ? Math.min(a, b) : Math.max(a, b);
  const alongMm = rule.across === 'shorter' ? Math.max(a, b) : Math.min(a, b);
  const rollMm = [...widthsMm].sort((x, y) => x - y).find((w) => w >= acrossMm + rule.minOverMm - 1e-9) ?? null;
  return { acrossMm, alongMm, rollMm, within: rollMm !== null && rollMm <= acrossMm + rule.maxOverMm + 1e-9 };
};

const SQM_PER_SQIN = 0.00064516;

const numberIn = (value: unknown, what: string, min: number, max: number, minExclusive: boolean): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || (minExclusive ? n <= min : n < min) || n > max) throw new DomainError(`${what} is a number ${minExclusive ? 'above' : 'from'} ${min} up to ${max}`, 422);
  return roundTo(n, 3);
};
const orZero = (value: unknown, what: string, max: number) => (value === undefined || value === null || value === '' ? 0 : numberIn(value, what, 0, max, false));

/** A coating master row's figures as sent (each one the PDF's column) */
export const checkCoatingFigures = (b: Record<string, unknown>) => {
  const covers = b.covers === undefined || b.covers === null || b.covers === '' ? 'full' : b.covers;
  if (typeof covers !== 'string' || !(covers in COATING_COVERS)) throw new DomainError('Covers is the whole sheet or the sheet less its gloss', 422);
  return {
    covers: covers as CoatingCovers,
    coatedGsm: numberIn(b.coatedGsm, 'g/m² on coated board', 0, 200, true),
    uncoatedGsm: numberIn(b.uncoatedGsm, 'g/m² on uncoated / kraft board', 0, 200, true),
    wastagePct: orZero(b.wastagePct, 'Wastage %', 100),
    deadLoadKg: orZero(b.deadLoadKg, 'Dead-load Kg', 1000),
    drainRecoveryPct: orZero(b.drainRecoveryPct, 'Drain recovery %', 100),
  };
};

/** A film's stocked roll widths as sent: a list, or "530, 635, 740" as typed; whole mm from 50 to 3000, each once */
export const rollWidthsOf = (value: unknown): number[] => {
  if (value === undefined || value === null || value === '') return [];
  const parts = Array.isArray(value) ? value : String(value).split(/[\s,;]+/).filter(Boolean);
  const out = parts.map((x) => Number(x));
  if (out.some((n) => !Number.isInteger(n) || n < 50 || n > 3000)) throw new DomainError('A roll width is whole mm from 50 to 3000 (e.g. 530, 635, 740)', 422);
  if (out.length > 20) throw new DomainError('At most 20 roll widths', 422);
  return [...new Set(out)].sort((x, y) => x - y);
};
/** A film master row's figures as sent */
export const checkFilmFigures = (b: Record<string, unknown>) => ({
  microns: numberIn(b.microns, 'Microns', 0, 500, true),
  density: numberIn(b.density, 'Density (g/cm³)', 0, 5, true),
  spoilagePct: orZero(b.spoilagePct, 'Running spoilage %', 100),
  setupKg: orZero(b.setupKg, 'Setup threading Kg', 1000),
  wetGlueGsm: orZero(b.wetGlueGsm, 'Wet glue g/m²', 200),
  rollWidthsMm: rollWidthsOf(b.rollWidthsMm),
});

export interface PaperSize { widthIn: number; lengthIn: number }
/** A laminated stack separated from the printed sheet before laminating (only some products of the sheet laminated) */
export interface SeparatedStack { label: string; widthIn: number; lengthIn: number; perSheet: number }

/** One coating or lamination option of one side of the job, and the master rows for it */
export interface FinishPass {
  side: InkSide;
  kind: FinishKind;
  option: string;
  coats: CoatingStandard[];
  films: FilmStandard[];
  /** The side's gloss, m² a printing sheet (its PDF's gloss plate); null: none read */
  glossSqm: number | null;
  /** A lamination of only some products: their separated stacks; null: the whole sheet */
  stacks: SeparatedStack[] | null;
  /** A coating with its own coating plate (Master › Process Options: Drip Off; the PDF's +1 CTP plate) */
  needsPlate?: boolean;
}

export interface FinishJob {
  /** Printing sheets (with their wastage, or the extra sheets) */
  sheets: number;
  paper: PaperSize;
  cut: number;
  uncoated: boolean;
  /** Add the dead-load and setup Kg (false: more sheets of a job already set up) */
  withFixed: boolean;
  /**
   * Film by roll width (the PDF): the rule, and the printing sheet's own size (the paper, or its PDF page when cut;
   * null: not known). No rule: film on the sheet's area, as before
   */
  roll?: { rule: FilmRollRule; sheet: PaperSize | null };
  passes: FinishPass[];
  /** The stock item, or why there is none, in words */
  itemOf: (itemId: string) => { id: string; name: string } | string;
}

/** why: what keeps the row from being worked out as it should (no stock item, an assumed area), in words; null: nothing */
export interface FinishRow {
  side: InkSide; kind: FinishKind; option: string; standard: string; what: 'coat' | 'film' | 'glue'; itemId: string | null; itemName: string | null; kg: number; how: string; why: string | null;
  /** What else it says, worked out: the roll chosen, the dead-load expected back, its own coating plate */
  note?: string | null;
}
export interface FinishLine { itemId: string; kind: FinishKind; quantity: number; for: string[]; specification: string }

const inWords = (n: number) => n.toLocaleString('en-IN');
const sqmWords = (n: number) => `${roundTo(n, 4)} m²`;

/** One material of a pass: its grams before the fixed Kg, and how, in words */
interface Use { standard: string; what: 'coat' | 'film' | 'glue'; itemId: string | null; grams: number; fixedKg: number; how: string; noItem: string; assumed?: string; note?: string; drainPct?: number }

const usesOf = (job: FinishJob, pass: FinishPass, notes: string[]): Use[] => {
  const sheetSqm = (job.paper.widthIn * job.paper.lengthIn * SQM_PER_SQIN) / job.cut;
  // A lamination of only some products: the separated sheets' area a printing sheet
  const area = pass.stacks ? pass.stacks.reduce((t, s) => t + s.widthIn * s.lengthIn * SQM_PER_SQIN * s.perSheet, 0) : sheetSqm;
  const areaWords = pass.stacks ? `${sqmWords(area)} of separated sheets` : sqmWords(sheetSqm);
  const sheets = `${inWords(job.sheets)} sheets`;
  const out: Use[] = [];
  for (const c of pass.coats) {
    const gsm = job.uncoated ? c.uncoatedGsm : c.coatedGsm;
    let sqm = sheetSqm;
    let what = sqmWords(sheetSqm);
    let assumed: string | undefined;
    if (c.covers === 'outside_gloss') {
      if (pass.glossSqm === null) {
        assumed = `${pass.option} (${pass.side}): no gloss plate was read from the ${pass.side} PDF, so ${c.name} covers the whole sheet`;
        notes.push(assumed);
        what = `${sqmWords(sheetSqm)} (no gloss read)`;
      } else {
        sqm = Math.max(0, sheetSqm - pass.glossSqm);
        what = `${sqmWords(sqm)} outside the gloss (${roundTo(sheetSqm, 4)} − ${roundTo(pass.glossSqm, 4)})`;
      }
    }
    out.push({
      standard: c.name, what: 'coat', itemId: c.itemId, fixedKg: c.deadLoadKg,
      grams: job.sheets * sqm * gsm * (1 + c.wastagePct / 100),
      how: `${sheets} × ${what} × ${gsm} g/m² (${job.uncoated ? 'uncoated' : 'coated'} board) ÷ 1000${c.wastagePct ? ` + ${c.wastagePct}% wastage` : ''}`,
      noItem: `${c.name} has no stock item set (Master › Coating & Lamination)`, assumed, drainPct: c.drainRecoveryPct ?? 0,
      note: [
        ...(job.withFixed && c.deadLoadKg > 0 ? [`dead-load ${c.deadLoadKg} Kg once${c.drainRecoveryPct ? `, about ${roundTo(c.deadLoadKg * c.drainRecoveryPct / 100, 2)} Kg expected back (${c.drainRecoveryPct}% drain-back)` : ''}`] : []),
        ...(pass.needsPlate ? ['its own coating plate (Process Approval › Coating Plate)'] : []),
      ].join('; ') || undefined,
    });
  }
  for (const f of pass.films) {
    // By roll width (the PDF), on the whole sheet: the roll's width × the sheet's other side; else on the sheet's area
    let filmSqm = area;
    let filmWords = areaWords;
    let assumed: string | undefined;
    let note: string | undefined;
    if (job.roll && !pass.stacks) {
      const at = `${f.name} (${pass.option}, ${pass.side})`;
      const widths = f.rollWidthsMm ?? [];
      if (!widths.length) assumed = `${at}: no roll widths stocked (Master › Coating & Lamination), so its film is worked out on the sheet's area`;
      else if (!job.roll.sheet) assumed = `${at}: the printing sheet's size isn't known (the paper cut in ${job.cut}, no PDF read), so its film is worked out on the sheet's area, not a roll`;
      else {
        const r = rollFor(job.roll.sheet, widths, job.roll.rule);
        if (r.rollMm === null) assumed = `${at}: no stocked roll is ${job.roll.rule.minOverMm} mm wider than the sheet's ${mm(r.acrossMm)} side (rolls: ${widths.join(', ')} mm), so its film is worked out on the sheet's area`;
        else {
          filmSqm = (r.rollMm * r.alongMm) / 1_000_000;
          filmWords = `${r.rollMm} mm roll × ${mm(r.alongMm)}`;
          note = `${r.rollMm} mm roll: the sheet's ${mm(r.acrossMm)} side + ${mm(r.rollMm - r.acrossMm)}${r.within ? '' : ` (none stocked within ${job.roll.rule.minOverMm}–${job.roll.rule.maxOverMm} mm wider: the nearest wider)`}`;
        }
      }
      if (assumed) notes.push(assumed);
    }
    out.push({
      standard: f.name, what: 'film', itemId: f.filmItemId, fixedKg: f.setupKg,
      grams: job.sheets * filmSqm * f.microns * f.density * (1 + f.spoilagePct / 100),
      how: `${sheets} × ${filmWords} × ${f.microns} µm × ${f.density} g/cm³ ÷ 1000${f.spoilagePct ? ` + ${f.spoilagePct}% spoilage` : ''}`,
      noItem: `${f.name} has no film item set (Master › Coating & Lamination)`, assumed, note,
    });
    if (f.wetGlueGsm > 0) {
      out.push({
        standard: f.name, what: 'glue', itemId: f.glueItemId, fixedKg: 0,
        grams: job.sheets * area * f.wetGlueGsm,
        how: `${sheets} × ${areaWords} × ${f.wetGlueGsm} g/m² wet glue ÷ 1000`,
        noItem: `${f.name} has no glue item set (Master › Coating & Lamination)`,
      });
    }
  }
  return out;
};

/**
 * What a job's coatings and laminations ask: a row for each material of each side's option, and a line for each item
 * (the same item on both sides, or by two options, is one line; its dead-load or setup Kg once, the largest of them).
 * A material with no item stays a row and is said
 */
export const finishOf = (job: FinishJob): { rows: FinishRow[]; lines: FinishLine[]; notes: string[] } => {
  const rows: FinishRow[] = [];
  const notes: string[] = [];
  const asked = new Map<string, { kind: FinishKind; grams: number; fixedKg: number; drainPct: number; for: string[]; how: string[] }>();
  for (const pass of job.passes) {
    if (!pass.coats.length && !pass.films.length) {
      notes.push(`${pass.option} (${pass.side}): no row of Master › Coating & Lamination is for it, so nothing is worked out for it`);
      continue;
    }
    for (const u of usesOf(job, pass, notes)) {
      const label = `${u.standard}${u.what === 'glue' ? ' glue' : ''} (${pass.option}, ${pass.side})`;
      const item = u.itemId ? job.itemOf(u.itemId) : u.noItem;
      const found = typeof item === 'string' ? null : item;
      rows.push({ side: pass.side, kind: pass.kind, option: pass.option, standard: u.standard, what: u.what, itemId: found?.id ?? null, itemName: found?.name ?? null, kg: kgOfGrams(u.grams), how: u.how, why: found ? u.assumed ?? null : item as string, note: u.note ?? null });
      if (!found) { notes.push(item as string); continue; }
      const line = asked.get(found.id) ?? { kind: pass.kind, grams: 0, fixedKg: 0, drainPct: 0, for: [], how: [] };
      line.grams += u.grams;
      // The largest dead-load, and the drain-back of the row it is
      if (u.fixedKg > line.fixedKg || (u.fixedKg === line.fixedKg && (u.drainPct ?? 0) > line.drainPct)) line.drainPct = u.drainPct ?? 0;
      line.fixedKg = Math.max(line.fixedKg, u.fixedKg);
      line.for.push(label);
      line.how.push(`${label}: ${u.how} = ${kgOfGrams(u.grams)} Kg`);
      asked.set(found.id, line);
    }
  }
  const lines = [...asked].map(([itemId, l]) => {
    const fixed = job.withFixed ? l.fixedKg : 0;
    const quantity = roundTo(kgOfGrams(l.grams) + fixed, 3);
    const back = l.kind === 'coating' && fixed && l.drainPct ? ` (about ${roundTo(fixed * l.drainPct / 100, 2)} Kg expected back, ${l.drainPct}% drain-back)` : '';
    const how = [...l.how, ...(fixed ? [`+ ${fixed} Kg ${l.kind === 'coating' ? 'dead-load (pan or duct)' : 'setup (threading)'}, once for the job${back}`] : [])];
    return { itemId, kind: l.kind, quantity, for: l.for, specification: how.join('; ').slice(0, 500) };
  }).filter((l) => l.quantity > 0);
  return { rows, lines, notes: [...new Set(notes)] };
};

/** The gloss of a side's PDF: its largest plate (not a process colour) named varnish, UV or gloss, m² a sheet */
export const glossOf = (plates: { name: string; kind: string; inkedSqm: number }[]): number | null => {
  const found = plates.filter((p) => p.kind !== 'process' && p.inkedSqm > 0 && /varnish|\buv\b|gloss/i.test(p.name));
  return found.length ? Math.max(...found.map((p) => p.inkedSqm)) : null;
};
