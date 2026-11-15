import { Get, Param, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { machines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MachineScreenService } from '../../../modules/manufacturing/machine-screen.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { plantFor, plantsFor, readAs } from '../orders-shared';

const READ = 'jobcardgenerate_read';

/**
 * The Plant Floor and the machine screen (backend/docs/manufacturing-erp-flow.md F13; ERPNext: Plant Floor, the
 * Workstation dashboard): each machine's state, and one machine's card running and queue. Read with jobcardgenerate_read;
 * a card's Start / Pause / Complete are the Operation Card's (jobcardgenerate_update)
 */
@CompatController('machine-screen')
export class CompatMachineScreenController {
  constructor(private readonly db: DbService, private readonly screen: MachineScreenService) {}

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
