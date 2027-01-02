import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { OperationTypesService } from '../masters/operation-types.service';
import { Span, unionSeconds, workedSeconds } from './domain/sheet-flow-rules';
import { WorkOrderService } from './work-order.service';

/** What a run took and made, for the reports: its times in seconds, its setup sheets, what came out, its wait before */
export interface RunFacts {
  woId: string; woNumber: string; seq: number; operation: string; process: string; sob: string | null; machine: string | null; operator: string | null; way: string; status: string;
  startedAt: Date; finishedAt: Date | null; makeReady: number; production: number; paused: number; /** Counted (or finished), then waiting for QC until it was done */ qcWait: number | null;
  /** From the end of the last one before it to its start */
  waited: number | null; setup: number; setupKept: number; input: number; inUnit: string; outUnit: string; good: number; sorting: number; scrap: number; waste: number;
  /** Of the setup sheets, the reusable waste used instead of good sheets; of the scrap, the part that is final scrap (owner 2027-01-01) */
  saved: number; scrapFinal: number;
}
export interface PauseFacts { reason: string; seconds: number; times: number }
export const BY = ['process', 'machine', 'operator'] as const;
export type By = (typeof BY)[number];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where the time and the sheets went (owner 2026-12-28: "so we have the idea where is the loop hole"): every process of a
 * job with its Make Ready and Production time, its pauses, the sheets its setups used, what came out as Sorting and
 * Scrap, and how long the job waited before it; and the same by process, machine or operator over a period
 */
@Injectable()
export class FloorReportService {
  constructor(private readonly workOrders: WorkOrderService, private readonly kinds: OperationTypesService) {}

  /** The runs asked, in the new flow (started and stopped in its parts), with their figures */
  private async runs(ctx: Ctx, where: SQL): Promise<{ runs: RunFacts[]; pauses: PauseFacts[] }> {
    const rows = (await ctx.tx.execute<{
      id: string; wo_id: string; wo_number: string; seq: number; operation: string; order_id: string | null; sob: string | null; machine: string | null; operator: string | null; way: string; status: string;
      started_at: Date; finished_at: Date | null; counted_at: Date | null; before_end: Date | null; in_unit: string; out_unit: string; setup: number; kept: number; input: string; good: number; sorting: number; scrap: number; waste: number; saved: number; scrap_final: number;
    }>(sql`
      select r.id, r.wo_id, d.number as wo_number, r.seq, o.operation, o.order_id,
        (select sd.number from job_sheet_rows jr join documents sd on sd.id = jr.sob_id where jr.sheet_id = w.job_sheet_id and jr.order_id = o.order_id order by jr.line_no limit 1) as sob,
        m.name as machine, p.name as operator, r.way, r.status, r.started_at, r.finished_at, o.in_unit, o.out_unit,
        (select max(b.finished_at) from work_order_runs b where b.wo_id = r.wo_id and b.seq = any(o.after) and b.status = 'done') as before_end,
        (select max(x.created_at) from work_order_outputs x where x.run_id = r.id and x.cancelled_at is null) as counted_at,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id), 0)::int as setup,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id and u.again), 0)::int as kept,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id and u.from_seq is not null), 0)::int as saved,
        (coalesce(x.final, 0) + q.final + s.final)::int as scrap_final,
        coalesce(x.input, 0) as input, (coalesce(x.good, 0) - q.scrap)::int as good, (coalesce(x.sorting, 0) - s.rejected - coalesce(x.bad, 0))::int as sorting, (coalesce(x.scrap, 0) + q.scrap + s.rejected)::int as scrap, (coalesce(x.waste, 0) + coalesce(x.bad, 0))::int as waste
      from work_order_runs r join documents d on d.id = r.wo_id join work_orders w on w.id = r.wo_id join work_order_operations o on o.wo_id = r.wo_id and o.seq = r.seq
      left join machines m on m.id = r.machine_id left join floor_people p on p.id = r.operator_id
      left join lateral (select sum(input_qty) as input, sum(good_qty) as good, sum(sorting_qty) as sorting, sum(scrap_qty) as scrap, sum(scrap_final_qty) as final, sum(waste_qty) as waste, sum(sorting_bad) as bad from work_order_outputs where run_id = r.id and cancelled_at is null) x on true
      -- What QC rejected of them is scrap (owner 2026-12-31)
      cross join lateral (select coalesce(sum(scrap_qty), 0) as scrap, coalesce(sum(scrap_final_qty), 0) as final from work_order_qc_decisions where run_id = r.id and cancelled_at is null) q
      cross join lateral (select coalesce(sum(sorting_rejected_qty), 0) as rejected, coalesce(sum(sorting_final_qty), 0) as final from work_order_inspections where run_id = r.id and cancelled_at is null) s
      where ${where} order by r.started_at, r.seq`)).rows;
    if (!rows.length) return { runs: [], pauses: [] };
    const ids = rows.map((r) => r.id);
    const phases = (await ctx.tx.execute<{ run_id: string; kind: string; started_at: Date; ended_at: Date | null }>(sql`select run_id, kind, started_at, ended_at from work_order_run_phases where run_id in ${ids}`)).rows;
    const pauses = (await ctx.tx.execute<{ run_id: string; reason: string; paused_at: Date; resumed_at: Date | null }>(sql`select p.run_id, r.label as reason, p.paused_at, p.resumed_at from work_order_run_pauses p join reasons r on r.id = p.reason_id where p.run_id in ${ids}`)).rows;
    const catalogue = await this.kinds.catalogue(ctx);
    const now = new Date();
    const between = (a: Date | string | null, b: Date | string | null) => (a && b ? Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000)) : null);
    const why = new Map<string, PauseFacts>();
    const runs = rows.map((r): RunFacts => {
      const off: Span[] = pauses.filter((p) => p.run_id === r.id).map((p) => ({ from: p.paused_at, to: p.resumed_at }));
      const of = (kind: string) => workedSeconds(phases.filter((p) => p.run_id === r.id && p.kind === kind).map((p) => ({ from: p.started_at, to: p.ended_at })), off, now);
      const makeReady = of('make_ready');
      const production = of('production');
      for (const p of pauses.filter((x) => x.run_id === r.id)) {
        const s = why.get(p.reason) ?? { reason: p.reason, seconds: 0, times: 0 };
        s.seconds += between(p.paused_at, p.resumed_at ?? r.finished_at ?? now) ?? 0;
        s.times += 1;
        why.set(p.reason, s);
      }
      return {
        woId: r.wo_id, woNumber: r.wo_number, seq: r.seq, operation: r.operation, process: catalogue.has(r.operation) ? catalogue.label(r.operation) : r.operation, sob: r.sob, machine: r.machine, operator: r.operator, way: r.way, status: r.status,
        startedAt: new Date(r.started_at), finishedAt: r.finished_at ? new Date(r.finished_at) : null, makeReady: makeReady.worked, production: production.worked, paused: makeReady.paused + production.paused,
        qcWait: r.status === 'done' ? between(r.counted_at, r.finished_at) : null, waited: between(r.before_end, r.started_at),
        setup: r.setup, setupKept: r.kept, input: Number(r.input), inUnit: r.in_unit, outUnit: r.out_unit, good: r.good, sorting: r.sorting, scrap: r.scrap, waste: r.waste, saved: r.saved, scrapFinal: r.scrap_final,
      };
    });
    return { runs, pauses: [...why.values()].sort((a, b) => b.seconds - a.seconds) };
  }

  /** One work order: every process it ran, in order, with the whole job's totals and why it stood */
  async job(ctx: Ctx, woId: string) {
    const wo = await this.workOrders.get(ctx, woId);
    const { runs, pauses } = await this.runs(ctx, sql`r.wo_id = ${woId} and (r.phase is not null or r.way = 'job_work')`);
    const sum = (k: 'makeReady' | 'production' | 'paused' | 'waited' | 'setup') => runs.reduce((t, r) => t + (r[k] ?? 0), 0);
    const last = runs.map((r) => r.finishedAt?.getTime() ?? Date.now()).sort((a, b) => b - a)[0];
    return {
      woId, woNumber: wo.number, productName: wo.productName, clientName: wo.clientName, orders: wo.orders, rows: runs.sort((a, b) => a.seq - b.seq), pauses,
      totals: { makeReady: sum('makeReady'), production: sum('production'), paused: sum('paused'), waited: sum('waited'), setup: sum('setup'), whole: runs.length ? Math.round((last - Math.min(...runs.map((r) => r.startedAt.getTime()))) / 1000) : 0 },
    };
  }

  /**
   * How well each machine was used (owner 2027-01-01; OEE): of the shifts it worked in, the part it ran (Availability); of
   * what its speed in the Machines master gives in that time, what it made (Performance); of what came out, the good
   * (Quality); the three together. A machine with no speed has no Performance. Runs started in the period, in house
   */
  async machines(ctx: Ctx, query: { from?: string | null; to?: string | null; operation?: string | null }) {
    for (const d of [query.from, query.to]) if (d && (!DAY.test(d) || Number.isNaN(Date.parse(d)))) throw new DomainError('A day is written YYYY-MM-DD', 422);
    if (query.from && query.to && query.from > query.to) throw new DomainError('The first day is after the last', 422);
    const local = sql`(r.started_at at time zone c.time_zone)::date`;
    const rows = (await ctx.tx.execute<{ run_id: string; machine_id: string; machine: string; speed: number | null; plant_id: string; zone: string; input: string; good: number; out: number }>(sql`
      select r.id as run_id, m.id as machine_id, m.name as machine, m.speed_per_hour as speed, w.plant_id, c.time_zone as zone, coalesce(x.input, 0) as input,
        greatest(0, coalesce(x.good, 0) - q.scrap)::int as good, coalesce(x.out, 0)::int as out
      from work_order_runs r join work_orders w on w.id = r.wo_id join companies c on c.id = w.company_id join machines m on m.id = r.machine_id join work_order_operations o on o.wo_id = r.wo_id and o.seq = r.seq
      left join lateral (select sum(input_qty) as input, sum(good_qty) as good, sum(good_qty + sorting_qty + scrap_qty + waste_qty) as out from work_order_outputs where run_id = r.id and cancelled_at is null and job_work_id is null) x on true
      cross join lateral (select coalesce(sum(scrap_qty), 0) as scrap from work_order_qc_decisions where run_id = r.id and cancelled_at is null) q
      where r.phase is not null and r.way <> 'job_work' and ${inPlants(ctx, sql`w.plant_id`)} ${query.from ? sql`and ${local} >= ${query.from}::date` : sql``} ${query.to ? sql`and ${local} <= ${query.to}::date` : sql``} ${query.operation ? sql`and o.operation = ${query.operation}` : sql``}`)).rows;
    if (!rows.length) return { rows: [] };
    const ids = rows.map((r) => r.run_id);
    const phases = (await ctx.tx.execute<{ run_id: string; kind: string; started_at: Date; ended_at: Date | null }>(sql`select run_id, kind, started_at, ended_at from work_order_run_phases where run_id in ${ids}`)).rows;
    const pauses = (await ctx.tx.execute<{ run_id: string; paused_at: Date; resumed_at: Date | null }>(sql`select run_id, paused_at, resumed_at from work_order_run_pauses where run_id in ${ids}`)).rows;
    // The shifts of the days it ran: a shift it worked any part of is time it was there for
    const windows = (await ctx.tx.execute<{ run_id: string; s: Date; e: Date }>(sql`
      select distinct p.run_id, v.s, v.e from work_order_run_phases p join work_order_runs r on r.id = p.run_id join work_orders w on w.id = r.wo_id join companies c on c.id = w.company_id join shifts h on h.plant_id = w.plant_id and h.status = 1
      cross join lateral generate_series((p.started_at at time zone c.time_zone)::date - 1, (coalesce(p.ended_at, now()) at time zone c.time_zone)::date, interval '1 day') d
      cross join lateral (select (d::date + h.starts_at::time) at time zone c.time_zone as s, (d::date + h.ends_at::time + case when h.ends_at::time <= h.starts_at::time then interval '1 day' else interval '0' end) at time zone c.time_zone as e) v
      where p.run_id in ${ids} and v.s < coalesce(p.ended_at, now()) and v.e > p.started_at`)).rows;
    const now = new Date();
    const pct = (n: number | null) => (n === null ? null : Math.round(n * 1000) / 10);
    const by = new Map<string, typeof rows>();
    for (const r of rows) by.set(r.machine_id, [...(by.get(r.machine_id) ?? []), r]);
    return {
      rows: [...by.values()].map((of) => {
        const mine = new Set(of.map((r) => r.run_id));
        const worked = (kind: string) => of.reduce((t, r) => t + workedSeconds(phases.filter((p) => p.run_id === r.run_id && p.kind === kind).map((p) => ({ from: p.started_at, to: p.ended_at })),
          pauses.filter((p) => p.run_id === r.run_id).map((p) => ({ from: p.paused_at, to: p.resumed_at })), now).worked, 0);
        const makeReady = worked('make_ready');
        const production = worked('production');
        const spans: [number, number][] = [...windows.filter((w) => mine.has(w.run_id)).map((w): [number, number] => [new Date(w.s).getTime(), Math.min(now.getTime(), new Date(w.e).getTime())]),
          // Worked outside any shift (overtime): that time counts too
          ...phases.filter((p) => mine.has(p.run_id)).map((p): [number, number] => [new Date(p.started_at).getTime(), new Date(p.ended_at ?? now).getTime()])];
        const planned = Math.max(unionSeconds(spans), makeReady + production);
        const input = of.reduce((t, r) => t + Number(r.input), 0);
        const out = of.reduce((t, r) => t + r.out, 0);
        const good = of.reduce((t, r) => t + r.good, 0);
        const speed = of[0].speed;
        const availability = planned > 0 ? production / planned : null;
        const performance = speed && production > 0 ? input / ((production / 3600) * speed) : null;
        const quality = out > 0 ? good / out : null;
        return {
          id: of[0].machine_id, machine: of[0].machine, runs: of.length, planned, makeReady, production, stood: Math.max(0, planned - makeReady - production), input, good, out, speed,
          availability: pct(availability), performance: pct(performance), quality: pct(quality),
          // Faster than the machine's speed in the master counts as its full speed
          oee: availability !== null && performance !== null && quality !== null ? pct(availability * Math.min(1, performance) * quality) : null,
        };
      }).sort((a, b) => a.machine.localeCompare(b.machine)),
    };
  }

  /**
   * Every run started in a period, by process, machine or operator: how many, the Make Ready and Production time (and a
   * run's average), what was paused, the setup sheets, and the share of what came out as Sorting, Scrap and Waste
   */
  async compare(ctx: Ctx, query: { by?: string | null; from?: string | null; to?: string | null; operation?: string | null }) {
    const by = BY.find((b) => b === query.by) ?? 'process';
    for (const d of [query.from, query.to]) if (d && (!DAY.test(d) || Number.isNaN(Date.parse(d)))) throw new DomainError('A day is written YYYY-MM-DD', 422);
    if (query.from && query.to && query.from > query.to) throw new DomainError('The first day is after the last', 422);
    const local = sql`(r.started_at at time zone (select c.time_zone from companies c where c.id = w.company_id))::date`;
    const { runs, pauses } = await this.runs(ctx, sql.join([
      sql`r.phase is not null`, inPlants(ctx, sql`w.plant_id`), ...(query.from ? [sql`${local} >= ${query.from}::date`] : []), ...(query.to ? [sql`${local} <= ${query.to}::date`] : []), ...(query.operation ? [sql`o.operation = ${query.operation}`] : []),
    ], sql` and `));
    const groups = new Map<string, RunFacts[]>();
    for (const r of runs) {
      // A machine or an operator is compared on the same process
      const key = by === 'process' ? r.process : `${(by === 'machine' ? r.machine : r.operator) ?? 'By hand'}|${r.process}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const pct = (n: number, of: number) => (of > 0 ? Math.round((n * 1000) / of) / 10 : 0);
    const rows = [...groups.entries()].map(([key, of]) => {
      const sum = (k: 'makeReady' | 'production' | 'paused' | 'waited' | 'setup' | 'good' | 'sorting' | 'scrap' | 'waste' | 'saved' | 'scrapFinal') => of.reduce((t, r) => t + (r[k] ?? 0), 0);
      const out = sum('good') + sum('sorting') + sum('scrap') + sum('waste');
      const first = of[0];
      return {
        id: key, name: by === 'process' ? first.process : (by === 'machine' ? first.machine : first.operator) ?? 'By hand', process: first.process, runs: of.length,
        makeReady: sum('makeReady'), production: sum('production'), paused: sum('paused'), waited: sum('waited'), makeReadyEach: Math.round(sum('makeReady') / of.length), waitedEach: Math.round(sum('waited') / of.length),
        setup: sum('setup'), setupEach: Math.round(sum('setup') / of.length), good: sum('good'), sorting: sum('sorting'), scrap: sum('scrap'), waste: sum('waste'), outUnit: first.outUnit,
        saved: sum('saved'), reusable: sum('scrap') - sum('scrapFinal'), scrapFinal: sum('scrapFinal'),
        reusablePct: pct(sum('scrap') - sum('scrapFinal'), out), scrapFinalPct: pct(sum('scrapFinal'), out),
        sortingPct: pct(sum('sorting'), out), scrapPct: pct(sum('scrap'), out), wastePct: pct(sum('waste'), out),
        // Made an hour of Production, to see who and what is slow
        perHour: sum('production') > 0 ? Math.round((out * 3600) / sum('production')) : null,
      };
    }).sort((a, b) => a.process.localeCompare(b.process) || b.makeReadyEach - a.makeReadyEach || a.name.localeCompare(b.name));
    // Where the sheets went, over every run on sheets: thrown in a setting, lost while running, saved by reusable waste, kept for the next setting
    const sheets = runs.filter((r) => r.inUnit !== 'pcs');
    const all = (f: (r: RunFacts) => number) => sheets.reduce((t, r) => t + f(r), 0);
    const totals = {
      makeReadyWaste: all((r) => r.setup - r.setupKept - r.saved), runningWaste: all((r) => (r.outUnit === 'pcs' ? 0 : r.scrapFinal + r.waste)),
      saved: all((r) => r.saved), reusable: all((r) => (r.outUnit === 'pcs' ? 0 : r.scrap - r.scrapFinal)),
    };
    return { by, rows, pauses, totals, runs: runs.length };
  }
}
