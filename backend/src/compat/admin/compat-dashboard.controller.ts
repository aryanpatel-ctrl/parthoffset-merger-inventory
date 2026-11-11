import { Get, Query } from '@nestjs/common';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { DashboardService } from '../../modules/dashboard/dashboard.service';
import { CompatController, oldOk } from '../compat-http';
import { mongoIds } from '../compat-shapes';

/**
 * The main dashboard's three calls, as the current app's /admin/dashboard routes (main:backend/modules/dashboard), on the
 * platform's DashboardService (already in the current app's shapes: pendingItems / totalItems; categoryData,
 * orderModeStats, artworkStats, topClients; the process steps' labels, complete, pending, draft), with its right
 * dashboard_read (the current app checked none). A figure the caller has no read right for is null (the screens show
 * it blank, or fall back to their own counts); the current app's made-up figures (6 completed orders, sample order
 * modes) are not given. Read-only transactions.
 */
@CompatController('dashboard')
export class CompatDashboardController {
  constructor(private readonly db: DbService, private readonly dashboard: DashboardService) {}

  private read<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));
  }

  /** The home page's cards: what needs attention (DashboardService.home) */
  @Get('home')
  @RequirePermission('dashboard_read')
  async home(@Auth() who: Principal, @Query() query: { tz?: string }) {
    return oldOk('Home', await this.read(who, (ctx) => this.dashboard.home(ctx, who, query)));
  }

  @Get('summary-counts')
  @RequirePermission('dashboard_read')
  async summaryCounts(@Auth() who: Principal) {
    return oldOk('Summary counts fetched successfully', mongoIds(await this.read(who, (ctx) => this.dashboard.summaryCounts(ctx, who))));
  }

  @Get('chart-stats')
  @RequirePermission('dashboard_read')
  async chartStats(@Auth() who: Principal) {
    return oldOk('Chart stats fetched successfully', mongoIds(await this.read(who, (ctx) => this.dashboard.chartStats(ctx, who))));
  }

  @Get('process-approval-stats')
  @RequirePermission('dashboard_read')
  async processApprovalStats(@Auth() who: Principal) {
    return oldOk('Process approval stats fetched successfully', mongoIds(await this.read(who, (ctx) => this.dashboard.processApprovalStats(ctx, who))));
  }
}
