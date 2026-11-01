import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { AccessService } from '../../core/authz/access.service';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { optionalText } from '../masters/domain/fields';
import { UserInput, UserRightsInput, UsersService } from './users.service';

type ListQuery = { q?: string; status?: string; departmentId?: string; designationId?: string; roleId?: string; page?: string; limit?: string };

/**
 * Users (tenant-wide): list, create, edit, deactivate, temporary passwords, sessions, roles by company / plant; the
 * pickers' list of active users (user_pick).
 * For the compatibility layer, the current app's paths: GET /admin/user/dropdown → GET /admin/users/pick (its
 * `search` is our `q`; its `status` and `ids` are not taken: active users only; no email or roles in the answer).
 */
@Controller('admin/users')
export class UsersController {
  constructor(
    private readonly db: DbService,
    private readonly users: UsersService,
    private readonly access: AccessService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get()
  @RequirePermission('user_read')
  async list(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Users', await this.run(who, (ctx) => this.users.list(ctx, query)));
  }

  /**
   * The names of the tenant's active users, for the user pickers on forms (PO, process steps …): id, name and user name
   * only; ?right=artWork_update: only those given that right somewhere by a role or as their own (the designers; the
   * Super Admin role's every right does not count, owner decision 2026-10-31), an unknown right refused
   */
  @Get('pick')
  @RequirePermission('user_pick')
  async pick(@Auth() who: Principal, @Query() query: { q?: string; limit?: string; right?: string }) {
    return ok('Users', await this.run(who, (ctx) => this.users.pick(ctx, query || {})));
  }

  @Get(':id')
  @RequirePermission('user_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('User', await this.run(who, (ctx) => this.users.get(ctx, id)));
  }

  /** The answer holds the temporary password once (the user changes it at the first login) */
  @Post()
  @RequirePermission('user_create')
  async create(@Auth() who: Principal, @Body() body: UserInput) {
    return ok('User created', await this.run(who, (ctx) => this.users.create(ctx, who, body || {})));
  }

  @Patch(':id')
  @RequirePermission('user_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UserInput) {
    return ok('User updated', await this.run(who, (ctx) => this.users.update(ctx, who, id, body || {})));
  }

  @Post(':id/status')
  @RequirePermission('user_update')
  @HttpCode(200)
  async status(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status?: unknown; reason?: unknown }) {
    return ok('User status changed', await this.run(who, (ctx) => this.users.setStatus(ctx, who, id, body?.status, body?.reason)));
  }

  @Post(':id/password')
  @RequirePermission('user_update')
  @HttpCode(200)
  async password(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { password?: unknown; reason?: unknown }) {
    return ok('Temporary password set: it is changed at the next login', await this.run(who, (ctx) => this.users.setPassword(ctx, who, id, body || {})));
  }

  @Get(':id/sessions')
  @RequirePermission('user_read')
  async sessions(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Sessions', await this.run(who, (ctx) => this.users.sessions(ctx, id)));
  }

  @Post(':id/end-sessions')
  @RequirePermission('user_update')
  @HttpCode(200)
  async endSessions(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }) {
    return ok('Sessions ended', await this.run(who, (ctx) => this.users.endSessions(ctx, id, body?.reason)));
  }

  @Get(':id/roles')
  @RequirePermission('user_read')
  async roles(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Roles', await this.run(who, async (ctx) => { await this.users.get(ctx, id); return this.access.assignments(ctx, id); }));
  }

  /** A role for the whole tenant, one company or one plant: only one you hold all the rights of there */
  @Post(':id/roles')
  @RequirePermission('access_manage')
  async giveRole(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { roleId?: string; companyId?: string; plantId?: string }) {
    return ok('Role given', await this.run(who, async (ctx) => {
      await this.access.assignRole(ctx, { userId: id, roleId: body?.roleId as string, companyId: body?.companyId, plantId: body?.plantId }, who);
      return this.access.assignments(ctx, id);
    }));
  }

  /**
   * The user's own extra and revoked rights on top of their roles (the current app's PUT /admin/user/:id/permissions):
   * a right given only by someone who holds it as far
   */
  @Put(':id/permissions')
  @RequirePermission('access_manage')
  async rights(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UserRightsInput) {
    return ok('User rights updated', await this.run(who, (ctx) => this.users.setRights(ctx, who, id, body || {})));
  }

  @Delete(':id/roles/:assignmentId')
  @RequirePermission('access_manage')
  async takeRole(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('assignmentId', ParseUUIDPipe) assignmentId: string, @Query('reason') reason?: string) {
    return ok('Role taken away', await this.run(who, async (ctx) => {
      await this.access.removeAssignment(ctx, { userId: id, assignmentId, reason: optionalText(reason, 'Reason') }, who);
      return this.access.assignments(ctx, id);
    }));
  }
}
