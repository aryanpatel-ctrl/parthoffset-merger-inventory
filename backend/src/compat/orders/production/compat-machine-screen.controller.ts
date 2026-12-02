import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { machines, operationCards } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MachineScreenService } from '../../../modules/manufacturing/machine-screen.service';
import { ProductionPriorityService } from '../../../modules/manufacturing/production-priority.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { plantFor, plantsFor, readAs, runAs } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const UPDATE = 'jobcardgenerate_update';
type Body = Record<string, unknown>;

/**
 * The Plant Floor and the machine screen (backend/docs/manufacturing-erp-flow.md F13; ERPNext: Plant Floor, the
 * Workstation dashboard): each machine's state, and one machine's card running and queue. Read with jobcardgenerate_read;
 * a card's Start / Pause / Complete are the Operation Card's (jobcardgenerate_update)
 */
@CompatController('machine-screen')
export class CompatMachineScreenController {
  constructor(private readonly db: DbService, private readonly screen: MachineScreenService, private readonly priorities: ProductionPriorityService) {}

  /** A machine's queue in the planner's order (the Plant Floor's drag, owner 2026-12-02): { order: [card ids], moved, reason } */
  @Post(':machineId/queue')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async queue(@Auth() who: Principal, @Param('machineId') machineId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, machines, machineId, 'Machine not found');
      await plantFor(ctx, who, UPDATE, await this.screen.plantOfMachine(ctx, id));
      const order: string[] = [];
      for (const o of Array.isArray(body?.order) ? body.order : []) order.push(await platformId(ctx.tx, operationCards, String(o), 'Operation Card not found'));
      const moved = await platformId(ctx.tx, operationCards, String(body?.moved ?? ''), 'Operation Card not found');
      return this.priorities.reorderQueue(ctx, id, { order, moved, reason: body?.reason });
    });
    return oldOk('Queue saved', mongoIds(out));
  }

  /** A card not started moved to another machine that does its process: { machineId, before (a card id), reason } */
  @Post('cards/:opcId/move')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async move(@Auth() who: Principal, @Param('opcId') opcId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, operationCards, opcId, 'Operation Card not found');
      const machineId = await platformId(ctx.tx, machines, String(body?.machineId ?? ''), 'Machine not found');
      await plantFor(ctx, who, UPDATE, await this.screen.plantOfMachine(ctx, machineId));
      const before = body?.before ? await platformId(ctx.tx, operationCards, String(body.before), 'Operation Card not found') : null;
      return this.priorities.moveToMachine(ctx, id, { machineId, before, reason: body?.reason });
    });
    return oldOk(`Moved to ${out.machineName}`, mongoIds(out));
  }

  /** The Plant Floor: ?plantId= (none: every plant the user may see) */
  @Get('floor')
  @RequirePermission(READ)
  async floor(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      return this.screen.floor(ctx, plantIds);
    });
    return oldOk('Plant Floor', mongoIds(out));
  }

  @Get(':machineId')
  @RequirePermission(READ)
  async machine(@Auth() who: Principal, @Param('machineId') machineId: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, machines, machineId, 'Machine not found');
      await plantFor(ctx, who, READ, await this.screen.plantOfMachine(ctx, id));
      return this.screen.machine(ctx, id);
    });
    return oldOk('Machine', mongoIds(out));
  }
}
