import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';

/** RFQ statuses whose lines still count as "in RFQ" for their MR lines */
const OPEN_RFQ = ['draft', 'sent', 'sent_for_review'];
/** PO statuses whose lines still count as "on order" (drafts included, as agreed for projected stock) */
const OPEN_PO = ['draft', 'sent', 'on_hold', 'partially_received'];

/**
 * How much of each MR line is in buying, read from the buying documents themselves (one owner per figure): in open
 * RFQs, and on order (open PO lines, less what was received).
 */
@Injectable()
export class ProcurementQuantitiesService {
  /** MR line → quantity in open RFQs (optionally leaving one RFQ out: the one being edited) */
  async inRfq(ctx: Ctx, mrLineIds: string[], exceptRfqId?: string): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(l.quantity) as q from rfq_lines l join documents d on d.id = l.rfq_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_RFQ} ${exceptRfqId ? sql`and l.rfq_id <> ${exceptRfqId}` : sql``}
      group by l.mr_line_id`);
    return new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
  }

  /** MR line → quantity on order (stock units): open PO lines less what they received */
  async onOrder(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(l.quantity_stock - l.received_stock) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
      group by l.mr_line_id`);
    return new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
  }
}
