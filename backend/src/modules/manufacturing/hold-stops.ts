import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { floorPeople, holdStops, reasons, users } from '../../db/schema';
import { seedStartingReasons } from '../masters/reason-views';

/** The downtime reason of a run stopped by its order's hold (Master › Reasons › Downtime, a starting reason) */
export const ORDER_HOLD = 'ORDER_HOLD';

export interface HoldNow { orders: string[]; since: Date; reason: string }

/** The orders of a work order on hold now (after Blanking an operation's own order only), since the latest hold; null: none */
export async function holdNow(ctx: Ctx, woId: string, orderId: string | null = null): Promise<HoldNow | null> {
  const rows = (await ctx.tx.execute<{ number: string; held_at: string; hold_reason: string | null }>(sql`
    select distinct d.number, o.held_at, o.hold_reason from work_orders w join job_sheet_rows r on r.sheet_id = w.job_sheet_id
    join orders_received o on o.id = r.order_id join documents d on d.id = o.id
    where w.id = ${woId} and o.held_at is not null ${orderId ? sql`and o.id = ${orderId}` : sql``} order by o.held_at desc, d.number`)).rows;
  if (!rows.length) return null;
  return { orders: rows.map((r) => r.number), since: new Date(rows[0].held_at), reason: rows[0].hold_reason ?? '' };
}

/** Who said it is stopped since the hold (the last one); null: nobody yet */
export async function stopSince(ctx: Ctx, woId: string, seq: number, since: Date, jobWorkId: string | null = null): Promise<{ at: Date; by: string | null; note: string | null } | null> {
  const [r] = await ctx.tx.select({ at: holdStops.stoppedAt, toldTo: holdStops.toldTo, person: floorPeople.name, user: users.name, note: holdStops.note }).from(holdStops)
    .leftJoin(floorPeople, eq(floorPeople.id, holdStops.personId)).leftJoin(users, eq(users.id, holdStops.createdBy))
    .where(and(eq(holdStops.woId, woId), eq(holdStops.seq, seq), gte(holdStops.stoppedAt, since), jobWorkId ? eq(holdStops.jobWorkId, jobWorkId) : isNull(holdStops.jobWorkId)))
    .orderBy(desc(holdStops.stoppedAt)).limit(1);
  return r ? { at: r.at, by: r.toldTo ?? r.person ?? r.user, note: r.note } : null;
}

/** The reason a held run is paused with, also where its master line is turned off: the system's own */
export async function holdReasonId(ctx: Ctx): Promise<string> {
  await seedStartingReasons(ctx, 'downtime');
  const find = async () => (await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.kind, 'downtime'), sql`upper(${reasons.code}) = ${ORDER_HOLD}`)).limit(1))[0]?.id;
  const id = await find();
  if (!id) throw new DomainError('Add the reason "Order on hold" with the code ORDER_HOLD in Master › Reasons › Downtime', 409);
  return id;
}
