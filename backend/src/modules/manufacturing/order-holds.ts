import { sql } from 'drizzle-orm';
import type { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { holdRefusal } from '../sales/domain/holds';

/**
 * The refusal while an order of the work order's Job Sheet is on hold, to do `what`; null: none is held. After Blanking
 * a sales order goes on by itself: its own operation waits on that order only
 */
export async function orderHeld(ctx: Ctx, woId: string, what: string, orderId: string | null = null): Promise<DomainError | null> {
  const [held] = (await ctx.tx.execute<{ number: string; held_at: string; hold_reason: string | null; held_with_cpo: boolean; cpo: string | null; time_zone: string }>(sql`
    select d.number, o.held_at, o.hold_reason, o.held_with_cpo, (select number from documents c where c.id = o.customer_po_id) as cpo, co.time_zone
    from work_orders w join job_sheet_rows r on r.sheet_id = w.job_sheet_id join orders_received o on o.id = r.order_id join documents d on d.id = o.id join companies co on co.id = w.company_id
    where w.id = ${woId} and o.held_at is not null ${orderId ? sql`and o.id = ${orderId}` : sql``} order by d.number limit 1`)).rows;
  return held ? holdRefusal({ number: held.number, heldAt: held.held_at, holdReason: held.hold_reason, heldWithCpo: held.held_with_cpo, timeZone: held.time_zone }, what, held.cpo) : null;
}

/**
 * No store material leaves for a work order while an order of its Job Sheet is on hold, also when the hold came after
 * the release (owner 2027-01-01, gap 1): refused, naming the order, since when and why
 */
export async function assertOrdersNotHeld(ctx: Ctx, woId: string, what: string, orderId: string | null = null) {
  const held = await orderHeld(ctx, woId, what, orderId);
  if (held) throw held;
}
