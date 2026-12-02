import { LIVE_REORDER_RULE } from '../../../modules/stock/planning-policy.service';
import { and, arrayContains, asc, between, eq, inArray, ne, SQL, sql } from 'drizzle-orm';
import { likeText } from '../../../common/like';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Ctx, Tx } from '../../../db/db.service';
import { mainPlant } from '../../../core/org/main-plant';
import { materialPlanningPolicies, items, itemAttributes, itemTaxes, itemTaxTemplates, itemUoms, itemVariantAttributes, suppliers } from '../../../db/schema';
import { DEFAULT_TIME_ZONE, localToday } from '../../../common/local-dates';
import { LEGACY_ID, legacyRange, UUID } from '../../compat-ids';
import { conditionsOn } from '../../compat-shapes';
import { people, PersonRef, refId } from '../shared';
import type { DuplicateCandidate, ItemRecord, SupplierRecord } from './old-masters';

/**
 * The masters' lookups for the compat routes (reads only, in the caller's transaction): whole supplier and item
 * records by id for the answers (the platform lists give light rows), the current app's word-by-word dropdown search,
 * and the other suppliers for the duplicate check. Which rows a list holds, and in what order, is the platform list's.
 */

type WithId = PgTable & { id: AnyPgColumn };

/** The ids the screens send (24 hex, a full UUID, a populated { _id }) that are rows of `table`; others left out */
export const knownIds = async (tx: Tx, table: WithId, values: unknown[]): Promise<string[]> => {
  const out: string[] = [];
  for (const v of values) {
    const text = (refId(v) ?? '').trim().toLowerCase();
    if (UUID.test(text)) { out.push(text); continue; }
    if (!LEGACY_ID.test(text)) continue;
    const [low, high] = legacyRange(text);
    const [row] = await tx.select({ id: table.id }).from(table).where(between(table.id, low, high)).limit(1);
    if (row) out.push(row.id as string);
  }
  return [...new Set(out)];
};

/** The ids a list's MongoDB-style filter names ({ _id: { $in: [...] } } / { _id: x }), or null when it names none */
export const filterIds = (filter: unknown): unknown[] | null => {
  const c = conditionsOn(filter, '_id');
  if (c.in) return c.in;
  if (c.eq !== undefined) return [c.eq];
  return null;
};

const creators = (ctx: Ctx, rows: { createdBy: string | null }[]): Promise<Map<string, PersonRef>> => people(ctx, rows.map((r) => r.createdBy));

/** Whole supplier records, in the order of `ids`, with who made each */
export const supplierRecords = async (ctx: Ctx, ids: string[]): Promise<{ record: SupplierRecord; createdBy: PersonRef | null }[]> => {
  if (!ids.length) return [];
  const rows = await ctx.tx.select().from(suppliers).where(inArray(suppliers.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const who = await creators(ctx, rows);
  return ids.filter((id) => byId.has(id)).map((id) => {
    const record = byId.get(id) as SupplierRecord;
    return { record, createdBy: record.createdBy ? who.get(record.createdBy) ?? null : null };
  });
};

/** Whole item records with their purchase units, in the order of `ids`, with who made each */
export const itemRecords = async (ctx: Ctx, ids: string[]): Promise<{ record: ItemRecord; createdBy: PersonRef | null }[]> => {
  if (!ids.length) return [];
  // The screens' company (the main plant's): its reorder levels are the items' minimum stock
  const companyId = (await mainPlant(ctx))?.companyId ?? null;
  const [rows, uoms, levels, taxes, values] = await Promise.all([
    ctx.tx.select().from(items).where(inArray(items.id, ids)),
    ctx.tx.select({ itemId: itemUoms.itemId, uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(inArray(itemUoms.itemId, ids)).orderBy(asc(itemUoms.uom)),
    companyId ? ctx.tx.select({ itemId: materialPlanningPolicies.itemId, reorderLevel: materialPlanningPolicies.reorderPoint, reorderQty: materialPlanningPolicies.reorderQty }).from(materialPlanningPolicies)
      .where(and(eq(materialPlanningPolicies.companyId, companyId), inArray(materialPlanningPolicies.itemId, ids), LIVE_REORDER_RULE)) : Promise.resolve([]),
    // Its taxes rows (ERPNext Item.taxes) and a paper's quality and mill values (Master › Item Attribute)
    ctx.tx.select({ itemId: itemTaxes.itemId, itemTaxTemplateId: itemTaxes.itemTaxTemplateId, validFrom: itemTaxes.validFrom, title: itemTaxTemplates.title, gstRate: itemTaxTemplates.gstRate, disabled: itemTaxTemplates.disabled })
      .from(itemTaxes).innerJoin(itemTaxTemplates, eq(itemTaxTemplates.id, itemTaxes.itemTaxTemplateId)).where(inArray(itemTaxes.itemId, ids)).orderBy(asc(itemTaxes.lineNo)),
    ctx.tx.select({ itemId: itemVariantAttributes.itemId, field: itemAttributes.paperField, valueId: itemVariantAttributes.attributeValueId }).from(itemVariantAttributes)
      .innerJoin(itemAttributes, eq(itemAttributes.id, itemVariantAttributes.attributeId)).where(and(inArray(itemVariantAttributes.itemId, ids), inArray(itemAttributes.paperField, ['quality', 'mill']))),
  ]);
  const today = localToday(DEFAULT_TIME_ZONE);
  const rateToday = (id: string) => taxes.filter((t) => t.itemId === id && !t.disabled && (t.validFrom === null || t.validFrom <= today)).sort((a, b) => (b.validFrom ?? '').localeCompare(a.validFrom ?? ''))[0];
  const levelOf = new Map(levels.map((l) => [l.itemId, { reorderLevel: Number(l.reorderLevel), reorderQty: Number(l.reorderQty) }]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const who = await creators(ctx, rows);
  return ids.filter((id) => byId.has(id)).map((id) => {
    const row = byId.get(id) as typeof items.$inferSelect;
    const today = rateToday(id);
    const record: ItemRecord = {
      ...row, purchaseUoms: uoms.filter((u) => u.itemId === id).map((u) => ({ uom: u.uom, factor: Number(u.factor) })), stockLevel: levelOf.get(id) ?? null,
      taxes: taxes.filter((t) => t.itemId === id).map((t) => ({ itemTaxTemplateId: t.itemTaxTemplateId, validFrom: t.validFrom, title: t.title, gstRate: Number(t.gstRate) })),
      gstRate: today ? Number(today.gstRate) : null,
      qualityValueId: values.find((v) => v.itemId === id && v.field === 'quality')?.valueId ?? null,
      millValueId: values.find((v) => v.itemId === id && v.field === 'mill')?.valueId ?? null,
    };
    return { record, createdBy: row.createdBy ? who.get(row.createdBy) ?? null : null };
  });
};

/** The platform list's status filter: undefined active, '0' inactive, 'all' every row */
const statusWhere = (column: AnyPgColumn, status: string | undefined): SQL | undefined => (status === 'all' ? undefined : eq(column, status === '0' ? 0 : 1));

const containsAll = (haystack: SQL, words: string[]): SQL[] => words.map((w) => sql`${haystack} ilike ${likeText(w)}`);

/**
 * A dropdown search as the current app's (BaseService.wordSearchFilter): every word in one of the searched fields
 * (suppliers and vendors: name, code, mailing name, email, GSTIN), sorted by name
 */
export const searchSupplierIds = async (ctx: Ctx, words: string[], { status, role, limit }: { status: string | undefined; role: 'material' | 'tooling'; limit: number }) => {
  const haystack = sql`concat_ws(' ', ${suppliers.name}, ${suppliers.code}, ${suppliers.mailingName}, ${suppliers.email}, ${suppliers.gstin})`;
  const rows = await ctx.tx.select({ id: suppliers.id }).from(suppliers)
    .where(and(statusWhere(suppliers.status, status), arrayContains(suppliers.roles, [role]), ...containsAll(haystack, words)))
    .orderBy(asc(suppliers.name), asc(suppliers.code)).limit(limit);
  return rows.map((r) => r.id);
};

/**
 * The same for items of one type: paper by its name (quality, GSM, mill), code, finish and size ("23x36"); ink &
 * chemical by its name, code and quality; sorted by name
 */
export const searchItemIds = async (ctx: Ctx, itemType: 'paper' | 'ink', words: string[], { status, limit }: { status: string | undefined; limit: number }) => {
  const haystack = itemType === 'paper'
    ? sql`concat_ws(' ', ${items.name}, ${items.code}, ${items.attributes}->>'finish', (${items.attributes}->>'widthIn') || 'x' || (${items.attributes}->>'lengthIn'))`
    : sql`concat_ws(' ', ${items.name}, ${items.code}, ${items.attributes}->>'materialQuality')`;
  const rows = await ctx.tx.select({ id: items.id }).from(items)
    .where(and(eq(items.itemType, itemType), eq(items.hasVariants, false), statusWhere(items.status, status), ...containsAll(haystack, words)))
    .orderBy(asc(items.name), asc(items.code)).limit(limit);
  return rows.map((r) => r.id);
};

/** The other suppliers (active and inactive) for the duplicate check, ids as the screens keep them */
export const duplicateCandidates = async (ctx: Ctx, exceptId: string | null): Promise<DuplicateCandidate[]> => {
  const rows = await ctx.tx.select({
    id: suppliers.id, name: suppliers.name, code: suppliers.code, gstin: suppliers.gstin, pan: suppliers.pan, phone: suppliers.phone,
    contactPhone: suppliers.contactPhone, email: suppliers.email, contactEmail: suppliers.contactEmail, status: suppliers.status,
  }).from(suppliers).where(exceptId ? ne(suppliers.id, exceptId) : undefined).orderBy(asc(suppliers.name));
  return rows;
};
