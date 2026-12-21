import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Ctx } from '../../../db/db.service';
import { categories, clients, ordersReceived, paperTypes, products } from '../../../db/schema';
import { platformId } from '../../compat-ids';
import { conditionsOn, FieldConditions, oldListQuery } from '../../compat-shapes';
import { textOf } from '../orders-shared';

/**
 * The Order Received and SOB list screens' query (ListingLayout: search, status=all / deleted, and the MongoDB-style
 * filter of its tabs and selects) as the platform lists' own query. Read, never run. Understood:
 *   status (the record's: 1 live, anything else / ?status=deleted cancelled), orderReceivedStatus /
 *   salesOrderBookingStatus (its tabs: pending, complete …), category, paperType, client, product / products (also
 *   inside an $or, as the repeat-job lookup sends them), orderReceivedId (an SOB's order), orderNo / sobNo (numbers),
 *   search (the platform's q: number, PO, artwork number, client, product, category, date …), sort (a column header's)
 * Anything else in the filter is not a platform filter and is left out (the rows are not narrowed by it).
 */

type Row = Record<string, unknown>;
type WithId = PgTable & { id: AnyPgColumn };

/** The values a field's conditions ask for (eq or $in), as text */
const wantedOf = (c: FieldConditions): string[] | null => {
  if (c.eq !== undefined && c.eq !== null) return [String(c.eq)];
  if (c.in) return c.in.filter((v) => v !== null && v !== undefined).map(String);
  return null;
};

/** The conditions on a field inside the filter's $or entries (the repeat-job lookup: {$or:[{product},{products}]}) */
const orValuesOf = (filter: unknown, fields: string[]): string[] => {
  const out: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Row)) {
      if (k === '$or' || k === '$and') visit(v);
      else if (fields.includes(k) && (typeof v === 'string' || typeof v === 'number')) out.push(String(v));
    }
  };
  visit((filter as Row | null)?.$or ?? []);
  return out;
};

/** Ids sent for a reference field, read as the platform's (an unknown id: none matches) */
const idsFor = async (ctx: Ctx, table: WithId, values: string[]): Promise<string[]> => {
  const out: string[] = [];
  for (const v of values) {
    const id = await platformId(ctx.tx, table, v).catch(() => null);
    if (id) out.push(id);
  }
  return out;
};

/** The document statuses asked: the tab's words (complete, completed, done …) as the platform's; null: every one */
const docStatusesOf = (c: FieldConditions, all: readonly string[], words: Record<string, string[]>): string[] | null => {
  const read = (vs: unknown[]) => [...new Set(vs.flatMap((v) => words[String(v).trim().toLowerCase()] ?? []))];
  let out: string[] | null = null;
  const wanted = wantedOf(c);
  if (wanted) out = read(wanted);
  if (c.nin) {
    const not = read(c.nin);
    out = (out ?? [...all]).filter((s) => !not.includes(s));
  }
  if (c.ne !== undefined) {
    const not = read([c.ne]);
    out = (out ?? [...all]).filter((s) => !not.includes(s));
  }
  return out;
};

/** The record status asked (the current app's status: 1 live, 0 / 2 / 3 not): 'live', 'cancelled' or null (either) */
const recordOf = (query: Row, filter: unknown): 'live' | 'cancelled' | null => {
  const c = conditionsOn(filter, 'status');
  const top = textOf(query.status).trim().toLowerCase();
  if (c.eq !== undefined) return Number(c.eq) === 1 ? 'live' : 'cancelled';
  if (c.ne !== undefined) return Number(c.ne) === 1 ? 'cancelled' : 'live';
  if (c.in) return c.in.map(Number).includes(1) ? (c.in.length === 1 ? 'live' : null) : 'cancelled';
  if (c.nin) return c.nin.map(Number).includes(1) ? 'cancelled' : null;
  if (top === 'deleted' || top === '2' || top === '3' || top === '0') return 'cancelled';
  if (top === '1') return 'live';
  return null;
};

/**
 * A column header's sort ("-client.clientName,-updatedAt": the first is the header's, -updatedAt the layout's
 * tie-break) as the platform list's sort key ("-client"); none (the list's own order) for the layout's default or a
 * column the list does not sort by
 */
export const sortAsk = (raw: Row, keys: Record<string, string>): string | undefined => {
  const first = textOf(raw.sort).split(',')[0]?.trim() ?? '';
  const key = keys[first.replace(/^[-+]/, '')];
  return key ? `${first.startsWith('-') ? '-' : ''}${key}` : undefined;
};
export const ORDER_SORTS: Record<string, string> = {
  orderNo: 'number', date: 'orderDate', 'client.clientName': 'client', 'product.productName': 'product', 'products.productName': 'product', productName: 'product',
  poNo: 'poNo', 'category.name': 'category', totalQuantity: 'quantity', orderReceivedStatus: 'status',
};
export const SOB_SORTS: Record<string, string> = {
  sobNo: 'number', orderNo: 'order', date: 'orderDate', 'client.clientName': 'client', 'product.productName': 'product', 'category.name': 'category',
  totalQuantity: 'quantity', salesOrderBookingStatus: 'status',
};

export interface PlatformListAsk {
  /** null: nothing can match (an empty page) */
  query: Row | null;
}

const ORDER_STATUSES = ['pending', 'complete', 'closed', 'cancelled'] as const;
const ORDER_WORDS: Record<string, string[]> = {
  pending: ['pending'], complete: ['complete', 'closed'], completed: ['complete', 'closed'], done: ['complete', 'closed'], closed: ['closed'], cancelled: ['cancelled'], deleted: ['cancelled'],
};
const SOB_STATUSES = ['pending', 'pending_approval', 'complete', 'cancelled'] as const;
const SOB_WORDS: Record<string, string[]> = { pending: ['pending', 'pending_approval'], pending_approval: ['pending_approval'], complete: ['complete'], completed: ['complete'], done: ['complete'], cancelled: ['cancelled'], deleted: ['cancelled'] };

/** The statuses of the list: its tab's ∩ the record's (live: not cancelled) */
const statusesFor = (docs: string[] | null, record: 'live' | 'cancelled' | null, all: readonly string[]): string[] => {
  let out = docs ?? [...all];
  if (record === 'live') out = out.filter((s) => s !== 'cancelled');
  if (record === 'cancelled') out = docs ? [...new Set([...out.filter((s) => s === 'cancelled'), 'cancelled'])] : ['cancelled'];
  return out;
};

/** Filters on references both lists share: category, paperType, client, product / products */
const commonRefs = async (ctx: Ctx, filter: unknown, out: Row): Promise<boolean> => {
  const refs: [string[], WithId, string][] = [[['category'], categories, 'categoryId'], [['paperType'], paperTypes, 'paperTypeId'], [['client'], clients, 'clientId'], [['product', 'products'], products, 'productId']];
  for (const [fields, table, key] of refs) {
    const values = [...new Set([...fields.flatMap((f) => wantedOf(conditionsOn(filter, f)) ?? []), ...orValuesOf(filter, fields)])];
    if (!values.length) continue;
    const ids = await idsFor(ctx, table, values);
    if (!ids.length) return false;
    out[key] = ids.join(',');
  }
  return true;
};

/** The order list's platform query (OrderListQuery) */
export const orderListAsk = async (ctx: Ctx, raw: Row): Promise<PlatformListAsk> => {
  const q = oldListQuery(raw);
  const out: Row = {};
  if (q.search) out.q = q.search;
  const sort = sortAsk(raw, ORDER_SORTS);
  if (sort) out.sort = sort;
  if (!(await commonRefs(ctx, q.filter, out))) return { query: null };
  const numbers = wantedOf(conditionsOn(q.filter, 'orderNo'));
  if (numbers) out.number = numbers.join(',');
  const statuses = statusesFor(docStatusesOf(conditionsOn(q.filter, 'orderReceivedStatus'), ORDER_STATUSES, ORDER_WORDS), recordOf(raw, q.filter), ORDER_STATUSES);
  if (!statuses.length) return { query: null };
  out.status = statuses.join(',');
  for (const k of ['fromDate', 'toDate'] as const) if (textOf(raw[k])) out[k] = textOf(raw[k]);
  return { query: out };
};

/** The SOB list's platform query (SobListQuery) */
export const sobListAsk = async (ctx: Ctx, raw: Row): Promise<PlatformListAsk> => {
  const q = oldListQuery(raw);
  const out: Row = {};
  if (q.search) out.q = q.search;
  const sort = sortAsk(raw, SOB_SORTS);
  if (sort) out.sort = sort;
  if (!(await commonRefs(ctx, q.filter, out))) return { query: null };
  const orderRefs = wantedOf(conditionsOn(q.filter, 'orderReceivedId'));
  if (orderRefs) {
    const ids = await idsFor(ctx, ordersReceived, orderRefs);
    if (!ids.length) return { query: null };
    out.orderId = ids.join(',');
  }
  const numbers = wantedOf(conditionsOn(q.filter, 'sobNo'));
  if (numbers) out.number = numbers.join(',');
  const statuses = statusesFor(docStatusesOf(conditionsOn(q.filter, 'salesOrderBookingStatus'), SOB_STATUSES, SOB_WORDS), recordOf(raw, q.filter), SOB_STATUSES);
  if (!statuses.length) return { query: null };
  out.status = statuses.join(',');
  for (const k of ['fromDate', 'toDate'] as const) if (textOf(raw[k])) out[k] = textOf(raw[k]);
  return { query: out };
};
