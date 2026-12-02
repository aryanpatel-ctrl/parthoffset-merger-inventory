import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { itemGroups, items, itemTaxTemplates } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ItemInput, ItemsService } from '../../../modules/masters/items.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { collectPages, mongoIds, OLD_MAX_LIMIT } from '../../compat-shapes';
import { optionalIdIn, read, run } from '../shared';
import { allowanceIn } from './old-masters';

/** The types with no master screen of their own: film, packing, and the rest such as blank CTP plates */
const TYPES = ['films', 'packing', 'other'];
const NOT_FOUND = 'Item not found (removed in the meantime?). Reload the page.';
const words = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const figure = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

/**
 * The Other Materials screen, on the one item master: an item entered on purpose, with its stock unit, purchase units and
 * inventory, not only typed on an MR line. Rights: item_read, item_create, item_update (the Paper and Ink screens' keys)
 */
@CompatController('inventory/other-items')
export class CompatOtherItemsController {
  constructor(private readonly db: DbService, private readonly items: ItemsService) {}

  private async input(ctx: Parameters<Parameters<typeof run>[2]>[0], body: Record<string, unknown>): Promise<ItemInput> {
    const purchaseUoms = Array.isArray(body?.purchaseUoms) ? body.purchaseUoms as { uom: string; factor: number }[] : undefined;
    return {
      name: words(body?.name) ?? undefined, stockUom: words(body?.stockUom) ?? undefined, hsnCode: words(body?.hsnCode), shelfLifeDays: figure(body?.shelfLifeDays),
      // Its taxes rows (ERPNext Item.taxes: [{ itemTaxTemplate, validFrom }]); a GST % only (an older screen): that rate's template
      ...(Array.isArray(body?.taxes)
        ? { taxes: await Promise.all(body.taxes.map(async (t: Record<string, unknown>) => ({ itemTaxTemplateId: await optionalIdIn(ctx.tx, itemTaxTemplates, t?.itemTaxTemplateId ?? t?.itemTaxTemplate, 'Item tax template not found'), validFrom: t?.validFrom ?? null }))) }
        : body?.gstRate !== undefined ? { gstRate: figure(body.gstRate) } : {}),
      stockSection: words(body?.stockSection) ?? undefined, purchaseUoms: purchaseUoms?.filter((u) => u?.uom).map((u) => ({ uom: u.uom, factor: Number(u.factor) })),
      // Its group (Master › Item Group) and the unit it is bought in (report 2026-12-01)
      ...(body?.itemGroup !== undefined ? { itemGroupId: await optionalIdIn(ctx.tx, itemGroups, body.itemGroup, 'Item group not found') } : {}),
      ...(body?.purchaseUom !== undefined ? { purchaseUom: words(body.purchaseUom) } : {}),
      // ERPNext's Over Delivery/Receipt Allowance % (report 2026-12-01 item 20): '' or null the plant's setting
      ...(body?.overDeliveryReceiptAllowance !== undefined ? { overDeliveryReceiptAllowance: allowanceIn(body.overDeliveryReceiptAllowance) } : {}),
    };
  }

  /** ?type, q, status=all: inactive ones too; ?itemGroup= an item group (its whole branch) */
  @Get()
  @RequirePermission('item_read')
  async list(@Auth() who: Principal, @Query('type') type?: string, @Query('q') q?: string, @Query('status') status?: string, @Query('itemGroup') itemGroup?: string) {
    return oldOk('Other materials', await read(this.db, who, async (ctx) => {
      if (type && !TYPES.includes(type)) throw new CompatError(400, `The type is one of: ${TYPES.join(', ')}`);
      const groupId = itemGroup ? await optionalIdIn(ctx.tx, itemGroups, itemGroup, 'Item group not found') : null;
      // Every row of each type (page by page, none dropped), then read in one batch
      const out = [];
      for (const t of type ? [type] : TYPES) {
        const page = await collectPages({ page: 1, limit: OLD_MAX_LIMIT }, (p, limit) => this.items.list(ctx, { type: t, q, status: status === 'all' ? 'all' : undefined, page: String(p), limit: String(limit), groupId }));
        out.push(...await this.items.getMany(ctx, page.data.map((row) => row.id)));
      }
      return mongoIds(out);
    }));
  }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Material added', await run(this.db, who, async (ctx) => {
      const itemType = words(body?.itemType) ?? '';
      if (!TYPES.includes(itemType)) throw new CompatError(400, `The type is one of: ${TYPES.join(', ')}`);
      return mongoIds(await this.items.create(ctx, { ...(await this.input(ctx, body)), itemType }));
    }));
  }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Material saved', await run(this.db, who, async (ctx) => mongoIds(await this.items.update(ctx, await this.ownId(ctx, id), await this.input(ctx, body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('item_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Material status changed', await run(this.db, who, async (ctx) => mongoIds(await this.items.setStatus(ctx, await this.ownId(ctx, id), Number(body?.status), words(body?.reason) ?? undefined))));
  }

  /** Paper, ink and finished goods stay on their own screens */
  private async ownId(ctx: Parameters<Parameters<typeof run>[2]>[0], id: string) {
    const itemId = await platformId(ctx.tx, items, id, NOT_FOUND);
    if (!TYPES.includes((await this.items.get(ctx, itemId)).itemType)) throw new CompatError(400, 'This item is kept on its own screen');
    return itemId;
  }
}
