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
export interface CoatingStandard { id: string; name: string; covers: CoatingCovers; coatedGsm: number; uncoatedGsm: number; wastagePct: number; deadLoadKg: number; itemId: string | null }
/** A row of the lamination film master */
export interface FilmStandard { id: string; name: string; microns: number; density: number; spoilagePct: number; setupKg: number; wetGlueGsm: number; filmItemId: string | null; glueItemId: string | null }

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
  };
};
/** A film master row's figures as sent */
export const checkFilmFigures = (b: Record<string, unknown>) => ({
  microns: numberIn(b.microns, 'Microns', 0, 500, true),
  density: numberIn(b.density, 'Density (g/cm³)', 0, 5, true),
  spoilagePct: orZero(b.spoilagePct, 'Running spoilage %', 100),
  setupKg: orZero(b.setupKg, 'Setup threading Kg', 1000),
  wetGlueGsm: orZero(b.wetGlueGsm, 'Wet glue g/m²', 200),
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
}

export interface FinishJob {
  /** Printing sheets (with their wastage, or the extra sheets) */
  sheets: number;
  paper: PaperSize;
  cut: number;
  uncoated: boolean;
  /** Add the dead-load and setup Kg (false: more sheets of a job already set up) */
  withFixed: boolean;
  passes: FinishPass[];
  /** The stock item, or why there is none, in words */
  itemOf: (itemId: string) => { id: string; name: string } | string;
}

export interface FinishRow { side: InkSide; kind: FinishKind; option: string; standard: string; what: 'coat' | 'film' | 'glue'; itemId: string | null; itemName: string | null; kg: number; how: string }
export interface FinishLine { itemId: string; kind: FinishKind; quantity: number; for: string[]; specification: string }

const inWords = (n: number) => n.toLocaleString('en-IN');
const sqmWords = (n: number) => `${roundTo(n, 4)} m²`;

/** One material of a pass: its grams before the fixed Kg, and how, in words */
interface Use { standard: string; what: 'coat' | 'film' | 'glue'; itemId: string | null; grams: number; fixedKg: number; how: string; noItem: string }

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
    if (c.covers === 'outside_gloss') {
      if (pass.glossSqm === null) {
        notes.push(`${pass.option} (${pass.side}): no gloss plate was read from the ${pass.side} PDF, so ${c.name} covers the whole sheet`);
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
      noItem: `${c.name} has no stock item set (Master › Coating & Lamination)`,
    });
  }
  for (const f of pass.films) {
    out.push({
      standard: f.name, what: 'film', itemId: f.filmItemId, fixedKg: f.setupKg,
      grams: job.sheets * area * f.microns * f.density * (1 + f.spoilagePct / 100),
      how: `${sheets} × ${areaWords} × ${f.microns} µm × ${f.density} g/cm³ ÷ 1000${f.spoilagePct ? ` + ${f.spoilagePct}% spoilage` : ''}`,
      noItem: `${f.name} has no film item set (Master › Coating & Lamination)`,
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
  const asked = new Map<string, { kind: FinishKind; grams: number; fixedKg: number; for: string[]; how: string[] }>();
  for (const pass of job.passes) {
    if (!pass.coats.length && !pass.films.length) {
      notes.push(`${pass.option} (${pass.side}): no row of Master › Coating & Lamination is for it, so nothing is worked out for it`);
      continue;
    }
    for (const u of usesOf(job, pass, notes)) {
      const label = `${u.standard}${u.what === 'glue' ? ' glue' : ''} (${pass.option}, ${pass.side})`;
      const item = u.itemId ? job.itemOf(u.itemId) : u.noItem;
      const found = typeof item === 'string' ? null : item;
      rows.push({ side: pass.side, kind: pass.kind, option: pass.option, standard: u.standard, what: u.what, itemId: found?.id ?? null, itemName: found?.name ?? null, kg: kgOfGrams(u.grams), how: u.how });
      if (!found) { notes.push(item as string); continue; }
      const line = asked.get(found.id) ?? { kind: pass.kind, grams: 0, fixedKg: 0, for: [], how: [] };
      line.grams += u.grams;
      line.fixedKg = Math.max(line.fixedKg, u.fixedKg);
      line.for.push(label);
      line.how.push(`${label}: ${u.how} = ${kgOfGrams(u.grams)} Kg`);
      asked.set(found.id, line);
    }
  }
  const lines = [...asked].map(([itemId, l]) => {
    const fixed = job.withFixed ? l.fixedKg : 0;
    const quantity = roundTo(kgOfGrams(l.grams) + fixed, 3);
    const how = [...l.how, ...(fixed ? [`+ ${fixed} Kg ${l.kind === 'coating' ? 'dead-load (pan or duct)' : 'setup (threading)'}, once for the job`] : [])];
    return { itemId, kind: l.kind, quantity, for: l.for, specification: how.join('; ').slice(0, 500) };
  }).filter((l) => l.quantity > 0);
  return { rows, lines, notes: [...new Set(notes)] };
};

/** The gloss of a side's PDF: its largest plate (not a process colour) named varnish, UV or gloss, m² a sheet */
export const glossOf = (plates: { name: string; kind: string; inkedSqm: number }[]): number | null => {
  const found = plates.filter((p) => p.kind !== 'process' && p.inkedSqm > 0 && /varnish|\buv\b|gloss/i.test(p.name));
  return found.length ? Math.max(...found.map((p) => p.inkedSqm)) : null;
};
