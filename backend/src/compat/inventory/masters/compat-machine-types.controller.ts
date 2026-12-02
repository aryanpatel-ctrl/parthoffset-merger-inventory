import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { machineTypes, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MachineTypesService } from '../../../modules/masters/machine-types.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from '../stock/master-list-ask';

type Body = Record<string, unknown>;
const reasonOf = (body: Body) => (typeof body?.reason === 'string' ? body.reason : undefined);

/**
 * Master › Workstation Types (report 2026-12-01 item 10; ERPNext: Workstation Type), on MachineTypesService: the Job Sheet
 * style list (?filter= on typeStatus), one with its history, add, change its name, hours and words (its code stays),
 * make inactive / active. The Machine form's box: GET options (the active ones; whoever reads or edits machines).
 * Rights: machineType_read, machineType_create, machineType_update
 */
@CompatController('inventory/machine-types')
export class CompatMachineTypesController {
  constructor(private readonly db: DbService, private readonly types: MachineTypesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, machineTypes, id, 'Workstation Type not found (removed in the meantime?). Reload the page.'); }
  private input(body: Body) {
    return { code: body?.code, name: body?.name, workingHoursPerDay: body?.workingHoursPerDay, description: body?.description, reason: reasonOf(body) };
  }

  @Get()
  @RequirePermission('machineType_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'typeStatus');
    return oldOk('Workstation Types', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.types.list(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  @Get('options')
  @RequirePermission(['machine_read', 'machine_create', 'machine_update', 'machineType_read'])
  async options(@Auth() who: Principal) { return oldOk('Workstation Types', await read(this.db, who, async (ctx) => mongoIds(await this.types.options(ctx)))); }

  @Get(':id')
  @RequirePermission('machineType_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Workstation Type', await read(this.db, who, async (ctx) => {
      const row = await this.types.get(ctx, await this.idOf(ctx, id));
      const changes = await this.audit.history(ctx, row.id);
      const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
      const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
      return mongoIds({ ...row, machineList: await this.types.machinesOf(ctx, row.id), history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) });
    }));
  }

  @Post()
  @RequirePermission('machineType_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Workstation Type added', await run(this.db, who, async (ctx) => mongoIds(await this.types.create(ctx, this.input(body)))));
  }

  @Put(':id')
  @RequirePermission('machineType_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Workstation Type saved', await run(this.db, who, async (ctx) => mongoIds(await this.types.update(ctx, await this.idOf(ctx, id), this.input(body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('machineType_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Workstation Type status changed', await run(this.db, who, async (ctx) => mongoIds(await this.types.setStatus(ctx, await this.idOf(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}
