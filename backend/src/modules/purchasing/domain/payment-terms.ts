/**
 * Payment terms as ERPNext keeps them (report 2026-12-01 item 12; owner 2026-12-01): Payment Term (one way of paying a
 * part of a bill) and Payment Terms Template (a schedule of terms whose portions add up to 100%); terms-views.ts reads
 * them. What is kept here: ERPNext's words for a due date, the list every company starts with, the settings, the words
 * a document shows, and how terms typed before the list are read
 */

/** One Payment Terms Template as the lists give it: its code (what documents keep) and its name, and its schedule's words */
export interface PaymentTerm { value: string; label: string; scheduleWords?: string; active?: boolean }

/** What a term's due date is based on (ERPNext's words, kept as they are) */
export const DUE_DATE_BASED_ON = ['Day(s) after invoice date', 'Day(s) after the end of the invoice month', 'Month(s) after the end of the invoice month'] as const;
export type DueDateBasedOn = (typeof DUE_DATE_BASED_ON)[number];

/**
 * The list a company starts with (the one the code had; migration 0216 starting_payment_terms() is the same, a test
 * keeps the two so): for each, one Payment Term and one Payment Terms Template of one 100% row, days after the invoice
 */
export const STARTING_PAYMENT_TERMS: readonly { code: string; name: string; creditDays: number; description: string | null }[] = [
  { code: 'advance', name: 'Advance', creditDays: 0, description: 'Paid before the goods are sent' },
  { code: 'cod', name: 'Cash on delivery', creditDays: 0, description: 'Paid when the goods are delivered' },
  { code: 'immediate', name: 'Immediate', creditDays: 0, description: null },
  { code: 'net_7', name: 'Net 7 days', creditDays: 7, description: null },
  { code: 'net_15', name: 'Net 15 days', creditDays: 15, description: null },
  { code: 'net_30', name: 'Net 30 days', creditDays: 30, description: null },
  { code: 'net_45', name: 'Net 45 days', creditDays: 45, description: null },
  { code: 'net_60', name: 'Net 60 days', creditDays: 60, description: null },
  { code: 'net_90', name: 'Net 90 days', creditDays: 90, description: null },
];

/** A template's code: lower-case letters, digits, _ and -, up to 20 (the setting's form too) */
export const PAYMENT_TERM_CODE = /^[a-z0-9][a-z0-9_-]{0,19}$/;

/** A code from a name: "Net 120 days" → net_120_days (lower-case letters, digits and _, up to 20) */
export const paymentTermCodeOf = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20).replace(/_+$/, '');

export interface ScheduleRow { invoicePortion: number; dueDateBasedOn: string; creditDays: number; creditMonths: number }

const n = (v: number, one: string) => `${v} ${one}${v === 1 ? '' : 's'}`;
/** One row in words: "100% 30 days after invoice date", "50% on the invoice date", "100% 1 month after the end of the invoice month" */
export const scheduleRowWords = (r: ScheduleRow): string => {
  const pct = `${Number(r.invoicePortion)}%`;
  if (r.dueDateBasedOn === 'Month(s) after the end of the invoice month') return `${pct} ${n(r.creditMonths, 'month')} after the end of the invoice month`;
  if (r.dueDateBasedOn === 'Day(s) after the end of the invoice month') return r.creditDays ? `${pct} ${n(r.creditDays, 'day')} after the end of the invoice month` : `${pct} at the end of the invoice month`;
  return r.creditDays ? `${pct} ${n(r.creditDays, 'day')} after invoice date` : `${pct} on the invoice date`;
};
/** A template's schedule in words, its rows in order: "50% on the invoice date, 50% 30 days after invoice date" */
export const scheduleWords = (rows: readonly ScheduleRow[]): string => rows.map(scheduleRowWords).join(', ');
/** A template as a document shows it: "Net 30 days (100% 30 days after invoice date)" */
export const templateWords = (name: string, rows: readonly ScheduleRow[]): string => (rows.length ? `${name} (${scheduleWords(rows)})` : name);

/**
 * Settings (owner 2026-11-22: typed 'net_30' and 30 days in the RFQ, the PO and the draft from an MR): the payment terms
 * a new RFQ or PO starts with when the supplier has none of its own, and the days a new RFQ asks a quotation to stay valid
 */
export const DEFAULT_PAYMENT_TERMS = 'purchasing.default_payment_terms';
export const DEFAULT_PAYMENT_TERMS_VALUE = 'net_30';
export const QUOTE_VALIDITY_DAYS = 'purchasing.quote_validity_days';
export const QUOTE_VALIDITY_DAYS_VALUE = 30;

/**
 * A supplier's terms as the master keeps them, read as one of the list's codes (the factory's list, `terms`): the
 * code or its words, or the way the suppliers were typed before the list ("90", "Net 30", "30 days", "COD"); a code
 * the list does not have, or anything else: null
 *
 *   paymentTermsFromText('Net 30', terms) -> 'net_30'    paymentTermsFromText('2% 10 net 30', terms) -> null
 */
export const paymentTermsFromText = (value: unknown, terms: readonly PaymentTerm[]): string | null => {
  const text = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  if (!text) return null;
  const listed = (code: string) => terms.find((t) => t.value === code)?.value ?? null;
  const hit = terms.find((t) => t.value === text || t.label.trim().toLowerCase() === text);
  if (hit) return hit.value;
  if (['cash on delivery', 'c.o.d', 'c.o.d.'].includes(text)) return listed('cod');
  const days = /^(?:net[ _-]?)?(\d{1,3})(?: ?days?)?$/.exec(text);
  if (days) {
    const n = Number(days[1]);
    return listed(n === 0 ? 'immediate' : `net_${n}`);
  }
  return null;
};
