import { DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Principal } from '../../core/authz/authz';
import type { Ctx, DbService, Tx } from '../../db/db.service';
import { mainPlant } from '../../core/org/main-plant';
import { items, storageLocations, suppliers, users } from '../../db/schema';
import { readFor } from '../../common/read-only';
import type { UnitBook } from '../../modules/masters/domain/units';
import { unitsOf } from '../../modules/masters/unit-views';
import { CompatError } from '../compat-http';
import { legacyId, platformId } from '../compat-ids';
import { collectPages, OldPage } from '../compat-shapes';

/**
 * What every S2 (inventory) compat controller shares (no business rule here: lookups and shapes only).
 *
 *   run(db, who, work) / read(db, who, work)   the signed-in user's unit of work (read: a read-only transaction)
 *   L(uuid)                                    a platform id as the screens keep it (24 hex); null / undefined kept
 *   idIn(tx, table, value, 'X not found')      an id the screens send (24 hex, a full UUID, or a populated { _id })
 *                                              as the platform's UUID; optionalIdIn: null when none is given
 *   refId(value)                               the id text of a value the screens send populated or not
 *   defaultOrg(ctx)                            the organisation of a current-app document (it has no companies or
 *                                              plants): the tenant's first active company and plant by code, and that
 *                                              plant's first active store
 *   people(ctx, ids) / person(map, id)         users as the current app populates them: { _id, name, userName }
 *   supplierRefs(ctx, ids)                     suppliers as populated refs: { _id, supplierName, supplierCode, email … }
 *   pageOf(query, fetch)                       a platform list read in pages of 200 for any limit the screens ask
 */

export const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>): Promise<T> => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
export const read = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>): Promise<T> => readFor(db, who, work);

/** A platform id as the screens keep it (its legacy id); anything else as it is */
export const L = (value: string | null | undefined): string | null => (value === null || value === undefined ? null : (legacyId(value) as string));

type WithId = PgTable & { id: AnyPgColumn };

/** The id text of a value the screens send populated ({ _id, … }) or not */
export const refId = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const v = value as { _id?: unknown; id?: unknown; value?: unknown };
    const inner = v._id ?? v.id ?? v.value;
    return typeof inner === 'string' ? inner : null;
  }
  return null;
};

/** An id the screens send as the platform's UUID of a row of `table` (the current app's 404 when there is none) */
export const idIn = (tx: Tx, table: WithId, value: unknown, notFound = 'Not found'): Promise<string> => platformId(tx, table, refId(value) ?? '', notFound);

/** The same, null when none is given */
export const optionalIdIn = async (tx: Tx, table: WithId, value: unknown, notFound = 'Not found'): Promise<string | null> => (refId(value) === null ? null : idIn(tx, table, value, notFound));

export interface DefaultOrg { companyId: string; plantId: string; storeId: string | null }

/**
 * Where a current-app document goes on the platform: the current app has one company and no plants, so its documents
 * are the tenant's first active company's (by code), at that company's first active plant (by code); its store is
 * that plant's first active storage location of kind store (by code)
 */
export const defaultOrg = async (ctx: Ctx): Promise<DefaultOrg> => {
  const p = await mainPlant(ctx);
  if (!p) throw new CompatError(400, 'No plant is set up yet');
  const [s] = await ctx.tx.select({ id: storageLocations.id }).from(storageLocations)
    .where(and(eq(storageLocations.plantId, p.plantId), eq(storageLocations.status, 1), eq(storageLocations.kind, 'store'), eq(storageLocations.isGroup, false)))
    .orderBy(asc(storageLocations.code)).limit(1);
  return { companyId: p.companyId, plantId: p.plantId, storeId: s?.id ?? null };
};

export interface PersonRef { _id: string; id: string; name: string | null; userName: string | null }

const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))];

/** Users by id as the current app populates them ({ _id, name }) */
export const people = async (ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, PersonRef>> => {
  const list = uniq(ids);
  const out = new Map<string, PersonRef>();
  if (!list.length) return out;
  const rows = await ctx.tx.select({ id: users.id, name: users.name, userName: users.userName }).from(users).where(inArray(users.id, list));
  for (const r of rows) out.set(r.id, { _id: L(r.id) as string, id: L(r.id) as string, name: r.name, userName: r.userName });
  return out;
};

/** One user of a people() map, or the id alone when not found; null for none */
export const person = (map: Map<string, PersonRef>, id: string | null | undefined): PersonRef | null => {
  if (!id) return null;
  return map.get(id) ?? { _id: L(id) as string, id: L(id) as string, name: null, userName: null };
};

export interface SupplierRef { _id: string; id: string; supplierName: string; supplierCode: string | null; email: string | null; phoneNo: string | null; gstNo: string | null; state: string | null }

/** Suppliers by id as the current app populates them on a document (supplierName, supplierCode …) */
export const supplierRefs = async (ctx: Ctx, ids: (string | null | undefined)[]): Promise<Map<string, SupplierRef>> => {
  const list = uniq(ids);
  const out = new Map<string, SupplierRef>();
  if (!list.length) return out;
  const rows = await ctx.tx.select().from(suppliers).where(inArray(suppliers.id, list));
  for (const r of rows as Array<Record<string, unknown> & { id: string; name: string }>) {
    out.set(r.id, {
      _id: L(r.id) as string, id: L(r.id) as string, supplierName: r.name, supplierCode: (r.code as string) ?? null, email: (r.email as string) ?? null,
      phoneNo: (r.phone as string) ?? null, gstNo: (r.gstin as string) ?? null, state: (r.state as string) ?? null,
    });
  }
  return out;
};

/** Item ids by their legacy id, type and name (the current app's lines name their item by these) */
export const itemRows = async (ctx: Ctx, ids: (string | null | undefined)[]) => {
  const list = uniq(ids);
  if (!list.length) return new Map<string, { id: string; code: string; itemType: string; name: string; stockUom: string }>();
  const rows = await ctx.tx.select({ id: items.id, code: items.code, itemType: items.itemType, name: items.name, stockUom: items.stockUom }).from(items).where(inArray(items.id, list));
  return new Map(rows.map((r) => [r.id, r]));
};

/** The item master of this type and name (spaces and case aside), if there is one */
export const itemByName = async (ctx: Ctx, itemType: string, name: string) => {
  const [row] = await ctx.tx.select({ id: items.id, code: items.code, itemType: items.itemType, name: items.name, stockUom: items.stockUom }).from(items)
    .where(and(eq(items.itemType, itemType), eq(items.hasVariants, false), sql`lower(trim(${items.name})) = lower(trim(${name}))`)).orderBy(asc(items.code)).limit(1);
  return row ?? null;
};

/** A platform list page for any limit the screens ask (pages of 200 read one after the other) */
export const pageOf = <T>(query: { page?: unknown; limit?: unknown }, fetch: (page: number, limit: number) => Promise<OldPage<T>>) => collectPages(query, fetch);

/** A date as the current app sends it ('2026-10-31', '2026-10-31T00:00:00.000Z', a Date): the local day 'YYYY-MM-DD' */
export const dayOf = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE });
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? text : d.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE });
};

/** What a current-app document line says about its item: the master's id (Paper / InkAndChemical), its type, name, unit */
export interface OldItemRef {
  item?: unknown; itemId?: unknown; itemType?: unknown; itemName?: unknown; unit?: unknown; uom?: unknown;
  /** A typed paper line's own details (the current MR form's paper fields): its quality, GSM and sheet size in inches */
  paperType?: unknown; gsm?: unknown; length?: unknown; width?: unknown;
}

/** A typed paper line's details as the item master's paper attributes, when the line gives its GSM (none: undefined) */
const paperAttributes = (line: OldItemRef, name: string): Record<string, unknown> | undefined => {
  const gsm = Number(line.gsm);
  if (!Number.isFinite(gsm) || gsm <= 0) return undefined;
  const inches = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  const quality = typeof line.paperType === 'string' && line.paperType.trim() ? line.paperType.trim() : name;
  return { quality, gsm: Math.round(gsm), widthIn: inches(line.width), lengthIn: inches(line.length) };
};

/**
 * The platform item a current-app line is for (the platform keeps one item master; the current app's lines may name a
 * typed item that is in no master): the master's id when given (`item` / `itemId`: a Paper or InkAndChemical id, the
 * platform's item of type paper / ink), else the item master of that type and name (spaces and case aside); else, with
 * `create`, a new item of that type, name and stock unit made through the item master's own checks (ItemsService.create:
 * a paper needs its quality and GSM, so a typed paper is refused there). Owner question (docs/compat-routes.md): items
 * typed on an MR / PO line become masters; the current app kept them on the line only.
 */
/**
 * A unit as the current app keeps it (uom.js: Nos = Pcs): the current screens send "Nos" for pieces, the current app
 * stores Pcs (S5c). A spelling of Nos or Pcs on Master › Units ("unit", "each", "no") is Pcs; every other unit as it is
 */
export const oldUnitOf = (units: UnitBook, unit: string | undefined): string | undefined => {
  const code = unit ? units.find(unit)?.code : undefined;
  return code === 'Nos' || code === 'Pcs' ? 'Pcs' : unit;
};

/** A unit the screens send, as the unit it means here: "Nos" for an item kept in Pcs is Pcs (Nos = Pcs, the current app) */
export const sameCountUnit = (units: UnitBook, given: string | undefined | null, kept: string | undefined | null): string | undefined => {
  if (!given) return undefined;
  return kept && oldUnitOf(units, given) === oldUnitOf(units, kept) ? kept : given;
};

export const resolveItem = async (
  ctx: Ctx,
  itemsService: { create(ctx: Ctx, input: { itemType?: string; name?: string; stockUom?: string; attributes?: Record<string, unknown>; reason?: string | null }): Promise<{ id: string }> },
  line: OldItemRef,
  /** create: make it when no item of that type and name exists; madeFor: the line it was typed on ('an MR line' …) */
  options: { create?: boolean; at?: string; madeFor?: string } = {},
): Promise<string> => {
  const at = options.at ? `${options.at}: ` : '';
  const given = refId(line.item) ?? refId(line.itemId);
  if (given) return platformId(ctx.tx, items, given, `${at}Item not found`);
  const itemType = typeof line.itemType === 'string' && line.itemType ? line.itemType : 'other';
  // Kept exactly as typed (only the spaces around it dropped): matched to a master spaces and case aside
  const typed = typeof line.itemName === 'string' ? line.itemName.trim() : '';
  const name = typed;
  if (!name) throw new CompatError(400, `${at}Item name is required`);
  const found = await itemByName(ctx, itemType, name);
  if (found) return found.id;
  if (!options.create) throw new CompatError(404, `${at}${name} is not in the item master`);
  const unit = oldUnitOf(await unitsOf(ctx), typeof line.unit === 'string' && line.unit ? line.unit : typeof line.uom === 'string' && line.uom ? line.uom : undefined);
  // A typed paper is made with the details its line gives (quality, GSM, size); without them the master refuses it
  const attributes = itemType === 'paper' ? paperAttributes(line, name) : undefined;
  // Marked as the data move marks the goods the current app keeps without a master (its first change document says so)
  const reason = `Made for ${options.madeFor || 'a document line'}: a ${itemType} typed without a master (as the current app keeps it)`;
  return (await itemsService.create(ctx, { itemType, name: typed, stockUom: unit, reason, ...(attributes ? { attributes } : {}) })).id;
};
