import { sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';

/** What a sheet planned and did not give in the end, by order and by batch */
export interface LostPieces { ofRow(sheetId: string, orderId: string): number; ofBatch(sheetId: string, batchId: string | null): number }

/**
 * Pieces planned on a Job Sheet that its order never got (owner 2026-12-26: "pieces still owed can't be planned
 * again"), once every work order of the sheet is closed: made fewer than planned (its finished goods receipts), scrapped
 * out of quarantine afterwards, or short on delivery and still owed. They count as still to plan: the next Job Sheet
 * offers them. Worked out from the receipts, decisions and dispatches each time, nothing kept. Pieces still waiting for a
 * decision in quarantine are not lost yet; a sheet with no closed work order (or one still running) loses nothing.
 * An order in batches shares its finished goods between them: the loss goes to the batches not dispatched yet, last first
 */
export const lostPieces = async (ctx: Ctx, orderIds: string[]): Promise<LostPieces> => {
  const rows = new Map<string, number>();
  const batches = new Map<string, number>();
  const out: LostPieces = { ofRow: (s, o) => rows.get(`${s}|${o}`) ?? 0, ofBatch: (s, b) => (b ? batches.get(`${s}|${b}`) ?? 0 : 0) };
  if (!orderIds.length) return out;
  const found = (await ctx.tx.execute<{ sheet_id: string; order_id: string; planned: string; made: string; scrapped: string; short: string }>(sql`
    with shut as (
      select w.job_sheet_id as sheet_id, array_agg(d.number) as numbers from work_orders w join documents d on d.id = w.id
      where d.status <> 'cancelled' and w.job_sheet_id in (select sheet_id from job_sheet_rows where order_id in ${orderIds})
      group by w.job_sheet_id having bool_and(d.status = 'closed'))
    select r.sheet_id, r.order_id, greatest(r.production_qty, r.completed_qty) as planned,
      coalesce((select sum(l.quantity) from work_order_receipt_lines l join work_order_receipts x on x.id = l.receipt_id join documents xd on xd.id = x.id
        where l.order_id = r.order_id and l.batch = any(s.numbers) and xd.status <> 'cancelled'), 0) as made,
      coalesce((select sum(f.scrap_qty + coalesce(f.rework_scrap, 0)) from fg_decisions f join documents fd on fd.id = f.id
        where f.order_id = r.order_id and f.batch = any(s.numbers) and fd.status <> 'cancelled'), 0) as scrapped,
      coalesce((select sum(q.short) from (
          select sum(dl.short_qty) as short, (select max(m.batch) from stock_movements m where m.material_doc_id = dp.material_doc_id and m.movement_type = 'delivery' and m.special_ref = r.order_id) as batch
          from dispatch_lines dl join dispatches dp on dp.id = dl.dispatch_id join documents dd on dd.id = dp.id
          where dl.order_id = r.order_id and dl.short_owed and dl.short_qty > 0 and dd.status = 'dispatched' group by dp.id, dp.material_doc_id) q
        where q.batch = any(s.numbers)), 0) as short
    from job_sheet_rows r join shut s on s.sheet_id = r.sheet_id where r.order_id in ${orderIds}`)).rows;
  for (const f of found) {
    const lost = Math.min(Number(f.planned), Math.max(0, Number(f.planned) - Number(f.made) + Number(f.scrapped) + Number(f.short)));
    if (lost > 0) rows.set(`${f.sheet_id}|${f.order_id}`, lost);
  }
  if (!rows.size) return out;
  const lines = (await ctx.tx.execute<{ sheet_id: string; order_id: string; batch_id: string; planned: number; went: string }>(sql`
    select r.sheet_id, r.order_id, b.batch_id, greatest(b.production_qty, b.completed_qty) as planned,
      coalesce((select sum(dl.quantity - case when dl.short_owed then dl.short_qty else 0 end) from dispatch_lines dl join documents dd on dd.id = dl.dispatch_id where dl.batch_id = b.batch_id and dd.status = 'dispatched'), 0)
        - coalesce((select sum(cl.quantity) from customer_return_lines cl join documents cd on cd.id = cl.return_id where cl.batch_id = b.batch_id and cd.status = 'posted'), 0) as went
    from job_sheet_batches b join job_sheet_rows r on r.id = b.row_id join documents sd on sd.id = r.sheet_id
    where r.order_id in ${orderIds} and b.batch_id is not null and sd.status <> 'cancelled' order by sd.created_at, sd.number, b.line_no`)).rows;
  // What went of a batch is taken as the earlier sheets' pieces first
  const went = new Map<string, number>();
  const open = lines.map((l) => {
    const left = went.get(l.batch_id) ?? Math.max(0, Number(l.went));
    const taken = Math.min(left, Number(l.planned));
    went.set(l.batch_id, left - taken);
    return { ...l, planned: Number(l.planned), room: Number(l.planned) - taken };
  });
  for (const [key, lost] of rows) {
    const mine = open.filter((l) => `${l.sheet_id}|${l.order_id}` === key).reverse();
    let left = lost;
    for (const most of [(l: (typeof mine)[number]) => l.room, (l: (typeof mine)[number]) => l.planned]) {
      for (const l of mine) {
        const at = `${l.sheet_id}|${l.batch_id}`;
        const take = Math.min(left, Math.max(0, most(l) - (batches.get(at) ?? 0)));
        if (take <= 0) continue;
        batches.set(at, (batches.get(at) ?? 0) + take);
        left -= take;
      }
    }
  }
  return out;
};
