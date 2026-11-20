import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Ctx } from '../../db/db.service';
import { items, jobCardSubmissions, PlannedCost } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { ItemsService } from '../masters/items.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobCardService } from '../production/job-card.service';

const q2 = (n: number) => Math.round(n * 100) / 100;
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const q4 = (n: number) => Math.round(n * 10000) / 10000;
/** A machine's rate an hour with its crew: the machine's cost and each crew member's labour (as F5's operating cost) */
const RATE = sql`(coalesce(m.cost_per_hour, 0) + coalesce(m.labour_rate_per_hour, 0) * greatest(coalesce(m.crew_size, 1), 1))`;

/**
 * A job's cost (backend/docs/manufacturing-erp-flow.md F10; ERPNext: the Work Order's costing, planned and actual).
 * Planned, frozen at its submit: the material it needs (its Job Sheet's paper, its inks, what is typed on its Job Card, what its MRs
 * ask more) at the plant's stock rate then (else the item's standard rate), and each planned step's minutes at its
 * machine's rate. Actual, from the ledger and the Operation Cards: the material used out of its work in process and the
 * floor stock used at its steps, at the value they left with, and each live entry's minutes at its machine's rate
 */
@Injectable()
export class JobCostService {
  constructor(private readonly cards: JobCardService, private readonly items: ItemsService, private readonly opTypes: OperationTypesService) {}

  /** What one stock unit of each item is worth at the plant now: its usable stock's average, else its standard rate */
  private async ratesOf(ctx: Ctx, plantId: string, itemIds: string[]) {
    const out = new Map<string, { rate: number; from: 'stock' | 'standard' | 'none' }>();
    if (!itemIds.length) return out;
    const stock = (await ctx.tx.execute<{ item_id: string; q: string; v: string }>(sql`
      select b.item_id, sum(b.quantity) as q, sum(b.value) as v from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where l.plant_id = ${plantId} and l.kind in ('store', 'production') and b.special_stock = '' and b.stock_type = 'unrestricted' and b.quantity > 0 and b.item_id in ${itemIds}
      group by b.item_id`)).rows;
    const standard = await ctx.tx.select({ id: items.id, rate: items.rate, rateUom: items.rateUom, stockUom: items.stockUom }).from(items).where(inArray(items.id, itemIds));
    for (const id of itemIds) {
      const s = stock.find((x) => x.item_id === id);
      if (s && Number(s.q) > 0) { out.set(id, { rate: q4(Number(s.v) / Number(s.q)), from: 'stock' }); continue; }
      const it = standard.find((x) => x.id === id);
      if (it?.rate && Number(it.rate) > 0) {
        // Its standard rate is per its rate unit: per stock unit, through the item's conversion
        const perRateUnit = it.rateUom && it.rateUom !== it.stockUom ? await this.items.toStockUnits(ctx, id, 1, it.rateUom).catch(() => 1) : 1;
        out.set(id, { rate: q4(Number(it.rate) / (perRateUnit || 1)), from: 'standard' }); continue;
      }
      out.set(id, { rate: 0, from: 'none' });
    }
    return out;
  }

  /** The planned cost of the job as it stands now (frozen at its submit by `freeze`) */
  async plannedNow(ctx: Ctx, cardId: string, submissionId: string | null): Promise<PlannedCost> {
    const kinds = await this.opTypes.catalogue(ctx);
    const card = await this.cards.get(ctx, cardId);
    const { materials } = await this.cards.materials(ctx, cardId);
    const rates = await this.ratesOf(ctx, card.plantId, materials.map((m) => m.itemId));
    const mats = materials.map((m) => {
      const r = rates.get(m.itemId) ?? { rate: 0, from: 'none' as const };
      return { itemId: m.itemId, itemName: m.itemName, uom: m.uom, quantity: q3(m.needed), rate: r.rate, rateFrom: r.from, value: q2(m.needed * r.rate) };
    });
    const ops = submissionId ? (await ctx.tx.execute<{ seq: number; operation: string; side: string | null; machine_id: string | null; machine_name: string | null; minutes: string; rate: string }>(sql`
      select o.seq, o.operation, o.side, o.machine_id, m.name as machine_name, coalesce(o.setup_minutes, 0) + coalesce(o.run_minutes, 0) as minutes, ${RATE} as rate
      from operation_cards o left join machines m on m.id = o.machine_id where o.submission_id = ${submissionId} order by o.seq`)).rows : [];
    const operations = ops.map((o) => ({
      seq: o.seq, label: [kinds.label(o.operation), o.side].filter(Boolean).join(' · '), machineId: o.machine_id, machineName: o.machine_name,
      minutes: q2(Number(o.minutes)), ratePerHour: q2(Number(o.rate)), value: q2((Number(o.minutes) / 60) * Number(o.rate)),
    }));
    const material = q2(mats.reduce((t, m) => t + m.value, 0));
    const operating = q2(operations.reduce((t, o) => t + o.value, 0));
    const pieces = card.rows.reduce((t, r) => t + r.productionQty, 0);
    return { at: new Date().toISOString(), pieces, materials: mats, operations, material, operating, total: q2(material + operating), perPiece: pieces ? q4((material + operating) / pieces) : 0 };
  }

  /** Frozen at the submit: what it was planned to cost then */
  async freeze(ctx: Ctx, cardId: string, submissionId: string) {
    const planned = await this.plannedNow(ctx, cardId, submissionId);
    await ctx.tx.update(jobCardSubmissions).set({ plannedCost: planned }).where(eq(jobCardSubmissions.id, submissionId));
    return planned;
  }

  /** The job's cost sheet: planned (frozen at its submit) against actual so far, per material and per step, and the variance */
  async sheet(ctx: Ctx, cardId: string) {
    const [submission] = await ctx.tx.select({ id: jobCardSubmissions.id, plannedCost: jobCardSubmissions.plannedCost }).from(jobCardSubmissions)
      .where(and(eq(jobCardSubmissions.cardId, cardId), isNull(jobCardSubmissions.withdrawnAt))).limit(1);
    // A job submitted before costs were frozen (or not submitted yet): its plan as it stands now
    const planned = submission?.plannedCost ?? await this.plannedNow(ctx, cardId, submission?.id ?? null);
    const estimated = !submission?.plannedCost;
    // Actual material: out of its work in process (issued in, returned, used by its receipts, still there), and floor stock used at its steps
    const wip = (await ctx.tx.execute<{ item_id: string; movement_type: string; q: string; v: string }>(sql`
      select m.item_id, m.movement_type, sum(m.quantity) as q, sum(m.value) as v from stock_movements m join storage_locations l on l.id = m.storage_location_id
      where l.kind = 'wip' and m.special_stock = 'job' and m.special_ref = ${cardId} group by m.item_id, m.movement_type`)).rows;
    const floor = (await ctx.tx.execute<{ item_id: string; q: string; v: string }>(sql`
      select r.item_id, sum(r.quantity) as q, coalesce(sum((select -sum(sm.value) from stock_movements sm where sm.material_doc_id = r.material_doc_id and sm.item_id = r.item_id and sm.quantity < 0)), 0) as v
      from operation_card_row_materials r join operation_card_rows e on e.id = r.row_id and e.reversed_at is null join operation_cards o on o.id = e.card_id
      where o.card_id = ${cardId} group by r.item_id`)).rows;
    const itemIds = [...new Set([...planned.materials.map((m) => m.itemId), ...wip.map((w) => w.item_id), ...floor.map((f) => f.item_id)])];
    const names = itemIds.length ? await ctx.tx.select({ id: items.id, name: items.name, uom: items.stockUom }).from(items).where(inArray(items.id, itemIds)) : [];
    const sum = (itemId: string, type: string, k: 'q' | 'v') => wip.filter((w) => w.item_id === itemId && w.movement_type === type).reduce((t, w) => t + Number(w[k]), 0);
    const materials = itemIds.map((id) => {
      const p = planned.materials.find((m) => m.itemId === id);
      const f = floor.find((x) => x.item_id === id);
      const issued = q3(sum(id, 'issue_to_job', 'q'));
      const returned = q3(-sum(id, 'return_from_job', 'q'));
      const used = q3(-sum(id, 'used_by_job', 'q'));
      const atSteps = q3(Number(f?.q ?? 0));
      const usedValue = -sum(id, 'used_by_job', 'v') + Number(f?.v ?? 0);
      const quantity = q3(used + atSteps);
      const n = names.find((x) => x.id === id);
      return {
        itemId: id, itemName: n?.name ?? p?.itemName ?? '', uom: n?.uom ?? p?.uom ?? '',
        planned: { quantity: p?.quantity ?? 0, rate: p?.rate ?? 0, rateFrom: p?.rateFrom ?? 'none', value: p?.value ?? 0 },
        issued, returned, inWip: q3(issued - returned - used), atSteps,
        actual: { quantity, value: q2(usedValue) },
        variance: { quantity: q3(quantity - (p?.quantity ?? 0)), value: q2(usedValue - (p?.value ?? 0)) },
      };
    });
    // Actual time: each live entry's minutes at its machine's rate, per step
    const time = (await ctx.tx.execute<{ seq: number; minutes: string; value: string; good: string; waste: string }>(sql`
      select o.seq, coalesce(sum(coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)), 0) as minutes,
        coalesce(sum((coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) / 60.0 * ${RATE}), 0) as value,
        coalesce(sum(e.good), 0) as good, coalesce(sum(e.waste + e.not_accounted), 0) as waste
      from operation_cards o join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
      left join operation_card_rows e on e.card_id = o.id and e.reversed_at is null left join machines m on m.id = coalesce(e.machine_id, o.machine_id)
      where o.card_id = ${cardId} group by o.seq order by o.seq`)).rows;
    // An outside step's cost: what its job worker charged on its inwards (ERPNext: the subcontracted service's cost)
    const charged = new Map((await ctx.tx.execute<{ seq: number; amount: string }>(sql`
      select o.seq, coalesce(sum(w.service_amount), 0) as amount from job_work_inwards w join job_work_challans c on c.id = w.challan_id join operation_cards o on o.id = c.opc_id
      where c.card_id = ${cardId} and w.cancelled_at is null group by o.seq`)).rows.map((r) => [r.seq, Number(r.amount)]));
    const seqs = [...new Set([...planned.operations.map((o) => o.seq), ...time.map((x) => x.seq)])].sort((a, b) => a - b);
    const operations = seqs.map((seq) => {
      const p = planned.operations.find((o) => o.seq === seq);
      const a = time.find((x) => x.seq === seq);
      const minutes = q2(Number(a?.minutes ?? 0));
      const jobWork = q2(charged.get(seq) ?? 0);
      const value = q2(Number(a?.value ?? 0) + jobWork);
      return {
        seq, label: p?.label ?? `Step ${seq}`, machineName: p?.machineName ?? null, good: Number(a?.good ?? 0), waste: Number(a?.waste ?? 0), jobWork,
        planned: { minutes: p?.minutes ?? 0, value: p?.value ?? 0 }, actual: { minutes, value }, variance: { minutes: q2(minutes - (p?.minutes ?? 0)), value: q2(value - (p?.value ?? 0)) },
      };
    });
    // The pieces made: a rework's receipt brings back pieces already received (and rejected), so it is not counted again
    const received = Number((await ctx.tx.execute<{ q: string }>(sql`
      select coalesce(sum(l.quantity), 0) as q from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id
      where r.card_id = ${cardId} and d.status <> 'cancelled' and r.rework_card_id is null`)).rows[0].q);
    const material = q2(materials.reduce((t, m) => t + m.actual.value, 0));
    const operating = q2(operations.reduce((t, o) => t + o.actual.value, 0));
    // Its scrap's value taken off (ERPNext: the scrap items' value off the finished goods' cost): what its receipts credited
    // so far, in the share they received; all of it once the last is in
    const [sv] = (await ctx.tx.execute<{ posted: string; credit: string }>(sql`
      select coalesce(sum(r.scrap_value), 0) as posted, coalesce(sum(r.scrap_credit), 0) as credit from production_receipts r join documents d on d.id = r.id where r.card_id = ${cardId} and d.status <> 'cancelled'`)).rows;
    const scrap = q2(Number(sv.credit));
    const scrapPosted = q2(Number(sv.posted));
    const total = q2(Math.max(0, material + operating - scrap));
    return {
      jobCardId: cardId, estimated, plannedAt: planned.at,
      planned: { pieces: planned.pieces, material: planned.material, operating: planned.operating, total: planned.total, perPiece: planned.perPiece },
      actual: { pieces: received, material, operating, scrap, scrapPosted, total, perPiece: received ? q4(total / received) : 0 },
      variance: { material: q2(material - planned.material), operating: q2(operating - planned.operating), total: q2(total - planned.total), perPiece: received ? q4(total / received - planned.perPiece) : 0 },
      materials, operations,
    };
  }
}
