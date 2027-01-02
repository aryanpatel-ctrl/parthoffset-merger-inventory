import { Body, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { DocumentService } from '../../../core/documents/documents.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { JobPlanService, StepInput } from '../../../modules/manufacturing/job-plan.service';
import { JobDetailsService } from '../../../modules/manufacturing/job-details.service';
import { JOB_PLAN } from '../../../modules/manufacturing/manufacturing-types';
import { JS } from '../../../modules/production/production-types';
import { DomainError } from '../../../core/domain-error';
import type { Ctx } from '../../../db/db.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { sendXlsx, XLSX_MAX_ROWS, XlsxColumn } from '../../../integration/excel/xlsx';
import { jobPdf } from '../../../integration/pdf/job-pdf';
import { JOB_TYPE_WORDS } from '../../../modules/manufacturing/domain/job-details-rules';
import { paperCutWords } from '../../../modules/manufacturing/domain/job-plan-rules';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readInPlants, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';
import { jobHead, processColumns, processRows, sendPdf, sideRows } from './job-papers';

const READ = 'jobcardgenerate_read';
const MAKE = 'jobcardgenerate_create';
const CHANGE = 'jobcardgenerate_update';
const APPROVE = 'jobPlan_approve';
const CANCEL = 'jobcardgenerate_delete';
const NOT_FOUND = 'Job Plan not found';
type Body = Record<string, unknown> | undefined;
type ListRow = Awaited<ReturnType<JobPlanService['list']>>['data'][number];
const sentence = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ');

/** The Job Plan report's download (the old Job Card report's columns, with new / repeat, the product and the customer) */
const REPORT_COLUMNS: XlsxColumn<ListRow>[] = [
  { header: 'Job Plan No', value: 'number' }, { header: 'Created Date', value: 'createdAt', type: 'date' }, { header: 'Job Sheet No', value: 'jobSheetNumber' }, { header: 'SOB ID', value: 'sobNumber' },
  { header: 'Reference ID', value: 'referenceId' }, { header: 'Job', value: (r) => (r.jobType ? JOB_TYPE_WORDS[r.jobType] ?? r.jobType : null) }, { header: 'Product', value: 'productName' }, { header: 'Customer', value: 'clientName' },
  { header: 'Category', value: 'categoryName' }, { header: 'Paper Type', value: 'paperTypeName' }, { header: 'GSM', value: 'gsm', type: 'number' }, { header: 'To Make', value: 'targetQty', type: 'number' },
  { header: 'Status', value: (r) => sentence(r.status) },
];
/** A day as the filter sends it (YYYY-MM-DD), or none */
const dayOf = (v: unknown, what: string): string | null => {
  const t = textOf(v);
  if (!t) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(`${t}T00:00:00Z`)) || new Date(`${t}T00:00:00Z`).toISOString().slice(0, 10) !== t) throw new DomainError(`${what} is a date (YYYY-MM-DD)`, 422);
  return t;
};

/**
 * The Job Plan (manufacturing step 1): its list and tabs, one plan, made from a completed Job Sheet (its one button),
 * its draft's route changed, worked out again, approved (jobPlan_approve) and cancelled. Read with jobcardgenerate_read
 */
@CompatController('job-plan')
export class CompatJobPlanController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly plans: JobPlanService, private readonly details: JobDetailsService, private readonly profiles: CompanyProfileService) {}

  /** The plan with its job's details and its materials against the stock (owner 2026-12-26: what the old Job Card showed) */
  private async view(ctx: Ctx, plan: Awaited<ReturnType<JobPlanService['get']>>) {
    return { ...plan, job: await this.details.of(ctx, plan.jobSheetId), stock: await this.details.stockOf(ctx, plan) };
  }

  private reportAsk(query: Record<string, unknown>) {
    const { statuses, q, status } = listAsk(query, 'status');
    return { q, statuses: statuses.length ? statuses : status ? [status] : [], from: dayOf(query.from, 'From'), to: dayOf(query.to, 'To') };
  }

  /** ?search= (its number, its Job Sheet's, SOB's, product's, client's), its tab as ?filter= on status, ?from= / ?to= the day made, ?page= / ?limit= */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    return oldOk('Job Plans', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.plans.list(ctx, { ...this.reportAsk(query), page, limit }))));
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Job Plan counts', await readInPlants(this.db, who, READ, (ctx) => this.plans.counts(ctx)));
  }

  /** The Job Plan report as Excel: every plan of the same search, status and dates */
  @Get('export')
  @RequirePermission(READ)
  async export(@Auth() who: Principal, @Query() query: Record<string, unknown>, @Res() res: Response) {
    const rows = await readInPlants(this.db, who, READ, (ctx) => this.plans.list(ctx, { ...this.reportAsk(query), page: 1, limit: XLSX_MAX_ROWS, maxLimit: XLSX_MAX_ROWS }));
    await sendXlsx(res, 'Job_Plan_Report.xlsx', REPORT_COLUMNS, rows.data, { sheetName: 'Job Plans' });
  }

  /** The live plan of a Job Sheet (its button: open it, or make one), null when none */
  @Get('by-job-sheet/:sheetId')
  @RequirePermission(READ)
  async ofJobSheet(@Auth() who: Principal, @Param('sheetId') sheetId: string) {
    return oldOk('Job Plan of the Job Sheet', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.plans.liveOf(ctx, await docOfType(ctx, sheetId, JS, 'Job Sheet not found')))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job Plan', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.view(ctx, await this.plans.get(ctx, await docOfType(ctx, id, JOB_PLAN, NOT_FOUND))))));
  }

  /** The whole job at a glance (the Job details popup): materials asked, issued and still to issue, every document, each step's share done */
  @Get(':id/whole')
  @RequirePermission(READ)
  async whole(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job details', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.details.whole(ctx, await docOfType(ctx, id, JOB_PLAN, NOT_FOUND)))));
  }

  /** Print: the approved plan as a PDF */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await readInPlants(this.db, who, READ, async (ctx) => {
      const plan = await this.plans.get(ctx, await docOfType(ctx, id, JOB_PLAN, NOT_FOUND));
      if (plan.status === 'draft') throw new DomainError(`${plan.number} is a draft: it is printed once it is approved`, 409);
      const d = await this.details.of(ctx, plan.jobSheetId);
      const profile = await this.profiles.of(ctx, plan.companyId);
      const q = (v: number | null) => (v === null ? '-' : v.toLocaleString('en-IN'));
      const stepOf = (seq: number | null) => { const s = plan.steps.find((x) => x.seq === seq); return s ? `${s.seq} ${s.label}` : ''; };
      const content = await jobPdf({
        company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone, title: 'JOB PLAN', number: plan.number, date: plan.approvedAt ?? plan.createdAt, cancelled: plan.status === 'cancelled',
        head: [...jobHead(d), ['Paper cut', paperCutWords(plan.paperCut, plan.paperCutPattern)], ['Paper sheets', plan.paperSheets], ['Job sheets', plan.grossSheets - plan.extraSheets], ['Extra sheets', plan.extraSheets], ['Total job sheets', plan.printingSheets], ['UPS', plan.ups], ['To make (pcs)', plan.targetQty], ['Trim waste', plan.trimWaste]],
        sides: sideRows(d), processes: processRows(d), products: d.products,
        route: plan.steps.map((s) => ({ seq: s.seq, label: s.label, takes: `${q(s.inQty)} ${s.inUnit ?? ''}`, gives: `${q(s.outQty)} ${s.outUnit ?? ''}` })),
        materials: plan.lines.map((l) => ({ itemName: l.itemName ?? '-', step: stepOf(l.stepSeq), quantity: `${q(l.quantity)} ${l.unit}` })), notes: plan.notes,
      });
      return { name: plan.number, content };
    });
    sendPdf(res, file.name, file.content);
  }

  /** The Product-wise Process Excel */
  @Get(':id/process-excel')
  @RequirePermission(READ)
  async processExcel(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const { d, number } = await readInPlants(this.db, who, READ, async (ctx) => {
      const plan = await this.plans.get(ctx, await docOfType(ctx, id, JOB_PLAN, NOT_FOUND));
      return { d: await this.details.of(ctx, plan.jobSheetId), number: plan.number };
    });
    await sendXlsx(res, `Product_Wise_Process_${number}.xlsx`, processColumns(d), d.products, { sheetName: 'Product Wise Process' });
  }

  /** Made from a completed Job Sheet as a draft ({ jobSheetId }) */
  @Post()
  @RequirePermission(MAKE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const sheetId = await ownedDoc(this.docs, ctx, who, body?.jobSheetId, JS, MAKE, 'Job Sheet not found');
      return this.view(ctx, await this.plans.fromJobSheet(ctx, sheetId));
    });
    return oldOk(`${plan.number} made from ${plan.jobSheetNumber}`, mongoIds(plan));
  }

  /** A draft's route ({ steps: [{ seq, operation, after, yieldPct, setupLoss }]: each after the one before when after is not sent }), extraSheets, paperCut, paperCutPattern, trimWaste and notes */
  @Put(':id')
  @RequirePermission(CHANGE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CHANGE, NOT_FOUND);
      const steps = body?.steps === undefined ? undefined : body.steps as StepInput[];
      return this.view(ctx, await this.plans.update(ctx, uuid, { steps, notes: body?.notes, trimWaste: body?.trimWaste, extraSheets: body?.extraSheets, paperCut: body?.paperCut, paperCutPattern: body?.paperCutPattern }));
    });
    return oldOk(`${plan.number} saved`, mongoIds(plan));
  }

  @Post(':id/recalculate')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async recalculate(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await runAs(this.db, who, async (ctx) => this.view(ctx, await this.plans.recalculate(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CHANGE, NOT_FOUND))));
    return oldOk(`${plan.number} worked out again`, mongoIds(plan));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async approve(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await runAs(this.db, who, async (ctx) => this.view(ctx, await this.plans.approve(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, APPROVE, NOT_FOUND))));
    return oldOk(`${plan.number} approved`, mongoIds(plan));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CANCEL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CANCEL, NOT_FOUND);
      return this.view(ctx, await this.plans.cancel(ctx, uuid, textOf(body?.reason) || body?.cancelReason));
    });
    return oldOk(`${plan.number} cancelled`, mongoIds(plan));
  }
}
