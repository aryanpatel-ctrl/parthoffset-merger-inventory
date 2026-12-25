import { sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';

/** A Work Order still open on the floor (not completed, closed or cancelled) */
const OPEN_WO = `('created', 'material_pending', 'ready_to_schedule', 'released', 'running')`;

/**
 * A machine is not turned off while a run is on it (running, or paused by a downtime) or a card of an open Work Order
 * is placed on it and not yet done (run 2026-12-25, scenario S11: a sold press kept its running job and its cards).
 * Its run is finished, or its cards taken off the Shop Floor, first
 */
export async function assertMachineFree(ctx: Ctx, machineId: string, name: string) {
  const runs = await ctx.tx.execute<{ number: string; seq: number; status: string }>(sql`select d.number, r.seq, r.status from work_order_runs r
    join documents d on d.id = r.wo_id where r.machine_id = ${machineId} and r.status in ('running', 'paused') order by d.number, r.seq limit 3`);
  if (runs.rows.length) throw new DomainError(`${name} is in use: ${runs.rows.map((r) => `${r.number} operation ${r.seq} (${r.status})`).join(', ')}. Finish it on the Shop Floor first`, 409);
  const cards = await ctx.tx.execute<{ number: string; seq: number }>(sql`select d.number, s.seq from schedule_slots s join documents d on d.id = s.wo_id
    where s.machine_id = ${machineId} and s.status = 'assigned' and d.status in ${sql.raw(OPEN_WO)}
    and not exists (select 1 from work_order_runs r where r.wo_id = s.wo_id and r.seq = s.seq and r.status = 'done') order by d.number, s.seq limit 3`);
  if (cards.rows.length) throw new DomainError(`${name} has work placed on it: ${cards.rows.map((r) => `${r.number} operation ${r.seq}`).join(', ')}. Take those cards off the Shop Floor (or place them on another machine) first`, 409);
}

/** A shop-floor person is not turned off while a run of theirs is running or paused (run 2026-12-25, scenario S11) */
export async function assertOperatorFree(ctx: Ctx, personId: string, name: string) {
  const runs = await ctx.tx.execute<{ number: string; seq: number; status: string }>(sql`select d.number, r.seq, r.status from work_order_runs r
    join documents d on d.id = r.wo_id where r.operator_id = ${personId} and r.status in ('running', 'paused') order by d.number, r.seq limit 3`);
  if (runs.rows.length) throw new DomainError(`${name} is running ${runs.rows.map((r) => `${r.number} operation ${r.seq} (${r.status})`).join(', ')}. Finish it on the Shop Floor first`, 409);
}
