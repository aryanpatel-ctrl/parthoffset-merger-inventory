import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { allocate, stillToIssue } from './domain/mr-rules';
import { roundTo } from '../../common/numbers';
import { CLOSED_REORDER, MR_RESERVING } from './domain/mr-rules';
import { ProcurementHooks } from './procurement-hooks';

/** Storage locations whose unrestricted stock can be issued (quarantine, scrap, transit can't) */
export const USABLE_KINDS = ['store', 'production'];
/** The MR lines that are a job's demand (isJobDemand), on `m` the MR */
export const JOB_DEMAND = sql`(m.mr_type in ('job', 'supplementary') or (m.mr_type = 'reorder' and m.job_doc_id is not null))`;
/** A job submitted to production (manufacturing-erp-flow F2: not started, in process, stopped): what it holds stays its own */
const SUBMITTED = ['not_started', 'in_process', 'stopped'];
/**
 * Stock reservations for jobs, derived (never stored, so they can't drift): an item's usable stock at a plant (not of
 * an expired batch, nor of one a failed retest blocked: such stock covers no MR until a retest releases it) goes
 * to the approved, open job MR lines of the jobs submitted to production first (their stock is firm: a newer, more
 * urgent job waits for it, as a confirmed quantity stays confirmed in ERPNext, SAP and Dynamics 365), then by the date
 * the job needs it (the MR's required-by; none: after the dated ones), then by approval time, as SAP / Dynamics 365 allocate by requirement
 * date; a line not approved (pending, held, rejected) reserves nothing. The rest is free. Anything that takes usable stock out (scrap,
 * a transfer to quarantine, a count difference, an issue without an MR) may take only free stock; an issue for an MR
 * line may also take that line's own reservation (as agreed for the current app on 2026-10-24).
 */
@Injectable()
export class ReservationService {
  constructor(private readonly procurement: ProcurementHooks) {}

  /**
   * Usable stock per item and plant (key `item|plant`): unrestricted, in a usable kind of location, of a batch that
   * is usable and not expired (a batch made from another one follows it: its expiry date and status are the other's)
   */
  private async onHandRows(ctx: Ctx, itemIds: string[], plantIds: string[]): Promise<Map<string, number>> {
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; q: string }>(sql`
      select b.item_id, b.plant_id, coalesce(sum(b.quantity), 0) as q
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      join companies c on c.id = b.company_id
      left join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      left join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)
      where b.item_id in ${itemIds} and b.plant_id in ${plantIds} and b.stock_type = 'unrestricted' and b.special_stock = '' and l.kind in ${USABLE_KINDS}
        and (r.id is null or (r.status = 'usable' and (r.expiry_date is null or r.expiry_date >= (now() at time zone c.time_zone)::date)))
      group by b.item_id, b.plant_id`);
    return new Map(res.rows.map((r) => [`${r.item_id}|${r.plant_id}`, Number(r.q)]));
  }

  /**
   * Every lot of the items in the company, as it stands, each saying why it can or can't be used: the same tests as usable
   * stock, kept apart so a report can name them. Summed by place, stock type and whether its batch is usable
   */
  async lotsOf(ctx: Ctx, companyId: string, itemIds: string[]) {
    if (!itemIds.length) return [];
    const res = await ctx.tx.execute<{ item_id: string; plant_id: string; location_id: string; location: string; kind: string; stock_type: string; special: string; batch_ok: boolean; q: string }>(sql`
      select b.item_id, b.plant_id, l.id as location_id, l.name as location, l.kind, b.stock_type, b.special_stock as special,
        (r.id is null or (r.status = 'usable' and (r.expiry_date is null or r.expiry_date >= (now() at time zone c.time_zone)::date))) as batch_ok, sum(b.quantity) as q
      from stock_balances b
      join storage_locations l on l.id = b.storage_location_id
      join companies c on c.id = b.company_id
      left join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
      left join stock_batches r on r.id = coalesce(sb.parent_id, sb.id)
      where b.company_id = ${companyId} and b.item_id in ${itemIds} and b.quantity > 0
      group by 1, 2, 3, 4, 5, 6, 7, 8 order by l.name`);
    return res.rows.map((r) => ({ itemId: r.item_id, plantId: r.plant_id, locationId: r.location_id, locationName: r.location, kind: r.kind, stockType: r.stock_type, special: r.special, batchOk: r.batch_ok, quantity: Number(r.q) }));
  }

  /** Approved open job MR lines of the items at the plants, in reservation order within each item and plant */
  private async demandRows(ctx: Ctx, itemIds: string[], plantIds: string[]) {
    // What the line's re-order MRs cover is derived from their lines (the original line is never edited), and a job's
    // re-order line holds in its place: the job's need stays whole, on the two lines together
    const res = await ctx.tx.execute<{ submitted: boolean; line_id: string; mr_id: string; item_id: string; plant_id: string; number: string; quantity: string; decision: string; approved_qty: string | null; issued_qty: string; reordered_qty: string }>(sql`
      select l.id as line_id, m.id as mr_id, l.item_id, m.plant_id, d.number, l.quantity, l.decision, l.approved_qty, l.issued_qty, coalesce(cover.q, 0) as reordered_qty,
        coalesce(job.status in ${SUBMITTED}, false) as submitted
      from mr_lines l
      join material_requisitions m on m.id = l.mr_id
      join documents d on d.id = m.id
      left join documents job on job.id = m.job_doc_id
      left join lateral (
        select sum(case when c.decision = 'approved' then coalesce(c.approved_qty, c.quantity) else c.quantity end) as q
        from mr_lines c join material_requisitions cm on cm.id = c.mr_id join documents cd on cd.id = cm.id
        where c.parent_line_id = l.id and cm.mr_type = 'reorder' and cd.status not in ${CLOSED_REORDER} and c.decision <> 'rejected'
      ) cover on true
      where l.item_id in ${itemIds} and m.plant_id in ${plantIds} and ${JOB_DEMAND}
        and d.status in ${MR_RESERVING} and l.decision = 'approved'
      order by case when job.status in ${SUBMITTED} then 0 else 1 end, m.required_by nulls last, l.decided_at, m.id, l.line_no`);
    const received = await this.procurement.received(ctx, res.rows.map((r) => r.line_id));
    return res.rows.map((r) => ({
      lineId: r.line_id,
      key: `${r.item_id}|${r.plant_id}`,
      mrId: r.mr_id,
      number: r.number,
      // A job submitted to production: what it holds is firm
      submitted: r.submitted,
      quantity: stillToIssue({ quantity: Number(r.quantity), decision: r.decision as never, approvedQty: r.approved_qty === null ? null : Number(r.approved_qty), issuedQty: Number(r.issued_qty), reorderedQty: Number(r.reordered_qty) }),
      // What it bought and received and has not taken yet comes to it first (allocate)
      own: Math.max(0, (received.get(r.line_id) ?? 0) - Number(r.issued_qty)),
    }));
  }

  async usableOnHand(ctx: Ctx, itemId: string, plantId: string): Promise<number> {
    return (await this.onHandRows(ctx, [itemId], [plantId])).get(`${itemId}|${plantId}`) ?? 0;
  }

  /** Approved open job MR lines of the item at the plant, in reservation order, with what each still needs */
  async demands(ctx: Ctx, itemId: string, plantId: string) {
    return (await this.demandRows(ctx, [itemId], [plantId])).map(({ key: _key, ...d }) => d);
  }

  async allocation(ctx: Ctx, itemId: string, plantId: string) {
    const onHand = await this.usableOnHand(ctx, itemId, plantId);
    const demands = await this.demands(ctx, itemId, plantId);
    const { reserved, free } = allocate(onHand, demands);
    return { onHand, reserved, free, demands };
  }

  /**
   * The allocation of every item at every plant given (key `item|plant`), with a fixed number of queries whatever the
   * number of items: the same as allocation() of each
   */
  async allocations(ctx: Ctx, itemIds: string[], plantIds: string[]) {
    const out = new Map<string, Awaited<ReturnType<ReservationService['allocation']>>>();
    if (!itemIds.length || !plantIds.length) return out;
    const onHand = await this.onHandRows(ctx, itemIds, plantIds);
    const rows = await this.demandRows(ctx, itemIds, plantIds);
    for (const itemId of itemIds) {
      for (const plantId of plantIds) {
        const key = `${itemId}|${plantId}`;
        const demands = rows.filter((r) => r.key === key).map(({ key: _key, ...d }) => d);
        const q = onHand.get(key) ?? 0;
        const { reserved, free } = allocate(q, demands);
        out.set(key, { onHand: q, reserved, free, demands });
      }
    }
    return out;
  }

  /**
   * Refuse taking `quantity` of usable stock beyond what is free (plus the MR line's own reservation, for an issue to
   * it). Serialised per item and plant, so two postings can't both take the same free stock.
   */
  async assertOutflow(ctx: Ctx, o: { itemId: string; plantId: string; quantity: number; forMrLineId?: string; forMrLineIds?: string[]; itemName: string; uom: string; receiptReversal?: boolean }) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`stock:${ctx.tenantId}:${o.itemId}:${o.plantId}`}, 0))`);
    const a = await this.allocation(ctx, o.itemId, o.plantId);
    // The MR lines whose own reservation this outflow may take (an issue to one; a receipt reversed: its PO's MR lines)
    const mine = [...(o.forMrLineIds ?? []), ...(o.forMrLineId ? [o.forMrLineId] : [])];
    // A wrong receipt taken back may take what a job not yet submitted holds: those goods were never really there, and
    // the job shows short again (INV-09). A job submitted to production holds firm: take it back to open first
    const soft = o.receiptReversal ? a.demands.filter((d) => !d.submitted && !mine.includes(d.lineId)).map((d) => d.lineId) : [];
    const own = [...mine, ...soft].reduce((t, id) => t + (a.reserved.get(id) ?? 0), 0);
    // Fits in what is free (or the stock is simply short, which the lot check refuses with its own message)
    if (roundTo(o.quantity - a.free - own, 3) <= 0 || roundTo(o.quantity - a.onHand, 3) > 0) return;
    const holders = a.demands.filter((d) => !mine.includes(d.lineId) && !soft.includes(d.lineId) && (a.reserved.get(d.lineId) ?? 0) > 0);
    const names = [...new Set(holders.map((d) => d.number))];
    throw new DomainError(
      `Only ${roundTo(a.free + own, 3)} ${o.uom} of ${o.itemName} can be taken here${own ? ` (this MR's ${roundTo(own, 3)} reserved + ${roundTo(a.free, 3)} free)` : ''}: ${roundTo(a.onHand - a.free - own, 3)} ${o.uom} are reserved for ${names.join(', ')}`,
      409,
    );
  }
}
