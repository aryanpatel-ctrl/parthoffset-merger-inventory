import { displayWord, titleWords, WordSet } from '../common/display-words';
import { legacyId } from './compat-ids';

/**
 * The current app's answer shapes, for the compat controllers (pure: no database). The screens read MongoDB-style
 * documents: `_id`, the current app's field names, its list shape and its status values. Keep each compat route's
 * mapping in its own small function (row in → old row out) built from these helpers.
 *
 *   withMongoId(row)               { id, … } → { _id, id, … } with every id in the current app's form (one level)
 *   mongoIds(value)                the same, deep: lists, nested parties, lines …
 * Ids (compat-ids.ts, lead decision 2026-10-31): every id the compat layer answers is a 24-hex legacy id, the first 24
 * hex characters of the platform UUID: `_id` and `id`, and every UUID-valued field (supplierId, mrId, createdBy,
 * docId …), nested ones too. Ids sent back are read with platformId(tx, table, id) before calling a service.
 *   renamed(row, { from: 'to' })   platform field names → the current app's (a field not named stays as it is)
 *   oldPage(page, mapRow)          the platform's { data, pagination } → the current app's (the same shape), rows mapped
 *   collectPages(limit, fetchPage) a list asked with more than the platform's 200 a page (the screens ask 500 … 20000):
 *                                  page after page of 200 up to the limit, one { data, pagination } as asked
 *   oldListQuery(query)            the list screens' query (ListingLayout): page, limit, search, searchFields, sort, status and
 *                                  the MongoDB-style `filter` JSON ({ $and: [...] }), read; conditionsOn(filter, field) the
 *                                  conditions it puts on one field ({ eq, in, nin, ne, gte, lte, regex }) to map to the
 *                                  platform list's own filters
 *   oldWord(set, value)            a status in the current app's words ("Sent to Vendor"), from common/display-words.ts
 *   oldCode(set, value)            the same as the current app's stored code ('sent_to_vendor'): its words in snake case
 *
 * Which of oldWord / oldCode a field takes is the current app's model: a field it stores as a code (poStatus,
 * grnStatus, mrStatus …) takes oldCode; one it stores as words (a process step's plateStatus "Not Sent") or a download
 * column takes oldWord. Check the current model before choosing, and add a word to display-words.ts (not here) when
 * one is missing.
 */

type Row = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date) && !Buffer.isBuffer(v);

/** A value's UUIDs as legacy ids: a UUID string, or every UUID string of an object one level down */
const legacyValue = (v: unknown): unknown => legacyId(v);

/**
 * { id, … } → { _id, id, … }: the current app's id field first, both the legacy id; every other UUID-valued field of the
 * row as a legacy id too (one level: use mongoIds for nested values)
 */
export const withMongoId = <T extends Row>(row: T): Row => {
  if (!isPlainObject(row)) return row;
  const out: Row = {};
  if ('id' in row) out._id = legacyValue(row.id);
  for (const [k, v] of Object.entries(row)) out[k] = Array.isArray(v) ? v.map(legacyValue) : legacyValue(v);
  return out;
};

/** The same, deep: every object with an `id` gets its `_id`, every UUID string anywhere is its legacy id; dates stay */
export const mongoIds = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map((v) => mongoIds(v)) as unknown as T;
  if (!isPlainObject(value)) return legacyValue(value) as T;
  const out: Row = {};
  if ('id' in value) out._id = legacyValue(value.id);
  for (const [k, v] of Object.entries(value)) out[k] = mongoIds(v);
  return out as T;
};

/** Platform field names → the current app's: renamed(row, { departmentId: 'department' }); unnamed fields stay */
export const renamed = <T extends Row>(row: T, names: Record<string, string>): Row => {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[names[k] ?? k] = v;
  return out;
};

/** The list shape both apps answer: data: { data: [...], pagination: { total, page, limit, totalPages, hasNextPage, hasPrevPage } } */
export interface OldPage<T> {
  data: T[];
  pagination: { total: number; page: number; limit: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };
}

/** A platform page with its rows in the current app's shape */
export const oldPage = <A, B>(page: OldPage<A>, mapRow: (row: A) => B): OldPage<B> => ({ data: page.data.map(mapRow), pagination: page.pagination });

/** The platform's largest page (common/paging.ts) */
export const PLATFORM_MAX_PAGE = 200;
/** The current app's largest page (main:backend/core/config/constants.js PAGINATION.MAX_LIMIT) */
export const OLD_MAX_LIMIT = 100000;

/**
 * The page the screens ask for, any limit up to OLD_MAX_LIMIT: for a service that works its whole result out in
 * memory anyway (a report), asked once at that limit instead of page by page through collectPages
 */
export const oldPagingOf = (query: { page?: unknown; limit?: unknown }) => {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(OLD_MAX_LIMIT, Math.max(1, Math.floor(Number(query.limit) || 10)));
  return { page, limit, offset: (page - 1) * limit };
};

/**
 * A page as the current app gives it for any limit up to OLD_MAX_LIMIT (its master lists are read with limit=500 …
 * 20000): the platform's pages of 200 are read one after the other until the asked page is full or the list ends.
 * fetchPage(page, limit) is the platform service's list for that page; query.page / query.limit as the screens send them.
 */
export const collectPages = async <T>(
  query: { page?: unknown; limit?: unknown },
  fetchPage: (page: number, limit: number) => Promise<OldPage<T>>,
): Promise<OldPage<T>> => {
  const { page, limit } = oldPagingOf(query);
  if (limit <= PLATFORM_MAX_PAGE) {
    const one = await fetchPage(page, limit);
    return one;
  }
  // The asked page's rows are rows [(page-1)*limit, page*limit) of the list: read them in platform pages of 200
  const start = (page - 1) * limit;
  const rows: T[] = [];
  let total = 0;
  for (let p = Math.floor(start / PLATFORM_MAX_PAGE) + 1; ; p += 1) {
    const got = await fetchPage(p, PLATFORM_MAX_PAGE);
    total = got.pagination.total;
    const firstIndex = (p - 1) * PLATFORM_MAX_PAGE;
    got.data.forEach((row, i) => { const at = firstIndex + i; if (at >= start && at < start + limit) rows.push(row); });
    if (!got.data.length || firstIndex + got.data.length >= Math.min(total, start + limit)) break;
  }
  return { data: rows, pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 } };
};

/**
 * The list screens' query (frontend ListingLayout / listQuery.js): ?sort=-updatedAt&search=&searchFields=a,b&status=1|all
 * &page=&limit=&filter={"$and":[{…preFilters},{…postFilters}]}. The filter is the current app's MongoDB filter: read here,
 * never run; a compat list maps the conditions it understands (conditionsOn) to the platform list's own query and
 * refuses (400) or ignores the rest, saying which in its comment.
 */
export interface OldListQuery {
  page: number;
  limit: number;
  search: string;
  searchFields: string[];
  /** '-updatedAt' → { field: 'updatedAt', desc: true } */
  sort: { field: string; desc: boolean } | null;
  /** the list's status (1 active, 0, 'all' …) as sent */
  status: string | undefined;
  filter: Record<string, unknown> | null;
}

export const oldListQuery = (query: Record<string, unknown>): OldListQuery => {
  const text = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
  let filter: Record<string, unknown> | null = null;
  const rawFilter = text(query.filter);
  if (rawFilter) {
    try { const parsed = JSON.parse(rawFilter); filter = isPlainObject(parsed) ? parsed : null; } catch { filter = null; }
  }
  const sortText = text(query.sort).trim();
  return {
    page: Math.max(1, Math.floor(Number(text(query.page)) || 1)),
    limit: Math.min(OLD_MAX_LIMIT, Math.max(1, Math.floor(Number(text(query.limit)) || 10))),
    search: text(query.search).trim(),
    searchFields: text(query.searchFields).split(',').map((f) => f.trim()).filter(Boolean),
    sort: sortText ? { field: sortText.replace(/^[-+]/, ''), desc: sortText.startsWith('-') } : null,
    status: text(query.status) || undefined,
    filter,
  };
};

export interface FieldConditions { eq?: unknown; ne?: unknown; in?: unknown[]; nin?: unknown[]; gte?: unknown; lte?: unknown; gt?: unknown; lt?: unknown; regex?: string }

/** The conditions a MongoDB-style filter puts on one field, through $and (an $or / $nor is not read: say so where it matters) */
export const conditionsOn = (filter: unknown, field: string): FieldConditions => {
  const out: FieldConditions = {};
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!isPlainObject(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (k === '$and') visit(v);
      else if (k === field) {
        if (isPlainObject(v) && Object.keys(v).some((op) => op.startsWith('$'))) {
          for (const [op, val] of Object.entries(v)) {
            const name = op.slice(1) as keyof FieldConditions;
            if (name === 'in' || name === 'nin') out[name] = Array.isArray(val) ? val : [val];
            else if (name === 'regex') out.regex = String(val);
            else if (['eq', 'ne', 'gte', 'lte', 'gt', 'lt'].includes(name)) (out as Record<string, unknown>)[name] = val;
          }
        } else out.eq = v;
      }
    }
  };
  visit(filter);
  return out;
};

/** A platform value in the current app's words ("Sent to Vendor"): display-words.ts, one map for exports and compat */
export const oldWord = (set: WordSet, value: unknown): string => displayWord(set, value);

/** The current app's stored code for a platform value ('sent_to_vendor', 'pending_qc'): its words in snake case */
export const oldCode = (set: WordSet, value: unknown): string => snakeCase(displayWord(set, value));

/** "Sent to Vendor" → 'sent_to_vendor', "Pending QC" → 'pending_qc' */
export const snakeCase = (words: string): string => words.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export { titleWords };
