import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, SQL } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { groupBy } from '../../common/group-by';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, items, materialPlanningPolicies as p, plants, suppliers } from '../../db/schema';
import { assertBought, PURCHASED_ITEM_TYPES } from '../masters/domain/item-types';
import { ItemsService } from '../masters/items.service';
import { BuyingType, checkPolicy, LotSizing, policyFor, PolicyInput, PolicyRow, policyState, ReviewMethod, versionChange } from './domain/planning-policy-rules';
import { sameFigures, sheetNumbers, SheetRow, sheetValues } from './domain/planning-policy-sheet';
import { REORDER_RULE, STOCK_UPDATE } from './domain/reorder-rules';

const today = sql`(now() at time zone (select c.time_zone from companies c where c.id = ${qualified(p.companyId)}))::date`;
/**
 * The reorder levels: a live company-wide row of one item with a reorder point, in force today. The one test of that, so
 * a version waiting for its date, a plant's row or an item-type default is never read as a second level of an item
 */
export const LIVE_REORDER_RULE = and(
  eq(p.status, 'active'), isNull(p.plantId), isNotNull(p.itemId), isNotNull(p.reorderPoint),
  sql`${p.effectiveFrom} <= ${today} and (${p.effectiveTo} is null or ${p.effectiveTo} >= ${today})`,
) as SQL;

const num = (v: string | null) => (v === null ? null : Number(v));
export const policyRowOf = (r: typeof p.$inferSelect): PolicyRow => ({
  id: r.id, plantId: r.plantId, itemId: r.itemId, itemType: r.itemType, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, buyingType: r.buyingType as BuyingType | null,
  reorderPoint: num(r.reorderPoint), reorderQty: num(r.reorderQty), safetyStock: num(r.safetyStock), leadTimeDays: r.leadTimeDays, bufferDays: r.bufferDays, moq: num(r.moq), packMultiple: num(r.packMultiple),
  maxStock: num(r.maxStock), lotSizing: r.lotSizing as LotSizing | null, reviewMethod: r.reviewMethod as ReviewMethod | null, reviewDays: r.reviewDays, preferredSupplierId: r.preferredSupplierId, autoRequisition: r.autoRequisition,
});

/** Which rows of the list: a company's, an item's or a type's, a plant's; the rows in force or waiting unless the history is asked */
export interface PolicyListQuery { companyId?: string; itemId?: string; itemType?: string; plantId?: string; search?: string; history?: boolean }
const SAVED = ['plantId', 'itemId', 'itemType', 'buyingType', 'reorderPoint', 'reorderQty', 'maxStock', 'lotSizing', 'reviewMethod', 'reviewDays', 'safetyStock', 'leadTimeDays', 'bufferDays', 'moq', 'packMultiple', 'preferredSupplierId', 'autoRequisition', 'effectiveFrom', 'effectiveTo'] as const;
const text = (v: number | null) => (v === null ? null : String(v));

/** The one reader and writer of planning policies: what applies to an item on a day (policyFor); a change is a new version, never an overwrite */
@Injectable()
export class PlanningPolicyService {
  constructor(private readonly items: ItemsService, private readonly audit: AuditService) {}

  async of(ctx: Ctx, at: { companyId: string; plantId?: string | null; item: { id: string; itemType: string }; on?: string }) {
    const rows = await ctx.tx.select().from(p).where(and(eq(p.companyId, at.companyId), eq(p.status, 'active'), or(eq(p.itemId, at.item.id), eq(p.itemType, at.item.itemType))));
    return policyFor(rows.map(policyRowOf), { plantId: at.plantId ?? null, itemId: at.item.id, itemType: at.item.itemType, on: at.on ?? await this.today(ctx, at.companyId) });
  }

  /** The same for many items of a company today, with one query: the Buying List's */
  async forItems(ctx: Ctx, companyId: string, list: { id: string; itemType: string }[]) {
    const out = new Map<string, ReturnType<typeof policyFor>>();
    if (!list.length) return out;
    const rows = (await ctx.tx.select().from(p).where(and(eq(p.companyId, companyId), eq(p.status, 'active')))).map(policyRowOf);
    const on = await this.today(ctx, companyId);
    // Each item's rows found by its id and its type: the whole list is not read again for every item
    const byItem = groupBy(rows.filter((r) => r.itemId), (r) => r.itemId as string);
    const byType = groupBy(rows.filter((r) => !r.itemId), (r) => r.itemType as string);
    for (const item of list) out.set(item.id, policyFor([...byItem.get(item.id) ?? [], ...byType.get(item.itemType) ?? []], { plantId: null, itemId: item.id, itemType: item.itemType, on }));
    return out;
  }

  /**
   * The items of these plants bought for stock, not for the job (owner 2026-11-11): a Buying Type of common stock or
   * replenishment; with none set, the Floor tick (inks, glue). Job-specific wins over the tick. A job's MR line of such an
   * item holds what stock has, and what it lacks goes on the Low stock list, never to an RFQ of its own
   */
  async boughtForStock(ctx: Ctx, itemIds: string[], plantIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (!itemIds.length) return out;
    const list = await ctx.tx.select({ id: items.id, itemType: items.itemType, stockSection: items.stockSection }).from(items).where(inArray(items.id, itemIds));
    const companyIds = plantIds.length ? [...new Set((await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(inArray(plants.id, plantIds))).map((r) => r.companyId))] : [];
    const types = new Map<string, Set<BuyingType | null>>();
    for (const companyId of companyIds) {
      for (const [itemId, policy] of await this.forItems(ctx, companyId, list)) {
        const seen = types.get(itemId) ?? new Set<BuyingType | null>();
        seen.add(policy.buyingType ?? null);
        types.set(itemId, seen);
      }
    }
    for (const item of list) {
      const set = [...(types.get(item.id) ?? [])].filter((x): x is BuyingType => !!x);
      if (set.length ? set.some((t) => t !== 'job_specific') : item.stockSection === 'floor') out.add(item.id);
    }
    return out;
  }

  private async today(ctx: Ctx, companyId: string) {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    if (!company) throw new DomainError('Company not found', 404);
    return localToday(company.timeZone);
  }

  /** The rows of the companies in scope, by item or type, then plant, then start date (the latest first) */
  async list(ctx: Ctx, scope: 'all' | string[], q: PolicyListQuery = {}) {
    if (scope !== 'all' && !scope.length) return [];
    const words = q.search?.trim();
    const rows = await ctx.tx.select({ row: p, itemName: items.name, itemCode: items.code, uom: items.stockUom, plantName: plants.name, plantCode: plants.code, preferredSupplierName: suppliers.name, preferredSupplierCode: suppliers.code })
      .from(p).leftJoin(items, eq(items.id, p.itemId)).leftJoin(plants, eq(plants.id, p.plantId)).leftJoin(suppliers, eq(suppliers.id, p.preferredSupplierId))
      .where(and(
        q.history ? undefined : and(eq(p.status, 'active'), sql`(${p.effectiveTo} is null or ${p.effectiveTo} >= ${today})`), scope === 'all' ? undefined : inArray(p.companyId, scope), q.companyId ? eq(p.companyId, q.companyId) : undefined,
        q.itemId ? eq(p.itemId, q.itemId) : undefined, q.itemType ? eq(p.itemType, q.itemType) : undefined, q.plantId ? eq(p.plantId, q.plantId) : undefined,
        words ? or(ilike(items.name, likeText(words)), ilike(items.code, likeText(words)), ilike(p.itemType, likeText(words))) : undefined,
      ))
      .orderBy(sql`coalesce(${items.name}, ${p.itemType})`, plants.name, desc(p.effectiveFrom));
    const days = new Map<string, string>();
    for (const id of new Set(rows.map((r) => r.row.companyId))) days.set(id, await this.today(ctx, id));
    return rows.map((r) => ({ ...policyRowOf(r.row), companyId: r.row.companyId, status: r.row.status, state: policyState(r.row, days.get(r.row.companyId) as string), itemName: r.itemName, itemCode: r.itemCode, uom: r.uom, plantName: r.plantName, plantCode: r.plantCode, preferredSupplierName: r.preferredSupplierName, preferredSupplierCode: r.preferredSupplierCode }));
  }

  /**
   * A policy from its start date: a first row, a correction of the row that starts that day, or a new version that closes
   * the one in force the day before. One save at a time per item or type and plant, so dates can't overlap
   */
  async save(ctx: Ctx, actor: Principal | undefined, input: PolicyInput & { companyId: string }) {
    const plantId = input.plantId ?? null;
    if (actor) assertCan(actor, STOCK_UPDATE, plantId ? { companyId: input.companyId, plantId } : { companyId: input.companyId }, 'change planning policies');
    const v = checkPolicy(input, await this.today(ctx, input.companyId));
    await this.assertSubject(ctx, input.companyId, v);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`policy:${ctx.tenantId}:${input.companyId}:${plantId}:${v.itemId ?? v.itemType}`}, 0))`);
    const live = await ctx.tx.select().from(p).where(and(
      eq(p.companyId, input.companyId), eq(p.status, 'active'), plantId ? eq(p.plantId, plantId) : isNull(p.plantId), v.itemId ? eq(p.itemId, v.itemId) : eq(p.itemType, v.itemType as string),
    ));
    const change = versionChange(live.map(policyRowOf), v.effectiveFrom);
    const values = {
      plantId: v.plantId, itemId: v.itemId, itemType: v.itemType, buyingType: v.buyingType, reorderPoint: text(v.reorderPoint), reorderQty: text(v.reorderQty), safetyStock: text(v.safetyStock), leadTimeDays: v.leadTimeDays, bufferDays: v.bufferDays,
      moq: text(v.moq), packMultiple: text(v.packMultiple), maxStock: text(v.maxStock), lotSizing: v.lotSizing, reviewMethod: v.reviewMethod, reviewDays: v.reviewDays, preferredSupplierId: v.preferredSupplierId, autoRequisition: v.autoRequisition, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo,
    };
    if (change.kind === 'correct') {
      const before = policyRowOf(live.find((r) => r.id === change.id) as typeof p.$inferSelect);
      await ctx.tx.update(p).set({ ...values, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(p.id, change.id));
      await this.audit.record(ctx, { docType: REORDER_RULE, docId: change.id, action: 'update', changes: SAVED.filter((f) => before[f] !== v[f]).map((f) => ({ field: f, from: before[f], to: v[f] })) });
      return this.row(ctx, change.id);
    }
    if (change.kind === 'close') {
      await ctx.tx.update(p).set({ effectiveTo: change.closeOn, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(p.id, change.id));
      await this.audit.record(ctx, { docType: REORDER_RULE, docId: change.id, action: 'update', changes: [{ field: 'effectiveTo', from: null, to: change.closeOn }] });
    }
    const [{ id }] = await ctx.tx.insert(p).values({ tenantId: ctx.tenantId, companyId: input.companyId, ...values, createdBy: ctx.userId, updatedBy: ctx.userId }).returning({ id: p.id });
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'create', changes: SAVED.filter((f) => v[f] !== null && v[f] !== false).map((f) => ({ field: f, from: null, to: v[f] })) });
    return this.row(ctx, id);
  }

  /**
   * An uploaded sheet: every row checked and saved in this one transaction, a row that repeats another or says what is
   * already in force skipped, or repeated refused. Any refused row refuses the whole file (the caller's transaction rolls
   * back), naming each by its row number, so a file never half loads
   */
  async importRows(ctx: Ctx, actor: Principal | undefined, companyId: string, rows: SheetRow[]) {
    if (!rows.length) throw new DomainError('The file has no rows', 422);
    const today = await this.today(ctx, companyId);
    const parsed = rows.map((r) => ({ row: r.row, ...sheetValues(r.cells) }));
    const known = async (table: typeof items | typeof plants | typeof suppliers, codes: (string | null)[]) => {
      const wanted = [...new Set(codes.filter((c): c is string => !!c))];
      return new Map((wanted.length ? await ctx.tx.select({ id: table.id, code: table.code }).from(table as typeof items).where(inArray((table as typeof items).code, wanted)) : []).map((x) => [x.code as string, x.id]));
    };
    const itemIds = await known(items, parsed.map((r) => r.itemCode));
    const plantIds = await known(plants, parsed.map((r) => r.plantCode));
    const supplierIds = await known(suppliers, parsed.map((r) => r.supplierCode));
    const current = await this.list(ctx, [companyId]);
    const errors: string[] = [];
    const seen = new Set<string>();
    let saved = 0;
    let skipped = 0;
    for (const r of parsed) {
      try {
        const itemId = r.itemCode ? itemIds.get(r.itemCode) : null;
        const plantId = r.plantCode ? plantIds.get(r.plantCode) : null;
        const preferredSupplierId = r.supplierCode ? supplierIds.get(r.supplierCode) : null;
        if (itemId === undefined) throw new DomainError(`item ${r.itemCode} not found`, 422);
        if (plantId === undefined) throw new DomainError(`plant ${r.plantCode} not found`, 422);
        if (preferredSupplierId === undefined) throw new DomainError(`supplier ${r.supplierCode} not found`, 422);
        const input = { ...sheetNumbers(r.input), companyId, itemId, itemType: itemId ? null : r.input.itemType, plantId, preferredSupplierId, effectiveFrom: r.input.effectiveFrom ?? today };
        const key = `${itemId ?? input.itemType}|${plantId}|${input.effectiveFrom}`;
        if (seen.has(key)) throw new DomainError('this repeats an earlier row of the file', 422);
        seen.add(key);
        const v = checkPolicy(input, today);
        if (current.some((c) => c.state === 'in_force' && c.itemId === v.itemId && c.itemType === v.itemType && c.plantId === v.plantId && !r.input.effectiveFrom && sameFigures(c, v))) { skipped += 1; continue; }
        await this.save(ctx, actor, input);
        saved += 1;
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        errors.push(`Row ${r.row}: ${e.message}`);
      }
    }
    if (errors.length) throw new DomainError(`Nothing was loaded. ${errors.slice(0, 20).join('; ')}${errors.length > 20 ? `; and ${errors.length - 20} more` : ''}`, 422);
    return { saved, skipped };
  }

  /** Removed: its row stays, deleted, for the history */
  async remove(ctx: Ctx, actor: Principal | undefined, id: string) {
    const r = await this.row(ctx, id);
    if (actor) assertCan(actor, STOCK_UPDATE, r.plantId ? { companyId: r.companyId, plantId: r.plantId } : { companyId: r.companyId }, 'change planning policies');
    await ctx.tx.update(p).set({ status: 'deleted', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(p.id, id));
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'delete', changes: [{ field: 'status', from: 'active', to: 'deleted' }] });
    return r;
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(p).where(and(eq(p.id, id), eq(p.status, 'active'))).limit(1);
    if (!r) throw new DomainError('Policy not found (removed in the meantime?): reload the list', 404);
    return { ...policyRowOf(r), companyId: r.companyId };
  }

  private async assertSubject(ctx: Ctx, companyId: string, v: ReturnType<typeof checkPolicy>) {
    if (v.plantId) {
      const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).where(and(eq(plants.id, v.plantId), eq(plants.companyId, companyId))).limit(1);
      if (!plant) throw new DomainError('Plant not found in this company', 404);
    }
    if (v.itemId) assertBought(await this.items.get(ctx, v.itemId));
    if (v.itemType && !(PURCHASED_ITEM_TYPES as readonly string[]).includes(v.itemType)) throw new DomainError(`The item type is one of: ${PURCHASED_ITEM_TYPES.join(', ')}`, 422);
    if (v.preferredSupplierId) {
      const [supplier] = await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, v.preferredSupplierId)).limit(1);
      if (!supplier) throw new DomainError('Supplier not found', 404);
    }
  }
}
