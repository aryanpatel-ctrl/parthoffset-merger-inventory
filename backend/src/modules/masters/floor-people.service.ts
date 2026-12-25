import { Injectable } from '@nestjs/common';
import { assertOperatorFree } from './floor-use';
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
import { companies, departments, floorPeople, floorPersonSkills, floorPersonWorkCentres, machines, plants, reasons, users } from '../../db/schema';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import { operatorRefusal } from './domain/operator-check';
import { OperationTypesService } from './operation-types.service';
import { dateOf, idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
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
  /** The processes they are qualified for (owner 2026-12-21), each until a date (none: no end); a sent list replaces */
  skills?: { operation?: string; validUntil?: string | null }[];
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
/** Start, Hand over and Production Planning take only an authorised operator (owner 2026-12-21): refuse, or off */
export const OPERATOR_CHECK = 'production.operator_check';

@Injectable()
export class FloorPeopleService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly opTypes: OperationTypesService,
    private readonly settings: SettingsService,
  ) {}

  /** The skills given: each process once, one of the Process Master's (active, or one the person already has), a date or none */
  private async skillsOf(ctx: Ctx, given: unknown, had: readonly { operation: string }[] = []): Promise<{ operation: string; validUntil: string | null }[]> {
    if (given === undefined || given === null) return [];
    if (!Array.isArray(given)) throw new DomainError('The skills are a list', 422);
    const kinds = await this.opTypes.catalogue(ctx);
    const out = new Map<string, string | null>();
    for (const [i, g] of given.entries()) {
      const operation = textOf((g as { operation?: unknown })?.operation);
      if (!operation) throw new DomainError(`Skill ${i + 1}: which process?`, 422);
      if (!kinds.has(operation)) throw new DomainError(`Skill ${i + 1}: ${operation} is not a process of the Process Master`, 422);
      if (!kinds.def(operation).active && !had.some((h) => h.operation === operation)) throw new DomainError(`Skill ${i + 1}: ${kinds.label(operation)} is inactive`, 422);
      if (out.has(operation)) throw new DomainError(`${kinds.label(operation)} is given twice`, 422);
      out.set(operation, dateOf((g as { validUntil?: unknown })?.validUntil, `${kinds.label(operation)}: valid until`));
    }
    return [...out.entries()].map(([operation, validUntil]) => ({ operation, validUntil })).sort((a, b) => a.operation.localeCompare(b.operation));
  }

  /**
   * Skills not sent: the processes of the machines they run, no end (as 0305 gave everyone; the Employees form shows them
   * ticked in, to change). `had`: kept as they are, the new machines' processes added
   */
  private async skillsFromMachines(ctx: Ctx, machineIds: readonly string[], had: readonly { operation: string; validUntil: string | null }[] = []) {
    const out = new Map(had.map((h) => [h.operation, h.validUntil]));
    if (machineIds.length) {
      const kinds = await this.opTypes.catalogue(ctx);
      const rows = await ctx.tx.select({ kinds: machines.operationKinds }).from(machines).where(inArray(machines.id, [...machineIds]));
      for (const op of rows.flatMap((r) => r.kinds)) if (!out.has(op) && kinds.has(op) && kinds.def(op).active) out.set(op, null);
    }
    return [...out.entries()].map(([operation, validUntil]) => ({ operation, validUntil })).sort((a, b) => a.operation.localeCompare(b.operation));
  }

  private async saveSkills(ctx: Ctx, personId: string, skills: { operation: string; validUntil: string | null }[]) {
    await ctx.tx.delete(floorPersonSkills).where(eq(floorPersonSkills.personId, personId));
    if (skills.length) await ctx.tx.insert(floorPersonSkills).values(skills.map((s) => ({ tenantId: ctx.tenantId, personId, ...s })));
  }

  /**
   * Why this person may not run this process on this machine today (owner 2026-12-21, plan.txt step 15: authorised
   * operator): not one of the machine's people, no skill for the process, or the skill ran out. Null: they may (or the
   * plant's production.operator_check is off)
   */
  async refusal(ctx: Ctx, personId: string, at: { machineId: string | null; operation: string }) {
    const [p] = await ctx.tx.select({ name: floorPeople.name, plantId: floorPeople.plantId, companyId: plants.companyId, timeZone: companies.timeZone }).from(floorPeople)
      .innerJoin(plants, eq(plants.id, floorPeople.plantId)).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(floorPeople.id, personId)).limit(1);
    if (!p) throw new DomainError('Shop-floor person not found', 404);
    if ((await this.settings.get<string>(ctx, OPERATOR_CHECK, { companyId: p.companyId, plantId: p.plantId })).value === 'off') return null;
    const [runs, skills, machine, kinds] = await Promise.all([
      ctx.tx.select({ machineId: floorPersonWorkCentres.machineId }).from(floorPersonWorkCentres).where(eq(floorPersonWorkCentres.personId, personId)),
      ctx.tx.select({ operation: floorPersonSkills.operation, validUntil: floorPersonSkills.validUntil }).from(floorPersonSkills).where(eq(floorPersonSkills.personId, personId)),
      at.machineId ? ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, at.machineId)).limit(1).then((r) => r[0]) : Promise.resolve(undefined),
      this.opTypes.catalogue(ctx),
    ]);
    return operatorRefusal({ name: p.name, machineIds: runs.map((r) => r.machineId), skills }, {
      machineId: at.machineId, machineName: machine?.name ?? null, operation: at.operation, operationLabel: kinds.has(at.operation) ? kinds.label(at.operation) : at.operation, today: localToday(p.timeZone),
    });
  }

  /**
   * The same check for a plant's people at once (the Start dialog offers the authorised ones): person id → why not (null:
   * may). An empty map when the setting is off
   */
  async refusals(ctx: Ctx, plantId: string, at: { machineId: string | null; operation: string }): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const [pl] = await ctx.tx.select({ companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!pl || (await this.settings.get<string>(ctx, OPERATOR_CHECK, { companyId: pl.companyId, plantId })).value === 'off') return out;
    const people = await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(and(eq(floorPeople.plantId, plantId), eq(floorPeople.status, 1)));
    if (!people.length) return out;
    const ids = people.map((p) => p.id);
    const [runs, skills, machine, kinds] = await Promise.all([
      ctx.tx.select({ personId: floorPersonWorkCentres.personId, machineId: floorPersonWorkCentres.machineId }).from(floorPersonWorkCentres).where(inArray(floorPersonWorkCentres.personId, ids)),
      ctx.tx.select({ personId: floorPersonSkills.personId, operation: floorPersonSkills.operation, validUntil: floorPersonSkills.validUntil }).from(floorPersonSkills).where(inArray(floorPersonSkills.personId, ids)),
      at.machineId ? ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, at.machineId)).limit(1).then((r) => r[0]) : Promise.resolve(undefined),
      this.opTypes.catalogue(ctx),
    ]);
    const today = localToday(pl.timeZone);
    for (const p of people) {
      const why = operatorRefusal({ name: p.name, machineIds: runs.filter((r) => r.personId === p.id).map((r) => r.machineId), skills: skills.filter((k) => k.personId === p.id) }, {
        machineId: at.machineId, machineName: machine?.name ?? null, operation: at.operation, operationLabel: kinds.has(at.operation) ? kinds.label(at.operation) : at.operation, today,
      });
      if (why) out.set(p.id, why);
    }
    return out;
  }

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
    const skills = input.skills === undefined ? await this.skillsFromMachines(ctx, workCentreIds) : await this.skillsOf(ctx, input.skills);
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Person');
      if (await this.taken(ctx, code)) throw new DomainError(`Shop-floor person code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'floorPerson', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(floorPeople).values({ tenantId: ctx.tenantId, plantId: plant.id, code, name, departmentId, userId, mobile: mobileOf(input.mobile), roleId: await roleOf(ctx, input.role), createdBy: ctx.userId }).returning({ id: floorPeople.id });
    await this.saveWorkCentres(ctx, row.id, workCentreIds);
    await this.saveSkills(ctx, row.id, skills);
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
    const kept = before.skills.map(({ operation, validUntil }) => ({ operation, validUntil }));
    // Machines changed, skills not sent: the new machines' processes join (the ones held stay as they are)
    const skills = input.skills !== undefined ? await this.skillsOf(ctx, input.skills, before.skills)
      : input.workCentreIds !== undefined ? await this.skillsFromMachines(ctx, after.workCentreIds.filter((m) => !before.workCentreIds.includes(m)), kept) : kept;
    const changes = diff(before, { ...before, ...after }, ['name', 'departmentId', 'userId', 'workCentreIds', 'mobile']);
    const skillWords = (list: { operation: string; validUntil: string | null }[]) => list.map((x) => `${x.operation}${x.validUntil ? ` until ${x.validUntil}` : ''}`).join(', ') || null;
    const skillsWere = skillWords(before.skills);
    if (skillWords(skills) !== skillsWere) changes.push({ field: 'skills', from: skillsWere, to: skillWords(skills) });
    // The role in its words (the person keeps the link)
    if (after.roleId !== before.roleId) {
      const [r] = await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, after.roleId)).limit(1);
      changes.push({ field: 'role', from: before.roleLabel, to: r?.label ?? null });
    }
    if (!changes.length) return before;
    const { workCentreIds, ...head } = after;
    await ctx.tx.update(floorPeople).set({ ...head, updatedAt: new Date() }).where(eq(floorPeople.id, id));
    await this.saveWorkCentres(ctx, id, workCentreIds);
    await this.saveSkills(ctx, id, skills);
    await this.audit.record(ctx, { docType: 'FLOOR_PERSON', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    assertCan(actor, 'floorPerson_update', { companyId: before.companyId, plantId: before.plantId }, 'change shop-floor people here');
    if (before.status === to) return before;
    if (to === 0) await assertOperatorFree(ctx, id, before.name);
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
    const kinds = await this.opTypes.catalogue(ctx);
    const skills = (await ctx.tx.select({ operation: floorPersonSkills.operation, validUntil: floorPersonSkills.validUntil }).from(floorPersonSkills).where(eq(floorPersonSkills.personId, id)).orderBy(asc(floorPersonSkills.operation)))
      .map((x) => ({ ...x, label: kinds.has(x.operation) ? kinds.label(x.operation) : x.operation }));
    return { ...p, workCentreIds: wcs.map((w) => w.id), workCentres: [...wcs].sort((a, b) => a.name.localeCompare(b.name)), skills };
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
      skills: sql<string[]>`(select coalesce(array_agg(coalesce(o.label, k.operation) order by coalesce(o.label, k.operation)), '{}') from floor_person_skills k left join operation_types o on o.code = k.operation where k.person_id = ${qualified(floorPeople.id)})`,
    }).from(floorPeople).innerJoin(plants, eq(plants.id, floorPeople.plantId)).leftJoin(departments, eq(departments.id, floorPeople.departmentId))
      .where(where)
      .orderBy(...sortOf(query.sort, { code: floorPeople.code, name: floorPeople.name, plantName: plants.name, departmentName: departments.name, status: floorPeople.status, role: floorRoleLabelSql }, [asc(floorPeople.name), asc(floorPeople.id)]))
      .limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(floorPeople).where(where);
    return paged(rows, total, paging);
  }
}
