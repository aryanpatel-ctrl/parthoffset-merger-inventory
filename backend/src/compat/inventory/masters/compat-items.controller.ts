import { LIVE_REORDER_RULE } from '../../../modules/stock/planning-policy.service';
import { ITEM_PICKERS, pickedItems, pickerList } from './pick';
import { Body, Get, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '../../../core/authz/authz';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { mainPlant } from '../../../core/org/main-plant';
import { materialPlanningPolicies, items, itemAttributeValues, itemGroups, itemTaxTemplates, paperTypes } from '../../../db/schema';
import { and, asc, eq, sql } from 'drizzle-orm';
import { LEGACY_ID, UUID } from '../../compat-ids';
import { ReorderService } from '../../../modules/stock/reorder.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import type { ItemInput } from '../../../modules/masters/items.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { ItemVariantsService } from '../../../modules/masters/item-variants.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, PersonRef, read, run } from '../shared';
import { itemDropdown, itemPage } from './master-pages';
import { itemRecords } from './masters-reader';
import { inkInput, ItemRecord, oldInk, oldPaper, paperInput, statusChange, stockLevelIn } from './old-masters';

type Body = Record<string, unknown>;

/** One current-app master on the platform's item master: its item type, mapping and words */
interface ItemKind {
  type: 'paper' | 'ink';
  out: (r: ItemRecord, createdBy: PersonRef | null) => Record<string, unknown>;
  input: (body: Body, beforeAttributes?: Record<string, unknown>) => ItemInput;
  notFound: string;
}

const PAPER: ItemKind = { type: 'paper', out: oldPaper, input: paperInput, notFound: 'Paper not found' };
const INK: ItemKind = { type: 'ink', out: oldInk, input: inkInput, notFound: 'InkAndChemical not found' };

/**
 * What the Paper and Ink & Chemical routes share (no rule here: the item master's own checks decide): the item of
 * that type by an id the screens send (the current app's 404 for another type's item), its answer, create and the
 * PUT (fields over the item's, its details merged over the stored ones; a status: deactivate / reactivate, as the
 * supplier's)
 */
class ItemRoutes {
  constructor(private readonly db: DbService, private readonly items: ItemsService, private readonly reorder: ReorderService, private readonly kind: ItemKind) {}

  /**
   * The form's minimum stock level and reorder quantity are the item's reorder level for the screens' company (the one
   * place: owner 2026-11-02), kept with the item form's right as the current form kept them: a level above 0 sets it
   * (the quantity the form's, else the level's own, else the level), one sent empty or 0 removes it, none sent leaves
   * it; its lead days stay
   */
  private async stockLevel(ctx: Ctx, itemId: string, body: Body) {
    const sent = stockLevelIn(body, this.kind.type);
    if (sent.level === undefined && sent.qty === undefined) return;
    const companyId = (await mainPlant(ctx))?.companyId;
    if (!companyId) return;
    const [rule] = await ctx.tx.select({ id: materialPlanningPolicies.id, reorderLevel: materialPlanningPolicies.reorderPoint, reorderQty: materialPlanningPolicies.reorderQty }).from(materialPlanningPolicies)
      .where(and(eq(materialPlanningPolicies.companyId, companyId), eq(materialPlanningPolicies.itemId, itemId), LIVE_REORDER_RULE)).limit(1);
    const given = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);
    const level = sent.level === undefined ? (rule ? Number(rule.reorderLevel) : null) : given(sent.level);
    if (sent.level !== undefined && sent.level !== null && sent.level !== 0 && level === null) throw new CompatError(400, 'Minimum stock level must be a number of 0 or more');
    if (level === null) {
      if (rule && sent.level !== undefined) await this.reorder.removeRule(ctx, undefined, rule.id);
      return;
    }
    const qty = given(sent.qty) ?? (rule ? Number(rule.reorderQty) : level);
    if (!rule) await this.reorder.createRule(ctx, undefined, { companyId, itemId, reorderLevel: level, reorderQty: qty });
    else if (Number(rule.reorderLevel) !== level || Number(rule.reorderQty) !== qty) await this.reorder.updateRule(ctx, undefined, rule.id, { reorderLevel: level, reorderQty: qty });
  }

  private async itemOf(ctx: Ctx, rawId: unknown) {
    const id = await idIn(ctx.tx, items, rawId, this.kind.notFound);
    const item = await this.items.get(ctx, id);
    if (item.itemType !== this.kind.type) throw new CompatError(404, this.kind.notFound);
    return item;
  }

  private async answer(ctx: Ctx, id: string) {
    const [x] = await itemRecords(ctx, [id]);
    return this.kind.out(x.record, x.createdBy);
  }

  list = (who: Principal, query: Body) => read(this.db, who, (ctx) => itemPage(ctx, this.items, query, this.kind.type, this.kind.out));
  dropdown = (who: Principal, query: Body) => read(this.db, who, (ctx) => itemDropdown(ctx, this.items, query, this.kind.type, this.kind.out));
  get = (who: Principal, rawId: string) => read(this.db, who, async (ctx) => this.answer(ctx, (await this.itemOf(ctx, rawId)).id));
  /** A paper's Paper Type as sent (its id, or its name; empty: none): the master's id, or refused (owner 2026-11-22) */
  private async withPaperType(ctx: Ctx, body: Body): Promise<Body> {
    const b = (body || {}) as Record<string, unknown>;
    if (this.kind.type !== 'paper' || b.paperType === undefined) return b;
    if (b.paperType === null || b.paperType === '') return { ...b, paperTypeId: null };
    const given = String((b.paperType as { _id?: string })?._id ?? b.paperType).trim();
    if (LEGACY_ID.test(given) || UUID.test(given)) return { ...b, paperTypeId: await idIn(ctx.tx, paperTypes, given, 'Paper type not found') };
    const [byName] = await ctx.tx.select({ id: paperTypes.id }).from(paperTypes).where(sql`lower(trim(${paperTypes.name})) = ${given.toLowerCase()}`).limit(1);
    if (!byName) throw new CompatError(400, `Paper type ${given} is not in Master › Paper Type: add it there first`);
    return { ...b, paperTypeId: byName.id };
  }

  /**
   * The links the forms send by id (report 2026-12-01), as the platform's ids: a paper's template (ERPNext variant_of)
   * and its quality and mill (values of Master › Item Attribute; an empty mill: none), the item's group (Master › Item
   * Group) and its taxes rows' templates (Master › Item Tax Template)
   */
  private async withLinks(ctx: Ctx, body: Body): Promise<Body> {
    const b = { ...(body || {}) } as Record<string, unknown>;
    if (b.itemGroup !== undefined) b.itemGroupId = await optionalIdIn(ctx.tx, itemGroups, b.itemGroup, 'Item group not found');
    if (this.kind.type === 'paper' && b.template !== undefined) b.variantOfId = await optionalIdIn(ctx.tx, items, b.template, 'Template not found');
    if (this.kind.type === 'paper' && b.paperQuality !== undefined && b.paperQuality !== null && b.paperQuality !== '') b.qualityValueId = await idIn(ctx.tx, itemAttributeValues, b.paperQuality, 'Paper quality not found');
    if (this.kind.type === 'paper' && b.paperMill !== undefined) b.millValueId = await optionalIdIn(ctx.tx, itemAttributeValues, b.paperMill, 'Paper mill not found');
    if (Array.isArray(b.taxes)) {
      b.taxes = await Promise.all(b.taxes.map(async (t: Body) => ({ ...t, itemTaxTemplateId: await optionalIdIn(ctx.tx, itemTaxTemplates, t?.itemTaxTemplateId ?? t?.itemTaxTemplate, 'Item tax template not found') })));
    }
    return this.withPaperType(ctx, b);
  }

  create = (who: Principal, body: Body) => run(this.db, who, async (ctx) => {
    const made = await this.items.create(ctx, this.kind.input(await this.withLinks(ctx, body)), { form: true });
    await this.stockLevel(ctx, made.id, body || {});
    return this.answer(ctx, made.id);
  });
  update = (who: Principal, rawId: string, body: Body) => run(this.db, who, async (ctx) => {
    const before = await this.itemOf(ctx, rawId);
    const input = this.kind.input(await this.withLinks(ctx, body), before.attributes);
    if (Object.keys(input).length) await this.items.update(ctx, before.id, input, { form: true });
    await this.stockLevel(ctx, before.id, body || {});
    const change = statusChange(body || {});
    if (change && change.to !== before.status) await this.items.setStatus(ctx, before.id, change.to, change.reason ?? undefined);
    return this.answer(ctx, before.id);
  });
}

/**
 * The Paper master as the current app's /admin/paper routes (main:backend/modules/master/routes/paper.routes.js): the
 * platform's items of type paper (named from quality, GSM and mill). Rights: the platform's item_read / item_create /
 * item_update (rights-map.ts: paper_* → item_*); the current list and /dropdown were open to any signed-in user.
 */
@CompatController('paper')
export class CompatPaperController {
  private readonly routes: ItemRoutes;
  constructor(private readonly db: DbService, itemsService: ItemsService, reorder: ReorderService, private readonly variantsService: ItemVariantsService) { this.routes = new ItemRoutes(db, itemsService, reorder, PAPER); }

  /** The list; the app shell's preload with item_pick only: the active papers' names and codes (pickerList) */
  @Get()
  @RequirePermission(ITEM_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'item_read', query);
    const page = await this.routes.list(who, ask.query);
    return oldOk('Papers fetched successfully', ask.full ? page : { ...page, data: pickedItems(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(ITEM_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) { return oldOk('Papers fetched for dropdown', pickedItems(who, await this.routes.dropdown(who, query))); }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Paper created successfully', await this.routes.create(who, body)); }

  @Get(':id')
  @RequirePermission('item_read')
  async get(@Auth() who: Principal, @Param('id') id: string) { return oldOk('Paper fetched successfully', await this.routes.get(who, id)); }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return oldOk('Paper updated successfully', await this.routes.update(who, id, body)); }

  /**
   * A paper's template and its variants (ERPNext: the template's Variants on the item dashboard; report 2026-12-01): of
   * a template, itself; of a variant, its template. Each variant with its size, status and stock (its stock unit, all
   * stores); `current` the paper asked about
   */
  @Get(':id/variants')
  @RequirePermission('item_read')
  async variants(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Paper variants', await read(this.db, who, async (ctx) => {
      const paperId = await idIn(ctx.tx, items, id, 'Paper not found');
      const [paper] = await ctx.tx.select({ variantOf: items.variantOf, hasVariants: items.hasVariants, itemType: items.itemType }).from(items).where(eq(items.id, paperId));
      if (!paper || paper.itemType !== 'paper') throw new CompatError(404, 'Paper not found');
      const templateId = paper.hasVariants ? paperId : paper.variantOf;
      if (!templateId) return { template: null, variants: [] };
      const t = await this.variantsService.get(ctx, templateId);
      return mongoIds({
        template: { id: t.id, code: t.code, name: t.name, status: t.status, attributeRows: t.attributeRows },
        variants: t.variantItems.map((v) => ({ ...v, current: v.id === paperId })),
      });
    }));
  }
}

/**
 * The Ink & Chemical master as the current app's /admin/ink-and-chemical routes: the platform's items of type ink
 * (the item code is the platform's item code: given on create, can't change). Rights: item_read / item_create /
 * item_update (rights-map.ts: inkAndChemical_* → item_*). Not kept: the ink's supplier, estimated rate, product group
 * and other stock code (answered null).
 */
@CompatController('ink-and-chemical')
export class CompatInkController {
  private readonly routes: ItemRoutes;
  constructor(db: DbService, itemsService: ItemsService, reorder: ReorderService) { this.routes = new ItemRoutes(db, itemsService, reorder, INK); }

  /** The list; the app shell's preload with item_pick only: the active inks' and chemicals' names and codes (pickerList) */
  @Get()
  @RequirePermission(ITEM_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'item_read', query);
    const page = await this.routes.list(who, ask.query);
    return oldOk('Ink and chemicals fetched successfully', ask.full ? page : { ...page, data: pickedItems(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(ITEM_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) { return oldOk('Inks and chemicals fetched for dropdown', pickedItems(who, await this.routes.dropdown(who, query))); }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Ink and chemical created successfully', await this.routes.create(who, body)); }

  @Get(':id')
  @RequirePermission('item_read')
  async get(@Auth() who: Principal, @Param('id') id: string) { return oldOk('Ink and chemical fetched successfully', await this.routes.get(who, id)); }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return oldOk('Ink and chemical updated successfully', await this.routes.update(who, id, body)); }
}
