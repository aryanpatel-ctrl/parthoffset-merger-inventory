import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { can, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { departments, floorPeople, machines, operationStandards, operationTypes, plants, reasons, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { REASON_DOCUMENTS, REASON_KIND_LIST, REASON_KINDS, reasonKindOf } from '../../../modules/masters/domain/floor';
import { activeReasonsOf } from '../../../modules/masters/reason-views';
import { OperationTypeInput, OperationTypesService } from '../../../modules/masters/operation-types.service';
import { STANDARD_SOURCES } from '../../../modules/masters/domain/standard-values';
import { FloorPeopleService, FloorPersonInput, floorRolesOf } from '../../../modules/masters/floor-people.service';
import { OperationStandardInput, OperationStandardsService } from '../../../modules/masters/operation-standards.service';
import { ReasonInput, ReasonsService } from '../../../modules/masters/reasons.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId, platformIds } from '../../compat-ids';
import { collectPages, mongoIds } from '../../compat-shapes';
import { idIn, optionalIdIn, read, run } from '../shared';
import { masterListAsk, pageOfRows } from './master-list-ask';

const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';
const activePlants = (ctx: Ctx) => ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));

/** The Reasons screen, on ReasonsService: the whole company's, per kind */
@CompatController('inventory/reasons')
export class CompatReasonsController {
  constructor(private readonly db: DbService, private readonly reasons: ReasonsService) {}

  /** The kinds a reason is for (a code list, like the units), and the documents a cancel reason may be limited to */
  @Get('options')
  @RequirePermission('reason_read')
  options() {
    return oldOk('Reason kinds', { kinds: REASON_KIND_LIST.map((code) => ({ code, label: REASON_KINDS[code] })), documents: REASON_DOCUMENTS });
  }

  /**
   * ?kind=waste: one kind's; ?status=all: inactive ones too (every row, as the old screen read them). The Job Sheet style
   * list's words (owner 2026-11-17): its tab as ?filter= on reasonStatus (active, inactive), ?search= (a code or its
   * words), ?sort=, a page of them
   */
  @Get()
  @RequirePermission(['reason_read', 'reason_pick'])
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'reasonStatus');
    const kind = typeof query.kind === 'string' ? query.kind : undefined;
    const status = typeof query.status === 'string' ? query.status : undefined;
    // A form choosing from a kind (owner 2026-11-21: reason_pick, every role): its active reasons; a company with none of
    // the kind yet, its starting list
    if (!can(who, 'reason_read') || query.pick === '1' || query.pick === 'true') {
      if (!kind) return oldOk('Reasons', []);
      return oldOk('Reasons', await read(this.db, who, async (ctx) => (await activeReasonsOf(ctx, reasonKindOf(kind))).map((r) => ({ code: r.code.toUpperCase(), label: r.label, needsNote: r.needsNote, needsPerson: r.needsPerson, appliesTo: r.appliesTo }))));
    }
    return oldOk('Reasons', await read(this.db, who, async (ctx) => mongoIds(ask.layout
      ? pageOfRows(await this.reasons.list(ctx, { kind, status, statuses: ask.statuses, q: ask.q, sort: ask.sort }), query)
      : await this.reasons.list(ctx, { kind, status }))));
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

/**
 * The Process Types screen (Setup, owner 2026-11-17: a new process without a developer), on OperationTypesService: the
 * built-in ones read only, the factory's own added, renamed and made inactive. Read with the routings' right (the SOB
 * reads them); written with the Process Master's (machine_*), which owns the process types (one right per master)
 */
@CompatController('inventory/process-types')
export class CompatProcessTypesController {
  constructor(private readonly db: DbService, private readonly types: OperationTypesService) {}

  /** The Job Sheet style list's words: its tab as ?filter= on typeStatus (1 active, 0 inactive), ?search=, a page of them */
  @Get()
  @RequirePermission('routing_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'typeStatus');
    return oldOk('Process types', await read(this.db, who, async (ctx) => {
      const rows = (await this.types.list(ctx, { statuses: ask.statuses, q: ask.q })).map((t) => ({ ...t, _id: t.id ?? t.code, typeStatus: t.status }));
      return mongoIds(ask.layout ? pageOfRows(rows, query) : rows);
    }));
  }

  @Get(':id')
  @RequirePermission('routing_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Process type', await read(this.db, who, async (ctx) => mongoIds(await this.types.get(ctx, await platformId(ctx.tx, operationTypes, id, NOT_FOUND)))));
  }

  @Post()
  @RequirePermission('machine_create')
  async create(@Auth() who: Principal, @Body() body: OperationTypeInput) {
    return oldOk('Process type added: tick it on the SOBs that need it, and choose who runs it on the Process Master', await run(this.db, who, async (ctx) => mongoIds(await this.types.create(ctx, body || {}))));
  }

  @Put(':id')
  @RequirePermission('machine_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: OperationTypeInput) {
    return oldOk('Process type saved', await run(this.db, who, async (ctx) => mongoIds(await this.types.update(ctx, await platformId(ctx.tx, operationTypes, id, NOT_FOUND), body || {}))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('machine_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: { status?: unknown; reason?: string }) {
    return oldOk('Process type status changed', await run(this.db, who, async (ctx) => mongoIds(await this.types.setStatus(ctx, await platformId(ctx.tx, operationTypes, id, NOT_FOUND), Number(body?.status), body?.reason))));
  }
}

/** The Floor People screen, on FloorPeopleService: its rights per plant are the service's. A field not sent stays */
@CompatController('inventory/floor-people')
export class CompatFloorPeopleController {
  constructor(private readonly db: DbService, private readonly people: FloorPeopleService) {}

  private values = async (ctx: Ctx, body: Record<string, unknown>): Promise<FloorPersonInput> => ({
    code: body?.code as string | undefined,
    name: body?.name as string | undefined,
    mobile: body?.mobile,
    role: body?.role,
    reason: body?.reason as string | undefined,
    plantId: (await optionalIdIn(ctx.tx, plants, body?.plantId, 'Plant not found')) ?? undefined,
    departmentId: body?.departmentId === undefined ? undefined : await optionalIdIn(ctx.tx, departments, body.departmentId, 'Department not found'),
    userId: body?.userId === undefined ? undefined : await optionalIdIn(ctx.tx, users, body.userId, 'User not found'),
    // Not a list: left for the service to refuse
    workCentreIds: Array.isArray(body?.workCentreIds) ? await platformIds(ctx.tx, machines, body.workCentreIds, 'Work centre not found') : body?.workCentreIds as string[] | undefined,
    // The processes they are qualified for, each until a date (owner 2026-12-21): checked by the service
    skills: body?.skills as FloorPersonInput['skills'],
  });

  /** What the form chooses from: the active plants and the active work centres of each */
  @Get('options')
  @RequirePermission('floorPerson_read')
  async options(@Auth() who: Principal) {
    return oldOk('Plants and work centres', await read(this.db, who, async (ctx) => mongoIds({
      plants: await activePlants(ctx),
      workCentres: await ctx.tx.select({ id: machines.id, code: machines.code, name: machines.name, plantId: machines.plantId, operationKinds: machines.operationKinds }).from(machines)
        .where(eq(machines.status, 1)).orderBy(asc(machines.name)),
      // Master › Reasons › Employee role
      roles: await floorRolesOf(ctx),
      // The Process Master's active processes: an employee's skills (owner 2026-12-21)
      processes: await ctx.tx.select({ value: operationTypes.code, label: operationTypes.label }).from(operationTypes).where(eq(operationTypes.status, 1)).orderBy(asc(operationTypes.label)),
    })));
  }

  /**
   * ?plantId, ?workCentreId, ?q (name or code), ?status=all: inactive ones too; page, limit. The Job Sheet style list's
   * words too (owner 2026-11-17): its tab as ?filter= on personStatus (active, inactive), ?search= (name or code), ?sort=
   */
  @Get()
  @RequirePermission('floorPerson_read')
  async list(@Auth() who: Principal, @Query() query: { plantId?: string; workCentreId?: string; q?: string; status?: string; page?: string; limit?: string }) {
    const ask = masterListAsk(query, 'personStatus');
    return oldOk('Shop-floor people', await read(this.db, who, async (ctx) => {
      const plantId = (await optionalIdIn(ctx.tx, plants, query.plantId, 'Plant not found')) ?? undefined;
      const workCentreId = (await optionalIdIn(ctx.tx, machines, query.workCentreId, 'Work centre not found')) ?? undefined;
      const statuses = ask.statuses.length ? ask.statuses : undefined;
      return mongoIds(await collectPages(query, (page, limit) => this.people.list(ctx, { plantId, workCentreId, q: ask.q, status: query.status, statuses, sort: ask.sort, page: String(page), limit: String(limit) })));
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
  constructor(private readonly db: DbService, private readonly standards: OperationStandardsService, private readonly opTypes: OperationTypesService) {}

  /** What the form chooses from: the operations in the floor's order, the sources, the active plants */
  @Get('options')
  @RequirePermission('operationStandard_read')
  async options(@Auth() who: Principal) {
    return oldOk('Operations and plants', await read(this.db, who, async (ctx) => mongoIds({
      operations: (await this.opTypes.catalogue(ctx)).list({ activeOnly: true }).map((k) => ({ code: k.code, label: k.label })),
      sources: STANDARD_SOURCES,
      plants: await activePlants(ctx),
    })));
  }

  /**
   * The active rows (every one, as the old screen read them). The Job Sheet style list's words (owner 2026-11-17): its tab
   * as ?filter= on standardStatus (active, inactive: removed), ?search= (the operation, the plant, the notes), ?plantId=
   * that plant's and every plant's or ?plantId=every every plant's alone, a page of them
   */
  @Get()
  @RequirePermission('operationStandard_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'standardStatus');
    return oldOk('Standard values', await read(this.db, who, async (ctx) => {
      if (!ask.layout) return mongoIds(await this.standards.list(ctx, {}));
      const everyPlant = query.plantId === 'every';
      const plantId = everyPlant ? undefined : (await optionalIdIn(ctx.tx, plants, query.plantId, 'Plant not found')) ?? undefined;
      const rows = await this.standards.list(ctx, { plantId, everyPlant, statuses: ask.statuses.length ? ask.statuses : [0, 1] });
      const word = (ask.q ?? '').trim().toLowerCase();
      const found = word ? rows.filter((r) => [r.label, r.plantName ?? 'Every plant', r.notes ?? '', r.source].some((t) => t.toLowerCase().includes(word))) : rows;
      return mongoIds(pageOfRows(found, query));
    }));
  }

  /** A wrong row taken off; the right per plant is the service's */
  @Post(':id/remove')
  @HttpCode(200)
  @RequirePermission('operationStandard_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Body() body: { reason?: string }) {
    return oldOk('Standard values removed', await run(this.db, who, async (ctx) => mongoIds(await this.standards.remove(ctx, who, await platformId(ctx.tx, operationStandards, id, 'Not found (removed in the meantime?). Reload the page.'), body?.reason))));
  }

  /** An operation's figures for every plant (no plantId) or one plant. The service saves all of them: a figure not sent is cleared */
  @Post()
  @RequirePermission('operationStandard_update')
  async set(@Auth() who: Principal, @Body() body: OperationStandardInput) {
    return oldOk('Standard values saved', await run(this.db, who, async (ctx) => mongoIds(await this.standards.set(ctx, who, {
      ...body, plantId: body?.plantId ? await idIn(ctx.tx, plants, body.plantId, 'Plant not found') : null,
    }))));
  }
}
