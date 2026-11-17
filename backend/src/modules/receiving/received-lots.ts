import { sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { ReceivedLot } from '../purchasing/receipt-hooks';

/**
 * The batches PO lines' goods came in (owner 2026-11-17, a job's own lots): each GRN line received into stock (sent to
 * QC or posted; a draft or a cancelled GRN brought nothing) gives its batch, in the order they were received (receipt
 * date, then the GRN's number). What QC rejected went to its own blocked batch, so the batch named is the accepted goods'
 */
export const receivedLotsOf = async (ctx: Ctx, poLineIds: string[]): Promise<Map<string, ReceivedLot[]>> => {
  const out = new Map<string, ReceivedLot[]>();
  if (!poLineIds.length) return out;
  const res = await ctx.tx.execute<{ po_line_id: string; batch: string; receipt_date: string; number: string | null; quantity: string }>(sql`
    select gl.po_line_id, gl.batch, g.receipt_date, d.number, gl.received_stock as quantity
    from grn_lines gl join grns g on g.id = gl.grn_id join documents d on d.id = g.id
    where gl.po_line_id in ${poLineIds} and d.status not in ('draft', 'cancelled') and gl.batch <> ''
    order by g.receipt_date, d.number, gl.line_no`);
  for (const r of res.rows) {
    const list = out.get(r.po_line_id) ?? [];
    list.push({ batch: r.batch, receivedOn: String(r.receipt_date).slice(0, 10), grnNumber: r.number ?? '', quantity: Number(r.quantity) });
    out.set(r.po_line_id, list);
  }
  return out;
};
