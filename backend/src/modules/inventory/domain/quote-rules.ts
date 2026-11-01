import { DomainError } from '../../../core/domain-error';
import { assertGstRate } from '../../../core/tax/gst-rates';
import { landedLines } from './landed-cost';
import { roundTo } from '../../../common/numbers';
import { endOfLocalDay } from '../../../common/local-dates';

/**
 * Supplier quotes (domain: no database), as the current app's quotation link and comparison have them: one link per
 * invited supplier, working until the quote deadline plus the company's grace days (the page read-only after the
 * deadline); the supplier answers every RFQ line, quoting it or marking it not available; quotes compared on what the
 * goods cost delivered (landed: taxable + share of the charges + GST that can't be claimed back).
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A quote from the link stays valid at most this many days (the current app: one year) */
export const MAX_LINK_VALIDITY_DAYS = 365;
const MAX_AMOUNT = 1e9;

/** 'YYYY-MM-DD' plus `days` */
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Where a supplier's quote page is (the mailer puts the site's address in front) */
export const quoteLinkPathOf = (tenantCode: string, rawToken: string): string => `/public/supplier-quote/${encodeURIComponent(tenantCode)}/${rawToken}`;

/** A quote link works until the end of the day (the company's time zone) `graceDays` after the quote deadline */
export const linkExpiry = (quoteDeadline: string, graceDays: number, timeZone: string): Date => endOfLocalDay(addDays(quoteDeadline, graceDays), timeZone);

/**
 * A link opens the page only while it is live (not withdrawn, replaced or past its expiry), its RFQ waits for quotes
 * (not a draft, in quotation review, closed or cancelled) and its supplier is still asked. Every other case gets the
 * same answer as a wrong link: nothing says which it was
 */
export const linkUsable = (link: { revokedAt: Date | null; expiresAt: Date }, rfqStatus: string, supplierStatus: string | null, now: Date): boolean =>
  !link.revokedAt && link.expiresAt.getTime() > now.getTime() && rfqStatus === 'sent' && supplierStatus === 'invited';

/**
 * A link the RFQ's close stopped (sent for PO) still opens the supplier's page, read-only, until its expiry, while the
 * supplier is still asked and has a quote on it: only to ask for that quote to stay valid longer (owner decision
 * 2026-10-31; the current app's quote page lets a supplier extend its quote once the RFQ is closed). Never once the RFQ
 * is cancelled, nor a link withdrawn or replaced
 */
export const linkOpensClosed = (link: { revokedReason: string | null; expiresAt: Date }, rfqStatus: string, supplierStatus: string | null, hasQuote: boolean, now: Date): boolean =>
  rfqStatus === 'closed' && link.revokedReason === 'closed' && link.expiresAt.getTime() > now.getTime() && supplierStatus === 'invited' && hasQuote;

export interface ExtensionAsk { validUntil?: unknown; reason?: unknown; contactName?: unknown }

/**
 * A request to extend a quote's validity, as the current app checks its "Extend validity": a real date, today or
 * later, after the quote's validity, at most a year ahead; with why (5 to 500 characters)
 */
export const checkExtensionAsk = (input: ExtensionAsk, current: string, today: string) => {
  const contactName = optionalText(input.contactName, 'Your name', 100);
  const until = checkNewValidity(input.validUntil, current, today);
  const reason = optionalText(input.reason, 'The reason', 500);
  if (!reason || reason.length < 5) throw new DomainError('Please give a short reason (at least 5 characters)', 422);
  return { validUntil: until, reason, contactName };
};

/** A quote's new validity date: a real date, today or later, after its current validity, at most a year from today */
export const checkNewValidity = (value: unknown, current: string, today: string): string => {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw new DomainError('Give the new validity date (like 2026-11-30)', 422);
  if (v < today) throw new DomainError('The new validity date must be today or later.', 422);
  if (v <= current) throw new DomainError(`The new date must be after the current validity (${current}).`, 422);
  if (v > addDays(today, MAX_LINK_VALIDITY_DAYS)) throw new DomainError('A quotation can be extended by at most one year.', 422);
  return v;
};

/** open: the supplier may quote or decline; deadline_passed: the page is read-only (the deadline day itself is open) */
export const pageState = (quoteDeadline: string, today: string): 'open' | 'deadline_passed' => (today > quoteDeadline ? 'deadline_passed' : 'open');

const optionalText = (value: unknown, what: string, max: number): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new DomainError(`${what} must be text`, 422);
  const t = value.trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};

const amountOf = (value: unknown, what: string): number => {
  if (value === undefined || value === null || value === '') return 0;
  if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_AMOUNT)) throw new DomainError(`${what} must be 0 or more`, 422);
  return value;
};

export interface LinkQuoteLine { rfqLineId?: unknown; available?: unknown; quantity?: unknown; rate?: unknown; gstPercent?: unknown; discountPercent?: unknown; deliveryDays?: unknown }
export interface LinkQuoteInput {
  contactName?: unknown;
  validUntil?: unknown;
  lines?: LinkQuoteLine[];
  discountPercent?: unknown;
  freightCharges?: unknown;
  packingCharges?: unknown;
  otherCharges?: unknown;
}

/**
 * The quote a supplier sends on its page, checked as the current app's page checks it: every RFQ line answered once
 * (quoted, or marked not available), at least one quoted; a quoted line has its quantity (in the unit the RFQ asks
 * in), a rate above 0, its GST % and delivery days; valid from today up to a year. The RFQ's own rules (not more than
 * asked, GST 0% for a supplier that may not charge it, the RFQ's payment terms) are the RFQ's, checked when recorded.
 * Anything else sent (payment terms, another unit) is not taken
 */
export const checkLinkQuote = (input: LinkQuoteInput, rfqLineIds: string[], today: string) => {
  const contactName = optionalText(input.contactName, 'Your name', 100);
  const validUntil = typeof input.validUntil === 'string' ? input.validUntil.trim() : '';
  if (!DATE.test(validUntil) || Number.isNaN(Date.parse(`${validUntil}T00:00:00Z`))) throw new DomainError('Give the date your quote is valid until (like 2026-11-30)', 422);
  if (validUntil < today || validUntil > addDays(today, MAX_LINK_VALIDITY_DAYS)) throw new DomainError('Your quote must be valid from today up to one year ahead', 422);
  if (!Array.isArray(input.lines) || !input.lines.length) throw new DomainError('Answer every line: quote it, or mark it not available', 422);
  const answered = new Set<string>();
  const lines = [];
  for (const [i, l] of input.lines.entries()) {
    const at = `Line ${i + 1}`;
    const id = typeof l?.rfqLineId === 'string' ? l.rfqLineId : '';
    if (!rfqLineIds.includes(id)) throw new DomainError(`${at} is not on this RFQ: reload the page`, 422);
    if (answered.has(id)) throw new DomainError(`${at} answers a line twice: reload the page`, 422);
    answered.add(id);
    if (l.available !== undefined && typeof l.available !== 'boolean') throw new DomainError(`${at}: available is true or false`, 422);
    if (l.available === false) continue;
    if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && l.quantity > 0)) throw new DomainError(`${at}: give the quantity you offer (more than 0)`, 422);
    if (!(typeof l.rate === 'number' && Number.isFinite(l.rate) && l.rate > 0 && l.rate <= MAX_AMOUNT)) throw new DomainError(`${at}: give your rate (more than 0)`, 422);
    if (!(typeof l.gstPercent === 'number' && l.gstPercent >= 0 && l.gstPercent <= 100)) throw new DomainError(`${at}: give the GST % (0 to 100)`, 422);
    assertGstRate(l.gstPercent, at);
    if (!(Number.isInteger(l.deliveryDays) && (l.deliveryDays as number) >= 0 && (l.deliveryDays as number) <= 365)) throw new DomainError(`${at}: give the delivery days (0 to 365)`, 422);
    if (l.discountPercent !== undefined && !(typeof l.discountPercent === 'number' && l.discountPercent >= 0 && l.discountPercent <= 100)) throw new DomainError(`${at}: the discount % is 0 to 100`, 422);
    lines.push({ rfqLineId: id, quantity: l.quantity, rate: l.rate, gstPercent: l.gstPercent, deliveryDays: l.deliveryDays as number, ...(l.discountPercent !== undefined ? { discountPercent: l.discountPercent as number } : {}) });
  }
  if (answered.size !== rfqLineIds.length) throw new DomainError('Answer every line: quote it, or mark it not available', 422);
  if (!lines.length) throw new DomainError('Every line is marked not available: decline the RFQ instead', 422);
  if (input.discountPercent !== undefined && !(typeof input.discountPercent === 'number' && input.discountPercent >= 0 && input.discountPercent <= 100)) throw new DomainError('The discount % is 0 to 100', 422);
  return {
    contactName, validUntil, lines,
    discountPercent: (input.discountPercent as number | undefined) ?? 0,
    freightCharges: amountOf(input.freightCharges, 'Freight'),
    packingCharges: amountOf(input.packingCharges, 'Packing'),
    otherCharges: amountOf(input.otherCharges, 'Other charges'),
  };
};

/** A supplier's decline on its page: why, in a few words (5 to 500 characters, as the current app) */
export const checkLinkDecline = (input: { reason?: unknown; contactName?: unknown }) => {
  const reason = optionalText(input.reason, 'The reason', 500);
  if (!reason || reason.length < 5) throw new DomainError('Please give a short reason (at least 5 characters)', 422);
  return { reason, contactName: optionalText(input.contactName, 'Your name', 100) };
};

/**
 * A quote's landed value, line by line: its taxable value + its share of the quote's charges (by taxable value) + its
 * GST when it can't be claimed back; the quote's is their sum
 */
export const quoteLanded = (lines: { quantity: number; taxable: number; gst: number }[], charges: number, gstCreditable: boolean) => {
  const landed = landedLines(lines, { charges, gstCreditable });
  return { lines: landed.map((l) => l.total), total: roundTo(landed.reduce((t, l) => t + l.total, 0), 2) };
};

/** Cheapest landed per stock unit first (then taxable per stock unit, then the supplier's name); the lowest landed marked */
export const rankOffers = <T extends { supplierName: string; landedPerStockUnit: number; taxablePerStockUnit: number }>(offers: T[]): (T & { lowest: boolean })[] => {
  const lowest = offers.length ? Math.min(...offers.map((o) => o.landedPerStockUnit)) : null;
  return [...offers]
    .sort((x, y) => x.landedPerStockUnit - y.landedPerStockUnit || x.taxablePerStockUnit - y.taxablePerStockUnit || x.supplierName.localeCompare(y.supplierName))
    .map((o) => ({ ...o, lowest: o.landedPerStockUnit === lowest }));
};

/** Complete: the quote prices every RFQ line for all it asks (stock units); one for less only costs less because it covers less */
export const isComplete = (asked: { rfqLineId: string; quantity: number }[], quoted: Map<string, number>): boolean =>
  asked.every((a) => roundTo((quoted.get(a.rfqLineId) ?? 0) - a.quantity, 3) >= 0);

/**
 * Lowest: the cheapest landed among the complete quotes, once at least two quotes are in (as the current app: with one
 * quote there is nothing to compare)
 */
export const lowestQuotes = (quotes: { quoteId: string; landedAmount: number; complete: boolean }[]): Set<string> => {
  const candidates = quotes.length >= 2 ? quotes.filter((q) => q.complete) : [];
  if (!candidates.length) return new Set();
  const best = Math.min(...candidates.map((q) => q.landedAmount));
  return new Set(candidates.filter((q) => Math.abs(q.landedAmount - best) < 0.005).map((q) => q.quoteId));
};
