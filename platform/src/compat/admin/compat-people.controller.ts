import { Body, Get, Param, Post, Put, Query } from '@nestjs/common';
import { DEPARTMENT_PICKERS, DESIGNATION_PICKERS, pickerList } from '../inventory/masters/pick';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { departments, designations } from '../../db/schema';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { DepartmentsService, DesignationsService } from '../../modules/users/people-masters.service';
import { CompatController, CompatError, oldOk } from '../compat-http';
import { platformId } from '../compat-ids';
import { collectPages, mongoIds, oldListQuery, OLD_MAX_LIMIT } from '../compat-shapes';
import { oldNamed, oldRightModules, oldRights, platformListStatus, reasonOf, requiredText, statusAsked } from './admin-shapes';
import { emptyPage } from './compat-users.controller';

type Body = Record<string, unknown>;
type Query = Record<string, unknown>;

/** The current app's Permission records the platform does not keep: its rights are its code (permission-catalogue.ts) */
export const RIGHTS_ARE_CODE = 'The rights are part of the platform: a new right comes with the feature that checks it; to take a right away, take it off the roles';

/**
 * The Permission screen and the role / user forms' rights list, as the current app's /admin/permission routes
 * (permission.routes.js): the platform's rights (its catalogue, the same list as GET /admin/permissions, role_read) in
 * the current app's keys (rights-map.ts), each as a Permission record (its id made from its key). Read only: a right
 * comes with the feature that checks it, so creating, changing or cancelling one is refused (400), but a save that
 * changes nothing (the form sent back as it was) answers the right as it is.
 */
@CompatController('permission')
export class CompatPermissionsController {
  /** The rights by module (the forms' ManagePermissions): { data: [{ permissionCategory, value, name, actions }], total } */
  @Get('all')
  @RequirePermission('role_read')
  all() {
    const modules = oldRightModules();
    return oldOk('All modules fetched successfully', { data: modules, total: modules.length });
  }

  /** ?search (name, key, module), status (deleted / 0 / 2 / 3: none, the rights are always active), page, limit */
  @Get()
  @RequirePermission('role_read')
  list(@Query() query: Query) {
    const q = oldListQuery(query);
    const status = platformListStatus(q.status);
    const needle = q.search.toLowerCase();
    const rows = status === null || status === '0' ? [] : oldRights().filter((r) => !needle || [r.permissionName, r.permissionValue, r.moduleName, r.description].some((t) => t.toLowerCase().includes(needle)));
    const start = (q.page - 1) * q.limit;
    const total = rows.length;
    return oldOk('Permissions fetched successfully', {
      data: rows.slice(start, start + q.limit),
      pagination: { total, page: q.page, limit: q.limit, totalPages: Math.ceil(total / q.limit), hasNextPage: q.page * q.limit < total, hasPrevPage: q.page > 1 },
    });
  }

  @Get(':id')
  @RequirePermission('role_read')
  get(@Param('id') id: string) {
    const right = oldRights().find((r) => r._id === String(id).toLowerCase());
    if (!right) throw new CompatError(404, 'Permission not found');
    return oldOk('Permission fetched successfully', right);
  }

  @Post()
  @RequirePermission('role_update')
  create() {
    throw new CompatError(400, RIGHTS_ARE_CODE);
  }

  /** A save of the form as it was (its description, active) answers the right; any change is refused */
  @Put(':id')
  @RequirePermission('role_update')
  update(@Param('id') id: string, @Body() body: Body) {
    const right = oldRights().find((r) => r._id === String(id).toLowerCase());
    if (!right) throw new CompatError(404, 'Permission not found');
    const b = body || {};
    const unchanged = (b.status === undefined || Number(b.status) === 1) && (b.description === undefined || b.description === right.description) && b.isActive !== false;
    if (!unchanged) throw new CompatError(400, RIGHTS_ARE_CODE);
    return oldOk('Permission updated successfully', right);
  }
}

type Named = DepartmentsService | DesignationsService;
type NamedTable = typeof departments | typeof designations;

/**
 * The department and designation screens' work, shared (the routes are the controllers' own, each with its rights):
 * the current app's /admin/department and /admin/designation (master routes) on the platform's DepartmentsService /
 * DesignationsService. Never deleted: deactivated (the list's Cancel, status 3; Cancelled Records' revoke, status 1).
 */
class NamedMasterRoutes {
  constructor(
    private readonly db: DbService,
    private readonly service: Named,
    private readonly table: NamedTable,
    private readonly words: { one: string; many: string },
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>, { read = false } = {}) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(read ? await readOnly(ctx) : ctx));
  }

  private id(ctx: Ctx, id: unknown) {
    return platformId(ctx.tx, this.table as typeof departments, id, `${this.words.one} not found`);
  }

  /**
   * The list; the app shell's preload (?status=1&limit=…) with the pick right only (every role, lead decisions
   * 2026-10-31 / 2026-11-01): the active rows' id, name and status (pickerList), as the master lists do
   */
  async list(who: Principal, query: Query, readRight: string) {
    const ask = pickerList(who, readRight, query as Record<string, unknown>);
    const q = oldListQuery(ask.query as Query);
    const status = platformListStatus(q.status);
    const page = await this.run(who, async (ctx) => {
      if (status === null) return emptyPage(q.page, q.limit);
      const got = await collectPages(q, (p, l) => this.service.list(ctx, { q: q.search, status, page: String(p), limit: String(l) }));
      return { data: got.data.map((r) => (ask.full ? oldNamed(r) : { id: r.id, name: r.name, status: r.status })), pagination: got.pagination };
    }, { read: true });
    return oldOk(`${this.words.many} fetched successfully`, mongoIds(page));
  }

  /** The current app's dropdown: active ones (status=all: inactive too; 0: inactive), _id, name, status, by name */
  async dropdown(who: Principal, query: { status?: string; limit?: string }) {
    const status = query?.status === 'all' ? 'all' : String(query?.status) === '0' ? '0' : '1';
    const limit = Math.min(OLD_MAX_LIMIT, Number(query?.limit) > 0 ? Math.floor(Number(query.limit)) : 5000);
    const rows = await this.run(who, (ctx) => collectPages({ page: 1, limit }, (p, l) => this.service.list(ctx, { status, page: String(p), limit: String(l) })), { read: true });
    return oldOk(`${this.words.many} fetched for dropdown`, mongoIds(rows.data.map((r) => ({ id: r.id, name: r.name, status: r.status }))));
  }

  async get(who: Principal, id: string) {
    const row = await this.run(who, async (ctx) => this.service.get(ctx, await this.id(ctx, id)), { read: true });
    return oldOk(`${this.words.one} fetched successfully`, mongoIds(oldNamed(row)));
  }

  async create(who: Principal, body: Body) {
    const b = body || {};
    requiredText(b.name, `${this.words.one} name is required`);
    const row = await this.run(who, async (ctx) => {
      const made = await this.service.create(ctx, { name: b.name });
      return statusAsked(b.status) === 0 ? this.service.setStatus(ctx, made.id, 0) : made;
    });
    return oldOk(`${this.words.one} created successfully`, mongoIds(oldNamed(row)));
  }

  /** The whole record sent back: its name, and its status (the list's Cancel, Cancelled Records' revoke) */
  async update(who: Principal, id: string, body: Body) {
    const b = body || {};
    const reason = reasonOf(b);
    const row = await this.run(who, async (ctx) => {
      const rowId = await this.id(ctx, id);
      const before = await this.service.get(ctx, rowId);
      if (typeof b.name === 'string' && b.name.trim() !== before.name) await this.service.update(ctx, rowId, { name: b.name, reason });
      const to = statusAsked(b.status);
      return to !== undefined && to !== before.status ? this.service.setStatus(ctx, rowId, to, reason) : this.service.get(ctx, rowId);
    });
    return oldOk(`${this.words.one} updated successfully`, mongoIds(oldNamed(row)));
  }
}

/** The Department screen and pickers (department_read …, the platform's rights for its departments) */
@CompatController('department')
export class CompatDepartmentsController {
  private readonly routes: NamedMasterRoutes;

  constructor(db: DbService, service: DepartmentsService) {
    this.routes = new NamedMasterRoutes(db, service, departments, { one: 'Department', many: 'Departments' });
  }

  /** The pickers on forms (names only): the pick right every role holds, or the read right (lead decision 2026-10-31) */
  @Get('dropdown')
  @RequirePermission(DEPARTMENT_PICKERS)
  dropdown(@Auth() who: Principal, @Query() query: { status?: string; limit?: string }) { return this.routes.dropdown(who, query); }

  @Get()
  @RequirePermission(DEPARTMENT_PICKERS)
  list(@Auth() who: Principal, @Query() query: Query) { return this.routes.list(who, query, 'department_read'); }

  @Get(':id')
  @RequirePermission('department_read')
  get(@Auth() who: Principal, @Param('id') id: string) { return this.routes.get(who, id); }

  @Post()
  @RequirePermission('department_create')
  create(@Auth() who: Principal, @Body() body: Body) { return this.routes.create(who, body); }

  @Put(':id')
  @RequirePermission('department_update')
  update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return this.routes.update(who, id, body); }
}

/** The Designation screen and pickers (designation_read …) */
@CompatController('designation')
export class CompatDesignationsController {
  private readonly routes: NamedMasterRoutes;

  constructor(db: DbService, service: DesignationsService) {
    this.routes = new NamedMasterRoutes(db, service, designations, { one: 'Designation', many: 'Designations' });
  }

  /** The pickers on forms (names only): the pick right every role holds, or the read right (lead decision 2026-10-31) */
  @Get('dropdown')
  @RequirePermission(DESIGNATION_PICKERS)
  dropdown(@Auth() who: Principal, @Query() query: { status?: string; limit?: string }) { return this.routes.dropdown(who, query); }

  @Get()
  @RequirePermission(DESIGNATION_PICKERS)
  list(@Auth() who: Principal, @Query() query: Query) { return this.routes.list(who, query, 'designation_read'); }

  @Get(':id')
  @RequirePermission('designation_read')
  get(@Auth() who: Principal, @Param('id') id: string) { return this.routes.get(who, id); }

  @Post()
  @RequirePermission('designation_create')
  create(@Auth() who: Principal, @Body() body: Body) { return this.routes.create(who, body); }

  @Put(':id')
  @RequirePermission('designation_update')
  update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return this.routes.update(who, id, body); }
}
