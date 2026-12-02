import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { assertNotGroup } from '../../core/org/location-tree';
import { Ctx } from '../../db/db.service';
import { items, materialStoragePolicies as p, plants, storageLocations } from '../../db/schema';
import { assertBought, PURCHASED_ITEM_TYPES } from '../masters/domain/item-types';
import { ItemsService } from '../masters/items.service';
import { assertSaysSomething, checkStoragePolicy, PLACE_KINDS, StorageInput, storagePolicyFor, StorageRow } from './domain/storage-policy-rules';

const STORAGE_POLICY = 'STORAGE_POLICY';
const num = (v: string | null) => (v === null ? null : Number(v));
const text = (v: number | null) => (v === null ? null : String(v));
const rowOf = (r: typeof p.$inferSelect): StorageRow => ({
  id: r.id, plantId: r.plantId, itemId: r.itemId, itemType: r.itemType, receivingLocationId: r.receivingLocationId, issueLocationId: r.issueLocationId, allowedLocationIds: r.allowedLocationIds,
  storageConditions: r.storageConditions, floorMin: num(r.floorMin), floorMax: num(r.floorMax), replenishFromLocationId: r.replenishFromLocationId,
});
const SAVED = ['receivingLocationId', 'issueLocationId', 'allowedLocationIds', 'storageConditions', 'floorMin', 'floorMax', 'replenishFromLocationId'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The one reader and writer of storage policies: one live row per item or type and plant, each change in the audit log */
@Injectable()
export class StoragePolicyService {
  constructor(private readonly items: ItemsService, private readonly audit: AuditService) {}

  /** What applies to an item at a plant: its row, and its type's for what that leaves empty */
  async of(ctx: Ctx, at: { plantId: string; item: { id: string; itemType: string } }) {
    const rows = await ctx.tx.select().from(p).where(and(eq(p.plantId, at.plantId), eq(p.status, 'active'), or(eq(p.itemId, at.item.id), eq(p.itemType, at.item.itemType))));
    const out = storagePolicyFor(rows.map(rowOf), { plantId: at.plantId, itemId: at.item.id, itemType: at.item.itemType });
    // Neither names where it is received: its item group's default store for the plant's company (ERPNext Item Group
    // Defaults default_warehouse), when that store is at this plant
    if (!out.receivingLocationId) {
      const [d] = await ctx.tx.execute<{ id: string }>(sql`
        select d.default_warehouse_id as id from item_group_defaults d join items i on i.item_group_id = d.item_group_id join plants pl on pl.company_id = d.company_id
        join storage_locations l on l.id = d.default_warehouse_id and l.plant_id = pl.id where i.id = ${at.item.id} and pl.id = ${at.plantId} limit 1`).then((r) => r.rows);
      if (d) out.receivingLocationId = d.id;
    }
    return out;
  }

  /**
   * Goods coming into a store or floor place: refused when the item's policy lists the places it may sit in and this is
   * not one (none listed: any place, as before). Quarantine, scrap and the other kinds are never on such a list
   */
  async assertMayKeep(ctx: Ctx, at: { plantId: string; item: { id: string; itemType: string; name: string }; location: { id: string; name: string; kind: string } }, what = 'It') {
    if (!PLACE_KINDS.allowed.includes(at.location.kind as never)) return;
    const { allowedLocationIds } = await this.of(ctx, { plantId: at.plantId, item: at.item });
    if (!allowedLocationIds.length || allowedLocationIds.includes(at.location.id)) return;
    const names = (await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(inArray(storageLocations.id, allowedLocationIds)).orderBy(asc(storageLocations.name))).map((l) => l.name);
    throw new DomainError(`${what}: "${at.item.name}" is not kept in ${at.location.name}. Its Storage Policy allows only ${names.join(', ')}.`, 422);
  }

  /** The live rows, by item or type, with the names of their places */
  async list(ctx: Ctx, q: { plantId?: string; search?: string } = {}) {
    const words = q.search?.trim();
    const rows = await ctx.tx.select({ row: p, itemName: items.name, itemCode: items.code, uom: items.stockUom, stockSection: items.stockSection, plantName: plants.name }).from(p)
      .leftJoin(items, eq(items.id, p.itemId)).innerJoin(plants, eq(plants.id, p.plantId))
      .where(and(eq(p.status, 'active'), q.plantId ? eq(p.plantId, q.plantId) : undefined, words ? or(ilike(items.name, likeText(words)), ilike(items.code, likeText(words)), ilike(p.itemType, likeText(words))) : undefined))
      .orderBy(sql`coalesce(${items.name}, ${p.itemType})`, asc(plants.name));
    const ids = [...new Set(rows.flatMap((r) => [r.row.receivingLocationId, r.row.issueLocationId, r.row.replenishFromLocationId, ...r.row.allowedLocationIds]))].filter((id): id is string => !!id);
    const places = new Map((ids.length ? await ctx.tx.select({ id: storageLocations.id, name: storageLocations.name }).from(storageLocations).where(inArray(storageLocations.id, ids)) : []).map((l) => [l.id, l.name]));
    const name = (id: string | null) => (id ? places.get(id) ?? null : null);
    return rows.map((r) => ({
      ...rowOf(r.row), itemName: r.itemName, itemCode: r.itemCode, uom: r.uom, stockSection: r.stockSection, plantName: r.plantName, receivingLocationName: name(r.row.receivingLocationId), issueLocationName: name(r.row.issueLocationId),
      replenishFromLocationName: name(r.row.replenishFromLocationId), allowedLocationNames: r.row.allowedLocationIds.map((id) => places.get(id) ?? '').filter(Boolean),
    }));
  }

  /** The first row of an item or type at a plant, or a change of it */
  async save(ctx: Ctx, input: StorageInput) {
    const v = checkStoragePolicy(input);
    assertSaysSomething(v);
    await this.assertPlant(ctx, v.plantId);
    if (v.itemId) {
      const item = await this.items.get(ctx, v.itemId);
      assertBought(item);
      if (item.stockSection !== 'floor' && (v.floorMin !== null || v.floorMax !== null)) throw new DomainError(`${item.name} is marked Store: mark it Floor on the item before giving it a floor Min or Max`, 422);
    } else if (!(PURCHASED_ITEM_TYPES as readonly string[]).includes(v.itemType as string)) throw new DomainError(`The item type is one of: ${PURCHASED_ITEM_TYPES.join(', ')}`, 422);
    await this.assertPlaces(ctx, v);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`storage:${ctx.tenantId}:${v.plantId}:${v.itemId ?? v.itemType}`}, 0))`);
    const [before] = await ctx.tx.select().from(p).where(and(eq(p.plantId, v.plantId), eq(p.status, 'active'), v.itemId ? eq(p.itemId, v.itemId) : eq(p.itemType, v.itemType as string))).limit(1);
    const values = {
      receivingLocationId: v.receivingLocationId, issueLocationId: v.issueLocationId, allowedLocationIds: v.allowedLocationIds, storageConditions: v.storageConditions, floorMin: text(v.floorMin), floorMax: text(v.floorMax),
      replenishFromLocationId: v.replenishFromLocationId, updatedBy: ctx.userId, updatedAt: new Date(),
    };
    if (before) {
      const was = rowOf(before);
      const changes = SAVED.filter((f) => !same(was[f], v[f])).map((f) => ({ field: f, from: was[f], to: v[f] }));
      if (!changes.length) return this.row(ctx, before.id);
      await ctx.tx.update(p).set(values).where(eq(p.id, before.id));
      await this.audit.record(ctx, { docType: STORAGE_POLICY, docId: before.id, action: 'update', changes });
      return this.row(ctx, before.id);
    }
    const [{ id }] = await ctx.tx.insert(p).values({ tenantId: ctx.tenantId, plantId: v.plantId, itemId: v.itemId, itemType: v.itemType, ...values, createdBy: ctx.userId }).returning({ id: p.id });
    await this.audit.record(ctx, { docType: STORAGE_POLICY, docId: id, action: 'create', changes: SAVED.filter((f) => !same(v[f], null) && !same(v[f], [])).map((f) => ({ field: f, from: null, to: v[f] })) });
    return this.row(ctx, id);
  }

  /** Removed: its row stays, deleted, for the history */
  async remove(ctx: Ctx, id: string) {
    const r = await this.row(ctx, id);
    await ctx.tx.update(p).set({ status: 'deleted', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(p.id, id));
    await this.audit.record(ctx, { docType: STORAGE_POLICY, docId: id, action: 'delete', changes: [{ field: 'status', from: 'active', to: 'deleted' }] });
    return r;
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(p).where(and(eq(p.id, id), eq(p.status, 'active'))).limit(1);
    if (!r) throw new DomainError('Storage policy not found (removed in the meantime?): reload the list', 404);
    return rowOf(r);
  }

  private async assertPlant(ctx: Ctx, plantId: string) {
    const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).where(and(eq(plants.id, plantId), eq(plants.status, 1))).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
  }

  /** Each place is an active location of this plant, of a kind the use allows */
  private async assertPlaces(ctx: Ctx, v: ReturnType<typeof checkStoragePolicy>) {
    const uses: [string | null, readonly string[], string][] = [
      [v.receivingLocationId, PLACE_KINDS.receiving, 'Goods are received into a store'],
      [v.issueLocationId, PLACE_KINDS.issue, 'Material is issued from a store or the production floor'],
      [v.replenishFromLocationId, PLACE_KINDS.replenish, 'The floor is filled from a store'],
      ...v.allowedLocationIds.map((id): [string, readonly string[], string] => [id, PLACE_KINDS.allowed, 'Material is kept in a store or on the production floor']),
    ];
    const ids = [...new Set(uses.map(([id]) => id).filter((id): id is string => !!id))];
    if (!ids.length) return;
    const found = new Map((await ctx.tx.select().from(storageLocations).where(inArray(storageLocations.id, ids))).map((l) => [l.id, l]));
    for (const [id, kinds, words] of uses) {
      if (!id) continue;
      const loc = found.get(id);
      if (!loc) throw new DomainError('Storage location not found', 404);
      if (loc.plantId !== v.plantId || loc.status !== 1) throw new DomainError(`${loc.name} is not an active location of this plant`, 422);
      if (!kinds.includes(loc.kind)) throw new DomainError(`${words}: ${loc.name} is not one`, 422);
      assertNotGroup(loc, words);
    }
  }
}
