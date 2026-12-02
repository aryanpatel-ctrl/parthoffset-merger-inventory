import { AnyColumn, eq, inArray, or, SQL, sql } from 'drizzle-orm';
import { qualified } from '../db/sql-helpers';
import { DomainError } from '../core/domain-error';
import { idOf } from './fields';

/**
 * Document list filters (owner decision 2026-10-30): the current app's report pages (Order Received, Sales Order
 * Booking, ArtWork, Foils, Emboss, Die Drawing, Printing Plate, Coating Plate, Job Sheet, Job Card Scheduling) are
 * the documents' own lists with the filters those reports had, and "Cancelled Records" is status=cancelled on each
 * list. A cancelled document comes back only through its own lifecycle (a Job Card's revoke …): no generic restore.
 *   fromDate / toDate  'YYYY-MM-DD', whole days in the company's time zone, both included (either alone is fine)
 *   status             one or several (comma-separated) statuses; the report tabs' words too (completed → complete,
 *                      deleted → cancelled); all or nothing: every status
 *   ids (clientId …)   one id or several, comma-separated
 *
 * Every list has its Excel export (GET <list>/export) with these same query parameters and the list's read right; the
 * columns and file names are in reports/domain/export-columns.ts (the current app's downloads, else the list's columns).
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface DateRange { from: string | null; to: string | null }

/** What every document list takes (each adds its own ids: clientId, supplierId …) */
export type ListFilterQuery = { q?: string; status?: string | string[]; fromDate?: string; toDate?: string; page?: string; limit?: string; sort?: string };

const one = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

/** A calendar date given as a filter ('YYYY-MM-DD'), or null when none */
export const filterDateOf = (value: unknown, what: string): string | null => {
  const v = one(value);
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    throw new DomainError(`${what} is a date like 2026-10-30 ("${String(v)}")`, 422);
  }
  return v;
};

/** The from / to dates of a list (the report pages' From Date and To Date): from ≤ to */
export const dateRangeOf = (query: { fromDate?: unknown; toDate?: unknown }): DateRange => {
  const from = filterDateOf(query.fromDate, 'From date');
  const to = filterDateOf(query.toDate, 'To date');
  if (from && to && from > to) throw new DomainError('To date can\'t be earlier than from date', 422);
  return { from, to };
};

/** A list's words for its statuses: one status, or several (the current app's PO "Received" is received and closed) */
export type StatusAliases = Readonly<Record<string, string | readonly string[]>>;

/** The report tabs' words for the documents' statuses */
export const STATUS_ALIASES: Readonly<Record<string, string>> = { completed: 'complete', done: 'complete', deleted: 'cancelled', canceled: 'cancelled' };

/** The statuses asked for (null: every status); `aliases`: the list's own words (a process step's complete is done) */
export const statusesOf = (value: unknown, aliases: StatusAliases = STATUS_ALIASES): string[] | null => {
  const raw = wordsOf(value);
  if (!raw.length || raw.includes('all')) return null;
  return [...new Set(raw.flatMap((s) => aliases[s] ?? s))];
};

/**
 * The statuses asked for as a condition: a status, or a list view that is a condition of its own (the current app's
 * status buttons: the MR's "Rejected" is also an approved MR with a rejected line waiting, the PO's "On hold" a flag)
 */
export const statusWhere = (column: AnyColumn | SQL, statuses: string[] | null, views: Readonly<Record<string, SQL | undefined>> = {}): SQL | undefined => {
  if (!statuses) return undefined;
  const plain = statuses.filter((s) => !(s in views));
  const parts = [...(plain.length ? [oneOf(column, plain) as SQL] : []), ...statuses.filter((s) => s in views).map((s) => views[s] ?? sql`false`)];
  return parts.length === 1 ? parts[0] : or(...parts);
};

/** Comma-separated words (one or several, lower case): ''/none: [] */
const wordsOf = (value: unknown): string[] => (Array.isArray(value) ? value : [value])
  .flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((v) => v.trim().toLowerCase()).filter(Boolean);

/** One code or several of a list's own (an MR's type, a GRN's …), each one of `allowed`; none: [] */
export const codesOf = (value: unknown, allowed: readonly string[], what: string): string[] => {
  const codes = [...new Set(wordsOf(value))];
  const unknown = codes.filter((c) => !allowed.includes(c));
  if (unknown.length) throw new DomainError(`${what} is ${allowed.join(', ')} ("${unknown.join(', ')}")`, 422);
  return codes;
};

/** A yes / no filter (?overdue=true): true, false, or undefined when not given */
export const flagOf = (value: unknown, what: string): boolean | undefined => {
  const v = Array.isArray(value) ? value[0] : value;
  if (v === undefined || v === null || v === '') return undefined;
  if (v === true || v === 'true' || v === '1' || v === 'yes') return true;
  if (v === false || v === 'false' || v === '0' || v === 'no') return false;
  throw new DomainError(`${what} is true or false ("${String(v)}")`, 422);
};

/** The search words of a list (?q), '' for none */
export const searchOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Document numbers asked for (?number=OR-1201,OR-1202): comma-separated, as written; none: [] */
export const documentNumbersOf = (value: unknown): string[] => [...new Set((Array.isArray(value) ? value : [value])
  .flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((v) => v.trim()).filter(Boolean))];

/** One id or several (comma-separated), each checked; none: [] */
export const idsOf = (value: unknown, what: string): string[] => {
  const raw = (Array.isArray(value) ? value : [value]).flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((v) => v.trim()).filter(Boolean);
  return [...new Set(raw.map((v) => idOf(v, what)))];
};

/** column = one of these (undefined: no filter) */
export const oneOf = (column: AnyColumn | SQL, values: string[] | null): SQL | undefined => {
  if (!values || !values.length) return undefined;
  return values.length === 1 ? eq(column as AnyColumn, values[0]) : inArray(column as AnyColumn, values);
};

/** A date column within the range */
export const onDates = (column: AnyColumn | SQL, range: DateRange): SQL | undefined => {
  if (!range.from && !range.to) return undefined;
  if (range.from && range.to) return sql`${column} between ${range.from}::date and ${range.to}::date`;
  return range.from ? sql`${column} >= ${range.from}::date` : sql`${column} <= ${range.to}::date`;
};

/** An instant (created at …) as its company's local day, 'YYYY-MM-DD' (the day a list shows and filters it on) */
export const localDayOf = (instant: AnyColumn | SQL, companyId: AnyColumn | SQL): SQL<string> =>
  sql<string>`((${instant}) at time zone (select c.time_zone from companies c where c.id = ${qualified(companyId)}))::date::text`;

/** An instant (created at …) on the range's days in its company's time zone */
export const onLocalDays = (instant: AnyColumn | SQL, companyId: AnyColumn | SQL, range: DateRange): SQL | undefined => {
  if (!range.from && !range.to) return undefined;
  return onDates(sql`(${instant} at time zone (select c.time_zone from companies c where c.id = ${qualified(companyId)}))::date`, range);
};
