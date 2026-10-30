import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { catalogueByModule } from './domain/permission-catalogue';
import { RoleInput, RolesService } from './roles.service';

/** Roles and the rights the platform checks (the role screens' list) */
@Controller('admin')
export class RolesController {
  constructor(
    private readonly db: DbService,
    private readonly roles: RolesService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** Every right by module, an "_own" right next to the right it goes with */
  @Get('permissions')
  @RequirePermission('role_read')
  permissions() {
    return ok('Rights', catalogueByModule());
  }

  @Get('roles')
  @RequirePermission('role_read')
  async list(@Auth() who: Principal, @Query() query: { q?: string; status?: string; page?: string; limit?: string }) {
    return ok('Roles', await this.run(who, (ctx) => this.roles.list(ctx, query)));
  }

  @Get('roles/:id')
  @RequirePermission('role_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Role', await this.run(who, (ctx) => this.roles.get(ctx, id)));
  }

  @Post('roles')
  @RequirePermission('role_create')
  async create(@Auth() who: Principal, @Body() body: RoleInput) {
    return ok('Role created', await this.run(who, (ctx) => this.roles.create(ctx, who, body || {})));
  }

  @Patch('roles/:id')
  @RequirePermission('role_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: RoleInput) {
    return ok('Role updated', await this.run(who, (ctx) => this.roles.update(ctx, who, id, body || {})));
  }

  @Post('roles/:id/status')
  @RequirePermission('role_update')
  @HttpCode(200)
  async status(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { status?: unknown; reason?: unknown }) {
    return ok('Role status changed', await this.run(who, (ctx) => this.roles.setStatus(ctx, who, id, body?.status, body?.reason)));
  }
}
