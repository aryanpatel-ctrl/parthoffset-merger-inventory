import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';

/** RFQ statuses whose lines still count as "in RFQ" for their MR lines */
export const OPEN_RFQ = ['draft', 'sent', 'sent_for_review'];
/** PO statuses whose lines still count as "on order" (drafts included, as agreed for projected stock) */
export const OPEN_PO = ['draft', 'sent', 'partially_received'];
/** Re-order MR statuses that cover nothing of their original line */
export const CLOSED_REORDER = ['cancelled', 'rejected'];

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

  /** MR line → quantity on order (stock units): open PO lines less what they received and what was closed short */
  async onOrder(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock)) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
      group by l.mr_line_id`);
    return new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
  }

  /** MR line → quantity received on its PO lines (stock units), on POs not cancelled */
  async received(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(l.received_stock) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status <> 'cancelled' and l.status <> 'cancelled'
      group by l.mr_line_id`);
    return new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
  }

  /**
   * MR line → quantity ordered for it (stock units): its PO lines on POs not cancelled, received included, less what
   * was closed short (an advance purchase's goods, once received, are free stock: they are not bought again)
   */
  async ordered(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(greatest(0, l.quantity_stock - l.closed_short_stock)) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status <> 'cancelled' and l.status <> 'cancelled'
      group by l.mr_line_id`);
    return new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
  }

  /**
   * Per item, what the company's open POs still have to deliver (drafts included), by PO: [{ itemId, docId, number, q }]
   * (a draft PO has no number yet)
   */
  /** The open RFQs and POs buying each MR line: their numbers (a draft PO by its label "Draft PO") */
  async buyingDocs(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!mrLineIds.length) return out;
    const res = await ctx.tx.execute<{ mr_line_id: string; label: string }>(sql`
      select l.mr_line_id, coalesce(d.number, 'Draft RFQ') as label from rfq_lines l join documents d on d.id = l.rfq_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_RFQ}
      union all
      select l.mr_line_id, coalesce(d.number, 'Draft PO') as label from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
        and l.quantity_stock - l.received_stock - l.closed_short_stock > 0`);
    for (const r of res.rows) out.set(r.mr_line_id, [...new Set([...(out.get(r.mr_line_id) ?? []), r.label])]);
    return out;
  }

  async onOrderOfItems(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; doc_id: string; number: string | null; q: string }>(sql`
      select l.item_id, d.id as doc_id, d.number, sum(greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock)) as q
      from po_lines l join purchase_orders p on p.id = l.po_id join documents d on d.id = p.id
      where p.company_id = ${companyId} and l.item_id in ${itemIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
      group by l.item_id, d.id, d.number order by d.number nulls last, d.id`);
    return res.rows.map((r) => ({ itemId: r.item_id, docId: r.doc_id, number: r.number ?? 'Draft PO', q: Number(r.q) }));
  }

  /** Per item, what the company's open RFQs ask, by RFQ: [{ itemId, docId, number, q }] */
  async inRfqOfItems(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; doc_id: string; number: string; q: string }>(sql`
      select l.item_id, d.id as doc_id, d.number, sum(l.quantity) as q
      from rfq_lines l join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id
      where r.company_id = ${companyId} and l.item_id in ${itemIds} and d.status in ${OPEN_RFQ}
      group by l.item_id, d.id, d.number order by d.number, d.id`);
    return res.rows.map((r) => ({ itemId: r.item_id, docId: r.doc_id, number: r.number, q: Number(r.q) }));
  }

  /**
   * MR line → the part its re-order MRs cover (stock units). The original MR is never edited after a debit note:
   * what a re-order covers is read from the re-order MR lines that point at it (a cancelled or rejected re-order
   * MR covers nothing, a rejected line nothing, a line approved for less only that)
   */
  async reorderCover(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ parent_line_id: string; q: string }>(sql`
      select c.parent_line_id, sum(case when c.decision = 'approved' then coalesce(c.approved_qty, c.quantity) else c.quantity end) as q
      from mr_lines c join material_requisitions m on m.id = c.mr_id join documents d on d.id = m.id
      where c.parent_line_id in ${mrLineIds} and m.mr_type = 'reorder' and d.status not in ${CLOSED_REORDER} and c.decision <> 'rejected'
      group by c.parent_line_id`);
    return new Map(res.rows.map((r) => [r.parent_line_id, Number(r.q)]));
  }
}
