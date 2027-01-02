import { sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { roundTo } from '../../common/numbers';

/** Goods that stay at a job worker after his work (owner 2027-01-01), to go straight to the next one */
export interface AtWorker { jwoId: string; number: string; seq: number; supplierName: string; address: string | null; left: number }

/**
 * What of the operations before one is still at the job workers who made it: what stayed there on their receipts (good and
 * sorting), less what other job work orders took from there and what was brought here
 */
export async function atWorkersAfter(ctx: Ctx, woId: string, before: number[]): Promise<AtWorker[]> {
  if (!before.length) return [];
  const rows = (await ctx.tx.execute<{ id: string; number: string; seq: number; supplier: string; address: string | null; left: string }>(sql`
    select j.id, d.number, j.seq, s.name as supplier, nullif(trim(s.address), '') as address,
      coalesce((select sum(o.good_qty + o.sorting_qty) from job_work_receipts r join work_order_outputs o on o.id = r.output_id where r.jwo_id = j.id and r.stays and o.cancelled_at is null), 0)
        - coalesce((select sum(n.quantity) from job_work_orders n join documents nd on nd.id = n.id where n.from_jwo_id = j.id and nd.status in ('sent', 'closed')), 0) - j.came_here_qty as left
    from job_work_orders j join documents d on d.id = j.id join suppliers s on s.id = j.supplier_id
    where j.wo_id = ${woId} and j.seq in ${before} and exists (select 1 from job_work_receipts r where r.jwo_id = j.id and r.stays) order by d.number`)).rows;
  return rows.map((r) => ({ jwoId: r.id, number: r.number, seq: r.seq, supplierName: r.supplier, address: r.address, left: roundTo(Math.max(0, Number(r.left)), 3) })).filter((r) => r.left > 0);
}

const waitWords = (m: number) => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutes`);

/**
 * What the operations before one made that still dries (owner 2027-01-01; the process's wait in the Process Master): from
 * its last output once it must be finished first, from its first where the next may start on what it gave so far
 */
export async function dryingBefore(ctx: Ctx, woId: string, before: { seq: number; label: string }[], nextStarts: 'finished' | 'output'): Promise<string[]> {
  if (!before.length) return [];
  const rows = (await ctx.tx.execute<{ seq: number; wait: number; until: string; over: boolean }>(sql`
    select x.seq, x.wait, x.over, to_char(x.until at time zone x.zone, 'DD Mon HH24:MI') as until from (
      select op.seq, t.wait_minutes as wait, c.time_zone as zone, u.at + make_interval(mins => t.wait_minutes) as until, u.at + make_interval(mins => t.wait_minutes) <= now() as over
      from work_order_operations op join operation_types t on t.code = op.operation join work_orders w on w.id = op.wo_id join companies c on c.id = w.company_id
      cross join lateral (select ${nextStarts === 'finished' ? sql`max(o.created_at)` : sql`min(o.created_at)`} as at from work_order_outputs o where o.wo_id = op.wo_id and o.seq = op.seq and o.cancelled_at is null) u
      where op.wo_id = ${woId} and op.seq in ${before.map((b) => b.seq)} and t.wait_minutes > 0 and u.at is not null) x`)).rows;
  return rows.filter((r) => !r.over).map((r) => `${r.seq} ${before.find((b) => b.seq === r.seq)?.label ?? ''} is still drying: it goes on from ${r.until} (${waitWords(r.wait)} after it was made)`);
}
