import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { STEP_KINDS, StepKind } from '../process-steps/domain/process-step-rules';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { changeLog, companies, documents, jobCardHolds, jobCardOperations, jobCards, machines, plants, shifts, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { resolveFigures } from '../masters/domain/standard-values';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { timeOf } from '../production/domain/operations-plan';
import { JC } from '../production/production-types';
import { JobCardService } from '../production/job-card.service';
import { WORK_AREA_TYPE } from '../masters/domain/standard-values';
import { checkOrder, dayWarnings, daysBetween, daysOfStep, isDay, lastDayOf, machineGroupOf, minutesOf, planForward } from './domain/schedule-rules';
import { JobReleaseService } from './job-release.service';

/** A job's steps can be planned once released, until its production is over */
const PLANNABLE = ['released', 'in_production'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const label = (operation: string) => OPERATION_KINDS[operation as OperationKind].label;
const num = (v: string | null) => (v === null ? null : Number(v));
/** How much of a job's plan history a screen shows, newest first */
export const HISTORY = 500;
const figure = (n: number) => n.toLocaleString('en-IN');
/** A short read transaction, as the caller opens it */
export type ReadOpen = <T>(work: (ctx: Ctx) => Promise<T>) => Promise<T>;
const BATCH = 20;
const SIDE_BY_SIDE = 4;

/** Much reading job by job: in short transactions side by side, so a busy plant's check holds no connection for long */
export const inBatches = async <T, R>(list: T[], open: ReadOpen, work: (ctx: Ctx, item: T) => Promise<R>): Promise<R[]> => {
  const batches: T[][] = [];
  for (let i = 0; i < list.length; i += BATCH) batches.push(list.slice(i, i + BATCH));
  const out: R[][] = new Array(batches.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(SIDE_BY_SIDE, batches.length) }, async () => {
    while (next < batches.length) {
      const at = next;
      next += 1;
      out[at] = await open(async (ctx) => {
        const done: R[] = [];
        for (const item of batches[at]) done.push(await work(ctx, item));
        return done;
      });
    }
  }));
  return out.flat();
};

export interface StepChange { machineId?: string | null; plannedDay?: string | null; plannedShiftId?: string | null; reason?: unknown }

/**
 * The schedule (M1d; spec D3, E10): a released job's steps planned on a machine, day and shift, their order changed where
 * the job allows, and the board of each machine's load by day. The baseline frozen at release stays: only the live machine
 * and order change. A moved step takes the new machine's time; its allowance and quantities stay as planned. A step done or
 * running is left alone. What changes under a released job after its release (the order's quantity, its stock, a machine or
 * shift taken out of use) stays on it as a warning until it is dealt with: nothing is quietly lost (SAP: MRP exception
 * messages). The plan's history keeps names, as it was at the time.
 */
@Injectable()
export class JobScheduleService {
  constructor(private readonly cards: JobCardService, private readonly audit: AuditService, private readonly standards: OperationStandardsService, private readonly release: JobReleaseService) {}

  private async stepsOf(ctx: Ctx, cardId: string) {
    return ctx.tx.select().from(jobCardOperations).where(eq(jobCardOperations.cardId, cardId)).orderBy(asc(jobCardOperations.liveSeq));
  }

  /** What needs a planner's eye on this job, now: read fresh each time, so it clears itself once dealt with */
  async warningsOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ op: jobCardOperations, machine: machines.name, machineStatus: machines.status, hours: machines.capacityHoursPerDay, shift: shifts.name, shiftStatus: shifts.status }).from(jobCardOperations)
      .leftJoin(machines, eq(machines.id, jobCardOperations.machineId)).leftJoin(shifts, eq(shifts.id, jobCardOperations.plannedShiftId))
      .where(eq(jobCardOperations.cardId, cardId)).orderBy(asc(jobCardOperations.liveSeq));
    const ends = (r: (typeof rows)[number]) => (r.op.plannedDay ? lastDayOf(r.op.plannedDay, minutesOf(r.op), r.hours === null ? null : Math.round(Number(r.hours) * 60)) : null);
    const out = dayWarnings(rows.map((r) => ({ operation: r.op.operation, label: label(r.op.operation), sobId: r.op.sobId, liveSeq: r.op.liveSeq, plannedDay: r.op.plannedDay, endDay: ends(r) })));
    const due = (await this.cards.deliveryOf(ctx, [cardId])).get(cardId);
    const finish = rows.map(ends).filter((d): d is string => !!d).sort().at(-1);
    if (due && finish && finish > due) out.push(`Its last step ends on ${finish}, after its delivery date ${due}`);
    for (const { op, machine, machineStatus, shift, shiftStatus } of rows.filter((r) => r.op.status === 'planned')) {
      if (machine && machineStatus !== 1) out.push(`Step ${op.liveSeq} ${label(op.operation)} is on ${machine}, which is not in use: move it to another machine`);
      if (shift && shiftStatus !== 1) out.push(`Step ${op.liveSeq} ${label(op.operation)} is on the ${shift} shift, which is not in use`);
    }
    for (const o of await this.cards.orderChanges(ctx, cardId)) {
      out.push(o.now > o.madeFor
        ? `${o.number} now asks ${figure(o.now)}, this job was made for ${figure(o.madeFor)}: use the order increase on its SOB`
        : `${o.number} now asks ${figure(o.now)}, this job still makes ${figure(o.madeFor)}: unrelease it to change the job, or go on knowing`);
    }
    const card = await this.cards.get(ctx, cardId);
    for (const s of await this.release.toolsInWork(ctx, card.sheetId)) out.push(`${STEP_KINDS[s.kind as StepKind].label} ${s.number} is still being made (${s.status.replace(/_/g, ' ')}): its step waits for it`);
    for (const t of await this.release.toolsUnmade(ctx, card)) out.push(`${t.label}: not made yet, its step waits for it`);
    const { materials } = await this.cards.materials(ctx, cardId);
    for (const m of materials.filter((x) => x.short > 0)) out.push(`${m.itemName}: ${figure(m.short)} ${m.uom} short for this job`);
    return out;
  }

  /** The plan as a screen holds it: what it warns of, and its version (a change from an older copy is refused) */
  async planOf(ctx: Ctx, cardId: string) {
    const [card] = await ctx.tx.select({ updatedAt: jobCards.updatedAt }).from(jobCards).where(eq(jobCards.id, cardId)).limit(1);
    return { warnings: await this.warningsOf(ctx, cardId), version: card.updatedAt.getTime() };
  }

  /** Who changed the job's plan and released it, newest first */
  async historyOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason, at: changeLog.at, by: users.name }).from(changeLog)
      .leftJoin(users, eq(users.id, changeLog.userId)).where(and(eq(changeLog.docId, cardId), inArray(changeLog.action, ['update', 'transition']))).orderBy(desc(changeLog.seq)).limit(HISTORY);
    const planned = (c: unknown) => /^(Step |status|Hold)/.test((c as { field: string }).field);
    return rows.map((r) => ({ ...r, changes: (r.changes as { field: string; from: unknown; to: unknown }[]).filter(planned) })).filter((r) => r.changes.length);
  }

  /** The released jobs of a plant that need a planner's eye */
  async attention(plantId: string, open: ReadOpen) {
    const jobs = await open((ctx) => ctx.tx.select({ id: jobCards.id, job: documents.number }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(eq(jobCards.plantId, plantId), inArray(documents.status, PLANNABLE))).orderBy(asc(documents.number)));
    const seen = await inBatches(jobs, open, async (ctx, j) => ({ cardId: j.id, job: j.job, warnings: await this.warningsOf(ctx, j.id) }));
    return seen.filter((j) => j.warnings.length);
  }

  private async changed(ctx: Ctx, cardId: string) {
    await this.cards.planChanged(ctx, cardId);
    return { steps: await this.stepsOf(ctx, cardId), ...await this.planOf(ctx, cardId) };
  }

  private async plannable(ctx: Ctx, cardId: string) {
    const card = await this.cards.locked(ctx, cardId);
    if (!PLANNABLE.includes(card.status)) throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only a released job's steps are planned`, 409);
    return card;
  }

  private async todayAt(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    return localToday(c.timeZone);
  }

  /**
   * The machines' hours booked one planner at a time (owner 2026-11-09, the ERP check: two planners planning two jobs
   * at once could book the same hours). A lock per machine, taken in one order so two plans never wait on each other,
   * held until the plan is saved; reading the load after it sees every plan saved before
   */
  private async lockMachines(ctx: Ctx, machineIds: (string | null | undefined)[]) {
    for (const id of [...new Set(machineIds.filter((m): m is string => !!m))].sort()) {
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`machine-plan:${ctx.tenantId}:${id}`}, 0))`);
    }
  }

  /** Move a step to another machine (with a reason), or plan its day and shift */
  async changeStep(ctx: Ctx, cardId: string, stepId: string, input: StepChange) {
    const card = await this.plannable(ctx, cardId);
    const [step] = await ctx.tx.select().from(jobCardOperations).where(and(eq(jobCardOperations.id, stepId), eq(jobCardOperations.cardId, cardId))).limit(1);
    if (!step) throw new DomainError('That step is not on this job', 404);
    await this.lockMachines(ctx, [step.machineId, typeof input.machineId === 'string' ? input.machineId : null]);
    const at = `Step ${step.liveSeq} ${label(step.operation)}`;
    if (step.status !== 'planned') throw new DomainError(`${at} has started: it can't be changed`, 409);
    const set: Partial<typeof jobCardOperations.$inferInsert> = {};
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';

    if (input.machineId !== undefined && input.machineId !== step.machineId) {
      if (!input.machineId) throw new DomainError(`${at}: which machine runs it?`, 422);
      if (reason.length < MIN_REASON) throw new DomainError(`${at}: say why the machine changes (at least ${MIN_REASON} characters)`, 422);
      const [m] = typeof input.machineId === 'string' && UUID.test(input.machineId) ? await ctx.tx.select().from(machines).where(eq(machines.id, input.machineId)).limit(1) : [];
      if (!m || m.plantId !== card.plantId) throw new DomainError(`${at}: that machine is not at this plant`, 422);
      if (m.status !== 1) throw new DomainError(`${at}: ${m.name} is inactive`, 422);
      if (!m.operationKinds.includes(step.operation)) throw new DomainError(`${at}: ${m.name} does not run ${label(step.operation).toLowerCase()}`, 422);
      if (m.outside && !step.mayRunOutside) throw new DomainError(`${at}: this step does not run outside`, 422);
      if (step.colours !== null && m.maxColours !== null && step.colours > m.maxColours) throw new DomainError(`${at}: ${m.name} prints ${m.maxColours} colours at once, this pass has ${step.colours}`, 422);
      const figures = resolveFigures(step.operation as OperationKind, { speedPerHour: m.speedPerHour, makeReadyMinutes: num(m.makeReadyMinutes), makeReadyWaste: m.makeReadyWasteSheets, runningWastePct: num(m.runningWastePct) }, card.plantId, await this.standards.forPlant(ctx, card.plantId));
      const time = timeOf(figures, Number(step.plannedIn));
      Object.assign(set, { runPosition: null, machineId: m.id, outside: m.outside, supplierId: m.supplierId, setupMinutes: time.setupMinutes === null ? null : String(time.setupMinutes), runMinutes: time.runMinutes === null ? null : String(time.runMinutes) });
      const [was] = step.machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, step.machineId)).limit(1) : [];
      changes.push({ field: `${at}: machine`, from: was?.name ?? null, to: m.name });
    }
    const day = input.plannedDay === undefined ? step.plannedDay : input.plannedDay || null;
    if (day !== step.plannedDay) {
      if (day !== null) {
        if (!isDay(day)) throw new DomainError(`${at}: the day is a date (YYYY-MM-DD)`, 422);
        if (day < await this.todayAt(ctx, card.companyId)) throw new DomainError(`${at}: ${day} has passed`, 422);
      }
      set.plannedDay = day;
      set.runPosition = null;
      changes.push({ field: `${at}: day`, from: step.plannedDay, to: day });
    }
    // A shift belongs to a day: no day, no shift
    const shift = day === null ? null : input.plannedShiftId === undefined ? step.plannedShiftId : input.plannedShiftId || null;
    if (input.plannedShiftId && day === null) throw new DomainError(`${at}: choose the day first`, 422);
    if (shift !== step.plannedShiftId) {
      const named = async (id: string | null) => (id ? (await ctx.tx.select({ name: shifts.name }).from(shifts).where(eq(shifts.id, id)).limit(1))[0]?.name ?? null : null);
      if (shift !== null) {
        const [s] = UUID.test(shift) ? await ctx.tx.select().from(shifts).where(eq(shifts.id, shift)).limit(1) : [];
        if (!s || s.plantId !== card.plantId || s.status !== 1) throw new DomainError(`${at}: that shift is not at this plant`, 422);
      }
      set.plannedShiftId = shift;
      changes.push({ field: `${at}: shift`, from: await named(step.plannedShiftId), to: await named(shift) });
    }
    if (!changes.length) return { steps: await this.stepsOf(ctx, cardId), ...await this.planOf(ctx, cardId) };
    await ctx.tx.update(jobCardOperations).set(set).where(eq(jobCardOperations.id, stepId));
    await this.audit.record(ctx, { docType: JC, docId: cardId, action: 'update', changes, reason: reason || undefined });
    return this.changed(ctx, cardId);
  }

  /** The steps in a new order, where the job allows it; a step already started keeps its place */
  async reorder(ctx: Ctx, cardId: string, ids: string[]) {
    await this.plannable(ctx, cardId);
    const steps = await this.stepsOf(ctx, cardId);
    if (!Array.isArray(ids) || ids.length !== steps.length || new Set(ids).size !== steps.length || !steps.every((s) => ids.includes(s.id))) throw new DomainError('Give every step of the job, once', 422);
    const asked = ids.map((id) => steps.find((s) => s.id === id) as (typeof steps)[number]);
    asked.forEach((s, i) => { if (s.status !== 'planned' && s.liveSeq !== i + 1) throw new DomainError(`${label(s.operation)} has started: it stays where it is`, 409); });
    checkOrder(asked.map((s) => ({ operation: s.operation, label: label(s.operation), side: s.side, passNo: s.passNo, sobId: s.sobId, baselineSeq: s.baselineSeq })));
    if (!asked.some((s, i) => s.liveSeq !== i + 1)) return { steps, ...await this.planOf(ctx, cardId) };
    // What moved, by name and order, so two steps of one name can be told apart
    const named = new Map((await this.release.operationsOf(ctx, cardId)).map((o) => [o.id, [o.label, o.sobNumber].filter(Boolean).join(' ')]));
    const moved = asked.flatMap((s, i) => (s.liveSeq === i + 1 ? [] : [{ field: `Step order: ${named.get(s.id)}`, from: s.liveSeq, to: i + 1 }]));
    // One number per step at every moment: first out of the way, then into place
    await ctx.tx.update(jobCardOperations).set({ liveSeq: sql`${jobCardOperations.liveSeq} + 1000` }).where(eq(jobCardOperations.cardId, cardId));
    for (const [i, s] of asked.entries()) await ctx.tx.update(jobCardOperations).set({ liveSeq: i + 1 }).where(eq(jobCardOperations.id, s.id));
    await this.audit.record(ctx, { docType: JC, docId: cardId, action: 'update', changes: moved });
    return this.changed(ctx, cardId);
  }

  /** The days of the job's steps that have none, planned forward from a day (today if none is given) */
  async autoPlan(ctx: Ctx, cardId: string, input: { from?: unknown }) {
    const card = await this.plannable(ctx, cardId);
    const today = await this.todayAt(ctx, card.companyId);
    const from = input.from === undefined || input.from === null || input.from === '' ? today : input.from;
    if (!isDay(from)) throw new DomainError('The day to plan from is a date (YYYY-MM-DD)', 422);
    if (from < today) throw new DomainError(`${from} has passed`, 422);
    const steps = await this.stepsOf(ctx, cardId);
    const ids = [...new Set(steps.map((s) => s.machineId).filter((m): m is string => !!m))];
    await this.lockMachines(ctx, ids);
    const hours = ids.length ? await ctx.tx.select({ id: machines.id, hours: machines.capacityHoursPerDay }).from(machines).where(inArray(machines.id, ids)) : [];
    const capacityOf = (machineId: string | null) => { const h = hours.find((m) => m.id === machineId)?.hours; return h === null || h === undefined ? null : Math.round(Number(h) * 60); };
    // What other jobs already hold on these machines
    const planned = ids.length ? await ctx.tx.select({ op: jobCardOperations }).from(jobCardOperations).innerJoin(documents, eq(documents.id, jobCardOperations.cardId))
      .where(and(inArray(jobCardOperations.machineId, ids), inArray(documents.status, PLANNABLE), inArray(jobCardOperations.status, ['planned', 'in_progress']))) : [];
    const load = new Map<string, number>();
    for (const { op } of planned) {
      if (!op.plannedDay || op.cardId === cardId) continue;
      for (const p of daysOfStep(op.plannedDay, minutesOf(op), capacityOf(op.machineId))) load.set(`${op.machineId}|${p.day}`, (load.get(`${op.machineId}|${p.day}`) ?? 0) + p.minutes);
    }
    const chosen = planForward(steps.map((s) => ({ id: s.id, sobId: s.sobId, machineId: s.machineId, minutes: minutesOf(s), plannedDay: s.plannedDay, open: s.status === 'planned' })), { from, capacityOf, load });
    if (!chosen.size) return { steps, ...await this.planOf(ctx, cardId) };
    for (const [id, day] of chosen) await ctx.tx.update(jobCardOperations).set({ plannedDay: day, runPosition: null }).where(eq(jobCardOperations.id, id));
    await this.audit.record(ctx, { docType: JC, docId: cardId, action: 'update', changes: steps.filter((s) => chosen.has(s.id)).map((s) => ({ field: `Step ${s.liveSeq} ${label(s.operation)}: day`, from: null, to: chosen.get(s.id) })), reason: `Planned forward from ${from}` });
    return this.changed(ctx, cardId);
  }

  /** The order the steps starting on a machine that day run in (SAP: the dispatch sequence), every one of them given */
  async runOrder(ctx: Ctx, plantId: string, input: { machineId?: unknown; day?: unknown; order?: unknown }) {
    if (typeof input.machineId !== 'string' || !UUID.test(input.machineId) || !isDay(input.day)) throw new DomainError('Say which machine and day', 422);
    const ids = Array.isArray(input.order) ? (input.order as string[]) : [];
    const [m] = await ctx.tx.select({ name: machines.name, plantId: machines.plantId }).from(machines).where(eq(machines.id, input.machineId)).limit(1);
    if (!m || m.plantId !== plantId) throw new DomainError('That machine is not at this plant', 404);
    const find = () => ctx.tx.select({ op: jobCardOperations }).from(jobCardOperations).innerJoin(documents, eq(documents.id, jobCardOperations.cardId))
      .where(and(eq(jobCardOperations.machineId, input.machineId as string), eq(jobCardOperations.plannedDay, input.day as string), inArray(documents.status, PLANNABLE), inArray(jobCardOperations.status, ['planned', 'in_progress'])));
    // Their cards one at a time, in one order: two planners can't lock each other out
    const cardIds = [...new Set((await find()).map((r) => r.op.cardId))].sort();
    for (const id of cardIds) await this.cards.locked(ctx, id);
    const steps = (await find()).map((r) => r.op);
    if (ids.length !== steps.length || new Set(ids).size !== steps.length || !steps.every((s) => ids.includes(s.id))) throw new DomainError('This day\'s plan changed: look again and set the order', 409);
    for (const [i, id] of ids.entries()) {
      const s = steps.find((x) => x.id === id) as (typeof steps)[number];
      if (s.runPosition === i + 1) continue;
      await ctx.tx.update(jobCardOperations).set({ runPosition: i + 1 }).where(eq(jobCardOperations.id, id));
      await this.audit.record(ctx, { docType: JC, docId: s.cardId, action: 'update', changes: [{ field: `Step ${s.liveSeq} ${label(s.operation)}: place on ${m.name} on ${input.day}`, from: s.runPosition, to: i + 1 }] });
      await this.cards.planChanged(ctx, s.cardId);
    }
    return { machineId: input.machineId, day: input.day, order: ids };
  }

  /** The plant, to check who may see it */
  async plantOf(ctx: Ctx, plantId: unknown) {
    const [plant] = typeof plantId === 'string' && UUID.test(plantId) ? await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1) : [];
    if (!plant) throw new DomainError('Plant not found', 404);
    return plant;
  }

  /** The machines and shifts a plant plans with */
  async options(ctx: Ctx, plantId: string) {
    const ms = await ctx.tx.select({ id: machines.id, name: machines.name, machineType: machines.machineType, operationKinds: machines.operationKinds, outside: machines.outside, maxColours: machines.maxColours, capacityHoursPerDay: machines.capacityHoursPerDay, status: machines.status })
      .from(machines).where(eq(machines.plantId, plantId)).orderBy(asc(machines.name));
    const ss = await ctx.tx.select({ id: shifts.id, name: shifts.name }).from(shifts).where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1))).orderBy(asc(shifts.startsAt));
    return { machines: ms.map((m) => ({ ...m, capacityHoursPerDay: num(m.capacityHoursPerDay) })), shifts: ss };
  }

  /** The board: each machine's steps and load by day, the steps with no day yet, and the steps whose day went by */
  async board(ctx: Ctx, input: { plantId: string; from: string; to: string }) {
    if (!isDay(input.from) || !isDay(input.to) || input.from > input.to) throw new DomainError('Give the days as from and to (YYYY-MM-DD)', 422);
    const days = daysBetween(input.from, input.to);
    if (days.length > 62) throw new DomainError('The board shows at most 62 days', 422);
    const plant = await this.plantOf(ctx, input.plantId);
    const today = await this.todayAt(ctx, plant.companyId);
    const { machines: ms, shifts: ss } = await this.options(ctx, input.plantId);
    const sob = alias(documents, 'sob');
    const rows = await ctx.tx.select({ op: jobCardOperations, number: documents.number, sobNumber: sob.number, shift: shifts.name, cardChanged: jobCards.updatedAt, held: jobCardHolds.id }).from(jobCardOperations)
      .innerJoin(jobCards, eq(jobCards.id, jobCardOperations.cardId)).innerJoin(documents, eq(documents.id, jobCards.id)).leftJoin(sob, eq(sob.id, jobCardOperations.sobId)).leftJoin(shifts, eq(shifts.id, jobCardOperations.plannedShiftId))
      .leftJoin(jobCardHolds, and(eq(jobCardHolds.cardId, jobCards.id), isNull(jobCardHolds.resumedAt)))
      .where(and(eq(jobCards.plantId, input.plantId), inArray(documents.status, PLANNABLE), inArray(jobCardOperations.status, ['planned', 'in_progress']))).orderBy(asc(documents.number), asc(jobCardOperations.liveSeq));
    const due = await this.cards.deliveryOf(ctx, [...new Set(rows.map((r) => r.op.cardId))]);
    const shown = rows.map(({ op, number, sobNumber, shift, cardChanged, held }) => ({
      id: op.id, cardId: op.cardId, version: cardChanged.getTime(), job: number, seq: op.liveSeq, colours: op.colours, mayRunOutside: op.mayRunOutside, runPosition: op.runPosition, onHold: !!held, deliveryDate: due.get(op.cardId) ?? null, operation: op.operation, label: label(op.operation), side: op.side, sobNumber, machineId: op.machineId, plannedDay: op.plannedDay,
      plannedShiftId: op.plannedShiftId, shift, minutes: minutesOf(op), plannedIn: Number(op.plannedIn), unitIn: op.unitIn,
    }));
    const hoursOf = new Map(ms.map((m) => [m.id, m.capacityHoursPerDay === null ? null : Math.round(m.capacityHoursPerDay * 60)]));
    // A long step shows on each day it runs, with that day's share of its time
    const placed = shown.flatMap((s) => (s.plannedDay ? daysOfStep(s.plannedDay, s.minutes, hoursOf.get(s.machineId as string) ?? null).map((p, i, all) => ({ ...s, day: p.day, totalMinutes: s.minutes, minutes: p.minutes, part: all.length > 1 ? { at: i + 1, of: all.length } : null })) : []));
    const running = (s: (typeof placed)[number]) => (s.part && s.part.at > 1 ? 0 : 1);
    const inOrder = (a: (typeof placed)[number], b: (typeof placed)[number]) => running(a) - running(b) || (a.runPosition ?? 1e9) - (b.runPosition ?? 1e9) || String(a.job).localeCompare(String(b.job)) || a.seq - b.seq;
    return {
      from: input.from, to: input.to, today, days, shifts: ss,
      // A machine taken out of use still shows while a job's step sits on it
      machines: ms.filter((m) => m.status === 1 || shown.some((s) => s.machineId === m.id)).map((m) => {
        const capacity = m.capacityHoursPerDay === null ? null : Math.round(m.capacityHoursPerDay * 60);
        return {
          id: m.id, name: m.name, outside: m.outside, plain: m.machineType === WORK_AREA_TYPE, active: m.status === 1, capacityMinutes: capacity, operationKinds: m.operationKinds, maxColours: m.maxColours, ...machineGroupOf(m),
          days: days.map((day) => {
            const steps = placed.filter((s) => s.machineId === m.id && s.day === day).sort(inOrder);
            const minutes = steps.reduce((t, s) => t + s.minutes, 0);
            return { day, minutes, over: capacity !== null && minutes > capacity, steps };
          }),
        };
      }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)),
      unscheduled: shown.filter((s) => !s.plannedDay),
      late: shown.filter((s) => s.plannedDay && s.plannedDay < today),
    };
  }
}
