import { SettingsService } from '../../core/settings/settings.service';
import { MR_RESERVING } from './domain/mr-rules';
import { assertMaxAbove } from './domain/planning-policy-rules';
import { LIVE_REORDER_RULE, PlanningPolicyService, policyRowOf } from './planning-policy.service';
import { localToday } from '../../common/local-dates';
import { JOB_DEMAND } from './reservation.service';
import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { ALL, assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, materialPlanningPolicies, items, plants } from '../../db/schema';
import { unitsOf } from '../masters/unit-views';
import { ItemsService } from '../masters/items.service';
import { assertBought, buyLot } from '../masters/domain/item-types';
import { roundTo } from '../../common/numbers';
import { addDays } from '../../common/local-dates';
import { checkRuleValues, DEFAULT_LEAD_DAYS, DEFAULT_LEAD_TIME_DAYS, REORDER_RULE, STOCK_READ, STOCK_UPDATE, isLow, lotQty, lowStockOrder, MAX_REORDER_QUANTITY, severityOf } from './domain/reorder-rules';
import { MrService } from './mr.service';
import { ItemProjection, ProjectedStockService } from './projected-stock.service';

/** Reading reorder levels and the low-stock list: the stock right; changing a level: its update right (the current app's inventoryStock_*) */
export { REORDER_RULE, STOCK_READ, STOCK_UPDATE };

/**
 * Who may see one item's projected stock: the stock readers and whoever raises, reads or reviews MRs (the MR form's
 * hint), as the current app's GET /inventory/reorder/projected (inventoryStock_read is our stock_read). Any one of
 * them on the route; for the company asked about in the controller
 */
export const PROJECTED_READERS = [STOCK_READ, 'materialRequisition_read', 'materialRequisition_create', 'materialRequisition_approve'];

export interface ReorderRuleInput { companyId?: string; itemId?: string; reorderLevel?: number; reorderQty?: number; leadTimeDays?: number }
/** departmentId: the requesting department of the MR (the current app raises them for its Store department) */

/**
 * The companies whose reorder levels a user sees: wherever they hold one of the rights. A rule is for the whole
 * company, so a right at one of its plants is enough to see it ('all': every company of the tenant)
 */
export const companiesWith = (who: Pick<Principal, 'grants'>, permissions: string[]): 'all' | string[] => {
  const held = who.grants.filter((g) => permissions.includes(g.permission) || g.permission === ALL);
  if (held.some((g) => !g.companyId)) return 'all';
  return [...new Set(held.map((g) => g.companyId as string))];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An id given in a request: a uuid, or a clear refusal (not a database error) */
const idOf = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || !UUID.test(value)) throw new DomainError(`${what} is not a valid id`, 422);
  return value;
};
const fmt = (qty: number, uom: string) => `${qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${uom}`;

/** What the list and its MR buy of a reorder level: the suggestion, in the policy's MOQ and whole packs (none set: as it is) */
const suggestionOf = (rule: { reorderLevel: number; reorderQty: number }, projected: number, decimals: number, policy?: { moq: number | null; packMultiple: number | null; lotSizing: string | null; maxStock: number | null }) => {
  const f = 10 ** decimals;
  return Math.ceil(roundTo(buyLot(lotQty(rule, projected, decimals, policy), { pack: policy?.packMultiple ?? null, moq: policy?.moq, reorderQty: null, floor: false }) * f, 6)) / f;
};

/**
 * Reorder levels and the low-stock list (the current app's reorder service, owner decisions of 2026-10-26, without the
 * automatic submit): one rule per item and company; every rule with its projected stock; the items at or below their
 * level with what to buy; a count for the dashboard badge (no emails); and ONE draft advance-purchase MR for the
 * items ticked, made through the normal MR create and reviewed like any MR.
 */
@Injectable()
export class ReorderService {
  constructor(
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    private readonly projected: ProjectedStockService,
    private readonly mrs: MrService,
    private readonly policies: PlanningPolicyService,
    private readonly settings: SettingsService,
  ) {}

  /** The company's lead days when no policy says (its setting stock.default_lead_days) */
  private async leadDays(ctx: Ctx, companyId: string) {
    return (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, { companyId })).value ?? DEFAULT_LEAD_TIME_DAYS;
  }

  private async company(ctx: Ctx, companyId: string | undefined, ask = 'Which company is the reorder level for?') {
    if (!companyId) throw new DomainError(ask, 422);
    const [c] = await ctx.tx.select({ id: companies.id, status: companies.status }).from(companies).where(eq(companies.id, idOf(companyId, 'The company'))).limit(1);
    if (!c || c.status !== 1) throw new DomainError('Company not found', 404);
    return c;
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(materialPlanningPolicies).where(and(eq(materialPlanningPolicies.id, id), eq(materialPlanningPolicies.status, 'active'))).limit(1);
    if (!r) throw new DomainError('Reorder level not found (removed in the meantime?): reload the list', 404);
    return r;
  }

  private values(r: typeof materialPlanningPolicies.$inferSelect) {
    return { reorderLevel: Number(r.reorderPoint), reorderQty: Number(r.reorderQty), leadTimeDays: r.leadTimeDays ?? DEFAULT_LEAD_TIME_DAYS };
  }

  /** One live rule per item and company: the second is refused, naming the first */
  private async assertNoOther(ctx: Ctx, companyId: string, item: { id: string; name: string; stockUom: string }) {
    const [other] = await ctx.tx.select().from(materialPlanningPolicies)
      .where(and(eq(materialPlanningPolicies.companyId, companyId), eq(materialPlanningPolicies.itemId, item.id), LIVE_REORDER_RULE)).limit(1);
    if (other) {
      throw new DomainError(`${item.name} already has a reorder level (${fmt(Number(other.reorderPoint), item.stockUom)}, reorder ${fmt(Number(other.reorderQty), item.stockUom)}): edit that one instead`, 409);
    }
  }

  async createRule(ctx: Ctx, actor: Principal | undefined, input: ReorderRuleInput) {
    const company = await this.company(ctx, input.companyId);
    if (actor) assertCan(actor, STOCK_UPDATE, { companyId: company.id }, 'set reorder levels');
    if (!input.itemId) throw new DomainError('Which item is the reorder level for?', 422);
    const item = await this.items.get(ctx, idOf(input.itemId, 'The item'));
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive`, 422);
    assertBought(item);
    const v = checkRuleValues(input, item.stockUom, (await unitsOf(ctx)).decimals(item.stockUom));
    await this.assertNoOther(ctx, company.id, item);
    let id: string;
    try {
      [{ id }] = await ctx.tx.insert(materialPlanningPolicies).values({
        tenantId: ctx.tenantId, companyId: company.id, itemId: item.id, reorderPoint: String(v.reorderLevel), reorderQty: String(v.reorderQty), leadTimeDays: v.leadTimeDays,
        createdBy: ctx.userId, updatedBy: ctx.userId,
      }).returning({ id: materialPlanningPolicies.id });
    } catch (e) {
      // Two saves at the same moment: the unique index refuses the second with the same words
      if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new DomainError(`${item.name} already has a reorder level: reload the list and edit that one`, 409);
      throw e;
    }
    await this.audit.record(ctx, {
      docType: REORDER_RULE, docId: id, action: 'create',
      changes: [{ field: 'item', from: null, to: item.code }, { field: 'reorderLevel', from: null, to: v.reorderLevel }, { field: 'reorderQty', from: null, to: v.reorderQty }, { field: 'leadTimeDays', from: null, to: v.leadTimeDays }],
    });
    return this.get(ctx, id);
  }

  /** Its figures only: a level is for its item and company (another item: remove it and set one for that item) */
  async updateRule(ctx: Ctx, actor: Principal | undefined, id: string, input: ReorderRuleInput) {
    const r = await this.row(ctx, id);
    if (actor) assertCan(actor, STOCK_UPDATE, { companyId: r.companyId }, 'change reorder levels');
    if ((input.itemId && input.itemId !== r.itemId) || (input.companyId && input.companyId !== r.companyId)) {
      throw new DomainError('A reorder level stays with its item and company: remove it and set one for the other item', 422);
    }
    const item = await this.items.get(ctx, r.itemId as string);
    const before = this.values(r);
    const v = checkRuleValues(input, item.stockUom, (await unitsOf(ctx)).decimals(item.stockUom), before);
    const changes = (['reorderLevel', 'reorderQty', 'leadTimeDays'] as const).filter((f) => v[f] !== before[f]).map((f) => ({ field: f, from: before[f], to: v[f] }));
    if (!changes.length) return this.get(ctx, id);
    // A level already in use is never rewritten: the change is a new version from today
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, r.companyId));
    const today = localToday(timeZone);
    assertMaxAbove(v.reorderLevel, r.maxStock === null ? null : Number(r.maxStock));
    if (r.effectiveFrom < today) {
      const made = await this.policies.save(ctx, actor, { ...policyRowOf(r), companyId: r.companyId, reorderPoint: v.reorderLevel, reorderQty: v.reorderQty, leadTimeDays: v.leadTimeDays, effectiveFrom: today, effectiveTo: null });
      return this.get(ctx, made.id);
    }
    await ctx.tx.update(materialPlanningPolicies).set({ reorderPoint: String(v.reorderLevel), reorderQty: String(v.reorderQty), leadTimeDays: v.leadTimeDays, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(materialPlanningPolicies.id, id));
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Removed (its row stays, status deleted, for the history); the item is no longer watched */
  async removeRule(ctx: Ctx, actor: Principal | undefined, id: string) {
    const r = await this.row(ctx, id);
    if (actor) assertCan(actor, STOCK_UPDATE, { companyId: r.companyId }, 'remove reorder levels');
    await ctx.tx.update(materialPlanningPolicies).set({ status: 'deleted', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(materialPlanningPolicies.id, id));
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'delete', changes: [{ field: 'status', from: 'active', to: 'deleted' }] });
    const [item] = await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, r.itemId as string));
    return { id, itemId: r.itemId, itemName: item.name };
  }

  /** Live rules of the companies (search: item name or code), by item name */
  private async live(ctx: Ctx, scope: 'all' | string[], q?: { companyId?: string; search?: string; ids?: string[] }) {
    if (scope !== 'all' && !scope.length) return [];
    const text = q?.search?.trim();
    return ctx.tx.select({ rule: materialPlanningPolicies, itemCode: items.code, itemName: items.name, itemType: items.itemType, uom: items.stockUom })
      .from(materialPlanningPolicies).innerJoin(items, eq(items.id, materialPlanningPolicies.itemId))
      .where(and(
        LIVE_REORDER_RULE,
        scope === 'all' ? undefined : inArray(materialPlanningPolicies.companyId, scope),
        q?.companyId ? eq(materialPlanningPolicies.companyId, q.companyId) : undefined,
        q?.ids ? inArray(materialPlanningPolicies.id, q.ids) : undefined,
        text ? or(ilike(items.name, likeText(text)), ilike(items.code, likeText(text))) : undefined,
      ))
      .orderBy(asc(items.name), asc(materialPlanningPolicies.id))
      // A reorder rule is always one item's (LIVE_REORDER_RULE)
      .then((rows) => rows.map((r) => ({ ...r, rule: { ...r.rule, itemId: r.rule.itemId as string } })));
  }

  /** Rules with their projected stock (one projection per company for all its items): low or not, how badly, what to buy */
  private async decorate(ctx: Ctx, rows: Awaited<ReturnType<ReorderService['live']>>) {
    const byCompany = new Map<string, Map<string, ItemProjection>>();
    const policies = new Map<string, Awaited<ReturnType<PlanningPolicyService['forItems']>>>();
    for (const companyId of new Set(rows.map((r) => r.rule.companyId))) {
      const own = rows.filter((r) => r.rule.companyId === companyId);
      byCompany.set(companyId, await this.projected.projectedFor(ctx, companyId, own.map((r) => r.rule.itemId)));
      policies.set(companyId, await this.policies.forItems(ctx, companyId, own.map((r) => ({ id: r.rule.itemId, itemType: r.itemType }))));
    }
    const leads = new Map<string, number>();
    for (const companyId of new Set(rows.map((r) => r.rule.companyId))) leads.set(companyId, await this.leadDays(ctx, companyId));
    const units = await unitsOf(ctx);
    return rows.map(({ rule, itemCode, itemName, itemType, uom }) => {
      const policy = policies.get(rule.companyId)?.get(rule.itemId);
      const v = { ...this.values(rule), leadTimeDays: policy?.leadTimeDays ?? leads.get(rule.companyId) ?? DEFAULT_LEAD_TIME_DAYS };
      const p = byCompany.get(rule.companyId)?.get(rule.itemId) as ItemProjection;
      const low = isLow(v, p.projected);
      const { openReorderMrs, ...projected } = p;
      return {
        id: rule.id, companyId: rule.companyId, itemId: rule.itemId, itemCode, itemName, itemType, uom, ...v,
        projected, isLow: low, severity: low ? severityOf(v, p.projected) : null, suggestedQty: suggestionOf(v, p.projected, units.decimals(uom), policy), openReorderMrs,
        createdAt: rule.createdAt, updatedAt: rule.updatedAt,
      };
    });
  }

  /**
   * The items bought for stock with no reorder level that approved jobs need more of than stock and what is coming can give (SAP: the
   * planning run's shortage, collective requirements): one row per item, however many jobs, worked out fresh. An item
   * with a level is on the list by its level
   */
  private async jobShortages(ctx: Ctx, scope: 'all' | string[], q?: { companyId?: string; search?: string }) {
    if (scope !== 'all' && !scope.length) return [];
    const text = q?.search?.trim();
    const res = await ctx.tx.execute<{ item_id: string; company_id: string; code: string | null; name: string; item_type: string; uom: string }>(sql`
      select distinct l.item_id, m.company_id, i.code, i.name, i.item_type, i.stock_uom as uom
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join items i on i.id = l.item_id
      where ${JOB_DEMAND} and l.decision = 'approved' and d.status in ${MR_RESERVING}
        ${scope === 'all' ? sql`` : sql`and m.company_id in ${scope}`} ${q?.companyId ? sql`and m.company_id = ${q.companyId}` : sql``}
        ${text ? sql`and (i.name ilike ${likeText(text)} or i.code ilike ${likeText(text)})` : sql``}
        and not exists (select 1 from material_planning_policies where material_planning_policies.item_id = l.item_id and material_planning_policies.company_id = m.company_id and ${LIVE_REORDER_RULE})
      order by i.name`);
    // Only what is bought for stock (common stock, replenishment, the Floor tick): an item bought for the job goes to an
    // RFQ from its MR instead (owner 2026-11-11)
    const plantIds = (await ctx.tx.execute<{ id: string }>(sql`select id from plants where company_id in ${[...new Set(res.rows.map((r) => r.company_id)), '00000000-0000-0000-0000-000000000000']}`)).rows.map((r) => r.id);
    const forStock = await this.policies.boughtForStock(ctx, [...new Set(res.rows.map((r) => r.item_id))], plantIds);
    const out = [];
    for (const companyId of new Set(res.rows.map((r) => r.company_id))) {
      const rows = res.rows.filter((r) => r.company_id === companyId && forStock.has(r.item_id));
      if (!rows.length) continue;
      const projections = await this.projected.projectedFor(ctx, companyId, rows.map((r) => r.item_id));
      for (const r of rows) {
        const p = projections.get(r.item_id) as ItemProjection;
        if (p.projected >= 0) continue;
        const { openReorderMrs, ...projected } = p;
        const lot = await this.mrs.lotOf(ctx, companyId, r.item_id);
        const f = 10 ** (await unitsOf(ctx)).decimals(r.uom);
        out.push({
          id: r.item_id, companyId, itemId: r.item_id, itemCode: r.code, itemName: r.name, itemType: r.item_type, uom: r.uom, reorderLevel: 0, reorderQty: 0, leadTimeDays: await this.leadDays(ctx, companyId),
          projected, isLow: true, severity: 'critical' as const, suggestedQty: Math.ceil(roundTo(buyLot(-p.projected, lot) * f, 6)) / f, openReorderMrs, fromJobs: true,
        });
      }
    }
    return out;
  }

  async get(ctx: Ctx, id: string) {
    const rows = await this.live(ctx, 'all', { ids: [id] });
    if (!rows.length) throw new DomainError('Reorder level not found (removed in the meantime?): reload the list', 404);
    return (await this.decorate(ctx, rows))[0];
  }

  /** Every reorder level the user may see, with its projected stock; counts for the list's buttons */
  async listRules(ctx: Ctx, scope: 'all' | string[], q: { companyId?: string; search?: string } = {}) {
    const rows = await this.decorate(ctx, await this.live(ctx, scope, q));
    return { rows, counts: { below: rows.filter((r) => r.isLow).length, all: rows.length } };
  }

  /** The items at or below their reorder level, furthest below first, each with every figure and what to buy */
  async low(ctx: Ctx, scope: 'all' | string[], q: { companyId?: string; search?: string } = {}) {
    const rows = await this.decorate(ctx, await this.live(ctx, scope, q));
    const jobs = await this.jobShortages(ctx, scope, q);
    const below = [...rows.filter((r) => r.isLow), ...jobs]
      .sort((a, b) => lowStockOrder({ ...a, projected: a.projected.projected }, { ...b, projected: b.projected.projected }));
    return { rows: below, counts: { below: below.length, all: rows.length } };
  }

  /** How many items are low (the dashboard badge; no emails): { total, critical, high, medium } */
  async count(ctx: Ctx, scope: 'all' | string[], q: { companyId?: string } = {}) {
    const rows = await this.decorate(ctx, await this.live(ctx, scope, q));
    const counts = { total: 0, critical: 0, high: 0, medium: 0 };
    for (const r of [...rows.filter((x) => x.isLow), ...await this.jobShortages(ctx, scope, q)]) {
      counts.total += 1;
      counts[r.severity as 'critical' | 'high' | 'medium'] += 1;
    }
    return counts;
  }

  /** One item's projected stock in a company (the MR form's hint): the figures, the documents behind them, its rule */
  async projectedForItem(ctx: Ctx, input: { itemId?: string; companyId?: string; excludeMrId?: string }) {
    if (!input.itemId) throw new DomainError('Which item? (itemId)', 422);
    const company = await this.company(ctx, input.companyId, 'Which company? (companyId)');
    const item = await this.items.get(ctx, idOf(input.itemId, 'The item'));
    const excludeMrId = input.excludeMrId ? idOf(input.excludeMrId, 'The MR') : null;
    const p = (await this.projected.projectedFor(ctx, company.id, [item.id], { excludeMrId })).get(item.id) as ItemProjection;
    const [rule] = await ctx.tx.select().from(materialPlanningPolicies)
      .where(and(eq(materialPlanningPolicies.companyId, company.id), eq(materialPlanningPolicies.itemId, item.id), LIVE_REORDER_RULE)).limit(1);
    const policy = rule ? await this.policies.of(ctx, { companyId: company.id, item: { id: item.id, itemType: item.itemType } }) : undefined;
    const v = rule ? { ...this.values(rule), leadTimeDays: policy?.leadTimeDays ?? await this.leadDays(ctx, company.id) } : null;
    return {
      itemId: item.id, itemName: item.name, uom: item.stockUom, companyId: company.id, ...p,
      rule: rule && v ? { id: rule.id, ...v, isLow: isLow(v, p.projected), suggestedQty: suggestionOf(v, p.projected, (await unitsOf(ctx)).decimals(item.stockUom), policy) } : null,
    };
  }

}
