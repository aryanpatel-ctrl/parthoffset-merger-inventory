import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { items } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ItemInput, ItemsService } from '../../../modules/masters/items.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';

/** The types with no master screen of their own: film, packing, and the rest such as blank CTP plates */
const TYPES = ['films', 'packing', 'other'];
const NOT_FOUND = 'Item not found (removed in the meantime?). Reload the page.';
const MOST = 500;
const words = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const figure = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

/**
 * The Other Materials screen, on the one item master: an item entered on purpose, with its stock unit, purchase units and
 * inventory, not only typed on an MR line. Rights: item_read, item_create, item_update (the Paper and Ink screens' keys)
 */
@CompatController('inventory/other-items')
export class CompatOtherItemsController {
  constructor(private readonly db: DbService, private readonly items: ItemsService) {}

  private input(body: Record<string, unknown>): ItemInput {
    const purchaseUoms = Array.isArray(body?.purchaseUoms) ? body.purchaseUoms as { uom: string; factor: number }[] : undefined;
    return {
      name: words(body?.name) ?? undefined, stockUom: words(body?.stockUom) ?? undefined, hsnCode: words(body?.hsnCode), gstRate: figure(body?.gstRate), shelfLifeDays: figure(body?.shelfLifeDays),
      stockSection: words(body?.stockSection) ?? undefined, purchaseUoms: purchaseUoms?.filter((u) => u?.uom).map((u) => ({ uom: u.uom, factor: Number(u.factor) })),
    };
  }

  /** ?type, q, status=all: inactive ones too */
  @Get()
  @RequirePermission('item_read')
  async list(@Auth() who: Principal, @Query('type') type?: string, @Query('q') q?: string, @Query('status') status?: string) {
    return oldOk('Other materials', await read(this.db, who, async (ctx) => {
      if (type && !TYPES.includes(type)) throw new CompatError(400, `The type is one of: ${TYPES.join(', ')}`);
      const out = [];
      for (const t of type ? [type] : TYPES) {
        const page = await this.items.list(ctx, { type: t, q, status: status === 'all' ? 'all' : undefined, limit: String(MOST) });
        for (const row of page.data) out.push(await this.items.get(ctx, row.id));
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
      return mongoIds(await this.items.create(ctx, { ...this.input(body), itemType }));
    }));
  }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Material saved', await run(this.db, who, async (ctx) => mongoIds(await this.items.update(ctx, await this.ownId(ctx, id), this.input(body)))));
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
