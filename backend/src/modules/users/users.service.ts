import { randomInt } from 'node:crypto';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { AccessService, assignmentsOf } from '../../core/authz/access.service';
import { can, Grant, Principal } from '../../core/authz/authz';
import { roleGrants, shortList, uncoveredGrants, withUserRights } from '../../core/authz/grants';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { departments, designations, roles, userRoles, users, userSessions } from '../../db/schema';
import { AuthService } from '../auth/auth.service';
import { generatePassword } from '../auth/domain/passwords';
import { PasswordsService } from '../auth/passwords.service';
import { idOf, optionalText, statusOf, textOf } from '../../common/fields';
import { checkPhone } from '../../common/fields';
import { personName, pickRightOf, roleGrantsOf, roleRightsOf, suggestUserName, userEmailOf, userNameOf } from './domain/user-rules';
import { DepartmentsService, DesignationsService } from './people-masters.service';

export interface UserInput {
  name?: unknown;
  userName?: unknown;
  email?: unknown;
  phone?: unknown;
  departmentId?: unknown;
  designationId?: unknown;
  password?: unknown;
  roles?: unknown;
  reason?: unknown;
}

export interface UserRightsInput {
  extraPermissions?: unknown;
  revokedPermissions?: unknown;
  reason?: unknown;
}

const ACTIVE = 1;
/** The most users a picker gets at once: the current app's dropdown limit */
export const PICK_MAX = 5000;
const DOC = 'USER';
const AUDITED = ['name', 'userName', 'email', 'phone', 'departmentId', 'designationId'];

/**
 * Users: created with a temporary password (given or made up, shown once to the administrator, changed at the first
 * login; never emailed or stored as it is) and a welcome email with a link to set their own password; edited;
 * deactivated (never deleted: their history stays theirs), which ends their sessions; a temporary password set again
 * by an administrator; sessions seen and ended. What could hand an account over or shut it out (user name, email,
 * password, status) is changed only by someone who holds every right the user holds, as far.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly access: AccessService,
    private readonly auth: AuthService,
    private readonly passwords: PasswordsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly departments: DepartmentsService,
    private readonly designations: DesignationsService,
  ) {}

  private async row(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(users).where(eq(users.id, id)).limit(1);
    if (!row) throw new DomainError('User not found', 404);
    return row;
  }

  private async assertUserNameFree(ctx: Ctx, userName: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ userName: users.userName }).from(users)
      .where(and(sql`lower(${users.userName}) = lower(${userName})`, exceptId ? ne(users.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`The user name ${other.userName} is already taken`, 409);
  }

  /** Someone who holds a right the user holds (as far) is managed only by someone who holds it too */
  private async assertCovers(ctx: Ctx, actor: Principal, target: { id: string; name: string }, what: string) {
    const missing = uncoveredGrants(actor, await this.access.grantsOf(ctx, target.id));
    if (missing.length) throw new DomainError(`You can't ${what} ${target.name}: they hold rights you do not have yourself (${shortList(missing.map((m) => m.permission))})`, 403);
  }

  /** The current app's user name for a user created without one, not taken yet */
  private async freeUserName(ctx: Ctx, name: string, designation: string | null): Promise<string> {
    for (let i = 0; i < 20; i += 1) {
      const candidate = suggestUserName(name, designation, randomInt(100, 1000));
      const [taken] = await ctx.tx.select({ id: users.id }).from(users).where(sql`lower(${users.userName}) = ${candidate}`).limit(1);
      if (!taken) return candidate;
    }
    throw new DomainError('Give this user a user name: none could be made from the name', 422);
  }

  private async temporaryPassword(ctx: Ctx, given: unknown): Promise<string> {
    if (given !== undefined && given !== null && given !== '') return this.passwords.checked(ctx, given, 'The password');
    const min = await this.settings.get<number>(ctx, 'auth.password_min_length');
    return generatePassword(Math.max(12, min.value));
  }

  async create(ctx: Ctx, actor: Principal, input: UserInput) {
    const name = personName(input.name);
    const email = userEmailOf(input.email);
    const phone = checkPhone(input.phone, 'phone');
    const department = input.departmentId ? await this.departments.usable(ctx, input.departmentId) : null;
    const designation = input.designationId ? await this.designations.usable(ctx, input.designationId) : null;
    const grants = roleGrantsOf(input.roles);
    if (grants.length && !can(actor, 'access_manage')) throw new DomainError('Giving roles needs the right access_manage', 403);
    const userName = textOf(input.userName) ? userNameOf(input.userName) : await this.freeUserName(ctx, name, designation?.name ?? null);
    await this.assertUserNameFree(ctx, userName);
    const password = await this.temporaryPassword(ctx, input.password);
    let row;
    try {
      [row] = await ctx.tx.insert(users).values({
        tenantId: ctx.tenantId, userName, name, email, phone, departmentId: department?.id ?? null, designationId: designation?.id ?? null,
        passwordHash: await this.passwords.hash(password), mustChangePassword: true, createdBy: ctx.userId,
      }).returning({ id: users.id });
    } catch (e) {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505') throw new DomainError(`The user name ${userName} is already taken`, 409);
      throw e;
    }
    const after = { name, userName, email, phone, departmentId: department?.id ?? null, designationId: designation?.id ?? null };
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: diff({}, Object.fromEntries(Object.entries(after).filter(([, v]) => v !== null)), AUDITED) });
    for (const g of grants) await this.access.assignRole(ctx, { userId: row.id, ...g }, actor);
    // The welcome email: a link to set the password (never the password itself)
    await this.passwords.issueLink(ctx, { id: row.id }, 'welcome');
    return { ...(await this.get(ctx, row.id)), temporaryPassword: password };
  }

  async update(ctx: Ctx, actor: Principal, id: string, input: UserInput) {
    const before = await this.row(ctx, id);
    const after = {
      name: input.name !== undefined ? personName(input.name) : before.name,
      userName: input.userName !== undefined ? userNameOf(input.userName) : before.userName,
      email: input.email !== undefined ? userEmailOf(input.email) : before.email,
      phone: input.phone !== undefined ? checkPhone(input.phone, 'phone') : before.phone,
      departmentId: before.departmentId,
      designationId: before.designationId,
    };
    // Only a newly chosen department or designation must be active (an inactive one stays on the users who have it)
    if (input.departmentId !== undefined && (input.departmentId ? idOf(input.departmentId, 'department') : null) !== before.departmentId) {
      after.departmentId = input.departmentId ? (await this.departments.usable(ctx, input.departmentId)).id : null;
    }
    if (input.designationId !== undefined && (input.designationId ? idOf(input.designationId, 'designation') : null) !== before.designationId) {
      after.designationId = input.designationId ? (await this.designations.usable(ctx, input.designationId)).id : null;
    }
    const changes = diff(before, after, AUDITED);
    if (!changes.length) return this.get(ctx, id);
    const identity = changes.filter((c) => c.field === 'userName' || c.field === 'email');
    // The user name signs in and the email gets the password links: whoever changes them could take the account
    if (identity.length && actor.userId !== id) await this.assertCovers(ctx, actor, before, 'change the user name or email of');
    if (after.userName.toLowerCase() !== before.userName.toLowerCase()) await this.assertUserNameFree(ctx, after.userName, id);
    await ctx.tx.update(users).set({ ...after, updatedAt: new Date() }).where(eq(users.id, id));
    // A password link sent to the old address stops
    if (changes.some((c) => c.field === 'email')) await this.passwords.withdrawLinks(ctx, id);
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * Active (1) or inactive (0). Deactivated, every session and password link of the user ends at once; never
   * yourself, never the tenant's last Super Admin.
   */
  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.row(ctx, id);
    if (before.status === to) return this.get(ctx, id);
    if (to === 0 && id === actor.userId) throw new DomainError("You can't deactivate yourself", 422);
    await this.assertCovers(ctx, actor, before, to === 0 ? 'deactivate' : 'make active');
    if (to === 0 && await this.access.isTenantSuperAdmin(ctx, id)) await this.access.assertNotLastSuperAdmin(ctx, id);
    await ctx.tx.update(users).set({ status: to, updatedAt: new Date() }).where(eq(users.id, id));
    if (to === 0) {
      await this.auth.endAllSessions(ctx.tx, id, 'deactivated');
      await this.passwords.withdrawLinks(ctx, id);
    }
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * A temporary password set by an administrator (given or made up), shown once: the user changes it at their next
   * login; their sessions end. Not your own (that is changed with your current password).
   */
  async setPassword(ctx: Ctx, actor: Principal, id: string, input: { password?: unknown; reason?: unknown }) {
    const user = await this.row(ctx, id);
    if (id === actor.userId) throw new DomainError('Change your own password with your current one (Change password)', 422);
    await this.assertCovers(ctx, actor, user, 'set the password of');
    const password = await this.temporaryPassword(ctx, input.password);
    await this.passwords.save(ctx, id, await this.passwords.hash(password), { temporary: true, reason: optionalText(input.reason, 'Reason') ?? 'set by an administrator' });
    return { temporaryPassword: password };
  }

  /**
   * Every session of the user ends (the current app's "end all sessions"): someone else's only by someone who holds
   * their rights, as setStatus; your own always
   */
  async endSessions(ctx: Ctx, actor: Principal, id: string, reason?: unknown) {
    const user = await this.row(ctx, id);
    if (id !== actor.userId) await this.assertCovers(ctx, actor, user, 'end the sessions of');
    const ended = await this.auth.endAllSessions(ctx.tx, id, 'ended by an administrator');
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'sessions', from: ended, to: 0 }], reason: optionalText(reason, 'Reason') });
    return { ended };
  }

  /**
   * The user's own rights on top of their roles (the current app's "Manage permissions" on the user form): extra rights
   * for the whole tenant, revoked rights taken from every role (never the Super Admin role's every right). A list not
   * sent stays as it is. As the current app, a right given (an extra one, or a revoked one given back) only by someone
   * who holds it as far as it then reaches; taking rights away is not limited. Effective at the user's next request.
   */
  async setRights(ctx: Ctx, actor: Principal, id: string, input: UserRightsInput) {
    const before = await this.row(ctx, id);
    const had = { extraPermissions: [...before.extraPermissions].sort(), revokedPermissions: [...before.revokedPermissions].sort() };
    const after = {
      extraPermissions: input.extraPermissions === undefined ? had.extraPermissions : roleRightsOf(input.extraPermissions, 'Extra rights'),
      revokedPermissions: input.revokedPermissions === undefined ? had.revokedPermissions : roleRightsOf(input.revokedPermissions, 'Revoked rights'),
    };
    const changes = diff(had, after, ['extraPermissions', 'revokedPermissions']);
    if (!changes.length) return this.get(ctx, id);
    const fromRoles = (await assignmentsOf(ctx.tx, id)).flatMap((a) => roleGrants(a, a));
    const key = (g: Grant) => `${g.permission}|${g.companyId ?? ''}|${g.plantId ?? ''}`;
    const held = new Set(withUserRights(fromRoles, had).map(key));
    const given = withUserRights(fromRoles, after).filter((g) => !held.has(key(g)));
    const missing = uncoveredGrants(actor, given);
    if (missing.length) throw new DomainError(`You can't give rights you do not have yourself (${shortList(missing.map((m) => m.permission))})`, 403);
    await ctx.tx.update(users).set({ ...after, updatedAt: new Date() }).where(eq(users.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async sessions(ctx: Ctx, id: string) {
    await this.row(ctx, id);
    return this.auth.liveSessions(ctx.tx, id);
  }

  /** Several users by id, who they are only (no roles, rights or logins), in one read; one that is gone is left out */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    return ctx.tx.select({ id: users.id, userName: users.userName, name: users.name, email: users.email, phone: users.phone, status: users.status })
      .from(users).where(inArray(users.id, unique));
  }

  async get(ctx: Ctx, id: string) {
    const row = await this.row(ctx, id);
    const [[department], [designation], roles, [logins]] = await Promise.all([
      row.departmentId ? ctx.tx.select({ id: departments.id, name: departments.name, status: departments.status }).from(departments).where(eq(departments.id, row.departmentId)) : Promise.resolve([null]),
      row.designationId ? ctx.tx.select({ id: designations.id, name: designations.name, status: designations.status }).from(designations).where(eq(designations.id, row.designationId)) : Promise.resolve([null]),
      this.access.assignments(ctx, id),
      ctx.tx.select({
        live: sql<number>`count(*) filter (where ${userSessions.revokedAt} is null and ${userSessions.expiresAt} > now())::int`,
        last: sql<Date | null>`max(${userSessions.createdAt})`,
      }).from(userSessions).where(and(eq(userSessions.userId, id), isNull(userSessions.impersonatorId))),
    ]);
    return {
      id: row.id, userName: row.userName, name: row.name, email: row.email, phone: row.phone, status: row.status,
      department: department ?? null, designation: designation ?? null, roles,
      extraPermissions: [...row.extraPermissions].sort(), revokedPermissions: [...row.revokedPermissions].sort(),
      mustChangePassword: row.mustChangePassword, passwordChangedAt: row.passwordChangedAt,
      liveSessions: logins?.live ?? 0, lastLoginAt: logins?.last ? new Date(logins.last) : null,
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  /**
   * The user pickers on forms (the current app's GET /admin/user/dropdown): the tenant's active users, by name, as
   * id, name and user name only (owner decision 2026-10-30: no email, phone, roles or rights). q: part of the name or
   * user name, any case (not the email, which is not shown); limit: as the current app, at most PICK_MAX (its dropdown
   * limit), which is also what no limit or one that is not a number gives. right: only those who hold that right
   * somewhere (owner decision 2026-10-31: the designers by artWork_update, not by a role's name), by assignment: an
   * active role that names it, for any company or plant, or their own extra right, unless they have it revoked. The
   * Super Admin role's every right ('*') does not put anyone on a picker (owner decision 2026-10-31, SAP: users are
   * picked by the roles assigned to them, not by a superuser profile): a Super Admin is listed only when another
   * role of theirs, or their own extra right, names it. A right the platform does not check is refused (422)
   */
  async pick(ctx: Ctx, query: { q?: string; limit?: string; right?: string }) {
    const q = textOf(query.q).slice(0, 100);
    const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const asked = Math.floor(Number(query.limit));
    const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, PICK_MAX) : PICK_MAX;
    const right = pickRightOf(query.right);
    // users.* written out: drizzle leaves a one-table query's columns unqualified, and user_roles has an id of its own
    // The all-rights role names no right (its '*' is not a grant of this one): it is left out even if its list held some
    const holds = right ? sql`(not (${right} = any(users.revoked_permissions)) and (
      exists (select 1 from ${userRoles} ur join ${roles} r on r.id = ur.role_id and r.status = ${ACTIVE}
        where ur.user_id = users.id and not r.all_rights and ${right} = any(r.permissions))
      or ${right} = any(users.extra_permissions)))` : undefined;
    return ctx.tx.select({ id: users.id, name: users.name, userName: users.userName }).from(users)
      .where(and(eq(users.status, ACTIVE), like ? or(ilike(users.name, like), ilike(users.userName, like)) : undefined, holds))
      .orderBy(asc(users.name), asc(users.userName)).limit(limit);
  }

  /**
   * ?q (name, user name, email, phone) &status (default active; 0; all) &departmentId &designationId &roleId; each row
   * with its department's and designation's names and ids, its roles' names and ids (by name), and when it was made
   * and last changed
   */
  async list(ctx: Ctx, query: { q?: string; status?: string; departmentId?: string; designationId?: string; roleId?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(users.status, query.status === '0' ? 0 : ACTIVE),
      q ? or(ilike(users.name, likeText(q)), ilike(users.userName, likeText(q)), ilike(users.email, likeText(q)), ilike(users.phone, likeText(q))) : undefined,
      query.departmentId ? eq(users.departmentId, idOf(query.departmentId, 'department')) : undefined,
      query.designationId ? eq(users.designationId, idOf(query.designationId, 'designation')) : undefined,
      // users.id written out: the count below selects from one table, where drizzle would leave the column unqualified
      query.roleId ? sql`exists (select 1 from ${userRoles} ur where ur.user_id = users.id and ur.role_id = ${idOf(query.roleId, 'role')})` : undefined,
    );
    const roleNames = sql<string[]>`array(select distinct r.name from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = users.id order by 1)`;
    // The same roles' ids, in the same order (by name): the current screens' user list shows each role by its id
    const roleIds = sql<string[]>`array(select r.id::text from roles r where r.id in (select ur.role_id from user_roles ur where ur.user_id = users.id) order by r.name, r.id)`;
    const rows = await ctx.tx.select({
      id: users.id, userName: users.userName, name: users.name, email: users.email, phone: users.phone, status: users.status,
      department: departments.name, designation: designations.name, roles: roleNames, mustChangePassword: users.mustChangePassword,
      departmentId: users.departmentId, designationId: users.designationId, roleIds, createdAt: users.createdAt, updatedAt: users.updatedAt,
    }).from(users)
      .leftJoin(departments, eq(departments.id, users.departmentId))
      .leftJoin(designations, eq(designations.id, users.designationId))
      .where(where).orderBy(asc(users.name), asc(users.userName)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(users).where(where);
    return paged(rows, total, paging);
  }
}
