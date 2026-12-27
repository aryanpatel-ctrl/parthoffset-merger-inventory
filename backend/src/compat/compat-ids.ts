import { between } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Tx } from '../db/db.service';
import { CompatError } from './compat-http';

/**
 * Ids in the current app's form (lead decision 2026-10-31): the screens and their browser tests keep 24-hex
 * MongoDB-style ids, so every id the compat layer answers is the record's **legacy id**, the first 24 hex characters
 * of its platform UUID without the dashes, and every id it is sent is turned back into the UUID here.
 *
 *   legacyId('3eed1b97-1b49-4317-85b6-138c25079fcd') → '3eed1b971b49431785b6138c'
 *   platformId(tx, users, '3eed1b971b49431785b6138c') → '3eed1b97-1b49-4317-85b6-138c25079fcd'
 *
 * Going back is a primary-key RANGE query (id between <legacy>00000000 and <legacy>ffffffff): it uses the table's
 * existing primary-key index, needs no column of its own and runs in read-only transactions. Not found: the current
 * app's 404. The data move builds each moved row's UUID as <its MongoDB _id> + '00000000', so the current app's ids,
 * and the links in old emails, resolve unchanged. New rows keep gen_random_uuid(): their first 96 bits are random but
 * for the 6 version / variant bits, so two sharing a legacy id is negligible (refused as 409 if it ever happens).
 */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LEGACY_ID = /^[0-9a-f]{24}$/i;

/** A platform UUID's legacy id (its first 24 hex characters); anything that is not a UUID comes back as it is */
export const legacyId = <T>(value: T): T | string => (typeof value === 'string' && UUID.test(value) ? value.replace(/-/g, '').slice(0, 24).toLowerCase() : value);

const asUuid = (hex32: string) => `${hex32.slice(0, 8)}-${hex32.slice(8, 12)}-${hex32.slice(12, 16)}-${hex32.slice(16, 20)}-${hex32.slice(20)}`;

/** The UUIDs a legacy id stands for: [lowest, highest] */
export const legacyRange = (legacy: string): [string, string] => {
  const hex = legacy.toLowerCase();
  return [asUuid(`${hex}00000000`), asUuid(`${hex}ffffffff`)];
};

/** The UUID a moved MongoDB record gets in the data move (<its _id> + '00000000') */
export const movedUuid = (mongoId: string): string => legacyRange(mongoId)[0];

type WithId = PgTable & { id: AnyPgColumn };

/**
 * An id sent by the screens (a legacy id, or a full UUID) as the platform's UUID of a row of `table`, found in the
 * caller's transaction (row-level security applies: another company's row is not found). Not a legacy id or no such
 * row: the current app's 404 with `notFound`.
 */
export const platformId = async (tx: Tx, table: WithId, value: unknown, notFound = 'Not found'): Promise<string> => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (UUID.test(text)) return text;
  if (!LEGACY_ID.test(text)) throw new CompatError(404, notFound);
  const [low, high] = legacyRange(text);
  const rows = await tx.select({ id: table.id }).from(table).where(between(table.id, low, high)).limit(2);
  if (!rows.length) throw new CompatError(404, notFound);
  if (rows.length > 1) throw new CompatError(409, `Two records share the id ${text}: use the full id`);
  return rows[0].id as string;
};

/** An id of the first of these tables that has it (a job worker: its line on the schedule, else its supplier) */
export const platformIdIn = async (tx: Tx, tables: WithId[], value: unknown, notFound = 'Not found'): Promise<string> => {
  for (const [i, table] of tables.entries()) {
    try {
      return await platformId(tx, table, value, notFound);
    } catch (e) {
      if (!(e instanceof CompatError) || e.httpStatus !== 404 || i === tables.length - 1) throw e;
    }
  }
  throw new CompatError(404, notFound);
};

/** Several ids of one table (a body's list): each as platformId, in order */
export const platformIds = async (tx: Tx, table: WithId, values: unknown, notFound = 'Not found'): Promise<string[]> => {
  const list = Array.isArray(values) ? values : values === undefined || values === null ? [] : [values];
  const out: string[] = [];
  for (const v of list) out.push(await platformId(tx, table, v, notFound));
  return out;
};
