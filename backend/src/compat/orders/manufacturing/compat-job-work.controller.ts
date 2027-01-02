import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { SQL, sql } from 'drizzle-orm';
import { Ctx, DbService } from '../../../db/db.service';
import { capaRecords, floorPeople, items, reusableWasteLots, scrapNotes, scrapSales, jobWorkOrderItems, machineMaintenance, machines, mrLines, purchaseReturns, suppliers, tools, workOrderQcDecisions, workOrders } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { WipService } from '../../../modules/manufacturing/wip.service';
import { activeReasonsOf } from '../../../modules/masters/reason-views';
import { ReusableWasteService } from '../../../modules/manufacturing/reusable-waste.service';
import { ScrapService } from '../../../modules/manufacturing/scrap.service';
import { CapaService } from '../../../modules/manufacturing/capa.service';
import { DowntimeService } from '../../../modules/manufacturing/downtime.service';
import { JobWorkService } from '../../../modules/manufacturing/job-work.service';
import { MaintenanceService } from '../../../modules/manufacturing/maintenance.service';
import { DOWNTIME, DOWNTIME_RIGHT, JOB_WORK, JOB_WORK_CHALLAN, JOB_WORK_RECEIPT, JOB_WORK_RIGHT, QC_RIGHT, SCRAP_RIGHT, SCRAP_SALE_RIGHT, WORK_ORDER } from '../../../modules/manufacturing/manufacturing-types';
import { platformId, platformIdIn } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { atPlant, docOfType, oldPaging, ownedDoc, readInPlants, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const RETURN_RIGHT = 'purchaseReturn_update';
const JWO_NOT_FOUND = 'Job work order not found';
const DT_NOT_FOUND = 'Breakdown entry not found';
type Body = Record<string, unknown> | undefined;
/** The plant of a row with no document of its own (a machine, a planned maintenance, a CAPA's work order, scrap) */
const plantIdOf = async (ctx: Ctx, query: SQL) => (await ctx.tx.execute<{ plant_id: string | null }>(query)).rows[0]?.plant_id ?? null;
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
    return oldOk('Job Work', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.jobWork.list(ctx, {
      tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit,
      woId: query.woId ? await docOfType(ctx, query.woId, WORK_ORDER, 'Work Order not found') : null,
    }))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job work order', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.jobWork.get(ctx, await docOfType(ctx, id, [JOB_WORK, JOB_WORK_CHALLAN, JOB_WORK_RECEIPT], JWO_NOT_FOUND)))));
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
      ...(body && 'fromJwoId' in body ? { fromJwoId: body.fromJwoId ? await docOfType(ctx, body.fromJwoId, JOB_WORK, JWO_NOT_FOUND) : null } : {}),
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
        ...(body && 'fromJwoId' in body ? { fromJwoId: body.fromJwoId ? await docOfType(ctx, body.fromJwoId, JOB_WORK, JWO_NOT_FOUND) : null } : {}),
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
        reusable: list(body?.reusable),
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

  /** The job worker has stopped, its order is on hold (owner 2027-01-02) { toldTo, note? } */
  @Post(':id/hold-stopped')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async holdStopped(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.holdStopped(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), { toldTo: body?.toldTo, note: body?.note }));
    return oldOk(`${out.label}: stopped at the job worker`, mongoIds(out));
  }

  /** What stayed at the job worker was brought here instead (owner 2027-01-01) { quantity? (all of it by default) } */
  @Post(':id/came-here')
  @HttpCode(200)
  @RequirePermission(JOB_WORK_RIGHT)
  async cameHere(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.jobWork.cameHere(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), { quantity: body?.quantity }));
    return oldOk(`${out.label}: came here`, mongoIds(out));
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
      return this.jobWork.receive(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_WORK, JOB_WORK_RIGHT, JWO_NOT_FOUND), { stays: body?.stays, vendorChallanNo: body?.vendorChallanNo, vendorChallanDate: body?.vendorChallanDate, vehicle: body?.vehicle, good: body?.good, sorting: body?.sorting, back: body?.back, waste: body?.waste, wasteReason: body?.wasteReason, note: body?.note, reusableBack: body?.reusableBack, materials });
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
    return oldOk('Downtime', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.downtime.list(ctx, {
      tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit, machineId: await idOr(ctx.tx, machines, query.machineId, 'Machine not found'),
    }))));
  }

  @Get('options')
  @RequirePermission(READ)
  async options(@Auth() who: Principal) {
    return oldOk('Downtime options', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.downtime.options(ctx))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Breakdown entry', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.downtime.get(ctx, await docOfType(ctx, id, DOWNTIME, DT_NOT_FOUND)))));
  }

  /** The machine sent, the right checked at its plant */
  private async machineAt(ctx: Ctx, who: Principal, given: unknown) {
    const id = await idOr(ctx.tx, machines, given, 'Machine not found');
    if (id) await atPlant(ctx, who, DOWNTIME_RIGHT, await plantIdOf(ctx, sql`select plant_id from machines where id = ${id}`), 'record a breakdown at this plant');
    return id;
  }

  /** Machine down { machineId, reason (a downtime reason's code), fault?, woId?, seq? (when nothing runs on it) } */
  @Post()
  @HttpCode(200)
  @RequirePermission(DOWNTIME_RIGHT)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.downtime.create(ctx, {
      machineId: await this.machineAt(ctx, who, body?.machineId), reason: body?.reason, fault: body?.fault,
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

/**
 * Planned maintenance (the architecture flow, APS: no job is scheduled during planned maintenance): its list with tabs,
 * a time planned on a machine, then done or cancelled. Read with the work orders' right; planned and closed by who
 * records breakdowns
 */
@CompatController('maintenance')
export class CompatMaintenanceController {
  constructor(private readonly db: DbService, private readonly maintenance: MaintenanceService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Planned maintenance', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.maintenance.list(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }

  @Get('options')
  @RequirePermission(READ)
  async options(@Auth() who: Principal) {
    return oldOk('Maintenance options', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.maintenance.options(ctx))));
  }

  /** Planned { machineId, from, to (YYYY-MM-DDTHH:mm, the plant's clock), work } */
  @Post()
  @HttpCode(200)
  @RequirePermission(DOWNTIME_RIGHT)
  async plan(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const machineId = await idOr(ctx.tx, machines, body?.machineId, 'Machine not found');
      if (machineId) await atPlant(ctx, who, DOWNTIME_RIGHT, await plantIdOf(ctx, sql`select plant_id from machines where id = ${machineId}`), 'plan maintenance at this plant');
      return this.maintenance.plan(ctx, { machineId, from: body?.from, to: body?.to, work: body?.work });
    });
    return oldOk(`Maintenance planned on ${out.machineName}`, mongoIds(out));
  }

  /** :action done { note? (what was done) } / cancel { reason } */
  @Post(':id/:action')
  @HttpCode(200)
  @RequirePermission(DOWNTIME_RIGHT)
  async close(@Auth() who: Principal, @Param('id') id: string, @Param('action') action: string, @Body() body: Body) {
    if (action !== 'done' && action !== 'cancel') return oldOk('Nothing to do', null);
    const out = await runAs(this.db, who, async (ctx) => {
      const mid = await platformId(ctx.tx, machineMaintenance, id, 'Planned maintenance not found');
      await atPlant(ctx, who, DOWNTIME_RIGHT, await plantIdOf(ctx, sql`select m.plant_id from machine_maintenance x join machines m on m.id = x.machine_id where x.id = ${mid}`), 'change maintenance at this plant');
      return this.maintenance.close(ctx, mid, action === 'done' ? 'done' : 'cancelled', body?.note ?? body?.reason);
    });
    return oldOk(`Maintenance ${out.statusWord.toLowerCase()}`, mongoIds(out));
  }
}


/**
 * CAPA (corrective and preventive action; migration 0365): the list (?tab= open / overdue / done / cancelled, ?q=,
 * ?woId=), who may own one, raise, change while open, then done or cancel. Read with the work orders' right; written
 * by who checks quality
 */
@CompatController('capa')
export class CompatCapaController {
  constructor(private readonly db: DbService, private readonly capa: CapaService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('CAPA', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.capa.list(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, woId: await idOr(ctx.tx, workOrders, query.woId, 'Work order not found'), page, limit }))));
  }

  /** A purchase return's complaints to its supplier */
  @Get('returns/:returnId')
  @RequirePermission('purchaseReturn_read')
  async ofReturn(@Auth() who: Principal, @Param('returnId') returnId: string) {
    return oldOk('Supplier complaints', mongoIds(await readInPlants(this.db, who, 'purchaseReturn_read', async (ctx) => (await this.capa.list(ctx, { returnId: await platformId(ctx.tx, purchaseReturns, returnId, 'Purchase return not found'), limit: 100 })).data)));
  }

  /** A complaint raised from a purchase return { problem, rootCause?, corrective?, preventive?, ownerId?, dueDate? } */
  @Post('returns/:returnId')
  @HttpCode(200)
  @RequirePermission('purchaseReturn_update')
  async complain(@Auth() who: Principal, @Param('returnId') returnId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, purchaseReturns, returnId, 'Purchase return not found');
      await atPlant(ctx, who, 'purchaseReturn_update', await plantIdOf(ctx, sql`select plant_id from purchase_returns where id = ${id}`), 'complain about a return of this plant');
      return this.capa.raise(ctx, { ...(await this.inputOf(ctx.tx, body)), returnId: id });
    });
    return oldOk(`${out.number} raised with ${out.supplierName}`, mongoIds(out));
  }

  @Get('options')
  @RequirePermission([READ, 'purchaseReturn_read'])
  async options(@Auth() who: Principal) {
    return oldOk('CAPA options', mongoIds(await readInPlants(this.db, who, can(who, READ) ? READ : 'purchaseReturn_read', (ctx) => this.capa.options(ctx))));
  }

  private async inputOf(tx: Parameters<typeof platformId>[0], body: Body) {
    const given = (k: string) => (body && k in body ? body[k] : undefined);
    return {
      problem: given('problem'), rootCause: given('rootCause'), corrective: given('corrective'), preventive: given('preventive'), dueDate: given('dueDate'),
      ownerId: given('ownerId') === undefined ? undefined : await idOr(tx, floorPeople, body?.ownerId, 'That person is not in Master › Employees'),
    };
  }

  /**
   * A CAPA's id, the right checked at its work order's plant (one of no work order is everyone's); a supplier's complaint
   * is worked on by who handles purchase returns too, at its return's plant
   */
  private async capaAt(ctx: Ctx, who: Principal, id: string) {
    const plantId = await plantIdOf(ctx, sql`select coalesce(w.plant_id, r.plant_id) as plant_id from capa_records c left join work_orders w on w.id = c.wo_id left join purchase_returns r on r.id = c.return_id where c.id = ${id}`);
    const about = (await ctx.tx.execute<{ supplier: boolean }>(sql`select supplier_id is not null as supplier from capa_records where id = ${id}`)).rows[0]?.supplier;
    const right = about && !can(who, QC_RIGHT) ? RETURN_RIGHT : QC_RIGHT;
    if (plantId) await atPlant(ctx, who, right, plantId, 'work on a CAPA of this plant');
    else if (!can(who, right)) throw new CompatError(403, `You do not have the right to do this (${right})`);
    return id;
  }

  /** Raised { decisionId? | woId? | woNumber?, seq?, problem, rootCause?, corrective?, preventive?, ownerId?, dueDate? } */
  @Post()
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async raise(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const made = await this.capa.raise(ctx, {
        ...(await this.inputOf(ctx.tx, body)), decisionId: await idOr(ctx.tx, workOrderQcDecisions, body?.decisionId, 'QC decision not found'),
        woId: await idOr(ctx.tx, workOrders, body?.woId, 'Work order not found'), woNumber: body?.woNumber, seq: body?.seq,
      });
      // Its work order's plant, however it was named (by id, by number, by a QC decision): refused, nothing is kept
      await this.capaAt(ctx, who, made.id);
      return made;
    });
    return oldOk(`${out.number} raised`, mongoIds(out));
  }

  /** Changed while open (only what is sent) */
  @Put(':id')
  @RequirePermission([QC_RIGHT, RETURN_RIGHT])
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.capa.update(ctx, await this.capaAt(ctx, who, await platformId(ctx.tx, capaRecords, id, 'CAPA not found')), await this.inputOf(ctx.tx, body)));
    return oldOk(`${out.number} saved`, mongoIds(out));
  }

  /** :action done { note (how it was checked) } / cancel { reason } */
  @Post(':id/:action')
  @HttpCode(200)
  @RequirePermission([QC_RIGHT, RETURN_RIGHT])
  async close(@Auth() who: Principal, @Param('id') id: string, @Param('action') action: string, @Body() body: Body) {
    if (action !== 'done' && action !== 'cancel') return oldOk('Nothing to do', null);
    const out = await runAs(this.db, who, async (ctx) => this.capa.close(ctx, await this.capaAt(ctx, who, await platformId(ctx.tx, capaRecords, id, 'CAPA not found')), action === 'done' ? 'done' : 'cancelled', body?.note ?? body?.reason));
    return oldOk(`${out.number} ${out.statusWord.toLowerCase()}`, mongoIds(out));
  }
}

/**
 * The Scrap Yard (scrap as stock; migration 0366): its list (?tab= in / out / cancelled, ?q=, ?woId=) with what is in
 * the yard now, what the forms offer, a work order's waste by weight, a Scrap Note, a Scrap Sale, and their cancel.
 * Read with the work orders' right; declared with scrap_declare, sold with scrap_sell
 */
@CompatController('scrap')
export class CompatScrapController {
  constructor(private readonly db: DbService, private readonly scrap: ScrapService, private readonly reusable: ReusableWasteService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Scrap yard', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.scrap.list(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, woId: await idOr(ctx.tx, workOrders, query.woId, 'Work order not found'), page, limit }))));
  }

  /** The scrap items the forms offer (the first call makes "Paper scrap" when no scrap item is set) */
  @Get('options')
  @RequirePermission(READ)
  async options(@Auth() who: Principal) {
    return oldOk('Scrap options', mongoIds(await runAs(this.db, who, (ctx) => this.scrap.options(ctx))));
  }

  /** A work order's waste and scrap by weight, what was declared of it and what is left */
  @Get('estimate/:woId')
  @RequirePermission(READ)
  async estimate(@Auth() who: Principal, @Param('woId') woId: string) {
    return oldOk('Scrap estimate', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.scrap.estimate(ctx, await platformId(ctx.tx, workOrders, woId, 'Work order not found')))));
  }

  /**
   * Reusable waste (owner 2027-01-01): every process's waste sheets still good for a setting, with what is there now,
   * what Make Readies used and what went to final scrap; the reasons its form offers
   */
  @Get('reusable')
  @RequirePermission(READ)
  async reusableList(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Reusable waste', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => {
      const { rows: _all, ...list } = await this.reusable.list(ctx, ctx.plantIds ? [...ctx.plantIds] : null, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit });
      return { ...list, reasons: await activeReasonsOf(ctx, 'waste') };
    })));
  }

  /** Reusable waste nobody will use, moved to final scrap { quantity, reason (a Waste reason's code), note? } */
  @Post('reusable/:lotId/scrap')
  @HttpCode(200)
  @RequirePermission(SCRAP_RIGHT)
  async reusableToScrap(@Auth() who: Principal, @Param('lotId') lotId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, reusableWasteLots, lotId, 'Reusable waste not found');
      await atPlant(ctx, who, SCRAP_RIGHT, await this.reusable.plantOf(ctx, id), 'move reusable waste to final scrap at this plant');
      return this.reusable.moveToScrap(ctx, { lotId: id, quantity: body?.quantity, reason: body?.reason, note: body?.note });
    });
    return oldOk(`${out.quantity} moved to final scrap`, mongoIds(out));
  }

  /** The work order a Scrap Note is for, the right checked at its plant; none: the factory's only plant */
  private async woAt(ctx: Ctx, who: Principal, given: unknown) {
    const woId = await idOr(ctx.tx, workOrders, given, 'Work order not found');
    await atPlant(ctx, who, SCRAP_RIGHT, woId ? await plantIdOf(ctx, sql`select plant_id from work_orders where id = ${woId}`) : null, 'declare scrap at this plant');
    return woId;
  }

  /** A Scrap Note { woId?, itemId?, quantity, noteDate?, note? } */
  @Post('notes')
  @HttpCode(200)
  @RequirePermission(SCRAP_RIGHT)
  async declare(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.scrap.declare(ctx, {
      woId: await this.woAt(ctx, who, body?.woId), itemId: await idOr(ctx.tx, items, body?.itemId, 'Item not found'),
      theirs: body?.theirs, quantity: body?.quantity, noteDate: body?.noteDate, note: body?.note,
    }));
    return oldOk(`${out.number}: ${out.quantity} ${out.uom} into the scrap yard`, mongoIds(out));
  }

  /** A Scrap Sale { itemId?, buyer, quantity, rate?, saleDate?, vehicleNo?, note? } */
  @Post('sales')
  @HttpCode(200)
  @RequirePermission(SCRAP_SALE_RIGHT)
  async sell(@Auth() who: Principal, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      // Sold out of the factory's only plant's yard (with several plants the service asks which)
      await atPlant(ctx, who, SCRAP_SALE_RIGHT, null, 'sell scrap at this plant');
      return this.scrap.sell(ctx, {
        itemId: await idOr(ctx.tx, items, body?.itemId, 'Item not found'), buyer: body?.buyer, quantity: body?.quantity, rate: body?.rate, saleDate: body?.saleDate, vehicleNo: body?.vehicleNo, note: body?.note,
      });
    });
    return oldOk(`${out.number}: ${out.quantity} ${out.uom} ${out.givenBack ? 'given back' : 'sold'} to ${out.party}`, mongoIds(out));
  }

  @Post('notes/:id/cancel')
  @HttpCode(200)
  @RequirePermission(SCRAP_RIGHT)
  async cancelNote(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const noteId = await platformId(ctx.tx, scrapNotes, id, 'Scrap Note not found');
      await atPlant(ctx, who, SCRAP_RIGHT, await plantIdOf(ctx, sql`select plant_id from scrap_notes where id = ${noteId}`), 'cancel a Scrap Note of this plant');
      return this.scrap.cancel(ctx, 'note', noteId, body?.reason);
    });
    return oldOk(`${out.number} cancelled`, mongoIds(out));
  }

  @Post('sales/:id/cancel')
  @HttpCode(200)
  @RequirePermission(SCRAP_SALE_RIGHT)
  async cancelSale(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const saleId = await platformId(ctx.tx, scrapSales, id, 'Scrap Sale not found');
      await atPlant(ctx, who, SCRAP_SALE_RIGHT, await plantIdOf(ctx, sql`select plant_id from scrap_sales where id = ${saleId}`), 'cancel a Scrap Sale of this plant');
      return this.scrap.cancel(ctx, 'sale', saleId, body?.reason);
    });
    return oldOk(`${out.number} cancelled`, mongoIds(out));
  }
}

/**
 * Work in process between the steps (read from the floor's own records): the list (?tab= passed / withQc / rework /
 * rejected / outside, ?q=) with the totals by the process the work waits for, by QC and by job worker
 */
@CompatController('wip')
export class CompatWipController {
  constructor(private readonly db: DbService, private readonly wip: WipService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Work in process', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.wip.list(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }
}
