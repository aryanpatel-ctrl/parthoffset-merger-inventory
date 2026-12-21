import { DomainError } from '../../../core/domain-error';
import type { PrintSide } from '../../../db/schema/sales';
import { isDate } from '../../../common/fields';
import { daysBetween } from '../../../common/local-dates';

/**
 * Order rules (domain: no database), as the current app's Order Received and SOB forms and services have them, with
 * the fixes agreed on 2026-10-30: batches always add up to the order's quantity; a cancelled order goes nowhere.
 */
/** The box styles a company starts with (Master › Process Options › Box style holds its own; owner 2026-11-21); the data move reads the current app's by them */
export const BOX_STYLES = ['RTI', 'Auto Lock Bottom', 'Crash Lock Bottom', 'Universal', 'Mailer Box', 'Other'] as const;
/** A label SOB's types a company starts with (Master › Process Options › Label type) */
export const LABEL_TYPES = ['Normal', 'Sticker'] as const;
export const PROCESS_SIDES = ['front', 'back', 'both'] as const;
export const BOARD_DIRECTIONS = ['along_length', 'along_width'] as const;
/** V01, V02 …: an SOB's revision as the screens name it; none before its first approval */
export const revisionLabel = (n: number) => (n > 0 ? `V${String(n).padStart(2, '0')}` : null);
export const ARTWORK_KINDS = ['new', 'repeat'] as const;
export const BATCH_MODES = ['auto', 'manual'] as const;

const MONTH_YEAR = /^(\d{1,2})\/(\d{4})$/;

/** A batch's manufacturing / expiry month: 'MM/YYYY' (as the current form) or a date; kept as the month's first day */
export const monthOf = (value: unknown, what: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const text = typeof value === 'string' ? value.trim() : '';
  const m = MONTH_YEAR.exec(text);
  if (m) {
    const month = Number(m[1]);
    if (month < 1 || month > 12) throw new DomainError(`${what}: ${text} is not a month (MM/YYYY)`, 422);
    return `${m[2]}-${String(month).padStart(2, '0')}-01`;
  }
  if (isDate(text)) return `${text.slice(0, 7)}-01`;
  throw new DomainError(`${what} is a month like 10/2026`, 422);
};

/** A rate per piece has at most 4 decimals, such as ₹0.185 (owner decision 2026-11-03) */
export const isRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && Math.abs(rate * 10000 - Math.round(rate * 10000)) < 1e-6;
/** The longest an order may take: its ETC (days to complete) is 1 to this many days */
export const MAX_ETC_DAYS = 365;
/** An order's own Comment: at most this many characters (TEAM's limit) */
export const MAX_ORDER_COMMENT = 1000;

/** The first day of the month `n` months before `today`: a batch made before it is too old */
export const monthStartBack = (today: string, n: number) => {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

const monthsBack = (today: string, n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

/**
 * The order and PO dates: never in the future; a new order is dated within `maxDaysBack` days and its PO at most
 * three months back (the current form's limits); an edit only refuses the future
 */
export const checkOrderDates = (orderDate: string, poDate: string | null, today: string, { creating, maxDaysBack, poMonthsBack = 3 }: { creating: boolean; maxDaysBack: number; poMonthsBack?: number }) => {
  if (orderDate > today) throw new DomainError(`The order date can't be in the future (${orderDate})`, 422);
  if (poDate && poDate > today) throw new DomainError(`The PO date can't be in the future (${poDate})`, 422);
  if (!creating) return;
  if (daysBetween(orderDate, today) > maxDaysBack) throw new DomainError(`The order date ${orderDate} is more than ${maxDaysBack} days back: a new order is dated within the last ${maxDaysBack} days`, 422);
  if (poDate && poDate < monthsBack(today, poMonthsBack)) throw new DomainError(`The PO date ${poDate} is more than ${poMonthsBack} months back`, 422);
  if (poDate && poDate > orderDate) throw new DomainError(`The PO date ${poDate} is after the order date ${orderDate}: the client's PO comes first`, 422);
};

export interface BatchInput { id?: string | null; name?: string; quantity?: number; mfgDate?: string | null; expDate?: string | null; duration?: string | null }
export interface Batch { id: string | null; name: string; quantity: number; mfgDate: string | null; expDate: string | null; duration: string | null }

/** A whole number of pieces, more than 0 */
export const piecesOf = (value: unknown, what: string): number => {
  if (!(typeof value === 'number' && Number.isInteger(value) && value > 0)) throw new DomainError(`${what} is a whole number of pieces, more than 0`, 422);
  if (value > 1_000_000_000) throw new DomainError(`${what} is too large (${value})`, 422);
  return value;
};

/** An order's batches, checked: each named once, its quantity in whole pieces, expiry not before manufacture */
export const checkBatches = (list: unknown): Batch[] => {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new DomainError('Batches are a list', 422);
  const seen = new Map<string, number>();
  return list.map((raw, i) => {
    const b = (raw ?? {}) as BatchInput;
    const at = `Batch ${i + 1}`;
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) throw new DomainError(`${at} needs its name`, 422);
    if (name.length > 40) throw new DomainError(`${at}: the name is at most 40 characters`, 422);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new DomainError(`${at}: batch ${name} is already batch ${seen.get(key)}`, 422);
    seen.set(key, i + 1);
    const quantity = piecesOf(b.quantity, `${at}'s quantity`);
    const mfgDate = monthOf(b.mfgDate, `${at}'s manufacturing month`);
    const expDate = monthOf(b.expDate, `${at}'s expiry month`);
    if (mfgDate && expDate && expDate < mfgDate) throw new DomainError(`${at}: it expires before it is made (${expDate.slice(0, 7)} before ${mfgDate.slice(0, 7)})`, 422);
    const duration = typeof b.duration === 'string' && b.duration.trim() ? b.duration.trim().slice(0, 40) : null;
    return { id: b.id ?? null, name, quantity, mfgDate, expDate, duration };
  });
};

/**
 * As TEAM's Order Received form: a batch's expiry month comes after its manufacturing month (the same month is refused
 * too). `kept`: the batches as the order had them; one whose months are unchanged is not checked again (an order taken
 * before, or a data move, may have the same month)
 */
export const assertExpiryAfterMfg = (batches: Batch[], kept: Pick<Batch, 'id' | 'mfgDate' | 'expDate'>[] = []) => {
  batches.forEach((b, i) => {
    if (!b.mfgDate || !b.expDate || b.expDate > b.mfgDate) return;
    const was = b.id ? kept.find((x) => x.id === b.id) : undefined;
    if (was && was.mfgDate === b.mfgDate && was.expDate === b.expDate) return;
    throw new DomainError(`Batch ${i + 1} (${b.name}): Exp Date must be after Mfg Date (${b.expDate.slice(0, 7)} is not after ${b.mfgDate.slice(0, 7)})`, 422);
  });
};

/**
 * The order's quantity: with batches, their sum (a quantity sent with them must be that sum); without, the quantity
 * given
 */
export const quantityOf = (quantity: unknown, batches: Batch[]): number => {
  if (!batches.length) return piecesOf(quantity, 'The quantity');
  const sum = batches.reduce((t, b) => t + b.quantity, 0);
  if (quantity !== undefined && quantity !== null && quantity !== sum) throw new DomainError(`The batches add up to ${sum}, not the ${quantity} given: the order's quantity is its batches' sum`, 422);
  return sum;
};

export interface PrintSideInput {
  colors?: Partial<PrintSide['colors']>;
  pantoneInkIds?: string[];
  coatingIds?: string[];
  laminationIds?: string[];
  foils?: boolean;
  foilsDetails?: string[];
  spotUv?: boolean;
  pages?: string | null;
}

const ids = (value: unknown, what: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw new DomainError(`${what} is a list of ids`, 422);
  return [...new Set(value as string[])];
};

/**
 * One side's printing, checked: a Pantone colour names its inks; foils name what is foiled (as the current SOB form);
 * pages are 3–15 letters or digits
 */
export const printSideOf = (input: PrintSideInput | undefined, side: string): PrintSide => {
  const i = input ?? {};
  const c = i.colors ?? {};
  const colors = { c: c.c === true, m: c.m === true, y: c.y === true, k: c.k === true, pantone: c.pantone === true };
  const pantoneInkIds = ids(i.pantoneInkIds, `The ${side} Pantone inks`);
  if (colors.pantone && !pantoneInkIds.length) throw new DomainError(`The ${side} side prints Pantone: name its Pantone inks`, 422);
  if (!colors.pantone && pantoneInkIds.length) throw new DomainError(`The ${side} side has Pantone inks but no Pantone colour`, 422);
  const foilsDetails = Array.isArray(i.foilsDetails) ? i.foilsDetails.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim()) : [];
  if (i.foils === true && !foilsDetails.length) throw new DomainError(`The ${side} side has foils: say what is foiled`, 422);
  const pages = typeof i.pages === 'string' && i.pages.trim() ? i.pages.trim() : null;
  // Letters or digits, up to 15 (the current app's rule: "8" and "16" are pages too)
  if (pages && !/^[a-zA-Z0-9]{1,15}$/.test(pages)) throw new DomainError(`The ${side} pages are up to 15 letters or digits ("${pages}")`, 422);
  return {
    colors, pantoneInkIds, coatingIds: ids(i.coatingIds, `The ${side} coatings`), laminationIds: ids(i.laminationIds, `The ${side} laminations`),
    foils: i.foils === true, foilsDetails: i.foils === true ? foilsDetails : [], spotUv: i.spotUv === true, pages,
  };
};

export const emptySide = (): PrintSide => printSideOf(undefined, 'front');

/** Does a side print anything at all */
export const prints = (s: PrintSide) => Object.values(s.colors).some(Boolean);
