import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { PENDING_READ, PENDING_SET_ZERO, PendingQtyQuery, PendingQtyService, SetToZeroInput } from './pending-qty.service';
import { PROGRESS_READ, ProductProgressService, ProgressQuery } from './product-progress.service';
import { scopeOfAny } from './report-scope';
import { INVENTORY_REPORT_READ, LEDGER_CHECK_READ, StockReportQuery, StockReportsService } from './stock-reports.service';

/**
 * Reports. The current app's paths, for the compatibility layer:
 *   /admin/report-pending-qty/pending-qty            → GET  /admin/reports/pending-qty
 *   /admin/report-pending-qty/set-pending-zero       → POST /admin/reports/pending-qty/set-pending-zero
 *   /admin/report-product-progress/list              → GET  /admin/reports/product-progress (detail: /:orderId)
 *   /admin/report-product-progress/job-card-track    → GET  /admin/reports/product-progress/job-card-track
 *   /admin/inventory/reports/stock-aging             → GET  /admin/reports/stock-aging
 *   /admin/inventory/reports/stock-summary           → GET  /admin/reports/stock-balance
 *   /admin/inventory/stock/reconcile                 → GET  /admin/reports/ledger-check
 * Every route needs its right (the current app's report downloads had none); what a report shows is limited to the
 * companies and plants where the user holds it.
 * The document lists' downloads are each list's own export (GET <list>/export, domain/export-columns.ts).
 * TODO(export): these reports' own downloads (Pending Qty: domain/pending-rules.ts PENDING_COLUMNS / HISTORY_COLUMNS).
 */
@Controller('admin/reports')
export class ReportsController {
  constructor(
    private readonly db: DbService,
    private readonly pending: PendingQtyService,
    private readonly progress: ProductProgressService,
    private readonly stock: StockReportsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** ?q, fromDate / toDate (order date), categoryId(s), paperTypeId(s), clientId, plantId, showClosedHistory=true, page, limit */
  @Get('pending-qty')
  @RequirePermission(PENDING_READ)
  async pendingQty(@Auth() who: Principal, @Query() query: PendingQtyQuery) {
    const page = await this.run(who, (ctx) => this.pending.list(ctx, query, scopeOfAny(who, PENDING_READ)));
    return { ...ok('Pending quantity report fetched successfully', page.data), pagination: page.pagination };
  }

  /** Set to 0 on the order's latest Job Sheet (the current app: Super Admin only; here the pendingQty_update right for the sheet's plant) */
  @Post('pending-qty/set-pending-zero')
  @RequirePermission(PENDING_SET_ZERO)
  async setPendingZero(@Auth() who: Principal, @Body() body: SetToZeroInput) {
    return ok('Pending quantity successfully set to 0.', await this.run(who, (ctx) => this.pending.setToZero(ctx, who, body || {})));
  }

  /** ?q, stage, client (name) or clientId, status, overdueOnly=true, fromDate / toDate (order date), plantId, all=true, page, limit */
  @Get('product-progress')
  @RequirePermission(PROGRESS_READ)
  async productProgress(@Auth() who: Principal, @Query() query: ProgressQuery) {
    const page = await this.run(who, (ctx) => this.progress.list(ctx, query, scopeOfAny(who, [PROGRESS_READ])));
    return { ...ok('Product-wise progress fetched successfully', page.data), summary: page.summary, pagination: page.pagination };
  }

  /** ?jobCardId, or jobSheetId, or orderId (its latest live Job Card) */
  @Get('product-progress/job-card-track')
  @RequirePermission(PROGRESS_READ)
  async jobCardTrack(@Auth() who: Principal, @Query() query: { jobCardId?: string; jobSheetId?: string; orderId?: string }) {
    return ok('Job card process track fetched successfully', await this.run(who, (ctx) => this.progress.jobCardTrack(ctx, query, scopeOfAny(who, [PROGRESS_READ]))));
  }

  @Get('product-progress/:orderId')
  @RequirePermission(PROGRESS_READ)
  async productDetail(@Auth() who: Principal, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return ok('Product progress', await this.run(who, (ctx) => this.progress.detail(ctx, orderId, scopeOfAny(who, [PROGRESS_READ]))));
  }

  /** ?asOf, itemType, itemId, location / storageLocationId, plantId, stockType, bucket, page, limit */
  @Get('stock-aging')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockAging(@Auth() who: Principal, @Query() query: StockReportQuery) {
    return ok('Stock aging report generated', await this.run(who, (ctx) => this.stock.aging(ctx, query, scopeOfAny(who, [INVENTORY_REPORT_READ]))));
  }

  /** ?groupBy (itemType, location, item, lot), asOf, itemType, itemId, location / storageLocationId, plantId, stockType */
  @Get('stock-balance')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockBalance(@Auth() who: Principal, @Query() query: StockReportQuery) {
    return ok('Stock summary report generated', await this.run(who, (ctx) => this.stock.balance(ctx, query, scopeOfAny(who, [INVENTORY_REPORT_READ]))));
  }

  @Get('ledger-check')
  @RequirePermission(LEDGER_CHECK_READ)
  async ledgerCheck(@Auth() who: Principal) {
    const result = await this.run(who, (ctx) => this.stock.ledgerCheck(ctx, scopeOfAny(who, [LEDGER_CHECK_READ])));
    return ok(result.mismatches.length ? `${result.mismatches.length} of ${result.stockRows} stock rows differ from the stock ledger` : `All ${result.stockRows} stock rows match the stock ledger`, result);
  }
}
