import { sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';

/**
 * Each Job Card's day its material is needed by: the earliest delivery of its orders (order date + Estimated Time of
 * Completion days), worked out and never stored
 */
export async function deliveryDates(ctx: Ctx, cardIds: string[]): Promise<Map<string, string>> {
  if (!cardIds.length) return new Map();
  const res = await ctx.tx.execute<{ card_id: string; day: string }>(sql`
    select r.card_id, to_char(min(o.order_date + o.etc_days), 'YYYY-MM-DD') as day
    from job_card_rows r join orders_received o on o.id = r.order_id
    where r.card_id in ${cardIds} group by r.card_id`);
  return new Map(res.rows.map((r) => [r.card_id, r.day]));
}
