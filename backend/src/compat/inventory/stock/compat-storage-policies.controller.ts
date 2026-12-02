import { Body, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { locationPaths } from '../../../core/org/location-tree';
import { DbService } from '../../../db/db.service';
import { items, materialStoragePolicies, plants, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { STOCK_READ, STOCK_UPDATE } from '../../../modules/stock/domain/reorder-rules';
import { StoragePolicyService } from '../../../modules/stock/storage-policy.service';
import { FloorTopUpService } from '../../../modules/stock/floor-top-up.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, read, run } from '../shared';

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const figure = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v));

/**
 * The Storage Policy screen (owner's blueprint 2026-11-07): where an item or a whole item type is kept at a plant. No
 * reader yet: the forms keep asking the place, and read this when each comes to use it. Rights: stock_read to read,
 * stock_update to change
 */
@CompatController('inventory/storage-policies')
export class CompatStoragePoliciesController {
  constructor(private readonly db: DbService, private readonly policies: StoragePolicyService, private readonly floor: FloorTopUpService) {}

  /** The floor items of a plant below their floor Min, and what a top-up would move (?plantId; none: every plant) */
  @Get('floor-top-up')
  @RequirePermission(STOCK_READ)
  async floorShort(@Auth() who: Principal, @Query('plantId') plantId?: string) {
    return oldOk('Floor below Min', await read(this.db, who, async (ctx) => {
      const ids = plantId ? [await idIn(ctx.tx, plants, plantId, 'Plant not found')] : (await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.status, 1))).map((p) => p.id);
      const rows = [];
      for (const id of ids) rows.push(...(await this.floor.shortages(ctx, id)));
      return mongoIds({ data: rows });
    }));
  }

  /** Ask the store: a draft stock transfer to the floor for each below its Min ({ plantId, itemIds? }) */
  @Post('floor-top-up')
  @RequirePermission('stock_post')
  async floorTopUp(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    const made = await run(this.db, who, async (ctx) => {
      const plantId = await idIn(ctx.tx, plants, body?.plantId, 'Plant not found');
      const itemIds = Array.isArray(body?.itemIds) ? await Promise.all((body.itemIds as unknown[]).map((i) => idIn(ctx.tx, items, i, 'Item not found'))) : undefined;
      return this.floor.request(ctx, plantId, itemIds, who);
    });
    if (!made.length) return oldOk('Nothing to ask: every floor item is at its Min, already asked, or the store has none', mongoIds({ transfers: [] }));
    return oldOk(`Asked the store: ${made.map((t) => t.number ?? 'draft transfer').join(', ')}`, mongoIds({ transfers: made.map((t) => ({ id: t.id, number: t.number, status: t.status })) }));
  }

  /** ?search; with the plants and their usable places to choose from */
  @Get()
  @RequirePermission(STOCK_READ)
  async list(@Auth() who: Principal, @Query('search') search?: string) {
    return oldOk('Storage policies', await read(this.db, who, async (ctx) => {
      const rows = await this.policies.list(ctx, { search: text(search) });
      const plantList = await ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));
      const all = await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, kind: storageLocations.kind, plantId: storageLocations.plantId, parentId: storageLocations.parentId, isGroup: storageLocations.isGroup, status: storageLocations.status })
        .from(storageLocations).orderBy(asc(storageLocations.name));
      // The warehouses stock is kept in (never a group warehouse), each named by its path (Stores - AHD › Rack A › Bin 3)
      const plantCodes = new Map((await ctx.tx.select({ id: plants.id, code: plants.code }).from(plants)).map((p) => [p.id, p.code]));
      const paths = locationPaths(all, plantCodes);
      const places = all.filter((l) => l.status === 1 && !l.isGroup && (l.kind === 'store' || l.kind === 'production'))
        .map((l) => ({ id: l.id, name: paths.get(l.id) ?? l.name, kind: l.kind, plantId: l.plantId })).sort((a, b) => a.name.localeCompare(b.name));
      return mongoIds({ data: rows, plants: plantList, locations: places });
    }));
  }

  /** A policy: the first for its item or type at the plant, or a change of it */
  @Post()
  @RequirePermission(STOCK_UPDATE)
  async save(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Storage policy saved', await run(this.db, who, async (ctx) => {
      const place = (v: unknown) => optionalIdIn(ctx.tx, storageLocations, v || null, 'Storage location not found');
      if (body?.allowedLocationIds !== undefined && !Array.isArray(body.allowedLocationIds)) throw new CompatError(400, 'The allowed locations are a list');
      const allowed: string[] = [];
      for (const id of (body?.allowedLocationIds ?? []) as unknown[]) allowed.push(await idIn(ctx.tx, storageLocations, id, 'Storage location not found'));
      return mongoIds(await this.policies.save(ctx, {
        plantId: await idIn(ctx.tx, plants, body?.plantId, 'Choose the plant'), itemId: await optionalIdIn(ctx.tx, items, body?.itemId || null, 'Item not found'), itemType: text(body?.itemType) || null,
        receivingLocationId: await place(body?.receivingLocationId), issueLocationId: await place(body?.issueLocationId), replenishFromLocationId: await place(body?.replenishFromLocationId), allowedLocationIds: allowed,
        storageConditions: body?.storageConditions, floorMin: figure(body?.floorMin), floorMax: figure(body?.floorMax),
      }));
    }));
  }

  @Delete(':id')
  @RequirePermission(STOCK_UPDATE)
  async remove(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Storage policy removed', await run(this.db, who, async (ctx) => {
      await this.policies.remove(ctx, await platformId(ctx.tx, materialStoragePolicies, id, 'Policy not found (removed in the meantime?). Reload the page.'));
      return null;
    }));
  }
}
