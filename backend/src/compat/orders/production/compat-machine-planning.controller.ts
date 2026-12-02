import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { DbService } from '../../../db/db.service';
import { holidays, machines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MachinePlanningService } from '../../../modules/manufacturing/machine-planning.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const PLAN = 'jobcardgenerate_update';
type Body = Record<string, unknown> | undefined;

/**
 * Machine Planning (backend/docs/manufacturing-erp-flow.md F12; ERPNext: the Job Card calendar, capacity planning and
 * the Holiday List): the board of each machine (?from= a local day, ?days= 1–14, ?plantId=), and the plant's holidays.
 * Read with jobcardgenerate_read, changed with jobcardgenerate_update
 */
@CompatController('machine-planning')
export class CompatMachinePlanningController {
  constructor(private readonly db: DbService, private readonly planning: MachinePlanningService) {}

  @Get()
  @RequirePermission(READ)
  async board(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      // The plants the user reads: the page offers a choice when there is more than one (each plant its own shifts and holidays)
      const plants = await plantsFor(ctx, who, READ);
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : plants.map((p) => p.id);
      return { ...(await this.planning.board(ctx, { plantIds, from: textOf(query.from), days: query.days === undefined ? undefined : Number(query.days) })), plants, plantId: plantIds.length === 1 ? plantIds[0] : null };
    });
    return oldOk('Machine Planning', mongoIds(out));
  }

  /** A holiday: { plantId (none: the user's first plant), day, name } */
  @Post('holidays')
  @HttpCode(201)
  @RequirePermission(PLAN)
  async addHoliday(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const plantId = body?.plantId ? await plantFor(ctx, who, PLAN, body.plantId) : (await plantsFor(ctx, who, PLAN))[0]?.id;
      if (!plantId) throw new DomainError('You may plan at no plant', 403);
      return this.planning.addHoliday(ctx, plantId, { day: textOf(body?.day), name: textOf(body?.name) });
    });
    return oldOk(`${done.day} is a holiday: ${done.name}`, mongoIds(done));
  }

  @Post('holidays/:id/remove')
  @HttpCode(200)
  @RequirePermission(PLAN)
  async removeHoliday(@Auth() who: Principal, @Param('id') id: string) {
    await runAs(this.db, who, async (ctx) => {
      const uuid = await platformId(ctx.tx, holidays, id, 'Holiday not found');
      await plantFor(ctx, who, PLAN, await this.planning.holidayPlant(ctx, uuid));
      return this.planning.removeHoliday(ctx, uuid);
    });
    return oldOk('Holiday removed', null);
  }

  /** A machine's own working hours (none: the plant's shifts) */
  @Get('machines/:id/hours')
  @RequirePermission(READ)
  async hours(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const uuid = await platformId(ctx.tx, machines, id, 'Machine not found');
      await plantFor(ctx, who, READ, await this.planning.machinePlant(ctx, uuid));
      return { hours: await this.planning.hoursOf(ctx, uuid) };
    });
    return oldOk('Working hours', out);
  }

  /** A machine's working hours set, all at once: { hours: [{ startsAt "HH:mm", endsAt "HH:mm" }] } (none: the plant's shifts) */
  @Post('machines/:id/hours')
  @HttpCode(200)
  @RequirePermission(PLAN)
  async setHours(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await platformId(ctx.tx, machines, id, 'Machine not found');
      await plantFor(ctx, who, PLAN, await this.planning.machinePlant(ctx, uuid));
      return this.planning.setHours(ctx, uuid, { hours: Array.isArray(body?.hours) ? body.hours as { startsAt?: unknown; endsAt?: unknown }[] : [] });
    });
    return oldOk(done.hours.length ? `${done.name} works ${done.hours.map((h) => `${h.startsAt}–${h.endsAt}`).join(', ')}` : `${done.name} works the plant's shifts`, mongoIds(done));
  }
}
