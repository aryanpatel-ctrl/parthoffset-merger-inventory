import { Body, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ListFilterQuery } from '../../common/list-filters';
import { EXPORT_PAGING, Paging } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { categories, documents, paperTypes, users } from '../../db/schema';
import { sendListExport } from '../../integration/excel/list-export';
import { sendXlsx } from '../../integration/excel/xlsx';
import { ArtworkService } from '../../modules/artwork/artwork.service';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { STEP_TABS } from '../../modules/process-steps/process-steps.service';
import { EXPORT_SHEET_OF_KIND } from '../../modules/process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../../modules/process-steps/process-steps.service';
import { StepKind, stepRight } from '../../modules/process-steps/domain/process-step-rules';
import { JobCardService } from '../../modules/production/job-card.service';
import { JobSheetService } from '../../modules/production/job-sheet.service';
import { pendingExportRows, PendingReportRow, pendingSheet } from '../../modules/reports/domain/report-exports';
import { PENDING_READ, PENDING_SET_ZERO, PendingQtyService } from '../../modules/reports/pending-qty.service';
import { PROGRESS_READ, ProductProgressService } from '../../modules/reports/product-progress.service';
import { scopeOfAny } from '../../core/authz/data-scope';
import { OrdersService } from '../../modules/sales/orders.service';
import { SobService } from '../../modules/sales/sob.service';
import { CompatController, oldOk } from '../compat-http';
import { platformId, platformIds } from '../compat-ids';
import { ORDER_SORTS, SOB_SORTS, sortAsk } from '../orders/sales/sales-lists';
import { mongoIds, oldPagingOf } from '../compat-shapes';

type Q = Record<string, unknown>;
type Row = Record<string, unknown>;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined);
const commaIds = (v: unknown): string[] => (text(v) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
/** The current page's "-" for an empty field */
const orDash = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : v);

/** A Pending Qty line (a Job Sheet's or a Set to 0's) with the current page's populated fields */
const oldPendingLine = (l: Row, head: Row): Row => ({
  ...l,
  artworkInfo: { artWorkNumber: orDash(head.artworkNumber) },
  client: { clientName: head.clientName }, category: { name: head.categoryName }, paperType: { name: head.paperTypeName }, product: { productName: head.productName },
  productName: head.productName, sobNo: head.sobNo, poNo: head.poNo, reportDate: l.date ?? head.reportDate,
});

/**
 * A Pending Qty row as the current page reads it (backend reports.service.js pendingQtyList): the platform's row
 * (already with the current field names: orderNo, sobNo, poNo, artWorkNo, batchNumber, totalQuantity, producedQuantity,
 * pendingQuantity, pendingQtyTotal / exceedQtyTotal, isOrderGrouped, canClosePendingQty, jobSheetId, batches …) with
 * the objects the page reads its texts from (client.clientName, category.name, paperType.name, artworkInfo)
 */
export const oldPendingRow = (r: Row): Row => ({
  ...r,
  artworkInfo: { artWorkNumber: orDash(r.artworkNumber) },
  artWorkNumber: orDash(r.artworkNumber),
  client: { clientName: r.clientName }, category: { name: r.categoryName }, paperType: { name: r.paperTypeName }, product: { productName: r.productName },
  totalQuantity: r.totalQuantity ?? r.orderQty,
  batches: Array.isArray(r.batches) ? r.batches.map((b) => oldPendingLine(b as Row, r)) : [],
});

/** A process step kind's report download (the current app's /report-<kind>/<kind>) and the date its report filters on */
const STEP_DOWNLOADS: Record<string, { kind: StepKind; sentDates?: boolean }> = {
  foils: { kind: 'foils' }, emboss: { kind: 'emboss' }, 'die-drawing': { kind: 'die_drawing', sentDates: true }, 'printing-plate': { kind: 'printing_plate' }, 'coating-plate': { kind: 'coating_plate' },
};

/** The process approval reports' "active" tab: every status but cancelled (the current app's status 1) */
const LIVE_STEPS = [...STEP_TABS.filter((s) => s !== 'cancelled'), 'draft'].join(',');

/** The download's query: its dates and its tab's status (the report tabs' words: completed, deleted …; all: every one) */
const listQueryOf = (query: Q, sorts?: Record<string, string>): ListFilterQuery => ({
  fromDate: text(query.fromDate), toDate: text(query.toDate), status: text(query.status),
  // As the old team's downloads: the list's search and its column header's sort (the same rows, in the same order, as on screen)
  q: text(query.search) ?? text(query.q),
  sort: sorts ? sortAsk(query as Record<string, unknown>, sorts) : text(query.sort)?.split(',')[0]?.trim() || undefined,
});

/**
 * The report pages' own routes, as the current app's (backend/routes/admin.routes.js), on the platform's reports and
 * the documents' lists, with the platform's rights (the current app's report routes checked none, or a role's name):
 *   GET  /report-pending-qty/pending-qty            the Pending Qty report (any of artWork_read, pendingQty_read,
 *                                                   pendingQtyReportUpdated_read): categoryIds / paperTypeIds (the ids,
 *                                                   comma-separated; the names are not read), fromDate / toDate,
 *                                                   showClosedHistory, search, page, limit
 *   GET  /report-pending-qty/pending-qty-download   its Excel file (PendingQtyReport.xlsx / PendingQtyHistoryReport.xlsx)
 *   POST /report-pending-qty/set-pending-zero       Set to 0 (pendingQty_update for the sheet's plant; the current app:
 *                                                   Super Admin only): the page's jobSheetId, sobNo, batchName, reason
 *   GET  /report-product-progress/list              Product-Wise Progress (productWiseProgress_read; the current app: a
 *                                                   role named like admin): search, stage, client, overdueOnly, all
 *   GET  /report-product-progress/job-card-track    the Job Card track by ?id (a Job Card's, Job Sheet's or order's)
 *   GET  the ten report downloads                   each document list's Excel export with ?fromDate, toDate, status
 *                                                   (the tab), with the list's read right
 */
@CompatController()
export class CompatReportsController {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly pending: PendingQtyService,
    private readonly progress: ProductProgressService,
    private readonly orders: OrdersService,
    private readonly sobs: SobService,
    private readonly artworks: ArtworkService,
    private readonly sheets: JobSheetService,
    private readonly cards: JobCardService,
    private readonly steps: ProcessStepsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The page's query as the platform report's (its legacy category and paper type ids read back) */
  private async pendingQuery(ctx: Ctx, query: Q) {
    const categoryIds = await platformIds(ctx.tx, categories, [...commaIds(query.categoryIds), ...commaIds(query.categoryId)], 'Category not found');
    const paperTypeIds = await platformIds(ctx.tx, paperTypes, [...commaIds(query.paperTypeIds), ...commaIds(query.paperTypeId)], 'Paper type not found');
    return {
      q: text(query.search) ?? text(query.q), fromDate: text(query.fromDate), toDate: text(query.toDate), showClosedHistory: text(query.showClosedHistory),
      categoryIds: categoryIds.join(',') || undefined, paperTypeIds: paperTypeIds.join(',') || undefined,
    };
  }

  @Get('report-pending-qty/pending-qty')
  @RequirePermission(PENDING_READ)
  async pendingQty(@Auth() who: Principal, @Query() query: Q) {
    const page = await readFor(this.db, who, async (ctx) => {
      const q = await this.pendingQuery(ctx, query);
      // The report is worked out whole: asked once, at the screen's limit
      return this.pending.list(ctx, q, scopeOfAny(who, PENDING_READ), oldPagingOf({ page: query.page, limit: query.limit }));
    });
    return { ...oldOk('Pending quantity report fetched successfully', mongoIds((page.data as Row[]).map(oldPendingRow))), pagination: page.pagination };
  }

  @Get('report-pending-qty/pending-qty-download')
  @RequirePermission(PENDING_READ)
  async pendingQtyDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    const history = text(query.showClosedHistory) === 'true';
    const page = await readFor(this.db, who, async (ctx) => this.pending.list(ctx, await this.pendingQuery(ctx, query), scopeOfAny(who, PENDING_READ), EXPORT_PAGING));
    const sheet = pendingSheet(history);
    await sendXlsx(res, sheet.fileName, sheet.columns, pendingExportRows(page.data as unknown as PendingReportRow[], history) as Row[], { sheetName: sheet.sheetName });
  }

  @Post('report-pending-qty/set-pending-zero')
  @RequirePermission(PENDING_SET_ZERO)
  @HttpCode(200)
  async setPendingZero(@Auth() who: Principal, @Body() body: Row) {
    const b = body || {};
    const done = await this.run(who, async (ctx) => {
      const jobSheetId = await platformId(ctx.tx, documents, b.jobSheetId, 'Job sheet not found.');
      const reasonUser = text(b.setToZeroReasonUser) ? await platformId(ctx.tx, users, b.setToZeroReasonUser, 'User not found') : null;
      return this.pending.setToZero(ctx, who, {
        jobSheetId, sobNo: text(b.sobNo), batchName: text(b.batchName) ?? null, setToZeroReason: text(b.setToZeroReason), setToZeroReasonUser: reasonUser,
        setToZeroReasonText: typeof b.setToZeroReasonText === 'string' ? b.setToZeroReasonText : null,
        previousPendingQty: typeof b.previousPendingQty === 'number' ? b.previousPendingQty : null,
      });
    });
    const message = 'Pending quantity successfully set to 0.';
    return oldOk(message, mongoIds({ status: true, message, closure: (done as { closure?: unknown }).closure ?? null }));
  }

  @Get('report-product-progress/list')
  @RequirePermission(PROGRESS_READ)
  async productProgress(@Auth() who: Principal, @Query() query: Q) {
    const report = await this.run(who, (ctx) => this.progress.list(ctx, {
      q: text(query.search) ?? text(query.q), stage: text(query.stage), client: text(query.client), status: text(query.status), overdueOnly: text(query.overdueOnly),
      all: text(query.all), page: text(query.page), limit: text(query.limit),
    }, scopeOfAny(who, [PROGRESS_READ])));
    return { ...oldOk('Product-wise progress fetched successfully', mongoIds(report.data)), summary: report.summary, pagination: report.pagination };
  }

  /** ?id: a Job Card's, a Job Sheet's or an order's id (the current modal's); not found: success false, as the current app */
  @Get('report-product-progress/job-card-track')
  @RequirePermission(PROGRESS_READ)
  async jobCardTrack(@Auth() who: Principal, @Query() query: Q) {
    const track = await this.run(who, async (ctx) => {
      const id = text(query.id);
      const found = id ? await platformId(ctx.tx, documents, id).catch(() => null) : null;
      const doc = found ? await this.docs.get(ctx, found) : null;
      const by = doc?.docType === 'JC' ? { jobCardId: doc.id } : doc?.docType === 'JS' ? { jobSheetId: doc.id } : doc?.docType === 'OR' ? { orderId: doc.id } : null;
      if (!by) return { success: false, message: 'No job sheet found for this product', processes: [], availableJobCards: [] };
      return { success: true, ...(await this.progress.jobCardTrack(ctx, by, scopeOfAny(who, [PROGRESS_READ]))) };
    });
    return oldOk('Job card process track fetched successfully', mongoIds(track));
  }

  // ---------------------------------------------------------------- the report pages' downloads (each list's export)

  private async exportList(res: Response, who: Principal, sheet: Parameters<typeof sendListExport>[1], list: (ctx: Ctx, paging: Paging) => Promise<{ data: object[] }>) {
    const page = await readFor(this.db, who, (ctx) => list(ctx, EXPORT_PAGING));
    await sendListExport(res, sheet, page.data);
  }

  @Get('order-received-download/order-received')
  @RequirePermission('orderreceivedreport_read')
  async orderReceivedDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.exportList(res, who, 'orderReceived', (ctx, p) => this.orders.list(ctx, listQueryOf(query, ORDER_SORTS), scopeOfAny(who, ['orderreceivedreport_read']), p));
  }

  @Get('sales-order-booking-report/sales-order-booking-download')
  @RequirePermission('salesOrderBooking_read')
  async sobDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.exportList(res, who, 'salesOrderBooking', (ctx, p) => this.sobs.list(ctx, listQueryOf(query, SOB_SORTS), scopeOfAny(who, ['salesOrderBooking_read']), p));
  }

  @Get('report-artwork/artwork')
  @RequirePermission('artWork_read')
  async artworkDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.exportList(res, who, 'artWork', (ctx, p) => this.artworks.list(ctx, listQueryOf(query), scopeOfAny(who, ['artWork_read']), p));
  }

  @Get('report-jobsheet/job-sheet')
  @RequirePermission('jobSheetPreparation_read')
  async jobSheetDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.exportList(res, who, 'jobSheet', (ctx, p) => this.sheets.list(ctx, listQueryOf(query), scopeOfAny(who, ['jobSheetPreparation_read']), p));
  }

  @Get('report-jobcard/job-card')
  @RequirePermission('jobcardgenerate_read')
  async jobCardDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.exportList(res, who, 'jobCard', (ctx, p) => this.cards.list(ctx, listQueryOf(query), scopeOfAny(who, ['jobcardgenerate_read']), p));
  }

  /** One kind's process steps, within the plants where its read right is held (the platform's process step export for ?kind=) */
  private stepDownload(res: Response, who: Principal, path: keyof typeof STEP_DOWNLOADS, query: Q) {
    const { kind, sentDates } = STEP_DOWNLOADS[path];
    const base = listQueryOf(query);
    const status = base.status === 'active' ? LIVE_STEPS : base.status;
    const q = sentDates ? { status, sentFrom: base.fromDate, sentTo: base.toDate, q: base.q, sort: base.sort } : { ...base, status };
    return this.exportList(res, who, EXPORT_SHEET_OF_KIND[kind], (ctx, p) => this.steps.list(ctx, { ...q, kinds: [kind], scopes: { [kind]: scopeOfAny(who, [stepRight(kind, 'read')]) } }, p));
  }

  @Get('report-foils/foils')
  @RequirePermission('foils_read')
  async foilsDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.stepDownload(res, who, 'foils', query);
  }

  @Get('report-emboss/emboss')
  @RequirePermission('emboss_read')
  async embossDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.stepDownload(res, who, 'emboss', query);
  }

  @Get('report-die-drawing/die-drawing')
  @RequirePermission('dieDrawing_read')
  async dieDrawingDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.stepDownload(res, who, 'die-drawing', query);
  }

  @Get('report-printing-plate/printing-plate')
  @RequirePermission('printingPlate_read')
  async printingPlateDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.stepDownload(res, who, 'printing-plate', query);
  }

  @Get('report-coating-plate/coating-plate')
  @RequirePermission('coatingPlate_read')
  async coatingPlateDownload(@Auth() who: Principal, @Query() query: Q, @Res() res: Response) {
    await this.stepDownload(res, who, 'coating-plate', query);
  }
}
