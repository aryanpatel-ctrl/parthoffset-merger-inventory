import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { machineMaintenance, machines } from '../../db/schema';
import { minutesBetween } from './domain/job-work-rules';
import { WORK_ORDER } from './manufacturing-types';

export interface MaintenanceInput { machineId?: string | null; from?: unknown; to?: unknown; work?: unknown }
export const MAINTENANCE_STATUSES = ['planned', 'done', 'cancelled'] as const;
export const MAINTENANCE_WORDS: Record<string, string> = { planned: 'Planned', done: 'Done', cancelled: 'Cancelled' };
/** A day and a time as the form gives it: 2026-12-31T14:30 (the plant's own clock) */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/;

/**
 * Planned maintenance (the architecture flow, APS: "cannot schedule during planned maintenance"; migration 0362): a
 * machine's time kept for its service, with what is to be done. While planned the Shop Floor places no card over it
 * (ScheduleService reads it as busy time). It is not planned over a card already placed: that card is taken off first.
 * Then Done (what was done) or Cancelled (why); both free the time. A breakdown is another thing: Downtime
 */
@Injectable()
export class MaintenanceService {
  constructor(private readonly audit: AuditService, private readonly docs: DocumentService) {}

  private async machineOf(ctx: Ctx, machineId: string | null | undefined) {
    if (!machineId) throw new DomainError('Choose the machine', 422);
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, status: machines.status, outside: machines.outside, plantId: machines.plantId }).from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    if (m.status !== 1) throw new DomainError(`${m.name} is inactive`, 422);
    if (m.outside) throw new DomainError(`${m.name} is a job worker's: maintenance is planned on our own machines`, 422);
    return m;
  }

  /** The zone the machine's plant keeps its clock in */
  private async zoneOf(ctx: Ctx, plantId: string | null) {
    const [r] = (await ctx.tx.execute<{ zone: string | null }>(sql`select c.time_zone as zone from plants p join companies c on c.id = p.company_id where p.id = ${plantId}`)).rows;
    return r?.zone ?? 'Asia/Kolkata';
  }

  private localTime(v: unknown, what: string): string {
    const t = typeof v === 'string' ? v.trim() : '';
    if (!LOCAL_TIME.test(t)) throw new DomainError(`Give ${what}: its day and time`, 422);
    return t.replace(' ', 'T');
  }

  /**
   * Maintenance planned { machineId, from, to (the plant's clock), work }. Refused: a time already past, an end not after
   * its start, another planned maintenance of the machine then, a card placed on the machine then (named: taken off first)
   */
  async plan(ctx: Ctx, input: MaintenanceInput) {
    const m = await this.machineOf(ctx, input.machineId);
    const work = typeof input.work === 'string' ? input.work.trim() : '';
    if (!work) throw new DomainError('Say what is to be done', 422);
    if (work.length > 500) throw new DomainError('What is to be done is at most 500 characters', 422);
    const zone = await this.zoneOf(ctx, m.plantId);
    const [w] = (await ctx.tx.execute<{ s: Date; e: Date }>(sql`select (${this.localTime(input.from, 'when it starts')}::timestamp at time zone ${zone}) as s, (${this.localTime(input.to, 'when it ends')}::timestamp at time zone ${zone}) as e`)).rows;
    const [startsAt, endsAt] = [new Date(w.s), new Date(w.e)];
    if (endsAt <= startsAt) throw new DomainError('It ends after it starts', 422);
    if (endsAt.getTime() <= Date.now()) throw new DomainError('That time is past: plan it from now on', 422);
    // One planning a machine at a time, with the placing of its cards (the same lock as ScheduleService.place)
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`slot-machine:${m.id}`}))`);
    const [other] = await ctx.tx.select({ work: machineMaintenance.work }).from(machineMaintenance)
      .where(and(eq(machineMaintenance.machineId, m.id), eq(machineMaintenance.status, 'planned'), sql`${machineMaintenance.startsAt} < ${endsAt} and ${machineMaintenance.endsAt} > ${startsAt}`)).limit(1);
    if (other) throw new DomainError(`${m.name} has maintenance planned then already (${other.work})`, 409);
    const [card] = (await ctx.tx.execute<{ number: string | null; seq: number }>(sql`
      select d.number, s.seq from schedule_slots s join documents d on d.id = s.wo_id
      where s.machine_id = ${m.id} and s.status = 'assigned' and s.mode = 'machine' and s.starts_at < ${endsAt} and s.ends_at > ${startsAt}
        and not exists (select 1 from work_order_runs r where r.wo_id = s.wo_id and r.seq = s.seq and r.status = 'done')
      order by s.starts_at limit 1`)).rows;
    if (card) throw new DomainError(`${this.docs.labelOf(WORK_ORDER, card.number)} operation ${card.seq} is placed on ${m.name} then: take it off the machine first, or plan the maintenance for another time`, 409);
    const [row] = await ctx.tx.insert(machineMaintenance).values({ tenantId: ctx.tenantId, machineId: m.id, startsAt, endsAt, work, createdBy: ctx.userId }).returning({ id: machineMaintenance.id });
    await this.audit.record(ctx, { docType: 'MACHINE', docId: m.id, action: 'update', changes: [{ field: 'maintenance planned', from: null, to: `${startsAt.toISOString()} to ${endsAt.toISOString()}` }], reason: work });
    return this.get(ctx, row.id);
  }

  private async locked(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(machineMaintenance).where(eq(machineMaintenance.id, id)).for('update').limit(1);
    if (!r) throw new DomainError('Planned maintenance not found', 404);
    if (r.status !== 'planned') throw new DomainError(`It is ${MAINTENANCE_WORDS[r.status].toLowerCase()} already`, 409);
    return r;
  }

  /** Done (what was done) or cancelled (why): its time is free again from now */
  async close(ctx: Ctx, id: string, to: 'done' | 'cancelled', note: unknown) {
    const r = await this.locked(ctx, id);
    const said = typeof note === 'string' ? note.trim() : '';
    if (said.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    if (to === 'cancelled' && said.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.update(machineMaintenance).set({ status: to, note: said || null, closedAt: new Date(), closedBy: ctx.userId }).where(eq(machineMaintenance.id, id));
    await this.audit.record(ctx, { docType: 'MACHINE', docId: r.machineId, action: 'update', changes: [{ field: 'maintenance', from: 'planned', to }], reason: said || r.work });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const found = (await this.rows(ctx)).find((r) => r.id === id);
    if (!found) throw new DomainError('Planned maintenance not found', 404);
    return found;
  }

  private async rows(ctx: Ctx) {
    const rows = await ctx.tx.select({
      id: machineMaintenance.id, machineId: machineMaintenance.machineId, machineName: machines.name, startsAt: machineMaintenance.startsAt, endsAt: machineMaintenance.endsAt,
      work: machineMaintenance.work, status: machineMaintenance.status, note: machineMaintenance.note, closedAt: machineMaintenance.closedAt,
    }).from(machineMaintenance).innerJoin(machines, eq(machines.id, machineMaintenance.machineId))
      // A machine of no plant is everyone's
      .where(sql`(${machines.plantId} is null or ${inPlants(ctx, machines.plantId)})`).orderBy(asc(machineMaintenance.startsAt));
    return rows.map((r) => ({ ...r, statusWord: MAINTENANCE_WORDS[r.status] ?? r.status, minutes: minutesBetween(r.startsAt, r.endsAt) }));
  }

  /** The list: ?tab= planned / done / cancelled, a word of the machine or the work; what is planned first, the soonest on top */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await this.rows(ctx);
    const word = query.q?.trim().toLowerCase();
    const tab = MAINTENANCE_STATUSES.find((t) => t === query.tab);
    const filtered = all.filter((r) => (!tab || r.status === tab) && (!word || [r.machineName, r.work, r.note].some((x) => String(x ?? '').toLowerCase().includes(word))))
      .sort((a, b) => (a.status === 'planned' ? 0 : 1) - (b.status === 'planned' ? 0 : 1) || (a.status === 'planned' ? a.startsAt.getTime() - b.startsAt.getTime() : b.startsAt.getTime() - a.startsAt.getTime()));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length };
    for (const t of MAINTENANCE_STATUSES) counts[t] = all.filter((r) => r.status === t).length;
    return { ...paged(filtered.slice((page - 1) * limit, page * limit), filtered.length, { page, limit }), counts };
  }

  /** The in-house machines maintenance is planned on */
  async options(ctx: Ctx) {
    return { machines: await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(and(eq(machines.status, 1), eq(machines.outside, false))).orderBy(asc(machines.name)) };
  }
}
