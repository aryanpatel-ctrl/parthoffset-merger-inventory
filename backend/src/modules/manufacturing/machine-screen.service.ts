import { splitByOperator } from './domain/handover-split';
import { Injectable } from '@nestjs/common';
import { endOfLocalDay } from '../../common/local-dates';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { documents, downtimeEntries, floorPeople, jobCardRows, machines, operationCardRows, operationCards, operationCardTimers, reasons } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { typeNameSql } from '../masters/machines.service';
import { DowntimeService } from './downtime.service';
import { EntryInput, LIVE_CARD, OperationCardService } from './operation-card.service';
import { JobCardService } from '../production/job-card.service';
import { queueOrder } from './domain/queue-order';
import { FloorPeopleService } from '../masters/floor-people.service';

const words = (s: string) => s.replace(/_/g, ' ');
const minutesBetween = (a: Date, b: Date) => Math.max(0, (b.getTime() - a.getTime()) / 60000);

/**
 * The machine screen and the Plant Floor (backend/docs/manufacturing-erp-flow.md F13; ERPNext: the Job Card's Start /
 * Pause / Complete with its time logs, the Workstation dashboard and the Plant Floor). An operator starts a card on its
 * machine, pauses and resumes it; Complete closes its run and makes its entry (the step's good and waste, as a desk
 * entry), its minutes what the runs measured. A machine runs one card at a time, never while it is down
 */
const qty = (n: number) => (Math.round(n * 1000) / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });

@Injectable()
export class MachineScreenService {
  constructor(private readonly opcs: OperationCardService, private readonly opTypes: OperationTypesService, private readonly downtime: DowntimeService, private readonly jobCards: JobCardService, private readonly people: FloorPeopleService) {}

  /** Authorised operator (owner 2026-12-21, plan.txt step 15): the machine and the process are theirs */
  private async authorised(ctx: Ctx, operatorId: string, c: { number: string | null; op: { machineId: string | null; operation: string } }) {
    const why = await this.people.refusal(ctx, operatorId, { machineId: c.op.machineId, operation: c.op.operation });
    if (why) throw new DomainError(`${c.number}: ${why}`, 409);
  }

  private async card(ctx: Ctx, opcId: string) {
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, jobStatus: sql<string>`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)})`, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    return c;
  }

  /** Its runs not entered yet: their minutes (a running one's up to now) and whether one runs */
  async timerOf(ctx: Ctx, opcId: string) {
    const runs = await ctx.tx.select().from(operationCardTimers).where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.rowId))).orderBy(asc(operationCardTimers.startedAt));
    const now = new Date();
    const running = runs.find((r) => !r.endedAt) ?? null;
    const size = runs.at(-1)?.runSize;
    return { running: !!running, startedAt: running?.startedAt ?? null, minutes: Math.round(runs.reduce((t, r) => t + minutesBetween(r.startedAt, r.endedAt ?? now), 0)), runs: runs.length, operatorId: runs.at(-1)?.operatorId ?? null, machineId: runs.at(-1)?.machineId ?? null,
      // The input it was started for (owner 2026-12-20); null: none given
      runSize: size === null || size === undefined ? null : Number(size) };
  }

  /**
   * Started (or resumed) on its machine by its operator (ERPNext: Start Job asks the employee): the card is work in
   * progress. Refused while the machine is down or runs another card, the job is not in process, or the operator runs
   * another card (ERPNext: an employee is on one job card at a time). The operator is asked when the plant has floor
   * people; a resume keeps the one before
   */
  async start(ctx: Ctx, opcId: string, input: { operatorId?: string | null; pauseOther?: boolean; runSize?: number | string | null } = {}) {
    const c = await this.card(ctx, opcId);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}`, 409);
    if (c.jobStatus !== 'in_process') throw new DomainError(`${c.jobNumber} is ${words(c.jobStatus)}: its steps run while it is in process (its material sent)`, 409);
    if (!c.op.machineId) throw new DomainError(`${c.number} has no workstation: it is entered at the desk`, 422);
    // ERPNext's Workstation status: one under Maintenance or with a Problem starts nothing until it is cleared
    const [ws] = await ctx.tx.select({ status: machines.floorStatus }).from(machines).where(eq(machines.id, c.op.machineId)).limit(1);
    if (ws?.status === 'Maintenance' || ws?.status === 'Problem') throw new DomainError(`${c.machineName} is under ${ws.status}: clear its Status on the Workstation first`, 409);
    await this.opcs.assertCanStart(ctx, { ...c.op, number: c.number as string, status: c.status });
    // The run size (owner 2026-12-20, plan.txt rule 5): what it is started for may be taken now, all of it (one sheet on
    // the floor never starts a 1,000-sheet run); a resume keeps the size it was started for
    const runSize = await this.runSizeOf(ctx, opcId, c, input.runSize);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`machine-timer:${ctx.tenantId}:${c.op.machineId}`}, 0))`);
    const [down] = await ctx.tx.select({ id: downtimeEntries.id, opcId: downtimeEntries.opcId, fromAt: downtimeEntries.fromAt, number: documents.number, reason: reasons.label }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .where(and(eq(downtimeEntries.machineId, c.op.machineId), eq(documents.status, 'running'))).limit(1);
    // A machine down starts nothing until its downtime is stopped (owner 2026-12-03: Stop downtime, never ended by a Start)
    if (down) throw new DomainError(`${c.machineName} is down (${down.number}: ${down.reason}): end its downtime first (Stop downtime)`, 409);
    const [other] = await ctx.tx.select({ opcId: operationCardTimers.opcId, number: documents.number }).from(operationCardTimers).innerJoin(documents, eq(documents.id, operationCardTimers.opcId))
      .where(and(eq(operationCardTimers.machineId, c.op.machineId), isNull(operationCardTimers.endedAt))).limit(1);
    if (other?.opcId === opcId) throw new DomainError(`${c.number} is running already`, 409);
    // Something urgent (owner 2026-12-04): asked, the running card is paused (it resumes later, nothing lost) and this one starts
    if (other && input.pauseOther) {
      await ctx.tx.update(operationCardTimers).set({ endedAt: new Date(), endedBy: ctx.userId, endedHow: 'urgent' }).where(and(eq(operationCardTimers.opcId, other.opcId), isNull(operationCardTimers.endedAt)));
      await this.opcs.settle(ctx, other.opcId);
    } else if (other) throw new DomainError(`${c.machineName} runs ${other.number}: pause or complete it first`, 409);
    // The one who ran it before, else the operator Production Planning chose for it (owner 2026-11-19)
    let operatorId = input.operatorId || (await this.timerOf(ctx, opcId)).operatorId || c.op.plannedOperatorId;
    if (operatorId) {
      const [p] = await ctx.tx.select({ plantId: floorPeople.plantId, name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.id, operatorId)).limit(1);
      if (!p || p.plantId !== c.op.plantId) throw new DomainError('The operator is not one of this plant\'s floor people', 422);
      await this.authorised(ctx, operatorId, c);
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`operator-timer:${ctx.tenantId}:${operatorId}`}, 0))`);
      const [busy] = await ctx.tx.select({ number: documents.number, machineName: machines.name }).from(operationCardTimers).innerJoin(documents, eq(documents.id, operationCardTimers.opcId))
        .leftJoin(machines, eq(machines.id, operationCardTimers.machineId))
        .where(and(eq(operationCardTimers.operatorId, operatorId), isNull(operationCardTimers.endedAt))).limit(1);
      if (busy) throw new DomainError(`${p.name} is running ${busy.number} on ${busy.machineName}: pause or complete it first`, 409);
    } else {
      const [any] = await ctx.tx.select({ id: floorPeople.id }).from(floorPeople).where(and(eq(floorPeople.plantId, c.op.plantId), eq(floorPeople.status, 1))).limit(1);
      if (any) throw new DomainError('Who runs it? Choose the operator', 422);
      operatorId = null;
    }
    await ctx.tx.insert(operationCardTimers).values({ tenantId: ctx.tenantId, opcId, machineId: c.op.machineId, operatorId, startedAt: new Date(), startedBy: ctx.userId, runSize: runSize === null ? null : String(runSize) });
    // Run in the plant: In house from now (owner 2026-12-03: never asked again)
    await this.opcs.keepInHouse(ctx, opcId);
    await this.opcs.settle(ctx, opcId);
    return this.timerOf(ctx, opcId);
  }

  /**
   * The input a run is started for, checked against what the step may take now (its step's unit in). Not given: a resume
   * keeps the size of the runs not entered yet; a new run has none (an API caller's old way)
   */
  private async runSizeOf(ctx: Ctx, opcId: string, c: { number: string | null; op: { kind: string } }, given: number | string | null | undefined) {
    if (given === undefined || given === null || given === '') return (await this.timerOf(ctx, opcId)).runSize;
    const size = Number(given);
    if (!(Number.isFinite(size) && size > 0)) throw new DomainError('The run size is a number more than 0', 422);
    const card = await this.opcs.get(ctx, opcId);
    const unit = String(card.unitIn ?? '').toLowerCase();
    const may = Math.max(0, Number(card.totals.available ?? 0));
    if (size > may + 0.0005) {
      throw new DomainError(`${c.number}: a run of ${qty(size)} ${unit} needs ${qty(size)} ${unit} to take; only ${qty(may)} may be taken now${card.source?.label ? ` (from ${card.source.label})` : ''}. Start a run of ${qty(may)} or less`, 409);
    }
    return Math.round(size * 1000) / 1000;
  }

  /**
   * Handed over (owner 2026-12-03: the next shift's operator takes over a running card): it keeps running, nothing
   * stops; its run ends now and the next operator's begins at the same instant, on the same machine. The next operator
   * runs no other card
   */
  async handOver(ctx: Ctx, opcId: string, operatorId: string) {
    const c = await this.card(ctx, opcId);
    const [run] = await ctx.tx.select({ id: operationCardTimers.id, operatorId: operationCardTimers.operatorId, machineId: operationCardTimers.machineId, runSize: operationCardTimers.runSize }).from(operationCardTimers)
      .where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.endedAt))).limit(1);
    if (!run) throw new DomainError(`${c.number} is not running: Start it with its operator`, 409);
    if (!operatorId) throw new DomainError('Choose who takes over', 422);
    if (run.operatorId === operatorId) throw new DomainError('That operator runs it already', 422);
    const [p] = await ctx.tx.select({ plantId: floorPeople.plantId, name: floorPeople.name, status: floorPeople.status }).from(floorPeople).where(eq(floorPeople.id, operatorId)).limit(1);
    if (!p || p.plantId !== c.op.plantId || p.status !== 1) throw new DomainError('The operator is not one of this plant\'s floor people', 422);
    await this.authorised(ctx, operatorId, c);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`operator-timer:${ctx.tenantId}:${operatorId}`}, 0))`);
    const [busy] = await ctx.tx.select({ number: documents.number, machineName: machines.name }).from(operationCardTimers).innerJoin(documents, eq(documents.id, operationCardTimers.opcId))
      .leftJoin(machines, eq(machines.id, operationCardTimers.machineId)).where(and(eq(operationCardTimers.operatorId, operatorId), isNull(operationCardTimers.endedAt))).limit(1);
    if (busy) throw new DomainError(`${p.name} is running ${busy.number} on ${busy.machineName}: pause or complete it first`, 409);
    const at = new Date();
    await ctx.tx.update(operationCardTimers).set({ endedAt: at, endedBy: ctx.userId, endedHow: 'handover' }).where(eq(operationCardTimers.id, run.id));
    await ctx.tx.insert(operationCardTimers).values({ tenantId: ctx.tenantId, opcId, machineId: run.machineId, operatorId, startedAt: at, startedBy: ctx.userId, runSize: run.runSize });
    await this.opcs.settle(ctx, opcId);
    return this.timerOf(ctx, opcId);
  }

  /** Paused: its run ends now; the card is on hold until it is resumed or its runs entered */
  /**
   * Paused, and why (owner 2026-11-21): given a downtime reason (a breakdown, no material) the machine is down from now,
   * a running Downtime Entry of this card and its operator (the Downtime page and its analysis count it), ended by
   * Resume; none (a tea break, a shift change) only pauses
   */
  async pause(ctx: Ctx, opcId: string, input: { reasonId?: string | null; note?: string | null } = {}) {
    const c = await this.card(ctx, opcId);
    const [run] = await ctx.tx.select({ id: operationCardTimers.id, operatorId: operationCardTimers.operatorId }).from(operationCardTimers).where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.endedAt))).limit(1);
    if (!run) throw new DomainError(`${c.number} is not running`, 409);
    // Owner 2026-12-03: Pause is a short stop only; a breakdown is a Downtime Entry, after Complete (what it did before it)
    if (input.reasonId) throw new DomainError(`${c.number}: a breakdown is not a pause. Complete it first (enter what it did), then start the downtime`, 422);
    await ctx.tx.update(operationCardTimers).set({ endedAt: new Date(), endedBy: ctx.userId, endedHow: 'pause' }).where(eq(operationCardTimers.id, run.id));
    await this.opcs.settle(ctx, opcId);
    return this.timerOf(ctx, opcId);
  }

  /**
   * Completed for now: its run ends and becomes the card's entry (its good, waste, final as a desk entry; its running
   * minutes what its runs measured, unless given; its machine and operator the run's)
   */
  async complete(ctx: Ctx, opcId: string, input: EntryInput) {
    const c = await this.card(ctx, opcId);
    // Pressed twice (a double tap, a retry; audit 2026-12-13): the job then the card locked first, as an entry locks
    // them, so the second waits for the first and then finds its runs entered already
    await this.jobCards.locked(ctx, c.op.cardId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${opcId} for update`);
    const timer = await this.timerOf(ctx, opcId);
    if (!timer.runs) {
      const [last] = await ctx.tx.select({ rowNo: operationCardRows.rowNo, at: operationCardRows.createdAt }).from(operationCardRows).where(eq(operationCardRows.cardId, opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
      if (last && Date.now() - new Date(last.at).getTime() < 60_000) throw new DomainError(`${c.number} was completed a moment ago (entry ${last.rowNo}); it is not completed twice`, 409);
      throw new DomainError(`${c.number} has not been started on its machine: Start it, or enter it at the desk`, 409);
    }
    await ctx.tx.update(operationCardTimers).set({ endedAt: new Date(), endedBy: ctx.userId, endedHow: 'complete' }).where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.endedAt)));
    const machineId = input.machineId || timer.machineId;
    const operatorId = input.operatorId || timer.operatorId;
    // Its time worked out by itself (owner 2026-12-03): its runs split by date and shift, each part an entry of its date
    // and shift, from-to and minutes; what it gave goes on the last. Minutes typed (an old screen) are one entry as before
    const typed = input.runningMinutes !== undefined && input.runningMinutes !== null && (input.runningMinutes as unknown) !== '';
    const parts = typed ? [] : await this.opcs.runPartsOf(ctx, opcId);
    if (!parts.length) {
      await this.opcs.addEntry(ctx, opcId, { ...input, runningMinutes: typed ? input.runningMinutes : (await this.timerOf(ctx, opcId)).minutes, machineId, operatorId }, { settle: false, fromConsole: true, measured: !typed });
    } else {
      // Each part's operator the one who ran it (a handover mid-run: owner 2026-12-03)
      const timeOf = (p: (typeof parts)[number]) => ({ entryDate: p.date, shiftId: p.shiftId, runningMinutes: p.minutes, makeReadyMinutes: null, fromTime: p.from.toISOString(), toTime: p.to.toISOString(), machineId, operatorId: p.operatorId ?? operatorId });
      // Handed over mid-run (owner 2026-12-12): what it gave shared by the minutes each operator ran, each one's share on
      // that one's last part; the final, floor stock and reasons on the run's last part
      const shares = splitByOperator(parts.map((p) => ({ operatorId: p.operatorId ?? operatorId ?? null, minutes: p.minutes })), Number(input.good ?? 0), input.waste ?? []);
      for (const [i, p] of parts.slice(0, -1).entries()) {
        const share = shares[i];
        const gave = share.good > 0 || share.waste.length > 0;
        await this.opcs.addEntry(ctx, opcId, { ...timeOf(p), subOperation: input.subOperation, good: share.good, waste: share.waste, final: false, materials: [], overWasteReasonId: input.overWasteReasonId, overWasteReasonCode: input.overWasteReasonCode }, { settle: false, fromConsole: true, timeOnly: !gave, measured: true });
      }
      const lastShare = shares[parts.length - 1];
      const lastGave = lastShare.good > 0 || lastShare.waste.length > 0 || !!input.final;
      await this.opcs.addEntry(ctx, opcId, { ...input, good: lastShare.good, waste: lastShare.waste, ...timeOf(parts[parts.length - 1]) }, { settle: false, fromConsole: true, measured: true, timeOnly: !lastGave });
    }
    const [row] = await ctx.tx.select({ id: operationCardRows.id }).from(operationCardRows).where(eq(operationCardRows.cardId, opcId)).orderBy(desc(operationCardRows.rowNo)).limit(1);
    await ctx.tx.update(operationCardTimers).set({ rowId: row.id }).where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.rowId)));
    await this.opcs.settle(ctx, opcId);
    return this.opcs.get(ctx, opcId);
  }

  /**
   * A machine's screen (ERPNext: the Workstation dashboard): the machine, its downtime running, the card running on it,
   * and its queue (its cards not completed of jobs in production, the booked first in their order)
   */
  async machine(ctx: Ctx, machineId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId, status: machines.status }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    const [down] = await ctx.tx.select({ id: downtimeEntries.id, number: documents.number, reason: reasons.label, from: downtimeEntries.fromAt }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId)).where(and(eq(downtimeEntries.machineId, machineId), eq(documents.status, 'running'))).limit(1);
    const cards = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, createdAt: documents.createdAt, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`, jobStatus: sql<string>`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)})`, priority: sql<string>`(select priority from job_cards j where j.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(eq(operationCards.machineId, machineId), inArray(documents.status, LIVE_CARD),
        sql`exists (select 1 from job_card_submissions s where s.id = ${qualified(operationCards.submissionId)} and s.withdrawn_at is null)`,
        sql`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)}) in ('not_started', 'in_process', 'stopped')`))
      .orderBy(sql`${operationCards.plannedStart} asc nulls last`, asc(documents.createdAt), asc(operationCards.seq)).limit(50);
    const queue = [];
    // Each card's good and what it may take, its job's steps read once (not each card's whole page)
    const figures = await this.opcs.figuresOf(ctx, cards.map((c) => ({ id: c.op.id, kind: c.op.kind, submissionId: c.op.submissionId, cardId: c.op.cardId })));
    for (const c of cards) {
      const t = await this.timerOf(ctx, c.op.id);
      const facts = figures.get(c.op.id) ?? { good: 0, available: 0 };
      queue.push({
        id: c.op.id, number: c.number, status: c.status, kind: c.op.kind, jobId: c.op.cardId, jobNumber: c.jobNumber, jobStatus: c.jobStatus,
        operation: kinds.label(c.op.operation), unitIn: c.op.unitIn, plannedIn: Number(c.op.plannedIn), good: facts.good, available: facts.available,
        plannedStart: c.op.plannedStart, plannedEnd: c.op.plannedEnd, timer: t,
        seq: c.op.seq, priority: c.priority ?? 'normal', rank: c.op.queueRank, createdAt: c.createdAt, queueNote: c.op.queueNote,
      });
    }
    // In the queue's order (owner 2026-12-02): running, then the job's priority, the planner's place, started, delivery date
    const due = await this.jobCards.deliveryOf(ctx, [...new Set(queue.map((q) => q.jobId))]);
    const ordered = queueOrder(queue.map((q) => ({ ...q, running: !!q.timer.running, started: q.status !== 'open', due: due.get(q.jobId) ?? null })));

    const running = ordered.find((q) => q.timer.running) ?? null;
    return { machine: m, down: down ?? null, running, queue: ordered.filter((q) => q !== running), now: new Date() };
  }

  /** The Plant Floor (ERPNext: Plant Floor): each active machine of the plants, down, running, paused or idle, and what is on it and next */
  async floor(ctx: Ctx, plantIds: string[]) {
    const kinds = await this.opTypes.catalogue(ctx);
    if (!plantIds.length) return { machines: [] };
    // The plant's own workstations (a job worker's place is outside: ERPNext's Plant Floor shows its workstations only)
    const list = await ctx.tx.select({ id: machines.id, name: machines.name, type: typeNameSql, floorStatus: machines.floorStatus, operationKinds: machines.operationKinds, plantId: machines.plantId }).from(machines)
      .where(and(inArray(machines.plantId, plantIds), eq(machines.status, 1), eq(machines.outside, false), ne(machines.placeKind, 'job_worker'))).orderBy(asc(machines.name));
    const ids = list.map((m) => m.id);
    // Each plant's longest shift (minutes): a run longer than it was most likely left running (owner 2026-12-03)
    const longest = new Map((await ctx.tx.execute<{ plant_id: string; minutes: number }>(sql`
      select plant_id, max(extract(epoch from (ends_at - starts_at)) / 60 + case when ends_at <= starts_at then 1440 else 0 end)::float8 as minutes
      from shifts where status = 1 group by plant_id`)).rows.map((r) => [r.plant_id, Number(r.minutes)]));
    const tooLong = (plantId: string, minutes: number | null) => minutes !== null && minutes > (longest.get(plantId) ?? 1440);
    if (!ids.length) return { machines: [] };
    const down = await ctx.tx.select({ id: downtimeEntries.id, machineId: downtimeEntries.machineId, number: documents.number, reason: reasons.label, from: downtimeEntries.fromAt }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId)).where(and(inArray(downtimeEntries.machineId, ids), eq(documents.status, 'running')));
    const running = await ctx.tx.select({ machineId: operationCardTimers.machineId, opcId: operationCardTimers.opcId, startedAt: operationCardTimers.startedAt, number: documents.number, operation: operationCards.operation, operator: floorPeople.name, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCardTimers).innerJoin(operationCards, eq(operationCards.id, operationCardTimers.opcId)).innerJoin(documents, eq(documents.id, operationCardTimers.opcId)).leftJoin(floorPeople, eq(floorPeople.id, operationCardTimers.operatorId))
      .where(and(inArray(operationCardTimers.machineId, ids), isNull(operationCardTimers.endedAt)));
    const paused = await ctx.tx.select({ machineId: operationCardTimers.machineId, opcId: operationCardTimers.opcId, number: documents.number }).from(operationCardTimers).innerJoin(documents, eq(documents.id, operationCardTimers.opcId))
      .where(and(inArray(operationCardTimers.machineId, ids), isNull(operationCardTimers.rowId), sql`${operationCardTimers.endedAt} is not null`, inArray(documents.status, LIVE_CARD)));
    const next = await ctx.tx.select({ machineId: operationCards.machineId, number: documents.number, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`, from: operationCards.plannedStart, operation: operationCards.operation })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(inArray(operationCards.machineId, ids), inArray(documents.status, LIVE_CARD), sql`${operationCards.plannedStart} is not null`, sql`${operationCards.plannedEnd} >= now()`))
      .orderBy(asc(operationCards.plannedStart));
    // Its queue (owner 2026-11-17: the shop floor by machine): the live cards put on it, the booked ones first in their order
    const queued = await ctx.tx.select({ id: operationCards.id, machineId: operationCards.machineId, plantId: operationCards.plantId, number: documents.number, status: documents.status, operation: operationCards.operation, from: operationCards.plannedStart,
      seq: operationCards.seq, rank: operationCards.queueRank, queueNote: operationCards.queueNote, queueMovedAt: operationCards.queueMovedAt, createdAt: documents.createdAt,
      priority: sql<string>`(select priority from job_cards j where j.id = ${qualified(operationCards.cardId)})`,
      jobId: operationCards.cardId, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(inArray(operationCards.machineId, ids), inArray(documents.status, LIVE_CARD)))
      .orderBy(sql`${operationCards.plannedStart} asc nulls last`, asc(operationCards.createdAt), asc(operationCards.seq));
    // The board (owner 2026-12-02: the Plant Floor as a kanban by machine): each live card on a machine with what the job's
    // Shop Floor says of it (its state, why it waits, what it gave), its job's customer and its product
    const jobIds = [...new Set([...queued.map((x) => x.jobId), ...running.map((r) => (queued.find((x) => x.id === r.opcId)?.jobId ?? null)).filter((x): x is string => !!x)])];
    const lanes = await this.opcs.lanes(ctx, jobIds);
    const rowsOf = jobIds.length ? await ctx.tx.select({
      cardId: jobCardRows.cardId, sobId: jobCardRows.sobId, productName: jobCardRows.productName, clientName: jobCardRows.clientName,
      sobNumber: sql<string>`(select number from documents sd where sd.id = ${qualified(jobCardRows.sobId)})`,
    }).from(jobCardRows).where(inArray(jobCardRows.cardId, jobIds)) : [];
    // Each job's delivery date and whether its Planned End Date passes it (the cards say Due and Late)
    const dueOf = await this.jobCards.deliveryOf(ctx, jobIds);
    const jobEnds = jobIds.length ? await ctx.tx.execute<{ id: string; end: Date | null; tz: string }>(sql`
      select j.id, j.planned_end_date as end, c.time_zone as tz from job_cards j join plants p on p.id = j.plant_id join companies c on c.id = p.company_id where j.id in ${jobIds}`) : { rows: [] };
    const lateOf = new Map(jobEnds.rows.map((j) => {
      const due = dueOf.get(j.id);
      return [j.id, !!j.end && !!due && new Date(j.end).getTime() > endOfLocalDay(due, j.tz).getTime()];
    }));
    const now = new Date();
    const cardOf = (x: (typeof queued)[number], r?: (typeof running)[number]) => {
      const row = lanes.get(x.jobId)?.find((l) => l.id === x.id);
      const products = rowsOf.filter((p) => p.cardId === x.jobId);
      const own = row?.sobId ? products.find((p) => p.sobId === row.sobId) : null;
      const names = [...new Set(products.map((p) => p.productName))];
      return {
        opcId: x.id, number: x.number, status: x.status, jobId: x.jobId, jobNumber: x.jobNumber,
        customer: [...new Set(products.map((p) => p.clientName))].join(', ') || null,
        product: own ? own.productName : names.length === 1 ? names[0] : names.length ? `${names.length} products` : null,
        sobNumber: own?.sobNumber ?? (products.length === 1 ? products[0].sobNumber : null),
        forSheet: !row?.sobId,
        operation: row?.label ?? kinds.label(x.operation), seq: row?.seq ?? x.seq,
        // Its process's code (owner 2026-12-03: the board says which machines may take it while it is dragged)
        operationCode: x.operation, plantId: x.plantId,
        state: r ? 'running' : row?.state ?? (x.status === 'on_hold' ? 'on_hold' : x.status === 'work_in_progress' ? 'started' : 'waiting'),
        reason: row?.reason ?? null,
        given: row?.given ?? 0, plannedOut: row?.plannedOut ?? null, unitOut: row?.unitOut ?? null,
        operator: r?.operator ?? row?.operatorName ?? null, from: x.from,
        runningSince: r?.startedAt ?? null, runningMinutes: r ? Math.round(minutesBetween(r.startedAt, now)) : null,
        leftRunning: r ? tooLong(x.plantId, Math.round(minutesBetween(r.startedAt, now))) : false,
        // Its job's priority and delivery date (owner 2026-12-02); the planner's place and why, when it was moved
        priority: x.priority ?? 'normal', due: dueOf.get(x.jobId) ?? null, late: lateOf.get(x.jobId) ?? false,
        rank: x.rank, movedNote: x.queueNote, movedAt: x.queueMovedAt,
        // For the queue's order
        id: x.id, running: !!r, started: x.status !== 'open', plannedStart: x.from, createdAt: x.createdAt,
      };
    };
    return {
      now,
      machines: list.map((m) => {
        const d = down.find((x) => x.machineId === m.id);
        const r = running.find((x) => x.machineId === m.id);
        const p = paused.find((x) => x.machineId === m.id && x.opcId !== r?.opcId);
        const n = next.find((x) => x.machineId === m.id && x.number !== r?.number);
        const q = queued.filter((x) => x.machineId === m.id && x.id !== r?.opcId);
        return {
          id: m.id, name: m.name, type: m.type, state: d ? 'down' : r ? 'running' : p ? 'paused' : 'idle',
          // The processes it does and its plant (a card dragged to it is checked on the board first)
          operationKinds: m.operationKinds, plantId: m.plantId,
          // ERPNext's Workstation status (Plant Floor): the one set by hand (Problem, Maintenance, Setup), else Problem while
          // down, Production while a card runs, Idle while one is paused, Off otherwise
          status: m.floorStatus ?? (d ? 'Problem' : r ? 'Production' : p ? 'Idle' : 'Off'),
          down: d ? { id: d.id, number: d.number, reason: d.reason, since: d.from, minutes: Math.round(minutesBetween(d.from, now)) } : null,
          running: r ? { opcId: r.opcId, number: r.number, jobNumber: r.jobNumber, operation: kinds.label(r.operation), operator: r.operator, since: r.startedAt, minutes: Math.round(minutesBetween(r.startedAt, now)), leftRunning: tooLong(m.plantId, Math.round(minutesBetween(r.startedAt, now))) } : null,
          paused: p ? { opcId: p.opcId, number: p.number } : null,
          next: n ? { number: n.number, jobNumber: n.jobNumber, operation: kinds.label(n.operation), from: n.from } : null,
          // What waits on it: how many cards, and the first few
          waiting: q.length,
          queue: q.slice(0, 3).map((x) => ({ opcId: x.id, number: x.number, status: x.status, jobId: x.jobId, jobNumber: x.jobNumber, operation: kinds.label(x.operation), from: x.from })),
          // Every live card on it for the board: the one running first, then the queue in its order
          cards: queueOrder([
            ...(r ? queued.filter((x) => x.id === r.opcId).map((x) => cardOf(x, r)) : []),
            ...q.map((x) => cardOf(x)),
          ]),
        };
      }),
    };
  }

  /** A machine's plant (for the rights) */
  async plantOfMachine(ctx: Ctx, machineId: string) {
    const [m] = await ctx.tx.select({ plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    return m.plantId;
  }
}
