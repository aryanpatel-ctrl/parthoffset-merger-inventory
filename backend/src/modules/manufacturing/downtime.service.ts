import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { documents, jobWorkOrders, machineDowntimes, machines, reasons, workOrderRunPauses, workOrderRuns } from '../../db/schema';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { BLOCKS_MACHINE, DOWNTIME_BACK, DOWNTIME_NEXT, DOWNTIME_STATUSES, DOWNTIME_WORDS, DowntimeStatus, JOB_WORK_WHILE, minutesBetween } from './domain/job-work-rules';
import { DOWNTIME, WORK_ORDER } from './manufacturing-types';
import { machineDownOf, runKey } from './shop-floor-reads';
import { ShopFloorService } from './shop-floor.service';

export interface DowntimeInput { machineId?: string | null; woId?: string | null; seq?: unknown; reason?: unknown; fault?: unknown }

const textOf = (v: unknown, what: string, max = 500): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};

/**
 * Machine breakdowns (manufacturing step 11; the 40-page PDF pages 14, 35). A downtime entry MDT-YYYY-#### on an in-house
 * machine, with its reason (Master › Reasons › Downtime) and fault: the operation running on it is paused with that
 * reason, its good output and what waits for QC kept as at the stop. Open > Under repair > Tested > Released > Closed,
 * one button each (Tested says how it was tested); a wrong entry is cancelled while open. Until it is released the
 * machine takes no new card on the Shop Floor and nothing starts or resumes on it. While open or under repair the
 * operation's remaining input may go to job work (made from here). Released: the operation's first sheet is asked
 * again when its process asks one; the operator resumes it
 */
@Injectable()
export class DowntimeService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly floor: ShopFloorService,
  ) {}

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(machineDowntimes).where(eq(machineDowntimes.id, id)).for('update').limit(1);
    if (!r) throw new DomainError('Breakdown entry not found', 404);
    return r;
  }

  /**
   * A machine down (PDF page 14 step 01): an in-house machine with no breakdown open; the operation running or paused on
   * it (or the one named) is linked, paused with the reason, its figures kept
   */
  async create(ctx: Ctx, input: DowntimeInput) {
    if (!input.machineId) throw new DomainError('Which machine is down?', 422);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`run-machine:${input.machineId}`}))`);
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, outside: machines.outside, plantId: machines.plantId, status: machines.status }).from(machines).where(eq(machines.id, input.machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    if (m.outside) throw new DomainError(`${m.name} is a job worker: its delays are followed on its job work orders`, 422);
    if (m.status !== 1) throw new DomainError(`${m.name} is turned off (Master › Machines)`, 422);
    const open = await machineDownOf(ctx, m.id);
    if (open) throw new DomainError(`${m.name} is down already: ${open.number} is ${open.status.replace(/_/g, ' ')}`, 409);
    const reason = await reasonByCode(ctx, 'downtime', typeof input.reason === 'string' ? input.reason : null);
    if (!reason) throw new DomainError('Why is it down? Choose a reason (Master › Reasons › Downtime)', 422);
    if (!reason.active) throw new DomainError(`"${reason.label}" is turned off (Master › Reasons)`, 422);
    const fault = textOf(input.fault, 'The fault');
    if (reason.needsNote && !fault) throw new DomainError(`"${reason.label}" needs a note: say what the fault is`, 422);
    // The operation it stops: the one running or paused on it now, else the one named
    const [live] = await ctx.tx.select({ id: workOrderRuns.id, woId: workOrderRuns.woId, seq: workOrderRuns.seq, status: workOrderRuns.status }).from(workOrderRuns)
      .where(and(eq(workOrderRuns.machineId, m.id), sql`${workOrderRuns.status} <> 'done' and ${workOrderRuns.operatorDoneAt} is null`, eq(workOrderRuns.way, 'in_house'))).orderBy(sql`${workOrderRuns.status} = 'running' desc`).limit(1);
    let woId = live?.woId ?? null;
    let seq = live?.seq ?? null;
    if (!live && input.woId) {
      woId = input.woId;
      seq = Number(input.seq);
      if (!Number.isInteger(seq) || seq <= 0) throw new DomainError('Which operation?', 422);
    } else if (live && input.woId && (input.woId !== live.woId || Number(input.seq) !== live.seq)) {
      throw new DomainError(`${m.name} runs another operation now: the entry is for that one`, 409);
    }
    let lastGood = 0;
    let awaitingQc = 0;
    let plantId = m.plantId;
    let companyId: string | null = null;
    if (woId && seq) {
      await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
      const f = await this.floor.readyFor(ctx, woId, seq);
      lastGood = f.runs.get(runKey(woId, seq))?.good ?? 0;
      awaitingQc = f.qc.get(seq)?.pending ?? 0;
      plantId = f.view.plantId;
      companyId = (await this.docs.get(ctx, woId)).companyId;
    }
    if (!plantId) throw new DomainError(`${m.name} has no plant (Master › Machines)`, 422);
    companyId ??= (await ctx.tx.execute<{ company_id: string }>(sql`select company_id from plants where id = ${plantId}`)).rows[0]?.company_id ?? null;
    if (!companyId) throw new DomainError('The machine\'s plant has no company', 422);
    const id = randomUUID();
    const doc = await this.docs.register(ctx, { id, docType: DOWNTIME, companyId, plantId, ...(woId ? { from: { id: woId, relation: 'downtime' } } : {}) });
    await ctx.tx.insert(machineDowntimes).values({ id, tenantId: ctx.tenantId, plantId, machineId: m.id, woId, seq, runId: live?.id ?? null, reasonId: reason.id, fault, lastGood, awaitingQc, createdBy: ctx.userId });
    // The operation running on it stops (paused with the breakdown's reason; one paused already stays so)
    if (live?.status === 'running') {
      await ctx.tx.insert(workOrderRunPauses).values({ tenantId: ctx.tenantId, runId: live.id, reasonId: reason.id, note: `${doc.label}${fault ? `: ${fault}` : ''}`.slice(0, 500), pausedBy: ctx.userId });
      await ctx.tx.update(workOrderRuns).set({ status: 'paused' }).where(eq(workOrderRuns.id, live.id));
    }
    if (woId) await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: live?.status === 'running' ? 'Running' : null, to: `Machine down (${doc.label})` }], reason: `${m.name}: ${reason.label}${fault ? `, ${fault}` : ''}` });
    return this.get(ctx, id);
  }

  /**
   * Its next step, one button each (PDF page 14 Downtime controls): Start repair, Tested (how it was tested), Release
   * machine (the operation's first sheet asked again), Close
   */
  async step(ctx: Ctx, id: string, action: unknown, input: { note?: unknown }) {
    const d = await this.row(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const back = DOWNTIME_BACK[doc.status as DowntimeStatus];
    const note = textOf(input.note, 'The note');
    const now = new Date();
    // Failed test (PDF page 17): back under repair, what failed said; tested again later
    if (back && action === back.action) {
      if ((note?.length ?? 0) < MIN_REASON) throw new DomainError(`Say what failed in the test (at least ${MIN_REASON} characters)`, 422);
      await ctx.tx.update(machineDowntimes).set({ testNote: null, testedAt: null }).where(eq(machineDowntimes.id, id));
      await this.docs.transition(ctx, { id, action: back.action, reason: `Failed test: ${note}` });
      return this.get(ctx, id);
    }
    const next = DOWNTIME_NEXT[doc.status as DowntimeStatus];
    if (!next || next.action !== action) throw new DomainError(`${doc.label} is ${DOWNTIME_WORDS[doc.status as DowntimeStatus]?.toLowerCase() ?? doc.status}${next ? `: its next step is ${next.label}` : ': nothing more to do'}`, 409);
    if (next.action === 'repair') await ctx.tx.update(machineDowntimes).set({ repairNote: note, repairAt: now }).where(eq(machineDowntimes.id, id));
    if (next.action === 'test') {
      if ((note?.length ?? 0) < MIN_REASON) throw new DomainError(`Say how it was tested (at least ${MIN_REASON} characters)`, 422);
      await ctx.tx.update(machineDowntimes).set({ testNote: note, testedAt: now }).where(eq(machineDowntimes.id, id));
    }
    if (next.action === 'release') {
      await ctx.tx.update(machineDowntimes).set({ releasedAt: now }).where(eq(machineDowntimes.id, id));
      // The operation it stopped asks its first sheet again (when its process asks one): a sheet from now on
      if (d.runId) await ctx.tx.update(workOrderRuns).set({ firstSheetSince: now }).where(and(eq(workOrderRuns.id, d.runId), eq(workOrderRuns.qcFirstSheet, true), sql`${workOrderRuns.status} <> 'done'`));
    }
    if (next.action === 'close') await ctx.tx.update(machineDowntimes).set({ closedAt: now }).where(eq(machineDowntimes.id, id));
    await this.docs.transition(ctx, { id, action: next.action, ...(note ? { reason: note } : {}) });
    if (d.woId && next.action === 'release') await this.audit.record(ctx, { docType: WORK_ORDER, docId: d.woId, action: 'update', changes: [{ field: `operation ${d.seq}`, from: `Machine down (${doc.label})`, to: 'Machine released' }], reason: note ?? 'Machine released by maintenance' });
    return this.get(ctx, id);
  }

  /** A wrong entry cancelled while open, with why: the machine is free again (the operation stays paused: resume it) */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    await this.row(ctx, id);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'open') throw new DomainError(`${doc.label} is ${DOWNTIME_WORDS[doc.status as DowntimeStatus]?.toLowerCase() ?? doc.status}: only an open entry is cancelled`, 409);
    const made = await ctx.tx.select({ number: documents.number }).from(jobWorkOrders).innerJoin(documents, eq(documents.id, jobWorkOrders.id)).where(and(eq(jobWorkOrders.downtimeId, id), sql`${documents.status} <> 'cancelled'`));
    if (made.length) throw new DomainError(`${made.map((x) => x.number).join(', ')} ${made.length === 1 ? 'was' : 'were'} made from it: it stays`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  /**
   * The other jobs waiting for this machine (owner 2027-01-02): placed on it and not started, or paused on it; the first
   * planned first, each with the earliest due date of its orders
   */
  private async othersOn(ctx: Ctx, machineId: string, own: { woId: string; seq: number } | null) {
    const rows = (await ctx.tx.execute<{ wo_id: string; number: string; seq: number; label: string; starts_at: string | null; state: string; released: boolean; product: string | null; due: string | null; qty: number; unit: string }>(sql`
      with waiting as (
        select s.wo_id, s.seq, s.starts_at, null::text as run from schedule_slots s where s.machine_id = ${machineId} and s.status = 'assigned' and s.mode = 'machine'
          and not exists (select 1 from work_order_runs r where r.wo_id = s.wo_id and r.seq = s.seq)
        union all
        select r.wo_id, r.seq, r.started_at, r.status from work_order_runs r where r.machine_id = ${machineId} and r.way = 'in_house' and r.status <> 'done' and r.operator_done_at is null)
      select w.wo_id, d.number, w.seq, coalesce(t.label, op.operation) as label, w.starts_at, w.run as state, op.released_at is not null as released, op.in_qty as qty, op.in_unit as unit,
        (select string_agg(distinct p.name, ', ') from job_sheet_rows jr join orders_received o on o.id = jr.order_id join products p on p.id = o.product_id where jr.sheet_id = wo.job_sheet_id and (op.order_id is null or o.id = op.order_id)) as product,
        (select min(o.order_date + o.etc_days)::text from job_sheet_rows jr join orders_received o on o.id = jr.order_id where jr.sheet_id = wo.job_sheet_id and (op.order_id is null or o.id = op.order_id)) as due
      from waiting w join documents d on d.id = w.wo_id join work_orders wo on wo.id = w.wo_id join work_order_operations op on op.wo_id = w.wo_id and op.seq = w.seq left join operation_types t on t.code = op.operation
      where d.status not in ('completed', 'closed', 'cancelled') ${own ? sql`and not (w.wo_id = ${own.woId} and w.seq = ${own.seq})` : sql``}
      order by w.starts_at, d.number, w.seq`)).rows;
    return rows.map((r) => ({
      woId: r.wo_id, woNumber: this.docs.labelOf(WORK_ORDER, r.number), seq: Number(r.seq), label: r.label, productName: r.product, quantity: Number(r.qty), unit: r.unit, startsAt: r.starts_at ? new Date(r.starts_at) : null, due: r.due,
      state: r.state ? 'Paused on it' : r.released ? 'Released, not started' : 'Planned',
    }));
  }

  /** One breakdown: the machine, the operation it stopped, its steps with who and when, how long so far, its job work */
  async get(ctx: Ctx, id: string) {
    const [d] = await ctx.tx.select().from(machineDowntimes).where(eq(machineDowntimes.id, id)).limit(1);
    if (!d) throw new DomainError('Breakdown entry not found', 404);
    const doc = await this.docs.get(ctx, id);
    const [m] = await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, d.machineId)).limit(1);
    const [r] = await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, d.reasonId)).limit(1);
    const status = doc.status as DowntimeStatus;
    let op: { woId: string; woNumber: string; seq: number; label: string; inUnit: string; state: string | null; stillToRun: number; outside: number; waitingQc: number; productName: string | null } | null = null;
    if (d.woId && d.seq) {
      const f = await this.floor.readyFor(ctx, d.woId, d.seq);
      op = { woId: d.woId, woNumber: f.view.number, seq: d.seq, label: f.op.label, inUnit: f.op.inUnit, state: f.op.state, stillToRun: f.ready, outside: f.outside, waitingQc: f.qc.get(d.seq)?.pending ?? 0, productName: f.view.productName };
    }
    const jobWork = await ctx.tx.select({ id: jobWorkOrders.id, number: documents.number, status: documents.status, quantity: jobWorkOrders.quantity }).from(jobWorkOrders)
      .innerJoin(documents, eq(documents.id, jobWorkOrders.id)).where(eq(jobWorkOrders.downtimeId, id)).orderBy(asc(jobWorkOrders.createdAt));
    const affected = BLOCKS_MACHINE.includes(status) ? await this.othersOn(ctx, d.machineId, op ? { woId: op.woId, seq: op.seq } : null) : [];
    const next = DOWNTIME_NEXT[status] ?? null;
    const end = d.releasedAt ?? (status === 'cancelled' ? doc.updatedAt : new Date());
    // Its failed tests (PDF page 17), each with the test that failed: from its change log, as the row keeps the last test only
    const trail = (await ctx.tx.execute<{ action: string; reason: string | null; at: Date }>(sql`select meta->>'action' as action, reason, at from change_log
      where doc_id = ${id} and meta->>'action' in ('test', 'fail') order by seq`)).rows;
    const failedTests = trail.flatMap((t, i) => (t.action !== 'fail' ? [] : [{
      testedAt: trail[i - 1]?.action === 'test' ? trail[i - 1].at : null, testNote: trail[i - 1]?.action === 'test' ? trail[i - 1].reason : null,
      failedAt: t.at, why: (t.reason ?? '').replace(/^Failed test: /, ''),
    }]));
    return {
      id, number: doc.number, label: doc.label, status, statusWord: DOWNTIME_WORDS[status] ?? status,
      machineId: d.machineId, machineName: m?.name ?? null, reasonLabel: r?.label ?? null, fault: d.fault, lastGood: d.lastGood, awaitingQc: d.awaitingQc,
      startedAt: d.startedAt, repairAt: d.repairAt, repairNote: d.repairNote, testedAt: d.testedAt, testNote: d.testNote, releasedAt: d.releasedAt, closedAt: d.closedAt,
      failedTests,
      minutes: minutesBetween(d.startedAt, end), blocksMachine: BLOCKS_MACHINE.includes(status),
      op, affected, jobWork: jobWork.map((j) => ({ ...j, quantity: Number(j.quantity) })),
      next: next ? { action: next.action, label: next.label } : null,
      back: DOWNTIME_BACK[status] ? { action: DOWNTIME_BACK[status]!.action, label: DOWNTIME_BACK[status]!.label } : null,
      // Job work from here (PDF page 14 step 02): while open or under repair, for what is still to run
      jobWorkWhy: !op ? 'It stopped no operation' : !JOB_WORK_WHILE.includes(status) ? `Job work is made while the machine is open or under repair (it is ${DOWNTIME_WORDS[status]?.toLowerCase()})`
        : op.stillToRun > 0 ? null : `Nothing of ${op.label} is still to run${op.outside ? ` (${op.outside} ${op.inUnit} at job workers)` : ''}`,
      cancelWhy: status === 'open' ? null : 'Only an open entry is cancelled',
    };
  }

  /**
   * The breakdowns (the downtime report): ?tab= a status; ?q= a word of its number, machine, work order or reason;
   * ?machineId=. Newest first, with how long each was down (to its release; still down: until now) and the totals by machine
   */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; machineId?: string | null; page?: number; limit?: number }) {
    const rows = (await ctx.tx.execute<{ id: string; number: string | null; status: string; machine_id: string; machine_name: string; wo_number: string | null; seq: number | null; reason_label: string; fault: string | null; started_at: Date; released_at: Date | null; updated_at: Date; last_good: number }>(sql`
      select m.id, d.number, d.status, m.machine_id, mc.name as machine_name, wd.number as wo_number, m.seq, r.label as reason_label, m.fault, m.started_at, m.released_at, d.updated_at, m.last_good
      from machine_downtimes m join documents d on d.id = m.id join machines mc on mc.id = m.machine_id join reasons r on r.id = m.reason_id
      left join documents wd on wd.id = m.wo_id
      where ${inPlants(ctx, sql`m.plant_id`)} ${query.machineId ? sql`and m.machine_id = ${query.machineId}` : sql``}
      order by m.started_at desc`)).rows;
    const now = new Date();
    const all = rows.map((r) => ({
      id: r.id, number: r.number, status: r.status, statusWord: DOWNTIME_WORDS[r.status as DowntimeStatus] ?? r.status, machineId: r.machine_id, machineName: r.machine_name,
      woNumber: r.wo_number ? this.docs.labelOf(WORK_ORDER, r.wo_number) : null, seq: r.seq, reasonLabel: r.reason_label, fault: r.fault, startedAt: r.started_at, releasedAt: r.released_at, lastGood: r.last_good,
      minutes: minutesBetween(new Date(r.started_at), r.released_at ? new Date(r.released_at) : r.status === 'cancelled' ? new Date(r.updated_at) : now),
    }));
    const word = query.q?.trim().toLowerCase();
    const tab = DOWNTIME_STATUSES.find((t) => t === query.tab);
    const filtered = all.filter((r) => (!tab || r.status === tab) && (!word || [r.number, r.machineName, r.woNumber, r.reasonLabel, r.fault].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length };
    for (const t of DOWNTIME_STATUSES) counts[t] = all.filter((r) => r.status === t).length;
    const byMachine = [...all.filter((r) => r.status !== 'cancelled').reduce((mp, r) => {
      const x = mp.get(r.machineId) ?? { machineId: r.machineId, machineName: r.machineName, entries: 0, minutes: 0 };
      x.entries += 1; x.minutes += r.minutes;
      return mp.set(r.machineId, x);
    }, new Map<string, { machineId: string; machineName: string; entries: number; minutes: number }>()).values()].sort((a, b) => b.minutes - a.minutes);
    return { ...paged(filtered.slice((page - 1) * limit, page * limit), filtered.length, { page, limit }), counts, byMachine };
  }

  /** The downtime reasons and the in-house machines a breakdown is entered on */
  async options(ctx: Ctx) {
    const list = await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(and(eq(machines.status, 1), eq(machines.outside, false))).orderBy(asc(machines.name));
    return { machines: list, reasons: await activeReasonsOf(ctx, 'downtime') };
  }
}

