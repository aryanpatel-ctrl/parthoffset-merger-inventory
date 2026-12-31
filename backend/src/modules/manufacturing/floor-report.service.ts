import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { Span, workedSeconds } from './domain/sheet-flow-rules';
import { WorkOrderService } from './work-order.service';

/** What a run took and made, for the reports: its times in seconds, its setup sheets, what came out, its wait before */
export interface RunFacts {
  woId: string; woNumber: string; seq: number; operation: string; process: string; sob: string | null; machine: string | null; operator: string | null; way: string; status: string;
  startedAt: Date; finishedAt: Date | null; makeReady: number; production: number; paused: number; /** Counted (or finished), then waiting for QC until it was done */ qcWait: number | null;
  /** From the end of the last one before it to its start */
  waited: number | null; setup: number; setupKept: number; input: number; inUnit: string; outUnit: string; good: number; sorting: number; scrap: number; waste: number;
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
      started_at: Date; finished_at: Date | null; counted_at: Date | null; before_end: Date | null; in_unit: string; out_unit: string; setup: number; kept: number; input: string; good: number; sorting: number; scrap: number; waste: number;
    }>(sql`
      select r.id, r.wo_id, d.number as wo_number, r.seq, o.operation, o.order_id,
        (select sd.number from job_sheet_rows jr join documents sd on sd.id = jr.sob_id where jr.sheet_id = w.job_sheet_id and jr.order_id = o.order_id order by jr.line_no limit 1) as sob,
        m.name as machine, p.name as operator, r.way, r.status, r.started_at, r.finished_at, o.in_unit, o.out_unit,
        (select max(b.finished_at) from work_order_runs b where b.wo_id = r.wo_id and b.seq = any(o.after) and b.status = 'done') as before_end,
        (select max(x.created_at) from work_order_outputs x where x.run_id = r.id and x.cancelled_at is null) as counted_at,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id), 0)::int as setup,
        coalesce((select sum(u.quantity) from work_order_make_ready_uses u where u.run_id = r.id and u.again), 0)::int as kept,
        coalesce(x.input, 0) as input, (coalesce(x.good, 0) - q.scrap)::int as good, (coalesce(x.sorting, 0) - s.rejected)::int as sorting, (coalesce(x.scrap, 0) + q.scrap + s.rejected)::int as scrap, coalesce(x.waste, 0)::int as waste
      from work_order_runs r join documents d on d.id = r.wo_id join work_orders w on w.id = r.wo_id join work_order_operations o on o.wo_id = r.wo_id and o.seq = r.seq
      left join machines m on m.id = r.machine_id left join floor_people p on p.id = r.operator_id
      left join lateral (select sum(input_qty) as input, sum(good_qty) as good, sum(sorting_qty) as sorting, sum(scrap_qty) as scrap, sum(waste_qty) as waste from work_order_outputs where run_id = r.id and cancelled_at is null) x on true
      -- What QC rejected of them is scrap (owner 2026-12-31)
      cross join lateral (select coalesce(sum(scrap_qty), 0) as scrap from work_order_qc_decisions where run_id = r.id and cancelled_at is null) q
      cross join lateral (select coalesce(sum(sorting_rejected_qty), 0) as rejected from work_order_inspections where run_id = r.id and cancelled_at is null) s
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
        setup: r.setup, setupKept: r.kept, input: Number(r.input), inUnit: r.in_unit, outUnit: r.out_unit, good: r.good, sorting: r.sorting, scrap: r.scrap, waste: r.waste,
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
   * Every run started in a period, by process, machine or operator: how many, the Make Ready and Production time (and a
   * run's average), what was paused, the setup sheets, and the share of what came out as Sorting, Scrap and Waste
   */
  async compare(ctx: Ctx, query: { by?: string | null; from?: string | null; to?: string | null; operation?: string | null }) {
    const by = BY.find((b) => b === query.by) ?? 'process';
    for (const d of [query.from, query.to]) if (d && (!DAY.test(d) || Number.isNaN(Date.parse(d)))) throw new DomainError('A day is written YYYY-MM-DD', 422);
    if (query.from && query.to && query.from > query.to) throw new DomainError('The first day is after the last', 422);
    const local = sql`(r.started_at at time zone (select c.time_zone from companies c where c.id = w.company_id))::date`;
    const { runs, pauses } = await this.runs(ctx, sql.join([
      sql`r.phase is not null`, ...(query.from ? [sql`${local} >= ${query.from}::date`] : []), ...(query.to ? [sql`${local} <= ${query.to}::date`] : []), ...(query.operation ? [sql`o.operation = ${query.operation}`] : []),
    ], sql` and `));
    const groups = new Map<string, RunFacts[]>();
    for (const r of runs) {
      // A machine or an operator is compared on the same process
      const key = by === 'process' ? r.process : `${(by === 'machine' ? r.machine : r.operator) ?? 'By hand'}|${r.process}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const pct = (n: number, of: number) => (of > 0 ? Math.round((n * 1000) / of) / 10 : 0);
    const rows = [...groups.entries()].map(([key, of]) => {
      const sum = (k: 'makeReady' | 'production' | 'paused' | 'waited' | 'setup' | 'good' | 'sorting' | 'scrap' | 'waste') => of.reduce((t, r) => t + (r[k] ?? 0), 0);
      const out = sum('good') + sum('sorting') + sum('scrap') + sum('waste');
      const first = of[0];
      return {
        id: key, name: by === 'process' ? first.process : (by === 'machine' ? first.machine : first.operator) ?? 'By hand', process: first.process, runs: of.length,
        makeReady: sum('makeReady'), production: sum('production'), paused: sum('paused'), waited: sum('waited'), makeReadyEach: Math.round(sum('makeReady') / of.length), waitedEach: Math.round(sum('waited') / of.length),
        setup: sum('setup'), setupEach: Math.round(sum('setup') / of.length), good: sum('good'), sorting: sum('sorting'), scrap: sum('scrap'), waste: sum('waste'), outUnit: first.outUnit,
        sortingPct: pct(sum('sorting'), out), scrapPct: pct(sum('scrap'), out), wastePct: pct(sum('waste'), out),
        // Made an hour of Production, to see who and what is slow
        perHour: sum('production') > 0 ? Math.round((out * 3600) / sum('production')) : null,
      };
    }).sort((a, b) => a.process.localeCompare(b.process) || b.makeReadyEach - a.makeReadyEach || a.name.localeCompare(b.name));
    return { by, rows, pauses, runs: runs.length };
  }
}
