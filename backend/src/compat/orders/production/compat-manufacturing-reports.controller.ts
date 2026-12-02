import { Get, Param, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { DbService } from '../../../db/db.service';
import { machines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ManufacturingReportsService } from '../../../modules/manufacturing/manufacturing-reports.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { plantFor, plantsFor, readAs, textOf } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const REPORTS = ['jobs', 'operations', 'waste', 'material', 'wip', 'itc04', 'loss', 'qc', 'poorQuality', 'production', 'cards'] as const;

/**
 * Manufacturing reports (backend/docs/manufacturing-erp-flow.md F10; ERPNext: Work Order Summary, Job Card Summary,
 * Process Loss, BOM Variance, WIP): GET /manufacturing-reports/:report ?from=&to= (local dates), ?status=, ?machineId=,
 * ?plantId= (none: every plant the user may see). Read with jobcardgenerate_read
 */
@CompatController('manufacturing-reports')
export class CompatManufacturingReportsController {
  constructor(private readonly db: DbService, private readonly reports: ManufacturingReportsService) {}

  @Get(':report')
  @RequirePermission(READ)
  async report(@Auth() who: Principal, @Param('report') report: string, @Query() query: Record<string, unknown>) {
    if (!(REPORTS as readonly string[]).includes(report)) throw new DomainError(`No report "${report}" (one of: ${REPORTS.join(', ')})`, 404);
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return this.reports[report as (typeof REPORTS)[number]](ctx, { plantIds, from: textOf(query.from), to: textOf(query.to), status: textOf(query.status), machineId });
    });
    return oldOk('Manufacturing report', mongoIds(out));
  }
}
