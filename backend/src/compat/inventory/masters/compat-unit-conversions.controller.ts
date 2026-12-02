import { Body, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { unitConversions, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { UnitConversionsService } from '../../../modules/masters/unit-conversions.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';

const NOT_FOUND = 'Unit conversion not found (removed in the meantime?). Reload the page.';
const reasonOf = (body: Record<string, unknown>) => (typeof body?.reason === 'string' ? body.reason : undefined);

/**
 * Master › Unit Conversions (ERPNext: UOM Conversion Factor), on UnitConversionsService: the company's conversions
 * between two units, used for an item without one of its own. ?search= a unit's code; one with its change history (GET
 * :id); add (from, to, factor), change its factor, remove it. Rights: the units' (unit_read, unit_create, unit_update)
 */
@CompatController('inventory/unit-conversions')
export class CompatUnitConversionsController {
  constructor(private readonly db: DbService, private readonly conversions: UnitConversionsService, private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('unit_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = typeof query.search === 'string' ? query.search : null;
    return oldOk('Unit conversions', await read(this.db, who, async (ctx) => mongoIds(await this.conversions.list(ctx, { q }))));
  }

  /** One conversion with its change history (what changed, why, by whom, when), newest last */
  @Get(':id')
  @RequirePermission('unit_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Unit conversion', await read(this.db, who, async (ctx) => {
      const row = await this.conversions.get(ctx, await platformId(ctx.tx, unitConversions, id, NOT_FOUND));
      const changes = await this.audit.history(ctx, row.id);
      const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
      const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
      return mongoIds({ ...row, history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) });
    }));
  }

  @Post()
  @RequirePermission('unit_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Unit conversion added', await run(this.db, who, async (ctx) => mongoIds(await this.conversions.create(ctx, { from: body?.from, to: body?.to, factor: body?.factor }))));
  }

  @Put(':id')
  @RequirePermission('unit_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Unit conversion saved', await run(this.db, who, async (ctx) => mongoIds(await this.conversions.update(ctx, await platformId(ctx.tx, unitConversions, id, NOT_FOUND), {
      from: body?.from, to: body?.to, factor: body?.factor, reason: reasonOf(body),
    }))));
  }

  @Delete(':id')
  @RequirePermission('unit_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Unit conversion removed', await run(this.db, who, async (ctx) => mongoIds(await this.conversions.remove(ctx, await platformId(ctx.tx, unitConversions, id, NOT_FOUND), reasonOf(body)))));
  }
}
