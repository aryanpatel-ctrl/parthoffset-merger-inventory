import { DomainError } from '../../../core/domain-error';

/**
 * Products (domain): a client's printed product, with its GSM, size and agreed rate. A change of an agreed rate or
 * GSM (from one value to another) needs a reason from the current app's list and takes effect from today; the first
 * rate or GSM needs none. The order flow is told of each change (business event) and updates its own documents.
 */
export const RATE_CHANGE_REASONS: readonly string[] = ['Price Hike', 'GSM Change', 'Paper Change', 'Process Change', 'Other'];
export const GSM_CHANGE_REASONS: readonly string[] = ['Client Request', 'Other'];
/** Where a rate or GSM change was made: the product master, or an order document that agreed a new one */
export const CHANGE_SOURCES = ['product_master', 'order_received', 'sales_order_booking'] as const;
export type ChangeSource = (typeof CHANGE_SOURCES)[number];

/** GSM: a whole number from 1 to 999 (as the current app's product master) */
export const checkGsm = (value: unknown): number => {
  if (value === null || value === undefined || value === '') throw new DomainError('A product needs its GSM', 422);
  const gsm = Number(value);
  if (!Number.isInteger(gsm) || gsm < 1 || gsm > 999) throw new DomainError(`GSM is a whole number from 1 to 999 (${String(value)})`, 422);
  return gsm;
};

/** Rate: none, or 0 or more with at most 2 decimals (rupees and paise) */
export const checkRate = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0) throw new DomainError(`Rate must be a number of 0 or more (${String(value)})`, 422);
  // Up to 4 decimals: per-piece rates such as ₹0.185 (owner decision 2026-11-03)
  if (Math.abs(rate * 10000 - Math.round(rate * 10000)) > 1e-6) throw new DomainError(`Rate has at most 4 decimals (${String(value)})`, 422);
  return Math.round(rate * 10000) / 10000;
};

/**
 * A size as the current app keeps it: "L x B" or "L x B x H" (boxes and catch covers), each measure a number above 0.
 * Returned in one spelling ("10 x 20.5 x 4").
 */
export const parseSize = (value: unknown, dimensions?: 2 | 3): string | null => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parts = String(value).toLowerCase().split(/\s*[x×*]\s*/).map((p) => p.trim());
  const measures = parts.map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !p) || measures.some((m) => !Number.isFinite(m) || m <= 0 || m > 100000)) {
    throw new DomainError(`A size is L x B or L x B x H, each a number above 0 ("${String(value)}")`, 422);
  }
  if (dimensions && measures.length !== dimensions) {
    throw new DomainError(dimensions === 3 ? `This category's sizes are L x B x H ("${String(value)}")` : `This category's sizes are L x B ("${String(value)}")`, 422);
  }
  return measures.map((m) => String(m)).join(' x ');
};

/** A real change of an agreed figure: from a value above 0 to another value above 0 (the first one is no change) */
export const isRealChange = (before: number | null, after: number | null): boolean => before !== null && after !== null && before > 0 && after > 0 && before !== after;

const otherText = (part: string): string | null => {
  const m = /^Other\s*:\s*(.*)$/i.exec(part);
  return m ? m[1].trim() : null;
};

/** The reasons for a rate change: one or more of the list, comma separated; "Other: <what>" says what */
export const checkRateReason = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new DomainError(`Give the reason for the rate change (${RATE_CHANGE_REASONS.join(', ')})`, 422);
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const other = otherText(part);
    if (other !== null || part === 'Other') {
      if (!other) throw new DomainError('Say what the other reason for the rate change is ("Other: …")', 422);
    } else if (!RATE_CHANGE_REASONS.includes(part)) {
      throw new DomainError(`"${part}" is not a reason for a rate change (use: ${RATE_CHANGE_REASONS.join(', ')})`, 422);
    }
  }
  return parts.map((p) => (otherText(p) !== null ? `Other: ${otherText(p)}` : p)).join(', ');
};

/** The reason for a GSM change: one of the list; "Other: <what>" says what */
export const checkGsmReason = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new DomainError(`Give the reason for the GSM change (${GSM_CHANGE_REASONS.join(', ')})`, 422);
  const other = otherText(text);
  if (other !== null || text === 'Other') {
    if (!other) throw new DomainError('Say what the other reason for the GSM change is ("Other: …")', 422);
    return `Other: ${other}`;
  }
  if (!GSM_CHANGE_REASONS.includes(text)) throw new DomainError(`"${text}" is not a reason for a GSM change (use: ${GSM_CHANGE_REASONS.join(', ')})`, 422);
  return text;
};

/** Today's date in the time zone, 'YYYY-MM-DD' */
export const localToday = (timeZone: string, now = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

/**
 * The date a change takes effect: made in the product master, today (as the current app); agreed on an order
 * document, that document's date (not in the future)
 */
export const effectiveDate = (value: unknown, source: ChangeSource, today: string, what: string): string => {
  const date = value === null || value === undefined || value === '' ? today : String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new DomainError(`The ${what} effective date is a date like ${today} ("${String(value)}")`, 422);
  if (source === 'product_master' && date !== today) throw new DomainError(`A ${what} change made in the product master takes effect today (${today}), not ${date}`, 422);
  if (date > today) throw new DomainError(`A ${what} change can't take effect on a future date (${date})`, 422);
  return date;
};
