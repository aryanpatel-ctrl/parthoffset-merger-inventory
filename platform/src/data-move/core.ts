import { createHash } from 'node:crypto';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

/**
 * The data move's building blocks (no database here): deterministic ids, the problems a run collects, the source
 * documents in memory, and the plan each object type makes (the rows it writes, in order).
 *
 * Ids: every moved record's id is a UUID made from the tenant, its kind and the current app's _id (UUID version 5),
 * so a second run makes the same ids: a row already written is skipped, never written twice, and a record's id is
 * known before anything is written (the plan of a later object type needs no lookup of an earlier one).
 */

/** Source documents are plain objects: ObjectIds as their hex strings, dates as Date */
export type Doc = Record<string, any>;

const NAMESPACE = Buffer.from('6f1b3c2a9d4e5f60718293a4b5c6d7e8', 'hex');

/** UUID version 5 (SHA-1, RFC 4122) of a name in the data move's namespace */
export const uuidV5 = (name: string): string => {
  const hash = createHash('sha1').update(NAMESPACE).update(name, 'utf8').digest();
  const b = Buffer.from(hash.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/**
 * The platform id of a record that had a MongoDB _id (lead decision 2026-10-31): the 24 hex characters of the ObjectId
 * followed by 00000000, as a UUID (6ae33a168421af3055df5a89 → 6ae33a16-8421-af30-55df-5a8900000000). The compatibility
 * layer shows a platform UUID's first 24 hex characters as the screens' _id, so old ids, URLs and links in old emails
 * keep working after the move (platform/src/compat/compat-ids.ts movedUuid, on track/compat-s1: the same formula).
 */
export const OBJECT_ID = /^[0-9a-f]{24}$/i;
export const movedUuid = (mongoId: string): string => {
  const h = String(mongoId).toLowerCase();
  if (!OBJECT_ID.test(h)) throw new Error(`Not a MongoDB ObjectId: ${mongoId}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 24)}00000000`;
};
/** The screens' _id of a platform UUID (the compatibility layer's view): its first 24 hex characters */
export const compatId = (uuid: string): string => uuid.replace(/-/g, '').slice(0, 24);

/** A problem no rule covers: the run stops (nothing is written), naming the rule and the record */
export interface Stop { rule: string; what: string }

export class Problems {
  readonly stops: Stop[] = [];
  /** What the owner should see before applying (rights given, settings not carried …): not a stop */
  readonly notes: string[] = [];

  stop(rule: string, what: string): void {
    this.stops.push({ rule, what });
  }

  note(text: string): void {
    this.notes.push(text);
  }
}

/** The run stops before anything is written (or the transaction is rolled back) */
export class MoveStopped extends Error {
  constructor(readonly stops: Stop[]) {
    super(`The data move stopped: ${stops.length} problem${stops.length === 1 ? '' : 's'} no rule covers\n${stops.map((s) => `  - [${s.rule}] ${s.what}`).join('\n')}`);
  }
}

/** One table's rows of a plan; `key`: the columns a row already written is recognised by (default: id) */
export interface InsertOp {
  kind: 'insert';
  table: PgTable;
  rows: Record<string, unknown>[];
  key?: PgColumn[];
}

/** Work that needs the database between inserts (a value the database gives: an identity column) */
export interface RunOp {
  kind: 'run';
  label: string;
  run: (tx: any, tenantId: string) => Promise<void>;
}

export type Op = InsertOp | RunOp;

/** One row of the id map: the current app's record → the platform row it became */
export interface IdRow { source: string; sourceId: string; targetTable: string; targetId: string }

/** What one object type writes, in order, in one transaction */
export interface Plan {
  type: string;
  label: string;
  /** Records read from the current app for this type, and the rows written for them (the main table's) */
  read: number;
  ops: Op[];
  ids: IdRow[];
  /** Lines to show in the report (what was decided, per record kind) */
  summary: string[];
}

export const newPlan = (type: string, label: string): Plan => ({ type, label, read: 0, ops: [], ids: [], summary: [] });

/** Add rows to a plan, merged into the last op when it is the same table */
export const addRows = (plan: Plan, table: PgTable, rows: Record<string, unknown>[], key?: PgColumn[]): void => {
  if (!rows.length) return;
  const last = plan.ops[plan.ops.length - 1];
  if (last && last.kind === 'insert' && last.table === table && last.key === key) last.rows.push(...rows);
  else plan.ops.push({ kind: 'insert', table, rows: [...rows], key });
};

/** Normalise a value read from MongoDB: ObjectIds as hex strings, Decimal128 / Long as numbers, recursively */
export const plain = (v: any): any => {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object') {
    const t = v._bsontype;
    if (t === 'ObjectId' || t === 'ObjectID') return v.toHexString();
    if (t === 'Decimal128' || t === 'Long' || t === 'Int32' || t === 'Double') return Number(v.toString());
    if (t === 'Binary' || t === 'UUID') return v.toString('hex');
    const out: Doc = {};
    for (const [k, x] of Object.entries(v)) out[k] = plain(x);
    return out;
  }
  return v;
};

/** The current app's data, read once (every collection the move uses), never written */
export class Source {
  private readonly byIdCache = new Map<string, Map<string, Doc>>();

  constructor(readonly dbName: string, readonly collections: Map<string, Doc[]>) {}

  all(collection: string): Doc[] {
    return this.collections.get(collection) ?? [];
  }

  byId(collection: string, id: unknown): Doc | undefined {
    if (id === null || id === undefined || id === '') return undefined;
    let map = this.byIdCache.get(collection);
    if (!map) {
      map = new Map(this.all(collection).map((d) => [String(d._id), d]));
      this.byIdCache.set(collection, map);
    }
    return map.get(String(typeof id === 'object' && id !== null && '_id' in (id as Doc) ? (id as Doc)._id : id));
  }

  count(collection: string): number {
    return this.all(collection).length;
  }
}

/** The id of a reference, populated or not */
export const refId = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'object' && '_id' in (v as Doc)) return String((v as Doc)._id);
  return String(v);
};

export const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

export const optNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Text trimmed, or null when empty */
export const text = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

/** Round to `d` decimals (half away from zero), as the platform's money and quantities */
export const round = (v: number, d: number): number => {
  const f = 10 ** d;
  const r = Math.round((Math.abs(v) + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : (v < 0 ? -r : r);
};

/** A numeric column's value as the platform stores it (text), rounded to its scale */
export const dec = (v: number, scale: number): string => String(round(v, scale));

const IST = 'Asia/Kolkata';

/** The company's local day (YYYY-MM-DD) of a moment */
export const localDay = (at: Date | string | null | undefined, timeZone = IST): string | null => {
  if (!at) return null;
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone });
};

export const dateOf = (v: unknown): Date | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
