import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { ALL, assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, itemReorderRules, items, plants } from '../../db/schema';
import { UNITS } from '../masters/domain/units';
import { ItemsService } from '../masters/items.service';
import { assertBought, buyLot } from '../masters/domain/item-types';
import { roundTo } from '../../common/numbers';
import { localToday } from '../../common/local-dates';
import { addDays } from '../../common/local-dates';
import { checkRuleValues, DEFAULT_LEAD_TIME_DAYS, isLow, lowStockOrder, MAX_REORDER_QUANTITY, severityOf, suggestedQty } from './domain/reorder-rules';
import { MrService } from './mr.service';
import { ItemProjection, ProjectedStockService } from './projected-stock.service';

export const REORDER_RULE = 'ITEM_REORDER';
/** Reading reorder levels and the low-stock list: the stock right; changing a level: its update right (the current app's inventoryStock_*) */
export const STOCK_READ = 'stock_read';
export const STOCK_UPDATE = 'stock_update';

/**
 * Who may see one item's projected stock: the stock readers and whoever raises, reads or reviews MRs (the MR form's
 * hint), as the current app's GET /inventory/reorder/projected (inventoryStock_read is our stock_read). Any one of
 * them on the route; for the company asked about in the controller
 */
export const PROJECTED_READERS = [STOCK_READ, 'materialRequisition_read', 'materialRequisition_create', 'materialRequisition_approve'];

export interface ReorderRuleInput { companyId?: string; itemId?: string; reorderLevel?: number; reorderQty?: number; leadTimeDays?: number }
/** departmentId: the requesting department of the MR (the current app raises them for its Store department) */
export interface ReorderMrInput { plantId?: string; departmentId?: string | null; lines?: { ruleId?: string; itemId?: string; quantity?: number }[] }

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
  ) {}

  private async company(ctx: Ctx, companyId: string | undefined, ask = 'Which company is the reorder level for?') {
    if (!companyId) throw new DomainError(ask, 422);
    const [c] = await ctx.tx.select({ id: companies.id, status: companies.status }).from(companies).where(eq(companies.id, idOf(companyId, 'The company'))).limit(1);
    if (!c || c.status !== 1) throw new DomainError('Company not found', 404);
    return c;
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(itemReorderRules).where(and(eq(itemReorderRules.id, id), eq(itemReorderRules.status, 'active'))).limit(1);
    if (!r) throw new DomainError('Reorder level not found (removed in the meantime?): reload the list', 404);
    return r;
  }

  private values(r: typeof itemReorderRules.$inferSelect) {
    return { reorderLevel: Number(r.reorderLevel), reorderQty: Number(r.reorderQty), leadTimeDays: r.leadTimeDays };
  }

  /** One live rule per item and company: the second is refused, naming the first */
  private async assertNoOther(ctx: Ctx, companyId: string, item: { id: string; name: string; stockUom: string }) {
    const [other] = await ctx.tx.select().from(itemReorderRules)
      .where(and(eq(itemReorderRules.companyId, companyId), eq(itemReorderRules.itemId, item.id), eq(itemReorderRules.status, 'active'))).limit(1);
    if (other) {
      throw new DomainError(`${item.name} already has a reorder level (${fmt(Number(other.reorderLevel), item.stockUom)}, reorder ${fmt(Number(other.reorderQty), item.stockUom)}): edit that one instead`, 409);
    }
  }

  async createRule(ctx: Ctx, actor: Principal | undefined, input: ReorderRuleInput) {
    const company = await this.company(ctx, input.companyId);
    if (actor) assertCan(actor, STOCK_UPDATE, { companyId: company.id }, 'set reorder levels');
    if (!input.itemId) throw new DomainError('Which item is the reorder level for?', 422);
    const item = await this.items.get(ctx, idOf(input.itemId, 'The item'));
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive`, 422);
    assertBought(item);
    const v = checkRuleValues(input, item.stockUom, UNITS[item.stockUom].decimals);
    await this.assertNoOther(ctx, company.id, item);
    let id: string;
    try {
      [{ id }] = await ctx.tx.insert(itemReorderRules).values({
        tenantId: ctx.tenantId, companyId: company.id, itemId: item.id, reorderLevel: String(v.reorderLevel), reorderQty: String(v.reorderQty), leadTimeDays: v.leadTimeDays,
        createdBy: ctx.userId, updatedBy: ctx.userId,
      }).returning({ id: itemReorderRules.id });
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
    const item = await this.items.get(ctx, r.itemId);
    const before = this.values(r);
    const v = checkRuleValues(input, item.stockUom, UNITS[item.stockUom].decimals, before);
    const changes = (['reorderLevel', 'reorderQty', 'leadTimeDays'] as const).filter((f) => v[f] !== before[f]).map((f) => ({ field: f, from: before[f], to: v[f] }));
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(itemReorderRules).set({ reorderLevel: String(v.reorderLevel), reorderQty: String(v.reorderQty), leadTimeDays: v.leadTimeDays, updatedBy: ctx.userId, updatedAt: new Date() })
      .where(eq(itemReorderRules.id, id));
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Removed (its row stays, status deleted, for the history); the item is no longer watched */
  async removeRule(ctx: Ctx, actor: Principal | undefined, id: string) {
    const r = await this.row(ctx, id);
    if (actor) assertCan(actor, STOCK_UPDATE, { companyId: r.companyId }, 'remove reorder levels');
    await ctx.tx.update(itemReorderRules).set({ status: 'deleted', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(itemReorderRules.id, id));
    await this.audit.record(ctx, { docType: REORDER_RULE, docId: id, action: 'delete', changes: [{ field: 'status', from: 'active', to: 'deleted' }] });
    const [item] = await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, r.itemId));
    return { id, itemId: r.itemId, itemName: item.name };
  }

  /** Live rules of the companies (search: item name or code), by item name */
  private async live(ctx: Ctx, scope: 'all' | string[], q?: { companyId?: string; search?: string; ids?: string[] }) {
    if (scope !== 'all' && !scope.length) return [];
    const text = q?.search?.trim();
    return ctx.tx.select({ rule: itemReorderRules, itemCode: items.code, itemName: items.name, itemType: items.itemType, uom: items.stockUom })
      .from(itemReorderRules).innerJoin(items, eq(items.id, itemReorderRules.itemId))
      .where(and(
        eq(itemReorderRules.status, 'active'),
        scope === 'all' ? undefined : inArray(itemReorderRules.companyId, scope),
        q?.companyId ? eq(itemReorderRules.companyId, q.companyId) : undefined,
        q?.ids ? inArray(itemReorderRules.id, q.ids) : undefined,
        text ? or(ilike(items.name, likeText(text)), ilike(items.code, likeText(text))) : undefined,
      ))
      .orderBy(asc(items.name), asc(itemReorderRules.id));
  }

  /** Rules with their projected stock (one projection per company for all its items): low or not, how badly, what to buy */
  private async decorate(ctx: Ctx, rows: Awaited<ReturnType<ReorderService['live']>>) {
    const byCompany = new Map<string, Map<string, ItemProjection>>();
    for (const companyId of new Set(rows.map((r) => r.rule.companyId))) {
      byCompany.set(companyId, await this.projected.projectedFor(ctx, companyId, rows.filter((r) => r.rule.companyId === companyId).map((r) => r.rule.itemId)));
    }
    return rows.map(({ rule, itemCode, itemName, itemType, uom }) => {
      const v = this.values(rule);
      const p = byCompany.get(rule.companyId)?.get(rule.itemId) as ItemProjection;
      const low = isLow(v, p.projected);
      const { openReorderMrs, ...projected } = p;
      return {
        id: rule.id, companyId: rule.companyId, itemId: rule.itemId, itemCode, itemName, itemType, uom, ...v,
        projected, isLow: low, severity: low ? severityOf(v, p.projected) : null, suggestedQty: suggestedQty(v, p.projected, UNITS[uom].decimals), openReorderMrs,
        createdAt: rule.createdAt, updatedAt: rule.updatedAt,
      };
    });
  }

  /**
   * The floor items with no reorder level that approved jobs need more of than stock and what is coming can give (SAP: the
   * planning run's shortage, collective requirements): one row per item, however many jobs, worked out fresh. An item
   * with a level is on the list by its level
   */
  private async jobShortages(ctx: Ctx, scope: 'all' | string[], q?: { companyId?: string; search?: string }) {
    if (scope !== 'all' && !scope.length) return [];
    const text = q?.search?.trim();
    const res = await ctx.tx.execute<{ item_id: string; company_id: string; code: string | null; name: string; item_type: string; uom: string }>(sql`
      select distinct l.item_id, m.company_id, i.code, i.name, i.item_type, i.stock_uom as uom
      from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join items i on i.id = l.item_id
      where m.mr_type in ('job', 'supplementary') and l.decision = 'approved' and d.status in ('pending_approval', 'under_review', 'approved') and i.stock_section = 'floor'
        ${scope === 'all' ? sql`` : sql`and m.company_id in ${scope}`} ${q?.companyId ? sql`and m.company_id = ${q.companyId}` : sql``}
        ${text ? sql`and (i.name ilike ${likeText(text)} or i.code ilike ${likeText(text)})` : sql``}
        and not exists (select 1 from item_reorder_rules r where r.item_id = l.item_id and r.company_id = m.company_id and r.status = 'active')
      order by i.name`);
    const out = [];
    for (const companyId of new Set(res.rows.map((r) => r.company_id))) {
      const rows = res.rows.filter((r) => r.company_id === companyId);
      const projections = await this.projected.projectedFor(ctx, companyId, rows.map((r) => r.item_id));
      for (const r of rows) {
        const p = projections.get(r.item_id) as ItemProjection;
        if (p.projected >= 0) continue;
        const { openReorderMrs, ...projected } = p;
        const lot = await this.mrs.lotOf(ctx, companyId, r.item_id);
        const f = 10 ** UNITS[r.uom].decimals;
        out.push({
          id: r.item_id, companyId, itemId: r.item_id, itemCode: r.code, itemName: r.name, itemType: r.item_type, uom: r.uom, reorderLevel: 0, reorderQty: 0, leadTimeDays: DEFAULT_LEAD_TIME_DAYS,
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
    const [rule] = await ctx.tx.select().from(itemReorderRules)
      .where(and(eq(itemReorderRules.companyId, company.id), eq(itemReorderRules.itemId, item.id), eq(itemReorderRules.status, 'active'))).limit(1);
    const v = rule ? this.values(rule) : null;
    return {
      itemId: item.id, itemName: item.name, uom: item.stockUom, companyId: company.id, ...p,
      rule: rule && v ? { id: rule.id, ...v, isLow: isLow(v, p.projected), suggestedQty: suggestedQty(v, p.projected, UNITS[item.stockUom].decimals) } : null,
    };
  }

  /**
   * ONE draft advance-purchase MR for the items ticked on the low-stock list (owner decision 2026-10-26), through the
   * normal MR create: purpose "reorder level", required by today + the longest lead time of its items, each item at the
   * quantity the buyer gives (in its stock unit) or the suggestion. Nothing is submitted: the buyer checks it and sends
   * it for review like any MR. One MR at a time per item (a lock per rule): the second of two at the same moment sees
   * the first MR as requested and is refused, naming it, as is an item that is no longer at or below its level.
   */
  async createMr(ctx: Ctx, actor: Principal | undefined, input: ReorderMrInput) {
    if (!input.plantId) throw new DomainError('Which plant is the MR for?', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, idOf(input.plantId, 'The plant'))).limit(1);
    if (!plant || plant.status !== 1) throw new DomainError('Plant not found', 404);
    if (!Array.isArray(input.lines) || !input.lines.length) throw new DomainError('Tick at least one item', 422);
    if (input.lines.length > 500) throw new DomainError('At most 500 items on one MR: tick fewer', 422);
    // A floor item no level watches comes by its item (jobShortages); the others by their reorder level
    const fromJobs = input.lines.filter((l) => l?.itemId);
    const lines = input.lines.filter((l) => !l?.itemId).map((l) => ({ ruleId: String(l?.ruleId || ''), quantity: l?.quantity }));
    const ids = lines.map((l) => l.ruleId);
    const twice = ids.find((id, i) => ids.indexOf(id) !== i);
    // One at a time per rule, in a fixed order (two buyers ticking the same items never wait on each other in a circle)
    for (const id of [...new Set(ids)].sort()) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reorder-mr:${ctx.tenantId}:${id}`}, 0))`);
    const rows = await this.live(ctx, 'all', { ids: ids.filter((id) => UUID.test(id)) });
    const byId = new Map(rows.map((r) => [r.rule.id, r]));
    if (twice) throw new DomainError(`${byId.get(twice)?.itemName ?? 'An item'} is ticked twice`, 422);
    const picked = lines.map((l) => {
      const r = byId.get(l.ruleId);
      if (!r) throw new DomainError('A reorder level was removed in the meantime: reload the list', 404);
      if (r.rule.companyId !== plant.companyId) throw new DomainError(`The reorder level of ${r.itemName} is another company's: the MR is for one company's plant`, 422);
      return { ...r, given: l.quantity };
    });
    // Still at or below the level now, inside this transaction (another MR made in the meantime is requested)
    const projections = await this.projected.projectedFor(ctx, plant.companyId, picked.map((p) => p.rule.itemId));
    const notLow = picked.filter((p) => !isLow(this.values(p.rule), (projections.get(p.rule.itemId) as ItemProjection).projected));
    if (notLow.length) {
      throw new DomainError(`${notLow.map((p) => {
        const pr = projections.get(p.rule.itemId) as ItemProjection;
        const asked = [...new Set(pr.docs.requested.map((d) => d.number))];
        return `${p.itemName} is no longer at or below its reorder level (projected ${fmt(pr.projected, p.uom)}, level ${fmt(Number(p.rule.reorderLevel), p.uom)}${asked.length ? `; already asked on ${asked.join(', ')}` : ''}).`;
      }).join(' ')} Reload the list.`, 409);
    }
    for (const id of fromJobs.map((l) => String(l.itemId)).sort()) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reorder-mr:${ctx.tenantId}:${id}`}, 0))`);
    const short = await this.jobShortages(ctx, 'all', { companyId: plant.companyId });
    const shortLines = fromJobs.map((l) => {
      const r = short.find((x) => x.itemId === l.itemId);
      if (!r) throw new DomainError('An item is no longer short for any job (stock or a purchase covers it now): reload the list', 409);
      return { itemId: r.itemId, uom: r.uom, itemName: r.itemName, quantity: l.quantity ?? r.suggestedQty };
    });
    for (const l of shortLines) if (!(typeof l.quantity === 'number' && Number.isFinite(l.quantity) && roundTo(l.quantity, UNITS[l.uom].decimals) > 0)) throw new DomainError(`${l.itemName}: the quantity must be more than 0 ${l.uom}`, 422);
    const mrLines = picked.map((p) => {
      const decimals = UNITS[p.uom].decimals;
      let quantity = suggestedQty(this.values(p.rule), (projections.get(p.rule.itemId) as ItemProjection).projected, decimals);
      if (p.given !== undefined && p.given !== null) {
        if (!(typeof p.given === 'number' && Number.isFinite(p.given) && roundTo(p.given, decimals) > 0)) throw new DomainError(`${p.itemName}: the quantity must be more than 0 ${p.uom}`, 422);
        if (p.given > MAX_REORDER_QUANTITY) throw new DomainError(`${p.itemName}: the quantity can't be more than ${MAX_REORDER_QUANTITY.toLocaleString('en-IN')} ${p.uom}`, 422);
        quantity = roundTo(p.given, decimals);
      }
      return { itemId: p.rule.itemId, quantity, uom: p.uom };
    });
    const lead = Math.max(0, ...picked.map((p) => p.rule.leadTimeDays), ...(shortLines.length ? [DEFAULT_LEAD_TIME_DAYS] : []));
    return this.mrs.create(ctx, {
      mrType: 'advance', plantId: plant.id, purposeCategory: 'reorder_level', purpose: picked.length ? 'Reorder: below reorder level' : 'Reorder: short for jobs',
      requiredBy: addDays(localToday(plant.timeZone), lead),
      remarks: `Raised from the Buying List: ${picked.length + shortLines.length} item${picked.length + shortLines.length === 1 ? '' : 's'} short for jobs or at or below the reorder level`,
      lines: [...mrLines, ...shortLines.map((l) => ({ itemId: l.itemId, quantity: roundTo(l.quantity as number, UNITS[l.uom].decimals), uom: l.uom }))],
      ...(input.departmentId ? { departmentId: input.departmentId } : {}),
    }, actor);
  }
}
