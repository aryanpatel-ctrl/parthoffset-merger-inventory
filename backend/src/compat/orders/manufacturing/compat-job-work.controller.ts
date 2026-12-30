import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { jobWorkOrderItems, machines, mrLines, suppliers, tools } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DowntimeService } from '../../../modules/manufacturing/downtime.service';
import { JobWorkService } from '../../../modules/manufacturing/job-work.service';
import { DOWNTIME, DOWNTIME_RIGHT, JOB_WORK, JOB_WORK_RIGHT, WORK_ORDER } from '../../../modules/manufacturing/manufacturing-types';
import { platformId, platformIdIn } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const JWO_NOT_FOUND = 'Job work order not found';
const DT_NOT_FOUND = 'Breakdown entry not found';
type Body = Record<string, unknown> | undefined;
const idOr = async (tx: Parameters<typeof platformId>[0], table: Parameters<typeof platformId>[1], v: unknown, notFound: string) => (v ? platformId(tx, table, String(v), notFound) : null);

/**
 * Job work orders (manufacturing step 10; PDF page 13): the list (?tab= draft / challan / inward / closed / cancelled, or sent for both at the job worker; ?q=, ?woId=),
 * one order, and its buttons: make (from a card placed outside, or a breakdown), change a draft, send (the challan),
 * receive, close, cancel a draft. Read with jobcardgenerate_read; the rest with workOrder_jobwork
 */
@CompatController('job-work')
export class CompatJobWorkController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly jobWork: JobWorkService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Job Work', mongoIds(await readAs(this.db, who, async (ctx) => this.jobWork.list(ctx, {
      tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit,
      woId: query.woId ? await docOfType(ctx, query.woId, WORK_ORDER, 'Work Order not found') : null,
    }))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job work order', mongoIds(await readAs(this.db, who, async (ctx) => this.jobWork.get(ctx, await docOfType(ctx, id, JOB_WORK, JWO_NOT_FOUND)))));
  }

  /** A draft { woId, seq, downtimeId? (from a breakdown), machineId? (the job worker; the card's by default), changeReason?, quantity?, expectedReturn?, wasteBy?, vehicle?, transporter?, ewayBill?, note? } */
  @Post()
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.create(ctx, {
      ...this.fields(body),
      woId: await ownedDoc(this.docs, ctx, who, body?.woId, WORK_ORDER, JOB_WORK_RIGHT, 'Work Order not found'), seq: body?.seq,
      downtimeId: body?.downtimeId ? await docOfType(ctx, body.downtimeId, DOWNTIME, DT_NOT_FOUND) : null,
      machineId: body?.machineId ? await platformIdIn(ctx.tx, [machines, suppliers], String(body.machineId), 'Job worker not found') : null,
    }));
    return oldOk(`${out.label} made: ${out.quantity} ${out.op.inUnit} to ${out.supplierName}`, mongoIds(out));
  }

  private fields(body: Body) {
    return { changeReason: body?.changeReason, quantity: body?.quantity, expectedReturn: body?.expectedReturn, wasteBy: body?.wasteBy, vehicle: body?.vehicle, transporter: body?.transporter, ewayBill: body?.ewayBill, note: body?.note };
  }

  @Put(':id')
  @RequirePermission(JOB_WORK_RIGHT)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const given = Object.fromEntries(Object.entries(this.fields(body)).filter(([k]) => body && k in body));
      return this.jobWork.update(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), {
        ...given, ...(body && 'machineId' in body ? { machineId: body.machineId ? await platformIdIn(ctx.tx, [machines, suppliers], String(body.machineId), 'Job worker not found') : null } : {}),
      });
    });
    return oldOk(`${out.label} saved`, mongoIds(out));
  }

  /**
   * What goes with a draft (owner 2026-12-25), each part given replaces that part: { materials?: [{ mrLineId, send,
   * quantity?, reason? }], tools?: [{ toolId, send, reason? }], others?: [{ description, quantity, unit, mustReturn, note? }] }
   */
  @Put(':id/goes-with')
  @RequirePermission(JOB_WORK_RIGHT)
  async goesWith(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const jwo = await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND);
      const list = (v: unknown) => (Array.isArray(v) ? v as Record<string, unknown>[] : undefined);
      const materials = list(body?.materials);
      const toolList = list(body?.tools);
      return this.jobWork.setGoesWith(ctx, jwo, {
        materials: materials && await Promise.all(materials.map(async (m) => ({ ...m, mrLineId: await platformId(ctx.tx, mrLines, String(m?.mrLineId ?? ''), 'Material line not found') }))),
        tools: toolList && await Promise.all(toolList.map(async (t) => ({ ...t, toolId: await platformId(ctx.tx, tools, String(t?.toolId ?? ''), 'Tool not found') }))),
        others: list(body?.others),
      });
    });
    return oldOk(`${out.label}: what goes with it saved`, mongoIds(out));
  }

  /** A tool back from the job worker { damaged?, note? (what happened, when damaged) } */
  @Post(':id/tools/:toolId/back')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async toolBack(@Auth() who: Principal, @Param('id') id: string, @Param('toolId') toolId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.toolBack(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), await platformId(ctx.tx, tools, toolId, 'Tool not found'), { damaged: body?.damaged, note: body?.note }));
    return oldOk(`${out.label}: tool back`, mongoIds(out));
  }

  /** An other thing back { quantity? (all still out by default), note? } */
  @Post(':id/items/:lineId/back')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async itemBack(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.itemBack(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), await platformId(ctx.tx, jobWorkOrderItems, lineId, 'Line not found'), { quantity: body?.quantity, note: body?.note }));
    return oldOk(`${out.label}: back`, mongoIds(out));
  }

  /** An other thing kept by the job worker { reason } */
  @Post(':id/items/:lineId/kept')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async itemKept(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.itemKept(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), await platformId(ctx.tx, jobWorkOrderItems, lineId, 'Line not found'), { reason: body?.reason }));
    return oldOk(`${out.label}: kept by the job worker`, mongoIds(out));
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async send(@Auth() who: Principal, @Param('id') id: string) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.send(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND)));
    return oldOk(`${out.label} sent to ${out.supplierName}`, mongoIds(out));
  }

  /** A receipt { good, sorting?, waste?, wasteReason?, note?, materials?: [{ mrLineId, quantity }] } */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async receive(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const given = Array.isArray(body?.materials) ? body.materials as { mrLineId?: unknown; quantity?: unknown }[] : [];
      const materials = [];
      for (const m of given) materials.push({ mrLineId: await platformId(ctx.tx, mrLines, String(m?.mrLineId ?? ''), 'Material line not found'), quantity: m?.quantity });
      return this.jobWork.receive(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), { good: body?.good, sorting: body?.sorting, back: body?.back, waste: body?.waste, wasteReason: body?.wasteReason, note: body?.note, materials });
    });
    const r = out.receipts.at(-1);
    return oldOk(`Received: ${r?.good ?? 0} good, ${r?.sorting ? `${r.sorting} sorting, ` : ''}${r?.waste ?? 0} waste ${out.op.outUnit} (QC checks it next)`, mongoIds(out));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.close(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), { note: body?.note }));
    return oldOk(`${out.label} closed`, mongoIds(out));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${out.label} cancelled`, mongoIds(out));
  }
}

/**
 * Machine breakdowns (manufacturing step 11; PDF page 14): the list and report (?tab= a status, ?q=, ?machineId=), the
 * options (machines, reasons), one entry, and its buttons: Machine down, its next step (repair, test, release, close),
 * cancel while open. Read with jobcardgenerate_read; the rest with workOrder_downtime
 */
@CompatController('downtime')
export class CompatDowntimeController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly downtime: DowntimeService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Downtime', mongoIds(await readAs(this.db, who, async (ctx) => this.downtime.list(ctx, {
      tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit, machineId: await idOr(ctx.tx, machines, query.machineId, 'Machine not found'),
    }))));
  }

  @Get('options')
  @RequirePermission(READ)
  async options(@Auth() who: Principal) {
    return oldOk('Downtime options', mongoIds(await readAs(this.db, who, (ctx) => this.downtime.options(ctx))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Breakdown entry', mongoIds(await readAs(this.db, who, async (ctx) => this.downtime.get(ctx, await docOfType(ctx, id, DOWNTIME, DT_NOT_FOUND)))));
  }

  /** Machine down { machineId, reason (a downtime reason's code), fault?, woId?, seq? (when nothing runs on it) } */
  @Post()
  @HttpCode(200)
  @RequirePermission(DOWNTIME_RIGHT)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.downtime.create(ctx, {
      machineId: await idOr(ctx.tx, machines, body?.machineId, 'Machine not found'), reason: body?.reason, fault: body?.fault,
      woId: body?.woId ? await ownedDoc(this.docs, ctx, who, body.woId, WORK_ORDER, DOWNTIME_RIGHT, 'Work Order not found') : null, seq: body?.seq,
    }));
    return oldOk(`${out.label}: ${out.machineName} is down`, mongoIds(out));
  }

  /** Its next step { note? (Tested: how it was tested) }: :action repair / test / release / close */
  @Post(':id/:action')
  @HttpCode(200)
  @RequirePermission(DOWNTIME_RIGHT)
  async step(@Auth() who: Principal, @Param('id') id: string, @Param('action') action: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, DOWNTIME, DOWNTIME_RIGHT, DT_NOT_FOUND);
      return action === 'cancel' ? this.downtime.cancel(ctx, uuid, textOf(body?.reason)) : this.downtime.step(ctx, uuid, action, { note: body?.note });
    });
    return oldOk(`${out.label}: ${out.statusWord}`, mongoIds(out));
  }
}
