import { asc, eq } from 'drizzle-orm';
import { readOnly } from '../../common/read-only';
import { seesPlant } from '../../common/plant-scope';
import { assertCan, can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { categories, companies, documents, paperTypes, plants } from '../../db/schema';
import { platformId } from '../compat-ids';
import { CompatError } from '../compat-http';
import { OLD_MAX_LIMIT } from '../compat-shapes';

/**
 * Shared by the S3 compat controllers (orders and production: masters, Order Received, SOB, ArtWork, Job Sheet, Job
 * Card, process steps, dispatch, shipping labels). Access only (who may, which plant, which page): no business rule.
 */

/** The work in the signed-in user's company context (writes) */
export const runAs = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>): Promise<T> =>
  db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);

/** The same, read only (lists and pages: PostgreSQL refuses any write in it) */
export const readAs = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>): Promise<T> =>
  db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));

/**
 * The caller holds `permission` at the plant a write is for, where the row has a plant but no document of its own to
 * check (a machine's maintenance, a CAPA, scrap). No plant given: the tenant's only plant; with several, the service
 * asks for one. A row of no plant (a machine set to none) is everyone's
 */
export const atPlant = async (ctx: Ctx, who: Principal, permission: string, plantId: string | null | undefined, doing: string) => {
  const all = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants);
  const plant = plantId ? all.find((p) => p.id === plantId) : all.length === 1 ? all[0] : null;
  if (plant) assertCan(who, permission, { companyId: plant.companyId, plantId: plant.id }, doing);
};

/**
 * A read limited to the plants where the user holds `permission` (owner 2026-12-31: plant scope on the manufacturing
 * lists): the lists show only those plants' rows (common/plant-scope inPlants) and a document of another plant is not
 * found (docOfType). A user holding it at every plant reads as before
 */
export const readInPlants = <T>(db: DbService, who: Principal, permission: string, work: (ctx: Ctx) => Promise<T>): Promise<T> =>
  db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
    const all = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants);
    const mine = all.filter((p) => can(who, permission, { companyId: p.companyId, plantId: p.id })).map((p) => p.id);
    return work(await readOnly(mine.length === all.length ? ctx : { ...ctx, plantIds: mine }));
  });

/**
 * A document id from the screens (legacy 24-hex or a full UUID) as the platform's, checked to be a document of that
 * type. Not found, or another type: the current app's 404 with `notFound`.
 */
export const docOfType = async (ctx: Ctx, id: unknown, docType: string | string[], notFound: string) => {
  const uuid = await platformId(ctx.tx, documents, id, notFound);
  const [row] = await ctx.tx.select({ docType: documents.docType, plantId: documents.plantId }).from(documents).where(eq(documents.id, uuid)).limit(1);
  const types = Array.isArray(docType) ? docType : [docType];
  // Another plant's document in a read limited to the user's plants: not found, as if it were not there
  if (!row || !types.includes(row.docType) || !seesPlant(ctx, row.plantId)) throw new CompatError(404, notFound);
  return uuid;
};

/**
 * docOfType, then the platform controller's own check: the caller holds `permission` for the document's company /
 * plant (the platform's "owned")
 */
export const ownedDoc = async (docs: DocumentService, ctx: Ctx, who: Principal, id: unknown, docType: string | string[], permission: string, notFound: string) => {
  const uuid = await docOfType(ctx, id, docType, notFound);
  const doc = await docs.get(ctx, uuid);
  assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
  return uuid;
};

/**
 * The plant a new document is made at. The current app has no plants: its documents are the factory's. Here: the plant
 * sent (plantId, a legacy id), else the one plant the user may do `permission` at when their right is limited to one
 * plant, else the tenant's only plant, else the first active plant (by company code, then plant code) where the user
 * may do it. Assumption for the owner (docs/compat-routes.md): a tenant with several plants takes its screens' new
 * documents at its first plant until the screens choose one.
 */
/** The plants this user may work at with this right, in the order plantFor chooses from */
export const plantsFor = async (ctx: Ctx, who: Principal, permission: string) => {
  const rows = await ctx.tx.select({ id: plants.id, name: plants.name, companyId: plants.companyId }).from(plants)
    .innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.status, 1)).orderBy(asc(companies.code), asc(plants.code));
  return rows.filter((p) => can(who, permission, { companyId: p.companyId, plantId: p.id })).map(({ id, name }) => ({ id, name }));
};

export const plantFor = async (ctx: Ctx, who: Principal, permission: string, given?: unknown): Promise<string> => {
  // A plant the screen sends is checked as any other: the right must be held there (owner 2026-11-09, the ERP check)
  if (given !== undefined && given !== null && given !== '') {
    const id = await platformId(ctx.tx, plants, given, 'Plant not found');
    const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, id)).limit(1);
    assertCan(who, permission, { companyId: plant.companyId, plantId: id }, 'work at this plant');
    return id;
  }
  const rows = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants)
    .innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.status, 1)).orderBy(asc(companies.code), asc(plants.code));
  const allowed = rows.filter((p) => can(who, permission, { companyId: p.companyId, plantId: p.id }));
  if (!allowed.length) {
    if (!rows.length) throw new CompatError(400, 'No plant is set up yet');
    throw new CompatError(403, `You do not have the right to do this (${permission})`);
  }
  return allowed[0].id;
};

/**
 * Paging for a platform list that takes one (orders, SOBs, ArtWorks, Job Sheets, Job Cards, process steps): the
 * screens' page and limit as they send them, up to the current app's largest page (100000), in one query
 */
export const oldPaging = (query: { page?: unknown; limit?: unknown }, fallbackLimit = 10) => {
  const one = (v: unknown) => (Array.isArray(v) ? v[0] : v);
  const page = Math.max(1, Math.floor(Number(one(query.page)) || 1));
  const limit = Math.min(OLD_MAX_LIMIT, Math.max(1, Math.floor(Number(one(query.limit)) || fallbackLimit)));
  return { page, limit, offset: (page - 1) * limit };
};

/** A text query value (the first when sent twice) */
export const textOf = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

/**
 * The current app's record `status` of a document: 1 live, 3 cancelled (its list's Cancel and the Cancelled Records
 * screen). The platform keeps one status: cancelled is status 3 here, anything else 1.
 */
export const recordStatus = (platformStatus: string | null | undefined): number => (platformStatus === 'cancelled' ? 3 : 1);

/**
 * A list's toolbar as the screens send it (owner 2026-11-09, one list look): its search, its category and paper type (the
 * screens' ids; one that is not found is refused, never ignored), and its column sort (?sort=field or -field)
 */
export const listAsked = async (ctx: Ctx, query: Record<string, unknown>) => {
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return {
    q: text(query.q),
    categoryId: text(query.categoryId) ? await platformId(ctx.tx, categories, query.categoryId, 'Category not found') : undefined,
    paperTypeId: text(query.paperTypeId) ? await platformId(ctx.tx, paperTypes, query.paperTypeId, 'Paper type not found') : undefined,
    sort: text(query.sort),
  };
};
