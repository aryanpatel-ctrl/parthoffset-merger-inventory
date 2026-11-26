import { Body, Get, Param, Post, Put, Query } from '@nestjs/common';
import { readOnly } from '../../common/read-only';
import { AccessService } from '../../core/authz/access.service';
import { can, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { departments, designations, roles, users } from '../../db/schema';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { RolesService } from '../../modules/users/roles.service';
import { UserInput, UsersService } from '../../modules/users/users.service';
import { OldUserService } from '../auth/old-user.service';
import { CompatController, CompatError, NO_PERMISSION, oldOk } from '../compat-http';
import { platformId, platformIds } from '../compat-ids';
import { collectPages, mongoIds, oldListQuery, OldPage } from '../compat-shapes';
import { toCurrentKeys, toPlatformRights } from '../rights-map';
import {
  OldRole, oldRole, oldUserRow, PlatformRole, PlatformUserRow, platformListStatus, reasonOf, requiredText, rightsAfterEdit, roleKeys, sentId, sentIds, sentKeys, statusAsked,
} from './admin-shapes';

type Body = Record<string, unknown>;
type Query = Record<string, unknown>;

/** Giving roles or a user's own rights: the platform's routes for them need access_manage (POST /admin/users/:id/roles, PUT …/permissions) */
const ACCESS_MANAGE = 'access_manage';
const assertAccessManage = (who: Principal) => {
  if (!can(who, ACCESS_MANAGE)) throw new DomainError(`You do not have the right to do this (${ACCESS_MANAGE})`, 403);
};

/** An empty page in the current app's shape (a status no platform row has: 2 deleted, 3 revoked) */
export const emptyPage = (page: number, limit: number): OldPage<never> => ({ data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: page > 1 } });

/** The tenant's roles (active and inactive) in the current app's shape, by id: the users list shows each user's roles */
export const rolesById = async (ctx: Ctx, rolesService: RolesService): Promise<Map<string, OldRole>> => {
  const all = await collectPages({ page: 1, limit: 100000 }, (p, l) => rolesService.list(ctx, { status: 'all', page: String(p), limit: String(l) }));
  return new Map(all.data.map((r) => [r.id, oldRole(r as PlatformRole)]));
};

/**
 * The Users screen, as the current app's /admin/user routes (main:backend/modules/auth/routes/user.routes.js), on the
 * platform's UsersService / AccessService:
 *   GET  /user            the list (?search, status: none / all = active and inactive, deleted = inactive, 0, 1; page,
 *                         limit up to 100000), each user with roles, department and designation populated
 *   GET  /user/dropdown   the pickers' active users (user_pick): _id, name, userName; the platform's designers (the
 *                         users given artWork_update, owner decision 2026-10-31) carry the role name the screens look
 *                         for (roles: [{ roleName: 'Designer' }]), no other role, email or rights (owner decision 2026-10-30)
 *   GET  /user/:id        the user document (OldUserService)
 *   POST /user            create: name, email, userName (made from the name when ''), number, department, designation,
 *                         roles [ids], extra / revoked rights (the current app's keys); answers _generatedPassword once
 *   PUT  /user/:id        edit the fields sent (the form sends the whole record back: unchanged fields change nothing),
 *                         the list's Cancel ({ status: 3, cancelReason }: deactivated), Cancelled Records' revoke
 *                         ({ status: 1 }), roles (tenant-wide ones; a role given for a company or plant is the
 *                         platform's own screen's) and the user's own rights; a new password as a temporary one
 * Never deleted: deactivated (the current app's status 2 / 3 are inactive here). Sorted by name (the platform's order).
 */
/** Who may use the user pickers (S5c): the pick right every role holds, or the read right */
const USER_PICKERS = ['user_pick', 'user_read'];

@CompatController('user')
export class CompatUsersController {
  constructor(
    private readonly db: DbService,
    private readonly users: UsersService,
    private readonly roles: RolesService,
    private readonly access: AccessService,
    private readonly oldUser: OldUserService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>, { read = false } = {}) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(read ? await readOnly(ctx) : ctx));
  }

  /** The pickers' rows (user_pick): active users' names, the designers marked with the role name the screens look for */
  private async picked(ctx: Ctx, query: { search?: string; limit?: string | number }) {
    const picked = await this.users.pick(ctx, { q: query.search, limit: query.limit === undefined ? undefined : String(query.limit) });
    const designers = new Set((await this.users.pick(ctx, { right: 'artWork_update' })).map((u) => u.id));
    // A designer: one who holds artWork_update (owner 2026-11-21: the screens read isDesigner, never a role's name)
    return picked.map((u) => ({ id: u.id, name: u.name, userName: u.userName, status: 1, isDesigner: designers.has(u.id), roles: designers.has(u.id) ? [{ roleName: 'Designer' }] : [] }));
  }

  /**
   * The Users list; the app shell's preload (MasterDataContext /user?status=1&limit=500) and the Job Card form's
   * users with user_pick only (S5c, as the masters' pick lists): the active users' names (the pickers' rows), paged;
   * the inactive ones (status all / deleted / 0) still need user_read
   */
  @Get()
  @RequirePermission(USER_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Query) {
    const q = oldListQuery(query);
    const status = platformListStatus(q.status);
    if (!can(who, 'user_read')) {
      if (status !== '1') throw new CompatError(403, NO_PERMISSION, { detail: 'You do not have the right to do this (user_read)' });
      const rows = await this.run(who, (ctx) => this.picked(ctx, { search: q.search }), { read: true });
      const start = (q.page - 1) * q.limit;
      const data = rows.slice(start, start + q.limit);
      const totalPages = Math.ceil(rows.length / q.limit);
      return oldOk('Users fetched successfully', mongoIds({ data, pagination: { total: rows.length, page: q.page, limit: q.limit, totalPages, hasNextPage: q.page < totalPages, hasPrevPage: q.page > 1 } }));
    }
    const page = await this.run(who, async (ctx) => {
      if (status === null) return emptyPage(q.page, q.limit);
      const byId = await rolesById(ctx, this.roles);
      const got = await collectPages(q, (p, l) => this.users.list(ctx, { q: q.search, status, page: String(p), limit: String(l) }));
      const designers = new Set((await this.users.pick(ctx, { right: 'artWork_update' })).map((u) => u.id));
      return { data: got.data.map((r) => ({ ...oldUserRow(r as unknown as PlatformUserRow, byId), isDesigner: designers.has((r as { id: string }).id) })), pagination: got.pagination };
    }, { read: true });
    return oldOk('Users fetched successfully', mongoIds(page));
  }

  /** The pickers: user_pick (every role), or the read right as the current app */
  @Get('dropdown')
  @RequirePermission(USER_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: { search?: string; limit?: string }) {
    const rows = await this.run(who, (ctx) => this.picked(ctx, { search: query?.search, limit: query?.limit }), { read: true });
    return oldOk('Users fetched for dropdown', mongoIds(rows));
  }

  @Get(':id')
  @RequirePermission('user_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('User fetched successfully', await this.run(who, async (ctx) => this.oldUser.build(ctx, await platformId(ctx.tx, users, id, 'User not found')), { read: true }));
  }

  @Post()
  @RequirePermission('user_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const b = body || {};
    requiredText(b.name, 'User name is required');
    requiredText(b.email, 'Email is required');
    const made = await this.run(who, async (ctx) => {
      const department = sentId(b.department);
      const designation = sentId(b.designation);
      const roleIds = await platformIds(ctx.tx, roles, sentIds(b.roles), 'Role not found');
      const input: UserInput = {
        name: b.name, email: b.email, userName: typeof b.userName === 'string' && b.userName.trim() ? b.userName : undefined,
        phone: typeof b.number === 'string' && b.number.trim() ? b.number : undefined, password: typeof b.password === 'string' && b.password ? b.password : undefined,
        departmentId: department ? await platformId(ctx.tx, departments, department, 'Department not found') : undefined,
        designationId: designation ? await platformId(ctx.tx, designations, designation, 'Designation not found') : undefined,
        roles: roleIds.map((roleId) => ({ roleId })),
      };
      const user = await this.users.create(ctx, who, input);
      const extra = sentKeys(b.extraPermissions) ?? [];
      const revoked = sentKeys(b.revokedPermissions) ?? [];
      if (extra.length || revoked.length) {
        assertAccessManage(who);
        await this.users.setRights(ctx, who, user.id, { extraPermissions: toPlatformRights(extra), revokedPermissions: toPlatformRights(revoked) });
      }
      if (statusAsked(b.status) === 0) await this.users.setStatus(ctx, who, user.id, 0);
      return { doc: await this.oldUser.build(ctx, user.id), password: user.temporaryPassword };
    });
    return oldOk('User created successfully', { ...made.doc, _generatedPassword: made.password });
  }

  @Put(':id')
  @RequirePermission('user_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const b = body || {};
    const reason = reasonOf(b);
    const doc = await this.run(who, async (ctx) => {
      const userId = await platformId(ctx.tx, users, id, 'User not found');
      const before = await this.users.get(ctx, userId);
      // The profile: only the fields sent
      const input: UserInput = { reason };
      if (b.name !== undefined) input.name = b.name;
      if (b.email !== undefined) input.email = b.email;
      if (typeof b.userName === 'string' && b.userName.trim()) input.userName = b.userName;
      if (b.number !== undefined) input.phone = typeof b.number === 'string' && b.number.trim() ? b.number : null;
      if (b.department !== undefined) {
        const d = sentId(b.department);
        input.departmentId = d ? await platformId(ctx.tx, departments, d, 'Department not found') : null;
      }
      if (b.designation !== undefined) {
        const d = sentId(b.designation);
        input.designationId = d ? await platformId(ctx.tx, designations, d, 'Designation not found') : null;
      }
      await this.users.update(ctx, who, userId, input);
      // A new password (not the stored hash read back): a temporary one, changed at the next login
      if (typeof b.password === 'string' && b.password && !/^\$2[aby]\$\d{2}\$/.test(b.password)) await this.users.setPassword(ctx, who, userId, { password: b.password, reason });
      // The user's own rights, in the current app's keys: only what was changed on the screen
      const extra = sentKeys(b.extraPermissions);
      const revoked = sentKeys(b.revokedPermissions);
      const extraAfter = extra ? rightsAfterEdit(before.extraPermissions, toCurrentKeys(before.extraPermissions), extra) : null;
      const revokedAfter = revoked ? rightsAfterEdit(before.revokedPermissions, toCurrentKeys(before.revokedPermissions), revoked) : null;
      if (extraAfter || revokedAfter) {
        assertAccessManage(who);
        await this.users.setRights(ctx, who, userId, { extraPermissions: extraAfter ?? undefined, revokedPermissions: revokedAfter ?? undefined, reason });
      }
      // Roles: the screens show the active roles and give tenant-wide ones; a role given for a company or plant, or an
      // inactive one, stays as it is
      if (b.roles !== undefined) await this.setRoles(ctx, who, userId, await platformIds(ctx.tx, roles, sentIds(b.roles), 'Role not found'), reason);
      const to = statusAsked(b.status);
      if (to !== undefined && to !== before.status) await this.users.setStatus(ctx, who, userId, to, reason);
      return this.oldUser.build(ctx, userId);
    });
    return oldOk('User updated successfully', doc);
  }

  private async setRoles(ctx: Ctx, who: Principal, userId: string, wanted: string[], reason?: string) {
    const held = await this.access.assignments(ctx, userId);
    const want = new Set(wanted);
    const remove = held.filter((a) => a.roleStatus === 1 && !a.companyId && !a.plantId && !want.has(a.roleId));
    const add = wanted.filter((roleId) => !held.some((a) => a.roleId === roleId));
    if (!remove.length && !add.length) return;
    assertAccessManage(who);
    for (const a of remove) await this.access.removeAssignment(ctx, { userId, assignmentId: a.id, reason: reason ?? null }, who);
    for (const roleId of add) await this.access.assignRole(ctx, { userId, roleId }, who);
  }
}

/**
 * The Roles screen, as the current app's /admin/role routes (role.routes.js), on the platform's RolesService: the
 * list (?search, status as the users list; page, limit up to 100000), one role, create { roleName, permissions },
 * edit (the whole record sent back: its name, its rights in the current app's keys, only the changed ones read in
 * through rights-map.ts; the list's Cancel and Cancelled Records' revoke as the role's status). roleId (the current
 * app's sequence number) is not kept. The Super Admin role shows every key and can't be changed (the platform's rule).
 */
@CompatController('role')
export class CompatRolesController {
  constructor(private readonly db: DbService, private readonly roles: RolesService) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>, { read = false } = {}) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(read ? await readOnly(ctx) : ctx));
  }

  @Get()
  @RequirePermission('role_read')
  async list(@Auth() who: Principal, @Query() query: Query) {
    const q = oldListQuery(query);
    const status = platformListStatus(q.status);
    const page = await this.run(who, async (ctx) => {
      if (status === null) return emptyPage(q.page, q.limit);
      const got = await collectPages(q, (p, l) => this.roles.list(ctx, { q: q.search, status, page: String(p), limit: String(l) }));
      return { data: got.data.map((r) => oldRole(r as PlatformRole)), pagination: got.pagination };
    }, { read: true });
    return oldOk('Roles fetched successfully', mongoIds(page));
  }

  @Get(':id')
  @RequirePermission('role_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const role = await this.run(who, async (ctx) => this.roles.get(ctx, await platformId(ctx.tx, roles, id, 'Role not found')), { read: true });
    return oldOk('Role fetched successfully', mongoIds(oldRole(role)));
  }

  @Post()
  @RequirePermission('role_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    const b = body || {};
    requiredText(b.roleName, 'Role name is required');
    const role = await this.run(who, async (ctx) => {
      const made = await this.roles.create(ctx, who, { name: b.roleName, permissions: toPlatformRights(sentKeys(b.permissions) ?? []) });
      return statusAsked(b.status) === 0 ? this.roles.setStatus(ctx, who, made.id, 0) : made;
    });
    return oldOk('Role created successfully', mongoIds(oldRole(role)));
  }

  @Put(':id')
  @RequirePermission('role_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const b = body || {};
    const reason = reasonOf(b);
    const role = await this.run(who, async (ctx) => {
      const roleId = await platformId(ctx.tx, roles, id, 'Role not found');
      const before = await this.roles.get(ctx, roleId);
      const keys = sentKeys(b.permissions);
      const permissions = keys ? rightsAfterEdit(before.permissions, roleKeys(before), keys) : null;
      const name = typeof b.roleName === 'string' && b.roleName.trim() && b.roleName.trim() !== before.name ? b.roleName : undefined;
      if (name !== undefined || permissions) await this.roles.update(ctx, who, roleId, { name, permissions: permissions ?? undefined, reason });
      const to = statusAsked(b.status);
      return to !== undefined && to !== before.status ? this.roles.setStatus(ctx, who, roleId, to, reason) : this.roles.get(ctx, roleId);
    });
    return oldOk('Role updated successfully', mongoIds(oldRole(role)));
  }
}
