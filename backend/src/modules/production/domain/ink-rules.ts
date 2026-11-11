import { roundTo } from '../../../common/numbers';
import type { InkPlate, PlateKind } from '../../../db/schema/production';
import { PROCESS_COLOURS, ProcessColour } from './production-rules';

/**
 * The ink a job needs, from the plates of its PDF (owner 2026-11-04; 1 Kg a colour stays for a side with no PDF read).
 * A PDF holds no weight: what a plate prints is measured from the file as an area a sheet, and
 *   Kg = printing sheets × inked m² a sheet × g/m² ÷ 1000
 * where g/m² is the ink laid on one m² printed solid, by the paper (coated or uncoated). The inked m² is the file's own
 * (coverage of its page × its page), not coverage × the sheet size: a designer's page is rarely the paper's size. Rules
 * only, no database.
 */
export const INK_SIDES = ['front', 'back'] as const;
export type InkSide = (typeof INK_SIDES)[number];
export type { InkPlate, PlateKind };

/** What the plant's jobs lay down (setting production.ink_rates): g/m² by paper, the press's least Pantone in the duct */
export interface InkRates {
  coatedGsm: number;
  uncoatedGsm: number;
  /** The paper qualities that are uncoated; any other counts as coated */
  uncoatedQualities: string[];
  /** The least Kg of a Pantone asked for a job: what the duct needs to run (0: none) */
  spotMinimumKg: number;
}

/** The owner's source: 1.2 g/m² coated, 2.2 g/m² uncoated, until the plant's own usage says otherwise */
export const DEFAULT_INK_RATES: InkRates = { coatedGsm: 1.2, uncoatedGsm: 2.2, uncoatedQualities: ['Maplitho'], spotMinimumKg: 0 };

/** Below this a plate is printers' marks, not a colour of the job: registration marks print on every plate */
export const PRINTED_FROM_PCT = 0.05;

/** A cutting or finishing shape kept as a plate carries no ink, and says so */
const technicalNote = (p: InkPlate, side: InkSide) => `${p.name} (${side}) is left out: it reads as a cutting or finishing shape, not an ink`;

const PANTONE = /^(?:pantone|pms|p)[\s.-]+(.+)$/i;
/** Plates that carry no ink: cutting and finishing shapes designers keep as a spot colour */
const NOT_INK = /die|cut|crease|varnish|foil|emboss|deboss|guide|bleed|slug|trim|fold|perf|\buv\b|\bmarks?\b/i;

/** The ink master's name of a Pantone plate: PANTONE 289 C, PMS 289 CVC and P 289 C are all "P 289 C"; null for any other */
export const pantoneNameOf = (plate: string): string | null => {
  const m = PANTONE.exec(plate.trim());
  if (!m) return null;
  const rest = m[1].trim().replace(/\s+/g, ' ');
  if (/\s(cvc|cv|cp|c)$/i.test(rest)) return `P ${rest.replace(/\s\S+$/, '')} C`;
  if (/\s(uvc|uv|up|u)$/i.test(rest)) return `P ${rest.replace(/\s\S+$/, '')} U`;
  return `P ${rest} C`;
};

/** A plate as measured: process, Pantone or other spot ink, or not ink at all */
export const plateOf = (name: string, coveragePct: number, pageAreaSqm: number): InkPlate => {
  const colour = (Object.keys(PROCESS_COLOURS) as ProcessColour[]).find((k) => PROCESS_COLOURS[k] === name) ?? null;
  const kind: PlateKind = colour ? 'process' : !pantoneNameOf(name) && NOT_INK.test(name) ? 'technical' : 'spot';
  return { name, kind, colour, coveragePct: roundTo(coveragePct, 2), inkedSqm: roundTo((pageAreaSqm * coveragePct) / 100, 5) };
};

/** C, M, Y, K, then the others by name */
export const inPrintOrder = (plates: InkPlate[]): InkPlate[] => {
  const order = Object.values(PROCESS_COLOURS) as string[];
  const rank = (p: InkPlate) => (p.colour ? order.indexOf(p.name) : order.length);
  return [...plates].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
};

export const isUncoated = (quality: string | null | undefined, rates: InkRates) =>
  !!quality && rates.uncoatedQualities.some((q) => q.trim().toLowerCase() === quality.trim().toLowerCase());

export const gsmOfPaper = (quality: string | null | undefined, rates: InkRates) => (isUncoated(quality, rates) ? rates.uncoatedGsm : rates.coatedGsm);

/** Grams to Kg, up to the whole gram: the MR keeps 3 decimals and is never below what the job needs */
export const kgOfGrams = (grams: number) => Math.ceil(roundTo(grams, 6)) / 1000;

export interface InkRow { side: InkSide; plate: string; kind: PlateKind; coveragePct: number; inkedSqm: number; kg: number; itemId: string | null; itemName: string | null }
export interface InkLine { itemId: string; quantity: number; for: string[]; specification: string }

export interface InkJob {
  /** Printing sheets with their wastage */
  sheets: number;
  gsm: number;
  spotMinimumKg: number;
  sides: { side: InkSide; plates: InkPlate[] }[];
  /** The ink item of a plate, or why there is none, in words */
  inkOf: (plate: InkPlate) => { id: string; name: string } | string;
}

/**
 * What a job's plates ask: a row per printed plate on each side, and a line per ink (the same ink on both sides is one
 * line). A plate with no ink item stays a row and is said; a plate that is no ink is left out and said
 */
export const inkOfPlates = (job: InkJob): { rows: InkRow[]; lines: InkLine[]; skipped: string[] } => {
  const rows: InkRow[] = [];
  const skipped: string[] = [];
  const asked = new Map<string, { grams: number; spot: boolean; for: string[]; how: string[] }>();
  const both = job.sides.length > 1;
  for (const { side, plates } of job.sides) {
    for (const p of plates) {
      if (p.kind === 'technical') {
        if (p.coveragePct > 0) skipped.push(technicalNote(p, side));
        continue;
      }
      if (p.coveragePct < PRINTED_FROM_PCT) continue;
      const grams = job.sheets * p.inkedSqm * job.gsm;
      const ink = job.inkOf(p);
      const found = typeof ink === 'string' ? null : ink;
      rows.push({ side, plate: p.name, kind: p.kind, coveragePct: p.coveragePct, inkedSqm: p.inkedSqm, kg: kgOfGrams(grams), itemId: found?.id ?? null, itemName: found?.name ?? null });
      if (!found) { skipped.push(ink as string); continue; }
      const line = asked.get(found.id) ?? { grams: 0, spot: p.kind === 'spot', for: [], how: [] };
      line.grams += grams;
      line.for.push(both ? `${p.name} (${side})` : p.name);
      line.how.push(`${both ? `${side}: ` : ''}${job.sheets.toLocaleString('en-IN')} sheets × ${p.inkedSqm} m² × ${job.gsm} g/m²`);
      asked.set(found.id, line);
    }
  }
  const lines = [...asked].map(([itemId, l]) => {
    const kg = kgOfGrams(l.grams);
    const floor = l.spot ? job.spotMinimumKg : 0;
    return { itemId, quantity: Math.max(kg, floor), for: l.for, specification: [...l.how, ...(floor > kg ? [`press minimum ${floor} Kg`] : [])].join('; ').slice(0, 500) };
  });
  return { rows, lines, skipped };
};

/** A side's plates that need a person's eye: a shape left out, or a colour so thin it counts as printers' marks (an empty plate says nothing) */
export const plateWarnings = (side: InkSide, plates: InkPlate[]): string[] => plates.flatMap((p) => {
  if (p.kind === 'technical') return p.coveragePct > 0 ? [technicalNote(p, side)] : [];
  if (p.coveragePct > 0 && p.coveragePct < PRINTED_FROM_PCT) return [`${p.name} (${side}) covers only ${p.coveragePct}%: it is left out as printers' marks. If it is a real colour, check the PDF`];
  return [];
});

/** Where a read side and what the Job Card prints there differ, in words: the plates are the file's, the colours the SOB's */
export const platesAgainstCard = (side: InkSide, plates: InkPlate[], colours: Partial<Record<ProcessColour, boolean>>): string[] => {
  const out: string[] = [];
  for (const key of Object.keys(PROCESS_COLOURS) as ProcessColour[]) {
    const onFile = plates.some((p) => p.colour === key && p.coveragePct >= PRINTED_FROM_PCT);
    if (onFile && !colours[key]) out.push(`The ${side} PDF prints ${PROCESS_COLOURS[key]}, which the Job Card doesn't ask`);
    if (!onFile && colours[key]) out.push(`The Job Card prints ${PROCESS_COLOURS[key]} on the ${side}, which its PDF doesn't have`);
  }
  return out;
};

/** What one side of an SOB prints: its process colours and its Pantone inks */
export interface PrintedSide { colors?: { c?: boolean; m?: boolean; y?: boolean; k?: boolean } | null; pantoneInkIds?: string[] | null }

/**
 * The sides a sheet's SOBs print that have no PDF read: the Job Card would ask their inks at 1 Kg a colour (its
 * fallback for a side with no PDF, owner 2026-11-04), whatever the job's size. Each with what prints there, by SOB:
 * { side: 'back', printed: ['SOB-5: K'] }. A side nothing prints on needs no PDF
 */
export const unreadSides = (sobs: { number: string; front?: PrintedSide | null; back?: PrintedSide | null }[], read: Record<InkSide, boolean>) =>
  INK_SIDES.filter((side) => !read[side]).map((side) => ({
    side,
    printed: sobs.flatMap((s) => {
      const c = s[side]?.colors ?? {};
      const pantones = (s[side]?.pantoneInkIds ?? []).length;
      const names = [...(['c', 'm', 'y', 'k'] as const).filter((k) => c[k] === true).map((k) => k.toUpperCase()), ...(pantones ? [`${pantones} Pantone`] : [])];
      return names.length ? [`${s.number}: ${names.join(' ')}`] : [];
    }),
  })).filter((x) => x.printed.length > 0);

/** "the back has no PDF read (SOB-5: K)", for each side */
export const unreadWords = (unread: ReturnType<typeof unreadSides>) => unread.map((u) => `the ${u.side} has no PDF read (${u.printed.join(', ')})`).join('; ');
