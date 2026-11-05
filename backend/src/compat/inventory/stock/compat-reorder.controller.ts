import { Body, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { and, eq, sql } from 'drizzle-orm';
import { departments, itemReorderRules, items, materialRequisitions } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { unitOf } from '../../../modules/masters/domain/units';
import { ItemsService } from '../../../modules/masters/items.service';
import { PROJECTED_READERS } from '../../../modules/stock/reorder.service';
import { companiesWith, ReorderService, STOCK_READ, STOCK_UPDATE } from '../../../modules/stock/reorder.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { LEGACY_ID, platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, idIn, itemByName, L, read, refId, resolveItem, run } from '../shared';
import { oldProjection, oldReorderRule, PlatformRule, round3 } from './old-stock';

const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** An item name as the current app keeps it (spaces collapsed: "reorder  TAPE" is the tape) */
const nameOf = (v: unknown) => text(v).replace(/\s+/g, ' ').trim();

/**
 * The current app's words for a second reorder level of one item (reorder.service assertNoOtherRule / saveRule), the
 * platform's refusal read back: `"Tape" already has a reorder level (20 Pcs, reorder 50 Pcs). Edit that one instead.`
 */
const oldRefusal = (e: unknown): never => {
  if (e instanceof DomainError) {
    const twice = /^(.+) already has a reorder level \((.+)\): edit that one instead$/.exec(e.message);
    if (twice) throw new CompatError(400, `"${twice[1]}" already has a reorder level (${twice[2]}). Edit that one instead.`);
    const race = /^(.+) already has a reorder level: reload the list and edit that one$/.exec(e.message);
    if (race) throw new CompatError(400, `"${race[1]}" already has a reorder level. Reload the page and edit that one instead.`);
  }
  throw e;
};

/**
 * Reorder levels and low stock (backend routes/reorder.routes.js) on the platform's ReorderService: the levels with
 * their projected stock, the items at or below theirs, the badge count, one item's projected stock (the MR form's
 * hint, in the line's unit when it converts), and ONE draft advance MR for the ticked items. A level is for the whole
 * company (the default company, the one the current app's documents go to). Rights: the platform's (stock_read to
 * read, stock_update to change a level, materialRequisition_create to make the MR; projected stock: any of the
 * stock and MR rights, PROJECTED_READERS).
 */
@CompatController('inventory/reorder')
export class CompatReorderController {
  constructor(private readonly db: DbService, private readonly reorder: ReorderService, private readonly items: ItemsService) {}

  @Get('count')
  @RequirePermission(STOCK_READ)
  async count(@Auth() who: Principal) {
    return oldOk('Low stock count', await read(this.db, who, (ctx) => this.reorder.count(ctx, companiesWith(who, [STOCK_READ]))));
  }

  @Get('low')
  @RequirePermission(STOCK_READ)
  async low(@Auth() who: Principal, @Query('search') search?: string) {
    const r = await read(this.db, who, (ctx) => this.reorder.low(ctx, companiesWith(who, [STOCK_READ]), { search: text(search) }));
    return oldOk('Items below their reorder level', { data: r.rows.map((x) => oldReorderRule(x as PlatformRule)), counts: r.counts });
  }

  @Get('rules')
  @RequirePermission(STOCK_READ)
  async rules(@Auth() who: Principal, @Query('search') search?: string) {
    const r = await read(this.db, who, (ctx) => this.reorder.listRules(ctx, companiesWith(who, [STOCK_READ]), { search: text(search) }));
    return oldOk('Reorder levels', { data: r.rows.map((x) => oldReorderRule(x as PlatformRule)), counts: r.counts });
  }

  /** { itemType, item | itemName + unit, reorderLevel, reorderQty, leadTimeDays }: an item typed by name is made in the item master */
  @Post('rules')
  @RequirePermission(STOCK_UPDATE)
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    const rule = await run(this.db, who, async (ctx) => {
      const { companyId } = await defaultOrg(ctx);
      const itemId = await resolveItem(ctx, this.items, { item: body?.item, itemType: body?.itemType, itemName: nameOf(body?.itemName), unit: body?.unit }, { create: true, madeFor: 'a reorder level' });
      return this.reorder.createRule(ctx, who, { companyId, itemId, ...this.figures(body) }).catch(oldRefusal);
    });
    return oldOk(`Reorder level set for ${rule.itemName}`, oldReorderRule(rule as PlatformRule));
  }

  /** Its figures (the item stays: the current form never sends another) */
  @Put('rules/:id')
  @RequirePermission(STOCK_UPDATE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    const rule = await run(this.db, who, async (ctx) => this.reorder.updateRule(ctx, who, await this.ruleId(ctx, id), this.figures(body)).catch(oldRefusal));
    return oldOk(`Reorder level of ${rule.itemName} saved`, oldReorderRule(rule as PlatformRule));
  }

  @Delete('rules/:id')
  @RequirePermission(STOCK_UPDATE)
  async remove(@Auth() who: Principal, @Param('id') id: string) {
    const rule = await run(this.db, who, async (ctx) => this.reorder.removeRule(ctx, who, await this.ruleId(ctx, id)));
    return oldOk(`Reorder level of ${rule.itemName} removed`, { _id: L(rule.id), itemName: rule.itemName });
  }

  private ruleId(ctx: Ctx, id: string) {
    return platformId(ctx.tx, itemReorderRules, id, 'Reorder level not found (deleted in the meantime?). Reload the page.');
  }

  private figures(body: Record<string, unknown>) {
    const n = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    return { reorderLevel: n(body?.reorderLevel), reorderQty: n(body?.reorderQty), leadTimeDays: n(body?.leadTimeDays) };
  }

  /**
   * One item's projected stock: ?itemType, item (its id) | itemName, unit (the line's: the figures again in it when it
   * converts), excludeMrId. An item the platform does not know has no stock and no documents: every figure 0
   */
  @Get('projected')
  @RequirePermission(PROJECTED_READERS)
  async projected(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const data = await read(this.db, who, async (ctx) => {
      const itemType = text(q.itemType);
      if (!itemType) throw new CompatError(400, 'Give the item type');
      const given = text(q.item);
      if (given && !LEGACY_ID.test(given)) throw new CompatError(400, 'Give a valid item id');
      const name = nameOf(q.itemName);
      if (!given && !name) throw new CompatError(400, 'Give the item (its id or its name)');
      const { companyId } = await defaultOrg(ctx);
      const scope = companiesWith(who, PROJECTED_READERS);
      if (scope !== 'all' && !scope.includes(companyId)) throw new DomainError(`You do not have the right to see projected stock for this company (${PROJECTED_READERS.join(' / ')})`, 403);
      const itemId = given ? await platformId(ctx.tx, items, given).catch(() => null) : (await itemByName(ctx, itemType, name))?.id ?? null;
      const asked = (() => { try { return text(q.unit) ? unitOf(text(q.unit)) : null; } catch { return null; } })();
      if (!itemId) {
        const zero = { onHand: 0, heldForMrs: 0, freeNow: 0, onOrder: 0, inRfq: 0, requested: 0, wanted: 0, waiting: 0, projected: 0 };
        return { itemType, item: null, itemName: name, ...oldProjection(zero, []), unit: asked ?? text(q.unit), rule: null, line: { unit: asked ?? text(q.unit), factor: 1, freeNow: 0, coming: 0, projected: 0 } };
      }
      const exclude = text(q.excludeMrId) ? await idIn(ctx.tx, materialRequisitions, refId(q.excludeMrId)).catch(() => undefined) : undefined;
      const p = await this.reorder.projectedForItem(ctx, { itemId, companyId, excludeMrId: exclude });
      let factor = 1;
      if (asked && asked !== p.uom) factor = await this.items.toStockUnits(ctx, itemId, 1, asked).catch(() => 0);
      const inUnit = factor > 0 ? (asked ?? p.uom) : p.uom;
      const f = factor > 0 ? factor : 1;
      const coming = round3(p.onOrder + p.inRfq + p.requested);
      return {
        itemType, item: L(itemId), itemName: p.itemName, ...oldProjection(p, p.openReorderMrs), unit: p.uom,
        rule: p.rule ? { _id: L(p.rule.id), itemName: p.itemName, unit: p.uom, reorderLevel: p.rule.reorderLevel, reorderQty: p.rule.reorderQty, leadTimeDays: p.rule.leadTimeDays, isLow: p.rule.isLow, suggestedQty: p.rule.suggestedQty } : null,
        line: { unit: inUnit, factor: f, freeNow: round3(p.freeNow / f), coming: round3(coming / f), projected: round3(p.projected / f) },
      };
    });
    return oldOk('Projected stock', data);
  }

  /** { lines: [{ ruleId, quantity }] } → ONE draft advance-purchase MR at the default plant */
  @Post('create-mr')
  @RequirePermission('materialRequisition_create')
  async createMr(@Auth() who: Principal, @Body() body: { lines?: { ruleId?: unknown; itemId?: unknown; quantity?: unknown }[] }) {
    const mr = await run(this.db, who, async (ctx) => {
      const { plantId } = await defaultOrg(ctx);
      const lines = [];
      for (const l of Array.isArray(body?.lines) ? body.lines : []) {
        if (l?.itemId) { lines.push({ itemId: await platformId(ctx.tx, items, refId(l.itemId) ?? '', 'An item was removed in the meantime. Reload the page.'), quantity: l?.quantity === undefined ? undefined : Number(l.quantity) }); continue; }
        lines.push({ ruleId: await platformId(ctx.tx, itemReorderRules, refId(l?.ruleId) ?? '', 'A reorder level was deleted in the meantime. Reload the page.'), quantity: l?.quantity === undefined || l?.quantity === null ? undefined : Number(l.quantity) });
      }
      // The current app raises a low-stock MR for its Store department ('store'): the Department of that name, if any
      const [store] = await ctx.tx.select({ id: departments.id }).from(departments)
        .where(and(eq(departments.status, 1), sql`lower(trim(${departments.name})) = 'store'`)).limit(1);
      return this.reorder.createMr(ctx, who, { plantId, lines, departmentId: store?.id ?? null });
    });
    const out = mongoIds(mr) as Record<string, unknown>;
    return oldOk(`${mr.number} made as a draft`, { ...out, requisitionNo: mr.number, mrStatus: mr.status });
  }
}
