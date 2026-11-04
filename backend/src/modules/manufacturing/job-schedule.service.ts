import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { companies, documents, jobCardOperations, jobCards, machines, plants, shifts } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { resolveFigures } from '../masters/domain/standard-values';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { timeOf } from '../production/domain/operations-plan';
import { JC } from '../production/production-types';
import { JobCardService } from '../production/job-card.service';
import { checkOrder, dayWarnings, daysBetween, isDay, minutesOf } from './domain/schedule-rules';

/** A job's steps can be planned once released, until its production is over */
const PLANNABLE = ['released', 'in_production'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const label = (operation: string) => OPERATION_KINDS[operation as OperationKind].label;
const num = (v: string | null) => (v === null ? null : Number(v));
export interface StepChange { machineId?: string | null; plannedDay?: string | null; plannedShiftId?: string | null; reason?: unknown }

/**
 * The schedule (M1d; spec D3, E10): a released job's steps planned on a machine, day and shift, their order changed where
 * the job allows, and the board of each machine's load by day. The baseline frozen at release stays: only the live machine
 * and order change. A moved step takes the new machine's time; its allowance and quantities stay as planned. A step done or
 * running is left alone.
 */
@Injectable()
export class JobScheduleService {
  constructor(private readonly cards: JobCardService, private readonly audit: AuditService, private readonly standards: OperationStandardsService) {}

  private async stepsOf(ctx: Ctx, cardId: string) {
    return ctx.tx.select().from(jobCardOperations).where(eq(jobCardOperations.cardId, cardId)).orderBy(asc(jobCardOperations.liveSeq));
  }

  /** Its steps planned before the ones they wait for */
  async warningsOf(ctx: Ctx, cardId: string) {
    return dayWarnings((await this.stepsOf(ctx, cardId)).map((s) => ({ operation: s.operation, label: label(s.operation), sobId: s.sobId, liveSeq: s.liveSeq, plannedDay: s.plannedDay })));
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

  /** Move a step to another machine (with a reason), or plan its day and shift */
  async changeStep(ctx: Ctx, cardId: string, stepId: string, input: StepChange) {
    const card = await this.plannable(ctx, cardId);
    const [step] = await ctx.tx.select().from(jobCardOperations).where(and(eq(jobCardOperations.id, stepId), eq(jobCardOperations.cardId, cardId))).limit(1);
    if (!step) throw new DomainError('That step is not on this job', 404);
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
      Object.assign(set, { machineId: m.id, outside: m.outside, supplierId: m.supplierId, setupMinutes: time.setupMinutes === null ? null : String(time.setupMinutes), runMinutes: time.runMinutes === null ? null : String(time.runMinutes) });
      changes.push({ field: `${at}: machine`, from: step.machineId, to: m.id });
    }
    const day = input.plannedDay === undefined ? step.plannedDay : input.plannedDay || null;
    if (day !== step.plannedDay) {
      if (day !== null) {
        if (!isDay(day)) throw new DomainError(`${at}: the day is a date (YYYY-MM-DD)`, 422);
        if (day < await this.todayAt(ctx, card.companyId)) throw new DomainError(`${at}: ${day} has passed`, 422);
      }
      set.plannedDay = day;
      changes.push({ field: `${at}: day`, from: step.plannedDay, to: day });
    }
    // A shift belongs to a day: no day, no shift
    const shift = day === null ? null : input.plannedShiftId === undefined ? step.plannedShiftId : input.plannedShiftId || null;
    if (input.plannedShiftId && day === null) throw new DomainError(`${at}: choose the day first`, 422);
    if (shift !== step.plannedShiftId) {
      if (shift !== null) {
        const [s] = UUID.test(shift) ? await ctx.tx.select().from(shifts).where(eq(shifts.id, shift)).limit(1) : [];
        if (!s || s.plantId !== card.plantId || s.status !== 1) throw new DomainError(`${at}: that shift is not at this plant`, 422);
      }
      set.plannedShiftId = shift;
      changes.push({ field: `${at}: shift`, from: step.plannedShiftId, to: shift });
    }
    if (changes.length) {
      await ctx.tx.update(jobCardOperations).set(set).where(eq(jobCardOperations.id, stepId));
      await this.audit.record(ctx, { docType: JC, docId: cardId, action: 'update', changes, reason: reason || undefined });
    }
    return { steps: await this.stepsOf(ctx, cardId), warnings: await this.warningsOf(ctx, cardId) };
  }

  /** The steps in a new order, where the job allows it; a step already started keeps its place */
  async reorder(ctx: Ctx, cardId: string, ids: string[]) {
    await this.plannable(ctx, cardId);
    const steps = await this.stepsOf(ctx, cardId);
    if (!Array.isArray(ids) || ids.length !== steps.length || new Set(ids).size !== steps.length || !steps.every((s) => ids.includes(s.id))) throw new DomainError('Give every step of the job, once', 422);
    const asked = ids.map((id) => steps.find((s) => s.id === id) as (typeof steps)[number]);
    asked.forEach((s, i) => { if (s.status !== 'planned' && s.liveSeq !== i + 1) throw new DomainError(`${label(s.operation)} has started: it stays where it is`, 409); });
    checkOrder(asked.map((s) => ({ operation: s.operation, label: label(s.operation), side: s.side, passNo: s.passNo, sobId: s.sobId, baselineSeq: s.baselineSeq })));
    if (asked.some((s, i) => s.liveSeq !== i + 1)) {
      for (const [i, s] of asked.entries()) if (s.liveSeq !== i + 1) await ctx.tx.update(jobCardOperations).set({ liveSeq: i + 1 }).where(eq(jobCardOperations.id, s.id));
      await this.audit.record(ctx, { docType: JC, docId: cardId, action: 'update', changes: [{ field: 'Step order', from: steps.map((s) => label(s.operation)), to: asked.map((s) => label(s.operation)) }] });
    }
    return { steps: await this.stepsOf(ctx, cardId), warnings: await this.warningsOf(ctx, cardId) };
  }

  /** The plant, to check who may see it */
  async plantOf(ctx: Ctx, plantId: unknown) {
    const [plant] = typeof plantId === 'string' && UUID.test(plantId) ? await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1) : [];
    if (!plant) throw new DomainError('Plant not found', 404);
    return plant;
  }

  /** The machines and shifts a plant plans with */
  async options(ctx: Ctx, plantId: string) {
    const ms = await ctx.tx.select({ id: machines.id, name: machines.name, operationKinds: machines.operationKinds, outside: machines.outside, maxColours: machines.maxColours, capacityHoursPerDay: machines.capacityHoursPerDay, status: machines.status })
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
    const rows = await ctx.tx.select({ op: jobCardOperations, number: documents.number, sobNumber: sob.number }).from(jobCardOperations)
      .innerJoin(jobCards, eq(jobCards.id, jobCardOperations.cardId)).innerJoin(documents, eq(documents.id, jobCards.id)).leftJoin(sob, eq(sob.id, jobCardOperations.sobId))
      .where(and(eq(jobCards.plantId, input.plantId), inArray(documents.status, PLANNABLE), inArray(jobCardOperations.status, ['planned', 'in_progress']))).orderBy(asc(documents.number), asc(jobCardOperations.liveSeq));
    const shown = rows.map(({ op, number, sobNumber }) => ({
      id: op.id, cardId: op.cardId, job: number, seq: op.liveSeq, operation: op.operation, label: label(op.operation), side: op.side, sobNumber, machineId: op.machineId, plannedDay: op.plannedDay,
      plannedShiftId: op.plannedShiftId, shift: ss.find((s) => s.id === op.plannedShiftId)?.name ?? null, minutes: minutesOf(op), plannedIn: Number(op.plannedIn), unitIn: op.unitIn,
    }));
    return {
      from: input.from, to: input.to, today, days, shifts: ss,
      // A machine taken out of use still shows while a job's step sits on it
      machines: ms.filter((m) => m.status === 1 || shown.some((s) => s.machineId === m.id)).map((m) => {
        const capacity = m.capacityHoursPerDay === null ? null : Math.round(m.capacityHoursPerDay * 60);
        return {
          id: m.id, name: m.name, outside: m.outside, active: m.status === 1, capacityMinutes: capacity,
          days: days.map((day) => {
            const steps = shown.filter((s) => s.machineId === m.id && s.plannedDay === day);
            const minutes = steps.reduce((t, s) => t + s.minutes, 0);
            return { day, minutes, over: capacity !== null && minutes > capacity, steps };
          }),
        };
      }),
      unscheduled: shown.filter((s) => !s.plannedDay),
      late: shown.filter((s) => s.plannedDay && s.plannedDay < today),
    };
  }
}
