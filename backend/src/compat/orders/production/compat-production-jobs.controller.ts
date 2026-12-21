import { Body, Put, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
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
import { JobReconciliationService } from '../../../modules/manufacturing/job-reconciliation.service';
import { MachinePlanningService } from '../../../modules/manufacturing/machine-planning.service';
import { ProductionPriorityService } from '../../../modules/manufacturing/production-priority.service';
import { PRIORITY_LABEL, priorityOf } from '../../../modules/manufacturing/domain/queue-order';
import { PRD, ProductionReceiptService } from '../../../modules/manufacturing/production-receipt.service';
import { platformId } from '../../compat-ids';
import { documents, jobCards, mrLines, productionReceipts, reasons, salesOrderBookings, ordersReceived } from '../../../db/schema';
import { eq } from 'drizzle-orm';
import type { Ctx } from '../../../db/db.service';
import { assertFresh, versionOf } from '../../compat-version';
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
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly jobs: ProductionJobService, private readonly receipts: ProductionReceiptService, private readonly costs: JobCostService, private readonly rework: ReworkService, private readonly planning: MachinePlanningService, private readonly profiles: CompanyProfileService, private readonly audit: AuditService, private readonly priorities: ProductionPriorityService, private readonly balances: JobReconciliationService) {}

  /**
   * A job (or a receipt) changed from its page: checked against the version the page loaded (`__v`, its registry row's
   * updated_at: ERPNext comparison 2026-12-01, the edit-conflict check on manufacturing documents), so an action on a
   * copy someone else changed since is refused with the Reload message, and marked changed (a plan, a reprint or a
   * product stopped changes the job without a new status)
   */
  private async fresh(ctx: Ctx, who: Principal, id: string, body: Body, type = JOB_CARD, right = `${CARD}_update`) {
    const uuid = await ownedDoc(this.docs, ctx, who, id, type, right, type === PRD ? 'Production Receipt not found' : NOT_FOUND);
    // The job's own row first, as its services lock it (then its registry row), so two actions never deadlock
    const cardId = type === PRD ? (await ctx.tx.select({ cardId: productionReceipts.cardId }).from(productionReceipts).where(eq(productionReceipts.id, uuid)).limit(1))[0]?.cardId : uuid;
    if (cardId) await ctx.tx.select({ id: jobCards.id }).from(jobCards).where(eq(jobCards.id, cardId)).for('update');
    await assertFresh(ctx, 'documents', uuid, body, type === PRD ? 'This Production Receipt' : 'This job');
    await this.docs.touch(ctx, uuid);
    return uuid;
  }

  /** The version a page sends back with its next action (`__v`) */
  private async versioned<T extends object>(ctx: Ctx, uuid: string, doc: T) {
    const [row] = await ctx.tx.select({ updatedAt: documents.updatedAt }).from(documents).where(eq(documents.id, uuid)).limit(1);
    return { ...doc, __v: versionOf(row?.updatedAt) };
  }

  /** The list: ?status= one of open, not_started, in_process, stopped, completed, closed (none: all of them), ?q=, ?plantId= (none: every plant the user may see) */
  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      // The Shop Floor's Waiting for QC tab (owner 2026-11-21): ?filter={"$and":[{"waitingQc":{"$eq":true}}]}
      const qc = conditionsOn(oldListQuery(query).filter, 'waitingQc').eq;
      // Production Receipts' To Receive tab (owner 2026-12-02): ?filter={"$and":[{"readyToReceive":{"$eq":true}}]}
      const ready = conditionsOn(oldListQuery(query).filter, 'readyToReceive').eq;
      return this.jobs.list(ctx, { plantIds, ...listAsk(query, 'jobStatus'), page, limit, range: dateRangeOf(query), waitingQc: qc === true || qc === 'true', readyToReceive: ready === true || ready === 'true' });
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
      return this.jobs.list(ctx, { plantIds, ...listAsk(query, 'jobStatus'), range: dateRangeOf(query), all: true });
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
    return oldOk('Production job', mongoIds(await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND);
      return this.versioned(ctx, uuid, await this.jobs.job(ctx, uuid));
    })));
  }

  /** Submit to Production: { reason } when the check warns */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async submit(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.submit(ctx, await this.fresh(ctx, who, id, body), { reason: reasonOf(body) }));
    // What was booked on the machines and what was not, with why (bug 1: the steps not booked were not told)
    const plan = done.plan;
    const booking = plan ? `; ${plan.booked.length} booked on machines${plan.skipped.length ? `; not booked: ${plan.skipped.map((s) => `${s.number}, ${s.why}`).join('; ')}` : ''}` : '';
    return oldOk(`${done.number} submitted to production: ${done.operations.length} Operation Cards made${booking}`, mongoIds(done));
  }

  /** Back to open: { reason } */
  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async withdraw(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.withdraw(ctx, await this.fresh(ctx, who, id, body), { reason: reasonOf(body) }));
    return oldOk(`${done.number} is open again`, mongoIds(done));
  }

  /** Stop: { reason } */
  /**
   * Its priority (owner 2026-12-02): { priority: urgent | high | normal | low, reason, replan (its machines planned again
   * with it first), preview (what would change, nothing moves) }
   */
  @Post(':id/priority')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async priority(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const yes = (v: unknown) => v === true || v === 'true';
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      await ctx.tx.select({ id: jobCards.id }).from(jobCards).where(eq(jobCards.id, uuid)).for('update');
      const res = await this.priorities.setPriority(ctx, uuid, { priority: body?.priority, reason: body?.reason, replan: yes(body?.replan), preview: yes(body?.preview) });
      if (!res.preview) await this.docs.touch(ctx, uuid);
      return res;
    });
    return oldOk(out.preview ? `${out.number}: what would change` : `${out.number} is ${PRIORITY_LABEL[priorityOf(out.to)]} now`, mongoIds(out));
  }

  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async stop(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.stop(ctx, await this.fresh(ctx, who, id, body), { reason: reasonOf(body) }));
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
      const uuid = await this.fresh(ctx, who, id, body);
      const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : [];
      return this.receipts.finish(ctx, uuid, {
        receiptDate: textOf(body?.receiptDate) || null, final: body?.final === true, note: textOf(body?.note) || null,
        // Its scrap, weighed (none: the steps' waste by weight)
        scrapKg: body?.scrapKg === undefined || body?.scrapKg === null || body?.scrapKg === '' ? null : Number(body.scrapKg),
        lines: await Promise.all(lines.map(async (l) => ({
          sobId: await platformId(ctx.tx, salesOrderBookings, l.sobId, 'SOB not found'), orderId: textOf(l.orderId) ? await platformId(ctx.tx, ordersReceived, l.orderId, 'Order not found') : undefined, quantity: Number(l.quantity),
        }))),
      }, { once: true });
    });
    return oldOk(`${done.number}: ${done.cost.pieces} pieces received`, mongoIds(done));
  }

  /** A draft's body: { receiptDate, lines: [{ sobId, orderId, quantity }], final, scrapKg, note } in the platform's ids (only what is sent) */
  private async draftBody(ctx: Ctx, body: Body) {
    const lines = Array.isArray(body?.lines) ? body?.lines as Record<string, unknown>[] : null;
    return {
      ...(body?.receiptDate !== undefined ? { receiptDate: textOf(body?.receiptDate) || null } : {}),
      ...(body?.final !== undefined ? { final: body?.final === true } : {}),
      ...(body?.note !== undefined ? { note: textOf(body?.note) || null } : {}),
      ...(body?.scrapKg !== undefined ? { scrapKg: body?.scrapKg === null || body?.scrapKg === '' ? null : Number(body.scrapKg) } : {}),
      ...(lines ? { lines: await Promise.all(lines.map(async (l) => ({
        sobId: await platformId(ctx.tx, salesOrderBookings, l.sobId, 'SOB not found'), orderId: textOf(l.orderId) ? await platformId(ctx.tx, ordersReceived, l.orderId, 'Order not found') : undefined, quantity: Number(l.quantity),
      }))) } : {}),
    };
  }

  /** Whether its Send to Production Receipt shows: every process complete; its open draft receipt */
  @Get(':id/receipt-state')
  @RequirePermission(`${CARD}_read`)
  async receiptState(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Receipt state', mongoIds(await readAs(this.db, who, async (ctx) => this.receipts.receiptState(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** A draft receipt of the job (owner 2026-12-02; ERPNext: Finish makes a draft Manufacture entry): nothing moves until its Submit */
  @Post(':id/receipt-draft')
  @HttpCode(201)
  @RequirePermission(`${CARD}_update`)
  async receiptDraft(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const made = await runAs(this.db, who, async (ctx) => this.receipts.draft(ctx, await this.fresh(ctx, who, id, body), await this.draftBody(ctx, body)));
    return oldOk(`${made.number}: a draft Production Receipt`, mongoIds(made));
  }

  @Get('receipts/:receiptId')
  @RequirePermission(`${CARD}_read`)
  async receipt(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    return oldOk('Production Receipt', mongoIds(await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_read`, 'Production Receipt not found');
      return this.versioned(ctx, uuid, await this.receipts.isDraft(ctx, uuid) ? await this.receipts.draftView(ctx, uuid) : await this.receipts.get(ctx, uuid));
    })));
  }

  /** A draft changed */
  @Put('receipts/:receiptId')
  @RequirePermission(`${CARD}_update`)
  async updateDraft(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.receipts.updateDraft(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_update`, 'Production Receipt not found'), await this.draftBody(ctx, body)));
    return oldOk(`${done.number} saved`, mongoIds(done));
  }

  /** A draft submitted: the receipt posted under its number */
  @Post('receipts/:receiptId/submit')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async submitDraft(@Auth() who: Principal, @Param('receiptId') receiptId: string) {
    const done = await runAs(this.db, who, async (ctx) => this.receipts.submitDraft(ctx, await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_update`, 'Production Receipt not found')));
    return oldOk(`${done.number}: ${done.cost.pieces} pieces received`, mongoIds(done));
  }

  /** The job's latest receipt cancelled, or a draft: { reason } */
  @Post('receipts/:receiptId/cancel')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async cancelReceipt(@Auth() who: Principal, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, receiptId, PRD, `${CARD}_update`, 'Production Receipt not found');
      if (await this.receipts.isDraft(ctx, uuid)) return this.receipts.cancelDraft(ctx, uuid, textOf(body?.reason));
      return this.receipts.cancel(ctx, await this.fresh(ctx, who, receiptId, body, PRD), textOf(body?.reason));
    });
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reopen(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.reopen(ctx, await this.fresh(ctx, who, id, body)));
    return oldOk(`${done.number} opened again`, mongoIds(done));
  }

  /** Return leftovers: { reason, returnTo: stock | quarantine, returnDate } — everything still in its work in process back */
  @Post(':id/return-leftovers')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async returnLeftovers(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.returnLeftovers(ctx, await this.fresh(ctx, who, id, body), {
      reason: reasonOf(body), returnTo: body?.returnTo === 'quarantine' ? 'quarantine' : 'stock', returnDate: textOf(body?.returnDate) || null,
    }, who));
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
  /** Production Reconciliation (owner 2026-12-20, plan.txt step 31): material, steps, pieces and job workers, each balanced */
  @Get(':id/reconciliation')
  @RequirePermission(`${CARD}_read`)
  async reconciliation(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Production Reconciliation', mongoIds(await readAs(this.db, who, async (ctx) => this.balances.of(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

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
    const done = await runAs(this.db, who, async (ctx) => this.jobs.close(ctx, await this.fresh(ctx, who, id, body, JOB_CARD, CLOSE), { reason: reasonOf(body) }));
    return oldOk(done.stillHolding.length ? `${done.number} closed. Still holding: ${done.stillHolding.join('; ')}` : `${done.number} closed`, mongoIds(done));
  }

  /** A closed job re-opened: { reason } */
  @Post(':id/reopen-closed')
  @HttpCode(200)
  @RequirePermission(CLOSE)
  async reopenClosed(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.reopenClosed(ctx, await this.fresh(ctx, who, id, body, JOB_CARD, CLOSE), { reason: reasonOf(body) }));
    return oldOk(`${done.number} re-opened: ${done.status.replace(/_/g, ' ')}`, mongoIds(done));
  }

  /** A product of the job stopped (F11): { reason } */
  @Post(':id/products/:sobId/stop')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async stopProduct(@Auth() who: Principal, @Param('id') id: string, @Param('sobId') sobId: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await this.fresh(ctx, who, id, body);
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
      const uuid = await this.fresh(ctx, who, id, body);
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
      const uuid = await this.fresh(ctx, who, id, body);
      const reasonId = textOf(body?.reasonId) ? await platformId(ctx.tx, reasons, body?.reasonId, 'Reason not found') : null;
      const r = await this.rework.reprint(ctx, uuid, { sheets: Number(body?.sheets), reasonId, note: textOf(body?.note) || null });
      return { ...(await this.jobs.job(ctx, uuid)), reprint: r };
    });
    return oldOk(`${done.number}: reprint of ${done.reprint.paper} paper sheets asked on ${done.reprint.mrNumber}${done.reprint.reopened ? `; ${done.reprint.reopened} finished steps open again` : ''}`, mongoIds(done));
  }

  /** ERPNext's Stock Reservation › Unreserve: { reason, lineIds? } (none: every approved line of its MRs) */
  @Post(':id/unreserve')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async unreserve(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await this.fresh(ctx, who, id, body);
      const n = await this.jobs.unreserve(ctx, uuid, { reason: textOf(body?.reason), lineIds: await this.lineIdsOf(ctx, body) });
      return { ...(await this.jobs.job(ctx, uuid)), changed: n };
    });
    return oldOk(`${done.number}: ${done.changed} ${done.changed === 1 ? 'line' : 'lines'} unreserved`, mongoIds(done));
  }

  /** ERPNext's Stock Reservation › Reserve: { lineIds? } (none: every line unreserved) */
  @Post(':id/reserve')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reserve(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await this.fresh(ctx, who, id, body);
      const n = await this.jobs.reserve(ctx, uuid, { lineIds: await this.lineIdsOf(ctx, body) });
      return { ...(await this.jobs.job(ctx, uuid)), changed: n };
    });
    return oldOk(`${done.number}: ${done.changed} ${done.changed === 1 ? 'line' : 'lines'} reserved again`, mongoIds(done));
  }

  private async lineIdsOf(ctx: Ctx, body: Body) {
    const refs = Array.isArray(body?.lineIds) ? body.lineIds as unknown[] : [];
    const out: string[] = [];
    for (const r of refs) out.push(await platformId(ctx.tx, mrLines, String(r), 'MR line not found'));
    return out;
  }

  /** Its steps booked on their machines (F12): { from? } (a local date and time; none: now) */
  @Post(':id/plan')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async plan(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await this.fresh(ctx, who, id, body);
      const r = await this.planning.planJob(ctx, uuid, { from: textOf(body?.from) || null });
      return { ...(await this.jobs.job(ctx, uuid)), plan: r };
    });
    const { booked, skipped } = done.plan;
    return oldOk(`${done.number}: ${booked.length} ${booked.length === 1 ? 'step' : 'steps'} booked${skipped.length ? `; not booked: ${skipped.map((s) => `${s.number}, ${s.why}`).join('; ')}` : ''}`, mongoIds(done));
  }
}
