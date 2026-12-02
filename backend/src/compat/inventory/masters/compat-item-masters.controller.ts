import { Body, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import {
  clients, companies, hsnCodes, itemAttributes, itemAttributeValues, itemGroups, itemPrices, items, itemTaxTemplates, priceLists, products, storageLocations, suppliers, users,
} from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PAPER_FIELDS, PaperField } from '../../../modules/masters/domain/item-attributes';
import { HsnCodesService } from '../../../modules/masters/hsn-codes.service';
import { ItemAttributesService } from '../../../modules/masters/item-attributes.service';
import { ItemGroupsService } from '../../../modules/masters/item-groups.service';
import { ItemPricesService, PriceListsService } from '../../../modules/masters/item-prices.service';
import { ItemTaxTemplatesService } from '../../../modules/masters/item-tax.service';
import { ItemVariantsService } from '../../../modules/masters/item-variants.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { dateOf } from '../../../common/fields';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { optionalIdIn, read, run } from '../shared';
import { masterListAsk, pageOfRows } from '../stock/master-list-ask';
import { listAsk } from '../../orders/production/list-ask';
import { ITEM_PICKERS } from './pick';

type Body = Record<string, unknown>;
type Table = Parameters<typeof platformId>[1];
const reasonOf = (body: Body) => (typeof body?.reason === 'string' ? body.reason : undefined);
/** The tabs of a master that is disabled, never deleted: Active (enabled) and Inactive (disabled) */
const disabledOf = (statuses: number[]) => statuses.filter((s) => s === 0 || s === 1).map((s) => s === 0);
/** A list in the Job Sheet layout (its tab asked) a page of rows; the boxes' plain asks the whole list */
const answerList = <T>(ask: { layout: boolean }, rows: T[], query: Body) => (ask.layout ? pageOfRows(mongoIds(rows), query) : mongoIds(rows));
/** An id the screens keep as the platform's (null when none is given) */
const idOrNull = (ctx: Ctx, table: Table, value: unknown, notFound: string) => optionalIdIn(ctx.tx, table, value === '' ? null : value, notFound);
/** A taxes grid as the platform's ids (Master › Item Tax Template) */
const taxesIn = async (ctx: Ctx, value: unknown) => (Array.isArray(value)
  ? Promise.all(value.map(async (t: Body) => ({ itemTaxTemplateId: await idOrNull(ctx, itemTaxTemplates, t?.itemTaxTemplateId ?? t?.itemTaxTemplate, 'Item tax template not found'), validFrom: t?.validFrom ?? null })))
  : undefined);

/** A record with its change history (who changed what, why, when), oldest first */
const withHistory = async <T extends { id: string }>(ctx: Ctx, audit: AuditService, row: T) => {
  const changes = await audit.history(ctx, row.id);
  const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
  const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  return { ...row, history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) };
};

/**
 * Master › Item Attribute (ERPNext: Item Attribute with its values; report 2026-12-01 item 8), on ItemAttributesService:
 * the list (?filter= on attributeStatus: active, inactive), one with its values grid and history, add, change (its name,
 * range, values grid: renamed values' items follow), disable / enable, and Merge a value into another (POST :id/merge
 * { value, into }). The paper form's boxes: GET options?field=quality|mill|size (every role that picks items).
 * Rights: itemAttribute_*
 */
@CompatController('inventory/item-attributes')
export class CompatItemAttributesController {
  constructor(private readonly db: DbService, private readonly attributes: ItemAttributesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, itemAttributes, id, 'Item attribute not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) {
    return {
      attributeName: body?.attributeName, numericValues: body?.numericValues, fromRange: body?.fromRange, toRange: body?.toRange, increment: body?.increment, reason: reasonOf(body),
      values: Array.isArray(body?.values)
        ? await Promise.all(body.values.map(async (v: Body) => ({ id: await idOrNull(ctx, itemAttributeValues, v?._id ?? v?.id, 'Value not found (reload the page)'), attributeValue: v?.attributeValue, abbr: v?.abbr })))
        : undefined,
    };
  }

  @Get()
  @RequirePermission('itemAttribute_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'attributeStatus');
    return oldOk('Item attributes', await read(this.db, who, async (ctx) => answerList(ask, await this.attributes.list(ctx, { disabled: disabledOf(ask.statuses), q: ask.q }), query)));
  }

  @Get('options')
  @RequirePermission(ITEM_PICKERS)
  async options(@Auth() who: Principal, @Query('field') field?: string) {
    if (!field || !(field in PAPER_FIELDS) || field === 'gsm') throw new CompatError(400, 'Ask for the values of quality, mill or size');
    return oldOk('Attribute values', await read(this.db, who, async (ctx) => mongoIds(await this.attributes.options(ctx, field as PaperField))));
  }

  @Get(':id')
  @RequirePermission('itemAttribute_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Item attribute', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.attributes.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('itemAttribute_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Item attribute added', await run(this.db, who, async (ctx) => mongoIds(await this.attributes.create(ctx, await this.input(ctx, body)))));
  }

  @Put(':id')
  @RequirePermission('itemAttribute_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item attribute saved', await run(this.db, who, async (ctx) => mongoIds(await this.attributes.update(ctx, await this.idOf(ctx, id), await this.input(ctx, body)))));
  }

  @Post(':id/disabled')
  @HttpCode(200)
  @RequirePermission('itemAttribute_update')
  async disabled(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item attribute changed', await run(this.db, who, async (ctx) => mongoIds(await this.attributes.setDisabled(ctx, await this.idOf(ctx, id), body?.disabled, reasonOf(body)))));
  }

  @Post(':id/merge')
  @HttpCode(200)
  @RequirePermission('itemAttribute_update')
  async merge(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Value merged', await run(this.db, who, async (ctx) => {
      const value = await idOrNull(ctx, itemAttributeValues, body?.value, 'Value not found (reload the page)');
      const into = await idOrNull(ctx, itemAttributeValues, body?.into, 'Value not found (reload the page)');
      if (!value) throw new CompatError(400, 'Choose the value to merge');
      return mongoIds(await this.attributes.mergeValue(ctx, await this.idOf(ctx, id), value, into, reasonOf(body)));
    }));
  }
}

/**
 * Item templates and variants (ERPNext: has_variants, the template's Variants, Create Variants; report 2026-12-01
 * item 8), on ItemVariantsService and the item master: the templates list (?search, ?status=all), one template with its
 * attribute rows and its variants with their stock, a new template (POST: quality, GSM, mill), its fields changed (PUT:
 * the variants take the ones Item Variant Settings lists) and Create Variants (POST :id/variants { sizes: [value ids],
 * newSizes: [{ widthIn, lengthIn }] }). Rights: the item master's
 */
@CompatController('inventory/item-templates')
export class CompatItemTemplatesController {
  constructor(private readonly db: DbService, private readonly variants: ItemVariantsService, private readonly items: ItemsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, items, id, 'Template not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) {
    return {
      ...(body?.paperQuality !== undefined ? { qualityValueId: await idOrNull(ctx, itemAttributeValues, body.paperQuality, 'Paper quality not found') } : {}),
      ...(body?.paperMill !== undefined ? { millValueId: await idOrNull(ctx, itemAttributeValues, body.paperMill, 'Paper mill not found') } : {}),
      ...(body?.gsm !== undefined ? { attributes: { gsm: Number(body.gsm) } } : {}),
      ...(body?.itemGroup !== undefined ? { itemGroupId: await idOrNull(ctx, itemGroups, body.itemGroup, 'Item group not found') } : {}),
      ...(body?.taxes !== undefined ? { taxes: await taxesIn(ctx, body.taxes) } : {}),
      ...(body?.hsnCode !== undefined ? { hsnCode: (body.hsnCode as string) || null } : {}),
      ...(body?.purchaseUom !== undefined ? { purchaseUom: (body.purchaseUom as string) || null } : {}),
      ...(body?.description !== undefined ? { description: (body.description as string) || null } : {}),
      reason: reasonOf(body) ?? null,
    };
  }

  @Get()
  @RequirePermission('item_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Item templates', await read(this.db, who, async (ctx) => {
      const page = await this.variants.templates(ctx, { itemType: 'paper', q: (query.search as string) || undefined, status: query.status === 'all' ? 'all' : query.status === '0' ? '0' : undefined, page: String(query.page ?? 1), limit: String(query.limit ?? 50) });
      // The variants of each template on the page
      const counts = page.data.length ? await ctx.tx.select({ id: items.variantOf, n: sql<number>`count(*)::int` }).from(items).where(inArray(items.variantOf, page.data.map((r) => r.id))).groupBy(items.variantOf) : [];
      return mongoIds({ ...page, data: page.data.map((r) => ({ ...r, variants: counts.find((c) => c.id === r.id)?.n ?? 0 })) });
    }));
  }

  @Get(':id')
  @RequirePermission('item_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Item template', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.variants.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Template added', await run(this.db, who, async (ctx) => {
      const made = await this.items.create(ctx, { itemType: 'paper', hasVariants: true, ...(await this.input(ctx, body)), reason: reasonOf(body) ?? 'Added as a template' });
      return mongoIds(await this.variants.get(ctx, made.id));
    }));
  }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Template saved', await run(this.db, who, async (ctx) => {
      const templateId = await this.idOf(ctx, id);
      const { attributes: _a, qualityValueId: _q, millValueId: _m, ...fields } = await this.input(ctx, body) as Record<string, unknown>;
      await this.items.update(ctx, templateId, fields);
      if (body?.status === 0 || body?.status === 1) await this.items.setStatus(ctx, templateId, body.status, reasonOf(body));
      return mongoIds(await this.variants.get(ctx, templateId));
    }));
  }

  @Post(':id/variants')
  @RequirePermission('item_create')
  async createVariants(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Variants made', await run(this.db, who, async (ctx) => {
      const sizeValueIds = Array.isArray(body?.sizes) ? await Promise.all(body.sizes.map((s) => idOrNull(ctx, itemAttributeValues, s, 'Size not found (reload the page)'))) : [];
      return mongoIds(await this.variants.createVariants(ctx, await this.idOf(ctx, id), { sizeValueIds, newSizes: Array.isArray(body?.newSizes) ? body.newSizes as { widthIn?: unknown; lengthIn?: unknown }[] : [], reason: reasonOf(body) }));
    }));
  }
}

/**
 * Master › Item Tax Template (ERPNext: Item Tax Template; report 2026-12-01 item 11), on ItemTaxTemplatesService: the
 * list (?filter= on templateStatus), one with its history, add, change, disable / enable. The taxes grids' box: GET
 * options (every role that picks items). Rights: itemTaxTemplate_*
 */
@CompatController('inventory/item-tax-templates')
export class CompatItemTaxTemplatesController {
  constructor(private readonly db: DbService, private readonly templates: ItemTaxTemplatesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, itemTaxTemplates, id, 'Item tax template not found (removed in the meantime?). Reload the page.'); }
  private input(body: Body) { return { title: body?.title, gstRate: body?.gstRate, gstTreatment: body?.gstTreatment, reason: reasonOf(body) }; }

  @Get()
  @RequirePermission('itemTaxTemplate_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'templateStatus');
    return oldOk('Item tax templates', await read(this.db, who, async (ctx) => answerList(ask, await this.templates.list(ctx, { disabled: disabledOf(ask.statuses), q: ask.q }), query)));
  }

  @Get('options')
  @RequirePermission(ITEM_PICKERS)
  async options(@Auth() who: Principal) { return oldOk('Item tax templates', await read(this.db, who, async (ctx) => mongoIds(await this.templates.options(ctx)))); }

  @Get(':id')
  @RequirePermission('itemTaxTemplate_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Item tax template', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.templates.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('itemTaxTemplate_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Item tax template added', await run(this.db, who, async (ctx) => mongoIds(await this.templates.create(ctx, this.input(body))))); }

  @Put(':id')
  @RequirePermission('itemTaxTemplate_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item tax template saved', await run(this.db, who, async (ctx) => mongoIds(await this.templates.update(ctx, await this.idOf(ctx, id), this.input(body)))));
  }

  @Post(':id/disabled')
  @HttpCode(200)
  @RequirePermission('itemTaxTemplate_update')
  async disabled(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item tax template changed', await run(this.db, who, async (ctx) => mongoIds(await this.templates.setDisabled(ctx, await this.idOf(ctx, id), body?.disabled, reasonOf(body)))));
  }
}

/**
 * Master › GST HSN Code (india_compliance: GST HSN Code with its taxes; report 2026-12-01 item 11), on HsnCodesService:
 * the list (?filter= on hsnStatus), one with its taxes rows and history, add, change its words and taxes (its code
 * stays), disable / enable. The item forms' box: GET options. Rights: hsn_*
 */
@CompatController('inventory/hsn-codes')
export class CompatHsnCodesController {
  constructor(private readonly db: DbService, private readonly hsn: HsnCodesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, hsnCodes, id, 'GST HSN code not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) { return { hsnCode: body?.hsnCode, description: body?.description, taxes: await taxesIn(ctx, body?.taxes), reason: reasonOf(body) }; }

  @Get()
  @RequirePermission('hsn_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'hsnStatus');
    return oldOk('GST HSN codes', await read(this.db, who, async (ctx) => answerList(ask, await this.hsn.list(ctx, { disabled: disabledOf(ask.statuses), q: ask.q }), query)));
  }

  @Get('options')
  @RequirePermission(ITEM_PICKERS)
  async options(@Auth() who: Principal) { return oldOk('GST HSN codes', await read(this.db, who, (ctx) => this.hsn.options(ctx))); }

  @Get(':id')
  @RequirePermission('hsn_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('GST HSN code', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.hsn.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('hsn_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('GST HSN code added', await run(this.db, who, async (ctx) => mongoIds(await this.hsn.create(ctx, await this.input(ctx, body))))); }

  @Put(':id')
  @RequirePermission('hsn_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('GST HSN code saved', await run(this.db, who, async (ctx) => mongoIds(await this.hsn.update(ctx, await this.idOf(ctx, id), await this.input(ctx, body)))));
  }

  @Post(':id/disabled')
  @HttpCode(200)
  @RequirePermission('hsn_update')
  async disabled(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('GST HSN code changed', await run(this.db, who, async (ctx) => mongoIds(await this.hsn.setDisabled(ctx, await this.idOf(ctx, id), body?.disabled, reasonOf(body)))));
  }
}

/**
 * Master › Item Group (ERPNext: Item Group tree with its defaults and taxes; report 2026-12-01 item 9), on
 * ItemGroupsService: the tree in order (?itemType=, ?search=, ?filter= on groupStatus), one with its defaults, taxes and
 * history, add under a group, change (name, HSN, Is Group, parentItemGroup: moved, item type right under the root,
 * defaults and taxes grids), disable / enable. The item forms' box and the lists' filter: GET options?itemType=.
 * Rights: itemGroup_*
 */
@CompatController('inventory/item-groups')
export class CompatItemGroupsController {
  constructor(private readonly db: DbService, private readonly groups: ItemGroupsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, itemGroups, id, 'Item group not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) {
    return {
      itemGroupName: body?.itemGroupName, isGroup: body?.isGroup, itemType: body?.itemType, hsnCode: body?.hsnCode === undefined ? undefined : body.hsnCode || null, reason: reasonOf(body),
      parentItemGroupId: body?.parentItemGroup === undefined ? undefined : await idOrNull(ctx, itemGroups, body.parentItemGroup, 'The group it goes under was not found'),
      taxes: await taxesIn(ctx, body?.taxes),
      defaults: Array.isArray(body?.defaults) ? await Promise.all(body.defaults.map(async (d: Body) => ({
        companyId: await idOrNull(ctx, companies, d?.company, 'Company not found'),
        defaultWarehouseId: await idOrNull(ctx, storageLocations, d?.defaultWarehouse, 'Store not found'),
        defaultSupplierId: await idOrNull(ctx, suppliers, d?.defaultSupplier, 'Supplier not found'),
        defaultPriceListId: await idOrNull(ctx, priceLists, d?.defaultPriceList, 'Price list not found'),
      }))) : undefined,
    };
  }

  @Get()
  @RequirePermission('itemGroup_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'groupStatus');
    return oldOk('Item groups', await read(this.db, who, async (ctx) => mongoIds(await this.groups.tree(ctx, { itemType: query.itemType, disabled: disabledOf(ask.statuses), q: ask.q }))));
  }

  @Get('options')
  @RequirePermission(ITEM_PICKERS)
  async options(@Auth() who: Principal, @Query('itemType') itemType?: string) { return oldOk('Item groups', await read(this.db, who, async (ctx) => mongoIds(await this.groups.options(ctx, itemType)))); }

  /** What the Item Group Defaults grid offers: the companies, their stores (places stock is kept in), the active suppliers, the enabled buying price lists */
  @Get('default-choices')
  @RequirePermission('itemGroup_read')
  async defaultChoices(@Auth() who: Principal) {
    return oldOk('Item group default choices', await read(this.db, who, async (ctx) => mongoIds(await this.groups.defaultChoices(ctx))));
  }

  @Get(':id')
  @RequirePermission('itemGroup_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Item group', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.groups.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('itemGroup_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Item group added', await run(this.db, who, async (ctx) => mongoIds(await this.groups.create(ctx, await this.input(ctx, body))))); }

  @Put(':id')
  @RequirePermission('itemGroup_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item group saved', await run(this.db, who, async (ctx) => mongoIds(await this.groups.update(ctx, await this.idOf(ctx, id), await this.input(ctx, body)))));
  }

  @Post(':id/disabled')
  @HttpCode(200)
  @RequirePermission('itemGroup_update')
  async disabled(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item group changed', await run(this.db, who, async (ctx) => mongoIds(await this.groups.setDisabled(ctx, await this.idOf(ctx, id), body?.disabled, reasonOf(body)))));
  }
}

/**
 * Master › Price List (ERPNext: Price List), on PriceListsService: the list (?filter= on listStatus, ?kind=selling|buying),
 * one with its history, add, change, enable / disable. The party forms' box: GET options?kind=. Rights: priceList_*
 */
@CompatController('inventory/price-lists')
export class CompatPriceListsController {
  constructor(private readonly db: DbService, private readonly lists: PriceListsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, priceLists, id, 'Price list not found (removed in the meantime?). Reload the page.'); }
  private input(body: Body) { return { priceListName: body?.priceListName, currency: body?.currency, selling: body?.selling, buying: body?.buying, reason: reasonOf(body) }; }

  @Get()
  @RequirePermission('priceList_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'listStatus');
    return oldOk('Price lists', await read(this.db, who, async (ctx) => answerList(ask, await this.lists.list(ctx, { enabled: disabledOf(ask.statuses).map((d) => !d), q: ask.q, kind: query.kind }), query)));
  }

  @Get('options')
  @RequirePermission(['priceList_read', 'itemPrice_read', 'client_read', 'supplier_read', 'itemGroup_read'])
  async options(@Auth() who: Principal, @Query('kind') kind?: string) {
    return oldOk('Price lists', await read(this.db, who, async (ctx) => mongoIds((await this.lists.list(ctx, { enabled: [true], kind })).map(({ id, priceListName, currency, selling, buying }) => ({ id, priceListName, currency, selling, buying })))));
  }

  @Get(':id')
  @RequirePermission('priceList_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Price list', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.lists.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('priceList_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Price list added', await run(this.db, who, async (ctx) => mongoIds(await this.lists.create(ctx, this.input(body))))); }

  @Put(':id')
  @RequirePermission('priceList_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Price list saved', await run(this.db, who, async (ctx) => mongoIds(await this.lists.update(ctx, await this.idOf(ctx, id), this.input(body)))));
  }

  @Post(':id/enabled')
  @HttpCode(200)
  @RequirePermission('priceList_update')
  async enabled(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Price list changed', await run(this.db, who, async (ctx) => mongoIds(await this.lists.setEnabled(ctx, await this.idOf(ctx, id), body?.enabled, reasonOf(body)))));
  }
}

/**
 * Master › Item Price (ERPNext: Item Price), on ItemPricesService: the list (?priceList, ?product, ?item, ?customer,
 * ?supplier, ?search; ?filter= on priceState: current, future, ended), one with its history, add, change (ending one is
 * its valid upto), remove one not yet in force. The Product page's Item Price connection is this list by ?product=. The
 * Customer PO form's rate for a line: GET selling-rate?product=&client=&date= (the price list's, else the product's own).
 * Rights: itemPrice_*; the rate also to whoever takes customer POs
 */
@CompatController('inventory/item-prices')
export class CompatItemPricesController {
  constructor(private readonly db: DbService, private readonly prices: ItemPricesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, itemPrices, id, 'Item price not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) {
    const id = (k: string, table: Table, words: string) => (body?.[k] === undefined ? undefined : idOrNull(ctx, table, body[k], words));
    return {
      priceListId: await id('priceList', priceLists, 'Price list not found'), productId: await id('product', products, 'Product not found'), itemId: await id('item', items, 'Item not found'),
      customerId: await id('customer', clients, 'Customer not found'), supplierId: await id('supplier', suppliers, 'Supplier not found'),
      uom: body?.uom, priceListRate: body?.priceListRate, validFrom: body?.validFrom, validUpto: body?.validUpto, note: body?.note, reason: reasonOf(body),
    };
  }

  @Get()
  @RequirePermission('itemPrice_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'priceState');
    return oldOk('Item prices', await read(this.db, who, async (ctx) => {
      const by = (k: string, table: Table) => idOrNull(ctx, table, query[k] ?? null, 'Not found');
      const rows = await this.prices.list(ctx, {
        priceListId: await by('priceList', priceLists), productId: await by('product', products), itemId: await by('item', items), customerId: await by('customer', clients), supplierId: await by('supplier', suppliers),
        q: ask.q || query.search, states: listAsk(query, 'priceState').statuses.filter((x) => ['current', 'future', 'ended'].includes(x)),
      });
      return ask.layout ? pageOfRows(mongoIds(rows), query) : mongoIds(rows);
    }));
  }

  @Get('selling-rate')
  @RequirePermission(['itemPrice_read', 'product_read', 'orderreceivedreport_create', 'orderreceivedreport_update'])
  async sellingRate(@Auth() who: Principal, @Query('product') product?: string, @Query('client') client?: string, @Query('date') date?: string) {
    return oldOk('Selling rate', await read(this.db, who, async (ctx) => {
      const productId = await idOrNull(ctx, products, product ?? null, 'Product not found');
      if (!productId) throw new CompatError(400, 'Which product?');
      const clientId = await idOrNull(ctx, clients, client ?? null, 'Client not found');
      return mongoIds(await this.prices.sellingRateOrProduct(ctx, { clientId, productId, date: date ? dateOf(date, 'The date') : null }));
    }));
  }

  @Get(':id')
  @RequirePermission('itemPrice_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Item price', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.prices.get(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('itemPrice_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Item price added', await run(this.db, who, async (ctx) => mongoIds(await this.prices.create(ctx, await this.input(ctx, body))))); }

  @Put(':id')
  @RequirePermission('itemPrice_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Item price saved', await run(this.db, who, async (ctx) => mongoIds(await this.prices.update(ctx, await this.idOf(ctx, id), await this.input(ctx, body)))));
  }

  @Delete(':id')
  @RequirePermission('itemPrice_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string) {
    return oldOk('Item price removed', await run(this.db, who, async (ctx) => mongoIds(await this.prices.remove(ctx, await this.idOf(ctx, id), reason))));
  }
}
