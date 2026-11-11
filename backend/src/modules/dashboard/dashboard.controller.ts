import { Controller, Get, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { DashboardService } from './dashboard.service';

/**
 * The main dashboard (the current app's /dashboard/summary: every number and chart in one call; and its older
 * summary-counts, chart-stats and process-approval-stats, which its dashboard page reads), behind the current app's
 * dashboard_read; each figure under its own document's read right. Read-only transactions: they can't write
 */
@Controller('admin/dashboard')
export class DashboardController {
  constructor(private readonly db: DbService, private readonly dashboard: DashboardService) {}

  private read<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));
  }

  @Get('summary')
  @RequirePermission('dashboard_read')
  async summary(@Auth() who: Principal, @Query() query: { tz?: string }) {
    return ok('Dashboard summary fetched successfully', await this.read(who, (ctx) => this.dashboard.summary(ctx, who, query)));
  }

  /** The home page: what needs attention, a card per kind of waiting work, each under its own read right */
  @Get('home')
  @RequirePermission('dashboard_read')
  async home(@Auth() who: Principal, @Query() query: { tz?: string }) {
    return ok('Home', await this.read(who, (ctx) => this.dashboard.home(ctx, who, query)));
  }

  /** The current app's pipeline cards (its dashboard page reads these three) */
  @Get('summary-counts')
  @RequirePermission('dashboard_read')
  async summaryCounts(@Auth() who: Principal) {
    return ok('Summary counts fetched successfully', await this.read(who, (ctx) => this.dashboard.summaryCounts(ctx, who)));
  }

  @Get('chart-stats')
  @RequirePermission('dashboard_read')
  async chartStats(@Auth() who: Principal) {
    return ok('Chart stats fetched successfully', await this.read(who, (ctx) => this.dashboard.chartStats(ctx, who)));
  }

  @Get('process-approval-stats')
  @RequirePermission('dashboard_read')
  async processApprovalStats(@Auth() who: Principal) {
    return ok('Process approval stats fetched successfully', await this.read(who, (ctx) => this.dashboard.processApprovalStats(ctx, who)));
  }
}
