import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { qualified } from '../../db/sql-helpers';
import { companies, documents, machineMaintenance, machines, scheduleSlots, shifts, toolReservations, workOrderRuns, workOrders } from '../../db/schema';
import { MachinesService } from '../masters/machines.service';
import { reuseBlockedWhy } from '../masters/domain/tool-cycle';
import { firstFit, freeMinutes, JobAsk, machineFitWhy, machineMinutes, MODE_WORDS, modeOf, OPERATION_TOOLS, overlaps, SlotMode, waitsForWords } from './domain/schedule-rules';
import { SettingsService } from '../../core/settings/settings.service';
import { jobAskOf } from './job-ask';
import { JobDetailsService } from './job-details.service';
import { COLOURS_OVER_PRESS, PLACE_ON_HOLIDAYS, WORK_ORDER } from './manufacturing-types';
import { addDays } from './domain/work-order-rules';
import { machineDownOf } from './shop-floor-reads';
import { WorkOrderService } from './work-order.service';

export interface PlaceInput { mode?: unknown; machineId?: string | null; shiftId?: string | null; date?: string | null; sendDate?: string | null; returnDate?: string | null }
type Window = { start: number; end: number };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** How far a refusal looks for the next free slot */
const LOOK_AHEAD_DAYS = 14;

/** A slot still taking its place: an operation finished (done here or closed short) no longer holds its machine's time */
const STILL_ON = sql`not exists (select 1 from work_order_runs r where r.wo_id = ${qualified(scheduleSlots.woId)} and r.seq = ${qualified(scheduleSlots.seq)} and r.status = 'done')`;

/**
 * The Schedule Board (manufacturing step 4; the 40-page PDF pages 6, 20, 22, 25; owner 2026-12-24: the planner picks the
 * machine and the shift, the supervisor the operator on the day). Only a work order Ready to schedule (its material all
 * reserved) is placed. Each process order: on a compatible in-house machine (setup + input / speed, inside one shift,
 * never over another slot of the machine), by hand when no machine does it, or at a job worker with its send and return
 * days. In route order: an operation starts after those it comes after. A registered tool it uses is reserved for the
 * slot; one tool never holds two slots at once. Every refusal says why and what to do; a refusal leaves nothing behind
 */
@Injectable()
export class ScheduleService {
  constructor(private readonly workOrders: WorkOrderService, private readonly machineMaster: MachinesService, private readonly details: JobDetailsService, private readonly settings: SettingsService, private readonly audit: AuditService) {}

  /**
   * What the job asks of a machine (the architecture flow, APS: machine capability): the sheet it runs (the Job Sheet's
   * job size; else the paper, or its share at a cut), its paper's weight and the most colours on one side. Null when its
   * Job Sheet can't be read: nothing known checks nothing
   */
  private jobAsk(ctx: Ctx, wo: { jobSheetId: string; jobPlanId: string }): Promise<JobAsk | null> {
    return jobAskOf(this.details, ctx, wo);
  }

  private async zoneOf(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    return c?.timeZone ?? 'Asia/Kolkata';
  }

  /** A shift's window on a day, in the plant's zone (a shift ending at or before its start runs past midnight) */
  private async windowOf(ctx: Ctx, zone: string, day: string, shift: { startsAt: string; endsAt: string }): Promise<Window> {
    const [w] = (await ctx.tx.execute<{ s: Date; e: Date }>(sql`
      select ((${day}::date + ${shift.startsAt}::time) at time zone ${zone}) as s,
        ((${day}::date + ${shift.endsAt}::time + case when ${shift.endsAt}::time <= ${shift.startsAt}::time then interval '1 day' else interval '0' end) at time zone ${zone}) as e`)).rows;
    return { start: new Date(w.s).getTime(), end: new Date(w.e).getTime() };
  }

  private async dayStart(ctx: Ctx, zone: string, day: string): Promise<number> {
    const [w] = (await ctx.tx.execute<{ s: Date }>(sql`select (${day}::date::timestamp at time zone ${zone}) as s`)).rows;
    return new Date(w.s).getTime();
  }

  private clock(ms: number, zone: string) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
  }

  private shiftsOf(ctx: Ctx, plantId: string) {
    return ctx.tx.select({ id: shifts.id, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts)
      .where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1))).orderBy(asc(shifts.startsAt));
  }

  /**
   * Where an operation may run: the plant's own machines that do it (with their speed and setup), and every job worker
   * (owner 2026-12-27: any process may go to job work; those the master names for it come first)
   */
  private async machinesFor(ctx: Ctx, plantId: string, operation: string) {
    const rows = await ctx.tx.select({
      id: machines.id, name: machines.name, speedPerHour: machines.speedPerHour, makeReadyMinutes: machines.makeReadyMinutes, plantId: machines.plantId,
      holidayListId: machines.holidayListId, floorStatus: machines.floorStatus, maxColours: machines.maxColours, minGsm: machines.minGsm, maxGsm: machines.maxGsm,
      minSheetLengthIn: machines.minSheetLengthIn, minSheetWidthIn: machines.minSheetWidthIn, maxSheetLengthIn: machines.maxSheetLengthIn, maxSheetWidthIn: machines.maxSheetWidthIn,
    })
      .from(machines).where(and(eq(machines.status, 1), eq(machines.outside, false), sql`${operation} = any(${machines.operationKinds})`)).orderBy(asc(machines.name));
    const inHouse = rows.filter((m) => !m.plantId || m.plantId === plantId).map((m) => ({ ...m, speedPerHour: m.speedPerHour === null ? null : Number(m.speedPerHour), makeReadyMinutes: m.makeReadyMinutes === null ? null : Number(m.makeReadyMinutes) }));
    return { inHouse, jobWorkers: await this.machineMaster.jobWorkersOf(ctx, plantId, operation) };
  }

  private liveSlots(ctx: Ctx, woId: string) {
    return ctx.tx.select().from(scheduleSlots).where(and(eq(scheduleSlots.woId, woId), eq(scheduleSlots.status, 'assigned')));
  }

  /**
   * From when what comes after an operation may start: a machine run's end; the day a job worker sends it back; for work
   * by hand (no run time known) its own start, so the next step may share its shift but never go before it. Finished:
   * when it really finished, whatever was planned (back early from the job worker, the next goes on the same day)
   */
  private async endOf(ctx: Ctx, zone: string, s: typeof scheduleSlots.$inferSelect) {
    const [run] = await ctx.tx.select({ at: workOrderRuns.finishedAt }).from(workOrderRuns).where(and(eq(workOrderRuns.woId, s.woId), eq(workOrderRuns.seq, s.seq), eq(workOrderRuns.status, 'done'))).limit(1);
    if (run?.at) return run.at.getTime();
    if (s.mode === 'outside') return this.dayStart(ctx, zone, s.returnDate as string);
    if (s.mode === 'manual') return (s.startsAt as Date).getTime();
    return (s.endsAt as Date).getTime();
  }

  // ------------------------------------------------------------------ one work order's placing

  /**
   * One work order on the board: each process order, where it is placed (or not yet), the ways it may be placed (the
   * compatible machines with their minutes, by hand, the job workers) and the plant's shifts
   */
  async plan(ctx: Ctx, woId: string) {
    const wo = await this.workOrders.get(ctx, woId);
    const zone = await this.zoneOf(ctx, wo.companyId);
    const slots = await this.liveSlots(ctx, woId);
    const plantShifts = await this.shiftsOf(ctx, wo.plantId);
    const names = await this.machineNames(ctx, slots.map((s) => s.machineId).filter((x): x is string => !!x));
    const shiftName = new Map(plantShifts.map((s) => [s.id, s.name]));
    const operations = [];
    // What each machine can take against what the job asks (capability: status, colours, GSM, sheet size)
    const ask = await this.jobAsk(ctx, wo);
    const coloursOver = (await this.settings.get<string>(ctx, COLOURS_OVER_PRESS, { plantId: wo.plantId })).value;
    // A machine broken down takes no new card until maintenance releases it: said on the board, not only when placing
    const downWhy = new Map<string, string | null>();
    const downOf = async (m: { id: string; name: string }) => {
      if (!downWhy.has(m.id)) {
        const down = await machineDownOf(ctx, m.id);
        downWhy.set(m.id, down ? `${m.name} is down (${down.number}, ${down.status.replace(/_/g, ' ')}): place it on another machine or at a job worker` : null);
      }
      return downWhy.get(m.id) ?? null;
    };
    for (const op of wo.operations) {
      const { inHouse, jobWorkers } = await this.machinesFor(ctx, wo.plantId, op.operation);
      const down = new Map<string, string | null>();
      for (const m of inHouse) down.set(m.id, await downOf(m));
      const slot = slots.find((s) => s.seq === op.seq) ?? null;
      operations.push({
        seq: op.seq, operation: op.operation, label: op.label, after: op.after, inQty: op.inQty, inUnit: op.inUnit,
        modes: [...(inHouse.length ? ['machine'] : ['manual']), ...(jobWorkers.length ? ['outside'] : [])] as SlotMode[],
        machines: inHouse.map((m) => {
          let minutes: number | null = null; let why: string | null = null;
          try { minutes = machineMinutes(m, op.inQty); } catch (e) { why = (e as Error).message; }
          why = down.get(m.id) ?? machineFitWhy(m, op, ask, coloursOver) ?? why;
          return { id: m.id, name: m.name, minutes, setupMinutes: minutes === null ? null : Math.min(minutes, Math.round(Number(m.makeReadyMinutes) || 0)), why };
        }),
        jobWorkers,
        tools: wo.tools.filter((t) => (OPERATION_TOOLS[op.operation] ?? []).includes(t.kind)).map((t) => ({ kind: t.kind, label: t.label, toolCode: t.toolCode, says: t.says, ready: t.ready })),
        slot: slot && this.slotView(slot, zone, names, shiftName),
        // Released on its card (owner 2026-12-24): its slot is kept; until then its checklist (the Release button's hover)
        released: op.released, releaseWhy: op.releaseWhy,
        // Not placed yet while the ones before it are not finished and passed QC (owner 2026-12-25; a setting)
        placeWhy: slot ? null : waitsForWords(op.label, op.waitsFor, 'placed'),
      });
    }
    return {
      id: wo.id, number: wo.number, status: wo.status, productName: wo.productName, targetQty: wo.targetQty, dueDate: wo.dueDate, priority: wo.priority,
      readyWhy: wo.readyWhy, shifts: plantShifts, operations, placed: operations.filter((o) => o.slot).length,
      canPlace: !this.gateWhy(wo), placeWhy: this.gateWhy(wo),
    };
  }

  /** Whether its operations may be placed now: Ready to schedule, released or running (an operation not released yet) */
  private gateWhy(wo: { number: string; status: string; readyWhy: string[] }): string | null {
    if (['ready_to_schedule', 'released', 'running'].includes(wo.status)) return null;
    if (wo.status === 'material_pending') return `${wo.number} is waiting for its MR: it is scheduled once its MR is approved (${wo.readyWhy.join('; ')})`;
    return `${wo.number} is ${wo.status.replace(/_/g, ' ')}: only a work order Ready to schedule is placed on the board`;
  }

  private async machineNames(ctx: Ctx, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(inArray(machines.id, [...new Set(ids)]));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private slotView(s: typeof scheduleSlots.$inferSelect, zone: string, names: Map<string, string>, shiftName: Map<string, string>) {
    const time = s.startsAt && s.endsAt ? `${this.clock(s.startsAt.getTime(), zone)}–${this.clock(s.endsAt.getTime(), zone)}` : null;
    const where = s.mode === 'outside'
      ? `${names.get(s.machineId as string) ?? 'Job worker'}: sent ${s.sendDate}, back ${s.returnDate}`
      : `${s.mode === 'machine' ? names.get(s.machineId as string) ?? 'Machine' : MODE_WORDS.manual}, ${s.slotDate} ${shiftName.get(s.shiftId as string) ?? ''}${time && s.mode === 'machine' ? ` ${time}` : ''}`.replace(/\s+/g, ' ').trim();
    return {
      id: s.id, mode: s.mode, modeWord: MODE_WORDS[s.mode as SlotMode], machineId: s.machineId, machineName: s.machineId ? names.get(s.machineId) ?? null : null,
      shiftId: s.shiftId, shiftName: s.shiftId ? shiftName.get(s.shiftId) ?? null : null, date: s.slotDate, startsAt: s.startsAt, endsAt: s.endsAt, time, minutes: s.minutes, setupMinutes: s.setupMinutes, runMinutes: s.minutes !== null && s.setupMinutes !== null ? s.minutes - s.setupMinutes : null,
      sendDate: s.sendDate, returnDate: s.returnDate, where,
    };
  }

  /**
   * Places one process order (PDF page 6 steps 02-04). Refused: a work order not Ready to schedule (the open lines said),
   * an operation already placed, one placed before what it comes after (and, owner 2026-12-25, before that one is
   * finished with its QC passed: a setting), a day past, a machine that does not do it or
   * has no speed or setup, no room in the shift (the next free shift said), a tool held by another slot then
   */
  async place(ctx: Ctx, woId: string, seq: number, input: PlaceInput) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
    const wo = await this.workOrders.get(ctx, woId);
    const gate = this.gateWhy(wo);
    if (gate) throw new DomainError(gate, 409);
    const op = wo.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${wo.number} has no operation ${seq}`, 404);
    const mode = modeOf(input.mode);
    const zone = await this.zoneOf(ctx, wo.companyId);
    const today = localToday(zone);
    const slots = await this.liveSlots(ctx, woId);
    const mine = slots.find((s) => s.seq === seq);
    if (mine) throw new DomainError(`Operation ${seq} (${op.label}) is placed already: take it off first to place it again`, 409);
    // In route order: after every operation it comes after, from when that one is done
    let notBefore = 0;
    for (const a of op.after) {
      const before = slots.find((s) => s.seq === a);
      const label = wo.operations.find((o) => o.seq === a)?.label ?? `operation ${a}`;
      if (!before) throw new DomainError(`Place operation ${a} (${label}) first: ${op.label} comes after it`, 409);
      notBefore = Math.max(notBefore, await this.endOf(ctx, zone, before));
    }
    const waits = waitsForWords(op.label, op.waitsFor, 'placed');
    if (waits) throw new DomainError(waits, 409);
    const { inHouse, jobWorkers } = await this.machinesFor(ctx, wo.plantId, op.operation);
    const toolsUsed = wo.tools.filter((t) => t.toolId && (OPERATION_TOOLS[op.operation] ?? []).includes(t.kind));
    for (const t of toolsUsed) {
      const why = reuseBlockedWhy(t.toolCode as string, t.condition as string);
      if (why) throw new DomainError(`${op.label} uses ${why}`, 409);
    }

    let row: typeof scheduleSlots.$inferInsert;
    let window: Window;
    if (mode === 'outside') {
      const chosen = jobWorkers.find((m) => m.id === input.machineId || m.supplierId === input.machineId);
      if (!chosen) throw new DomainError(jobWorkers.length ? `Choose the job worker for ${op.label}: ${jobWorkers.map((m) => m.name).join(', ')}` : 'No job worker yet: give a supplier the job work role (Master › Supplier)', 422);
      const send = this.day(input.sendDate, 'the send day');
      const back = this.day(input.returnDate, 'the return day');
      if (send < today) throw new DomainError(`The send day (${send}) is past`, 422);
      if (back < send) throw new DomainError(`It comes back (${back}) before it is sent (${send})`, 422);
      if (notBefore && (await this.dayStart(ctx, zone, send)) + 86_400_000 <= notBefore) throw new DomainError(`It is sent ${send}, before the operation it comes after is done`, 409);
      const { machine: worker } = await this.machineMaster.jobWorkerAt(ctx, chosen.id, wo.plantId);
      row = { tenantId: ctx.tenantId, woId, seq, mode, machineId: worker.id, sendDate: send, returnDate: back, createdBy: ctx.userId };
      window = { start: await this.dayStart(ctx, zone, send), end: (await this.dayStart(ctx, zone, back)) + 86_400_000 };
    } else {
      const day = this.day(input.date, 'the day');
      if (day < today) throw new DomainError(`${day} is past: place it today or later`, 422);
      const plantShifts = await this.shiftsOf(ctx, wo.plantId);
      if (!plantShifts.length) throw new DomainError('This plant has no shifts: add them in Master › Shifts', 422);
      const shift = plantShifts.find((s) => s.id === input.shiftId);
      if (!shift) throw new DomainError(`Choose the shift: ${plantShifts.map((s) => s.name).join(', ')}`, 422);
      const w = await this.windowOf(ctx, zone, day, shift);
      if (mode === 'manual') {
        if (inHouse.length) throw new DomainError(`${op.label} is done on a machine (${inHouse.map((m) => m.name).join(', ')}): place it on one`, 422);
        const off = await this.holidayWhy(ctx, wo.plantId, null, day);
        if (off) throw new DomainError(off, 409);
        const start = Math.max(w.start, notBefore);
        if (start >= w.end) throw new DomainError(`${shift.name} on ${day} ends before the operation it comes after is done: choose a later shift`, 409);
        row = { tenantId: ctx.tenantId, woId, seq, mode, shiftId: shift.id, slotDate: day, startsAt: new Date(start), endsAt: new Date(w.end), createdBy: ctx.userId };
        window = { start, end: w.end };
      } else {
        const machine = inHouse.find((m) => m.id === input.machineId);
        if (!machine) throw new DomainError(inHouse.length ? `Choose a machine that does ${op.label}: ${inHouse.map((m) => m.name).join(', ')}` : `No machine does ${op.label}: place it by hand or at a job worker`, 422);
        // A machine broken down takes no new card until maintenance releases it (step 11; PDF page 14 step 01)
        const down = await machineDownOf(ctx, machine.id);
        if (down) throw new DomainError(`${machine.name} is down (${down.number}, ${down.status.replace(/_/g, ' ')}): place it on another machine or at a job worker`, 409);
        const off = await this.holidayWhy(ctx, wo.plantId, machine.holidayListId, day);
        if (off) throw new DomainError(off, 409);
        // What the machine can take: its status set by hand, the job's colours, paper weight and sheet size
        const unfit = machineFitWhy(machine, op, await this.jobAsk(ctx, wo), (await this.settings.get<string>(ctx, COLOURS_OVER_PRESS, { plantId: wo.plantId })).value);
        if (unfit) throw new DomainError(unfit, 409);
        const minutes = machineMinutes(machine, op.inQty);
        // One placing a machine at a time: the busy times read under its lock
        await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`slot-machine:${machine.id}`}))`);
        const busy = await this.busyOn(ctx, machine.id, w);
        const start = firstFit(w, busy, minutes, notBefore);
        if (start === null) {
          const free = freeMinutes(w, busy, notBefore);
          const next = await this.nextFree(ctx, zone, wo.plantId, machine, minutes, day, shift.id, notBefore);
          const kept = await this.maintenanceOn(ctx, machine.id, w);
          const keptWords = kept.length ? ` (maintenance planned ${kept.map((k) => `${this.clock(k.start, zone)}–${this.clock(k.end, zone)}: ${k.work}`).join('; ')})` : '';
          throw new DomainError(`${machine.name} has ${free} minutes free in ${shift.name} on ${day}${keptWords}; ${op.label} needs ${minutes}. ${next ? `Next free: ${next}` : `Nothing free in the next ${LOOK_AHEAD_DAYS} days: choose another machine, an extra shift or a job worker`}`, 409);
        }
        row = { tenantId: ctx.tenantId, woId, seq, mode, machineId: machine.id, shiftId: shift.id, slotDate: day, startsAt: new Date(start), endsAt: new Date(start + minutes * 60_000), minutes, setupMinutes: Math.min(minutes, Math.max(0, Math.round(Number(machine.makeReadyMinutes) || 0))), createdBy: ctx.userId };
        window = { start, end: start + minutes * 60_000 };
      }
    }
    // Its tools held for its time: never two slots at once (PDF page 16)
    await this.refuseClash(ctx, zone, toolsUsed, window);
    const [made] = await ctx.tx.insert(scheduleSlots).values(row).returning({ id: scheduleSlots.id });
    await this.holdTools(ctx, woId, made.id, toolsUsed, window);
    // Its placing in the work order's history (the architecture flow: every step of a job leaves its entry)
    const where = mode === 'outside' ? `at the job worker, ${row.sendDate} to ${row.returnDate}` : `${row.slotDate}${mode === 'machine' ? `, ${row.minutes} min` : ', by hand'}`;
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'event', kind: 'operation_placed', changes: [{ field: 'placed', label: `Operation ${seq} ${op.label}`, from: null, to: where }], reason: `Operation ${seq} ${op.label} placed` });
    return this.plan(ctx, woId);
  }

  /** Refused when one of these tools is reserved by another slot for part of this time (each tool locked while read) */
  private async refuseClash(ctx: Ctx, zone: string, used: { toolId: string | null; toolCode: string | null }[], window: Window) {
    for (const t of used) {
      await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`slot-tool:${t.toolId}`}))`);
      const held = await ctx.tx.select({ woId: toolReservations.woId, startsAt: toolReservations.startsAt, endsAt: toolReservations.endsAt, number: documents.number })
        .from(toolReservations).innerJoin(documents, eq(documents.id, toolReservations.woId))
        .where(and(eq(toolReservations.toolId, t.toolId as string), eq(toolReservations.status, 'active')));
      const clash = held.find((h) => overlaps(window, { start: h.startsAt.getTime(), end: h.endsAt.getTime() }));
      if (clash) throw new DomainError(`${t.toolCode} is reserved for ${clash.number} from ${this.clock(clash.startsAt.getTime(), zone)} ${clash.startsAt.toISOString().slice(0, 10)} to ${this.clock(clash.endsAt.getTime(), zone)}: choose another time`, 409);
    }
  }

  private async holdTools(ctx: Ctx, woId: string, slotId: string, used: { toolId: string | null }[], window: Window) {
    for (const t of used) {
      await ctx.tx.insert(toolReservations).values({ tenantId: ctx.tenantId, toolId: t.toolId as string, slotId, woId, startsAt: new Date(window.start), endsAt: new Date(window.end) });
    }
  }

  /**
   * One operation released on its card (PDF page 8; owner 2026-12-24: operation by operation, in route order): first
   * its tools made since it was placed (plates come after scheduling) are reserved for its slot, refused on a clash with
   * another slot; then its release checks and its release. A tool not Ready yet is said by the checks
   */
  async releaseOperation(ctx: Ctx, woId: string, seq: number) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
    const wo = await this.workOrders.get(ctx, woId);
    const op = wo.operations.find((o) => o.seq === seq);
    const slot = (await this.liveSlots(ctx, woId)).find((s) => s.seq === seq);
    if (op && slot && !op.released && !op.releaseWhy.length) {
      const zone = await this.zoneOf(ctx, wo.companyId);
      const held = await ctx.tx.select({ toolId: toolReservations.toolId }).from(toolReservations)
        .where(and(eq(toolReservations.slotId, slot.id), eq(toolReservations.status, 'active')));
      const used = wo.tools.filter((t) => t.toolId && t.condition === 'ready' && (OPERATION_TOOLS[op.operation] ?? []).includes(t.kind) && !held.some((h) => h.toolId === t.toolId));
      if (used.length) {
        const window = slot.mode === 'outside'
          ? { start: await this.dayStart(ctx, zone, slot.sendDate as string), end: (await this.dayStart(ctx, zone, slot.returnDate as string)) + 86_400_000 }
          : { start: (slot.startsAt as Date).getTime(), end: (slot.endsAt as Date).getTime() };
        await this.refuseClash(ctx, zone, used, window);
        await this.holdTools(ctx, woId, slot.id, used, window);
      }
    }
    await this.workOrders.releaseOperation(ctx, woId, seq);
    return this.plan(ctx, woId);
  }

  /** Every operation released in route order (scripts and tests; the screens release one card at a time) */
  async release(ctx: Ctx, woId: string) {
    return this.workOrders.releaseAll(ctx, woId, (seq) => this.releaseOperation(ctx, woId, seq));
  }

  /** One operation taken back to scheduling with why (its card's button): its slot and tools kept, to change */
  async unreleaseOperation(ctx: Ctx, woId: string, seq: number, reason: unknown) {
    await this.workOrders.unreleaseOperation(ctx, woId, seq, reason);
    return this.plan(ctx, woId);
  }

  /** Takes a placed operation off the board (its tools freed); refused while something placed comes after it */
  async takeOff(ctx: Ctx, woId: string, seq: number, reason?: string | null) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
    const wo = await this.workOrders.get(ctx, woId);
    const gate = this.gateWhy(wo);
    if (gate) throw new DomainError(gate, 409);
    const slots = await this.liveSlots(ctx, woId);
    const slot = slots.find((s) => s.seq === seq);
    if (!slot) throw new DomainError(`Operation ${seq} is not placed`, 409);
    const op = wo.operations.find((o) => o.seq === seq);
    if (op?.released) throw new DomainError(`Operation ${seq} (${op.label}) is released: take it back to scheduling on its card to change its slot`, 409);
    const later = wo.operations.filter((o) => o.after.includes(seq) && slots.some((s) => s.seq === o.seq));
    if (later.length) throw new DomainError(`Take off ${later.map((o) => `operation ${o.seq} (${o.label})`).join(', ')} first: ${later.length > 1 ? 'they come' : 'it comes'} after this one`, 409);
    const text = reason?.trim() || null;
    await this.workOrders.dropSlots(ctx, woId, text ?? 'Taken off the board', [slot.id]);
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'event', kind: 'operation_taken_off', changes: [{ field: 'placed', label: `Operation ${seq} ${op?.label ?? ''}`.trim(), from: 'placed', to: null }], reason: text ?? `Operation ${seq} taken off the board` });
    return this.plan(ctx, woId);
  }

  private day(v: unknown, what: string): string {
    const d = String(v ?? '').trim();
    if (!DAY_RE.test(d) || Number.isNaN(Date.parse(d))) throw new DomainError(`Give ${what} (YYYY-MM-DD)`, 422);
    return d;
  }

  private async busyOn(ctx: Ctx, machineId: string, w: Window) {
    const rows = await ctx.tx.select({ startsAt: scheduleSlots.startsAt, endsAt: scheduleSlots.endsAt }).from(scheduleSlots)
      .where(and(eq(scheduleSlots.machineId, machineId), eq(scheduleSlots.status, 'assigned'), eq(scheduleSlots.mode, 'machine'),
        sql`${scheduleSlots.startsAt} < ${new Date(w.end)} and ${scheduleSlots.endsAt} > ${new Date(w.start)}`, STILL_ON));
    // Planned maintenance takes its time too (the architecture flow, APS: no job during planned maintenance)
    const kept = await this.maintenanceOn(ctx, machineId, w);
    return [...rows.map((r) => ({ start: (r.startsAt as Date).getTime(), end: (r.endsAt as Date).getTime() })), ...kept.map((k) => ({ start: k.start, end: k.end }))];
  }

  /**
   * Why no card is placed that day: a holiday of the machine's Holiday List (none: the plant's, else the company's), unless
   * the setting lets holidays be worked. Null: a working day
   */
  private async holidayWhy(ctx: Ctx, plantId: string, machineListId: string | null, day: string): Promise<string | null> {
    if ((await this.settings.get<boolean>(ctx, PLACE_ON_HOLIDAYS, { plantId })).value) return null;
    const [h] = (await ctx.tx.execute<{ description: string; list: string }>(sql`
      select h.description, l.holiday_list_name as list from holidays h join holiday_lists l on l.id = h.holiday_list_id and l.status = 1
      where h.holiday_date = ${day}::date and h.holiday_list_id = coalesce(${machineListId}::uuid,
        (select p.default_holiday_list_id from plants p where p.id = ${plantId}),
        (select c.default_holiday_list_id from plants p join companies c on c.id = p.company_id where p.id = ${plantId}))
      limit 1`)).rows;
    return h ? `${day} is a holiday (${h.description}, ${h.list}): choose another day` : null;
  }

  /** The machine's planned maintenance inside this time */
  private async maintenanceOn(ctx: Ctx, machineId: string, w: Window) {
    const rows = await ctx.tx.select({ startsAt: machineMaintenance.startsAt, endsAt: machineMaintenance.endsAt, work: machineMaintenance.work }).from(machineMaintenance)
      .where(and(eq(machineMaintenance.machineId, machineId), eq(machineMaintenance.status, 'planned'), sql`${machineMaintenance.startsAt} < ${new Date(w.end)} and ${machineMaintenance.endsAt} > ${new Date(w.start)}`));
    return rows.map((r) => ({ start: r.startsAt.getTime(), end: r.endsAt.getTime(), work: r.work }));
  }

  /** The next shift (from the chosen one on) where the minutes fit on the machine: "Day on 2026-12-26 at 08:00" */
  private async nextFree(ctx: Ctx, zone: string, plantId: string, machine: { id: string; holidayListId: string | null }, minutes: number, fromDay: string, fromShift: string, notBefore: number) {
    const machineId = machine.id;
    const plantShifts = await this.shiftsOf(ctx, plantId);
    let passed = false;
    for (let i = 0; i <= LOOK_AHEAD_DAYS; i++) {
      const day = addDays(fromDay, i);
      // A holiday takes no card: the next working day is looked at
      if (await this.holidayWhy(ctx, plantId, machine.holidayListId, day)) { passed = true; continue; }
      for (const s of plantShifts) {
        if (!passed) { if (s.id === fromShift) passed = true; continue; }
        const w = await this.windowOf(ctx, zone, day, s);
        const at = firstFit(w, await this.busyOn(ctx, machineId, w), minutes, notBefore);
        if (at !== null) return `${s.name} on ${day} at ${this.clock(at, zone)}`;
      }
      passed = true;
    }
    return null;
  }

  // ------------------------------------------------------------------ the board

  /**
   * The board for a day (PDF page 6, by machine): every in-house machine of the plant with its slots that day, what is
   * done by hand that day, and what is at job workers over that day; plus the work orders Ready to schedule, due first
   */
  async board(ctx: Ctx, query: { date?: string | null; plantId?: string | null }) {
    const ready = await ctx.tx.select({ id: workOrders.id, number: documents.number, plantId: workOrders.plantId, companyId: workOrders.companyId, dueDate: workOrders.dueDate, priority: workOrders.priority })
      .from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(and(eq(documents.status, 'ready_to_schedule'), inPlants(ctx, workOrders.plantId)))
      .orderBy(asc(workOrders.dueDate), sql`case ${workOrders.priority} when 'urgent' then 0 when 'high' then 1 else 2 end`);
    const plantId = query.plantId ?? ready[0]?.plantId ?? ctx.plantIds?.[0] ?? (await ctx.tx.select({ plantId: machines.plantId }).from(machines).where(eq(machines.status, 1)).limit(1))[0]?.plantId ?? null;
    const [anyCompany] = await ctx.tx.select({ id: companies.id, timeZone: companies.timeZone }).from(companies).limit(1);
    const zone = ready[0] ? await this.zoneOf(ctx, ready[0].companyId) : anyCompany?.timeZone ?? 'Asia/Kolkata';
    const day = query.date && DAY_RE.test(query.date) ? query.date : localToday(zone);
    const plantShifts = plantId ? await this.shiftsOf(ctx, plantId) : [];
    const all = await ctx.tx.select({ id: machines.id, name: machines.name, outside: machines.outside, kinds: machines.operationKinds, plantId: machines.plantId }).from(machines).where(eq(machines.status, 1)).orderBy(asc(machines.name));
    const here = all.filter((m) => !plantId || !m.plantId || m.plantId === plantId);
    const names = new Map(all.map((m) => [m.id, m.name]));
    const shiftName = new Map(plantShifts.map((s) => [s.id, s.name]));
    // Every slot of the day, the finished ones too (the day's picture: what ran and what is still to run), each said which
    const daySlots = await ctx.tx.select({ slot: scheduleSlots, number: documents.number, done: sql<boolean>`not (${STILL_ON})` }).from(scheduleSlots).innerJoin(documents, eq(documents.id, scheduleSlots.woId))
      .where(and(eq(scheduleSlots.status, 'assigned'), ctx.plantIds ? sql`${scheduleSlots.woId} in (select w.id from work_orders w where ${inPlants(ctx, sql`w.plant_id`)})` : undefined, sql`(${scheduleSlots.slotDate} = ${day} or (${scheduleSlots.mode} = 'outside' and ${scheduleSlots.sendDate} <= ${day} and ${scheduleSlots.returnDate} >= ${day}))`))
      .orderBy(asc(scheduleSlots.startsAt));
    const labels = await this.workOrders.operationLabels(ctx, [...new Set(daySlots.map((d) => d.slot.woId))]);
    const view = (d: (typeof daySlots)[number]) => ({ ...this.slotView(d.slot, zone, names, shiftName), woId: d.slot.woId, woNumber: d.number, seq: d.slot.seq, done: d.done, label: labels.get(`${d.slot.woId}:${d.slot.seq}`) ?? `Operation ${d.slot.seq}` });
    // The day on a time line (the machine-wise view): each shift's own hours, the whole day from the first to the last
    const shiftTimes = await Promise.all(plantShifts.map(async (sh) => ({ ...sh, ...(await this.windowOf(ctx, zone, day, sh)) })));
    const span = shiftTimes.length ? { start: Math.min(...shiftTimes.map((x) => x.start)), end: Math.max(...shiftTimes.map((x) => x.end)) } : null;
    const inHouse = here.filter((m) => !m.outside);
    const kept = new Map<string, { start: number; end: number; work: string }[]>();
    const down = new Map<string, string>();
    for (const m of inHouse) {
      if (span) kept.set(m.id, await this.maintenanceOn(ctx, m.id, span));
      const broken = await machineDownOf(ctx, m.id);
      if (broken) down.set(m.id, `${broken.number ?? 'Breakdown'} (${broken.status.replace(/_/g, ' ')})`);
    }
    return {
      date: day, plantId, shifts: shiftTimes.map((x) => ({ id: x.id, name: x.name, startsAt: x.startsAt, endsAt: x.endsAt, from: new Date(x.start), to: new Date(x.end) })),
      span: span ? { from: new Date(span.start), to: new Date(span.end), now: new Date() } : null,
      machines: inHouse.map((m) => ({
        id: m.id, name: m.name, operations: m.kinds, slots: daySlots.filter((d) => d.slot.mode === 'machine' && d.slot.machineId === m.id).map(view),
        maintenance: (kept.get(m.id) ?? []).map((k) => ({ from: new Date(k.start), to: new Date(k.end), work: k.work, time: `${this.clock(k.start, zone)}–${this.clock(k.end, zone)}` })),
        down: down.get(m.id) ?? null,
      })),
      byHand: daySlots.filter((d) => d.slot.mode === 'manual').map(view),
      outside: daySlots.filter((d) => d.slot.mode === 'outside').map(view),
      ready: await Promise.all(ready.map(async (r) => ({
        id: r.id, number: r.number, dueDate: r.dueDate, priority: r.priority,
        placed: (await this.liveSlots(ctx, r.id)).length, operations: (await this.workOrders.operationLabels(ctx, [r.id])).size,
      }))),
    };
  }
}

