import { Body, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { DocumentService } from '../../../core/documents/documents.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { COMPLETE_RIGHT, FG_RECEIPT, JOB_PLAN, QC_RIGHT, RELEASE_RIGHT, WORK_ORDER } from '../../../modules/manufacturing/manufacturing-types';
import { CompletionService } from '../../../modules/manufacturing/completion.service';
import { JobDetailsService } from '../../../modules/manufacturing/job-details.service';
import { WorkOrderService } from '../../../modules/manufacturing/work-order.service';
import { FloorReportService } from '../../../modules/manufacturing/floor-report.service';
import { ScheduleService } from '../../../modules/manufacturing/schedule.service';
import { CompanyProfileService } from '../../../integration/company-profile.service';
import { jobPdf } from '../../../integration/pdf/job-pdf';
import { machines, ordersReceived, shifts, suppliers } from '../../../db/schema';
import { platformId, platformIdIn } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readInPlants, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';
import { jobHead, processRows, sendPdf, sideRows } from './job-papers';

const READ = 'jobcardgenerate_read';
const MAKE = 'jobcardgenerate_create';
const CHANGE = 'jobcardgenerate_update';
const CANCEL = 'jobcardgenerate_delete';
const RELEASE = RELEASE_RIGHT;
const NOT_FOUND = 'Work Order not found';
type Body = Record<string, unknown> | undefined;

/**
 * The Work Order (manufacturing step 2): its list and tabs, one work order, made from an approved Job Plan (its one
 * button), its need-by date / priority / notes changed while Created, its MR sent to procurement or made again, and
 * cancelled. Read with jobcardgenerate_read
 */
@CompatController('work-order')
export class CompatWorkOrderController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly orders: WorkOrderService, private readonly schedule: ScheduleService, private readonly completion: CompletionService, private readonly details: JobDetailsService, private readonly times: FloorReportService, private readonly profiles: CompanyProfileService) {}

  /** ?search= (its number, its plan's, Job Sheet's, product's), its tab as ?filter= on status, ?page= / ?limit=, ?order=plan (urgent, then due) */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { statuses, q, status } = listAsk(query, 'status');
    return oldOk('Work Orders', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.orders.list(ctx, { q, statuses: statuses.length ? statuses : status ? [status] : [], page, limit, order: textOf(query.order) }))));
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Work Order counts', await readInPlants(this.db, who, READ, (ctx) => this.orders.counts(ctx)));
  }

  /** Tooling Requests: every tool the open work orders need, ?tab= to_request / in_progress / not_ready / ready, ?search= */
  @Get('tooling')
  @RequirePermission(READ)
  async tooling(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    // The list's tab as its filter ({ tab: { $in: [to_request] } }), or ?tab=
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Tooling requests', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.orders.tooling(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }

  @Get('tooling/counts')
  @RequirePermission(READ)
  async toolingCounts(@Auth() who: Principal) {
    return oldOk('Tooling request counts', await readInPlants(this.db, who, READ, (ctx) => this.orders.toolingCounts(ctx)));
  }

  /** The Schedule Board for a day (?date=YYYY-MM-DD, today by default): machines and their slots, by hand, at job workers, the ready list */
  @Get('schedule-board')
  @RequirePermission(READ)
  async board(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Schedule board', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.schedule.board(ctx, { date: textOf(query.date) || null }))));
  }

  /** The live work order of a Job Plan (its button: open it, or make one), null when none */
  @Get('by-job-plan/:planId')
  @RequirePermission(READ)
  async ofJobPlan(@Auth() who: Principal, @Param('planId') planId: string) {
    return oldOk('Work Order of the Job Plan', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.orders.liveOf(ctx, await docOfType(ctx, planId, JOB_PLAN, 'Job Plan not found')))));
  }

  /** Time and waste over a period (owner 2026-12-28): ?by= process / machine / operator, ?from= / ?to= YYYY-MM-DD, ?operation= */
  @Get('time-report')
  @RequirePermission(READ)
  async timeReport(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Time and waste', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.times.compare(ctx, { by: textOf(query.by), from: textOf(query.from) || null, to: textOf(query.to) || null, operation: textOf(query.operation) || null }))));
  }

  /** Each machine's use over a period (owner 2027-01-01; OEE): ?from= / ?to= YYYY-MM-DD, ?operation= */
  @Get('machine-efficiency')
  @RequirePermission(READ)
  async machineEfficiency(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    return oldOk('Machine efficiency', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.times.machines(ctx, { from: textOf(query.from) || null, to: textOf(query.to) || null, operation: textOf(query.operation) || null }))));
  }

  /** One work order's: each process's Make Ready and Production time, pauses, setup sheets, Sorting and Scrap, and the wait before it */
  @Get(':id/time-report')
  @RequirePermission(READ)
  async jobTimes(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Time and waste', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.times.job(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND)))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Work Order', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.orders.get(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND)))));
  }

  /** Its job's details (the Job Plan's: colours, plates, coatings, paper, products), read from the Job Sheet */
  @Get(':id/details')
  @RequirePermission(READ)
  async job(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job details', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => {
      const wo = await this.orders.get(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND));
      return { ...await this.details.of(ctx, wo.jobSheetId), plan: await this.details.sheetPlan(ctx, wo.jobPlanId) };
    })));
  }

  /** The whole job at a glance (the Job details popup), from its plan */
  @Get(':id/whole')
  @RequirePermission(READ)
  async whole(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job details', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => {
      const wo = await this.orders.get(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND));
      return this.details.whole(ctx, wo.jobPlanId);
    })));
  }

  /** Print: the work order as a PDF for the floor, with where each operation runs */
  @Get(':id/pdf')
  @RequirePermission(READ)
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Res() res: Response) {
    const file = await readInPlants(this.db, who, READ, async (ctx) => {
      const wo = await this.orders.get(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND));
      const d = await this.details.of(ctx, wo.jobSheetId);
      const sheet = await this.details.sheetPlan(ctx, wo.jobPlanId);
      const profile = await this.profiles.of(ctx, wo.companyId);
      const q = (v: number | null) => (v === null ? '-' : v.toLocaleString('en-IN'));
      const day = (v: string) => v.split('-').reverse().join('-');
      const stepOf = (seq: number) => { const o = wo.operations.find((x) => x.seq === seq); return o ? `${o.seq} ${o.label}` : ''; };
      const content = await jobPdf({
        company: profile.letterhead, logo: await this.profiles.logo(ctx, profile.logoFileId), timeZone: profile.timeZone, title: 'WORK ORDER', number: wo.number, date: wo.createdAt, cancelled: wo.status === 'cancelled',
        head: [['Job Plan', wo.jobPlanNumber], ...jobHead(d), ['Order', wo.orderNumber], ['To make (pcs)', wo.targetQty], ['UPS', d.ups], ['Paper cut', sheet.paperCutWords], ['Paper sheets', sheet.paperSheets], ['Extra sheets', sheet.extraSheets], ['Total job sheets', sheet.printingSheets], ['Trim waste', sheet.trimWaste], ['Due', day(wo.dueDate)], ['Material needed by', day(wo.needBy)], ['Priority', wo.priority.charAt(0).toUpperCase() + wo.priority.slice(1)]],
        sides: sideRows(d), processes: processRows(d), products: d.products,
        route: wo.operations.map((o) => ({ seq: o.seq, label: o.label, takes: `${q(o.inQty)} ${o.inUnit ?? ''}`, gives: `${q(o.outQty)} ${o.outUnit ?? ''}`, where: o.machine ? [o.machine, o.shift].filter(Boolean).join(', ') : 'Not placed yet' })),
        // A paper wholly covered by another one is not on the ticket: what the job runs on is
        materials: (wo.mr?.lines ?? []).filter((l) => l.stepSeqs.length > 0).map((l) => ({ itemName: l.itemName, step: stepOf(l.stepSeq), quantity: `${q(l.planned + l.extra)} ${l.uom}` })), notes: wo.notes,
      });
      return { name: wo.number, content };
    });
    sendPdf(res, file.name, file.content);
  }

  /** One work order on the board: its operations, where each is placed, the ways each may be placed, the shifts */
  @Get(':id/schedule')
  @RequirePermission(READ)
  async plan(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Work Order schedule', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.schedule.plan(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND)))));
  }

  /** Places operation :seq { mode: machine | manual | outside, machineId, shiftId, date } or { mode: outside, machineId, sendDate, returnDate } */
  @Post(':id/schedule/:seq')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async place(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const woId = await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND);
      const machineId = body?.machineId ?? body?.machine ? await platformIdIn(ctx.tx, body?.mode === 'outside' ? [machines, suppliers] : [machines], String(body?.machineId ?? body?.machine), 'Machine not found') : null;
      const shiftId = body?.shiftId ?? body?.shift ? await platformId(ctx.tx, shifts, String(body?.shiftId ?? body?.shift), 'Shift not found') : null;
      return this.schedule.place(ctx, woId, Number(seq), { mode: body?.mode, machineId, shiftId, date: textOf(body?.date), sendDate: textOf(body?.sendDate), returnDate: textOf(body?.returnDate) });
    });
    const op = out.operations.find((o) => o.seq === Number(seq));
    return oldOk(`Operation ${seq}${op ? ` (${op.label})` : ''} placed: ${op?.slot?.where ?? ''}`.trim(), mongoIds(out));
  }

  /** Takes operation :seq off the board { reason? } */
  @Post(':id/schedule/:seq/take-off')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async takeOff(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.schedule.takeOff(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND), Number(seq), textOf(body?.reason)));
    return oldOk(`Operation ${seq} taken off the board`, mongoIds(out));
  }

  /** Made from an approved Job Plan ({ jobPlanId }), with its process orders and its draft MR */
  @Post()
  @RequirePermission(MAKE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const wo = await runAs(this.db, who, async (ctx) => {
      const planId = await ownedDoc(this.docs, ctx, who, body?.jobPlanId, JOB_PLAN, MAKE, 'Job Plan not found');
      return this.orders.fromJobPlan(ctx, planId);
    });
    return oldOk(`${wo.number} made from ${wo.jobPlanNumber}, with ${wo.mr?.number ?? 'its MR'}`, mongoIds(wo));
  }

  /** While Created: { needBy, needByReason } (another date than proposed needs its reason), { priority }, { notes } */
  @Put(':id')
  @RequirePermission(CHANGE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const wo = await runAs(this.db, who, async (ctx) => this.orders.update(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND), {
      needBy: body?.needBy, needByReason: body?.needByReason, priority: body?.priority, notes: body?.notes,
    }));
    return oldOk(`${wo.number} saved`, mongoIds(wo));
  }

  /** Its MR sent to procurement: the work order goes to Material pending */
  @Post(':id/send-mr')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async sendMr(@Auth() who: Principal, @Param('id') id: string) {
    const wo = await runAs(this.db, who, async (ctx) => this.orders.sendMr(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND)));
    return oldOk(`${wo.mr?.number ?? 'The MR'} sent to procurement`, mongoIds(wo));
  }

  /** Ready to schedule: every MR line fully reserved (refused naming the lines that are not) */
  @Post(':id/ready')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async ready(@Auth() who: Principal, @Param('id') id: string) {
    const wo = await runAs(this.db, who, async (ctx) => this.orders.markReady(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND)));
    return oldOk(`${wo.number} is ready to schedule`, mongoIds(wo));
  }

  /**
   * One operation released on its card on the Shop Floor (owner 2026-12-24: operation by operation, in route order):
   * every check of its checklist passed (refused naming those that did not), the production manager's right
   */
  @Post(':id/release/:seq')
  @HttpCode(200)
  @RequirePermission(RELEASE)
  async release(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    const out = await runAs(this.db, who, async (ctx) => this.schedule.releaseOperation(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, RELEASE, NOT_FOUND), Number(seq)));
    const op = out.operations.find((o) => o.seq === Number(seq));
    return oldOk(`Operation ${seq}${op ? ` (${op.label})` : ''} released`, mongoIds(out));
  }

  /** One operation back to scheduling with why (its slot kept to change on the board); refused once started or material asked or issued */
  @Post(':id/unrelease/:seq')
  @HttpCode(200)
  @RequirePermission(RELEASE)
  async unrelease(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.schedule.unreleaseOperation(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, RELEASE, NOT_FOUND), Number(seq), textOf(body?.reason)));
    return oldOk(`Operation ${seq} is back to scheduling`, mongoIds(out));
  }

  /** An operation's issue request (the supervisor's): a draft issue slip of the stores with its store-kept lines still to issue */
  @Post(':id/issue-request/:seq')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async issueRequest(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    const wo = await runAs(this.db, who, async (ctx) => this.orders.requestIssue(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND), Number(seq)));
    const made = wo.operations.find((o) => o.seq === Number(seq))?.issueRequests.at(-1);
    return oldOk(`${made?.number ?? 'The issue request'} made for operation ${seq}`, mongoIds(wo));
  }

  /** Its MR made again after the last one was cancelled */
  @Post(':id/make-mr')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async remakeMr(@Auth() who: Principal, @Param('id') id: string) {
    const wo = await runAs(this.db, who, async (ctx) => this.orders.remakeMr(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CHANGE, NOT_FOUND)));
    return oldOk(`${wo.mr?.number ?? 'The MR'} made for ${wo.number}`, mongoIds(wo));
  }

  /** Step 13: its finished goods (what may be received, its receipts, the reconciliation) and why each of its buttons is greyed */
  @Get(':id/completion')
  @RequirePermission(READ)
  async completionOf(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Completion', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.completion.view(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND)))));
  }

  /** Finished goods received { quantity? (all that is ready by default) or orders: [{ orderId, quantity }], postingDate? } */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async receive(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const orders = [];
      for (const o of Array.isArray(body?.orders) ? body.orders as { orderId?: unknown; quantity?: unknown }[] : []) orders.push({ orderId: await platformId(ctx.tx, ordersReceived, String(o?.orderId ?? ''), 'Sales order not found'), quantity: o?.quantity });
      return this.completion.receive(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND), { ...(orders.length ? { orders } : {}), quantity: body?.quantity, postingDate: textOf(body?.postingDate) ?? null });
    });
    const r = out.receipts.at(-1);
    return oldOk(`${r?.number ?? 'Receipt'}: ${r?.quantity ?? 0} pieces received${r?.waitsQc ? ', waiting for Final QC' : ''}`, mongoIds(out));
  }

  /** A receipt's Final QC { lines: [{ lineNo, accepted, rejected, reason? }], note? } */
  @Post(':id/receipts/:receiptId/final-qc')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async finalQc(@Auth() who: Principal, @Param('id') id: string, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.completion.finalQc(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, QC_RIGHT, NOT_FOUND),
      await docOfType(ctx, receiptId, FG_RECEIPT, 'Finished goods receipt not found'), { lines: Array.isArray(body?.lines) ? body.lines as never : [], note: body?.note }));
    return oldOk('Final QC recorded', mongoIds(out));
  }

  /** A receipt waiting for its Final QC cancelled { reason } */
  @Post(':id/receipts/:receiptId/cancel')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async cancelReceipt(@Auth() who: Principal, @Param('id') id: string, @Param('receiptId') receiptId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.completion.cancelReceipt(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND),
      await docOfType(ctx, receiptId, FG_RECEIPT, 'Finished goods receipt not found'), textOf(body?.reason)));
    return oldOk('Receipt cancelled', mongoIds(out));
  }

  /** Completed { note? (why, when fewer pieces than the target) } */
  /** Short by QC's scrap (owner 2026-12-26): made up by a make-up work order { pieces? (the pieces short) } */
  @Post(':id/make-up')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async makeUp(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.orders.makeUp(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND), { pieces: body?.pieces }));
    return oldOk(`${out.made.number} made to make up the scrap: send its MR`, mongoIds(out));
  }

  /** A sample job first (owner 2027-01-01) { pieces }: a small work order of the same plan; the job waits for the customer's approval of it */
  @Post(':id/sample')
  @HttpCode(200)
  @RequirePermission('jobcardgenerate_create')
  async makeSample(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.orders.makeSample(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, 'jobcardgenerate_create', NOT_FOUND), { pieces: body?.pieces }));
    return oldOk(`${out.made.number} made for the sample: send its MR`, mongoIds(out));
  }

  /** The customer's word on a sample job { result: approved / changes, by, on?, note? } */
  @Post(':id/sample-answer')
  @HttpCode(200)
  @RequirePermission('jobcardgenerate_update')
  async sampleAnswer(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.orders.sampleAnswer(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, 'jobcardgenerate_update', NOT_FOUND), { result: body?.result, by: body?.by, on: body?.on, note: body?.note }));
    return oldOk(out.sample?.result === 'approved' ? 'Sample approved: the job may be released' : 'Changes noted', mongoIds(out));
  }

  /** Short by QC's scrap, not made up { reason (Close short code), note? } */
  @Post(':id/close-short')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async closeShort(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.orders.closeShort(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND), { reason: body?.reason, note: body?.note }));
    return oldOk('Closed short', mongoIds(out));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async complete(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.completion.complete(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND), { note: body?.note }));
    return oldOk('Work order completed', mongoIds(out));
  }

  /** Stopped for good before it is made { reason (Job stopped code), note? }: unused material back, what is half made scrapped */
  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async stop(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.completion.stop(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND), { reason: body?.reason, note: body?.note }));
    return oldOk('Job stopped', mongoIds(out));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(COMPLETE_RIGHT)
  async close(@Auth() who: Principal, @Param('id') id: string) {
    const out = await runAs(this.db, who, async (ctx) => this.completion.close(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, COMPLETE_RIGHT, NOT_FOUND)));
    return oldOk('Work order closed', mongoIds(out));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CANCEL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const wo = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, CANCEL, NOT_FOUND);
      return this.orders.cancel(ctx, uuid, textOf(body?.reason) || body?.cancelReason);
    });
    return oldOk(`${wo.number} cancelled`, mongoIds(wo));
  }
}
