import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendXlsx } from '../../integration/excel/xlsx';
import { localToday } from '../../common/local-dates';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { stageOfInput } from './domain/progress-rules';
import { LEDGER_CHECK_SHEET, pendingExportRows, PendingReportRow, pendingSheet, progressSheet, ReportSheet, STOCK_AGING_SHEET, stockBalanceSheet } from './domain/report-exports';
import { PENDING_READ, PENDING_SET_ZERO, PendingQtyQuery, PendingQtyService, SetToZeroInput } from './pending-qty.service';
import { PROGRESS_READ, ProductProgressService, ProgressQuery } from './product-progress.service';
import { scopeOfAny } from '../../core/authz/data-scope';
import { INVENTORY_REPORT_READ, LEDGER_CHECK_READ, StockReportQuery, StockReportsService } from './stock-reports.service';
import { BATCH_TRACE_READ, BatchTraceService } from './batch-trace.service';

const send = (res: Response, sheet: ReportSheet, rows: object[]) => sendXlsx(res, sheet.fileName, sheet.columns, rows as Record<string, unknown>[], { sheetName: sheet.sheetName });

/**
 * Reports. The current app's paths, for the compatibility layer:
 *   /admin/report-pending-qty/pending-qty            → GET  /admin/reports/pending-qty
 *   /admin/report-pending-qty/pending-qty-download   → GET  /admin/reports/pending-qty/export (its download)
 *   /admin/report-pending-qty/set-pending-zero       → POST /admin/reports/pending-qty/set-pending-zero
 *   /admin/report-product-progress/list              → GET  /admin/reports/product-progress (detail: /:orderId)
 *   (its page's CSV export of ?all=true)             → GET  /admin/reports/product-progress/export
 *   /admin/report-product-progress/job-card-track    → GET  /admin/reports/product-progress/job-card-track
 *   /admin/inventory/reports/stock-aging             → GET  /admin/reports/stock-aging (download: /export)
 *   /admin/inventory/reports/stock-summary           → GET  /admin/reports/stock-balance (download: /export)
 *   /admin/inventory/stock/reconcile                 → GET  /admin/reports/ledger-check (download: /export)
 *   (new: batch trace)                               → GET  /admin/reports/batch-trace (search: /search, a job: /job/:id)
 * Every route needs its right (the current app's report downloads had none); what a report shows is limited to the
 * companies and plants where the user holds it. Each report's download (GET <report>/export) is its rows for the same
 * query, every one (no page), with the same right, in an Excel file: the current download's columns and file name
 * where it had one (domain/report-exports.ts), statuses in the current app's words (common/display-words.ts).
 * The document lists' downloads are each list's own export (GET <list>/export, domain/export-columns.ts).
 */
@Controller('admin/reports')
export class ReportsController {
  constructor(
    private readonly db: DbService,
    private readonly pending: PendingQtyService,
    private readonly progress: ProductProgressService,
    private readonly stock: StockReportsService,
    private readonly settings: SettingsService,
    private readonly batchTrace: BatchTraceService,
  ) {}

  /** A download's work, in a read-only transaction (it only reads, as the lists' exports) */
  private read<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return readFor(this.db, who, work);
  }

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

  /**
   * The download (the current app's PendingQtyReport.xlsx, or PendingQtyHistoryReport.xlsx with showClosedHistory=true):
   * the report's orders for the same query, every one: an order with one entry as one row, with more its row and then
   * each entry's
   */
  @Get('pending-qty/export')
  @RequirePermission(PENDING_READ)
  async pendingQtyExport(@Auth() who: Principal, @Query() query: PendingQtyQuery, @Res() res: Response) {
    const history = query?.showClosedHistory === 'true';
    const page = await this.read(who, (ctx) => this.pending.list(ctx, query || {}, scopeOfAny(who, PENDING_READ), EXPORT_PAGING));
    await send(res, pendingSheet(history), pendingExportRows(page.data as unknown as PendingReportRow[], history));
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

  /**
   * The download (the current page's export, Product_Wise_Progress_Report_<day>, as Excel): every order of the same
   * query (stage, client, status, overdueOnly, dates, plant, search), the stage's number columns as the page shows them
   */
  @Get('product-progress/export')
  @RequirePermission(PROGRESS_READ)
  async productProgressExport(@Auth() who: Principal, @Query() query: ProgressQuery, @Res() res: Response) {
    const { page, timeZone } = await this.read(who, async (ctx) => ({
      page: await this.progress.list(ctx, { ...(query || {}), all: 'true' }, scopeOfAny(who, [PROGRESS_READ])),
      timeZone: (await this.settings.get<string>(ctx, 'masters.time_zone')).value,
    }));
    const stage = query?.stage && !/^all( stages)?$/i.test(query.stage.trim()) ? stageOfInput(query.stage) : null;
    // The file is named by the day it is made, the tenant's local day (setting masters.time_zone)
    await send(res, progressSheet(stage, localToday(timeZone)), page.data);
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

  /** ?q: batches and jobs it names (our batch, the supplier's batch on a GRN, a GRN number, a Job Card number) */
  @Get('batch-trace/search')
  @RequirePermission(BATCH_TRACE_READ)
  async batchTraceSearch(@Auth() who: Principal, @Query('q') q: string) {
    return ok('Batches and jobs found', await this.read(who, (ctx) => this.batchTrace.search(ctx, scopeOfAny(who, [BATCH_TRACE_READ]), q)));
  }

  /** Backward from a job: the batches its MRs were issued and where each came from */
  @Get('batch-trace/job/:id')
  @RequirePermission(BATCH_TRACE_READ)
  async batchTraceJob(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Materials of the job', await this.read(who, (ctx) => this.batchTrace.job(ctx, scopeOfAny(who, [BATCH_TRACE_READ]), id)));
  }

  /** ?itemId, batch: the batch traced both ways */
  @Get('batch-trace')
  @RequirePermission(BATCH_TRACE_READ)
  async batchTraceOf(@Auth() who: Principal, @Query('itemId', ParseUUIDPipe) itemId: string, @Query('batch') batch: string) {
    return ok('Batch trace', await this.read(who, (ctx) => this.batchTrace.trace(ctx, scopeOfAny(who, [BATCH_TRACE_READ]), itemId, batch)));
  }

  /** ?asOf, itemType, itemId, location / storageLocationId, plantId, stockType, bucket, page, limit */
  @Get('stock-aging')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockAging(@Auth() who: Principal, @Query() query: StockReportQuery) {
    return ok('Stock aging report generated', await this.run(who, (ctx) => this.stock.aging(ctx, query, scopeOfAny(who, [INVENTORY_REPORT_READ]))));
  }

  /** The download (StockAgingReport.xlsx): every lot of the same query, the screen's columns */
  @Get('stock-aging/export')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockAgingExport(@Auth() who: Principal, @Query() query: StockReportQuery, @Res() res: Response) {
    const report = await this.read(who, (ctx) => this.stock.aging(ctx, query || {}, scopeOfAny(who, [INVENTORY_REPORT_READ]), EXPORT_PAGING));
    await send(res, STOCK_AGING_SHEET, report.data);
  }

  /** ?groupBy (itemType, location, item, lot), asOf, itemType, itemId, location / storageLocationId, plantId, stockType */
  @Get('stock-balance')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockBalance(@Auth() who: Principal, @Query() query: StockReportQuery) {
    return ok('Stock summary report generated', await this.run(who, (ctx) => this.stock.balance(ctx, query, scopeOfAny(who, [INVENTORY_REPORT_READ]))));
  }

  /** The download (StockBalanceReport.xlsx): the same query's groups, the columns of its grouping */
  @Get('stock-balance/export')
  @RequirePermission(INVENTORY_REPORT_READ)
  async stockBalanceExport(@Auth() who: Principal, @Query() query: StockReportQuery, @Res() res: Response) {
    const report = await this.read(who, (ctx) => this.stock.balance(ctx, query || {}, scopeOfAny(who, [INVENTORY_REPORT_READ])));
    await send(res, stockBalanceSheet(report.summary.groupBy), report.data);
  }

  /** The download (LedgerCheckReport.xlsx): every stock row that differs from the stock ledger (none, when all match) */
  @Get('ledger-check/export')
  @RequirePermission(LEDGER_CHECK_READ)
  async ledgerCheckExport(@Auth() who: Principal, @Res() res: Response) {
    const result = await this.read(who, (ctx) => this.stock.ledgerCheck(ctx, scopeOfAny(who, [LEDGER_CHECK_READ])));
    await send(res, LEDGER_CHECK_SHEET, result.mismatches);
  }

  @Get('ledger-check')
  @RequirePermission(LEDGER_CHECK_READ)
  async ledgerCheck(@Auth() who: Principal) {
    const result = await this.run(who, (ctx) => this.stock.ledgerCheck(ctx, scopeOfAny(who, [LEDGER_CHECK_READ])));
    return ok(result.mismatches.length ? `${result.mismatches.length} of ${result.stockRows} stock rows differ from the stock ledger` : `All ${result.stockRows} stock rows match the stock ledger`, result);
  }
}
