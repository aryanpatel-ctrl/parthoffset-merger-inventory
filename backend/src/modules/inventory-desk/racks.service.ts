import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { lotRacks, storageLocations, storeRacks } from '../../db/schema';

/** A lot as the pages name it: the item, its place and its batch (the pallet's number) */
export interface LotRef { itemId: string; storageLocationId: string; batch: string }

/**
 * Racks of the stores, and the rack each pallet stands in (owner 2027-01-01). A label on a lot: stock is counted by its
 * place as before, putting away or moving within a store posts nothing. A lot received since waits to be put away until
 * it has one; an older lot simply has none
 */
@Injectable()
export class RacksService {
  async list(ctx: Ctx, plantId: string) {
    return (await ctx.tx.execute<{ id: string; name: string; status: number; maxPallets: number | null; storageLocationId: string; location: string; pallets: number }>(sql`
      select r.id, r.name, r.status, r.max_pallets as "maxPallets", r.storage_location_id as "storageLocationId", l.name as location,
        (select count(*)::int from lot_racks x join stock_balances b on b.storage_location_id = x.storage_location_id and b.item_id = x.item_id and b.batch = x.batch and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 where x.rack_id = r.id) as pallets
      from store_racks r join storage_locations l on l.id = r.storage_location_id where l.plant_id = ${plantId} order by l.name, length(r.name), r.name`)).rows;
  }

  /** The stores a rack may be in */
  async stores(ctx: Ctx, plantId: string) {
    return (await ctx.tx.execute<{ id: string; name: string }>(sql`select id, name from storage_locations where plant_id = ${plantId} and kind = 'store' and status = 1 and not is_group order by code`)).rows;
  }

  private nameOf(v: unknown) {
    const name = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 40) throw new DomainError('The rack\'s name is 1 to 40 characters', 422);
    return name;
  }

  /** How many pallets it holds; empty: no limit */
  private limitOf(v: unknown) {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 100000) throw new DomainError('How many pallets the rack holds: a whole number, 1 or more (empty: no limit)', 422);
    return n;
  }

  async add(ctx: Ctx, plantId: string, input: { storageLocationId?: string; name?: unknown; maxPallets?: unknown }) {
    const [loc] = await ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, input.storageLocationId ?? '00000000-0000-0000-0000-000000000000')).limit(1);
    if (!loc || loc.plantId !== plantId || loc.status !== 1 || loc.isGroup || loc.kind !== 'store') throw new DomainError('Choose the store the rack is in', 422);
    const name = this.nameOf(input.name);
    await this.assertFree(ctx, loc.id, name);
    const [row] = await ctx.tx.insert(storeRacks).values({ tenantId: ctx.tenantId, storageLocationId: loc.id, name, maxPallets: this.limitOf(input.maxPallets), createdBy: ctx.userId }).returning({ id: storeRacks.id });
    return row;
  }

  private async assertFree(ctx: Ctx, locationId: string, name: string, except?: string) {
    const [same] = await ctx.tx.select({ id: storeRacks.id }).from(storeRacks).where(and(eq(storeRacks.storageLocationId, locationId), sql`lower(${storeRacks.name}) = ${name.toLowerCase()}`)).limit(1);
    if (same && same.id !== except) throw new DomainError(`${name} is there already`, 409);
  }

  /** Renamed, its limit changed (never below what stands in it), or taken out of use (never while pallets stand in it) */
  async change(ctx: Ctx, plantId: string, id: string, input: { name?: unknown; active?: boolean; maxPallets?: unknown }) {
    const rack = (await this.list(ctx, plantId)).find((r) => r.id === id);
    if (!rack) throw new DomainError('Rack not found', 404);
    const name = input.name === undefined ? rack.name : this.nameOf(input.name);
    if (name !== rack.name) await this.assertFree(ctx, rack.storageLocationId, name, id);
    if (input.active === false && rack.pallets) throw new DomainError(`${rack.name} has ${rack.pallets} pallet${rack.pallets > 1 ? 's' : ''} in it: move them first`, 409);
    const maxPallets = input.maxPallets === undefined ? rack.maxPallets : this.limitOf(input.maxPallets);
    if (maxPallets !== null && maxPallets !== rack.maxPallets && maxPallets < rack.pallets) throw new DomainError(`${rack.pallets} pallets stand in ${rack.name}: it can't hold only ${maxPallets}`, 409);
    await ctx.tx.update(storeRacks).set({ name, maxPallets, status: input.active === undefined ? rack.status : input.active ? 1 : 0 }).where(eq(storeRacks.id, id));
  }

  /** These lots came in: each waits to be put away (one that stands in a rack already stays there) */
  async arrived(ctx: Ctx, lots: LotRef[]) {
    for (const l of lots.filter((x) => x.batch)) await ctx.tx.insert(lotRacks).values({ tenantId: ctx.tenantId, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch }).onConflictDoNothing();
  }

  /** As a page names it: only a lot of this plant that is there */
  async put(ctx: Ctx, plantId: string, lot: LotRef, rackId: string) {
    const there = (await ctx.tx.execute(sql`select 1 from stock_balances where plant_id = ${plantId} and item_id = ${lot.itemId} and storage_location_id = ${lot.storageLocationId} and batch = ${lot.batch} and stock_type = 'unrestricted' and special_stock = '' and quantity > 0`)).rows.length > 0;
    if (!there) throw new DomainError(`${lot.batch} is not there any more. Reload the page.`, 409);
    return this.place(ctx, lot, rackId);
  }

  /** A lot put in a rack of its own store */
  async place(ctx: Ctx, lot: LotRef, rackId: string) {
    // Locked: two people can't both fill its last place
    const [rack] = await ctx.tx.select().from(storeRacks).where(eq(storeRacks.id, rackId)).for('update').limit(1);
    if (!rack || rack.status !== 1) throw new DomainError('Choose the rack', 422);
    if (rack.storageLocationId !== lot.storageLocationId) throw new DomainError(`${rack.name} is in another store: move the pallet there first`, 422);
    if (rack.maxPallets !== null) {
      const [{ n, here }] = (await ctx.tx.execute<{ n: number; here: boolean }>(sql`
        select count(*)::int as n, coalesce(bool_or(x.item_id = ${lot.itemId} and x.batch = ${lot.batch}), false) as here from lot_racks x join stock_balances b on b.storage_location_id = x.storage_location_id and b.item_id = x.item_id and b.batch = x.batch
          and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 where x.rack_id = ${rack.id}`)).rows;
      if (!here && n >= rack.maxPallets) throw new DomainError(`${rack.name} is full: it holds ${rack.maxPallets} pallet${rack.maxPallets > 1 ? 's' : ''}. Choose another rack.`, 409);
    }
    const now = new Date();
    await ctx.tx.insert(lotRacks).values({ tenantId: ctx.tenantId, ...lot, rackId, placedBy: ctx.userId, placedAt: now })
      .onConflictDoUpdate({ target: [lotRacks.tenantId, lotRacks.storageLocationId, lotRacks.itemId, lotRacks.batch], set: { rackId, placedBy: ctx.userId, placedAt: now } });
    return rack.name;
  }
}
