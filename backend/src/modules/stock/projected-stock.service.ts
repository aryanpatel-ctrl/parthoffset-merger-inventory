import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { plants } from '../../db/schema';
import { isJobDemand, LineDecision, lineFigures, LineState, MR_IN_REVIEW, MR_OPEN, MrType, reservesStock, stillToIssue } from './domain/mr-rules';
import { roundTo } from '../../common/numbers';
import { projectedOf, StockProjection, stillToBuy } from './domain/reorder-rules';
import { MrFiguresService } from './mr-figures.service';
import { PlanningPolicyService } from './planning-policy.service';
import { ReservationService } from './reservation.service';
import { ProcurementHooks } from './procurement-hooks';

/** The documents behind a figure: an MR, RFQ or PO and its part of it */
export interface DocShare { docId: string; number: string; qty: number }
export type ProjectionDocs = Record<'held' | 'onOrder' | 'late' | 'inRfq' | 'requested' | 'wanted' | 'waiting', DocShare[]>;
export type ItemProjection = StockProjection & { docs: ProjectionDocs; openReorderMrs: { docId: string; number: string }[] };

const EPS = 1e-9;

/**
 * Projected stock of items for a whole company (the current app's projectedStock, owner decision 2026-10-26): what
 * each item will have once the documents already raised are done, in its stock unit, with the documents behind each
 * figure. Used by the low-stock list, the MR page and the review (frozen with the decision).
 *   onHand / heldForMrs / freeNow   usable stock of the company's plants, what approved job MR lines reserve of it
 *   onOrder                         open PO lines (drafts included): ordered − received − closed short
 *   late                            what of them is past its delivery date and not at the gate: shown, not counted as coming
 *   inRfq                           open RFQ lines
 *   requested                       what MRs will still buy: advance and re-order MR lines (drafts, waiting, approved:
 *                                   as asked − re-order cover − ordered − in their RFQs), and the approved job MR
 *                                   lines' own "to RFQ" (short of stock, not yet in an RFQ, on a PO or covered by a
 *                                   purchase coming; a held line buys nothing; an item bought for stock (its Buying
 *                                   Type, else the Floor tick) buys nothing either: its shortage is the Buying List's)
 *   wanted                          approved job MR lines (held ones too) and re-order MR lines of a job: still to issue
 *   waiting                         job MR lines waiting for approval: shown, not subtracted
 *   projected                       onHand + onOrder + inRfq + requested − wanted
 * excludeMrId leaves that MR out of requested / wanted / waiting (the review shows what the rest of the company leaves).
 * A fixed number of queries whatever the number of items.
 */
@Injectable()
export class ProjectedStockService {
  constructor(
    private readonly reservations: ReservationService,
    private readonly procurement: ProcurementHooks,
    private readonly mrFigures: MrFiguresService,
    private readonly policies: PlanningPolicyService,
  ) {}

  async projectedFor(ctx: Ctx, companyId: string, itemIds: string[], options: { excludeMrId?: string | null; excludeMrIds?: string[] } = {}): Promise<Map<string, ItemProjection>> {
    // Several MRs left out (a job's own MRs: its raw-material figures, BUILD-PLAN Phase 4)
    const left = [...(options.excludeMrIds ?? []), ...(options.excludeMrId ? [options.excludeMrId] : [])];
    const ids = [...new Set(itemIds)];
    const out = new Map<string, ItemProjection>();
    if (!ids.length) return out;
    const plantIds = (await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.companyId, companyId))).map((p) => p.id);
    const sums = new Map(ids.map((id) => [id, { onHand: 0, heldForMrs: 0, onOrder: 0, late: 0, inRfq: 0, requested: 0, wanted: 0, waiting: 0 }]));
    const docs = new Map(ids.map((id) => [id, { held: [], onOrder: [], late: [], inRfq: [], requested: [], wanted: [], waiting: [] } as ProjectionDocs]));
    const reorderMrs = new Map(ids.map((id) => [id, [] as { docId: string; number: string }[]]));
    const add = (itemId: string, figure: keyof ProjectionDocs | 'onHand', doc: Omit<DocShare, 'qty'> | null, qty: number) => {
      if (!(Math.abs(qty) > EPS)) return;
      const s = sums.get(itemId) as Record<string, number>;
      const field = figure === 'held' ? 'heldForMrs' : figure;
      s[field] += qty;
      if (!doc || figure === 'onHand') return;
      const list = (docs.get(itemId) as ProjectionDocs)[figure];
      const found = list.find((d) => d.docId === doc.docId);
      if (found) found.qty = roundTo(found.qty + qty, 3);
      else list.push({ ...doc, qty: roundTo(qty, 3) });
    };

    const [allocations, onOrder, inRfq, lines] = await Promise.all([
      this.reservations.allocations(ctx, ids, plantIds),
      this.procurement.onOrderOfItems(ctx, companyId, ids),
      this.procurement.inRfqOfItems(ctx, companyId, ids),
      ctx.tx.execute<{ id: string; mr_id: string; item_id: string; plant_id: string; system_demand: boolean; quantity: string; decision: string; approved_qty: string | null; issued_qty: string; mr_type: string; job_doc_id: string | null; purpose_category: string | null; status: string; number: string }>(sql`
        select l.id, l.mr_id, l.item_id, m.plant_id, (m.system_demand or (m.mr_type = 'supplementary' and exists (select 1 from material_requisitions dm where dm.job_doc_id = m.job_doc_id and dm.system_demand))) as system_demand, l.quantity, l.decision, l.approved_qty, l.issued_qty, m.mr_type, m.job_doc_id, (select lower(r.code) from reasons r where r.id = m.purpose_reason_id) as purpose_category, d.status, d.number
        from mr_lines l join material_requisitions m on m.id = l.mr_id join documents d on d.id = m.id join items i on i.id = l.item_id
        where m.company_id = ${companyId} and l.item_id in ${ids} and d.status in ${MR_OPEN} ${left.length ? sql`and m.id not in ${left}` : sql``}
        order by d.number, l.line_no`).then((r) => r.rows),
    ]);

    // Usable stock and what approved job MR lines hold of it, plant by plant
    for (const [key, a] of allocations) {
      const itemId = key.split('|')[0];
      add(itemId, 'onHand', null, a.onHand);
      for (const d of a.demands) add(itemId, 'held', { docId: d.mrId, number: d.number }, a.reserved.get(d.lineId) ?? 0);
    }
    for (const p of onOrder) {
      add(p.itemId, 'onOrder', { docId: p.docId, number: p.number }, p.q);
      add(p.itemId, 'late', { docId: p.docId, number: p.number }, p.late ?? 0);
    }
    for (const r of inRfq) add(r.itemId, 'inRfq', { docId: r.docId, number: r.number }, r.q);

    // The MRs: what they will still buy, what approved job lines still need, what job MRs waiting for approval ask
    const lineIds = lines.map((l) => l.id);
    const [cover, lineInRfq, lineOnOrder, ordered] = await Promise.all([
      this.procurement.reorderCover(ctx, lineIds), this.procurement.inRfq(ctx, lineIds), this.procurement.onOrder(ctx, lineIds), this.procurement.ordered(ctx, lineIds),
    ]);
    // What is coming with no job line behind it (an advance purchase) covers the job lines first, in the holds' order
    const coming = new Map<string, number>();
    for (const c of (await this.mrFigures.coverAt(ctx, ids, plantIds, allocations)).values()) for (const [lineId, q] of c.coming) coming.set(lineId, q);
    // Bought for stock (a Buying Type of common stock / replenishment, else the Floor tick): a job line's shortage is the
    // Buying List's, not bought from its MR (the same rule as the MR's own figures)
    const forStock = await this.policies.boughtForStock(ctx, ids, plantIds);
    for (const l of lines) {
      const type = l.mr_type as MrType;
      const doc = { docId: l.mr_id, number: l.number };
      const state: LineState = {
        quantity: Number(l.quantity), decision: l.decision as LineDecision, approvedQty: l.approved_qty === null ? null : Number(l.approved_qty), issuedQty: Number(l.issued_qty), reorderedQty: cover.get(l.id) ?? 0,
      };
      const forJob = isJobDemand(type, l.job_doc_id);
      if (forJob && l.status === 'approved') add(l.item_id, 'wanted', doc, stillToIssue(state));
      if (forJob && MR_IN_REVIEW.includes(l.status)) add(l.item_id, 'waiting', doc, stillToIssue(state));
      // A job's demand asks and holds, and never buys: MRP does that through a requisition
      if (l.system_demand) continue;
      if (reservesStock(type)) {
        // An approved job line short of stock buys that itself (its "to RFQ"); a draft or waiting job MR asks nothing yet
        if (l.status !== 'approved') continue;
        const a = allocations.get(`${l.item_id}|${l.plant_id}`);
        const f = lineFigures(state, type, { reserved: a?.reserved.get(l.id) ?? 0, free: a?.free ?? 0, inRfq: lineInRfq.get(l.id) ?? 0, onOrder: lineOnOrder.get(l.id) ?? 0, coming: coming.get(l.id) ?? 0, floor: forStock.has(l.item_id) });
        add(l.item_id, 'requested', doc, f.toRfq);
      } else {
        add(l.item_id, 'requested', doc, stillToBuy(state, { ordered: ordered.get(l.id) ?? 0, inRfq: lineInRfq.get(l.id) ?? 0 }));
        // MRs made from the low-stock list that are still open, whatever is left to buy on them
        const made = reorderMrs.get(l.item_id) as { docId: string; number: string }[];
        if (type === 'advance' && l.purpose_category === 'reorder_level' && !made.some((m) => m.docId === l.mr_id)) made.push(doc);
      }
    }
    for (const id of ids) out.set(id, { ...projectedOf(sums.get(id) as Parameters<typeof projectedOf>[0]), docs: docs.get(id) as ProjectionDocs, openReorderMrs: reorderMrs.get(id) ?? [] });
    return out;
  }
}

/** Only the figures of a projection (what a review decision freezes) */
export const figuresOf = (p: StockProjection): StockProjection => ({
  onHand: p.onHand, heldForMrs: p.heldForMrs, freeNow: p.freeNow, onOrder: p.onOrder, late: p.late, inRfq: p.inRfq, requested: p.requested, wanted: p.wanted, waiting: p.waiting, projected: p.projected,
});
