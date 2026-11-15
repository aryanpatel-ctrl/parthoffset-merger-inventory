import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { addDays, fromLocalDateTime, localToday, toLocalDateTime } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, downtimeEntries, machines, operationCards, plantHolidays, plants, reasons, shifts } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { Booking, Calendar, endAfter, firstFree, snap, windowsOf } from './domain/machine-calendar';

/** The setting (F12): the plant's working days, 0 Sunday … 6 Saturday */
export const WORKING_DAYS = 'manufacturing.working_days';
/** The setting (F12; ERPNext: capacity planning on): a job's steps are booked on their machines at its submit */
export const PLAN_ON_SUBMIT = 'manufacturing.plan_on_submit';
/** How far ahead a booking is looked for (ERPNext: Capacity Planning For (Days)) */
const HORIZON_DAYS = 120;
const MINUTE = 60_000;

/**
 * Machine planning (backend/docs/manufacturing-erp-flow.md F12; ERPNext: capacity planning, the Workstation's working
 * hours, the Holiday List and the Job Card calendar): a job's steps booked on their machines one after another, each in
 * its machine's working time and never over another booking of it (a machine runs one card at a time); a card booked by
 * hand; the board of each machine (its bookings, its downtime, its working time); a plant's holidays
 */
@Injectable()
export class MachinePlanningService {
  constructor(private readonly settings: SettingsService) {}

  private async plantOf(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** The plant's calendar: its active shifts, its working days (the setting), its holidays */
  async calendarOf(ctx: Ctx, plantId: string): Promise<Calendar & { timeZone: string }> {
    const plant = await this.plantOf(ctx, plantId);
    const rows = await ctx.tx.select({ startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts).where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1)));
    const days = (await this.settings.get<number[]>(ctx, WORKING_DAYS, { companyId: plant.companyId, plantId })).value ?? [1, 2, 3, 4, 5, 6];
    const holidays = (await ctx.tx.select({ day: plantHolidays.day }).from(plantHolidays).where(eq(plantHolidays.plantId, plantId))).map((h) => String(h.day));
    return {
      timeZone: plant.timeZone, shifts: rows.map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5) })), workingDays: days, holidays,
      midnightOf: (day) => (fromLocalDateTime(`${day}T00:00`, plant.timeZone) as Date).getTime(),
    };
  }

  /** The machine's bookings (its live cards'), but these cards' */
  private async bookingsOf(ctx: Ctx, machineId: string, except: string[]): Promise<(Booking & { id: string })[]> {
    const rows = await ctx.tx.select({ id: operationCards.id, from: operationCards.plannedStart, to: operationCards.plannedEnd }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(eq(operationCards.machineId, machineId), isNotNull(operationCards.plannedStart), ne(documents.status, 'cancelled'), except.length ? notInArray(operationCards.id, except) : undefined));
    return rows.map((r) => ({ id: r.id, from: (r.from as Date).getTime(), to: (r.to as Date).getTime() }));
  }

  private minutesOf(op: { setupMinutes: string | null; runMinutes: string | null }) {
    return Math.ceil(Number(op.setupMinutes ?? 0) + Number(op.runMinutes ?? 0));
  }

  /**
   * The job's steps not started yet booked on their machines (ERPNext: the Work Order's capacity planning at its submit):
   * in their order, each no earlier than `from` (none: now) and the end of the step before it, at its machine's first
   * free working time. A step with no machine, outside, or with no planned minutes is not booked, said. Booked again:
   * those steps' bookings are made anew
   */
  async planJob(ctx: Ctx, cardId: string, input: { from?: string | null } = {}) {
    const cards = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .where(and(eq(operationCards.cardId, cardId), eq(operationCards.kind, 'step'), ne(documents.status, 'cancelled'),
        sql`exists (select 1 from job_card_submissions s where s.id = ${operationCards.submissionId} and s.withdrawn_at is null)`))
      .orderBy(asc(operationCards.seq));
    if (!cards.length) throw new DomainError('The job has no Operation Cards: submit it to production first', 409);
    const cal = await this.calendarOf(ctx, cards[0].op.plantId);
    const fromAt = input.from ? (fromLocalDateTime(input.from, cal.timeZone) ?? new Date(input.from)) : new Date();
    if (Number.isNaN(fromAt.getTime())) throw new DomainError('From: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const windows = windowsOf(cal, localToday(cal.timeZone, fromAt), HORIZON_DAYS);
    const replanned = cards.filter((c) => c.status === 'open').map((c) => c.op.id);
    let after = fromAt.getTime();
    const booked: { id: string; number: string; machineName: string | null; from: string; to: string }[] = [];
    const skipped: { number: string; why: string }[] = [];
    for (const c of cards) {
      // A step started keeps what it has; the next one comes after its booking
      if (c.status !== 'open') {
        if (c.op.plannedEnd) after = Math.max(after, c.op.plannedEnd.getTime());
        continue;
      }
      const label = `${c.number} (${OPERATION_KINDS[c.op.operation as OperationKind]?.label ?? c.op.operation})`;
      const minutes = this.minutesOf(c.op);
      const why = c.op.outside ? 'done outside (job work)' : !c.op.machineId ? 'no workstation' : minutes <= 0 ? 'no planned minutes' : null;
      if (why) {
        await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null }).where(eq(operationCards.id, c.op.id));
        skipped.push({ number: label, why });
        continue;
      }
      const slot = firstFree(windows, await this.bookingsOf(ctx, c.op.machineId as string, replanned), after, minutes);
      if (!slot) { skipped.push({ number: label, why: `no free time on ${c.machineName} within ${HORIZON_DAYS} days` }); continue; }
      await ctx.tx.update(operationCards).set({ plannedStart: new Date(slot.from), plannedEnd: new Date(slot.to), bookedBy: ctx.userId, bookedAt: new Date() }).where(eq(operationCards.id, c.op.id));
      // Booked now: the job's next steps meet it
      replanned.splice(replanned.indexOf(c.op.id), 1);
      booked.push({ id: c.op.id, number: c.number as string, machineName: c.machineName, from: toLocalDateTime(new Date(slot.from), cal.timeZone), to: toLocalDateTime(new Date(slot.to), cal.timeZone) });
      after = slot.to;
    }
    return { booked, skipped };
  }

  /** One card booked by hand from `start` (local): its minutes of its machine's working time, never over another booking */
  async bookCard(ctx: Ctx, opcId: string, input: { start?: string | null }) {
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}: it is booked no more`, 409);
    if (!c.op.machineId) throw new DomainError(`${c.number} has no workstation to book it on`, 422);
    const minutes = Math.max(1, this.minutesOf(c.op));
    const cal = await this.calendarOf(ctx, c.op.plantId);
    const start = input.start ? fromLocalDateTime(input.start, cal.timeZone) : null;
    if (!start) throw new DomainError('Start: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const windows = windowsOf(cal, localToday(cal.timeZone, start), HORIZON_DAYS);
    if (snap(windows, start.getTime()) !== start.getTime()) throw new DomainError(`${input.start?.replace('T', ' ')} is not ${c.machineName}'s working time (its shifts, working days and holidays)`, 422);
    const end = endAfter(windows, start.getTime(), minutes) as number;
    const clash = (await this.bookingsOf(ctx, c.op.machineId, [opcId])).find((b) => b.from < end && b.to > start.getTime());
    if (clash) {
      const [other] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, clash.id)).limit(1);
      throw new DomainError(`${c.machineName} is booked then for ${other?.number}: from ${toLocalDateTime(new Date(clash.from), cal.timeZone).replace('T', ' ')} to ${toLocalDateTime(new Date(clash.to), cal.timeZone).replace('T', ' ')}`, 409);
    }
    await ctx.tx.update(operationCards).set({ plannedStart: start, plannedEnd: new Date(end), bookedBy: ctx.userId, bookedAt: new Date() }).where(eq(operationCards.id, opcId));
    return { number: c.number, from: toLocalDateTime(start, cal.timeZone), to: toLocalDateTime(new Date(end), cal.timeZone) };
  }

  /** A card's booking taken off */
  async unbook(ctx: Ctx, opcId: string) {
    await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null }).where(eq(operationCards.id, opcId));
  }

  /**
   * The machine board (ERPNext: the Job Card calendar and Gantt): from a local day, `days` of them (1–14), each active
   * machine of the plants with its bookings, its downtime and its working time
   */
  async board(ctx: Ctx, input: { plantIds: string[]; from?: string | null; days?: number }) {
    if (!input.plantIds.length) return { from: null, to: null, days: 0, now: null, windows: [], holidays: [], machines: [] };
    const cal = await this.calendarOf(ctx, input.plantIds[0]);
    const today = localToday(cal.timeZone);
    const from = input.from && /^\d{4}-\d{2}-\d{2}$/.test(input.from) ? input.from : today;
    const days = Math.min(14, Math.max(1, Math.floor(input.days ?? 7)));
    const start = new Date(cal.midnightOf(from));
    const end = new Date(cal.midnightOf(addDays(from, days)));
    const list = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId }).from(machines)
      .where(and(inArray(machines.plantId, input.plantIds), eq(machines.status, 1))).orderBy(asc(machines.name));
    const ids = list.map((m) => m.id);
    const cards = ids.length ? await ctx.tx.select({
      id: operationCards.id, machineId: operationCards.machineId, number: documents.number, status: documents.status, operation: operationCards.operation, kind: operationCards.kind,
      from: operationCards.plannedStart, to: operationCards.plannedEnd, jobId: operationCards.cardId, jobNumber: sql<string>`(select number from documents jd where jd.id = ${operationCards.cardId})`,
    }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(inArray(operationCards.machineId, ids), ne(documents.status, 'cancelled'), isNotNull(operationCards.plannedStart), lt(operationCards.plannedStart, end), gte(operationCards.plannedEnd, start)))
      .orderBy(asc(operationCards.plannedStart)) : [];
    const down = ids.length ? await ctx.tx.select({ id: downtimeEntries.id, machineId: downtimeEntries.machineId, number: documents.number, from: downtimeEntries.fromAt, to: downtimeEntries.toAt, reason: reasons.label })
      .from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .where(and(inArray(downtimeEntries.machineId, ids), ne(documents.status, 'cancelled'), lt(downtimeEntries.fromAt, end), sql`coalesce(${downtimeEntries.toAt}, now()) > ${start.toISOString()}::timestamptz`)) : [];
    const local = (d: Date) => toLocalDateTime(d, cal.timeZone);
    const windows = windowsOf(cal, from, days).filter((w) => w.to > start.getTime() && w.from < end.getTime())
      .map((w) => ({ from: local(new Date(Math.max(w.from, start.getTime()))), to: local(new Date(Math.min(w.to, end.getTime()))) }));
    const holidays = await ctx.tx.select({ id: plantHolidays.id, day: plantHolidays.day, name: plantHolidays.name }).from(plantHolidays)
      .where(inArray(plantHolidays.plantId, input.plantIds)).orderBy(asc(plantHolidays.day));
    return {
      from, to: addDays(from, days - 1), days, now: local(new Date()), windows, holidays: holidays.map((h) => ({ ...h, day: String(h.day) })),
      machines: list.map((m) => ({
        id: m.id, name: m.name,
        bookings: cards.filter((c) => c.machineId === m.id).map((c) => ({
          id: c.id, number: c.number, status: c.status, kind: c.kind, jobId: c.jobId, jobNumber: c.jobNumber, operation: OPERATION_KINDS[c.operation as OperationKind]?.label ?? c.operation,
          from: local(c.from as Date), to: local(c.to as Date),
        })),
        downtime: down.filter((d) => d.machineId === m.id).map((d) => ({ id: d.id, number: d.number, reason: d.reason, from: local(d.from), to: d.to ? local(d.to) : null })),
        bookedMinutes: Math.round(cards.filter((c) => c.machineId === m.id).reduce((t, c) => t + (Math.min((c.to as Date).getTime(), end.getTime()) - Math.max((c.from as Date).getTime(), start.getTime())), 0) / MINUTE),
      })),
    };
  }

  /** A holiday of the plant: its machines work no shift that day */
  async addHoliday(ctx: Ctx, plantId: string, input: { day?: string | null; name?: string | null }) {
    await this.plantOf(ctx, plantId);
    const day = String(input.day ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new DomainError('Give the day (YYYY-MM-DD)', 422);
    const name = String(input.name ?? '').trim();
    if (!name) throw new DomainError('Give the holiday a name', 422);
    const [taken] = await ctx.tx.select({ name: plantHolidays.name }).from(plantHolidays).where(and(eq(plantHolidays.plantId, plantId), eq(plantHolidays.day, day))).limit(1);
    if (taken) throw new DomainError(`${day} is already a holiday (${taken.name})`, 409);
    const [h] = await ctx.tx.insert(plantHolidays).values({ tenantId: ctx.tenantId, plantId, day, name: name.slice(0, 100), createdBy: ctx.userId }).returning();
    return { id: h.id, day: String(h.day), name: h.name };
  }

  async removeHoliday(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select({ plantId: plantHolidays.plantId }).from(plantHolidays).where(eq(plantHolidays.id, id)).limit(1);
    if (!h) throw new DomainError('Holiday not found', 404);
    await ctx.tx.delete(plantHolidays).where(eq(plantHolidays.id, id));
    return { plantId: h.plantId };
  }

  /** A holiday's plant (for the rights) */
  async holidayPlant(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select({ plantId: plantHolidays.plantId }).from(plantHolidays).where(eq(plantHolidays.id, id)).limit(1);
    if (!h) throw new DomainError('Holiday not found', 404);
    return h.plantId;
  }
}
