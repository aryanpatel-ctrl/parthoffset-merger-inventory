import { MIN_REASON } from '../../../core/documents/lifecycle';
import { DomainError } from '../../../core/domain-error';

/**
 * Production rules (domain: no database), as the current app's Job Sheet form and Job Card service have them, with
 * the owner's decisions of 2026-10-30:
 *  - Job Sheet Quantity (printing sheets) = the most any position needs, ceil(its production ÷ its UPS), a position
 *    being a row or each batch of a row in batches (owner decision 2026-10-30: the current form's ceil(Σ production ÷
 *    Σ UPS) under-plans a sheet whose artworks need different counts: 10000 at 4 UPS with 6000 at 1 UPS needs 6000
 *    sheets, not 3200)
 *  - paper sheets = ceil((job sheet quantity + wastage) ÷ paper cut), everywhere (the Job Card's formula; the Job
 *    Sheet service's ceil(quantity ÷ cut) + wastage is not used)
 *  - pending = the order's (or batch's) quantity less, on every other sheet not cancelled, the larger of what was
 *    produced and what is planned, and less what was closed by hand ("Set to 0"); production at most pending +
 *    production.max_over_order (the form's + 5000, now checked by the server too); nothing pending: nothing more to plan
 *  - Set to 0 (the current app's Pending Qty report): what is left of an order or batch, signed, is closed with a
 *    reason of at least 5 characters, on its latest Job Sheet; a shortfall is closed short, an excess written off
 */
export const DEFAULT_MAX_OVER_ORDER = 5000;
const MAX_PIECES = 1_000_000_000;

/** A whole number more than 0 (UPS, production, paper cut) */
export const positiveWhole = (value: unknown, what: string, max = MAX_PIECES): number => {
  if (!(typeof value === 'number' && Number.isInteger(value) && value > 0)) throw new DomainError(`${what} is a whole number, more than 0`, 422);
  if (value > max) throw new DomainError(`${what} is at most ${max}`, 422);
  return value;
};

/** A whole number of 0 or more (wastage) */
export const wholeOrZero = (value: unknown, what: string, max = MAX_PIECES): number => {
  if (!(typeof value === 'number' && Number.isInteger(value) && value >= 0)) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  if (value > max) throw new DomainError(`${what} is at most ${max}`, 422);
  return value;
};

/** Printing sheets for these positions (a row, or each batch of a row in batches): the most any one needs; 0 when empty */
export const sheetQuantityOf = (positions: { ups: number; productionQty: number }[]): number =>
  positions.reduce((most, p) => (p.ups > 0 && p.productionQty > 0 ? Math.max(most, Math.ceil(p.productionQty / p.ups)) : most), 0);

type Position = { ups: number; productionQty: number };
/** Where a sheet's rows are printed: each batch of a row in batches, else the row itself */
export const positionsOf = (rows: (Position & { batches: Position[] })[]): Position[] => rows.flatMap((r): Position[] => (r.batches.length ? r.batches : [r]));

/** Paper sheets to buy: ceil((printing sheets + wastage) ÷ paper cut) */
export const paperSheetsOf = (f: { sheetQuantity: number; wastage: number; paperCut: number }): number => {
  if (!(f.paperCut > 0)) throw new DomainError('The paper cut is a whole number, more than 0', 422);
  return Math.ceil((f.sheetQuantity + f.wastage) / f.paperCut);
};

/** `lostQty`: pieces its closed job never gave the order (lost-pieces-views.ts): planned again on the next sheet */
type Planned = { productionQty: number; completedQty: number; lostQty?: number };
/** What a sheet counts of an order (or batch): the larger of what it produced and what it plans, less what was lost of it */
export const producedOf = (planned: Planned[]): number => planned.reduce((t, p) => t + Math.max(0, Math.max(p.completedQty, p.productionQty) - (p.lostQty ?? 0)), 0);

/**
 * What is left of an order (or one batch), signed: its quantity less what the active sheets count and what was closed
 * by hand (below 0: more was planned than ordered)
 */
export const remainingOf = (quantity: number, planned: Planned[], closed = 0): number => quantity - closed - producedOf(planned);

/** What of an order (or one batch) is still to plan: its quantity less, per other active sheet, max(completed, production), less what was closed by hand */
export const pendingOf = (quantity: number, elsewhere: Planned[], closed = 0): number => Math.max(0, remainingOf(quantity, elsewhere, closed));

/**
 * A production quantity checked against what is pending: more than 0, something pending, at most pending + maxOver
 * (`closed`: the order or batch had its pending closed by hand)
 */
export const checkProduction = (value: unknown, pending: number, maxOver: number, what: string, closed = false): number => {
  const qty = positiveWhole(value, `${what}: the production quantity`);
  if (pending <= 0 && closed) throw new DomainError(`${what}: nothing is pending (planned on other Job Sheets, the rest closed by hand)`, 409);
  if (pending <= 0) throw new DomainError(`${what}: nothing is pending (all of it is planned on other Job Sheets)`, 409);
  if (qty > pending + maxOver) throw new DomainError(`${what}: at most ${pending + maxOver} (${pending} pending + ${maxOver})`, 422);
  return qty;
};

/**
 * After an order's quantity changes, a planned quantity follows only where it was not planned by hand: still equal
 * to the old order (or batch) quantity
 */
export const followedProduction = (productionQty: number, from: number | null, to: number): number => (from !== null && productionQty === from ? to : productionQty);

export const PROCESS_COLOURS = { c: 'Cyan', m: 'Magenta', y: 'Yellow', k: 'Black' } as const;
export type ProcessColour = keyof typeof PROCESS_COLOURS;
/** The coverage of each colour assumed for a printed side with no PDF read, % (production.ink_coverage_unread) */
export const INK_COVERAGE_UNREAD_PCT = 25;

/**
 * The ink lines for a side with no PDF read: `kg` (estimated from its sheets, see InkCalculatorService.estimate) per
 * process colour printed (its ink from the production.process_inks setting; a colour with none set is skipped, and
 * said) and per Pantone ink; the same ink twice is one line with both quantities
 */
export const inkLinesOf = (colours: { c: boolean; m: boolean; y: boolean; k: boolean; pantoneInkIds: string[] }, processInks: Partial<Record<ProcessColour, string | null>>, kg: number) => {
  const lines: { itemId: string; quantity: number; for: string[] }[] = [];
  const skipped: string[] = [];
  const add = (itemId: string, label: string) => {
    const same = lines.find((l) => l.itemId === itemId);
    if (same) { same.quantity = Math.round((same.quantity + kg) * 1000) / 1000; same.for.push(label); } else lines.push({ itemId, quantity: kg, for: [label] });
  };
  for (const key of Object.keys(PROCESS_COLOURS) as ProcessColour[]) {
    if (!colours[key]) continue;
    const label = `${PROCESS_COLOURS[key]} (${key.toUpperCase()})`;
    const itemId = processInks[key];
    if (itemId) add(itemId, label); else skipped.push(`${label}: no ink is set for it (Settings, Process Inks)`);
  }
  for (const id of colours.pantoneInkIds) add(id, 'Pantone');
  return { lines, skipped };
};

/** The reason a pending quantity is closed by hand: at least 5 characters (as every reason), at most 500 */
export const closeReasonOf = (value: unknown): string => {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < MIN_REASON) throw new DomainError(`Why is the pending quantity set to 0? The reason needs at least ${MIN_REASON} characters`, 422);
  if (reason.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
  return reason;
};

/**
 * What a Set to 0 closes: what is left (never nothing); `expected`, the pending the person saw, must still be it
 * (someone may have planned or closed it meanwhile)
 */
export const closingOf = (remaining: number, what: string, expected?: unknown): number => {
  if (remaining === 0) throw new DomainError(`Nothing is pending on ${what}: it is already 0`, 409);
  if (expected !== undefined && expected !== null && Number(expected) !== remaining) {
    throw new DomainError(`The pending quantity of ${what} is now ${remaining} (not ${String(expected)}): look at it again before setting it to 0`, 409);
  }
  return remaining;
};
