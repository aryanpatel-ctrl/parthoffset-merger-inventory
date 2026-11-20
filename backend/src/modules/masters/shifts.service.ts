import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { sortOf } from '../../common/list-sort';
import { likeText } from '../../common/like';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { Ctx } from '../../db/db.service';
import { plants, shifts } from '../../db/schema';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { shiftTimesOf } from './domain/floor';

export interface ShiftInput { plantId?: string; name?: string; startsAt?: string; endsAt?: string; reason?: string }

const hhmm = (t: string) => t.slice(0, 5);

/**
 * A plant's shifts (spec, masters): a name, the time it starts and ends; one ending at or before its start runs past
 * midnight (a night shift: its entries take the day it started, E7). One active shift of a name per plant; the plant's
 * rights (shift_create / shift_update there). Overlapping shifts are allowed (a general shift beside A and B).
 */
@Injectable()
export class ShiftsService {
  constructor(private readonly audit: AuditService) {}

  private async plantOf(ctx: Ctx, given: unknown) {
    const id = given !== undefined && given !== null && given !== '' ? idOf(given, 'plant') : (await mainPlant(ctx))?.plantId;
    if (!id) throw new DomainError('No plant is set up yet: a shift is a plant\'s', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(and(eq(plants.id, id), eq(plants.status, 1))).limit(1);
    if (!p) throw new DomainError('Plant not found (or not active)', 404);
    return p;
  }

  private async assertNameFree(ctx: Ctx, plantId: string, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: shifts.id }).from(shifts)
      .where(and(eq(shifts.plantId, plantId), eq(shifts.status, 1), sql`lower(${shifts.name}) = lower(${name})`, exceptId ? ne(shifts.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`The plant already has a shift called ${name}`, 409);
  }

  async create(ctx: Ctx, actor: Principal, input: ShiftInput) {
    const plant = await this.plantOf(ctx, input.plantId);
    assertCan(actor, 'shift_create', { companyId: plant.companyId, plantId: plant.id }, 'set up shifts here');
    const name = masterName(input.name, 'A shift');
    const times = shiftTimesOf(input.startsAt, input.endsAt);
    await this.assertNameFree(ctx, plant.id, name);
    const [row] = await ctx.tx.insert(shifts).values({ tenantId: ctx.tenantId, plantId: plant.id, name, startsAt: times.startsAt, endsAt: times.endsAt, createdBy: ctx.userId })
      .returning({ id: shifts.id });
    await this.audit.record(ctx, { docType: 'SHIFT', docId: row.id, action: 'create', changes: [{ field: 'name', from: null, to: name }, { field: 'times', from: null, to: `${times.startsAt}–${times.endsAt}` }] });
    return this.get(ctx, row.id);
  }

  /** Its name and times; its plant stays */
  async update(ctx: Ctx, actor: Principal, id: string, input: ShiftInput) {
    const before = await this.get(ctx, id);
    assertCan(actor, 'shift_update', { companyId: before.companyId, plantId: before.plantId }, 'change shifts here');
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('A shift\'s plant stays: make the shift in the other plant', 422);
    const name = input.name === undefined ? before.name : masterName(input.name, 'A shift');
    const times = shiftTimesOf(input.startsAt ?? before.startsAt, input.endsAt ?? before.endsAt);
    if (name.toLowerCase() !== before.name.toLowerCase() && before.status === 1) await this.assertNameFree(ctx, before.plantId, name, id);
    const after = { name, startsAt: times.startsAt, endsAt: times.endsAt };
    const changes = diff(before, { ...before, ...after }, ['name', 'startsAt', 'endsAt']);
    if (!changes.length) return before;
    await ctx.tx.update(shifts).set({ ...after, updatedAt: new Date() }).where(eq(shifts.id, id));
    await this.audit.record(ctx, { docType: 'SHIFT', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    assertCan(actor, 'shift_update', { companyId: before.companyId, plantId: before.plantId }, 'change shifts here');
    if (before.status === to) return before;
    if (to === 1) await this.assertNameFree(ctx, before.plantId, before.name, id);
    await ctx.tx.update(shifts).set({ status: to, updatedAt: new Date() }).where(eq(shifts.id, id));
    await this.audit.record(ctx, { docType: 'SHIFT', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [s] = await ctx.tx.select({
      id: shifts.id, plantId: shifts.plantId, companyId: plants.companyId, plantName: plants.name, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt,
      status: shifts.status, createdAt: shifts.createdAt, updatedAt: shifts.updatedAt,
    }).from(shifts).innerJoin(plants, eq(plants.id, shifts.plantId)).where(eq(shifts.id, id)).limit(1);
    if (!s) throw new DomainError('Shift not found', 404);
    const times = shiftTimesOf(hhmm(s.startsAt), hhmm(s.endsAt));
    return { ...s, ...times };
  }

  /**
   * A plant's shifts (every plant's unless ?plantId=), by start time. `statuses` (the list's tab: 1, 0) in place of
   * ?status=; `q` a name or plant's name; `sort` one of the list's columns
   */
  async list(ctx: Ctx, query: { plantId?: string; status?: string; statuses?: number[]; q?: string | null; sort?: string | null }) {
    const q = textOf(query.q);
    const rows = await ctx.tx.select({ id: shifts.id, plantId: shifts.plantId, plantName: plants.name, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt, status: shifts.status })
      .from(shifts).innerJoin(plants, eq(plants.id, shifts.plantId)).where(and(
        query.statuses?.length ? inArray(shifts.status, query.statuses) : query.status === 'all' ? undefined : eq(shifts.status, query.status === '0' ? 0 : 1),
        textOf(query.plantId) ? eq(shifts.plantId, idOf(query.plantId, 'plant')) : undefined,
        q ? or(ilike(shifts.name, likeText(q)), ilike(plants.name, likeText(q))) : undefined,
      )).orderBy(...sortOf(query.sort, { name: shifts.name, plantName: plants.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt, status: shifts.status }, [asc(plants.code), asc(shifts.startsAt), asc(shifts.id)]));
    return rows.map((s) => ({ ...s, ...shiftTimesOf(hhmm(s.startsAt), hhmm(s.endsAt)) }));
  }
}
