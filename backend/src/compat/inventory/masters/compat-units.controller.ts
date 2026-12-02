import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { units, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { UnitsService } from '../../../modules/masters/units.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from '../stock/master-list-ask';

const NOT_FOUND = 'Unit not found (removed in the meantime?). Reload the page.';

/** What the form sends: only what it gives (the code only on a new unit: it never changes) */
const values = (body: Record<string, unknown>) => ({
  code: body?.code, label: body?.label, decimals: body?.decimals, aliases: body?.aliases, itemTypes: body?.itemTypes,
  reason: typeof body?.reason === 'string' ? body.reason : undefined,
});

/**
 * Master › Units (ERPNext: UOM), on UnitsService: the company's units of measure, which every unit box offers (GET
 * /inventory/settings/enums) and every document is checked against. The Job Sheet style list's words (owner
 * 2026-11-17): its tab as ?filter= on unitStatus (active, inactive), ?search=, a page of them. Rights: unit_read,
 * unit_create, unit_update (a unit is made inactive, never deleted); its change history with it (GET :id)
 */
@CompatController('inventory/units')
export class CompatUnitsController {
  constructor(private readonly db: DbService, private readonly units: UnitsService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('unit_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'unitStatus');
    return oldOk('Units', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.units.list(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  /** One unit with its change history (the document trail's words: what changed, why, by whom, when), newest last */
  @Get(':id')
  @RequirePermission('unit_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Unit', await read(this.db, who, async (ctx) => {
      const unit = await this.units.get(ctx, await platformId(ctx.tx, units, id, NOT_FOUND));
      const changes = await this.audit.history(ctx, unit.id);
      const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
      const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
      return mongoIds({ ...unit, history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) });
    }));
  }

  @Post()
  @RequirePermission('unit_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Unit added', await run(this.db, who, async (ctx) => mongoIds(await this.units.create(ctx, values(body)))));
  }

  @Put(':id')
  @RequirePermission('unit_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Unit saved', await run(this.db, who, async (ctx) => mongoIds(await this.units.update(ctx, await platformId(ctx.tx, units, id, NOT_FOUND), values(body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('unit_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Unit status changed', await run(this.db, who, async (ctx) => mongoIds(await this.units.setStatus(ctx, await platformId(ctx.tx, units, id, NOT_FOUND), Number(body?.status), typeof body?.reason === 'string' ? body.reason : null))));
  }
}
