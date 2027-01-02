import { sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';

/** Work of an order under way now: an operation running or paused in house, or sheets at a job worker */
export interface HeldWork { woId: string; woNumber: string; seq: number; label: string; jobWorkId: string | null; jobWorkNumber: string | null; where: string; stoppedAt: Date | null; stoppedBy: string | null }

/** What of an order is under way, each with who stopped it since the order's hold */
export async function workUnderWay(ctx: Ctx, orderId: string): Promise<HeldWork[]> {
  const rows = (await ctx.tx.execute<{
    wo_id: string; number: string; seq: number; label: string; jw_id: string | null; jw_number: string | null; place: string | null; stopped_at: string | null; stopped_by: string | null;
  }>(sql`
    with live as (
      select r.wo_id, r.seq, null::uuid as jw_id, null::text as jw_number, coalesce(m.name, 'By hand') as place
      from work_order_runs r left join machines m on m.id = r.machine_id
      where r.way = 'in_house' and r.status <> 'done' and r.operator_done_at is null and coalesce(r.phase, '') not in ('count', 'counted')
      union all
      select j.wo_id, j.seq, j.id, jd.number, s.name from job_work_orders j join documents jd on jd.id = j.id join suppliers s on s.id = j.supplier_id
      where jd.status = 'sent' and j.quantity > coalesce((select sum(x.input_qty) from work_order_outputs x where x.job_work_id = j.id and x.cancelled_at is null), 0))
    select l.wo_id, d.number, l.seq, coalesce(t.label, op.operation) as label, l.jw_id, l.jw_number, l.place, st.stopped_at, st.stopped_by
    from live l join documents d on d.id = l.wo_id join work_orders w on w.id = l.wo_id join work_order_operations op on op.wo_id = l.wo_id and op.seq = l.seq
    left join operation_types t on t.code = op.operation join orders_received o on o.id = ${orderId}
    left join lateral (select h.stopped_at, coalesce(h.told_to, p.name, u.name) as stopped_by from hold_stops h left join floor_people p on p.id = h.person_id left join users u on u.id = h.created_by
      where h.wo_id = l.wo_id and h.seq = l.seq and h.job_work_id is not distinct from l.jw_id and h.stopped_at >= o.held_at order by h.stopped_at desc limit 1) st on true
    where d.status in ('released', 'running') and (op.order_id is null or op.order_id = ${orderId})
      and exists (select 1 from job_sheet_rows r where r.sheet_id = w.job_sheet_id and r.order_id = ${orderId})
    order by d.number, l.seq, l.jw_number`)).rows;
  return rows.map((r) => ({
    woId: r.wo_id, woNumber: r.number, seq: Number(r.seq), label: r.label, jobWorkId: r.jw_id, jobWorkNumber: r.jw_number, where: r.place ?? '',
    stoppedAt: r.stopped_at ? new Date(r.stopped_at) : null, stoppedBy: r.stopped_by,
  }));
}
