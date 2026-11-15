import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { addDays, fromLocalDateTime, localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { LIVE_CARD } from './operation-card.service';

const q2 = (n: number) => Math.round(n * 100) / 100;
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const opLabel = (o: string) => OPERATION_KINDS[o as OperationKind]?.label ?? o.replace(/_/g, ' ');
/** The statuses of a job in production or after it (a job's cost and output begin with its submit) */
const SUBMITTED = ['not_started', 'in_process', 'stopped', 'completed', 'closed'];
const RATE = sql`(coalesce(m.cost_per_hour, 0) + coalesce(m.labour_rate_per_hour, 0) * greatest(coalesce(m.crew_size, 1), 1))`;

export interface ReportQuery { plantIds: string[]; from?: string | null; to?: string | null; status?: string | null; machineId?: string | null }

/**
 * Manufacturing reports (backend/docs/manufacturing-erp-flow.md F10; ERPNext: Work Order Summary, Job Card Summary,
 * Process Loss, BOM Variance and the WIP of each Work Order): each one rows and totals, for the caller's plants, between
 * two local dates where it has dates (the last 30 days by default). Downtime is the Downtime Analysis (F9)
 */
@Injectable()
export class ManufacturingReportsService {
  /** The days asked, as instants at the plants' time zone: [start, end) */
  private async range(ctx: Ctx, q: ReportQuery) {
    const [tz] = q.plantIds.length ? (await ctx.tx.execute<{ time_zone: string }>(sql`select c.time_zone from plants p join companies c on c.id = p.company_id where p.id in ${q.plantIds} limit 1`)).rows : [];
    const timeZone = tz?.time_zone ?? 'Asia/Kolkata';
    const day = (v: string | null | undefined, fallback: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
    const to = day(q.to, localToday(timeZone));
    const from = day(q.from, addDays(to, -29));
    if (from > to) throw new DomainError('From is after To', 422);
    return { from, to, start: (fromLocalDateTime(`${from}T00:00`, timeZone) as Date).toISOString(), end: (fromLocalDateTime(`${addDays(to, 1)}T00:00`, timeZone) as Date).toISOString() };
  }

  private scope(q: ReportQuery, column: string) {
    return q.plantIds.length ? sql`${sql.raw(column)} in ${q.plantIds}` : sql`false`;
  }

  /**
   * Production Jobs summary (ERPNext: Work Order Summary): each job submitted in the days, its status, what it makes
   * and received, its QC, its planned and actual cost and per piece
   */
  async jobs(ctx: Ctx, q: ReportQuery) {
    const r = await this.range(ctx, q);
    const statuses = q.status && SUBMITTED.includes(q.status) ? [q.status] : SUBMITTED;
    const rows = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      select jc.id, d.number, d.status, s.submitted_at, jc.machine_name as press,
        (select coalesce(sum(production_qty), 0) from job_card_rows where card_id = jc.id) as to_make,
        (select string_agg(distinct client_name, ', ') from job_card_rows where card_id = jc.id) as customers,
        (select string_agg(distinct product_name, ', ') from job_card_rows where card_id = jc.id) as products,
        (select coalesce(sum(l.quantity), 0) from production_receipt_lines l join production_receipts pr on pr.id = l.receipt_id join documents pd on pd.id = pr.id where pr.card_id = jc.id and pd.status <> 'cancelled') as received,
        (select coalesce(sum(l.accepted), 0) from fg_quality_check_lines l join fg_quality_checks c on c.id = l.check_id join documents cd on cd.id = c.id where c.card_id = jc.id and cd.status <> 'cancelled') as accepted,
        (select coalesce(sum(l.rejected), 0) from fg_quality_check_lines l join fg_quality_checks c on c.id = l.check_id join documents cd on cd.id = c.id where c.card_id = jc.id and cd.status <> 'cancelled') as rejected,
        (s.planned_cost->>'total')::numeric as planned_total, (s.planned_cost->>'perPiece')::numeric as planned_per_piece,
        (select coalesce(-sum(m.value), 0) from stock_movements m join storage_locations l on l.id = m.storage_location_id where l.kind = 'wip' and m.special_stock = 'job' and m.special_ref = jc.id and m.movement_type = 'used_by_job') as wip_used,
        (select coalesce(sum((select -sum(sm.value) from stock_movements sm where sm.material_doc_id = rm.material_doc_id and sm.item_id = rm.item_id and sm.quantity < 0)), 0)
          from operation_card_row_materials rm join operation_card_rows e on e.id = rm.row_id and e.reversed_at is null join operation_cards o on o.id = e.card_id where o.card_id = jc.id) as floor_used,
        (select coalesce(sum((coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) / 60.0 * ${RATE}), 0)
          from operation_card_rows e join operation_cards o on o.id = e.card_id and o.submission_id = s.id left join machines m on m.id = coalesce(e.machine_id, o.machine_id) where e.reversed_at is null) as operating,
        (select coalesce(sum(pr.scrap_credit), 0) from production_receipts pr join documents pd on pd.id = pr.id where pr.card_id = jc.id and pd.status <> 'cancelled') as scrap
      from job_cards jc join documents d on d.id = jc.id
      join job_card_submissions s on s.card_id = jc.id and s.withdrawn_at is null
      where ${this.scope(q, 'jc.plant_id')} and d.status in ${statuses} and s.submitted_at >= ${r.start}::timestamptz and s.submitted_at < ${r.end}::timestamptz
      order by s.submitted_at desc limit 500`)).rows;
    const data = rows.map((x) => {
      const material = q2(Number(x.wip_used) + Number(x.floor_used));
      const operating = q2(Number(x.operating));
      const total = q2(Math.max(0, material + operating - Number(x.scrap)));
      const received = Number(x.received);
      return {
        id: x.id, number: x.number, status: x.status, submittedAt: x.submitted_at, press: x.press, customers: x.customers, products: x.products,
        toMake: Number(x.to_make), received, accepted: Number(x.accepted), rejected: Number(x.rejected), yieldPct: pct(received, Number(x.to_make)),
        plannedTotal: x.planned_total === null ? null : q2(Number(x.planned_total)), actualMaterial: material, actualOperating: operating, actualTotal: total,
        plannedPerPiece: x.planned_per_piece === null ? null : Number(x.planned_per_piece), actualPerPiece: received ? q2(total / received) : null,
      };
    });
    const sum = (k: 'toMake' | 'received' | 'accepted' | 'rejected' | 'actualTotal') => q2(data.reduce((t, d) => t + d[k], 0));
    return { ...r, data, totals: { jobs: data.length, toMake: sum('toMake'), received: sum('received'), accepted: sum('accepted'), rejected: sum('rejected'), actualTotal: sum('actualTotal'), plannedTotal: q2(data.reduce((t, d) => t + (d.plannedTotal ?? 0), 0)) } };
  }

  /** Operation Card summary (ERPNext: Job Card Summary): each live step of the jobs submitted in the days, planned against done */
  async operations(ctx: Ctx, q: ReportQuery) {
    const r = await this.range(ctx, q);
    const status = q.status && [...LIVE_CARD, 'completed'].includes(q.status) ? [q.status] : [...LIVE_CARD, 'completed'];
    const rows = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      select o.id, d.number, d.status, o.seq, o.operation, o.side, o.unit_in, o.unit_out, o.planned_in, o.allowance, o.planned_out,
        coalesce(o.setup_minutes, 0) + coalesce(o.run_minutes, 0) as planned_minutes, jd.number as job_number, m.name as machine_name,
        coalesce(sum(e.good) filter (where e.reversed_at is null), 0) as good, coalesce(sum(e.waste + e.not_accounted) filter (where e.reversed_at is null), 0) as waste,
        coalesce(sum(coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) filter (where e.reversed_at is null), 0) as minutes,
        count(e.id) filter (where e.reversed_at is null) as entries
      from operation_cards o join documents d on d.id = o.id join documents jd on jd.id = o.card_id
      join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null
      left join machines m on m.id = o.machine_id left join operation_card_rows e on e.card_id = o.id
      where ${this.scope(q, 'o.plant_id')} and d.status in ${status} and s.submitted_at >= ${r.start}::timestamptz and s.submitted_at < ${r.end}::timestamptz
        ${q.machineId ? sql`and o.machine_id = ${q.machineId}` : sql``}
      group by o.id, d.number, d.status, jd.number, m.name, s.submitted_at order by s.submitted_at desc, o.seq limit 1000`)).rows;
    const data = rows.map((x) => ({
      id: x.id, number: x.number, status: x.status, jobNumber: x.job_number, seq: x.seq, operation: [opLabel(String(x.operation)), x.side].filter(Boolean).join(' · '), machineName: x.machine_name,
      unitIn: x.unit_in, unitOut: x.unit_out, plannedIn: Number(x.planned_in), allowance: Number(x.allowance), plannedOut: Number(x.planned_out), good: Number(x.good), waste: Number(x.waste),
      plannedMinutes: q2(Number(x.planned_minutes)), minutes: q2(Number(x.minutes)), entries: Number(x.entries),
    }));
    return { ...r, data, totals: { cards: data.length, completed: data.filter((d) => d.status === 'completed').length, plannedMinutes: q2(data.reduce((t, d) => t + d.plannedMinutes, 0)), minutes: q2(data.reduce((t, d) => t + d.minutes, 0)) } };
  }

  /**
   * Waste against allowance (ERPNext: Process Loss): the steps entered in the days, by machine and operation: what they
   * took, gave good, wasted (with what they did not account for) against what they were allowed
   */
  async waste(ctx: Ctx, q: ReportQuery) {
    const r = await this.range(ctx, q);
    const rows = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      with done as (
        select o.id, o.operation, o.unit_in, coalesce(e.machine_id, o.machine_id) as machine_id, sum(e.good) as good, sum(e.waste) as waste, sum(e.not_accounted) as not_accounted
        from operation_card_rows e join operation_cards o on o.id = e.card_id join documents d on d.id = o.id
        where e.reversed_at is null and d.status <> 'cancelled' and ${this.scope(q, 'o.plant_id')}
          and e.entry_date >= ${r.from}::date and e.entry_date <= ${r.to}::date ${q.machineId ? sql`and coalesce(e.machine_id, o.machine_id) = ${q.machineId}` : sql``}
        group by o.id, o.operation, o.unit_in, coalesce(e.machine_id, o.machine_id)
      )
      select x.machine_id, m.name as machine_name, x.operation, x.unit_in, count(distinct x.id) as cards, sum(x.good) as good, sum(x.waste) as waste, sum(x.not_accounted) as not_accounted,
        sum(o.allowance) as allowance, count(distinct x.id) filter (where (select coalesce(sum(e2.waste + e2.not_accounted), 0) from operation_card_rows e2 where e2.card_id = x.id and e2.reversed_at is null) > o.allowance) as over
      from done x join operation_cards o on o.id = x.id left join machines m on m.id = x.machine_id
      group by x.machine_id, m.name, x.operation, x.unit_in order by m.name nulls last, x.operation`)).rows;
    const data = rows.map((x) => {
      const waste = q3(Number(x.waste) + Number(x.not_accounted));
      const good = q3(Number(x.good));
      const allowance = q3(Number(x.allowance));
      return {
        machineId: x.machine_id, machineName: x.machine_name ?? 'Outside / no machine', operation: opLabel(String(x.operation)), unit: x.unit_in, cards: Number(x.cards),
        good, waste, allowance, overAllowance: q3(Math.max(0, waste - allowance)), wastePct: pct(waste, good + waste), allowancePct: pct(allowance, good + waste), cardsOver: Number(x.over),
      };
    });
    return { ...r, data };
  }

  /**
   * Material planned against used (ERPNext: BOM Variance): per job submitted in the days and item, what its submit
   * planned and what it used (out of its work in process and at its steps), the difference and its share
   */
  async material(ctx: Ctx, q: ReportQuery) {
    const r = await this.range(ctx, q);
    const statuses = q.status && SUBMITTED.includes(q.status) ? [q.status] : SUBMITTED;
    const rows = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      with jobs as (
        select jc.id, d.number, d.status, s.planned_cost from job_cards jc join documents d on d.id = jc.id join job_card_submissions s on s.card_id = jc.id and s.withdrawn_at is null
        where ${this.scope(q, 'jc.plant_id')} and d.status in ${statuses} and s.submitted_at >= ${r.start}::timestamptz and s.submitted_at < ${r.end}::timestamptz
      ),
      planned as (
        select j.id as job_id, (p->>'itemId')::uuid as item_id, (p->>'quantity')::numeric as quantity, (p->>'value')::numeric as value
        from jobs j cross join lateral jsonb_array_elements(coalesce(j.planned_cost->'materials', '[]'::jsonb)) p
      ),
      used as (
        select m.special_ref as job_id, m.item_id, -sum(m.quantity) as quantity, -sum(m.value) as value from stock_movements m join storage_locations l on l.id = m.storage_location_id
        where l.kind = 'wip' and m.special_stock = 'job' and m.movement_type = 'used_by_job' and m.special_ref in (select id from jobs) group by m.special_ref, m.item_id
        union all
        select o.card_id, rm.item_id, sum(rm.quantity), coalesce(sum((select -sum(sm.value) from stock_movements sm where sm.material_doc_id = rm.material_doc_id and sm.item_id = rm.item_id and sm.quantity < 0)), 0)
        from operation_card_row_materials rm join operation_card_rows e on e.id = rm.row_id and e.reversed_at is null join operation_cards o on o.id = e.card_id
        where o.card_id in (select id from jobs) group by o.card_id, rm.item_id
      ),
      keys as (select job_id, item_id from planned union select job_id, item_id from used)
      select j.number, j.status, k.job_id, i.name as item_name, i.stock_uom as uom,
        coalesce((select sum(quantity) from planned p where p.job_id = k.job_id and p.item_id = k.item_id), 0) as planned_qty,
        coalesce((select sum(value) from planned p where p.job_id = k.job_id and p.item_id = k.item_id), 0) as planned_value,
        coalesce((select sum(quantity) from used u where u.job_id = k.job_id and u.item_id = k.item_id), 0) as used_qty,
        coalesce((select sum(value) from used u where u.job_id = k.job_id and u.item_id = k.item_id), 0) as used_value,
        j.planned_cost is null as no_plan
      from keys k join jobs j on j.id = k.job_id join items i on i.id = k.item_id order by j.number desc, i.name limit 2000`)).rows;
    const data = rows.map((x) => {
      const planned = q3(Number(x.planned_qty));
      const used = q3(Number(x.used_qty));
      return {
        jobId: x.job_id, jobNumber: x.number, status: x.status, itemName: x.item_name, uom: x.uom, noPlan: String(x.no_plan) === 'true',
        plannedQty: planned, usedQty: used, varianceQty: q3(used - planned), variancePct: planned ? pct(used - planned, planned) : null,
        plannedValue: q2(Number(x.planned_value)), usedValue: q2(Number(x.used_value)), varianceValue: q2(Number(x.used_value) - Number(x.planned_value)),
      };
    });
    return { ...r, data, totals: { plannedValue: q2(data.reduce((t, d) => t + d.plannedValue, 0)), usedValue: q2(data.reduce((t, d) => t + d.usedValue, 0)) } };
  }

  /** WIP by job: what each job's work in process holds now, per item and batch, at its value (no dates: it is now) */
  async wip(ctx: Ctx, q: ReportQuery) {
    const rows = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      select jc.id as job_id, d.number, d.status, i.name as item_name, i.stock_uom as uom, b.batch, b.quantity, b.value, l.name as location
      from stock_balances b join storage_locations l on l.id = b.storage_location_id join job_cards jc on jc.id = b.special_ref join documents d on d.id = jc.id join items i on i.id = b.item_id
      where l.kind = 'wip' and b.special_stock = 'job' and b.quantity > 0 and ${this.scope(q, 'l.plant_id')}
      order by d.number, i.name, b.batch`)).rows;
    const data = rows.map((x) => ({ jobId: x.job_id, jobNumber: x.number, status: x.status, itemName: x.item_name, uom: x.uom, batch: x.batch || null, quantity: q3(Number(x.quantity)), value: q2(Number(x.value)), location: x.location }));
    const jobs = new Set(data.map((d) => d.jobId));
    return { data, totals: { jobs: jobs.size, lots: data.length, value: q2(data.reduce((t, d) => t + d.value, 0)) } };
  }

  /**
   * ITC-04 (GST: goods sent to and received back from job workers): the challans of the days (what went: the job
   * worker's GSTIN, the challan, each item's HSN, its quantity and taxable value) and the inwards of the days (what came
   * back against which challan, and what was used up at the job worker)
   */
  async itc04(ctx: Ctx, q: ReportQuery) {
    const r = await this.range(ctx, q);
    const sent = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      select d.number, c.challan_date, s.name as job_worker, s.gstin, s.state, i.name as item_name, i.hsn_code, i.stock_uom as uom, l.description, l.quantity, l.value
      from job_work_challans c join documents d on d.id = c.id join suppliers s on s.id = c.supplier_id
      join job_work_challan_lines l on l.challan_id = c.id join items i on i.id = l.item_id
      where ${this.scope(q, 'c.plant_id')} and d.status <> 'cancelled' and c.challan_date >= ${r.from}::date and c.challan_date <= ${r.to}::date
      order by c.challan_date, d.number, l.line_no`)).rows;
    const received = (await ctx.tx.execute<Record<string, string | number | null>>(sql`
      select d.number, c.challan_date, s.name as job_worker, s.gstin, w.inward_date, w.supplier_doc_no, i.name as item_name, i.stock_uom as uom, (x->>'back')::numeric as back, (x->>'used')::numeric as used
      from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id join suppliers s on s.id = c.supplier_id
      cross join lateral jsonb_array_elements(w.lines) x
      join job_work_challan_lines l on l.challan_id = c.id and l.line_no = (x->>'lineNo')::int join items i on i.id = l.item_id
      where ${this.scope(q, 'c.plant_id')} and w.cancelled_at is null and w.inward_date >= ${r.from}::date and w.inward_date <= ${r.to}::date
      order by w.inward_date, d.number`)).rows;
    return {
      ...r,
      data: sent.map((x) => ({ challan: x.number, challanDate: x.challan_date, jobWorker: x.job_worker, gstin: x.gstin, state: x.state, item: x.description || x.item_name, hsn: x.hsn_code, uom: x.uom, quantity: q3(Number(x.quantity)), value: q2(Number(x.value)) })),
      received: received.map((x) => ({ challan: x.number, challanDate: x.challan_date, jobWorker: x.job_worker, gstin: x.gstin, inwardDate: x.inward_date, supplierDocNo: x.supplier_doc_no, item: x.item_name, uom: x.uom, back: q3(Number(x.back)), used: q3(Number(x.used)) })),
      totals: { challans: new Set(sent.map((x) => x.number)).size, value: q2(sent.reduce((t, x) => t + Number(x.value), 0)), inwards: received.length },
    };
  }
}
