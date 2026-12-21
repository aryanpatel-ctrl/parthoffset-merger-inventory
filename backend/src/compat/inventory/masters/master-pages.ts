import type { Ctx } from '../../../db/db.service';
import { itemGroups, items, suppliers } from '../../../db/schema';
import { optionalIdIn } from '../shared';
import type { ItemsService } from '../../../modules/masters/items.service';
import type { SuppliersService } from '../../../modules/masters/suppliers.service';
import { collectPages, oldListQuery, OldPage } from '../../compat-shapes';
import type { PersonRef } from '../shared';
import { filterIds, itemRecords, knownIds, searchItemIds, searchSupplierIds, supplierRecords } from './masters-reader';
import { dropdownStatus, ItemRecord, listStatus, searchWords, SupplierRecord } from './old-masters';

/**
 * The current app's list, /dropdown and by-item-types answers of the supplier, vendor, paper and ink & chemical
 * masters, from the platform's lists (which rows, in what order: by name) and the whole records of those rows.
 *
 *   list      GET /<master>?page&limit&search&status&filter  → { data, pagination } (any limit: pages of 200 read in
 *             turn); search → the platform list's q (supplier: code, name, GSTIN; item: code, name); ?filter's
 *             { _id: { $in } } read as those rows; sort, searchFields and join are not read (the platform sorts by name)
 *   dropdown  GET /<master>/dropdown?status&search&ids&limit   → the rows as a plain array (up to 5000, as the current
 *             app): ?ids=a,b those rows (active unless ?status=all); ?search= word by word (masters-reader.ts)
 */

type Row = Record<string, unknown>;
const DROPDOWN_MAX = 5000;
const dropdownLimit = (limit: unknown) => {
  const n = parseInt(String(limit ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, DROPDOWN_MAX) : DROPDOWN_MAX;
};
const statusOk = (status: string | undefined) => (s: number) => (status === 'all' ? true : status === '0' ? s === 0 : s === 1);
const idList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : []).map((s) => s.trim()).filter(Boolean);
const onePage = <T>(rows: T[]): OldPage<T> => ({ data: rows, pagination: { total: rows.length, page: 1, limit: Math.max(rows.length, 1), totalPages: rows.length ? 1 : 0, hasNextPage: false, hasPrevPage: false } });

type MapSupplier = (r: SupplierRecord, createdBy: PersonRef | null) => Row;
type MapItem = (r: ItemRecord, createdBy: PersonRef | null) => Row;

const suppliersOut = async (ctx: Ctx, ids: string[], map: MapSupplier) => (await supplierRecords(ctx, ids)).map((x) => map(x.record, x.createdBy));
const itemsOut = async (ctx: Ctx, ids: string[], map: MapItem) => (await itemRecords(ctx, ids)).map((x) => map(x.record, x.createdBy));

// ---------------------------------------------------------------- suppliers and vendors (by role)

/** A role, or null: every supplier (the merged Supplier screen's All tab) */
export type PartyRole = 'material' | 'tooling' | 'job_work' | null;
const hasRole = (role: PartyRole) => (roles: string[]) => !role || roles.includes(role);

export const partyPage = async (ctx: Ctx, svc: SuppliersService, query: Row, role: PartyRole, map: MapSupplier): Promise<OldPage<Row>> => {
  const q = oldListQuery(query);
  const status = listStatus(q.status);
  const named = filterIds(q.filter);
  if (named) {
    const records = (await supplierRecords(ctx, await knownIds(ctx.tx, suppliers, named))).filter((x) => hasRole(role)(x.record.roles) && statusOk(status)(x.record.status));
    return onePage(records.map((x) => map(x.record, x.createdBy)));
  }
  return collectPages<Row>({ page: q.page, limit: q.limit }, async (page, limit) => {
    const got = await svc.list(ctx, { q: q.search || undefined, role: role ?? undefined, status, page: String(page), limit: String(limit) });
    return { data: await suppliersOut(ctx, got.data.map((r) => r.id), map), pagination: got.pagination };
  });
};

export const partyDropdown = async (ctx: Ctx, svc: SuppliersService, query: Row, role: 'material' | 'tooling', map: MapSupplier): Promise<Row[]> => {
  const status = dropdownStatus(query.status);
  const limit = dropdownLimit(query.limit);
  const ids = idList(query.ids);
  if (ids.length) {
    const records = (await supplierRecords(ctx, await knownIds(ctx.tx, suppliers, ids))).filter((x) => x.record.roles.includes(role) && statusOk(status)(x.record.status));
    return records.slice(0, limit).map((x) => map(x.record, x.createdBy));
  }
  const words = searchWords(query.search);
  if (words.length) return suppliersOut(ctx, await searchSupplierIds(ctx, words, { status, role, limit }), map);
  const page = await collectPages({ page: 1, limit }, async (p, l) => {
    const got = await svc.list(ctx, { role, status, page: String(p), limit: String(l) });
    return { data: got.data.map((r) => r.id), pagination: got.pagination };
  });
  return suppliersOut(ctx, page.data, map);
};

/**
 * GET /supplier/by-item-types?itemTypes=a,b&status=1: the material suppliers of any of those item types (none given:
 * every one), sorted by name, up to ?limit (500); status none / all: active and inactive, as the current app
 */
export const byItemTypes = async (ctx: Ctx, svc: SuppliersService, query: Row, map: MapSupplier): Promise<Row[]> => {
  const types = [...new Set(idList(query.itemTypes))];
  const status = listStatus(query.status);
  const limit = parseInt(String(query.limit ?? ''), 10) > 0 ? parseInt(String(query.limit), 10) : 500;
  const found = new Map<string, { id: string; name: string; code: string }>();
  for (const itemType of types.length ? types : [undefined]) {
    const page = await collectPages({ page: 1, limit }, (p, l) => svc.list(ctx, { itemType, role: 'material', status, page: String(p), limit: String(l) }));
    page.data.forEach((r) => found.set(r.id, r));
  }
  const ordered = [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.code.localeCompare(b.code)).slice(0, limit);
  return suppliersOut(ctx, ordered.map((r) => r.id), map);
};

// ---------------------------------------------------------------- items (paper, ink & chemical)

/**
 * The list. Besides the current app's words: ?itemGroup= an item group (its whole branch) and ?template= a template (its
 * variants: every size of one quality, GSM and mill; report 2026-12-01). Templates themselves are never listed here (a
 * picker never offers one): their own list is Master › Item Templates
 */
export const itemPage = async (ctx: Ctx, svc: ItemsService, query: Row, type: 'paper' | 'ink', map: MapItem): Promise<OldPage<Row>> => {
  const q = oldListQuery(query);
  const status = listStatus(q.status);
  const named = filterIds(q.filter);
  if (named) {
    const records = (await itemRecords(ctx, await knownIds(ctx.tx, items, named))).filter((x) => x.record.itemType === type && statusOk(status)(x.record.status));
    return onePage(records.map((x) => map(x.record, x.createdBy)));
  }
  const groupId = query.itemGroup ? await optionalIdIn(ctx.tx, itemGroups, query.itemGroup, 'Item group not found') : null;
  const variantOf = query.template ? await optionalIdIn(ctx.tx, items, query.template, 'Template not found') : null;
  return collectPages<Row>({ page: q.page, limit: q.limit }, async (page, limit) => {
    const got = await svc.list(ctx, { type, q: q.search || undefined, status, page: String(page), limit: String(limit), groupId, variantOf });
    return { data: await itemsOut(ctx, got.data.map((r) => r.id), map), pagination: got.pagination };
  });
};

export const itemDropdown = async (ctx: Ctx, svc: ItemsService, query: Row, type: 'paper' | 'ink', map: MapItem): Promise<Row[]> => {
  const status = dropdownStatus(query.status);
  const limit = dropdownLimit(query.limit);
  const ids = idList(query.ids);
  if (ids.length) {
    const records = (await itemRecords(ctx, await knownIds(ctx.tx, items, ids))).filter((x) => x.record.itemType === type && statusOk(status)(x.record.status));
    return records.slice(0, limit).map((x) => map(x.record, x.createdBy));
  }
  const words = searchWords(query.search, type === 'paper' ? ['gsm'] : []);
  if (words.length) return itemsOut(ctx, await searchItemIds(ctx, type, words, { status, limit }), map);
  const page = await collectPages({ page: 1, limit }, async (p, l) => {
    const got = await svc.list(ctx, { type, status, page: String(p), limit: String(l) });
    return { data: got.data.map((r) => r.id), pagination: got.pagination };
  });
  return itemsOut(ctx, page.data, map);
};
