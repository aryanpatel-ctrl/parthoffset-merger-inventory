import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { Ctx } from '../../db/db.service';
import { departments, floorPeople, floorPersonWorkCentres, machines, plants, reasons, users } from '../../db/schema';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { handCode } from './domain/fields';
import { MasterCodesService } from './master-codes.service';
import { activeReasonsOf, reasonCodeSql, reasonLabelSql, reasonLinkOf, reasonsOf, seedStartingReasons } from './reason-views';

export interface FloorPersonInput {
  code?: string;
  name?: string;
  plantId?: string;
  departmentId?: string | null;
  /** A person who also signs in (a supervisor): that user, once */
  userId?: string | null;
  /** The work centres they may run (machines of their plant) */
  workCentreIds?: string[];
  /** Employees (owner 2026-11-19): their mobile and their role on the floor */
  mobile?: unknown;
  role?: unknown;
  reason?: string;
}

/**
 * An employee's roles on the floor (the operator runs the machine; planning offers operators first): Master › Reasons ›
 * Employee role, lower-case codes (a company with none of its own: operator, assistant, helper, supervisor). `all`: the
 * inactive ones too (an employee keeps the role they had)
 */
export const floorRolesOf = async (ctx: Ctx, opts: { all?: boolean } = {}) =>
  (await (opts.all ? reasonsOf : activeReasonsOf)(ctx, 'floor_role')).map((r) => ({ value: r.code, label: r.label }));
/** An employee's role as its link reads (0215: floor_people.role_id): its code (lower case) and its words */
export const floorRoleCodeSql = reasonCodeSql(floorPeople.roleId);
export const floorRoleLabelSql = reasonLabelSql(floorPeople.roleId);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The role given (its id, code or words: Master › Reasons › Employee role), an active one; none: operator (else the
 * first active role); the one kept stays though made inactive since. Its row's id (the starting list brought in first
 * for a company with none of its own)
 */
const roleOf = async (ctx: Ctx, value: unknown, kept?: string): Promise<string> => {
  await seedStartingReasons(ctx, 'floor_role');
  const roles = await floorRolesOf(ctx);
  if (value === undefined || value === null || value === '') {
    const first = roles.find((r) => r.value === 'operator') ?? roles[0];
    if (!first) throw new DomainError('No employee role is active: add one in Master › Reasons › Employee role', 422);
    return (await reasonLinkOf(ctx, 'floor_role', { text: first.value }, null) as { id: string }).id;
  }
  const v = typeof value === 'string' ? value.trim() : '';
  if (UUID.test(v)) return (await reasonLinkOf(ctx, 'floor_role', { id: v }, kept ?? null) as { id: string }).id;
  const hit = await reasonLinkOf(ctx, 'floor_role', { text: v }, kept ?? null).catch(() => null);
  if (!hit) throw new DomainError(`A role is one of: ${roles.map((r) => r.label).join(', ')}`, 422);
  return hit.id;
};
/** A mobile number: 10 digits (spaces, dashes and a leading +91 or 0 aside); none is allowed */
export const mobileOf = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const digits = String(value).replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) throw new DomainError('A mobile number is 10 digits, starting 6 to 9', 422);
  return digits;
};

/**
 * A plant's shop-floor people (spec, masters; decision 11: a people list without login): a code (by hand or the
 * tenant's pattern, OPR001), name, department, the work centres they may run, and the user when one also signs in.
 * Production entries (M3) name them as the operator and crew. The plant's rights (floorPerson_create / _update there);
 * the plant stays.
 */
@Injectable()
export class FloorPeopleService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
  ) {}

  private async plantOf(ctx: Ctx, given: unknown) {
    const id = given !== undefined && given !== null && given !== '' ? idOf(given, 'plant') : (await mainPlant(ctx))?.plantId;
    if (!id) throw new DomainError('No plant is set up yet: a person works at a plant', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(and(eq(plants.id, id), eq(plants.status, 1))).limit(1);
    if (!p) throw new DomainError('Plant not found (or not active)', 404);
    return p;
  }

  /** An active department (the one the person already has stays when made inactive since, as a machine's does) */
  private async departmentOf(ctx: Ctx, given: unknown, had?: string | null): Promise<string | null> {
    if (given === undefined || given === null || given === '') return null;
    const [d] = await ctx.tx.select({ id: departments.id, name: departments.name, status: departments.status }).from(departments).where(eq(departments.id, idOf(given, 'department'))).limit(1);
    if (!d) throw new DomainError('Department not found', 404);
    if (d.status !== 1 && d.id !== had) throw new DomainError(`${d.name} is inactive`, 422);
    return d.id;
  }

  private async userOf(ctx: Ctx, given: unknown, exceptId?: string): Promise<string | null> {
    if (given === undefined || given === null || given === '') return null;
    const [u] = await ctx.tx.select({ id: users.id, name: users.name, status: users.status }).from(users).where(eq(users.id, idOf(given, 'user'))).limit(1);
    if (!u) throw new DomainError('User not found', 404);
    if (u.status !== 1) throw new DomainError(`${u.name} is inactive`, 422);
    const [other] = await ctx.tx.select({ code: floorPeople.code }).from(floorPeople).where(and(eq(floorPeople.userId, u.id), exceptId ? ne(floorPeople.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${u.name} is already shop-floor person ${other.code}`, 409);
    return u.id;
  }

  /** The work centres given: each once, active, of the person's plant (one the person already has may stay inactive) */
  private async workCentresOf(ctx: Ctx, plantId: string, given: unknown, had: readonly string[] = []): Promise<string[]> {
    if (given === undefined || given === null) return [];
    if (!Array.isArray(given)) throw new DomainError('The work centres a person may run are a list', 422);
    const ids = [...new Set(given.map((v) => idOf(v, 'work centre')))];
    if (!ids.length) return [];
    const found = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId, status: machines.status }).from(machines).where(inArray(machines.id, ids));
    for (const id of ids) {
      const m = found.find((x) => x.id === id);
      if (!m) throw new DomainError('Work centre not found', 404);
      if (m.plantId !== plantId) throw new DomainError(`${m.name} stands in another plant`, 422);
      if (m.status !== 1 && !had.includes(id)) throw new DomainError(`${m.name} is inactive`, 422);
    }
    return ids.sort();
  }

  private async taken(ctx: Ctx, code: string) {
    return (await ctx.tx.select({ id: floorPeople.id }).from(floorPeople).where(eq(floorPeople.code, code)).limit(1)).length > 0;
  }

  private async saveWorkCentres(ctx: Ctx, personId: string, ids: string[]) {
    await ctx.tx.delete(floorPersonWorkCentres).where(eq(floorPersonWorkCentres.personId, personId));
    if (ids.length) await ctx.tx.insert(floorPersonWorkCentres).values(ids.map((machineId) => ({ tenantId: ctx.tenantId, personId, machineId })));
  }

  async create(ctx: Ctx, actor: Principal, input: FloorPersonInput) {
    const plant = await this.plantOf(ctx, input.plantId);
    assertCan(actor, 'floorPerson_create', { companyId: plant.companyId, plantId: plant.id }, 'add shop-floor people here');
    const name = masterName(input.name, 'A person');
    const departmentId = await this.departmentOf(ctx, input.departmentId);
    const userId = await this.userOf(ctx, input.userId);
    const workCentreIds = await this.workCentresOf(ctx, plant.id, input.workCentreIds);
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Person');
      if (await this.taken(ctx, code)) throw new DomainError(`Shop-floor person code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'floorPerson', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(floorPeople).values({ tenantId: ctx.tenantId, plantId: plant.id, code, name, departmentId, userId, mobile: mobileOf(input.mobile), roleId: await roleOf(ctx, input.role), createdBy: ctx.userId }).returning({ id: floorPeople.id });
    await this.saveWorkCentres(ctx, row.id, workCentreIds);
    await this.audit.record(ctx, { docType: 'FLOOR_PERSON', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }] });
    return this.get(ctx, row.id);
  }

  /** Name, department, user and work centres (sent lists replace); the code and plant stay */
  async update(ctx: Ctx, actor: Principal, id: string, input: FloorPersonInput) {
    const before = await this.get(ctx, id);
    assertCan(actor, 'floorPerson_update', { companyId: before.companyId, plantId: before.plantId }, 'change shop-floor people here');
    if (input.code !== undefined && textOf(input.code).toUpperCase() !== before.code) throw new DomainError('A person\'s code can\'t change', 422);
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('A person\'s plant stays: add them at the other plant', 422);
    const after = {
      name: input.name === undefined ? before.name : masterName(input.name, 'A person'),
      departmentId: input.departmentId === undefined ? before.departmentId : await this.departmentOf(ctx, input.departmentId, before.departmentId),
      userId: input.userId === undefined ? before.userId : await this.userOf(ctx, input.userId, id),
      workCentreIds: input.workCentreIds === undefined ? before.workCentreIds : await this.workCentresOf(ctx, before.plantId, input.workCentreIds, before.workCentreIds),
      mobile: input.mobile === undefined ? before.mobile : mobileOf(input.mobile),
      roleId: input.role === undefined ? before.roleId : await roleOf(ctx, input.role, before.roleId),
    };
    const changes = diff(before, { ...before, ...after }, ['name', 'departmentId', 'userId', 'workCentreIds', 'mobile']);
    // The role in its words (the person keeps the link)
    if (after.roleId !== before.roleId) {
      const [r] = await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, after.roleId)).limit(1);
      changes.push({ field: 'role', from: before.roleLabel, to: r?.label ?? null });
    }
    if (!changes.length) return before;
    const { workCentreIds, ...head } = after;
    await ctx.tx.update(floorPeople).set({ ...head, updatedAt: new Date() }).where(eq(floorPeople.id, id));
    await this.saveWorkCentres(ctx, id, workCentreIds);
    await this.audit.record(ctx, { docType: 'FLOOR_PERSON', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    assertCan(actor, 'floorPerson_update', { companyId: before.companyId, plantId: before.plantId }, 'change shop-floor people here');
    if (before.status === to) return before;
    await ctx.tx.update(floorPeople).set({ status: to, updatedAt: new Date() }).where(eq(floorPeople.id, id));
    await this.audit.record(ctx, { docType: 'FLOOR_PERSON', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [p] = await ctx.tx.select({
      id: floorPeople.id, plantId: floorPeople.plantId, companyId: plants.companyId, plantName: plants.name, code: floorPeople.code, name: floorPeople.name,
      departmentId: floorPeople.departmentId, departmentName: departments.name, userId: floorPeople.userId, userName: users.userName, status: floorPeople.status,
      mobile: floorPeople.mobile, role: floorRoleCodeSql, roleId: floorPeople.roleId, roleLabel: floorRoleLabelSql,
      createdAt: floorPeople.createdAt, updatedAt: floorPeople.updatedAt,
    }).from(floorPeople).innerJoin(plants, eq(plants.id, floorPeople.plantId)).leftJoin(departments, eq(departments.id, floorPeople.departmentId))
      .leftJoin(users, eq(users.id, floorPeople.userId)).where(eq(floorPeople.id, id)).limit(1);
    if (!p) throw new DomainError('Shop-floor person not found', 404);
    const wcs = await ctx.tx.select({ id: machines.id, code: machines.code, name: machines.name }).from(floorPersonWorkCentres)
      .innerJoin(machines, eq(machines.id, floorPersonWorkCentres.machineId)).where(eq(floorPersonWorkCentres.personId, id)).orderBy(asc(machines.id));
    return { ...p, workCentreIds: wcs.map((w) => w.id), workCentres: [...wcs].sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /**
   * A plant's people (?plantId), those who may run a work centre (?workCentreId), by name or code (?q). `statuses` (the
   * list's tab: 1, 0) in place of ?status=; `sort` one of the list's columns
   */
  async list(ctx: Ctx, query: { plantId?: string; workCentreId?: string; q?: string | null; status?: string; statuses?: number[]; sort?: string | null; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.statuses?.length ? inArray(floorPeople.status, query.statuses) : query.status === 'all' ? undefined : eq(floorPeople.status, query.status === '0' ? 0 : 1),
      textOf(query.plantId) ? eq(floorPeople.plantId, idOf(query.plantId, 'plant')) : undefined,
      textOf(query.workCentreId)
        ? sql`exists (select 1 from floor_person_work_centres w where w.person_id = ${qualified(floorPeople.id)} and w.machine_id = ${idOf(query.workCentreId, 'work centre')})` : undefined,
      q ? or(ilike(floorPeople.code, likeText(q)), ilike(floorPeople.name, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: floorPeople.id, plantId: floorPeople.plantId, plantName: plants.name, code: floorPeople.code, name: floorPeople.name, departmentName: departments.name,
      status: floorPeople.status, mobile: floorPeople.mobile, role: floorRoleCodeSql, roleId: floorPeople.roleId, roleLabel: floorRoleLabelSql,
      workCentres: sql<string[]>`(select coalesce(array_agg(m.name order by m.name), '{}') from floor_person_work_centres w join machines m on m.id = w.machine_id where w.person_id = ${qualified(floorPeople.id)})`,
    }).from(floorPeople).innerJoin(plants, eq(plants.id, floorPeople.plantId)).leftJoin(departments, eq(departments.id, floorPeople.departmentId))
      .where(where)
      .orderBy(...sortOf(query.sort, { code: floorPeople.code, name: floorPeople.name, plantName: plants.name, departmentName: departments.name, status: floorPeople.status, role: floorRoleLabelSql }, [asc(floorPeople.name), asc(floorPeople.id)]))
      .limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(floorPeople).where(where);
    return paged(rows, total, paging);
  }
}
