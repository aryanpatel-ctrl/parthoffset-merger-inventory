import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { OperationCardService } from './operation-card.service';
import { ProductionJobService } from './production-job.service';

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Production Reconciliation (owner 2026-12-20, plan.txt step 31: "a dedicated Production Reconciliation tab inside every
 * Work Order"): the job's whole balance, each figure with the documents behind it.
 * A. Material: per item, issued to the job = used + returned + still at the job (what is not is unexplained).
 * B. Steps: per step, what it took = good + waste (+ still running); its QC split (accepted, rejected, rework, on hold).
 * C. Pieces: planned, received, final QC's four buckets, waiting for QC, dispatched, still in finished goods.
 * D. Job workers: per challan, sent = received + confirmed loss + still out.
 * Read only: nothing is decided here
 */
@Injectable()
export class JobReconciliationService {
  constructor(private readonly jobs: ProductionJobService, private readonly opcs: OperationCardService) {}

  async of(ctx: Ctx, jobId: string) {
    const job = await this.jobs.job(ctx, jobId);
    // A. Material: from the stock ledger of the job's own stock (its work in process and what is out at a job worker):
    // issued, returned, still at the job; used is the rest (what the job worker used or lost counts as used, plan.txt
    // walk 2026-12-20). A floor item has no job stock: the Required Items grid's figures (used as it is issued)
    const ledger = (await ctx.tx.execute<{ item_id: string; issued: string; returned: string; at_job: string }>(sql`
      select m.item_id, coalesce(sum(m.quantity) filter (where l.kind = 'wip' and m.movement_type = 'issue_to_job'), 0) as issued,
        coalesce(-sum(m.quantity) filter (where l.kind = 'wip' and m.movement_type = 'return_from_job'), 0) as returned,
        coalesce(sum(m.quantity) filter (where l.kind in ('wip', 'vendor')), 0) as at_job
      from stock_movements m join storage_locations l on l.id = m.storage_location_id
      where m.special_stock = 'job' and m.special_ref = ${jobId} group by m.item_id`)).rows;
    const material = (job.requiredItems ?? []).map((r) => {
      const own = ledger.find((x) => x.item_id === r.itemId);
      if (own) {
        const issued = q3(Number(own.issued));
        const returned = q3(Number(own.returned));
        const atJob = q3(Number(own.at_job));
        return { itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, uom: r.uom, required: r.requiredQty, issued, used: q3(issued - returned - atJob), returned, atJob, balanced: Math.abs(atJob) < 0.0005 };
      }
      const atJob = q3(r.transferredQty - r.consumedQty - r.returnedQty);
      return { itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, uom: r.uom, required: r.requiredQty, issued: r.transferredQty, used: r.consumedQty, returned: r.returnedQty, atJob, balanced: Math.abs(atJob) < 0.0005 };
    });

    // B. Steps: their live entries and in-process checks, in each step's unit in
    const lane = await this.opcs.lane(ctx, jobId);
    const ids = lane.map((s) => s.id);
    const qc = ids.length ? (await ctx.tx.execute<{ opc_id: string; accepted: string; rejected: string; rework: string; on_hold: string; checks: string }>(sql`
      select q.opc_id, coalesce(sum(q.accepted), 0) as accepted, coalesce(sum(q.rejected), 0) as rejected, coalesce(sum(q.rework), 0) as rework,
        coalesce(sum(q.on_hold) filter (where not exists (select 1 from process_quality_checks h join documents hd on hd.id = h.id where h.hold_of = q.id and hd.status <> 'cancelled')), 0) as on_hold,
        count(*)::int as checks
      from process_quality_checks q join documents d on d.id = q.id and d.status <> 'cancelled' where q.opc_id in ${ids} and q.hold_of is null group by q.opc_id`)).rows : [];
    const firstPiece = ids.length ? (await ctx.tx.execute<{ opc_id: string; status: string }>(sql`
      select distinct on (opc_id) opc_id, status from first_piece_checks where opc_id in ${ids} order by opc_id, created_at desc`)).rows : [];
    const steps = lane.map((s) => {
      const c = qc.find((x) => x.opc_id === s.id);
      const done = s.status === 'completed';
      // What it took that is not good or waste yet: still being worked while it runs; unexplained once it is completed
      const open = q3(s.taken - s.good - s.waste);
      return {
        opcId: s.id, number: s.number, label: s.label, status: s.status, unitIn: s.unitIn, unitOut: s.unitOut, outside: s.outside,
        planned: s.plannedIn, taken: s.taken, good: s.good, waste: s.waste, given: s.given,
        qc: c ? { accepted: Number(c.accepted), rejected: Number(c.rejected), rework: Number(c.rework), onHold: Number(c.on_hold), checks: Number(c.checks) } : null,
        firstPiece: firstPiece.find((f) => f.opc_id === s.id)?.status ?? null,
        sentOn: s.transfer?.sent ?? 0, inTransit: s.transfer?.inTransit ?? 0,
        inProcess: done ? 0 : Math.max(0, open), unexplained: done ? open : 0,
      };
    });

    // C. Pieces: its receipts' lots (rework receipts apart), final QC, dispatch, finished goods still here
    const [pieces] = (await ctx.tx.execute<{ received: string; reworked: string; waiting: string }>(sql`
      select
        (select coalesce(sum(l.quantity), 0) from production_receipts r join documents d on d.id = r.id and d.status = 'posted' join production_receipt_lines l on l.receipt_id = r.id
          where r.card_id = ${jobId} and r.rework_card_id is null) + (select coalesce(sum(r.extra_pieces), 0) from production_receipts r join documents d on d.id = r.id and d.status = 'posted' where r.card_id = ${jobId}) as received,
        (select coalesce(sum(l.quantity), 0) from production_receipts r join documents d on d.id = r.id and d.status = 'posted' join production_receipt_lines l on l.receipt_id = r.id
          where r.card_id = ${jobId} and r.rework_card_id is not null) as reworked,
        (select coalesce(sum(b.quantity), 0) from stock_balances b join storage_locations sl on sl.id = b.storage_location_id
          where sl.kind = 'fg' and b.stock_type = 'quality' and b.special_stock = 'order'
            and (b.item_id, b.batch, b.special_ref) in (select l.item_id, l.batch, l.order_id from production_receipt_lines l join production_receipts r on r.id = l.receipt_id where r.card_id = ${jobId})) as waiting`)).rows;
    const lots = sql`(select l.item_id, l.batch, l.order_id from production_receipt_lines l join production_receipts r on r.id = l.receipt_id where r.card_id = ${jobId})`;
    const [moved] = (await ctx.tx.execute<{ dispatched: string; in_stock: string; blocked: string }>(sql`
      select
        (select coalesce(-sum(m.quantity), 0) from stock_movements m where m.movement_type = 'delivery' and m.special_stock = 'order' and (m.item_id, m.batch, m.special_ref) in ${lots}) as dispatched,
        (select coalesce(sum(b.quantity), 0) from stock_balances b join storage_locations sl on sl.id = b.storage_location_id
          where sl.kind = 'fg' and b.stock_type = 'unrestricted' and b.special_stock = 'order' and (b.item_id, b.batch, b.special_ref) in ${lots}) as in_stock,
        (select coalesce(sum(b.quantity), 0) from stock_balances b where b.stock_type = 'blocked' and b.special_stock = 'order' and (b.item_id, b.batch, b.special_ref) in ${lots}) as blocked`)).rows;
    const fg = job.qc ?? { accepted: 0, rejected: 0, rework: 0, onHold: 0, checks: [] };
    const piecesOut = {
      planned: job.pieces ?? 0, received: Number(pieces.received), reworkedBack: Number(pieces.reworked), waitingQc: Number(pieces.waiting),
      accepted: fg.accepted ?? 0, rejected: fg.rejected ?? 0, rework: fg.rework ?? 0, onHold: fg.onHold ?? 0,
      dispatched: Number(moved.dispatched), inStock: Number(moved.in_stock), blocked: Number(moved.blocked),
      checks: (fg.checks ?? []).filter((c: { status: string }) => c.status !== 'cancelled'),
    };

    // D. Job workers: each challan's pieces sent, back, confirmed lost and still out. What a Subcontracting Receipt found
    // short is lost, not received (its own inward, all of it waste: rule 10, a vendor loss never adds stock); a loss
    // claim made on such a receipt claims that same short, so only claims made without a receipt add to it
    const short = sql`(select coalesce(sum(w.received), 0) from job_work_inwards w join subcontracting_receipt_items i on i.challan_id = w.challan_id and i.short_inward_no = w.inward_no
      join documents rd on rd.id = i.receipt_id and rd.status not in ('cancelled', 'draft') where w.challan_id = c.id and w.cancelled_at is null)`;
    const jobWork = (await ctx.tx.execute<{ id: string; number: string; status: string; opc_id: string; opc_number: string; supplier: string | null; sent: string | null; received: string; accepted: string; rejected: string; lost: string }>(sql`
      select c.id, d.number, d.status, c.opc_id, od.number as opc_number, s.name as supplier, c.pieces as sent,
        (select coalesce(sum(w.received), 0) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null) - ${short} as received,
        (select coalesce(sum(w.accepted), 0) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null) as accepted,
        (select coalesce(sum(w.rejected), 0) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null) as rejected,
        ${short} + (select coalesce(sum(lc.quantity), 0) from loss_claims lc join documents ld on ld.id = lc.id and ld.status <> 'cancelled' where lc.challan_id = c.id and lc.receipt_id is null) as lost
      from job_work_challans c join documents d on d.id = c.id and d.status not in ('cancelled', 'draft') join documents od on od.id = c.opc_id left join suppliers s on s.id = c.supplier_id
      where c.card_id = ${jobId} order by c.created_at`)).rows.map((r) => {
      const sent = Number(r.sent ?? 0);
      const outstanding = Math.max(0, q3(sent - Number(r.received) - Number(r.lost)));
      return { id: r.id, number: r.number, status: r.status, opcId: r.opc_id, opcNumber: r.opc_number, supplier: r.supplier, sent, received: Number(r.received), accepted: Number(r.accepted), rejected: Number(r.rejected), lost: Number(r.lost), outstanding };
    });

    const open = [
      ...material.filter((m) => !m.balanced).map((m) => `${m.itemName}: ${q3(m.atJob)} ${m.uom} still at the job`),
      ...steps.filter((s) => Math.abs(s.unexplained) >= 0.0005).map((s) => `${s.number} (${s.label}): ${q3(s.unexplained)} ${s.unitIn} not explained`),
      ...(piecesOut.waitingQc ? [`${piecesOut.waitingQc} pieces wait for final QC`] : []),
      ...(piecesOut.onHold ? [`${piecesOut.onHold} pieces on hold at final QC`] : []),
      // Rejected or rework pieces (or a held pack) still blocked: not reworked, written off or released yet
      ...(piecesOut.blocked > 0 ? [`${q3(piecesOut.blocked)} pieces blocked in quarantine (rework, write off or release them)`] : []),
      ...jobWork.filter((w) => w.outstanding > 0).map((w) => `${w.number}: ${w.outstanding} still at ${w.supplier ?? 'the job worker'}`),
    ];
    return { job: { id: jobId, number: job.number, status: job.status }, material, steps, pieces: piecesOut, jobWork, open, balanced: open.length === 0 };
  }
}
