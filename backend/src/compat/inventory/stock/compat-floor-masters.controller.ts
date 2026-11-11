import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { departments, floorPeople, machines, operationStandards, plants, reasons, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { REASON_KIND_LIST, REASON_KINDS } from '../../../modules/masters/domain/floor';
import { OPERATION_KIND_LIST, OPERATION_KINDS } from '../../../modules/masters/domain/operations';
import { STANDARD_SOURCES } from '../../../modules/masters/domain/standard-values';
import { FloorPeopleService, FloorPersonInput } from '../../../modules/masters/floor-people.service';
import { OperationStandardInput, OperationStandardsService } from '../../../modules/masters/operation-standards.service';
import { ReasonInput, ReasonsService } from '../../../modules/masters/reasons.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId, platformIds } from '../../compat-ids';
import { collectPages, mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, read, run } from '../shared';

const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';
const activePlants = (ctx: Ctx) => ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));

/** The Reasons screen, on ReasonsService: the whole company's, per kind */
@CompatController('inventory/reasons')
export class CompatReasonsController {
  constructor(private readonly db: DbService, private readonly reasons: ReasonsService) {}

  /** The kinds a reason is for (a code list, like the units) */
  @Get('options')
  @RequirePermission('reason_read')
  options() {
    return oldOk('Reason kinds', { kinds: REASON_KIND_LIST.map((code) => ({ code, label: REASON_KINDS[code] })) });
  }

  /** ?kind=waste: one kind's; ?status=all: inactive ones too */
  @Get()
  @RequirePermission('reason_read')
  async list(@Auth() who: Principal, @Query('kind') kind?: string, @Query('status') status?: string) {
    return oldOk('Reasons', await read(this.db, who, async (ctx) => mongoIds(await this.reasons.list(ctx, { kind, status }))));
  }

  @Post()
  @RequirePermission('reason_create')
  async create(@Auth() who: Principal, @Body() body: ReasonInput) {
    return oldOk('Reason added', await run(this.db, who, async (ctx) => mongoIds(await this.reasons.create(ctx, body || {}))));
  }

  @Put(':id')
  @RequirePermission('reason_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: ReasonInput) {
    return oldOk('Reason saved', await run(this.db, who, async (ctx) => mongoIds(await this.reasons.update(ctx, await platformId(ctx.tx, reasons, id, NOT_FOUND), body || {}))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('reason_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: { status?: unknown; reason?: string }) {
    return oldOk('Reason status changed', await run(this.db, who, async (ctx) => mongoIds(await this.reasons.setStatus(ctx, await platformId(ctx.tx, reasons, id, NOT_FOUND), Number(body?.status), body?.reason))));
  }
}

/** The Floor People screen, on FloorPeopleService: its rights per plant are the service's. A field not sent stays */
@CompatController('inventory/floor-people')
export class CompatFloorPeopleController {
  constructor(private readonly db: DbService, private readonly people: FloorPeopleService) {}

  private values = async (ctx: Ctx, body: Record<string, unknown>): Promise<FloorPersonInput> => ({
    code: body?.code as string | undefined,
    name: body?.name as string | undefined,
    reason: body?.reason as string | undefined,
    plantId: (await optionalIdIn(ctx.tx, plants, body?.plantId, 'Plant not found')) ?? undefined,
    departmentId: body?.departmentId === undefined ? undefined : await optionalIdIn(ctx.tx, departments, body.departmentId, 'Department not found'),
    userId: body?.userId === undefined ? undefined : await optionalIdIn(ctx.tx, users, body.userId, 'User not found'),
    // Not a list: left for the service to refuse
    workCentreIds: Array.isArray(body?.workCentreIds) ? await platformIds(ctx.tx, machines, body.workCentreIds, 'Work centre not found') : body?.workCentreIds as string[] | undefined,
  });

  /** What the form chooses from: the active plants and the active work centres of each */
  @Get('options')
  @RequirePermission('floorPerson_read')
  async options(@Auth() who: Principal) {
    return oldOk('Plants and work centres', await read(this.db, who, async (ctx) => mongoIds({
      plants: await activePlants(ctx),
      workCentres: await ctx.tx.select({ id: machines.id, code: machines.code, name: machines.name, plantId: machines.plantId }).from(machines)
        .where(eq(machines.status, 1)).orderBy(asc(machines.name)),
    })));
  }

  /** ?plantId, ?workCentreId, ?q (name or code), ?status=all: inactive ones too; page, limit */
  @Get()
  @RequirePermission('floorPerson_read')
  async list(@Auth() who: Principal, @Query() query: { plantId?: string; workCentreId?: string; q?: string; status?: string; page?: string; limit?: string }) {
    return oldOk('Shop-floor people', await read(this.db, who, async (ctx) => {
      const plantId = (await optionalIdIn(ctx.tx, plants, query.plantId, 'Plant not found')) ?? undefined;
      const workCentreId = (await optionalIdIn(ctx.tx, machines, query.workCentreId, 'Work centre not found')) ?? undefined;
      return mongoIds(await collectPages(query, (page, limit) => this.people.list(ctx, { plantId, workCentreId, q: query.q, status: query.status, page: String(page), limit: String(limit) })));
    }));
  }

  /** One person with what the list leaves out: their department, user and work centres by id */
  @Get(':id')
  @RequirePermission('floorPerson_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Shop-floor person', await read(this.db, who, async (ctx) => mongoIds(await this.people.get(ctx, await platformId(ctx.tx, floorPeople, id, NOT_FOUND)))));
  }

  @Post()
  @RequirePermission('floorPerson_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Shop-floor person added', await run(this.db, who, async (ctx) => mongoIds(await this.people.create(ctx, who, await this.values(ctx, body)))));
  }

  @Put(':id')
  @RequirePermission('floorPerson_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Shop-floor person saved', await run(this.db, who, async (ctx) => mongoIds(await this.people.update(ctx, who, await platformId(ctx.tx, floorPeople, id, NOT_FOUND), await this.values(ctx, body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('floorPerson_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: { status?: unknown; reason?: string }) {
    return oldOk('Shop-floor person status changed', await run(this.db, who, async (ctx) => mongoIds(await this.people.setStatus(ctx, who, await platformId(ctx.tx, floorPeople, id, NOT_FOUND), Number(body?.status), body?.reason))));
  }
}

/** The Operation Standards screen, on OperationStandardsService: its rights per plant are the service's */
@CompatController('inventory/operation-standards')
export class CompatOperationStandardsController {
  constructor(private readonly db: DbService, private readonly standards: OperationStandardsService) {}

  /** What the form chooses from: the operations in the floor's order, the sources, the active plants */
  @Get('options')
  @RequirePermission('operationStandard_read')
  async options(@Auth() who: Principal) {
    return oldOk('Operations and plants', await read(this.db, who, async (ctx) => mongoIds({
      operations: OPERATION_KIND_LIST.map((code) => ({ code, label: OPERATION_KINDS[code].label })),
      sources: STANDARD_SOURCES,
      plants: await activePlants(ctx),
    })));
  }

  @Get()
  @RequirePermission('operationStandard_read')
  async list(@Auth() who: Principal) {
    return oldOk('Standard values', await read(this.db, who, async (ctx) => mongoIds(await this.standards.list(ctx, {}))));
  }

  /** An operation's figures for every plant (no plantId) or one plant. The service saves all of them: a figure not sent is cleared */
  /** A wrong row taken off; the right per plant is the service's */
  @Post(':id/remove')
  @HttpCode(200)
  @RequirePermission('operationStandard_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Body() body: { reason?: string }) {
    return oldOk('Standard values removed', await run(this.db, who, async (ctx) => mongoIds(await this.standards.remove(ctx, who, await platformId(ctx.tx, operationStandards, id, 'Not found (removed in the meantime?). Reload the page.'), body?.reason))));
  }

  @Post()
  @RequirePermission('operationStandard_update')
  async set(@Auth() who: Principal, @Body() body: OperationStandardInput) {
    return oldOk('Standard values saved', await run(this.db, who, async (ctx) => mongoIds(await this.standards.set(ctx, who, {
      ...body, plantId: body?.plantId ? await idIn(ctx.tx, plants, body.plantId, 'Plant not found') : null,
    }))));
  }
}
