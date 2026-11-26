import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuditService } from '../../../core/audit/audit.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { pickListPdf } from '../../../integration/pdf/manufacturing-pdfs';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { JobCostService } from '../../../modules/manufacturing/job-cost.service';
import { ProductionJobService } from '../../../modules/manufacturing/production-job.service';
import { ReworkService } from '../../../modules/manufacturing/rework.service';
import { MachinePlanningService } from '../../../modules/manufacturing/machine-planning.service';
import { PRD, ProductionReceiptService } from '../../../modules/manufacturing/production-receipt.service';
import { platformId } from '../../compat-ids';
import { reasons, salesOrderBookings, ordersReceived } from '../../../db/schema';
import { JOB_CARD } from '../../../modules/sales/order-flow-hooks';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { listAsk } from './list-ask';
import { conditionsOn, oldListQuery } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';
import { dateRangeOf } from '../../../common/list-filters';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';

type JobRow = Awaited<ReturnType<ProductionJobService['list']>>['data'][number];

/** The Production Jobs list's columns in its Excel file */
const JOB_SHEET: XlsxColumn<JobRow>[] = [
  { header: 'Job', value: 'number' }, { header: 'Status', value: (r) => String(r.status).replace(/_/g, ' ') }, { header: 'Customers', value: (r) => r.customers.join(', ') },
  { header: 'Products', value: (r) => r.products.join(', ') }, { header: 'Pieces', value: 'pieces' }, { header: 'Produced', value: 'produced' }, { header: 'Press', value: 'press' },
  { header: 'Operation Cards', value: 'steps' }, { header: 'Made on', value: (r) => (r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : '') },
];
import { fileNameOf, headOf, sendPdf } from './manufacturing-prints';

const CARD = 'jobcardgenerate';
/** A job closed short, or a closed one re-opened: its own right (owner 2026-11-22: apart from entering production) */
const CLOSE = 'productionJob_close';
const NOT_FOUND = 'Job Card not found';
type Body = Record<string, unknown> | undefined;
const reasonOf = (b: Body) => (typeof b?.reason === 'string' ? b.reason : null);

/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list and form): a Job Card's
 * life in production. Read with jobcardgenerate_read, moved with jobcardgenerate_update, both at the job's plant
 */
@CompatController('production-jobs')
export class CompatProductionJobsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly jobs: ProductionJobService, private readonly receipts: ProductionReceiptService, private readonly costs: JobCostService, private readonly rework: ReworkService, private readonly planning: MachinePlanningService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService) {}

  /** The list: ?status= one of open, not_started, in_process, stopped, completed, closed (none: all of them), ?q=, ?plantId= (none: every plant the user may see) */
  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      // The Shop Floor's Waiting for QC tab (owner 2026-11-21): ?filter={"$and":[{"waitingQc":{"$eq":true}}]}
      const qc = conditionsOn(oldListQuery(query).filter, 'waitingQc').eq;
      return this.jobs.list(ctx, { plantIds, ...listAsk(query, 'jobStatus'), page, limit, range: dateRangeOf(query), waitingQc: qc === true || qc === 'true' });
    });
    return oldOk('Production jobs', mongoIds(out));
  }

  /** The Manufacturing home board: every job that needs something, by its stage (?plantId= one plant) */
  @Get('board')
  @RequirePermission(`${CARD}_read`)
  async board(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      return this.jobs.board(ctx, plantIds);
    });
    return oldOk('Manufacturing board', mongoIds(out));
  }

  /**
   * Production Receipts, newest first: ?q= (its number or its job's), ?page=, ?limit=; the Job Sheet style list's words too
   * (owner 2026-11-17: ?search=, its tab as ?filter= on receiptStatus, ?sort=)
   */
  @Get('receipts')
  @RequirePermission(`${CARD}_read`)
  async receiptList(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      return this.receipts.list(ctx, { plantIds, ...listAsk(query, 'receiptStatus'), page, limit });
    });
    return oldOk('Production receipts', mongoIds(out));
  }

  /** The list as an Excel file: the same tab, search, dates and sort, every row (ERPNext: the list's Export) */
  @Get('export')
  @RequirePermission(`${CARD}_read`)
  async export(@Auth() who: Principal, @Query() query: Record<string, unknown>, @Res() res: Response) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      return this.jobs.list(ctx, { plantIds, status: textOf(query.status), q: textOf(query.q), sort: textOf(query.sort), range: dateRangeOf(query), all: true });
    });
    await sendXlsx(res, 'ProductionJobs.xlsx', JOB_SHEET, out.data, { sheetName: 'Production jobs' });
  }

  /** How many jobs of each status (the list's tabs), with the same search and plant */
  @Get('counts')
  @RequirePermission(`${CARD}_read`)
  async counts(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      return (await this.jobs.list(ctx, { plantIds, q: textOf(query.q), limit: 1, range: dateRangeOf(query) })).counts;
    });
    const all = Object.values(out).reduce((t, n) => t + n, 0);
    return oldOk('Production job counts', { ...out, all });
  }

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async job(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Production job', mongoIds(await readAs(this.db, who, async (ctx) => this.jobs.job(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** Submit to Production: { reason } when the check warns */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async submit(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.submit(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} submitted to production: ${done.operations.length} Operation Cards made`, mongoIds(done));
  }

  /** Back to open: { reason } */
  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async withdraw(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.withdraw(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} is open again`, mongoIds(done));
  }

  /** Stop: { reason } */
  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async stop(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.stop(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} stopped`, mongoIds(done));
  }

  /** Its cost sheet (F10): planned at its submit against actual so far, per material and step, and the variance */
  @Get(':id/cost')
  @RequirePermission(`${CARD}_read`)
  async cost(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job cost', mongoIds(await readAs(this.db, who, async (ctx) => this.costs.sheet(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** What each product may be received now (Finish) */
  @Get(':id/finish-form')
  @RequirePermission(`${CARD}_read`)
  async finishForm(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Finish form', mongoIds(await readAs(this.db, who, async (ctx) => this.receipts.finishForm(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** Finish: { receiptDate, lines: [{ sobId, orderId, quantity }], final, note } */
  @Post(':id/finish')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async finish(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.receipts.finish(ctx, uuid, {
        receiptDate: textOf(body?.receiptDate) || null, final: body?.final === true, note: textOf(body?.note) || null,
        // Its scrap, weighed (none: the steps' waste by weight)
        scrapKg: body?.scrapKg === undefined || body?.scrapKg === null || body?.scrapKg === '' ? null : Number(body.scrapKg),
        lines: await Promise.all(lines.map(async (l) => ({
          sobId: await platformId(ctx.tx, salesOrderBookings, l.sobId, 'SOB not found'), orderId: textOf(l.orderId) ? await platformId(ctx.tx, ordersReceived, l.orderId, 'Order not found') : undefined, quantity: Number(l.quantity),
        }))),
      });
    });
    return oldOk(`${done.number}: ${done.cost.pieces} pieces received`, mongoIds(done));
  }

  @Get('receipts/:receiptId')
  @RequirePermission(`${CARD}_read`)
  async receipt(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    return oldOk('Production Receipt', mongoIds(await readAs(this.db, who, async (ctx) => this.receipts.get(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_read`, 'Production Receipt not found')))));
  }

  /** The job's latest receipt cancelled: { reason } */
  @Post('receipts/:receiptId/cancel')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async cancelReceipt(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.receipts.cancel(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_update`, 'Production Receipt not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reopen(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.reopen(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND)));
    return oldOk(`${done.number} opened again`, mongoIds(done));
  }

  /** Return leftovers: { reason, returnTo: stock | quarantine, returnDate } — everything still in its work in process back */
  @Post(':id/return-leftovers')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async returnLeftovers(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.returnLeftovers(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), {
      reason: reasonOf(body), returnTo: body?.returnTo === 'quarantine' ? 'quarantine' : 'stock', returnDate: textOf(body?.returnDate) || null,
    }));
    const lines = done.returned.reduce((t, r) => t + r.lines.length, 0);
    return oldOk(`${done.number}: ${lines} ${lines === 1 ? 'item' : 'items'} back from its work in process (${done.returned.map((r) => r.number).join(', ')})`, mongoIds(done));
  }

  /** Its Pick List: where each of its MRs' open lines is picked from, by bin, and what is short */
  /** The Pick List as a PDF for the store's walk: bin by bin, a line to write what was picked */
  @Get(':id/pick-list/pdf')
  @RequirePermission(`${CARD}_read`)
  async pickListPdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND);
      const p = await this.jobs.pickList(ctx, uuid);
      await this.audit.printed(ctx, { docType: JOB_CARD, docId: uuid, format: 'pdf' });
      return {
        name: fileNameOf(`Pick-List-${p.job.number}`),
        content: await pickListPdf({ ...await headOf(ctx, this.profiles, (await this.docs.get(ctx, uuid)).companyId), jobNumber: p.job.number ?? '', today: String(p.today), walk: p.walk, short: p.short }),
      };
    });
    sendPdf(res, file.name, file.content);
  }

  @Get(':id/pick-list')
  @RequirePermission(`${CARD}_read`)
  async pickList(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Pick List', mongoIds(await readAs(this.db, who, async (ctx) => this.jobs.pickList(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** What stops Close now, what it will do, and the figures it freezes */
  @Get(':id/close-check')
  @RequirePermission(`${CARD}_read`)
  async closeCheck(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Close check', mongoIds(await readAs(this.db, who, async (ctx) => this.jobs.closeCheck(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** Close: { reason } */
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.close(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, CLOSE, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(done.stillHolding.length ? `${done.number} closed. Still holding: ${done.stillHolding.join('; ')}` : `${done.number} closed`, mongoIds(done));
  }

  /** A closed job re-opened: { reason } */
  @Post(':id/reopen-closed')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async reopenClosed(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.reopenClosed(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, CLOSE, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} re-opened: ${done.status.replace(/_/g, ' ')}`, mongoIds(done));
  }

  /** A product of the job stopped (F11): { reason } */
  @Post(':id/products/:sobId/stop')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async stopProduct(@Auth() who: Principal, @Param('id') id: string, @Param('sobId') sobId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      await this.rework.stopProduct(ctx, uuid, await platformId(ctx.tx, salesOrderBookings, sobId, 'SOB not found'), { reason: reasonOf(body) });
      return this.jobs.job(ctx, uuid);
    });
    return oldOk(`${done.number}: product stopped`, mongoIds(done));
  }

  /** A stopped product resumed: { reason } */
  @Post(':id/products/:sobId/resume')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async resumeProduct(@Auth() who: Principal, @Param('id') id: string, @Param('sobId') sobId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      await this.rework.resumeProduct(ctx, uuid, await platformId(ctx.tx, salesOrderBookings, sobId, 'SOB not found'), { reason: reasonOf(body) });
      return this.jobs.job(ctx, uuid);
    });
    return oldOk(`${done.number}: product resumed`, mongoIds(done));
  }

  /** The reprint form: the reprint reasons */
  @Get(':id/reprint-form')
  @RequirePermission(`${CARD}_read`)
  async reprintForm(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Reprint form', mongoIds(await readAs(this.db, who, async (ctx) => {
      await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND);
      return { reasons: await this.rework.reprintReasons(ctx) };
    })));
  }

  /** A reprint (F11): { sheets, reasonId, note? } — its supplementary MR, its steps opened again */
  @Post(':id/reprint')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reprint(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      const reasonId = textOf(body?.reasonId) ? await platformId(ctx.tx, reasons, body?.reasonId, 'Reason not found') : null;
      const r = await this.rework.reprint(ctx, uuid, { sheets: Number(body?.sheets), reasonId, note: textOf(body?.note) || null });
      return { ...(await this.jobs.job(ctx, uuid)), reprint: r };
    });
    return oldOk(`${done.number}: reprint of ${done.reprint.paper} paper sheets asked on ${done.reprint.mrNumber}${done.reprint.reopened ? `; ${done.reprint.reopened} finished steps open again` : ''}`, mongoIds(done));
  }

  /** Its steps booked on their machines (F12): { from? } (a local date and time; none: now) */
  @Post(':id/plan')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async plan(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      const r = await this.planning.planJob(ctx, uuid, { from: textOf(body?.from) || null });
      return { ...(await this.jobs.job(ctx, uuid)), plan: r };
    });
    const { booked, skipped } = done.plan;
    return oldOk(`${done.number}: ${booked.length} ${booked.length === 1 ? 'step' : 'steps'} booked${skipped.length ? `; not booked: ${skipped.map((s) => `${s.number}, ${s.why}`).join('; ')}` : ''}`, mongoIds(done));
  }
}
