import { Controller, Get, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { DashboardService } from './dashboard.service';

/**
 * The main dashboard (the current app's /dashboard/summary: every number and chart in one call), behind the current
 * app's dashboard_read; each figure under its own document's read right. Read-only transaction: it can't write
 */
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly db: DbService, private readonly dashboard: DashboardService) {}

  @Get('summary')
  @RequirePermission('dashboard_read')
  async summary(@Auth() who: Principal, @Query() query: { tz?: string }) {
    return ok('Dashboard summary fetched successfully', await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => this.dashboard.summary(await readOnly(ctx), who, query)));
  }
}
