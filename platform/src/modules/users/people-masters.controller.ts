import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { DepartmentsService, DesignationsService, NamedMasterInput } from './people-masters.service';

type ListQuery = { q?: string; status?: string; page?: string; limit?: string };
type StatusBody = { status?: unknown; reason?: unknown };

/** Departments and designations (tenant-wide; the current app's rights department_* and designation_*) */
@Controller('admin')
export class PeopleMastersController {
  constructor(
    private readonly db: DbService,
    private readonly departments: DepartmentsService,
    private readonly designations: DesignationsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('departments')
  @RequirePermission('department_read')
  async listDepartments(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Departments', await this.run(who, (ctx) => this.departments.list(ctx, query)));
  }

  @Get('departments/:id')
  @RequirePermission('department_read')
  async getDepartment(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Department', await this.run(who, (ctx) => this.departments.get(ctx, id)));
  }

  @Post('departments')
  @RequirePermission('department_create')
  async createDepartment(@Auth() who: Principal, @Body() body: NamedMasterInput) {
    return ok('Department created', await this.run(who, (ctx) => this.departments.create(ctx, body || {})));
  }

  @Patch('departments/:id')
  @RequirePermission('department_update')
  async updateDepartment(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: NamedMasterInput) {
    return ok('Department updated', await this.run(who, (ctx) => this.departments.update(ctx, id, body || {})));
  }

  @Post('departments/:id/status')
  @RequirePermission('department_update')
  @HttpCode(200)
  async departmentStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Department status changed', await this.run(who, (ctx) => this.departments.setStatus(ctx, id, body?.status, body?.reason)));
  }

  @Get('designations')
  @RequirePermission('designation_read')
  async listDesignations(@Auth() who: Principal, @Query() query: ListQuery) {
    return ok('Designations', await this.run(who, (ctx) => this.designations.list(ctx, query)));
  }

  @Get('designations/:id')
  @RequirePermission('designation_read')
  async getDesignation(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Designation', await this.run(who, (ctx) => this.designations.get(ctx, id)));
  }

  @Post('designations')
  @RequirePermission('designation_create')
  async createDesignation(@Auth() who: Principal, @Body() body: NamedMasterInput) {
    return ok('Designation created', await this.run(who, (ctx) => this.designations.create(ctx, body || {})));
  }

  @Patch('designations/:id')
  @RequirePermission('designation_update')
  async updateDesignation(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: NamedMasterInput) {
    return ok('Designation updated', await this.run(who, (ctx) => this.designations.update(ctx, id, body || {})));
  }

  @Post('designations/:id/status')
  @RequirePermission('designation_update')
  @HttpCode(200)
  async designationStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: StatusBody) {
    return ok('Designation status changed', await this.run(who, (ctx) => this.designations.setStatus(ctx, id, body?.status, body?.reason)));
  }
}
