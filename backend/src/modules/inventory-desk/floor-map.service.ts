import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { floorMaps, users } from '../../db/schema';
import type { FloorShape } from '../../db/schema/records';
import { RacksService } from './racks.service';

/** The map's grid, in squares */
export const MAP_W = 48;
export const MAP_H = 30;
const KINDS = ['rack', 'machine', 'place', 'label'] as const;
const MAX_SHAPES = 400;

/**
 * The floor map of a plant (owner 2027-01-01): boxes drawn on a grid, each a rack, a machine, a storage place or words.
 * What stands where is read from the stock and the shop floor when it is shown: moving a box moves no stock. Every save
 * is a new version; another person approves it, until then the last approved one stays shown
 */
@Injectable()
export class FloorMapService {
  constructor(private readonly racks: RacksService) {}

  private async last(ctx: Ctx, plantId: string, status?: 'approved') {
    const [m] = await ctx.tx.select({ id: floorMaps.id, status: floorMaps.status, savedById: floorMaps.createdBy, version: floorMaps.version, shapes: floorMaps.shapes, savedAt: floorMaps.createdAt, savedBy: users.name }).from(floorMaps).leftJoin(users, eq(users.id, floorMaps.createdBy))
      .where(and(eq(floorMaps.plantId, plantId), status ? eq(floorMaps.status, status) : undefined)).orderBy(desc(floorMaps.version)).limit(1);
    return m ?? { id: null, status: 'approved', savedById: null, version: 0, shapes: [] as FloorShape[], savedAt: null, savedBy: null };
  }

  private async machines(ctx: Ctx, plantId: string) {
    return (await ctx.tx.execute<{ id: string; name: string; job: string | null }>(sql`
      select m.id, m.name, (select d.number from work_order_runs r join documents d on d.id = r.wo_id where r.machine_id = m.id and r.finished_at is null order by r.started_at desc limit 1) as job
      from machines m where m.status = 1 and not m.outside and (m.plant_id is null or m.plant_id = ${plantId}) order by m.name`)).rows;
  }

  private async places(ctx: Ctx, plantId: string) {
    return (await ctx.tx.execute<{ id: string; name: string; kind: string; lots: number }>(sql`
      select l.id, l.name, l.kind, (select count(*)::int from stock_balances b where b.storage_location_id = l.id and b.quantity > 0) as lots
      from storage_locations l where l.plant_id = ${plantId} and l.status = 1 and not l.is_group and l.kind <> 'vendor' order by l.name`)).rows;
  }

  async get(ctx: Ctx, plantId: string) {
    const [last, map, racks, machines, places] = [await this.last(ctx, plantId), await this.last(ctx, plantId, 'approved'), await this.racks.list(ctx, plantId), await this.machines(ctx, plantId), await this.places(ctx, plantId)];
    // latest: the version a new drawing is saved over; waiting: the drawing another person is to approve
    const waiting = last.status === 'waiting' ? { version: last.version, shapes: last.shapes, savedAt: last.savedAt, savedBy: last.savedBy, mine: last.savedById === ctx.userId } : null;
    return { version: map.version, shapes: map.shapes, savedAt: map.savedAt, savedBy: map.savedBy, latest: last.version, latestBy: last.savedBy, waiting, width: MAP_W, height: MAP_H, racks: racks.filter((r) => r.status === 1), machines, places };
  }

  private shapeOf(v: unknown, i: number): FloorShape {
    const s = (v ?? {}) as Record<string, unknown>;
    const kind = KINDS.find((k) => k === s.kind);
    const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => Number(s[k]));
    if (!kind || ![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > MAP_W || y + h > MAP_H) throw new DomainError(`Box ${i + 1} is not inside the map`, 422);
    const label = typeof s.label === 'string' ? s.label.trim().slice(0, 40) : '';
    if (kind === 'label') {
      if (!label) throw new DomainError('Write the words of the box', 422);
      return { kind, refId: null, label, x, y, w, h };
    }
    return { kind, refId: String(s.refId ?? ''), label: null, x, y, w, h };
  }

  /** version: the one the page was drawn from; someone saved since: refused, so nobody's drawing is lost */
  async save(ctx: Ctx, plantId: string, input: { version?: unknown; shapes?: unknown }) {
    if (!Array.isArray(input.shapes) || input.shapes.length > MAX_SHAPES) throw new DomainError(`The map has at most ${MAX_SHAPES} boxes`, 422);
    const shapes = input.shapes.map((s, i) => this.shapeOf(s, i));
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`floor-map:${plantId}`}, 0))`);
    const now = await this.get(ctx, plantId);
    if (Number(input.version ?? 0) !== now.latest) throw new DomainError(`${now.latestBy ?? 'Someone'} saved the map since you opened it. Open it again.`, 409);
    const known = { rack: now.racks, machine: now.machines, place: now.places };
    const seen = new Set<string>();
    for (const s of shapes) {
      if (s.kind === 'label') continue;
      if (!known[s.kind].some((k) => k.id === s.refId)) throw new DomainError(`A ${s.kind} on the map is not in use any more: take it off`, 422);
      if (seen.has(`${s.kind}|${s.refId}`)) throw new DomainError(`${known[s.kind].find((k) => k.id === s.refId)?.name} is on the map twice`, 422);
      seen.add(`${s.kind}|${s.refId}`);
    }
    await ctx.tx.insert(floorMaps).values({ tenantId: ctx.tenantId, plantId, version: now.latest + 1, shapes, createdBy: ctx.userId });
    return this.get(ctx, plantId);
  }

  /** The waiting drawing approved (it is shown from now) or refused, by another person than who drew it */
  async decide(ctx: Ctx, plantId: string, input: { version?: unknown; approve?: unknown; note?: unknown }) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`floor-map:${plantId}`}, 0))`);
    const last = await this.last(ctx, plantId);
    if (!last.id || last.status !== 'waiting' || Number(input.version) !== last.version) throw new DomainError('The map changed since you opened it. Open it again.', 409);
    if (last.savedById === ctx.userId) throw new DomainError('You drew it: another person approves it', 403);
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) : '';
    if (!input.approve && note.length < 3) throw new DomainError('Say why it is refused', 422);
    await ctx.tx.update(floorMaps).set({ status: input.approve ? 'approved' : 'refused', decidedBy: ctx.userId, decidedAt: new Date(), decidedNote: note || null }).where(eq(floorMaps.id, last.id));
    return this.get(ctx, plantId);
  }

  /** What stands in a rack: its pallets */
  async rackLots(ctx: Ctx, plantId: string, rackId: string) {
    return (await ctx.tx.execute<{ batch: string; item: string; quantity: string; uom: string }>(sql`
      select b.batch, i.name as item, b.quantity, i.stock_uom as uom from lot_racks x join stock_balances b on b.storage_location_id = x.storage_location_id and b.item_id = x.item_id and b.batch = x.batch
        join items i on i.id = b.item_id where x.rack_id = ${rackId} and b.plant_id = ${plantId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 order by b.batch`)).rows
      .map((r) => ({ ...r, quantity: Number(r.quantity) }));
  }
}
