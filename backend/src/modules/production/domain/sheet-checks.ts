import { DomainError } from '../../../core/domain-error';
import { positiveWhole } from './production-rules';

/**
 * What the Job Sheet checks against the facts it holds. They warn and never stop Complete: a person decides, and what
 * was said stays on record. The paper's size and the Cut are the only sheet facts the factory enters, so the printing
 * sheet is the paper divided by the Cut. How it was cut is not known, so a Cut over 1 compares areas, never a guessed layout.
 */
export interface SheetSize { widthIn: number; lengthIn: number }
export interface Separated { separatedWidthIn: number | null; separatedLengthIn: number | null; separatedSheetsPerParent: number | null }

/** A page read at 100 dots an inch can be a dot out */
const READ_TOLERANCE_IN = 0.02;
const MAX_SHEET_IN = 200;
const MAX_PER_PARENT = 100;

const longShort = (s: SheetSize) => [Math.max(s.widthIn, s.lengthIn), Math.min(s.widthIn, s.lengthIn)] as const;
const words = (s: SheetSize) => `${s.widthIn} × ${s.lengthIn}`;

/** Both ways round: a sheet may go through the press either way */
const fitsWithin = (inner: SheetSize, outer: SheetSize) => {
  const [il, is] = longShort(inner);
  const [ol, os] = longShort(outer);
  return il - READ_TOLERANCE_IN <= ol && is - READ_TOLERANCE_IN <= os;
};
const areaOf = (s: SheetSize) => s.widthIn * s.lengthIn;
/** What the Cut leaves of the paper, in words */
const sheetWords = (paper: SheetSize, cut: number) => (cut > 1 ? `one of ${cut} cut from the ${words(paper)} paper` : `the ${words(paper)} sheet`);

/** Below this share of the printing sheet a PDF page is likely one carton, not the imposed sheet */
const SMALL_PAGE_SHARE = 0.6;
/**
 * A PDF page far smaller than the printing sheet (owner 2026-12-12): likely one carton, not the imposed sheet with its
 * ups, so its ink would be asked for that page only. Said; nothing stops
 */
export const pageTooSmall = (side: string, page: SheetSize | null, paper: SheetSize | null, cut: number): string[] => {
  if (!page || !paper) return [];
  const allowed = areaOf(paper) / Math.max(1, cut);
  if (areaOf(page) >= allowed * SMALL_PAGE_SHARE) return [];
  return [`The ${side} PDF page is ${words(page)}, much smaller than ${sheetWords(paper, cut)}: is it one carton instead of the whole printing sheet? Its ink is worked out for that page only, so it would be far too little. Upload the imposed sheet PDF`];
};

/** A PDF page bigger than the sheet it prints on is said, for prepress to look at: nothing is cropped or ignored */
export const pageAgainstSheet = (side: string, page: SheetSize | null, paper: SheetSize | null, cut: number): string[] => {
  if (!page) return [`The ${side} PDF was read before page sizes were kept: upload it again to check its size`];
  if (!paper) return [`The ${side} PDF's size can't be checked: this paper has no width and length in its master`];
  const [l, s] = longShort(page);
  const allowed = areaOf(paper) / cut;
  if (fitsWithin(page, paper) && (l - READ_TOLERANCE_IN) * (s - READ_TOLERANCE_IN) <= allowed) return pageTooSmall(side, page, paper, cut);
  return [`The ${side} PDF page is ${words(page)}, bigger than ${sheetWords(paper, cut)}. Nothing is cropped: check it with prepress`];
};

const sizeOf = (value: unknown, what: string) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_SHEET_IN) throw new DomainError(`${what} is a size in inches, more than 0 and at most ${MAX_SHEET_IN}`, 422);
  return Math.round(n * 100) / 100;
};

/** A row's separated sheet: all three or none, since film can't be worked out from a part of it */
export const checkSeparated = (input: { separatedWidthIn?: unknown; separatedLengthIn?: unknown; separatedSheetsPerParent?: unknown }, what: string): Separated => {
  const given = [input.separatedWidthIn, input.separatedLengthIn, input.separatedSheetsPerParent].filter((v) => v !== undefined && v !== null && v !== '');
  if (!given.length) return { separatedWidthIn: null, separatedLengthIn: null, separatedSheetsPerParent: null };
  if (given.length < 3) throw new DomainError(`${what}: give the separated sheet's width, its length and how many one printed sheet gives, or leave all three empty`, 422);
  return {
    separatedWidthIn: sizeOf(input.separatedWidthIn, `${what}: the separated sheet's width`),
    separatedLengthIn: sizeOf(input.separatedLengthIn, `${what}: the separated sheet's length`),
    separatedSheetsPerParent: positiveWhole(Number(input.separatedSheetsPerParent), `${what}: the separated sheets from one printed sheet`, MAX_PER_PARENT),
  };
};

/** Stacks that can't come out of the printed sheet: one bigger than it, or more of them than its area holds */
export const separatedAgainstSheet = (label: string, s: Separated, paper: SheetSize | null, cut: number): string[] => {
  if (s.separatedWidthIn === null || s.separatedLengthIn === null || s.separatedSheetsPerParent === null || !paper) return [];
  const one = { widthIn: s.separatedWidthIn, lengthIn: s.separatedLengthIn };
  if (!fitsWithin(one, paper) || areaOf(one) > areaOf(paper) / cut) return [`${label}: its ${words(one)} separated sheet is bigger than ${sheetWords(paper, cut)}`];
  if (areaOf(one) * s.separatedSheetsPerParent > areaOf(paper) / cut) return [`${label}: ${s.separatedSheetsPerParent} separated sheets of ${words(one)} don't fit on ${sheetWords(paper, cut)}`];
  return [];
};

/** Only some rows laminated: those stacks are separated first, so their film needs the separated sheet */
export const unseparatedLamination = (rows: { orderNumber: string; laminated: boolean; separated: boolean }[]): string[] => {
  const laminated = rows.filter((r) => r.laminated);
  if (!laminated.length || laminated.length === rows.length) return [];
  return laminated.filter((r) => !r.separated).map((r) => `${r.orderNumber} is laminated and other products on this sheet are not: give its separated sheet size, or its film can't be worked out`);
};

/**
 * The sheet a job puts through its machines before cutting (audit 2026-12-13, the PDF: "a machine that can handle the
 * sheet size"): the paper itself at Cut 1; else its share of the paper's area, with the imposed PDF page as its size when
 * read (the sheet it prints on)
 */
export const printingSheetOf = (paper: SheetSize | null, cut: number, page: SheetSize | null): { size: SheetSize | null; area: number | null; words: string } | null => {
  if (!paper) return null;
  const c = Math.max(1, cut);
  if (c === 1) return { size: paper, area: areaOf(paper), words: `the ${words(paper)} sheet` };
  return { size: page && fitsWithin(page, paper) ? page : null, area: areaOf(paper) / c, words: sheetWords(paper, c) };
};

export interface MachineSheetSizes { name: string; minSheetLengthIn: unknown; minSheetWidthIn: unknown; maxSheetLengthIn: unknown; maxSheetWidthIn: unknown }

/** Why the sheet can't go on this machine (bigger than its largest, smaller than its smallest); null when it can, or nothing is known */
export const sheetAgainstMachine = (m: MachineSheetSizes, sheet: ReturnType<typeof printingSheetOf>): string | null => {
  if (!sheet) return null;
  const n = (v: unknown) => (v === null || v === undefined || v === '' || !(Number(v) > 0) ? null : Number(v));
  const [maxL, maxW, minL, minW] = [n(m.maxSheetLengthIn), n(m.maxSheetWidthIn), n(m.minSheetLengthIn), n(m.minSheetWidthIn)];
  if (maxL !== null || maxW !== null) {
    const max = { lengthIn: maxL ?? MAX_SHEET_IN, widthIn: maxW ?? MAX_SHEET_IN };
    const maxWords = `${maxW ?? '–'} × ${maxL ?? '–'}`;
    if (sheet.size ? !fitsWithin(sheet.size, max) : sheet.area !== null && maxL !== null && maxW !== null && sheet.area > areaOf(max) + READ_TOLERANCE_IN) {
      return `${sheet.words}${sheet.size && !sheet.words.includes(words(sheet.size)) ? ` (${words(sheet.size)})` : ''} is bigger than ${m.name}'s largest sheet (${maxWords} in)`;
    }
  }
  if (minL !== null || minW !== null) {
    const min = { lengthIn: minL ?? 0, widthIn: minW ?? 0 };
    const minWords = `${minW ?? '–'} × ${minL ?? '–'}`;
    const exact = sheet.area === (sheet.size ? areaOf(sheet.size) : -1) ? sheet.size : null;
    if (exact ? !fitsWithin(min, exact) : sheet.area !== null && minL !== null && minW !== null && sheet.area < areaOf(min) - READ_TOLERANCE_IN) {
      return `${sheet.words} is smaller than ${m.name}'s smallest sheet (${minWords} in)`;
    }
  }
  return null;
};
