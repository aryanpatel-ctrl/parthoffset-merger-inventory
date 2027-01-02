import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { CLOSED_REORDER } from '../stock/domain/mr-rules';
import { inReceiptOrder } from '../stock/domain/lot-claims';
import { LotReceived, OpenBuyingLine } from '../stock/procurement-hooks';
import { ReceiptHooks } from './receipt-hooks';
import { OPEN_PO, OPEN_RFQ } from './domain/open-statuses';

/**
 * What a quotation review still holds of its awards once its RFQ is closed (S5c, the current app's open awards): the
 * part of each award no live PO of the review orders, because its draft PO was deleted, a line was removed from it, or
 * … but never what a PO really cancelled ordered: that need goes back to its MR (owner decision 2026-10-30, kept:
 * "cancelled PO need back to MR"). It stays "in RFQ" for its MR line until ordered again. `a`: the review_awards row;
 * an award is used by a live PO's live lines and by every line of a PO cancelled for good (not a draft deleted)
 */
export const awardOrderedSql = (a: string) => sql.raw(`coalesce((select sum(pl.quantity_stock) from po_lines pl join purchase_orders p on p.id = pl.po_id join documents pd on pd.id = p.id
  where p.review_id = ${a}.review_id and p.supplier_id = ${a}.supplier_id and pl.rfq_line_id = ${a}.rfq_line_id
    and ((pd.status <> 'cancelled' and pl.status <> 'cancelled') or (pd.status = 'cancelled' and p.deleted_at is null))), 0)`);
/** The awards held that way, per the MR line expression given (summed): reviews pending or sent for PO of a closed RFQ */
export const heldByReviewsSql = (mrLine: SQL) => sql`coalesce((select sum(greatest(0, a.quantity - ${awardOrderedSql('a')}))
  from review_awards a join rfq_lines hrl on hrl.id = a.rfq_line_id join documents hrd on hrd.id = a.review_id join documents hfd on hfd.id = hrl.rfq_id
  where hrl.mr_line_id = ${mrLine} and hfd.status = 'closed' and hrd.status in ('pending', 'sent_for_po')), 0)`;

/**
 * How much of each MR line is in buying, read from the buying documents themselves (one owner per figure): in open
 * RFQs, and on order (open PO lines, less what was received).
 */
@Injectable()
export class ProcurementQuantitiesService {
  constructor(private readonly receipts: ReceiptHooks) {}

  /**
   * The incoming material taken for an urgent job (owner 2026-11-23, supply_moves), split per PO line: the movers in the
   * order they took it get the first goods to arrive (received), the rest is still on order; what each took leaves the
   * PO line's own MR line (or its free part). For the PO lines touching these MR lines (taken from or for them)
   */
  async movedSplits(ctx: Ctx, mrLineIds: string[]) {
    type Split = { poLineId: string; poId: string; number: string | null; baseLineId: string | null; toLineId: string; quantity: number; received: number; open: number };
    if (!mrLineIds.length) return [] as Split[];
    const res = await ctx.tx.execute<{ po_line_id: string; po_id: string; number: string | null; base: string | null; to_line_id: string; quantity: string; received: string; created_at: Date }>(sql`
      select m.po_line_id, l.po_id, d.number, l.mr_line_id as base, m.to_line_id, m.quantity, l.received_stock as received, m.created_at
      from supply_moves m join po_lines l on l.id = m.po_line_id join documents d on d.id = l.po_id
      where m.undone_at is null and d.status <> 'cancelled' and l.status <> 'cancelled'
        and m.po_line_id in (select m2.po_line_id from supply_moves m2 join po_lines l2 on l2.id = m2.po_line_id
          where m2.undone_at is null and (m2.to_line_id in ${mrLineIds} or l2.mr_line_id in ${mrLineIds}))
      order by m.po_line_id, m.created_at, m.id`);
    const out: Split[] = [];
    const given = new Map<string, number>();
    for (const r of res.rows) {
      const before = given.get(r.po_line_id) ?? 0;
      const q = Number(r.quantity);
      const received = Math.max(0, Math.min(q, Number(r.received) - before));
      given.set(r.po_line_id, before + received);
      out.push({ poLineId: r.po_line_id, poId: r.po_id, number: r.number, baseLineId: r.base, toLineId: r.to_line_id, quantity: q, received: Math.round(received * 1000) / 1000, open: Math.round((q - received) * 1000) / 1000 });
    }
    return out;
  }

  /** A per-line figure with the moves applied: what a move took leaves its PO line's line, and counts for the taker */
  private applyMoves(base: Map<string, number>, mrLineIds: string[], splits: Awaited<ReturnType<ProcurementQuantitiesService['movedSplits']>>, part: (s: (typeof splits)[number]) => number) {
    const out = new Map(base);
    const ids = new Set(mrLineIds);
    for (const sp of splits) {
      const q = part(sp);
      if (!q) continue;
      if (sp.baseLineId && ids.has(sp.baseLineId)) out.set(sp.baseLineId, Math.max(0, Math.round(((out.get(sp.baseLineId) ?? 0) - q) * 1000) / 1000));
      if (ids.has(sp.toLineId)) out.set(sp.toLineId, Math.round(((out.get(sp.toLineId) ?? 0) + q) * 1000) / 1000);
    }
    return out;
  }

  /** MR line → quantity in open RFQs (optionally leaving one RFQ out: the one being edited) */
  async inRfq(ctx: Ctx, mrLineIds: string[], exceptRfqId?: string): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(l.quantity) as q from rfq_lines l join documents d on d.id = l.rfq_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_RFQ} ${exceptRfqId ? sql`and l.rfq_id <> ${exceptRfqId}` : sql``}
      group by l.mr_line_id`);
    const out = new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)]));
    // And what quotation reviews still hold of their awards (an RFQ closed, its PO deleted, cut or cancelled)
    const held = await ctx.tx.execute<{ id: string; q: string }>(sql`
      select m.id, ${heldByReviewsSql(sql`m.id`)} as q from mr_lines m where m.id in ${mrLineIds}`);
    for (const r of held.rows) if (Number(r.q) > 0) out.set(r.id, (out.get(r.id) ?? 0) + Number(r.q));
    return out;
  }

  /** MR line → quantity on order (stock units): open PO lines less what they received and what was closed short */
  async onOrder(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock)) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
      group by l.mr_line_id`);
    // Incoming taken for an urgent job: on order for the taker, no longer for the line it was bought for
    return this.applyMoves(new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)])), mrLineIds, await this.movedSplits(ctx, mrLineIds), (sp) => sp.open);
  }

  /** MR line → quantity received on its PO lines (stock units), on POs not cancelled */
  async received(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>> {
    if (!mrLineIds.length) return new Map();
    const res = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
      select l.mr_line_id, sum(l.received_stock) as q from po_lines l join documents d on d.id = l.po_id
      where l.mr_line_id in ${mrLineIds} and d.status <> 'cancelled' and l.status <> 'cancelled'
      group by l.mr_line_id`);
    return this.applyMoves(new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)])), mrLineIds, await this.movedSplits(ctx, mrLineIds), (sp) => sp.received);
  }

  /**
   * MR line → the batches what was bought for it came in (owner 2026-11-17, a job's own lots): its PO lines (on POs not
   * cancelled) and their GRNs' batches, in receipt order, each batch once
   */
  async receivedLots(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, LotReceived[]>> {
    const out = new Map<string, LotReceived[]>();
    if (!mrLineIds.length) return out;
    const splits = (await this.movedSplits(ctx, mrLineIds)).filter((sp) => sp.received > 0);
    const res = await ctx.tx.execute<{ id: string; mr_line_id: string }>(sql`
      select l.id, l.mr_line_id from po_lines l join documents d on d.id = l.po_id
      where (l.mr_line_id in ${mrLineIds} ${splits.length ? sql`or l.id in ${[...new Set(splits.map((sp) => sp.poLineId))]}` : sql``}) and d.status <> 'cancelled' and l.status <> 'cancelled' and l.received_stock > 0`);
    if (!res.rows.length) return out;
    const lots = await this.receipts.receivedLots(ctx, res.rows.map((r) => r.id));
    const ids = new Set(mrLineIds);
    for (const r of res.rows) {
      // A PO line's goods: the first to arrive to whoever took them for an urgent job (in the order taken), the rest its own line's
      let list = inReceiptOrder(lots.get(r.id) ?? []).map((l) => ({ ...l }));
      for (const sp of splits.filter((x) => x.poLineId === r.id)) {
        let want = sp.received;
        const mine: LotReceived[] = [];
        const rest: LotReceived[] = [];
        for (const l of list) {
          const q = Math.min(want, l.quantity);
          if (q > 1e-9) { mine.push({ ...l, quantity: q }); want -= q; }
          if (l.quantity - q > 1e-9) rest.push({ ...l, quantity: l.quantity - q });
        }
        list = rest;
        if (ids.has(sp.toLineId)) out.set(sp.toLineId, [...(out.get(sp.toLineId) ?? []), ...mine]);
      }
      if (r.mr_line_id && ids.has(r.mr_line_id) && list.length) out.set(r.mr_line_id, [...(out.get(r.mr_line_id) ?? []), ...list]);
    }
    for (const [id, list] of out) out.set(id, inReceiptOrder(list));
    return out;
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
    return this.applyMoves(new Map(res.rows.map((r) => [r.mr_line_id, Number(r.q)])), mrLineIds, await this.movedSplits(ctx, mrLineIds), (sp) => sp.quantity);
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
        and l.quantity_stock - l.received_stock - l.closed_short_stock > 0
      union all
      select rl.mr_line_id, rd.number as label from review_awards a join rfq_lines rl on rl.id = a.rfq_line_id join documents rd on rd.id = a.review_id join documents fd on fd.id = rl.rfq_id
      where rl.mr_line_id in ${mrLineIds} and fd.status = 'closed' and rd.status in ('pending', 'sent_for_po') and a.quantity - ${awardOrderedSql('a')} > 0`);
    for (const r of res.rows) out.set(r.mr_line_id, [...new Set([...(out.get(r.mr_line_id) ?? []), r.label])]);
    for (const sp of await this.movedSplits(ctx, mrLineIds)) {
      if (sp.open > 0 && mrLineIds.includes(sp.toLineId)) out.set(sp.toLineId, [...new Set([...(out.get(sp.toLineId) ?? []), sp.number ?? 'Draft PO'])]);
    }
    return out;
  }

  async openLines(ctx: Ctx, mrLineIds: string[]): Promise<OpenBuyingLine[]> {
    if (!mrLineIds.length) return [];
    const res = await ctx.tx.execute<{ doc_type: 'RFQ' | 'PO'; doc_id: string; number: string; line_id: string; line_no: number; mr_line_id: string; item_name: string; open: string; uom: string }>(sql`
      select 'RFQ' as doc_type, d.id as doc_id, coalesce(d.number, 'Draft RFQ') as number, l.id as line_id, l.line_no, l.mr_line_id, i.name as item_name, l.quantity as open, i.stock_uom as uom
      from rfq_lines l join documents d on d.id = l.rfq_id join items i on i.id = l.item_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_RFQ}
      union all
      select 'PO', d.id, coalesce(d.number, 'Draft PO'), l.id, l.line_no, l.mr_line_id, i.name,
        greatest(0, l.quantity - l.received_qty - l.closed_short_qty), l.uom
      from po_lines l join documents d on d.id = l.po_id join items i on i.id = l.item_id
      where l.mr_line_id in ${mrLineIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
        and l.quantity_stock - l.received_stock - l.closed_short_stock > 0
      order by 1, 3, 5`);
    return res.rows.map((r) => ({ docType: r.doc_type, docId: r.doc_id, number: r.number, lineId: r.line_id, lineNo: Number(r.line_no), mrLineId: r.mr_line_id, itemName: r.item_name, open: Math.round(Number(r.open) * 1000) / 1000, uom: r.uom }));
  }

  async onOrderOfItems(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; doc_id: string; number: string | null; q: string; expected_on: string | null }>(sql`
      select l.item_id, d.id as doc_id, d.number, sum(greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock)) as q, min(coalesce(l.delivery_date, p.delivery_date))::text as expected_on
      from po_lines l join purchase_orders p on p.id = l.po_id join documents d on d.id = p.id
      where p.company_id = ${companyId} and l.item_id in ${itemIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
      group by l.item_id, d.id, d.number order by d.number nulls last, d.id`);
    const late = new Map<string, number>();
    for (const l of (await this.lateLines(ctx, sql`p.company_id = ${companyId}`, itemIds)).values()) late.set(`${l.itemId}|${l.poId}`, (late.get(`${l.itemId}|${l.poId}`) ?? 0) + l.late);
    return res.rows.map((r) => {
      const over = Math.round((late.get(`${r.item_id}|${r.doc_id}`) ?? 0) * 1000) / 1000;
      return { itemId: r.item_id, docId: r.doc_id, number: r.number ?? 'Draft PO', q: Math.round((Number(r.q) - over) * 1000) / 1000, late: over, expectedOn: r.expected_on };
    });
  }

  /**
   * Open PO lines past their delivery date, by line, with what of each is late: still open and not here (a GRN not posted
   * yet, or the PO at the gate, is material that came). Nothing may count on it until the PO has a new delivery date
   */
  private async lateLines(ctx: Ctx, where: SQL, itemIds: string[]) {
    const rows = (await ctx.tx.execute<{ id: string; po_id: string; item_id: string; open: string }>(sql`
      select l.id, l.po_id, l.item_id, l.quantity_stock - l.received_stock - l.closed_short_stock as open
      from po_lines l join purchase_orders p on p.id = l.po_id join documents d on d.id = p.id join companies c on c.id = p.company_id
      where ${where} and l.item_id in ${itemIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short')
        and l.quantity_stock - l.received_stock - l.closed_short_stock > 0
        and coalesce(l.delivery_date, p.delivery_date) < (now() at time zone c.time_zone)::date`)).rows;
    const here = await this.receipts.arrivedOn(ctx, [...new Set(rows.map((r) => r.po_id))]);
    return new Map(rows.map((r) => [r.id, { poId: r.po_id, itemId: r.item_id, late: here.atGate.has(r.po_id) ? 0 : Math.max(0, Number(r.open) - (here.lines.get(r.id) ?? 0)) }]));
  }

  /** Per item, what the company's open RFQs ask, by RFQ: [{ itemId, docId, number, q }] */
  async inRfqOfItems(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; doc_id: string; number: string; q: string }>(sql`
      select l.item_id, d.id as doc_id, d.number, sum(l.quantity) as q
      from rfq_lines l join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id
      where r.company_id = ${companyId} and l.item_id in ${itemIds} and d.status in ${OPEN_RFQ}
      group by l.item_id, d.id, d.number
      union all
      select l.item_id, d.id as doc_id, d.number, sum(greatest(0, a.quantity - ${awardOrderedSql('a')})) as q
      from review_awards a join rfq_lines l on l.id = a.rfq_line_id join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id join documents rd on rd.id = a.review_id
      where r.company_id = ${companyId} and l.item_id in ${itemIds} and d.status = 'closed' and rd.status in ('pending', 'sent_for_po')
      group by l.item_id, d.id, d.number having sum(greatest(0, a.quantity - ${awardOrderedSql('a')})) > 0
      order by 3, 2`);
    return res.rows.map((r) => ({ itemId: r.item_id, docId: r.doc_id, number: r.number, q: Number(r.q) }));
  }

  /**
   * What is coming to a plant that no job line waits for: open PO and RFQ lines of an advance MR, of a re-order MR with no
   * line behind it, or of no MR at all. A job's own lines count as that line's; a re-order line's goods are owed to its line
   */
  async spareSupply(ctx: Ctx, plantId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const spare = sql`(ml.id is null or m.mr_type = 'advance' or (m.mr_type = 'reorder' and ml.parent_line_id is null))`;
    // Per PO line: what is open less what an urgent job took of it (owner 2026-11-23); a late line only what of it is here
    const late = await this.lateLines(ctx, sql`p.plant_id = ${plantId}`, itemIds);
    const onPos = (await ctx.tx.execute<{ id: string; item_id: string; doc_id: string; number: string | null; open: string; taken: string }>(sql`
      select l.id, l.item_id, d.id as doc_id, d.number, greatest(0, l.quantity_stock - l.received_stock - l.closed_short_stock) as open,
        coalesce((select sum(mv.quantity) from supply_moves mv where mv.po_line_id = l.id and mv.undone_at is null), 0) - greatest(0, l.received_stock) as taken
      from po_lines l join purchase_orders p on p.id = l.po_id join documents d on d.id = p.id
      left join mr_lines ml on ml.id = l.mr_line_id left join material_requisitions m on m.id = ml.mr_id
      where p.plant_id = ${plantId} and l.item_id in ${itemIds} and d.status in ${OPEN_PO} and l.status not in ('cancelled', 'closed_short') and ${spare}`)).rows
      .map((r) => ({ item_id: r.item_id, doc_id: r.doc_id, number: r.number, q: Math.max(0, Number(r.open) - (late.get(r.id)?.late ?? 0) - Math.max(0, Number(r.taken))) }));
    const res = await ctx.tx.execute<{ item_id: string; doc_id: string; number: string | null; q: string }>(sql`
      select l.item_id, d.id as doc_id, d.number, sum(l.quantity) as q
      from rfq_lines l join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id
      left join mr_lines ml on ml.id = l.mr_line_id left join material_requisitions m on m.id = ml.mr_id
      where r.plant_id = ${plantId} and l.item_id in ${itemIds} and d.status in ${OPEN_RFQ} and ${spare}
      group by l.item_id, d.id, d.number
      union all
      select l.item_id, d.id as doc_id, d.number, sum(greatest(0, a.quantity - ${awardOrderedSql('a')})) as q
      from review_awards a join rfq_lines l on l.id = a.rfq_line_id join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id join documents rd on rd.id = a.review_id
      left join mr_lines ml on ml.id = l.mr_line_id left join material_requisitions m on m.id = ml.mr_id
      where r.plant_id = ${plantId} and l.item_id in ${itemIds} and d.status = 'closed' and rd.status in ('pending', 'sent_for_po') and ${spare}
      group by l.item_id, d.id, d.number having sum(greatest(0, a.quantity - ${awardOrderedSql('a')})) > 0`);
    // One figure per item and document
    const sum = new Map<string, { itemId: string; docId: string; number: string; q: number }>();
    for (const r of [...onPos, ...res.rows]) {
      const key = `${r.item_id}|${r.doc_id}`;
      const had = sum.get(key) ?? { itemId: r.item_id, docId: r.doc_id, number: r.number ?? 'Draft PO', q: 0 };
      had.q += Number(r.q);
      sum.set(key, had);
    }
    return [...sum.values()].map((r) => ({ ...r, q: Math.round(r.q * 1000) / 1000 })).filter((r) => r.q > 0);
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
