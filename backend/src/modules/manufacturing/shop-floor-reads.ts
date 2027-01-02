import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import type { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { documents, floorPeople, jobWorkOrders, machines, operatorReports, reasons, shifts, workOrderOutputs, workOrderRunPauses, workOrderRuns } from '../../db/schema';
import type { RunPhase } from '../../db/schema';
import { makesPieces, Sheets, splitByUps } from './domain/sheet-flow-rules';
import { PHASE_WORDS, RUN_WORDS, RunStatus } from './domain/shop-floor-rules';

/** One operation's run as the pages read it: who, where, its figures so far and its open pause */
export interface RunSummary {
  id: string; woId: string; seq: number; status: RunStatus; word: string;
  machineId: string | null; machineName: string | null; operatorId: string | null; operatorName: string | null;
  /** The helpers working with the operator */
  helpers: { id: string; name: string }[];
  /** in_house, or job_work (at a job worker: no operator) */
  way: string; shiftId: string | null; shiftName: string | null;
  wayReason: string | null; startedAt: Date; finishedAt: Date | null;
  good: number; waste: number; input: number; entries: number;
  pause: { reasonLabel: string; note: string | null; since: Date } | null;
  shortReasonLabel: string | null; shortNote: string | null;
  /** Stopped at once from the operator's phone: what was made since is still to be counted */
  countDue: boolean;
  /** The operator pressed Finish (phone): it is done once QC has accounted for its output */
  operatorDoneAt: Date | null;
  /** Make Ready, Production … (owner 2026-12-28); null: a run from before, or at a job worker */
  phase: RunPhase | null; toolsOkAt: Date | null;
  sorting: number; scrap: number;
  /** Scrap stays with the process that made it (owner 2026-12-31); false: a run from before, which took it with its input */
  scrapApart: boolean;
}

/** What an operation reads once its operator finished it on the phone and QC still checks its output */
export const WITH_QC = 'With QC';

/** What an operation reads while its first sheet is rejected and the supervisor has not acted (owner 2026-12-27) */
export const REJECTED = 'Rejected';

/** An operation as its QC figures are asked: its run, its good count, and what comes after it */
export interface QcOp { seq: number; operation: string; runId: string | null; good: number; /** Something comes after it */ next: boolean; /** The step that makes pieces comes after it */ piecesNext: boolean; /** The one after it ran before 2026-12-31: it took the scrap with its input */ scrapGoes: boolean }
export const qcOpsOf = (woId: string, ops: { seq: number; operation: string; after: number[]; inUnit: string; outUnit: string }[], runs: Map<string, RunSummary>): QcOp[] => ops.map((o) => {
  const next = ops.filter((x) => x.after.includes(o.seq));
  const run = runs.get(runKey(woId, o.seq));
  return { seq: o.seq, operation: o.operation, runId: run?.id ?? null, good: run?.good ?? 0, next: next.length > 0, piecesNext: next.some(makesPieces), scrapGoes: next.some((x) => runs.get(runKey(woId, x.seq))?.scrapApart === false) };
});

/** What an operation gives on, as Good, Sorting and Scrap, and to each sales order once they go by themselves */
export interface GivesOn { forward: number; goes: Sheets; byOrder: Map<string, { good: number; sorting: number; passed: number; waiting: number }> | null }
/**
 * What an operation gave on to one of a sales order: its own pieces as Blanking counted them; pieces counted together
 * (back from a job worker) by UPS. To one of the whole sheet: all of it
 */
export const forwardTo = (gives: GivesOn | undefined, from: { orderId: string | null }, orderId: string | null, orders: { orderId: string; ups: number }[]): number => {
  if (!gives) return 0;
  if (!orderId || from.orderId || orders.length < 2) return gives.forward;
  const of = (id: string) => { const b = gives.byOrder?.get(id); return b ? b.good + b.passed : 0; };
  const together = Math.max(0, Math.floor(gives.forward) - orders.reduce((t, o) => t + of(o.orderId), 0));
  return of(orderId) + (together > 0 ? splitByUps(orders, orders.map(() => 0), together)[orders.findIndex((o) => o.orderId === orderId)] ?? 0 : 0);
};

/** An operation whose job work orders are all closed: to finish */
export const BACK_FROM_OUT = 'Back from the job worker';
export const runKey = (woId: string, seq: number) => `${woId}|${seq}`;

/**
 * The operations held by a rejected first sheet (told from the operator's phone, or rejected by QC after it): why, by
 * runKey. The operator can't go on until the supervisor lets them check again, or a first sheet passes in the office
 */
export const rejectedSheetsOf = async (ctx: Ctx, woIds: string[]): Promise<Map<string, string>> => {
  if (!woIds.length) return new Map();
  const rows = await ctx.tx.select({ woId: operatorReports.woId, seq: operatorReports.seq, note: operatorReports.note }).from(operatorReports)
    .where(and(inArray(operatorReports.woId, woIds), eq(operatorReports.kind, 'first_sheet'), eq(operatorReports.result, 'rejected'), eq(operatorReports.status, 'open')));
  return new Map(rows.map((r) => [runKey(r.woId, r.seq), r.note ?? 'First sheet not OK']));
};

/** The runs of these work orders (key: work order | operation), with their live entries added up */
export const runsOf = async (ctx: Ctx, woIds: string[]): Promise<Map<string, RunSummary>> => {
  const out = new Map<string, RunSummary>();
  if (!woIds.length) return out;
  const rows = await ctx.tx.select({
    id: workOrderRuns.id, woId: workOrderRuns.woId, seq: workOrderRuns.seq, status: workOrderRuns.status, way: workOrderRuns.way, machineId: workOrderRuns.machineId, machineName: machines.name,
    operatorId: workOrderRuns.operatorId, operatorName: floorPeople.name, helperIds: workOrderRuns.helperIds, shiftId: workOrderRuns.shiftId, shiftName: shifts.name, wayReason: workOrderRuns.wayReason,
    startedAt: workOrderRuns.startedAt, finishedAt: workOrderRuns.finishedAt, shortNote: workOrderRuns.shortNote, countDue: workOrderRuns.countDue, operatorDoneAt: workOrderRuns.operatorDoneAt, phase: workOrderRuns.phase, toolsOkAt: workOrderRuns.toolsOkAt, scrapApart: workOrderRuns.scrapApart,
    shortReasonLabel: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderRuns.shortReasonId)})`,
  }).from(workOrderRuns).leftJoin(floorPeople, eq(floorPeople.id, workOrderRuns.operatorId)).leftJoin(machines, eq(machines.id, workOrderRuns.machineId)).leftJoin(shifts, eq(shifts.id, workOrderRuns.shiftId))
    .where(inArray(workOrderRuns.woId, woIds)).orderBy(asc(workOrderRuns.seq));
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const helperIds = [...new Set(rows.flatMap((r) => r.helperIds))];
  const helperNames = helperIds.length ? await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(inArray(floorPeople.id, helperIds)) : [];
  const sums = await ctx.tx.select({
    runId: workOrderOutputs.runId, good: sql<number>`coalesce(sum(${workOrderOutputs.goodQty}), 0)::int`, waste: sql<number>`coalesce(sum(${workOrderOutputs.wasteQty}), 0)::int`,
    sorting: sql<number>`coalesce(sum(${workOrderOutputs.sortingQty}), 0)::int`, scrap: sql<number>`coalesce(sum(${workOrderOutputs.scrapQty}), 0)::int`,
    input: sql<string>`coalesce(sum(${workOrderOutputs.inputQty}), 0)`, entries: sql<number>`count(*)::int`,
  }).from(workOrderOutputs).where(and(inArray(workOrderOutputs.runId, ids), isNull(workOrderOutputs.cancelledAt))).groupBy(workOrderOutputs.runId);
  const pauses = await ctx.tx.select({ runId: workOrderRunPauses.runId, reasonLabel: reasons.label, note: workOrderRunPauses.note, since: workOrderRunPauses.pausedAt })
    .from(workOrderRunPauses).innerJoin(reasons, eq(reasons.id, workOrderRunPauses.reasonId)).where(and(inArray(workOrderRunPauses.runId, ids), isNull(workOrderRunPauses.resumedAt)));
  // Every job work order of it closed: nothing of it is outside any more, it is only to finish
  const outs = rows.filter((r) => r.way === 'job_work' && r.status !== 'done').map((r) => r.woId);
  const back = new Set(outs.length ? (await ctx.tx.select({ woId: jobWorkOrders.woId, seq: jobWorkOrders.seq }).from(jobWorkOrders).innerJoin(documents, eq(documents.id, jobWorkOrders.id)).where(inArray(jobWorkOrders.woId, [...new Set(outs)]))
    .groupBy(jobWorkOrders.woId, jobWorkOrders.seq).having(sql`bool_or(${documents.status} = 'closed') and not bool_or(${documents.status} in ('draft', 'sent'))`)).map((x) => runKey(x.woId, x.seq)) : []);
  for (const r of rows) {
    const s = sums.find((x) => x.runId === r.id);
    const p = pauses.find((x) => x.runId === r.id);
    const status = r.status as RunStatus;
    out.set(runKey(r.woId, r.seq), {
      ...r, status, word: r.way === 'job_work' && status !== 'done' ? (back.has(runKey(r.woId, r.seq)) ? BACK_FROM_OUT : 'At the job worker') : r.operatorDoneAt && status !== 'done' ? WITH_QC : status === 'paused' && p ? `Paused: ${p.reasonLabel}`  : status === 'running' && r.phase ? PHASE_WORDS[r.phase] : RUN_WORDS[status],
      good: s?.good ?? 0, sorting: s?.sorting ?? 0, scrap: s?.scrap ?? 0, waste: s?.waste ?? 0, input: roundTo(Number(s?.input ?? 0), 3), entries: s?.entries ?? 0,
      pause: p ? { reasonLabel: p.reasonLabel, note: p.note, since: p.since } : null,
      helpers: r.helperIds.map((id) => ({ id, name: helperNames.find((h) => h.id === id)?.name ?? '' })),
    });
  }
  return out;
};

/** What each operation of a work order has at job workers now (key: seq): sent on its job work orders, less what came back */
export const outsideOf = async (ctx: Ctx, woId: string): Promise<Map<number, number>> => {
  const res = await ctx.tx.execute<{ seq: number; outside: string }>(sql`
    select j.seq, sum(greatest(0, j.quantity - coalesce((select sum(o.input_qty) from work_order_outputs o where o.job_work_id = j.id and o.cancelled_at is null), 0))) as outside
    from job_work_orders j join documents d on d.id = j.id where j.wo_id = ${woId} and d.status = 'sent' group by j.seq`);
  return new Map(res.rows.map((r) => [Number(r.seq), roundTo(Number(r.outside), 3)]));
};

/** The job work orders of an operation not closed or cancelled: drafts and those at the job worker */
export const openJobWorkOf = async (ctx: Ctx, woId: string, seq: number): Promise<{ id: string; number: string | null; status: string }[]> =>
  (await ctx.tx.execute<{ id: string; number: string | null; status: string }>(sql`select j.id, d.number, d.status from job_work_orders j join documents d on d.id = j.id
    where j.wo_id = ${woId} and j.seq = ${seq} and d.status in ('draft', 'sent') order by d.created_at`)).rows;

/** A machine's breakdown not released yet (open, under repair or tested): it blocks the machine; null: none */
export const machineDownOf = async (ctx: Ctx, machineId: string | null): Promise<{ id: string; number: string | null; status: string } | null> => {
  if (!machineId) return null;
  const [r] = (await ctx.tx.execute<{ id: string; number: string | null; status: string }>(sql`select m.id, d.number, d.status from machine_downtimes m join documents d on d.id = m.id
    where m.machine_id = ${machineId} and d.status in ('open', 'under_repair', 'tested') order by m.started_at desc limit 1`)).rows;
  return r ?? null;
};

/** A work order's MR line as the floor changed it (step 12): extra approved above the plan, lost at a handover, disputed now */
export interface LineAdjustment { extra: number; lost: number; disputed: number }

/**
 * Per MR line of a work order: what approved extras added to it (the plan is its quantity less them), what resolved
 * handovers wrote off as lost, and what an open handover difference keeps from use until it is resolved (PDF page 29)
 */
export const lineAdjustmentsOf = async (ctx: Ctx, woId: string): Promise<Map<string, LineAdjustment>> => {
  const out = new Map<string, LineAdjustment>();
  const at = (id: string) => out.get(id) ?? (out.set(id, { extra: 0, lost: 0, disputed: 0 }).get(id) as LineAdjustment);
  const extras = await ctx.tx.execute<{ mr_line_id: string; q: string }>(sql`
    select mr_line_id, sum(approved_qty) as q from work_order_extras where wo_id = ${woId} and status = 'approved' group by mr_line_id`);
  for (const r of extras.rows) at(r.mr_line_id).extra = roundTo(Number(r.q), 3);
  const handovers = await ctx.tx.execute<{ status: string; resolution: string | null; counts: { mrLineId: string; system: number; counted: number }[] }>(sql`
    select status, resolution, counts from work_order_handovers where wo_id = ${woId} and (status = 'open' or resolution = 'lost')`);
  for (const h of handovers.rows) {
    for (const c of h.counts ?? []) {
      const short = roundTo(Math.max(0, Number(c.system) - Number(c.counted)), 3);
      if (short <= 0) continue;
      const a = at(c.mrLineId);
      if (h.status === 'open') a.disputed = roundTo(a.disputed + short, 3);
      else a.lost = roundTo(a.lost + short, 3);
    }
  }
  return out;
};

/** An operation's extra material asks (step 12), the newest first, with who asked and decided and the slip made */
export const extrasOf = async (ctx: Ctx, woId: string, seq: number) =>
  (await ctx.tx.execute<{
    id: string; mr_line_id: string; item_name: string; quantity: string; uom: string; reason: string; entry_no: number | null; status: string; asked_at: Date; asked_by_name: string | null;
    approved_qty: string | null; decided_at: Date | null; decided_by_name: string | null; decision_note: string | null; issue_id: string | null; issue_number: string | null; issue_status: string | null;
  }>(sql`
    select e.id, e.mr_line_id, i.name as item_name, e.quantity, e.uom, e.reason, e.entry_no, e.status, e.asked_at, ua.name as asked_by_name,
      e.approved_qty, e.decided_at, ud.name as decided_by_name, e.decision_note, e.issue_id, d.number as issue_number, d.status as issue_status
    from work_order_extras e join items i on i.id = e.item_id
    left join users ua on ua.id = e.asked_by left join users ud on ud.id = e.decided_by left join documents d on d.id = e.issue_id
    where e.wo_id = ${woId} and e.seq = ${seq} order by e.asked_at desc`)).rows.map((r) => ({
    id: r.id, mrLineId: r.mr_line_id, itemName: r.item_name, quantity: roundTo(Number(r.quantity), 3), uom: r.uom, reason: r.reason, entryNo: r.entry_no, status: r.status,
    askedAt: r.asked_at, askedBy: r.asked_by_name, approvedQty: r.approved_qty === null ? null : roundTo(Number(r.approved_qty), 3), decidedAt: r.decided_at, decidedBy: r.decided_by_name,
    decisionNote: r.decision_note, issue: r.issue_id ? { id: r.issue_id, number: r.issue_number, status: r.issue_status } : null,
  }));

export interface HandoverCount { mrLineId: string; itemId: string; itemName: string; uom: string; system: number; counted: number }

/** An operation's shift handovers (step 12), the newest first: who to whom, the counts and how a difference was settled */
export const handoversOf = async (ctx: Ctx, woId: string, seq: number) =>
  (await ctx.tx.execute<{
    id: string; status: string; resolution: string | null; resolve_note: string | null; resolved_at: Date | null; resolved_by_name: string | null; meter_reading: string | null; note: string | null;
    counts: HandoverCount[]; created_at: Date; from_name: string | null; to_name: string; from_shift: string | null; to_shift: string | null; material_doc_id: string | null;
  }>(sql`
    select h.id, h.status, h.resolution, h.resolve_note, h.resolved_at, ur.name as resolved_by_name, h.meter_reading, h.note, h.counts, h.created_at,
      pf.name as from_name, pt.name as to_name, sf.name as from_shift, st.name as to_shift, h.material_doc_id
    from work_order_handovers h join floor_people pt on pt.id = h.to_operator_id left join floor_people pf on pf.id = h.from_operator_id
    left join shifts sf on sf.id = h.from_shift_id left join shifts st on st.id = h.to_shift_id left join users ur on ur.id = h.resolved_by
    where h.wo_id = ${woId} and h.seq = ${seq} order by h.created_at desc`)).rows.map((r) => ({
    id: r.id, status: r.status, resolution: r.resolution, resolveNote: r.resolve_note, resolvedAt: r.resolved_at, resolvedBy: r.resolved_by_name, meterReading: r.meter_reading, note: r.note,
    counts: (r.counts ?? []).map((c) => ({ ...c, difference: roundTo(Number(c.counted) - Number(c.system), 3) })), at: r.created_at,
    from: r.from_name, to: r.to_name, fromShift: r.from_shift, toShift: r.to_shift, materialDocId: r.material_doc_id,
  }));
