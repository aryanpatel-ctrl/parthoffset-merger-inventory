import { DomainError } from '../../../core/domain-error';
import { MIN_REASON } from '../../../core/documents/lifecycle';
import { DEFAULT_TIME_ZONE, localToday } from '../../../common/local-dates';

/**
 * Holds on an Order or a Customer PO (report 2026-12-01 item 17; ERPNext: Sales Order Hold), domain: no database. A held
 * Order takes no new Job Sheet, MR or dispatch; the refusal names the hold, its reason and since when.
 */
export interface Held { number: string | null; heldAt: Date | string | null; holdReason: string | null; heldWithCpo?: boolean; timeZone?: string | null }

/** The day it was held, in the company's time zone (a hold made just after midnight there is that day, not UTC's) */
const day = (at: Date | string, timeZone?: string | null) => localToday(timeZone || DEFAULT_TIME_ZONE, new Date(at));

/** The refusal for doing `what` (e.g. "make a Job Sheet") while the Order is held */
export const holdRefusal = (o: Held, what: string, cpoNumber?: string | null): DomainError => new DomainError(
  `${o.number ?? 'This order'} is on hold since ${day(o.heldAt as Date | string, o.timeZone)}${o.heldWithCpo && cpoNumber ? ` (with Customer PO ${cpoNumber})` : ''}: ${o.holdReason}. Resume it to ${what}`, 409);

/** A hold's reason: at least MIN_REASON characters, at most 500 */
export const holdReasonOf = (reason: unknown, what: string): string => {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < MIN_REASON) throw new DomainError(`Say why ${what} is put on hold (at least ${MIN_REASON} characters)`, 422);
  if (why.length > 500) throw new DomainError('The hold reason is at most 500 characters', 422);
  return why;
};

/**
 * What a Customer PO's status should be from its live Orders (roll-up, as ERPNext's Sales Order: To Deliver until every
 * Order is done, then Completed; how far it got is per_delivered, not a status). None live keeps it as it is
 */
export const cpoStatusOf = (orders: { status: string }[]): 'accepted' | 'completed' | null => {
  const live = orders.filter((o) => o.status !== 'cancelled');
  if (!live.length) return null;
  return live.every((o) => o.status === 'closed') ? 'completed' : 'accepted';
};

/** The Customer PO statuses its roll-up moves between (received, closed and cancelled it never touches) */
export const ROLLED_UP = ['accepted', 'completed'];

/** % of `part` in `whole` as ERPNext's per_* (status_updater): at most 100, 3 decimals */
export const percentOf = (part: number, whole: number): number => (whole > 0 ? Math.min(100, Math.round((100000 * part) / whole) / 1000) : 0);

/**
 * The words on screen, as ERPNext's Sales Order (owner 2026-12-01: the same as ERPNext): Draft, To Deliver, Completed,
 * On Hold, Closed, Cancelled. Our lifecycle codes stay (history); the word is worked out from them and the hold
 */
export type SalesWord = 'Draft' | 'To Deliver' | 'Completed' | 'On Hold' | 'Closed' | 'Cancelled';
export const cpoStatusWord = (status: string, heldAt: Date | string | null | undefined): SalesWord => {
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'closed') return 'Closed';
  if (status === 'completed') return 'Completed';
  if (heldAt) return 'On Hold';
  return status === 'received' ? 'Draft' : 'To Deliver';
};
/**
 * An Order's word, the same idea: Draft until its SOB is made (pending), To Deliver, Completed once fully delivered,
 * Closed when closed short (closed with less delivered), On Hold, Cancelled
 */
export const orderStatusWord = (status: string, perDelivered: number, heldAt: Date | string | null | undefined): SalesWord => {
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'closed') return perDelivered >= 100 ? 'Completed' : 'Closed';
  if (heldAt) return 'On Hold';
  return status === 'pending' ? 'Draft' : 'To Deliver';
};
