import { AnyColumn, eq, inArray, SQL, sql } from 'drizzle-orm';
import { DomainError } from '../core/domain-error';
import { idOf } from '../modules/masters/domain/fields';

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
 * TODO(export): the generic Excel exporter (outside-world track, wired by the lead after merge) reads each list
 * route with these same query parameters; the current app's download columns are in reports/domain/export-columns.ts.
 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface DateRange { from: string | null; to: string | null }

/** What every document list takes (each adds its own ids: clientId, supplierId …) */
export type ListFilterQuery = { q?: string; status?: string | string[]; fromDate?: string; toDate?: string; page?: string; limit?: string };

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

/** The report tabs' words for the documents' statuses */
export const STATUS_ALIASES: Readonly<Record<string, string>> = { completed: 'complete', done: 'complete', deleted: 'cancelled', canceled: 'cancelled' };

/** The statuses asked for (null: every status); `aliases`: the list's own words (a process step's complete is done) */
export const statusesOf = (value: unknown, aliases: Readonly<Record<string, string>> = STATUS_ALIASES): string[] | null => {
  const raw = (Array.isArray(value) ? value : [value]).flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (!raw.length || raw.includes('all')) return null;
  return [...new Set(raw.map((s) => aliases[s] ?? s))];
};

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

/** An instant (created at …) on the range's days in its company's time zone */
export const onLocalDays = (instant: AnyColumn | SQL, companyId: AnyColumn | SQL, range: DateRange): SQL | undefined => {
  if (!range.from && !range.to) return undefined;
  return onDates(sql`(${instant} at time zone (select c.time_zone from companies c where c.id = ${companyId}))::date`, range);
};
