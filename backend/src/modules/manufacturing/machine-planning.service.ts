import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { addDays, endOfLocalDay, fromLocalDateTime, localToday, toLocalDateTime } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, downtimeEntries, holidayLists, holidays as holidayRows, jobCards, machineTypes, machineWorkingHours, machines, operationCardScheduledTimes, operationCards, plants, reasons, shifts } from '../../db/schema';
import { HolidayListsService } from '../masters/holiday-lists.service';
import { Booking, Calendar, Shift, Slot, endAfter, firstFree, lanesOf, peakIn, slotsOf, snap, unionOf, windowsOf } from './domain/machine-calendar';
import { JobCardService } from '../production/job-card.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { sourceOf } from './domain/step-flow';
import { printingSheetOf, sheetAgainstMachine } from '../production/domain/sheet-checks';
import { STANDING_UNIT } from '../masters/domain/units';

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
/** Days a job worker keeps a step's work before it is back (audit 2026-12-13: an outside step took no time in the plan) */
export const JOB_WORK_DAYS = 'manufacturing.job_work_days';
/** The setting (owner 2026-12-01): a step with no free slot within the planning days is only said (warn) or stops the booking (refuse, ERPNext's CapacityError) */
export const NO_SLOT = 'manufacturing.no_slot';
export const NO_SLOT_ACTIONS = ['warn', 'refuse'] as const;
/** The setting (owner 2026-12-01, bug 6): a stopped job's bookings are released, booked again at its re-open */
export const STOP_RELEASES_BOOKINGS = 'manufacturing.stop_releases_bookings';
/** ERPNext's CapacityError, word for word */
export const capacityError = (days: number, operation: string) =>
  `Unable to find the time slot in the next ${days} days for the operation ${operation}. Please increase the 'Capacity Planning For (Days)' in the Manufacturing Settings.`;
/** ERPNext's check of an operation's time, word for word */
export const operationTimeError = (operation: string) => `Operation Time must be greater than 0 for Operation ${operation}`;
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
  constructor(private readonly settings: SettingsService, private readonly opTypes: OperationTypesService, private readonly holidayLists: HolidayListsService, private readonly cards: JobCardService) {}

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
      noSlot: (await get<string>(NO_SLOT, 'warn')) === 'refuse' ? 'refuse' as const : 'warn' as const,
      stopReleases: (await get<boolean>(STOP_RELEASES_BOOKINGS, true)) !== false,
      jobWorkDays: Math.min(365, Math.max(0, Math.floor(Number(await get<number>(JOB_WORK_DAYS, 3))))),
    };
  }

  /**
   * Why a job's sheet can't go on these machines (audit 2026-12-13: a machine's smallest and largest sheet were kept and
   * never checked): machine id → why; only the machines its sheet does not fit
   */
  async sheetMisfits(ctx: Ctx, cardId: string, machineIds: string[]) {
    const out = new Map<string, string>();
    const ids = [...new Set(machineIds.filter(Boolean))];
    if (!ids.length) return out;
    const [r] = (await ctx.tx.execute<{ attributes: { widthIn?: unknown; lengthIn?: unknown } | null; cut: number; pw: string | null; pl: string | null }>(sql`
      select i.attributes, c.paper_cut as cut, ir.page_width_in as pw, ir.page_length_in as pl from job_cards c join items i on i.id = c.paper_item_id
        left join job_sheets s on s.id = c.sheet_id left join ink_readings ir on ir.id = coalesce(s.front_ink_reading_id, s.back_ink_reading_id)
      where c.id = ${cardId}`)).rows;
    if (!r) return out;
    const [w, l] = [Number(r.attributes?.widthIn), Number(r.attributes?.lengthIn)];
    const paper = w > 0 && l > 0 ? { widthIn: w, lengthIn: l } : null;
    const page = Number(r.pw) > 0 && Number(r.pl) > 0 ? { widthIn: Number(r.pw), lengthIn: Number(r.pl) } : null;
    const sheet = printingSheetOf(paper, Number(r.cut) || 1, page);
    const rows = await ctx.tx.select({ id: machines.id, name: machines.name, minSheetLengthIn: machines.minSheetLengthIn, minSheetWidthIn: machines.minSheetWidthIn, maxSheetLengthIn: machines.maxSheetLengthIn, maxSheetWidthIn: machines.maxSheetWidthIn })
      .from(machines).where(inArray(machines.id, ids));
    for (const m of rows) {
      const why = sheetAgainstMachine(m, sheet);
      if (why) out.set(m.id, why);
    }
    return out;
  }

  /**
   * When an outside step's work is back (audit 2026-12-13; the PDF: "include dispatch, vendor turnaround and return"):
   * its challans out, the latest Due Back; none sent yet, the Job Work Days after it is ready; all back: nothing to wait
   */
  private async outsideBackAt(ctx: Ctx, opId: string, readyAt: number, days: number, tz: string): Promise<number | null> {
    const rows = (await ctx.tx.execute<{ status: string; due_back: string }>(sql`
      select d.status, to_char(c.due_back, 'YYYY-MM-DD') as due_back from job_work_challans c join documents d on d.id = c.id
      where c.opc_id = ${opId} and d.status not in ('cancelled', 'draft')`)).rows;
    const out = rows.filter((r) => ['sent', 'partly_received'].includes(r.status));
    if (out.length) return Math.max(readyAt, ...out.map((r) => endOfLocalDay(r.due_back, tz).getTime()));
    if (rows.length) return null;
    return readyAt + days * 24 * 60 * MINUTE;
  }

  /** A machine's own working hours (none: its plant's shifts) */
  /** Every working-hours row of a machine, Enabled or not (the Workstation's table as it is set) */
  async allHoursOf(ctx: Ctx, machineId: string) {
    const rows = await ctx.tx.select({ startsAt: machineWorkingHours.startsAt, endsAt: machineWorkingHours.endsAt, enabled: machineWorkingHours.enabled }).from(machineWorkingHours)
      .where(eq(machineWorkingHours.machineId, machineId)).orderBy(asc(machineWorkingHours.startsAt));
    return rows.map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5), enabled: r.enabled }));
  }

  async hoursOf(ctx: Ctx, machineId: string): Promise<Shift[]> {
    // Only the rows Enabled (ERPNext's Enabled tick, which it never read: bug B11)
    const rows = await ctx.tx.select({ startsAt: machineWorkingHours.startsAt, endsAt: machineWorkingHours.endsAt }).from(machineWorkingHours)
      .where(and(eq(machineWorkingHours.machineId, machineId), eq(machineWorkingHours.enabled, true))).orderBy(asc(machineWorkingHours.startsAt));
    return rows.map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5) }));
  }

  /**
   * The calendar a machine works (none: the plant's): its own hours, or the plant's active shifts; the working days (the
   * setting) less the days of its Holiday List (ERPNext: the Workstation's, else the Company's default; here the
   * machine's own, else its plant's, else its company's). Overtime allowed: round the clock, every day, holidays too
   * (ERPNext: Allow Overtime ignores the working hours and the Holiday List; owner 2026-12-01: the same). Production on
   * holidays: every day
   */
  async calendarOf(ctx: Ctx, plantId: string, machineId?: string | null): Promise<Calendar & { timeZone: string; ownHours: boolean }> {
    const plant = await this.plantOf(ctx, plantId);
    const rules = await this.rulesOf(ctx, plantId);
    const own = machineId ? await this.hoursOf(ctx, machineId) : [];
    const plantShifts = own.length ? [] : (await ctx.tx.select({ startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts).where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1))))
      .map((r) => ({ startsAt: String(r.startsAt).slice(0, 5), endsAt: String(r.endsAt).slice(0, 5) }));
    const days = (await this.settings.get<number[]>(ctx, WORKING_DAYS, { companyId: plant.companyId, plantId })).value ?? [1, 2, 3, 4, 5, 6];
    const holidays = await this.holidayLists.datesIn(ctx, await this.holidayLists.listFor(ctx, plantId, machineId));
    return {
      timeZone: plant.timeZone, ownHours: own.length > 0,
      shifts: rules.overtime ? [] : own.length ? own : plantShifts,
      workingDays: rules.onHolidays || rules.overtime ? [0, 1, 2, 3, 4, 5, 6] : days, holidays: rules.onHolidays || rules.overtime ? [] : holidays,
      midnightOf: (day) => (fromLocalDateTime(`${day}T00:00`, plant.timeZone) as Date).getTime(),
    };
  }

  /**
   * A machine's working hours set (ERPNext: the Workstation's Working Hours table), all at once: each "HH:mm"–"HH:mm"
   * (one ending before it starts runs past midnight), none over another. None: it works its plant's shifts
   */
  async setHours(ctx: Ctx, machineId: string, input: { hours?: { startsAt?: unknown; endsAt?: unknown; enabled?: unknown }[] | null }) {
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    const rows = (input.hours ?? []).map((h, i) => {
      const startsAt = String(h?.startsAt ?? '').trim().slice(0, 5);
      const endsAt = String(h?.endsAt ?? '').trim().slice(0, 5);
      if (!HHMM.test(startsAt) || !HHMM.test(endsAt)) throw new DomainError(`Row ${i + 1}: give the from and to times (HH:mm)`, 422);
      if (startsAt === endsAt) throw new DomainError(`Row ${i + 1}: from and to are the same time`, 422);
      return { startsAt, endsAt, enabled: h?.enabled !== false };
    });
    if (rows.length > 6) throw new DomainError('At most 6 working-hour rows a machine', 422);
    // Minutes of a day each row covers (one past midnight wraps)
    const span = (r: Shift) => {
      const a = Number(r.startsAt.slice(0, 2)) * 60 + Number(r.startsAt.slice(3));
      let b = Number(r.endsAt.slice(0, 2)) * 60 + Number(r.endsAt.slice(3));
      if (b <= a) b += 24 * 60;
      return [a, b];
    };
    // Only the rows in use must not overlap; two that only touch (09–13, 13–17) are fine (ERPNext refused them: B10)
    const used = rows.filter((r) => r.enabled);
    for (let i = 0; i < used.length; i += 1) {
      for (let k = i + 1; k < used.length; k += 1) {
        const [a1, b1] = span(used[i]);
        const [a2, b2] = span(used[k]);
        const meets = (x1: number, y1: number, x2: number, y2: number) => x1 < y2 && x2 < y1;
        if (meets(a1, b1, a2, b2) || meets(a1 + 1440, b1 + 1440, a2, b2) || meets(a1, b1, a2 + 1440, b2 + 1440)) {
          throw new DomainError(`Rows ${rows.indexOf(used[i]) + 1} and ${rows.indexOf(used[k]) + 1} overlap (${used[i].startsAt}–${used[i].endsAt}, ${used[k].startsAt}–${used[k].endsAt})`, 422);
        }
      }
    }
    await ctx.tx.delete(machineWorkingHours).where(eq(machineWorkingHours.machineId, machineId));
    if (rows.length) await ctx.tx.insert(machineWorkingHours).values(rows.map((r) => ({ tenantId: ctx.tenantId, machineId, startsAt: r.startsAt, endsAt: r.endsAt, enabled: r.enabled, createdBy: ctx.userId })));
    return { id: m.id, name: m.name, plantId: m.plantId, hours: await this.allHoursOf(ctx, machineId) };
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

  /**
   * What holds the machine, but these cards (ERPNext: get_time_logs, its bugs done right): each live card's Scheduled
   * Time (its booking, one piece per slot; a card booked before 0235 its whole booking) while it is open, or the part
   * still to come while it is started; a completed card nothing more of its booking (bug 3: it held its whole booking);
   * each run on the machine (ERPNext: the actual time logs), a running one up to now plus the minutes the card still
   * has (ERPNext B13: a running log blocked nothing). A card's pieces joined, so it counts once at any moment
   */
  private async holdsOf(ctx: Ctx, machineId: string, except: string[], since: number): Promise<(Booking & { id: string })[]> {
    const now = Date.now();
    const after = new Date(since - 24 * 60 * MINUTE).toISOString();
    const notThese = except.length ? notInArray(operationCards.id, except) : undefined;
    const booked = await ctx.tx.select({ id: operationCards.id, status: documents.status, from: sql<Date>`coalesce(${operationCardScheduledTimes.fromTime}, ${operationCards.plannedStart})`, to: sql<Date>`coalesce(${operationCardScheduledTimes.toTime}, ${operationCards.plannedEnd})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(operationCardScheduledTimes, eq(operationCardScheduledTimes.opcId, operationCards.id))
      .where(and(eq(operationCards.machineId, machineId), isNotNull(operationCards.plannedStart), inArray(documents.status, ['open', 'work_in_progress', 'on_hold']), notThese,
        sql`coalesce(${operationCardScheduledTimes.toTime}, ${operationCards.plannedEnd}) > ${after}::timestamptz`));
    const runs = (await ctx.tx.execute<{ opc_id: string; started_at: Date; ended_at: Date | null; minutes_left: string }>(sql`
      select x.opc_id, x.started_at, x.ended_at,
        greatest(0, coalesce(o.setup_minutes, 0) + coalesce(o.run_minutes, 0)
          - (select coalesce(sum(extract(epoch from (coalesce(y.ended_at, now()) - y.started_at)) / 60), 0) from operation_card_timers y where y.opc_id = x.opc_id)) as minutes_left
      from operation_card_timers x join operation_cards o on o.id = x.opc_id join documents d on d.id = o.id
      where x.machine_id = ${machineId} and d.status <> 'cancelled'
        and (x.ended_at is null or x.ended_at > ${after}::timestamptz)
        ${except.length ? sql`and x.opc_id not in ${except}` : sql``}`)).rows;
    const pieces = new Map<string, Booking[]>();
    const add = (id: string, b: Booking) => pieces.set(id, [...(pieces.get(id) ?? []), b]);
    for (const b of booked) {
      const from = new Date(b.from).getTime();
      const to = new Date(b.to).getTime();
      // Started: what of its booking is still to come
      if (b.status !== 'open' && to <= now) continue;
      add(b.id, { from: b.status === 'open' ? from : Math.max(from, Math.min(to, now)), to });
    }
    for (const r of runs) {
      const from = new Date(r.started_at).getTime();
      add(r.opc_id, { from, to: r.ended_at ? new Date(r.ended_at).getTime() : now + Math.ceil(Number(r.minutes_left)) * MINUTE });
    }
    return [...pieces.entries()].flatMap(([id, list]) => unionOf(list).map((b) => ({ ...b, id })));
  }

  /** The machine down (its downtime): full whatever its Job Capacity, as many times over as it has lanes */
  private async fullWhileDown(ctx: Ctx, machineId: string, capacity: number): Promise<(Booking & { id: string })[]> {
    return (await this.downOf(ctx, machineId)).flatMap((d, i) => Array.from({ length: capacity }, (_, lane) => ({ ...d, id: `down:${i}:${lane}` })));
  }

  /**
   * The machines locked before their bookings are read (in id order, so two jobs never wait on each other): two jobs
   * submitted at once are booked one after the other, never on the same free time
   */
  private async lockMachines(ctx: Ctx, machineIds: string[]) {
    for (const id of [...new Set(machineIds)].sort()) await ctx.tx.execute(sql`select id from machines where id = ${id} for update`);
  }

  private minutesOf(op: { setupMinutes: string | null; runMinutes: string | null }) {
    return Math.ceil(Number(op.setupMinutes ?? 0) + Number(op.runMinutes ?? 0));
  }

  /** A card's Scheduled Time written anew: one row per slot (none: its booking taken off) */
  private async writeSlots(ctx: Ctx, opcId: string, slots: Slot[]) {
    await ctx.tx.delete(operationCardScheduledTimes).where(eq(operationCardScheduledTimes.opcId, opcId));
    if (slots.length) {
      await ctx.tx.insert(operationCardScheduledTimes).values(slots.map((x, i) => ({
        tenantId: ctx.tenantId, opcId, lineNo: i + 1, fromTime: new Date(x.from), toTime: new Date(x.to), timeInMins: String(x.minutes),
      })));
    }
  }

  /** The cards' Scheduled Time, each card's slots in order */
  async slotsOfCards(ctx: Ctx, opcIds: string[]) {
    const out = new Map<string, { lineNo: number; fromTime: Date; toTime: Date; timeInMins: number }[]>();
    if (!opcIds.length) return out;
    const rows = await ctx.tx.select().from(operationCardScheduledTimes).where(inArray(operationCardScheduledTimes.opcId, [...new Set(opcIds)]))
      .orderBy(asc(operationCardScheduledTimes.opcId), asc(operationCardScheduledTimes.lineNo));
    for (const r of rows) out.set(r.opcId, [...(out.get(r.opcId) ?? []), { lineNo: r.lineNo, fromTime: r.fromTime, toTime: r.toTime, timeInMins: Number(r.timeInMins) }]);
    return out;
  }

  /** The active machines of a Workstation Type at the plant that do this operation (never a job worker's place) */
  private async machinesOfType(ctx: Ctx, plantId: string, machineTypeId: string, operation: string) {
    return ctx.tx.select({ id: machines.id, name: machines.name, capacity: machines.productionCapacity }).from(machines)
      .where(and(eq(machines.plantId, plantId), eq(machines.machineTypeId, machineTypeId), eq(machines.status, 1), eq(machines.outside, false), ne(machines.placeKind, 'job_worker'),
        sql`${operation} = any(${machines.operationKinds})`, sql`coalesce(${machines.floorStatus}, '') not in ('Maintenance', 'Problem')`))
      .orderBy(asc(machines.name));
  }

  /** A job's step cards (its live submission's), in their order, with what booking reads of each */
  private async stepCardsOf(ctx: Ctx, cardId: string) {
    return ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, capacity: machines.productionCapacity, floorStatus: machines.floorStatus, typeName: machineTypes.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).leftJoin(machineTypes, eq(machineTypes.id, operationCards.machineTypeId))
      .where(and(eq(operationCards.cardId, cardId), eq(operationCards.kind, 'step'), ne(documents.status, 'cancelled'),
        sql`exists (select 1 from job_card_submissions s where s.id = ${qualified(operationCards.submissionId)} and s.withdrawn_at is null)`))
      .orderBy(asc(operationCards.seq));
  }

  /** A step's facts for its source (the nearest earlier step of the sheet or its own product: step-flow sourceOf) */
  private factsOf(cards: Awaited<ReturnType<MachinePlanningService['stepCardsOf']>>) {
    return cards.map((c) => ({ id: c.op.id, seq: c.op.seq, sobId: c.op.sobId, plannedIn: 0, allowance: 0, plannedOut: 0, good: 0, waste: 0, notAccounted: 0, final: false }));
  }

  /** The steps that follow this one, at any depth (the steps whose source chain leads to it) */
  private laterOf(cards: Awaited<ReturnType<MachinePlanningService['stepCardsOf']>>, id: string) {
    const steps = this.factsOf(cards);
    const reaches = (s: (typeof steps)[number]): boolean => {
      const src = sourceOf(steps, s);
      return !!src && (src.id === id || reaches(src));
    };
    return steps.filter((s) => reaches(s)).map((s) => s.id);
  }

  /**
   * The job's steps not started yet booked on their machines (ERPNext: the Work Order's capacity planning at its submit,
   * Algorithm B, its bugs done right). Each no earlier than `from` (none: the job's Planned Start Date, never before
   * now), nor than the end of the step it takes from plus the Time Between Operations (a gang job's products, each
   * taking from the sheets, run side by side), at its machine's first free working time: its own hours or the plant's
   * shifts, its working days less holidays, its Job Capacity, never over its downtime. A step with a Workstation Type
   * takes the active machine of the type that finishes it first (ERPNext took the first free one, B5-B8). Its
   * Scheduled Time is one row per working slot. A step with no machine, outside, with no minutes or no free slot within
   * the Capacity Planning For (Days) is not booked: its reason kept on it (booking_note) and returned; no free slot with
   * the plant's no_slot set to refuse stops it all with ERPNext's CapacityError. The steps after it follow the one
   * before it. Then the job's Planned End Date is its latest booked end.
   * `from` given (Plan on machines): it is the job's Planned Start Date from now on. `only`: just those steps booked
   * anew from `base` (book by hand moved a step: the steps after it), the others kept as they are
   */
  async planJob(ctx: Ctx, cardId: string, input: { from?: string | null; only?: string[]; base?: number } = {}) {
    const kinds = await this.opTypes.catalogue(ctx);
    const cards = await this.stepCardsOf(ctx, cardId);
    if (!cards.length) throw new DomainError('The job has no Operation Cards: submit it to production first', 409);
    const plantId = cards[0].op.plantId;
    const rules = await this.rulesOf(ctx, plantId);
    const tz = (await this.calendarOf(ctx, plantId)).timeZone;
    const [job] = await ctx.tx.select({ plannedStartDate: jobCards.plannedStartDate, number: documents.number }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(eq(jobCards.id, cardId)).limit(1);
    const given = input.from ? (fromLocalDateTime(input.from, tz) ?? new Date(input.from)) : null;
    if (given && Number.isNaN(given.getTime())) throw new DomainError('From: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const fromAt = input.base !== undefined ? new Date(input.base) : given ?? new Date(Math.max(Date.now(), job?.plannedStartDate?.getTime() ?? 0));
    const toBook = (c: (typeof cards)[number]) => c.status === 'open' && (!input.only || input.only.includes(c.op.id));
    // Each step's machines: its own, or every active one of its Workstation Type that does it
    const candidates = new Map<string, { id: string; name: string; capacity: number }[]>();
    for (const c of cards.filter(toBook)) {
      if (c.op.machineTypeId && !c.op.outside) candidates.set(c.op.id, await this.machinesOfType(ctx, plantId, c.op.machineTypeId, c.op.operation));
      else if (c.op.machineId) candidates.set(c.op.id, [{ id: c.op.machineId, name: c.machineName as string, capacity: c.capacity ?? 1 }]);
    }
    // The sheet steps (before cutting) only on machines its sheet fits (audit 2026-12-13); none left: why, not booked
    const misfits = await this.sheetMisfits(ctx, cardId, cards.filter((c) => toBook(c) && c.op.unitIn === STANDING_UNIT.sheets).flatMap((c) => (candidates.get(c.op.id) ?? []).map((m) => m.id)));
    const sizeWhy = new Map<string, string>();
    for (const c of cards.filter((x) => toBook(x) && x.op.unitIn === STANDING_UNIT.sheets && !x.op.outside)) {
      const all = candidates.get(c.op.id) ?? [];
      const fit = all.filter((m) => !misfits.has(m.id));
      if (all.length && !fit.length) sizeWhy.set(c.op.id, misfits.get(all[0].id) as string);
      candidates.set(c.op.id, fit);
    }
    await this.lockMachines(ctx, [...candidates.values()].flat().map((m) => m.id));
    const fromDay = localToday(tz, fromAt);
    // Each machine's working time, read once
    const windowsByMachine = new Map<string, ReturnType<typeof windowsOf>>();
    const windowsFor = async (machineId: string) => {
      if (!windowsByMachine.has(machineId)) windowsByMachine.set(machineId, windowsOf(await this.calendarOf(ctx, plantId, machineId), fromDay, rules.days));
      return windowsByMachine.get(machineId) as ReturnType<typeof windowsOf>;
    };
    const steps = this.factsOf(cards);
    const replanned = cards.filter(toBook).map((c) => c.op.id);
    const gap = rules.gapMinutes * MINUTE;
    // When each step's work is done, for the steps that take from it (null: nothing known, the job's start)
    const doneAt = new Map<string, number | null>();
    const readyAfter = (stepId: string): number => {
      const source = sourceOf(steps, steps.find((x) => x.id === stepId) as (typeof steps)[number]);
      if (!source) return fromAt.getTime();
      const end = doneAt.get(source.id);
      return end === null || end === undefined ? readyAfter(source.id) : Math.max(fromAt.getTime(), end + gap);
    };
    const booked: { id: string; number: string; operation: string; machineName: string | null; from: string; to: string; slots: number }[] = [];
    const skipped: { id: string; number: string; operation: string; why: string }[] = [];
    const notBooked = async (c: (typeof cards)[number], why: string) => {
      await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null, bookingNote: why }).where(eq(operationCards.id, c.op.id));
      await this.writeSlots(ctx, c.op.id, []);
      skipped.push({ id: c.op.id, number: `${c.number} (${kinds.label(c.op.operation)})`, operation: kinds.label(c.op.operation), why });
      doneAt.set(c.op.id, null);
    };
    for (const c of cards) {
      // A step started (or not asked now) keeps what it has; the steps taking from it come after its booking
      if (!toBook(c)) {
        doneAt.set(c.op.id, c.op.outside && c.status !== 'completed' ? await this.outsideBackAt(ctx, c.op.id, readyAfter(c.op.id), rules.jobWorkDays, tz)
          : c.op.plannedEnd ? c.op.plannedEnd.getTime() : null);
        continue;
      }
      const operation = kinds.label(c.op.operation);
      const minutes = this.minutesOf(c.op);
      const machinesOf = candidates.get(c.op.id) ?? [];
      const why = c.op.outside ? 'done outside (job work)'
        : sizeWhy.has(c.op.id) ? sizeWhy.get(c.op.id) as string
        : !c.op.machineId && !c.op.machineTypeId ? 'no workstation'
          : !c.op.machineTypeId && ['Maintenance', 'Problem'].includes(c.floorStatus ?? '') ? `Workstation ${c.machineName} is under ${c.floorStatus}`
          : c.op.machineTypeId && !machinesOf.length ? `no active workstation of the Workstation Type ${c.typeName} does ${operation}`
            : minutes <= 0 ? operationTimeError(operation) : null;
      if (why) {
        await notBooked(c, why);
        if (c.op.outside) {
          const back = await this.outsideBackAt(ctx, c.op.id, readyAfter(c.op.id), rules.jobWorkDays, tz);
          doneAt.set(c.op.id, back);
          if (back !== null) await ctx.tx.update(operationCards).set({ bookingNote: `${why}: back by ${toLocalDateTime(new Date(back), tz).slice(0, 10)}` }).where(eq(operationCards.id, c.op.id));
        }
        continue;
      }
      // Each machine it may go on, from its own earliest start; the one that finishes it first
      let best: { machine: (typeof machinesOf)[number]; found: NonNullable<ReturnType<typeof firstFree>> } | null = null;
      for (const m of machinesOf) {
        const capacity = Math.max(1, m.capacity ?? 1);
        const earliest = readyAfter(c.op.id);
        const taken = [...await this.holdsOf(ctx, m.id, replanned, earliest), ...await this.fullWhileDown(ctx, m.id, capacity)];
        const found = firstFree(await windowsFor(m.id), taken, earliest, minutes, { capacity, gap });
        if (found && (!best || found.to < best.found.to || (found.to === best.found.to && found.from < best.found.from))) best = { machine: m, found };
      }
      if (!best) {
        const note = capacityError(rules.days, operation);
        if (rules.noSlot === 'refuse') throw new DomainError(note, 409);
        await notBooked(c, note);
        continue;
      }
      const { machine, found } = best;
      await ctx.tx.update(operationCards).set({ machineId: machine.id, plannedStart: new Date(found.from), plannedEnd: new Date(found.to), bookedBy: ctx.userId, bookedAt: new Date(), bookingNote: null }).where(eq(operationCards.id, c.op.id));
      await this.writeSlots(ctx, c.op.id, found.slots);
      // Booked now: the job's next steps meet it
      replanned.splice(replanned.indexOf(c.op.id), 1);
      booked.push({ id: c.op.id, number: c.number as string, operation, machineName: machine.name, from: toLocalDateTime(new Date(found.from), tz), to: toLocalDateTime(new Date(found.to), tz), slots: found.slots.length });
      doneAt.set(c.op.id, found.to);
    }
    await this.refreshDates(ctx, cardId, given ? { start: given } : {});
    return { booked, skipped };
  }

  /** A job's steps not started taken off their machines' bookings (their Scheduled Time too); the job's dates follow */
  async unbookOpen(ctx: Ctx, cardId: string) {
    const open = (await this.stepCardsOf(ctx, cardId)).filter((c) => c.status === 'open' && c.op.plannedStart);
    for (const c of open) {
      await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null, bookingNote: null }).where(eq(operationCards.id, c.op.id));
      await this.writeSlots(ctx, c.op.id, []);
    }
    return open.length;
  }

  /**
   * A job booked first on its machines (owner 2026-12-02: "the urgent client's job first"): the other jobs with a step not
   * started booked on a machine this job's steps not started may use give those bookings up (every step of theirs not
   * started, so their chain stays in order); this job is booked from now; then they are booked again, the higher
   * priority first, then the earlier delivery date, then the one that started first before. Steps running or started
   * keep their time. Each job's Planned End Date before and after is returned (the planner sees what moves)
   */
  async replanFirst(ctx: Ctx, cardId: string, order: (jobs: { id: string; startedAt: number | null }[]) => Promise<string[]>) {
    const cards = await this.stepCardsOf(ctx, cardId);
    const open = cards.filter((c) => c.status === 'open');
    if (!open.length) return { planned: false as const, why: 'none of its steps is still to start', jobs: [] as string[], before: new Map<string, Date | null>() };
    const plantId = open[0].op.plantId;
    const machineIds = new Set<string>();
    for (const c of open) {
      if (c.op.outside) continue;
      if (c.op.machineTypeId) for (const m of await this.machinesOfType(ctx, plantId, c.op.machineTypeId, c.op.operation)) machineIds.add(m.id);
      else if (c.op.machineId) machineIds.add(c.op.machineId);
    }
    const others = machineIds.size ? (await ctx.tx.execute<{ card_id: string; started: Date | null }>(sql`
      select o.card_id, min(o.planned_start) as started from operation_cards o
        join documents d on d.id = o.id
        join documents jd on jd.id = o.card_id
        join job_card_submissions js on js.id = o.submission_id and js.withdrawn_at is null
      where o.kind = 'step' and d.status = 'open' and o.planned_start is not null and o.planned_end >= now()
        and o.machine_id in ${[...machineIds]} and o.card_id <> ${cardId} and jd.status in ('not_started', 'in_process')
      group by o.card_id`)).rows : [];
    const jobs = [cardId, ...others.map((r) => r.card_id)];
    const before = new Map((await ctx.tx.select({ id: jobCards.id, end: jobCards.plannedEndDate }).from(jobCards).where(inArray(jobCards.id, jobs))).map((j) => [j.id, j.end]));
    await this.lockMachines(ctx, [...machineIds]);
    for (const j of jobs) await this.unbookOpen(ctx, j);
    // This job from now, then the others in the order asked (priority, delivery date, their start before)
    await this.planJob(ctx, cardId, { base: Date.now() });
    const rest = await order(others.map((r) => ({ id: r.card_id, startedAt: r.started ? new Date(r.started).getTime() : null })));
    for (const j of rest) await this.planJob(ctx, j);
    return { planned: true as const, why: null, jobs, before };
  }

  /**
   * The job's Planned End Date with capacity planning off (ERPNext: arithmetic, ignoring hours and holidays, BUG-7): each
   * step after the one it takes from plus the Time Between Operations, in its machine's working time, nothing booked
   */
  async estimateJob(ctx: Ctx, cardId: string) {
    const cards = await this.stepCardsOf(ctx, cardId);
    if (!cards.length) return null;
    const plantId = cards[0].op.plantId;
    const rules = await this.rulesOf(ctx, plantId);
    const tz = (await this.calendarOf(ctx, plantId)).timeZone;
    const [job] = await ctx.tx.select({ plannedStartDate: jobCards.plannedStartDate }).from(jobCards).where(eq(jobCards.id, cardId)).limit(1);
    const fromAt = (job?.plannedStartDate ?? new Date()).getTime();
    const steps = this.factsOf(cards);
    const gap = rules.gapMinutes * MINUTE;
    const doneAt = new Map<string, number | null>();
    const readyAfter = (stepId: string): number => {
      const source = sourceOf(steps, steps.find((x) => x.id === stepId) as (typeof steps)[number]);
      if (!source) return fromAt;
      const end = doneAt.get(source.id);
      return end === null || end === undefined ? readyAfter(source.id) : Math.max(fromAt, end + gap);
    };
    let last: number | null = null;
    for (const c of cards) {
      const minutes = this.minutesOf(c.op);
      const machineId = c.op.machineId ?? (c.op.machineTypeId ? (await this.machinesOfType(ctx, plantId, c.op.machineTypeId, c.op.operation))[0]?.id : null);
      if (c.op.outside) {
        const back = await this.outsideBackAt(ctx, c.op.id, readyAfter(c.op.id), rules.jobWorkDays, tz);
        doneAt.set(c.op.id, back);
        if (back !== null) last = Math.max(last ?? back, back);
        continue;
      }
      if (!machineId || minutes <= 0) { doneAt.set(c.op.id, null); continue; }
      const windows = windowsOf(await this.calendarOf(ctx, plantId, machineId), localToday(tz, new Date(fromAt)), rules.days);
      const start = snap(windows, readyAfter(c.op.id));
      const end = start === null ? null : endAfter(windows, start, minutes);
      doneAt.set(c.op.id, end);
      if (end !== null) last = Math.max(last ?? end, end);
    }
    const end = last === null ? null : new Date(last);
    await this.cards.setPlannedDates(ctx, cardId, { start: job?.plannedStartDate ?? new Date(fromAt), end: end && end.getTime() >= fromAt ? end : null });
    return end;
  }

  /**
   * The job's Planned Start Date and Planned End Date from its booked steps: the end their latest end (none booked:
   * none); the start as set (none: its first booked step's), moved back to its first booked step when one is booked
   * before it (by hand), so the end is never before the start
   */
  async refreshDates(ctx: Ctx, cardId: string, input: { start?: Date } = {}) {
    const [b] = (await ctx.tx.execute<{ s: Date | null; e: Date | null }>(sql`
      select min(o.planned_start) as s, max(o.planned_end) as e from operation_cards o join documents d on d.id = o.id
        join job_card_submissions js on js.id = o.submission_id and js.withdrawn_at is null
      where o.card_id = ${cardId} and o.kind = 'step' and d.status <> 'cancelled' and o.planned_start is not null`)).rows;
    const [job] = await ctx.tx.select({ start: jobCards.plannedStartDate }).from(jobCards).where(eq(jobCards.id, cardId)).limit(1);
    const first = b?.s ? new Date(b.s) : null;
    const end = b?.e ? new Date(b.e) : null;
    let start = input.start ?? job?.start ?? first;
    if (start && first && first.getTime() < start.getTime()) start = first;
    return this.cards.setPlannedDates(ctx, cardId, { start: start ?? null, end });
  }

  /**
   * The job's Planned Start Date changed (ERPNext: the Work Order's, which its operations are planned from): kept, and
   * once it is submitted its steps not started are booked anew from it (capacity planning on), or its Planned End Date
   * worked out again (off)
   */
  async setPlannedStart(ctx: Ctx, cardId: string, input: { plannedStartDate?: string | null }) {
    const [job] = await ctx.tx.select({ plantId: jobCards.plantId, companyId: jobCards.companyId, number: documents.number, status: documents.status }).from(jobCards)
      .innerJoin(documents, eq(documents.id, jobCards.id)).where(eq(jobCards.id, cardId)).limit(1);
    if (!job) throw new DomainError('Job Card not found', 404);
    if (['completed', 'closed', 'cancelled'].includes(job.status)) throw new DomainError(`${job.number} is ${job.status}: its Planned Start Date changes no more`, 409);
    const tz = (await this.calendarOf(ctx, job.plantId)).timeZone;
    const text = String(input.plannedStartDate ?? '').trim();
    const at = text ? fromLocalDateTime(text, tz) : null;
    if (!at) throw new DomainError('Planned Start Date: give a date and time (YYYY-MM-DD HH:mm)', 422);
    if (job.status === 'open' || job.status === 'stopped') {
      await this.cards.setPlannedDates(ctx, cardId, { start: at, end: null });
      return { plan: null };
    }
    const planning = (await this.settings.get<boolean>(ctx, PLAN_ON_SUBMIT, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    if (!planning) {
      await this.cards.setPlannedDates(ctx, cardId, { start: at, end: null });
      await this.estimateJob(ctx, cardId);
      return { plan: null };
    }
    return { plan: await this.planJob(ctx, cardId, { from: toLocalDateTime(at, tz) }) };
  }

  /**
   * One card booked by hand from `start` (local): its minutes of its machine's working time, never on a full machine
   * (its Job Capacity) or its downtime, and never before the step it takes from ends plus the Time Between Operations
   * (bug 4: the step order was ignored). The steps after it not started yet are booked anew after it. Overtime
   * allowed: any time, round the clock
   */
  async bookCard(ctx: Ctx, opcId: string, input: { start?: string | null }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, capacity: machines.productionCapacity }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    if (['completed', 'cancelled'].includes(c.status)) throw new DomainError(`${c.number} is ${c.status}: it is booked no more`, 409);
    if (!c.op.machineId) throw new DomainError(`${c.number} has no workstation to book it on`, 422);
    await this.lockMachines(ctx, [c.op.machineId]);
    const minutes = Math.max(1, this.minutesOf(c.op));
    const cal = await this.calendarOf(ctx, c.op.plantId, c.op.machineId);
    const rules = await this.rulesOf(ctx, c.op.plantId);
    const start = input.start ? fromLocalDateTime(input.start, cal.timeZone) : null;
    if (!start) throw new DomainError('Start: give a date and time (YYYY-MM-DD HH:mm)', 422);
    const when = (at: number) => toLocalDateTime(new Date(at), cal.timeZone).replace('T', ' ');
    // The step order (ERPNext: "As per the sequence of the operations in the work order …"): after the step it takes from
    const job = c.op.kind === 'step' ? await this.stepCardsOf(ctx, c.op.cardId) : [];
    const steps = this.factsOf(job);
    const me = steps.find((s) => s.id === opcId);
    let source = me ? sourceOf(steps, me) : null;
    while (source && !job.find((x) => x.op.id === source?.id)?.op.plannedEnd) source = sourceOf(steps, source);
    const before = source ? job.find((x) => x.op.id === source?.id) : null;
    if (before?.op.plannedEnd) {
      const earliest = before.op.plannedEnd.getTime() + rules.gapMinutes * MINUTE;
      if (start.getTime() < earliest) {
        const [{ number: jobNumber }] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, c.op.cardId)).limit(1);
        throw new DomainError(`As per the sequence of the operations in the work order ${jobNumber}, the operation ${kinds.label(c.op.operation)} (${c.number}) is booked after the operation ${kinds.label(before.op.operation)} (${before.number}) ends: from ${when(earliest)} or later`, 409);
      }
    }
    const windows = windowsOf(cal, localToday(cal.timeZone, start), rules.days);
    if (snap(windows, start.getTime()) !== start.getTime()) {
      throw new DomainError(`${input.start?.replace('T', ' ')} is not ${c.machineName}'s working time (${cal.ownHours ? 'its working hours' : 'the plant\'s shifts'}, working days and holidays)`, 422);
    }
    const slots = slotsOf(windows, start.getTime(), minutes);
    if (!slots) throw new DomainError(`${c.machineName} has not ${minutes} minutes of working time within ${rules.days} days of ${input.start?.replace('T', ' ')}`, 422);
    const end = slots[slots.length - 1].to;
    const capacity = Math.max(1, c.capacity ?? 1);
    const holds = await this.holdsOf(ctx, c.op.machineId, [opcId], start.getTime());
    let full: typeof holds | null = null;
    for (const x of slots) {
      const near = holds.filter((b) => b.from < x.to && b.to > x.from);
      if (near.length >= capacity && peakIn(near, x.from, x.to) >= capacity) { full = near; break; }
    }
    if (full) {
      const clash = [...full].sort((a, b) => a.from - b.from)[0];
      const [other] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, clash.id)).limit(1);
      throw new DomainError(`${c.machineName} is booked then for ${other?.number}: from ${when(clash.from)} to ${when(clash.to)}${capacity > 1 ? ` (its Job Capacity, ${capacity}, is full)` : ''}`, 409);
    }
    const down = (await this.downOf(ctx, c.op.machineId)).find((b) => b.from < end && b.to > start.getTime());
    if (down) throw new DomainError(`${c.machineName} is down then: from ${when(down.from)} to ${when(down.to)}`, 409);
    await ctx.tx.update(operationCards).set({ plannedStart: start, plannedEnd: new Date(end), bookedBy: ctx.userId, bookedAt: new Date(), bookingNote: null }).where(eq(operationCards.id, opcId));
    await this.writeSlots(ctx, opcId, slots);
    // The steps after it, not started: booked anew after it (ERPNext's sequence; a booking moved later moves them too)
    const later = c.op.kind === 'step' ? this.laterOf(job, opcId).filter((id) => job.find((x) => x.op.id === id)?.status === 'open') : [];
    const replanned = later.length ? await this.planJob(ctx, c.op.cardId, { only: later, base: start.getTime() }) : null;
    if (!replanned) await this.refreshDates(ctx, c.op.cardId);
    return { number: c.number, from: toLocalDateTime(start, cal.timeZone), to: toLocalDateTime(new Date(end), cal.timeZone), slots: slots.length, later: replanned };
  }

  /** A card's booking taken off (its Scheduled Time with it) */
  async unbook(ctx: Ctx, opcId: string, note: string | null = null) {
    const [c] = await ctx.tx.select({ cardId: operationCards.cardId }).from(operationCards).where(eq(operationCards.id, opcId)).limit(1);
    await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null, bookingNote: note }).where(eq(operationCards.id, opcId));
    await this.writeSlots(ctx, opcId, []);
    if (c) await this.refreshDates(ctx, c.cardId);
  }

  /**
   * A card done at `at` (its final entry): what is left of its booking after then freed (bug 3: a completed card held its
   * whole booking), its Scheduled Time cut there; its job's Planned End Date follows
   */
  async freeAfter(ctx: Ctx, opcId: string, at = new Date()) {
    const [c] = await ctx.tx.select({ cardId: operationCards.cardId, start: operationCards.plannedStart, end: operationCards.plannedEnd }).from(operationCards).where(eq(operationCards.id, opcId)).limit(1);
    if (!c?.start || !c.end || c.end.getTime() <= at.getTime()) return;
    const slots = (await this.slotsOfCards(ctx, [opcId])).get(opcId) ?? [];
    const kept = slots.filter((x) => x.fromTime.getTime() < at.getTime())
      .map((x) => ({ from: x.fromTime.getTime(), to: Math.min(x.toTime.getTime(), at.getTime()) }))
      .map((x) => ({ ...x, minutes: Math.round(((x.to - x.from) / MINUTE) * 100) / 100 })).filter((x) => x.to > x.from);
    const start = c.start.getTime() < at.getTime() ? c.start : at;
    await ctx.tx.update(operationCards).set({ plannedStart: start, plannedEnd: at }).where(eq(operationCards.id, opcId));
    await this.writeSlots(ctx, opcId, kept);
    await this.refreshDates(ctx, c.cardId);
  }

  /**
   * A stopped job's bookings released (setting manufacturing.stop_releases_bookings, on by default; bug 6: a stopped job
   * kept its machines): its steps not started unbooked, its started ones keep only what is past. Its re-open books them
   * again
   */
  async release(ctx: Ctx, cardId: string, why: string) {
    const now = new Date();
    for (const c of await this.stepCardsOf(ctx, cardId)) {
      if (!c.op.plannedStart) continue;
      if (c.status === 'open') {
        await ctx.tx.update(operationCards).set({ plannedStart: null, plannedEnd: null, bookedBy: null, bookedAt: null, bookingNote: why }).where(eq(operationCards.id, c.op.id));
        await this.writeSlots(ctx, c.op.id, []);
      } else if (c.status !== 'completed') await this.freeAfter(ctx, c.op.id, now);
    }
    await this.refreshDates(ctx, cardId);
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
    // Machines and the factory's work areas; a job worker's place is never booked here (its steps are done outside)
    const places = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId, placeKind: machines.placeKind, capacity: machines.productionCapacity }).from(machines)
      .where(and(inArray(machines.plantId, input.plantIds), eq(machines.status, 1), ne(machines.placeKind, 'job_worker'))).orderBy(asc(machines.name));
    const ids = places.map((m) => m.id);
    const cards = ids.length ? await ctx.tx.select({
      id: operationCards.id, machineId: operationCards.machineId, number: documents.number, status: documents.status, operation: operationCards.operation, kind: operationCards.kind,
      from: operationCards.plannedStart, to: operationCards.plannedEnd, jobId: operationCards.cardId, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`,
    }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(inArray(operationCards.machineId, ids), ne(documents.status, 'cancelled'), isNotNull(operationCards.plannedStart), lt(operationCards.plannedStart, end), gte(operationCards.plannedEnd, start)))
      .orderBy(asc(operationCards.plannedStart)) : [];
    const down = ids.length ? await ctx.tx.select({ id: downtimeEntries.id, machineId: downtimeEntries.machineId, number: documents.number, from: downtimeEntries.fromAt, to: downtimeEntries.toAt, reason: reasons.label })
      .from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .where(and(inArray(downtimeEntries.machineId, ids), ne(documents.status, 'cancelled'), lt(downtimeEntries.fromAt, end), sql`coalesce(${downtimeEntries.toAt}, now()) > ${start.toISOString()}::timestamptz`)) : [];
    const local = (d: Date) => toLocalDateTime(d, cal.timeZone);
    const clip = (ws: ReturnType<typeof windowsOf>) => ws.filter((w) => w.to > start.getTime() && w.from < end.getTime())
      .map((w) => ({ from: local(new Date(Math.max(w.from, start.getTime()))), to: local(new Date(Math.min(w.to, end.getTime()))) }));
    // A work area is a row only when something is booked on it in these days (most are never booked)
    const list = places.filter((m) => m.placeKind !== 'work_area' || cards.some((c) => c.machineId === m.id));
    const windows = clip(windowsOf(cal, from, days));
    // Each plant's own shifts, working days and holidays (two plants may work different shifts)
    const plantWindows = new Map<string, ReturnType<typeof clip>>([[input.plantIds[0], windows]]);
    for (const plantId of new Set(list.map((m) => m.plantId))) {
      if (!plantWindows.has(plantId)) plantWindows.set(plantId, clip(windowsOf(await this.calendarOf(ctx, plantId), from, days)));
    }
    // A machine with its own working hours or its own Holiday List has its own working time
    const own = new Map<string, { hours: Shift[]; windows: ReturnType<typeof clip> }>();
    const ownLists = new Map((ids.length ? await ctx.tx.select({ id: machines.id, listId: machines.holidayListId }).from(machines).where(inArray(machines.id, ids)) : []).map((m) => [m.id, m.listId]));
    const allHoursBy = new Map<string, Awaited<ReturnType<MachinePlanningService['allHoursOf']>>>();
    for (const m of list) {
      allHoursBy.set(m.id, await this.allHoursOf(ctx, m.id));
      const hours = await this.hoursOf(ctx, m.id);
      if (hours.length || ownLists.get(m.id)) own.set(m.id, { hours, windows: clip(windowsOf(await this.calendarOf(ctx, m.plantId, m.id), from, days)) });
    }
    const { gapMinutes, overtime, onHolidays, days: planningDays } = await this.rulesOf(ctx, input.plantIds[0]);
    const rules = { gapMinutes, overtime, onHolidays, days: planningDays };
    // Each booking's Scheduled Time (one piece per working slot: a break or a night shows empty); a card booked before
    // 0235 with none, its whole booking. Each in its lane on a machine that runs cards side by side (its Job Capacity)
    const cardSlots = await this.slotsOfCards(ctx, cards.map((c) => c.id));
    const piecesOf = (c: (typeof cards)[number]) => {
      const mine = cardSlots.get(c.id);
      return mine?.length ? mine.map((x) => ({ from: x.fromTime.getTime(), to: x.toTime.getTime() })) : [{ from: (c.from as Date).getTime(), to: (c.to as Date).getTime() }];
    };
    const laneOf = new Map<string, Map<string, number>>();
    for (const id of ids) laneOf.set(id, lanesOf(cards.filter((c) => c.machineId === id).flatMap((c) => piecesOf(c).map((p) => ({ ...p, id: c.id })))));
    const inRange = (p: { from: number; to: number }) => Math.max(0, Math.min(p.to, end.getTime()) - Math.max(p.from, start.getTime()));
    // Each plant's holidays: its Holiday List's (its own default, else its company's): those in these days, and the
    // ones ahead for a year (not the weekly offs), so a holiday added for next month is listed where it was added
    const holidays: { id: string; plantId: string; day: string; name: string; holidayListId: string; holidayListName: string }[] = [];
    for (const plantId of input.plantIds) {
      const listId = await this.holidayLists.listFor(ctx, plantId);
      if (!listId) continue;
      const rows = await ctx.tx.select({ id: holidayRows.id, day: holidayRows.holidayDate, name: holidayRows.description, listName: holidayLists.holidayListName }).from(holidayRows)
        .innerJoin(holidayLists, eq(holidayLists.id, holidayRows.holidayListId))
        .where(and(eq(holidayRows.holidayListId, listId), gte(holidayRows.holidayDate, from), lt(holidayRows.holidayDate, addDays(from, 366)),
          sql`(${holidayRows.holidayDate} < ${addDays(from, days)} or not ${holidayRows.weeklyOff})`)).orderBy(asc(holidayRows.holidayDate));
      holidays.push(...rows.map((r) => ({ id: r.id, plantId, day: String(r.day), name: r.name, holidayListId: listId, holidayListName: r.listName })));
    }
    holidays.sort((a, b) => a.day.localeCompare(b.day));
    return {
      // windows: the first plant's (each machine carries its own plant's); each holiday says its plant
      from, to: addDays(from, days - 1), days, now: local(new Date()), windows, holidays: holidays.map((h) => ({ ...h, day: String(h.day) })), rules,
      machines: list.map((m) => ({
        id: m.id, name: m.name, plantId: m.plantId, placeKind: m.placeKind, hours: own.get(m.id)?.hours ?? [], allHours: allHoursBy.get(m.id) ?? [], windows: own.get(m.id)?.windows ?? plantWindows.get(m.plantId) ?? windows,
        // Job Capacity: how many lanes the machine has (more are drawn when cards were booked by hand over it)
        capacity: m.capacity ?? 1,
        lanes: Math.max(m.capacity ?? 1, ...[...(laneOf.get(m.id)?.values() ?? [])].map((l) => l + 1)),
        bookings: cards.filter((c) => c.machineId === m.id).map((c) => ({
          id: c.id, number: c.number, status: c.status, kind: c.kind, jobId: c.jobId, jobNumber: c.jobNumber, operation: kinds.label(c.operation),
          from: local(c.from as Date), to: local(c.to as Date), lane: laneOf.get(m.id)?.get(c.id) ?? 0,
          slots: piecesOf(c).filter((p) => inRange(p) > 0).map((p) => ({ from: local(new Date(p.from)), to: local(new Date(p.to)), minutes: Math.round((p.to - p.from) / MINUTE) })),
        })),
        downtime: down.filter((d) => d.machineId === m.id).map((d) => ({ id: d.id, number: d.number, reason: d.reason, from: local(d.from), to: d.to ? local(d.to) : null })),
        bookedMinutes: Math.round(cards.filter((c) => c.machineId === m.id).reduce((t, c) => t + piecesOf(c).reduce((n, p) => n + inRange(p), 0), 0) / MINUTE),
      })),
    };
  }

  /**
   * A holiday of the plant (Machine Planning's Add holiday): a day of the plant's default Holiday List (made "<plant>
   * Holidays" when it has none); its machines work no shift that day, unless one has its own list
   */
  async addHoliday(ctx: Ctx, plantId: string, input: { day?: string | null; name?: string | null }) {
    await this.plantOf(ctx, plantId);
    const day = String(input.day ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new DomainError('Give the day (YYYY-MM-DD)', 422);
    const name = String(input.name ?? '').trim();
    if (!name) throw new DomainError('Give the holiday a name', 422);
    const h = await this.holidayLists.addPlantDay(ctx, plantId, { day, name: name.slice(0, 100) });
    return { id: h.id, day: h.day, name: h.name, holidayListId: h.holidayListId };
  }

  /** A holiday taken off its Holiday List */
  async removeHoliday(ctx: Ctx, id: string) {
    const plantIds = await this.holidayLists.plantsOfDay(ctx, id);
    await this.holidayLists.removeDay(ctx, id);
    return { plantId: plantIds[0] ?? null };
  }

  /**
   * A holiday's plant (for the rights): the plant whose default list holds it. A day of a company's or a machine's own
   * list is changed in Master › Holiday List, not from a plant's board
   */
  async holidayPlant(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select({ id: holidayRows.id }).from(holidayRows).where(eq(holidayRows.id, id)).limit(1);
    if (!h) throw new DomainError('Holiday not found', 404);
    const plantIds = await this.holidayLists.plantsOfDay(ctx, id);
    if (!plantIds.length) throw new DomainError('That holiday is not on a plant\'s own Holiday List: change it in Master › Holiday List', 409);
    return plantIds[0];
  }
}
