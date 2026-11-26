import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { addDays, fromLocalDateTime, localToday, toLocalDateTime } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, downtimeEntries, machineWorkingHours, machines, operationCards, plantHolidays, plants, reasons, shifts } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { Booking, Calendar, Shift, endAfter, firstFree, snap, windowsOf } from './domain/machine-calendar';
import { OperationTypesService } from '../masters/operation-types.service';
import { sourceOf } from './domain/step-flow';

/** The setting (F12): the plant's working days, 0 Sunday … 6 Saturday */
export const WORKING_DAYS = 'manufacturing.working_days';
/** The setting (F12; ERPNext: capacity planning on): a job's steps are booked on their machines at its submit */
export const PLAN_ON_SUBMIT = 'manufacturing.plan_on_submit';
/** Owner 2026-11-23: a job sent to production asks the store for the floor items the Production Floor lacks (a draft transfer) */
export const FLOOR_SUPPLY_ON_SUBMIT = 'manufacturing.floor_supply_on_submit';
/** The setting (ERPNext: Time Between Operations (Mins)): the gap a job's next step is booked after the one it takes from */
export const MINS_BETWEEN_OPERATIONS = 'manufacturing.mins_between_operations';
/** The setting (ERPNext: Allow Overtime): booking ignores the working hours, a card runs round the clock */
export const ALLOW_OVERTIME = 'manufacturing.allow_overtime';
/** The setting (ERPNext: Allow Production on Holidays): holidays and the days off are worked */
export const PRODUCTION_ON_HOLIDAYS = 'manufacturing.production_on_holidays';
/** The setting (ERPNext: Capacity Planning For (Days)): how far ahead a booking is looked for */
export const PLANNING_DAYS = 'manufacturing.capacity_planning_days';
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MINUTE = 60_000;

/**
 * Machine planning (backend/docs/manufacturing-erp-flow.md F12; ERPNext: capacity planning, the Workstation's working
 * hours, the Holiday List and the Job Card calendar): a job's steps booked on their machines one after another, each in
 * its machine's working time and never over another booking of it (a machine runs one card at a time); a card booked by
 * hand; the board of each machine (its bookings, its downtime, its working time); a plant's holidays
 */
@Injectable()
export class MachinePlanningService {
  constructor(private readonly settings: SettingsService, private readonly opTypes: OperationTypesService) {}

  private async plantOf(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  /** The planning settings at the plant */
  async rulesOf(ctx: Ctx, plantId: string) {
    const plant = await this.plantOf(ctx, plantId);
    const scope = { companyId: plant.companyId, plantId };
    const get = async <T>(key: string, fallback: T) => (await this.settings.get<T>(ctx, key, scope)).value ?? fallback;
    return {
      gapMinutes: Math.max(0, Number(await get<number>(MINS_BETWEEN_OPERATIONS, 10))),
      overtime: (await get<boolean>(ALLOW_OVERTIME, false)) === true,
      onHolidays: (await get<boolean>(PRODUCTION_ON_HOLIDAYS, false)) === true,
      days: Math.min(366, Math.max(1, Math.floor(Number(await get<number>(PLANNING_DAYS, 30))))),
    };
  }

  /** A machine's own working hours (none: its plant's shifts) */
  async hoursOf(ctx: Ctx, machineId: string): Promise<Shift[]> {
    const rows = await ctx.tx.select({ startsAt: machineWorkingHours.startsAt, endsAt: machineWorkingHours.endsAt }).from(machineWorkingHours)
      .where(eq(machineWorkingHours.machineId, machineId)).orderBy(asc(machineWorkingHours.startsAt));
    return rows.map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5) }));
  }

  /**
   * The calendar a machine works (none: the plant's): its own hours, or the plant's active shifts; the working days (the
   * setting) less the plant's holidays. Overtime allowed: round the clock. Production on holidays: every day
   */
  async calendarOf(ctx: Ctx, plantId: string, machineId?: string | null): Promise<Calendar & { timeZone: string; ownHours: boolean }> {
    const plant = await this.plantOf(ctx, plantId);
    const rules = await this.rulesOf(ctx, plantId);
    const own = machineId ? await this.hoursOf(ctx, machineId) : [];
    const plantShifts = own.length ? [] : (await ctx.tx.select({ startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts).where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1))))
      .map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5) }));
    const days = (await this.settings.get<number[]>(ctx, WORKING_DAYS, { companyId: plant.companyId, plantId })).value ?? [1, 2, 3, 4, 5, 6];
    const holidays = (await ctx.tx.select({ day: plantHolidays.day }).from(plantHolidays).where(eq(plantHolidays.plantId, plantId))).map((h) => String(h.day));
    return {
      timeZone: plant.timeZone, ownHours: own.length > 0,
      shifts: rules.overtime ? [] : own.length ? own : plantShifts,
      workingDays: rules.onHolidays ? [0, 1, 2, 3, 4, 5, 6] : days, holidays: rules.onHolidays ? [] : holidays,
      midnightOf: (day) => (fromLocalDateTime(`${day}T00:00`, plant.timeZone) as Date).getTime(),
    };
  }

  /**
   * A machine's working hours set (ERPNext: the Workstation's Working Hours table), all at once: each "HH:mm"–"HH:mm"
   * (one ending before it starts runs past midnight), none over another. None: it works its plant's shifts
   */
  async setHours(ctx: Ctx, machineId: string, input: { hours?: { startsAt?: unknown; endsAt?: unknown }[] | null }) {
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    const rows = (input.hours ?? []).map((h, i) => {
      const startsAt = String(h?.startsAt ?? '').trim().slice(0, 5);
      const endsAt = String(h?.endsAt ?? '').trim().slice(0, 5);
      if (!HHMM.test(startsAt) || !HHMM.test(endsAt)) throw new DomainError(`Row ${i + 1}: give the from and to times (HH:mm)`, 422);
      if (startsAt === endsAt) throw new DomainError(`Row ${i + 1}: from and to are the same time`, 422);
      return { startsAt, endsAt };
    });
    if (rows.length > 6) throw new DomainError('At most 6 working-hour rows a machine', 422);
    // Minutes of a day each row covers (one past midnight wraps)
    const span = (r: Shift) => {
      const a = Number(r.startsAt.slice(0, 2)) * 60 + Number(r.startsAt.slice(3));
      let b = Number(r.endsAt.slice(0, 2)) * 60 + Number(r.endsAt.slice(3));
      if (b <= a) b += 24 * 60;
      return [a, b];
    };
    for (let i = 0; i < rows.length; i += 1) {
      for (let k = i + 1; k < rows.length; k += 1) {
        const [a1, b1] = span(rows[i]);
        const [a2, b2] = span(rows[k]);
        const meets = (x1: number, y1: number, x2: number, y2: number) => x1 < y2 && x2 < y1;
        if (meets(a1, b1, a2, b2) || meets(a1 + 1440, b1 + 1440, a2, b2) || meets(a1, b1, a2 + 1440, b2 + 1440)) {
          throw new DomainError(`Rows ${i + 1} and ${k + 1} overlap (${rows[i].startsAt}–${rows[i].endsAt}, ${rows[k].startsAt}–${rows[k].endsAt})`, 422);
        }
      }
    }
    await ctx.tx.delete(machineWorkingHours).where(eq(machineWorkingHours.machineId, machineId));
    if (rows.length) await ctx.tx.insert(machineWorkingHours).values(rows.map((r) => ({ tenantId: ctx.tenantId, machineId, startsAt: r.startsAt, endsAt: r.endsAt, createdBy: ctx.userId })));
    return { id: m.id, name: m.name, plantId: m.plantId, hours: await this.hoursOf(ctx, machineId) };
  }

  /** A machine's plant (for the rights) */
  async machinePlant(ctx: Ctx, machineId: string) {
    const [m] = await ctx.tx.select({ plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    return m.plantId;
  }

  /** What else holds the machine: its downtime (one not ended holds it up to now) */
  private async downOf(ctx: Ctx, machineId: string): Promise<Booking[]> {
    const rows = await ctx.tx.select({ from: downtimeEntries.fromAt, to: downtimeEntries.toAt }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .where(and(eq(downtimeEntries.machineId, machineId), ne(documents.status, 'cancelled')));
    const now = Date.now();
    return rows.map((r) => ({ from: r.from.getTime(), to: r.to ? r.to.getTime() : now })).filter((b) => b.to > b.from);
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
   * The job's steps not started yet booked on their machines (ERPNext: the Work Order's capacity planning at its submit).
   * Each no earlier than `from` (none: now), nor than the end of the step it takes from plus the minutes between
   * operations (so a gang job's products, each taking from the sheets, run side by side), at its machine's first free
   * working time: its own hours or the plant's shifts, its working days less holidays, never over another booking or
   * its downtime. A step with no machine, outside, or with no planned minutes is not booked, said; the steps after it
   * follow the one before it. Booked again: those steps' bookings are made anew
   */
  async planJob(ctx: Ctx, cardId: string, input: { from?: string | null } = {}) {
    const kinds = await this.opTypes.catalogue(ctx);
    const cards = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .where(and(eq(operationCards.cardId, cardId), eq(operationCards.kind, 'step'), ne(documents.status, 'cancelled'),
        sql`exists (select 1 from job_card_submissions s where s.id = ${operationCards.submissionId} and s.withdrawn_at is null)`))
      .orderBy(asc(operationCards.seq));
    if (!cards.length) throw new DomainError('The job has no Operation Cards: submit it to production first', 409);
    const plantId = cards[0].op.plantId;
    const rules = await this.rulesOf(ctx, plantId);
    const tz = (await this.calendarOf(ctx, plantId)).timeZone;
    const fromAt = input.from ? (fromLocalDateTime(input.from, tz) ?? new Date(input.from)) : new Date();
    if (Number.isNaN(fromAt.getTime())) throw new DomainError('From: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const fromDay = localToday(tz, fromAt);
    // Each machine's working time, read once
    const windowsByMachine = new Map<string, ReturnType<typeof windowsOf>>();
    const windowsFor = async (machineId: string) => {
      if (!windowsByMachine.has(machineId)) windowsByMachine.set(machineId, windowsOf(await this.calendarOf(ctx, plantId, machineId), fromDay, rules.days));
      return windowsByMachine.get(machineId) as ReturnType<typeof windowsOf>;
    };
    const steps = cards.map((c) => ({ id: c.op.id, seq: c.op.seq, sobId: c.op.sobId, plannedIn: 0, allowance: 0, plannedOut: 0, good: 0, waste: 0, notAccounted: 0, final: false }));
    const replanned = cards.filter((c) => c.status === 'open').map((c) => c.op.id);
    const gap = rules.gapMinutes * MINUTE;
    // When each step's work is done, for the steps that take from it (null: nothing known, the job's start)
    const doneAt = new Map<string, number | null>();
    const readyAfter = (stepId: string): number => {
      const source = sourceOf(steps, steps.find((x) => x.id === stepId) as (typeof steps)[number]);
      if (!source) return fromAt.getTime();
      const end = doneAt.get(source.id);
      return end === null || end === undefined ? readyAfter(source.id) : Math.max(fromAt.getTime(), end + gap);
    };
    const booked: { id: string; number: string; machineName: string | null; from: string; to: string }[] = [];
    const skipped: { number: string; why: string }[] = [];
    for (const c of cards) {
      // A step started keeps what it has; the steps taking from it come after its booking
      if (c.status !== 'open') {
        doneAt.set(c.op.id, c.op.plannedEnd ? c.op.plannedEnd.getTime() : null);
        continue;
      }
      const label = `${c.number} (${kinds.label(c.op.operation)})`;
      const minutes = this.minutesOf(c.op);
      const why = c.op.outside ? 'done outside (job work)' : !c.op.machineId ? 'no workstation' : minutes <= 0 ? 'no planned minutes' : null;
      if (why) {
        await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null }).where(eq(operationCards.id, c.op.id));
        skipped.push({ number: label, why });
        doneAt.set(c.op.id, null);
        continue;
      }
      const machineId = c.op.machineId as string;
      const taken = [...await this.bookingsOf(ctx, machineId, replanned), ...await this.downOf(ctx, machineId)];
      const slot = firstFree(await windowsFor(machineId), taken, readyAfter(c.op.id), minutes);
      if (!slot) {
        skipped.push({ number: label, why: `no free time on ${c.machineName} within ${rules.days} days (the capacity planning days)` });
        doneAt.set(c.op.id, null);
        continue;
      }
      await ctx.tx.update(operationCards).set({ plannedStart: new Date(slot.from), plannedEnd: new Date(slot.to), bookedBy: ctx.userId, bookedAt: new Date() }).where(eq(operationCards.id, c.op.id));
      // Booked now: the job's next steps meet it
      replanned.splice(replanned.indexOf(c.op.id), 1);
      booked.push({ id: c.op.id, number: c.number as string, machineName: c.machineName, from: toLocalDateTime(new Date(slot.from), tz), to: toLocalDateTime(new Date(slot.to), tz) });
      doneAt.set(c.op.id, slot.to);
    }
    return { booked, skipped };
  }

  /**
   * One card booked by hand from `start` (local): its minutes of its machine's working time, never over another booking
   * or its downtime. Overtime allowed: any time, round the clock
   */
  async bookCard(ctx: Ctx, opcId: string, input: { start?: string | null }) {
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}: it is booked no more`, 409);
    if (!c.op.machineId) throw new DomainError(`${c.number} has no workstation to book it on`, 422);
    const minutes = Math.max(1, this.minutesOf(c.op));
    const cal = await this.calendarOf(ctx, c.op.plantId, c.op.machineId);
    const rules = await this.rulesOf(ctx, c.op.plantId);
    const start = input.start ? fromLocalDateTime(input.start, cal.timeZone) : null;
    if (!start) throw new DomainError('Start: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const windows = windowsOf(cal, localToday(cal.timeZone, start), rules.days);
    if (snap(windows, start.getTime()) !== start.getTime()) {
      throw new DomainError(`${input.start?.replace('T', ' ')} is not ${c.machineName}'s working time (${cal.ownHours ? 'its working hours' : 'the plant\'s shifts'}, working days and holidays)`, 422);
    }
    const end = endAfter(windows, start.getTime(), minutes);
    if (end === null) throw new DomainError(`${c.machineName} has not ${minutes} minutes of working time within ${rules.days} days of ${input.start?.replace('T', ' ')}`, 422);
    const clash = (await this.bookingsOf(ctx, c.op.machineId, [opcId])).find((b) => b.from < end && b.to > start.getTime());
    if (clash) {
      const [other] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, clash.id)).limit(1);
      throw new DomainError(`${c.machineName} is booked then for ${other?.number}: from ${toLocalDateTime(new Date(clash.from), cal.timeZone).replace('T', ' ')} to ${toLocalDateTime(new Date(clash.to), cal.timeZone).replace('T', ' ')}`, 409);
    }
    const down = (await this.downOf(ctx, c.op.machineId)).find((b) => b.from < end && b.to > start.getTime());
    if (down) throw new DomainError(`${c.machineName} is down then: from ${toLocalDateTime(new Date(down.from), cal.timeZone).replace('T', ' ')} to ${toLocalDateTime(new Date(down.to), cal.timeZone).replace('T', ' ')}`, 409);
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
    const kinds = await this.opTypes.catalogue(ctx);
    if (!input.plantIds.length) return { from: null, to: null, days: 0, now: null, windows: [], holidays: [], rules: null, machines: [] };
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
    const clip = (ws: ReturnType<typeof windowsOf>) => ws.filter((w) => w.to > start.getTime() && w.from < end.getTime())
      .map((w) => ({ from: local(new Date(Math.max(w.from, start.getTime()))), to: local(new Date(Math.min(w.to, end.getTime()))) }));
    const windows = clip(windowsOf(cal, from, days));
    // A machine with its own working hours has its own working time
    const own = new Map<string, { hours: Shift[]; windows: ReturnType<typeof clip> }>();
    for (const m of list) {
      const hours = await this.hoursOf(ctx, m.id);
      if (hours.length) own.set(m.id, { hours, windows: clip(windowsOf(await this.calendarOf(ctx, m.plantId, m.id), from, days)) });
    }
    const rules = await this.rulesOf(ctx, input.plantIds[0]);
    const holidays = await ctx.tx.select({ id: plantHolidays.id, day: plantHolidays.day, name: plantHolidays.name }).from(plantHolidays)
      .where(inArray(plantHolidays.plantId, input.plantIds)).orderBy(asc(plantHolidays.day));
    return {
      from, to: addDays(from, days - 1), days, now: local(new Date()), windows, holidays: holidays.map((h) => ({ ...h, day: String(h.day) })), rules,
      machines: list.map((m) => ({
        id: m.id, name: m.name, hours: own.get(m.id)?.hours ?? [], windows: own.get(m.id)?.windows ?? null,
        bookings: cards.filter((c) => c.machineId === m.id).map((c) => ({
          id: c.id, number: c.number, status: c.status, kind: c.kind, jobId: c.jobId, jobNumber: c.jobNumber, operation: kinds.label(c.operation),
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
