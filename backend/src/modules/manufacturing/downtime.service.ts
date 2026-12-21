import { randomUUID } from 'node:crypto';
import { EXPORT_PAGING } from '../../common/paging';
import { likeText } from '../../common/like';
import { DateRange, onLocalDays } from '../../common/list-filters';
import { sortOf } from '../../common/list-sort';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { addDays, fromLocalDateTime, localToday, toLocalDateTime, DEFAULT_TIME_ZONE } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, documents, downtimeEntries, floorPeople, jobCards, machines, operationCards, plants, reasons, shifts, users } from '../../db/schema';
import { LIVE_CARD, OperationCardService } from './operation-card.service';

/** The Downtime Entry's document type (ERPNext: Downtime Entry) */
export const DTE = 'DTE';

export interface DowntimeInput {
  plantId?: string;
  machineId?: string;
  reasonId?: string;
  /** Local date and time at the plant ('YYYY-MM-DDTHH:mm'), or an ISO instant */
  from?: string;
  to?: string | null;
  operatorId?: string | null;
  shiftId?: string | null;
  opcId?: string | null;
  note?: string | null;
}

/** A minute of slack for a clock a little ahead of the server's */
const SKEW_MS = 5 * 60 * 1000;
const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60000));
const FIELDS = ['machineId', 'reasonId', 'fromAt', 'toAt', 'operatorId', 'shiftId', 'opcId', 'note'] as const;

/**
 * Downtime Entries (backend/docs/manufacturing-erp-flow.md F9; ERPNext: Downtime Entry and its Downtime Analysis): a
 * machine stopped from–to and why, typed at a desk (D5). Running while it has no end (the machine is down now), ended
 * once it has one, cancelled with a reason. A machine is never down twice at once; nothing ends in the future
 */
@Injectable()
export class DowntimeService {
  constructor(private readonly docs: DocumentService, private readonly audit: AuditService, private readonly opcs: OperationCardService) {}

  private async plantOf(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  /**
   * The card on each machine with work not entered (owner 2026-12-03): running now, or paused with runs its Complete has
   * not entered yet; the running one first
   */
  async runningOn(ctx: Ctx, machineIds: string[]) {
    type Run = { opcId: string; number: string; jobNumber: string; state: 'running' | 'paused' };
    if (!machineIds.length) return new Map<string, Run>();
    const rows = (await ctx.tx.execute<{ machine_id: string; opc_id: string; number: string; job_number: string; running: boolean }>(sql`
      select t.machine_id, t.opc_id, d.number, jd.number as job_number, bool_or(t.ended_at is null) as running from operation_card_timers t
      join documents d on d.id = t.opc_id join operation_cards c on c.id = t.opc_id join documents jd on jd.id = c.card_id
      where t.row_id is null and d.status not in ('completed', 'cancelled') and t.machine_id in (${sql.join(machineIds.map((m) => sql`${m}`), sql`, `)})
      group by t.machine_id, t.opc_id, d.number, jd.number order by bool_or(t.ended_at is null) asc`)).rows;
    return new Map(rows.map((r) => [r.machine_id, { opcId: r.opc_id, number: r.number, jobNumber: r.job_number, state: r.running ? 'running' : 'paused' } as Run]));
  }

  /** What the form offers at the plant: its machines, downtime reasons, people, shifts and running Operation Cards; now there */
  async form(ctx: Ctx, plantId: string) {
    const plant = await this.plantOf(ctx, plantId);
    const plantMachines = await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(and(eq(machines.plantId, plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
    const running = await this.runningOn(ctx, plantMachines.map((m) => m.id));
    return {
      now: toLocalDateTime(new Date(), plant.timeZone),
      // Each machine's card running now (owner 2026-12-03): a breakdown is entered once it is completed
      running: plantMachines.filter((m) => running.has(m.id)).map((m) => ({ machineId: m.id, ...(running.get(m.id) as { opcId: string; number: string; jobNumber: string; state: string }) })),
      machines: plantMachines,
      reasons: await ctx.tx.select({ id: reasons.id, label: reasons.label, needsNote: reasons.needsNote }).from(reasons).where(and(eq(reasons.kind, 'downtime'), eq(reasons.status, 1))).orderBy(asc(reasons.label)),
      people: await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(and(eq(floorPeople.plantId, plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name)),
      shifts: await ctx.tx.select({ id: shifts.id, name: shifts.name }).from(shifts).where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1))).orderBy(asc(shifts.name)),
      operationCards: await ctx.tx.select({ id: operationCards.id, number: documents.number, operation: operationCards.operation, machineId: operationCards.machineId, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
        .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
        .where(and(eq(operationCards.plantId, plantId), inArray(documents.status, LIVE_CARD))).orderBy(desc(documents.createdAt)).limit(200),
    };
  }

  /** An instant from the form: a local date and time at the plant, or an ISO instant with its offset */
  private instant(value: unknown, timeZone: string, what: string): Date {
    const text = typeof value === 'string' ? value.trim() : '';
    const at = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? new Date(text) : fromLocalDateTime(text, timeZone);
    if (!at || Number.isNaN(at.getTime())) throw new DomainError(`${what}: give a date and time (YYYY-MM-DD HH:mm)`, 422);
    return at;
  }

  /** The entry's values, checked; `before`: the entry being edited */
  private async values(ctx: Ctx, plant: { id: string; timeZone: string }, input: DowntimeInput, before?: Awaited<ReturnType<DowntimeService['row']>>) {
    const pick = <K extends keyof DowntimeInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const machineId = String(pick('machineId', before?.machineId) ?? '');
    const [machine] = machineId ? await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1) : [];
    if (!machine) throw new DomainError('Choose the machine that stopped', 422);
    if (machine.plantId !== plant.id) throw new DomainError(`${machine.name} is at another plant`, 422);
    const reasonId = String(pick('reasonId', before?.reasonId) ?? '');
    const [reason] = reasonId ? await ctx.tx.select({ id: reasons.id, label: reasons.label, needsNote: reasons.needsNote, kind: reasons.kind, status: reasons.status }).from(reasons).where(eq(reasons.id, reasonId)).limit(1) : [];
    if (!reason || reason.kind !== 'downtime') throw new DomainError('Choose why it stopped (a downtime reason)', 422);
    if (reason.status !== 1 && reason.id !== before?.reasonId) throw new DomainError(`"${reason.label}" is no longer in use: choose another reason`, 422);
    const now = Date.now();
    const fromRaw = pick('from', before ? before.fromAt.toISOString() : undefined);
    const fromAt = this.instant(fromRaw, plant.timeZone, 'From');
    if (fromAt.getTime() > now + SKEW_MS) throw new DomainError('From is in the future: a downtime is entered once it has begun', 422);
    const toRaw = pick('to', before?.toAt ? before.toAt.toISOString() : null);
    const toAt = toRaw === null || toRaw === '' ? null : this.instant(toRaw, plant.timeZone, 'To');
    if (toAt && toAt.getTime() <= fromAt.getTime()) throw new DomainError('To is not after From', 422);
    if (toAt && toAt.getTime() > now + SKEW_MS) throw new DomainError('To is in the future: leave it empty while the machine is still down, and end it when it runs again', 422);
    const note = (pick('note', before?.note ?? null) as string | null)?.trim() || null;
    // No note asked (owner 2026-12-03: the entry is its workstation, operator, shift, reason, card and times); one sent is kept
    // Each optional reference of the plant
    const atPlant = (r: { id: string; plantId: string } | undefined, what: string) => {
      if (!r) throw new DomainError(`${what} not found`, 404);
      if (r.plantId !== plant.id) throw new DomainError(`That ${what.toLowerCase()} is of another plant`, 422);
      return r.id;
    };
    const operatorAsked = pick('operatorId', before?.operatorId ?? null) as string | null;
    const shiftAsked = pick('shiftId', before?.shiftId ?? null) as string | null;
    const opcAsked = pick('opcId', before?.opcId ?? null) as string | null;
    const operatorId = operatorAsked ? atPlant((await ctx.tx.select({ id: floorPeople.id, plantId: floorPeople.plantId }).from(floorPeople).where(eq(floorPeople.id, operatorAsked)).limit(1))[0], 'Operator') : null;
    const shiftId = shiftAsked ? atPlant((await ctx.tx.select({ id: shifts.id, plantId: shifts.plantId }).from(shifts).where(eq(shifts.id, shiftAsked)).limit(1))[0], 'Shift') : null;
    const opcId = opcAsked ? atPlant((await ctx.tx.select({ id: operationCards.id, plantId: operationCards.plantId }).from(operationCards).where(eq(operationCards.id, opcAsked)).limit(1))[0], 'Operation Card') : null;
    if (opcId && opcId !== before?.opcId) {
      const [op] = await ctx.tx.select({ number: documents.number, status: documents.status, machineId: operationCards.machineId, machineName: machines.name }).from(operationCards)
        .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).where(eq(operationCards.id, opcId)).limit(1);
      if (op.status === 'cancelled') throw new DomainError(`${op.number} is cancelled`, 422);
      if (op.machineId && op.machineId !== machine.id) throw new DomainError(`${op.number} runs on ${op.machineName}, not ${machine.name}`, 422);
    }
    return { machine, reason, fromAt, toAt, operatorId, shiftId, opcId, note };
  }

  /** A machine is never down twice at once: another live entry of it whose time meets this one is refused, named */
  private async assertFree(ctx: Ctx, machine: { id: string; name: string }, fromAt: Date, toAt: Date | null, exceptId?: string) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`downtime:${ctx.tenantId}:${machine.id}`}, 0))`);
    const [other] = (await ctx.tx.execute<{ number: string; from_at: Date; to_at: Date | null }>(sql`
      select d.number, e.from_at, e.to_at from downtime_entries e join documents d on d.id = e.id
      where e.machine_id = ${machine.id} and d.status <> 'cancelled' ${exceptId ? sql`and e.id <> ${exceptId}` : sql``}
        and e.from_at < ${toAt ? toAt.toISOString() : 'infinity'}::timestamptz and coalesce(e.to_at, 'infinity'::timestamptz) > ${fromAt.toISOString()}::timestamptz
      order by e.from_at limit 1`)).rows;
    if (other) throw new DomainError(`${machine.name} is already down then: ${other.number}${other.to_at ? '' : ' (still running: end it first)'}`, 409);
  }

  /**
   * Entered: running while it has no end, ended once it has one. A breakdown entered while a card on the machine runs,
   * or is paused with its work not entered, is refused (owner 2026-12-03): Complete it first, so what it did before the
   * breakdown is known
   */
  async create(ctx: Ctx, input: DowntimeInput) {
    if (!input.plantId) throw new DomainError('Give the plant', 422);
    const plant = await this.plantOf(ctx, input.plantId);
    const v = await this.values(ctx, plant, input);
    // From this very minute (the form's "now", to the minute): from this instant, so it never meets one ended moments ago
    const sinceFrom = Date.now() - v.fromAt.getTime();
    if (!v.toAt && sinceFrom >= 0 && sinceFrom < 60000) v.fromAt = new Date();
    // ERPNext's Downtime Entry › Operator (required): one entered by hand names who saw it, where the plant has floor
    // people (a Pause on the console carries its card's operator)
    if (!v.operatorId && !v.opcId) {
      const [anyone] = await ctx.tx.select({ id: floorPeople.id }).from(floorPeople).where(and(eq(floorPeople.plantId, plant.id), eq(floorPeople.status, 1))).limit(1);
      if (anyone) throw new DomainError('Operator is required: choose who was on the workstation', 422);
    }
    await this.assertFree(ctx, v.machine, v.fromAt, v.toAt);
    if (!v.toAt) {
      const run = (await this.runningOn(ctx, [v.machine.id])).get(v.machine.id);
      if (run) throw new DomainError(`${run.number} (${run.jobNumber}) is ${run.state} on ${v.machine.name}: complete it first (enter what it did so far), then enter the downtime`, 409);
    }
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: DTE, companyId: plant.companyId, plantId: plant.id, ...(v.opcId ? { from: { id: v.opcId, relation: 'downtime' } } : {}) });
    await ctx.tx.insert(downtimeEntries).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, machineId: v.machine.id, reasonId: v.reason.id, fromAt: v.fromAt, toAt: v.toAt,
      operatorId: v.operatorId, shiftId: v.shiftId, opcId: v.opcId, note: v.note, createdBy: ctx.userId,
    });
    if (v.toAt) await this.docs.transition(ctx, { id, action: 'end' });
    // The machine is down now: the card running on it (the machine screen, F13) is paused
    else {
      // What runs on it is paused: its card on hold
      const paused = (await ctx.tx.execute<{ opc_id: string }>(sql`update operation_card_timers set ended_at = greatest(started_at, now()), ended_by = ${ctx.userId}, ended_how = 'downtime' where machine_id = ${v.machine.id} and ended_at is null returning opc_id`)).rows;
      for (const r of paused) await this.opcs.settle(ctx, r.opc_id);
    }
    return this.get(ctx, id);
  }

  private async row(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from downtime_entries where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Downtime Entry not found', 404);
    const [r] = await ctx.tx.select().from(downtimeEntries).where(eq(downtimeEntries.id, id)).limit(1);
    return r;
  }

  /** Edited, recorded field by field; given an end it is ended (an ended one's end is never taken off) */
  async update(ctx: Ctx, id: string, input: DowntimeInput & { reason?: string | null }) {
    const before = await this.row(ctx, id);
    const doc = await this.docs.get(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is cancelled: it is not edited`, 409);
    if (doc.status === 'ended' && (input.to === null || input.to === '')) throw new DomainError(`${doc.label} is ended: its end can be changed, not taken off`, 422);
    const plant = await this.plantOf(ctx, before.plantId);
    const v = await this.values(ctx, plant, input, before);
    await this.assertFree(ctx, v.machine, v.fromAt, v.toAt, id);
    const next = { machineId: v.machine.id, reasonId: v.reason.id, fromAt: v.fromAt, toAt: v.toAt, operatorId: v.operatorId, shiftId: v.shiftId, opcId: v.opcId, note: v.note };
    const changes = diff(before as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>, [...FIELDS]);
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(downtimeEntries).set({ ...next, updatedAt: new Date() }).where(eq(downtimeEntries.id, id));
    if (v.opcId !== before.opcId) {
      if (before.opcId) await this.docs.unlink(ctx, { fromId: before.opcId, toId: id, relation: 'downtime' });
      if (v.opcId) await this.docs.link(ctx, { fromId: v.opcId, toId: id, relation: 'downtime' });
    }
    await this.audit.record(ctx, { docType: DTE, docId: id, action: 'update', changes, reason: input.reason?.trim() || undefined });
    if (doc.status === 'running' && v.toAt) await this.docs.transition(ctx, { id, action: 'end' });
    return this.get(ctx, id);
  }

  /**
   * The machine runs again: ended at `to`; none: this instant (a second after it began at least: a stop of moments, ended
   * in the minute it began, is still an entry)
   */
  async end(ctx: Ctx, id: string, input: { to?: string | null }) {
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'running') throw new DomainError(`${doc.label} is ${doc.status}: only a running downtime is ended`, 409);
    const before = await this.row(ctx, id);
    return this.update(ctx, id, { to: input.to?.trim() || new Date(Math.max(Date.now(), before.fromAt.getTime() + 1000)).toISOString() });
  }

  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the entry is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.row(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [r] = await ctx.tx.select({
      e: downtimeEntries, machineName: machines.name, reason: reasons.label, needsNote: reasons.needsNote, operatorName: floorPeople.name, shiftName: shifts.name, by: users.name, timeZone: companies.timeZone,
      opcNumber: sql<string | null>`(select number from documents od where od.id = ${qualified(downtimeEntries.opcId)})`,
      jobId: sql<string | null>`(select card_id from operation_cards oc where oc.id = ${qualified(downtimeEntries.opcId)})`,
    }).from(downtimeEntries).innerJoin(machines, eq(machines.id, downtimeEntries.machineId)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .innerJoin(companies, eq(companies.id, downtimeEntries.companyId))
      .leftJoin(floorPeople, eq(floorPeople.id, downtimeEntries.operatorId)).leftJoin(shifts, eq(shifts.id, downtimeEntries.shiftId)).leftJoin(users, eq(users.id, downtimeEntries.createdBy))
      .where(eq(downtimeEntries.id, id)).limit(1);
    if (!r) throw new DomainError('Downtime Entry not found', 404);
    const [job] = r.jobId ? await ctx.tx.select({ number: documents.number }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(eq(jobCards.id, r.jobId)).limit(1) : [];
    const e = r.e;
    return {
      id, number: doc.label, status: doc.status, companyId: e.companyId, plantId: e.plantId, machineId: e.machineId, machineName: r.machineName, reasonId: e.reasonId, reason: r.reason, needsNote: r.needsNote,
      fromAt: e.fromAt, toAt: e.toAt, from: toLocalDateTime(e.fromAt, r.timeZone), to: e.toAt ? toLocalDateTime(e.toAt, r.timeZone) : null,
      minutes: minutesBetween(e.fromAt, e.toAt ?? new Date()), operatorId: e.operatorId, operatorName: r.operatorName, shiftId: e.shiftId, shiftName: r.shiftName,
      opcId: e.opcId, opcNumber: r.opcNumber, jobId: r.jobId, jobNumber: job?.number ?? null, note: e.note, by: r.by ?? null, at: e.createdAt,
    };
  }

  /**
   * The entries, newest first: ?status running / ended / cancelled (none: every live one), or several (a list tab's, owner
   * 2026-11-17), a machine, a search; counts per status
   */
  async list(ctx: Ctx, input: { plantIds: string[]; status?: string | null; statuses?: string[] | null; machineId?: string | null; q?: string | null; page?: number; limit?: number; sort?: string | null; range?: DateRange; all?: boolean }) {
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = input.all ? EXPORT_PAGING.limit : Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const scope = input.plantIds.length ? inArray(downtimeEntries.plantId, input.plantIds) : sql`false`;
    const q = input.q?.trim();
    const like = q ? likeText(q) : null;
    const text = like ? sql`(${documents.number} ilike ${like} or ${machines.name} ilike ${like} or ${reasons.label} ilike ${like} or ${downtimeEntries.note} ilike ${like})` : sql`true`;
    // Stopped between two days, in the company's time zone (the list's From / To)
    const search = and(text, onLocalDays(downtimeEntries.fromAt, downtimeEntries.companyId, input.range ?? { from: null, to: null })) ?? sql`true`;
    const known = ['running', 'ended', 'cancelled'];
    const several = (input.statuses ?? []).filter((x) => known.includes(x));
    const statuses = several.length ? several : known.includes(input.status ?? '') ? [input.status as string] : ['running', 'ended'];
    const base = and(scope, search, input.machineId ? eq(downtimeEntries.machineId, input.machineId) : undefined);
    const rows = await ctx.tx.select({
      id: downtimeEntries.id, number: documents.number, status: documents.status, machineName: machines.name, reason: reasons.label, fromAt: downtimeEntries.fromAt, toAt: downtimeEntries.toAt,
      operatorName: floorPeople.name, opcNumber: sql<string | null>`(select number from documents od where od.id = ${qualified(downtimeEntries.opcId)})`,
      jobNumber: sql<string | null>`(select jd.number from operation_cards oc join documents jd on jd.id = oc.card_id where oc.id = ${qualified(downtimeEntries.opcId)})`, createdAt: documents.createdAt, timeZone: companies.timeZone,
    }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id)).innerJoin(machines, eq(machines.id, downtimeEntries.machineId))
      .innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId)).innerJoin(companies, eq(companies.id, downtimeEntries.companyId)).leftJoin(floorPeople, eq(floorPeople.id, downtimeEntries.operatorId))
      .where(and(base, inArray(documents.status, statuses)))
      .orderBy(...sortOf(input.sort, { number: documents.number, status: documents.status, machine: machines.name, reason: reasons.label, fromAt: downtimeEntries.fromAt, toAt: downtimeEntries.toAt, minutes: sql`coalesce(${downtimeEntries.toAt}, now()) - ${downtimeEntries.fromAt}` }, [desc(downtimeEntries.fromAt), desc(downtimeEntries.id)]))
      .limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .innerJoin(machines, eq(machines.id, downtimeEntries.machineId)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId)).where(and(base, inArray(documents.status, statuses)));
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .innerJoin(machines, eq(machines.id, downtimeEntries.machineId)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .where(and(scope, search)).groupBy(documents.status);
    const machineRows = await ctx.tx.select({ id: machines.id, name: machines.name, n: sql<number>`count(${downtimeEntries.id}) filter (where ${documents.status} = 'running')::int` }).from(machines)
      .leftJoin(downtimeEntries, eq(downtimeEntries.machineId, machines.id)).leftJoin(documents, eq(documents.id, downtimeEntries.id))
      .where(input.plantIds.length ? inArray(machines.plantId, input.plantIds) : sql`false`).groupBy(machines.id, machines.name).orderBy(asc(machines.name));
    const by = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
    return {
      data: rows.map(({ timeZone, ...r }) => ({ ...r, from: toLocalDateTime(r.fromAt, timeZone), to: r.toAt ? toLocalDateTime(r.toAt, timeZone) : null, minutes: minutesBetween(r.fromAt, r.toAt ?? new Date()) })),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
      counts: { running: by('running'), ended: by('ended'), cancelled: by('cancelled'), all: by('running') + by('ended') },
      machines: machineRows,
    };
  }

  /**
   * Downtime Analysis (ERPNext: the Downtime Analysis report): the live entries' minutes from `from` to `to` (local dates
   * at the plants, both days whole; a running one up to now; an entry across the edges only its part inside), by machine
   * and by reason, each with its entries; the machines most down first
   */
  async analysis(ctx: Ctx, input: { plantIds: string[]; from?: string | null; to?: string | null; machineId?: string | null }) {
    const [tz] = input.plantIds.length ? await ctx.tx.select({ timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(inArray(plants.id, input.plantIds)).limit(1) : [];
    const timeZone = tz?.timeZone ?? DEFAULT_TIME_ZONE;
    const today = localToday(timeZone);
    const day = (v: string | null | undefined, fallback: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
    const to = day(input.to, today);
    const from = day(input.from, addDays(to, -6));
    if (from > to) throw new DomainError('From is after To', 422);
    const start = fromLocalDateTime(`${from}T00:00`, timeZone) as Date;
    const end = fromLocalDateTime(`${addDays(to, 1)}T00:00`, timeZone) as Date;
    const now = new Date();
    const rows = input.plantIds.length ? await ctx.tx.select({ id: downtimeEntries.id, number: documents.number, status: documents.status, machineId: downtimeEntries.machineId, machineName: machines.name, reasonId: downtimeEntries.reasonId, reason: reasons.label, fromAt: downtimeEntries.fromAt, toAt: downtimeEntries.toAt, note: downtimeEntries.note, operator: floorPeople.name })
      .from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id)).innerJoin(machines, eq(machines.id, downtimeEntries.machineId)).innerJoin(reasons, eq(reasons.id, downtimeEntries.reasonId))
      .leftJoin(floorPeople, eq(floorPeople.id, downtimeEntries.operatorId))
      .where(and(inArray(downtimeEntries.plantId, input.plantIds), ne(documents.status, 'cancelled'), input.machineId ? eq(downtimeEntries.machineId, input.machineId) : undefined,
        sql`${downtimeEntries.fromAt} < ${end.toISOString()}::timestamptz`, sql`coalesce(${downtimeEntries.toAt}, now()) > ${start.toISOString()}::timestamptz`)) : [];
    const byMachine = new Map<string, { machineId: string; machineName: string; minutes: number; entries: number; reasons: Map<string, { reasonId: string; reason: string; minutes: number; entries: number }> }>();
    const byReason = new Map<string, { reasonId: string; reason: string; minutes: number; entries: number }>();
    // ERPNext's Downtime Analysis: each entry, its operator, from, to, its minutes in the days, its reason and remarks
    const entries: { id: string; number: string | null; status: string; machineName: string; reason: string; operator: string | null; from: Date; to: Date | null; minutes: number; note: string | null }[] = [];
    for (const r of rows) {
      const a = r.fromAt > start ? r.fromAt : start;
      const bEnd = r.toAt ?? now;
      const b = bEnd < end ? bEnd : end;
      const minutes = minutesBetween(a, b);
      entries.push({ id: r.id, number: r.number, status: r.status, machineName: r.machineName, reason: r.reason, operator: r.operator, from: r.fromAt, to: r.toAt, minutes, note: r.note });
      const m = byMachine.get(r.machineId) ?? { machineId: r.machineId, machineName: r.machineName, minutes: 0, entries: 0, reasons: new Map() };
      m.minutes += minutes; m.entries += 1;
      const mr = m.reasons.get(r.reasonId) ?? { reasonId: r.reasonId, reason: r.reason, minutes: 0, entries: 0 };
      mr.minutes += minutes; mr.entries += 1;
      m.reasons.set(r.reasonId, mr);
      byMachine.set(r.machineId, m);
      const rr = byReason.get(r.reasonId) ?? { reasonId: r.reasonId, reason: r.reason, minutes: 0, entries: 0 };
      rr.minutes += minutes; rr.entries += 1;
      byReason.set(r.reasonId, rr);
    }
    const sorted = <T extends { minutes: number }>(xs: T[]) => xs.sort((x, y) => y.minutes - x.minutes);
    const machinesOut = sorted([...byMachine.values()]).map((m) => ({ ...m, reasons: sorted([...m.reasons.values()]) }));
    const machineOptions = input.plantIds.length ? await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(and(inArray(machines.plantId, input.plantIds), eq(machines.status, 1))).orderBy(asc(machines.name)) : [];
    return {
      from, to, minutes: machinesOut.reduce((t, m) => t + m.minutes, 0), entries: rows.length, machines: machinesOut, reasons: sorted([...byReason.values()]),
      list: entries.sort((x, y) => y.from.getTime() - x.from.getTime()), machineOptions,
    };
  }

  /** An Operation Card's downtime entries (its page) */
  async ofOperationCard(ctx: Ctx, opcId: string) {
    const ids = await ctx.tx.select({ id: downtimeEntries.id }).from(downtimeEntries).innerJoin(documents, eq(documents.id, downtimeEntries.id))
      .where(and(eq(downtimeEntries.opcId, opcId), ne(documents.status, 'cancelled'))).orderBy(asc(downtimeEntries.fromAt));
    return Promise.all(ids.map((r) => this.get(ctx, r.id)));
  }

}
