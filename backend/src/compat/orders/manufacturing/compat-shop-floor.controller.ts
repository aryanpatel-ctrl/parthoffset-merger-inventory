import { FilesService } from '../../../integration/files/files.service';
import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import { floorPeople, machines, mrLines, operatorReports, ordersReceived, plants, shifts, workOrderExtras, workOrderHandovers, workOrderMakeReadyUses, workOrderQcDecisions } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { EXTRA_RIGHT, FLOOR_RIGHT, QC_RIGHT, WORK_ORDER } from '../../../modules/manufacturing/manufacturing-types';
import { FloorMaterialService } from '../../../modules/manufacturing/floor-material.service';
import { OperatorLinkService } from '../../../modules/manufacturing/operator-link.service';
import { OutboundService } from '../../../integration/messaging/outbound.service';
import { SheetFlowService } from '../../../modules/manufacturing/sheet-flow.service';
import { ShopFloorService } from '../../../modules/manufacturing/shop-floor.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readInPlants, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const FLOOR = FLOOR_RIGHT;
const NOT_FOUND = 'Work Order not found';
type Body = Record<string, unknown> | undefined;
const firstSheetOf = (body: Body) => (body?.firstSheet && typeof body.firstSheet === 'object' ? body.firstSheet as Record<string, unknown> : null);
const idOr = async (tx: Parameters<typeof platformId>[0], table: Parameters<typeof platformId>[1], v: unknown, notFound: string) => (v ? platformId(tx, table, String(v), notFound) : null);

/**
 * The Shop Floor (manufacturing step 8): every operation of the released and running work orders (?tab= ready / waiting /
 * running / done), the same by work order and one work order's board, one operation's console, and its buttons: start, pause, resume, an output entry (and its cancel),
 * finish, floor supply. Read with jobcardgenerate_read; run with workOrder_floor
 */
@CompatController('shop-floor')
export class CompatShopFloorController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly files: FilesService, private readonly floor: ShopFloorService, private readonly material: FloorMaterialService,
    private readonly flow: SheetFlowService, private readonly phone: OperatorLinkService, private readonly outbound: OutboundService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Shop Floor', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.floor.list(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Shop Floor counts', await readInPlants(this.db, who, READ, (ctx) => this.floor.counts(ctx)));
  }

  /** The Shop Floor's work orders (one row each, its operations counted by where they stand): ?tab= ready / waiting / running / done, ?q= */
  @Get('work-orders')
  @RequirePermission(READ)
  async orders(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('Shop Floor', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.floor.orders(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }

  @Get('work-orders/counts')
  @RequirePermission(READ)
  async orderCounts(@Auth() who: Principal) {
    return oldOk('Shop Floor counts', await readInPlants(this.db, who, READ, (ctx) => this.floor.orderCounts(ctx)));
  }

  /** One work order's operations as a board: cards in Waiting / Ready / Running / Done */
  @Get('board/:id')
  @RequirePermission(READ)
  async board(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Shop Floor board', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => {
      const woId = await docOfType(ctx, id, WORK_ORDER, NOT_FOUND);
      const out = await this.floor.board(ctx, woId);
      // Who each operation was given to on the phone (owner 2026-12-26), before it starts
      const given = await this.phone.givenOf(ctx, woId);
      return { ...out, cards: out.cards.map((c) => ({ ...c, givenTo: given.get(c.seq) ?? null })) };
    })));
  }

  /** In-process QC's queue (the In-process QC page): ?tab= waiting / held / rework / done, ?q= */
  @Get('qc-queue')
  @RequirePermission(READ)
  async qcQueue(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { q, statuses } = listAsk(query, 'tab');
    return oldOk('In-process QC', mongoIds(await readInPlants(this.db, who, READ, (ctx) => this.floor.qcQueue(ctx, { tab: statuses[0] ?? textOf(query.tab) ?? null, q, page, limit }))));
  }

  /** An employee's own link, wherever their job stands (Master › Employees): copied, or stopped for a lost phone */
  @Post('operators/:personId/copy-link')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async copyLink(@Auth() who: Principal, @Param('personId') personId: string) {
    return oldOk('Link', await runAs(this.db, who, async (ctx) => this.phone.copy(ctx, await this.personOf(ctx, who, personId))));
  }

  @Post('operators/:personId/stop-link')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async stopLink(@Auth() who: Principal, @Param('personId') personId: string) {
    await runAs(this.db, who, async (ctx) => this.phone.stop(ctx, await this.personOf(ctx, who, personId)));
    return oldOk('Link stopped', null);
  }

  private async personOf(ctx: Ctx, who: Principal, personId: string) {
    const id = await platformId(ctx.tx, floorPeople, personId, 'Employee not found');
    const [p] = await ctx.tx.select({ plantId: floorPeople.plantId, companyId: plants.companyId }).from(floorPeople).innerJoin(plants, eq(plants.id, floorPeople.plantId)).where(eq(floorPeople.id, id)).limit(1);
    if (!p) throw new DomainError('Employee not found', 404);
    assertCan(who, FLOOR, p, 'work with their phone link');
    return id;
  }

  @Get(':id/:seq')
  @RequirePermission(READ)
  async console(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Operation', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.floor.console(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND), Number(seq)))));
  }

  /** The operator's phone (owner 2026-12-26): who has it, their link, what they told */
  @Get(':id/:seq/operator')
  @RequirePermission(READ)
  async operator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Operator', mongoIds(await readInPlants(this.db, who, READ, async (ctx) => this.phone.panel(ctx, await docOfType(ctx, id, WORK_ORDER, NOT_FOUND), Number(seq)))));
  }

  /** Send to operator { personId, resend? }: the job shows on their link; the link goes on WhatsApp the first time */
  @Post(':id/:seq/operator/send')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async sendOperator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const woId = await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND);
      const sent = await this.phone.send(ctx, woId, Number(seq), { personId: await idOr(ctx.tx, floorPeople, body?.personId, 'Operator not found'), resend: body?.resend }, await this.outbound.whatsappOff(ctx));
      return { sent, panel: await this.phone.panel(ctx, woId, Number(seq)) };
    });
    return oldOk(out.sent.message, mongoIds(out.panel));
  }

  /** The holder's link, to copy (Send to operator first) */
  @Post(':id/:seq/operator/copy')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async copyOperator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Link', await runAs(this.db, who, async (ctx) => this.phone.copy(ctx, await this.holderOf(ctx, who, id, seq))));
  }

  /** The holder's link stopped (a lost phone): it opens nothing any more */
  @Post(':id/:seq/operator/stop')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async stopOperator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    await runAs(this.db, who, async (ctx) => this.phone.stop(ctx, await this.holderOf(ctx, who, id, seq)));
    return oldOk('Link stopped', null);
  }

  private async holderOf(ctx: Ctx, who: Principal, id: string, seq: string) {
    const { holder } = await this.phone.panel(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq));
    if (!holder) throw new DomainError('Send it to an operator first', 409);
    return holder.id;
  }

  /** What the operator told, answered { answer: damaged | ready (a tool), recheck (a rejected first sheet), returned | none (material left) } */
  @Post(':id/:seq/operator/reports/:reportId')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async answerOperator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Param('reportId') reportId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const woId = await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND);
      await this.phone.answer(ctx, woId, Number(seq), await platformId(ctx.tx, operatorReports, reportId, 'Report not found'), body?.answer);
      return this.floor.console(ctx, woId, Number(seq));
    });
    return oldOk('Saved', mongoIds(out));
  }

  /** Finished on the phone by mistake: back to the operator, who counts or finishes it again */
  @Post(':id/:seq/operator/back')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async backOperator(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.operatorNotDone(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq)));
    return oldOk('Back to the operator', mongoIds(out));
  }

  /**
   * Started { wayReason? (another machine than planned), machineId?, operatorId, shiftId?, firstSheet?: { inspectorId,
   * points: [{ parameter, value }], note? } (its first sheet's QC, when its process asks it) }: in house or outside was
   * decided on the Shop Floor
   */
  @Post(':id/:seq/start')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async start(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.start(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), {
      wayReason: body?.wayReason,
      machineId: await idOr(ctx.tx, machines, body?.machineId, 'Machine not found'),
      operatorId: await idOr(ctx.tx, floorPeople, body?.operatorId, 'Operator not found'),
      helperIds: (await Promise.all((Array.isArray(body?.helperIds) ? body.helperIds as unknown[] : []).map((h) => idOr(ctx.tx, floorPeople, h, 'Helper not found')))).filter((h): h is string => !!h),
      shiftId: await idOr(ctx.tx, shifts, body?.shiftId, 'Shift not found'),
      firstSheet: firstSheetOf(body) ? {
        inspectorId: await idOr(ctx.tx, floorPeople, firstSheetOf(body)?.inspectorId, 'Inspector not found'),
        points: Array.isArray(firstSheetOf(body)?.points) ? firstSheetOf(body)?.points as { parameter?: unknown; value?: unknown }[] : [], note: firstSheetOf(body)?.note,
      } : null,
    }));
    return oldOk(`${out.op.label} started`, mongoIds(out));
  }

  // ---------------------------------------------------------------- Make Ready, Production and the count (owner 2026-12-28)

  private step(who: Principal, id: string, seq: string, work: (ctx: Ctx, woId: string, seq: number) => ReturnType<ShopFloorService['console']>, right = FLOOR) {
    return runAs(this.db, who, async (ctx) => work(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, right, NOT_FOUND), Number(seq)));
  }

  /** Sheets its Make Ready used { category?: good | sorting | scrap, quantity, fromSeq? (scrap: the operation it is of) } */
  @Post(':id/:seq/make-ready/uses')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async use(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    return oldOk('Sheets used', mongoIds(await this.step(who, id, seq, (ctx, woId, n) => this.flow.use(ctx, woId, n, { category: body?.category, quantity: body?.quantity, fromSeq: body?.fromSeq, fromWoId: body?.fromWoId }))));
  }

  @Post(':id/:seq/make-ready/uses/:useId/remove')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async unuse(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Param('useId') useId: string) {
    return oldOk('Taken off', mongoIds(await this.step(who, id, seq, async (ctx, woId, n) => this.flow.unuse(ctx, woId, n, await platformId(ctx.tx, workOrderMakeReadyUses, useId, 'Those sheets are not on this Make Ready')))));
  }

  /** Its plate or die checked OK */
  @Post(':id/:seq/make-ready/tools-ok')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async toolsOk(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Checked', mongoIds(await this.step(who, id, seq, (ctx, woId, n) => this.flow.toolsOk(ctx, woId, n))));
  }

  /** Stopped { uses?: [{ category, quantity, fromSeq? }] (all the sheets it used) } */
  @Post(':id/:seq/make-ready/stop')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async stopMakeReady(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    return oldOk('Make Ready stopped', mongoIds(await this.step(who, id, seq, (ctx, woId, n) => this.flow.stopMakeReady(ctx, woId, n, { uses: body?.uses }))));
  }

  @Post(':id/:seq/production/start')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async startProduction(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Production started', mongoIds(await this.step(who, id, seq, (ctx, woId, n) => this.flow.startProduction(ctx, woId, n))));
  }

  @Post(':id/:seq/production/stop')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async stopProduction(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    return oldOk('Production stopped', mongoIds(await this.step(who, id, seq, (ctx, woId, n) => this.flow.stopProduction(ctx, woId, n))));
  }

  /** What came out { good, sorting, scrap, waste (on pieces), orders?: [{ orderId, good, sorting, waste }] (Blanking), materials?, note?, scanId? } */
  @Post(':id/:seq/count')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async count(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await this.step(who, id, seq, async (ctx, woId, n) => {
      const materials = [];
      for (const m of Array.isArray(body?.materials) ? body.materials as { mrLineId?: unknown; quantity?: unknown }[] : []) materials.push({ mrLineId: await platformId(ctx.tx, mrLines, String(m?.mrLineId ?? ''), 'Material line not found'), quantity: m?.quantity });
      const orders = [];
      for (const o of Array.isArray(body?.orders) ? body.orders as { orderId?: unknown; good?: unknown; sorting?: unknown; waste?: unknown }[] : []) orders.push({ ...o, orderId: await platformId(ctx.tx, ordersReceived, String(o?.orderId ?? ''), 'Sales order not found') });
      return this.flow.count(ctx, woId, n, { scanId: body?.scanId, good: body?.good, sorting: body?.sorting, scrap: body?.scrap, reusable: body?.reusable, finalScrap: body?.finalScrap, reusableReason: body?.reusableReason, scrapReason: body?.scrapReason, waste: body?.waste, note: body?.note, materials, orders });
    });
    return oldOk(`${out.op.label} counted${out.run?.status === 'done' ? ' and finished' : ': QC checks it next'}`, mongoIds(out));
  }

  /** Blanking's Sorting pieces of one sales order checked { orderId, good, reason? (a QC reject reason's code, when some are bad), note? } */
  @Post(':id/:seq/sorting')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async sorting(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await this.step(who, id, seq, async (ctx, woId, n) => this.flow.sorted(ctx, woId, n, { orderId: await platformId(ctx.tx, ordersReceived, String(body?.orderId ?? ''), 'Sales order not found'), good: body?.good, reason: body?.reason, note: body?.note }), QC_RIGHT);
    return oldOk('Sorting pieces checked', mongoIds(out));
  }

  /** Paused { reason: a downtime reason's code, note? } */
  @Post(':id/:seq/pause')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async pause(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.pause(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), { reason: body?.reason, note: body?.note }));
    return oldOk(`${out.op.label} paused`, mongoIds(out));
  }

  /** Stopped because its order is on hold (owner 2027-01-02) { note? } */
  @Post(':id/:seq/hold-stopped')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async holdStopped(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.holdStopped(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), { note: body?.note }));
    return oldOk(`${out.op.label} stopped`, mongoIds(out));
  }

  @Post(':id/:seq/resume')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async resume(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.resume(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq)));
    return oldOk(`${out.op.label} running again`, mongoIds(out));
  }

  /** An output entry { good, waste, wasteReason?, note?, operatorId?, shiftId?, materials?: [{ mrLineId, quantity }] } */
  @Post(':id/:seq/entries')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async record(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const given = Array.isArray(body?.materials) ? body.materials as { mrLineId?: unknown; quantity?: unknown }[] : [];
      const materials = [];
      for (const m of given) materials.push({ mrLineId: await platformId(ctx.tx, mrLines, String(m?.mrLineId ?? ''), 'Material line not found'), quantity: m?.quantity });
      return this.floor.record(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), {
        scanId: body?.scanId, good: body?.good, run: body?.run, waste: body?.waste, wasteReason: body?.wasteReason, note: body?.note, materials,
        operatorId: await idOr(ctx.tx, floorPeople, body?.operatorId, 'Operator not found'),
        shiftId: await idOr(ctx.tx, shifts, body?.shiftId, 'Shift not found'),
      });
    });
    const e = out.entries.at(-1);
    if ('repeated' in out && out.repeated) return oldOk(`Entry ${out.repeated} was recorded with that scan already: nothing posted again`, mongoIds(out));
    return oldOk(`Entry ${e?.entryNo ?? ''} recorded: ${e?.good ?? 0} good, ${e?.waste ?? 0} waste ${out.op.outUnit}`, mongoIds(out));
  }

  /** Extra material asked (step 12) { mrLineId, quantity (its stock unit), reason, entryNo? (the entry that spoiled it) } */
  @Post(':id/:seq/extras')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async askExtra(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.material.ask(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), {
      mrLineId: await idOr(ctx.tx, mrLines, body?.mrLineId, 'Material line not found'), quantity: body?.quantity, reason: body?.reason, entryNo: body?.entryNo,
    }));
    return oldOk('Extra material asked: it waits for approval', mongoIds(out));
  }

  /** An extra ask approved { quantity? (all asked by default), note? }: its MR line asks more; a store line's draft issue slip is made */
  @Post(':id/:seq/extras/:extraId/approve')
  @HttpCode(200)
  @RequirePermission(EXTRA_RIGHT)
  async approveExtra(@Auth() who: Principal, @Param('id') id: string, @Param('extraId') extraId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.material.approve(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, EXTRA_RIGHT, NOT_FOUND),
      await platformId(ctx.tx, workOrderExtras, extraId, 'Extra material ask not found'), { quantity: body?.quantity, note: body?.note }));
    return oldOk('Extra material approved', mongoIds(out));
  }

  /** An extra ask rejected { note } */
  @Post(':id/:seq/extras/:extraId/reject')
  @HttpCode(200)
  @RequirePermission(EXTRA_RIGHT)
  async rejectExtra(@Auth() who: Principal, @Param('id') id: string, @Param('extraId') extraId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.material.reject(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, EXTRA_RIGHT, NOT_FOUND),
      await platformId(ctx.tx, workOrderExtras, extraId, 'Extra material ask not found'), { note: body?.note }));
    return oldOk('Extra material rejected', mongoIds(out));
  }

  /** Unused store material back { returnDate?, lines: [{ mrLineId, quantity, returnTo: stock | quarantine, reason }] } */
  @Post(':id/:seq/return')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async returnUnused(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const given = Array.isArray(body?.lines) ? body.lines as { mrLineId?: unknown; quantity?: unknown; returnTo?: unknown; reason?: unknown }[] : [];
      const lines = [];
      for (const l of given) lines.push({ mrLineId: await platformId(ctx.tx, mrLines, String(l?.mrLineId ?? ''), 'Material line not found'), quantity: l?.quantity, returnTo: textOf(l?.returnTo) ?? undefined, reason: l?.reason });
      return this.material.returnUnused(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), { returnDate: textOf(body?.returnDate) ?? null, lines });
    });
    return oldOk('Unused material back', mongoIds(out));
  }

  /** The shift handed over { toOperatorId, toShiftId?, meterReading?, note?, counts: [{ mrLineId, counted }] } */
  @Post(':id/:seq/handover')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async handover(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const given = Array.isArray(body?.counts) ? body.counts as { mrLineId?: unknown; counted?: unknown }[] : [];
      const counts = [];
      for (const c of given) counts.push({ mrLineId: await platformId(ctx.tx, mrLines, String(c?.mrLineId ?? ''), 'Material line not found'), counted: c?.counted });
      return this.material.handover(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), {
        toOperatorId: await idOr(ctx.tx, floorPeople, body?.toOperatorId, 'Operator not found'), toShiftId: await idOr(ctx.tx, shifts, body?.toShiftId, 'Shift not found'),
        meterReading: body?.meterReading, note: body?.note, counts,
      });
    });
    const h = out.material.handovers[0];
    return oldOk(h?.status === 'open' ? 'Handed over with a difference: it waits to be resolved' : 'Handed over: the counts match', mongoIds(out));
  }

  /** A handover difference resolved { resolution: found | lost, note } */
  @Post(':id/:seq/handovers/:handoverId/resolve')
  @HttpCode(200)
  @RequirePermission(EXTRA_RIGHT)
  async resolveHandover(@Auth() who: Principal, @Param('id') id: string, @Param('handoverId') handoverId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.material.resolve(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, EXTRA_RIGHT, NOT_FOUND),
      await platformId(ctx.tx, workOrderHandovers, handoverId, 'Handover not found'), { resolution: body?.resolution, note: body?.note }));
    return oldOk('Handover difference resolved', mongoIds(out));
  }

  /** Entry :no cancelled { reason } */
  @Post(':id/:seq/entries/:no/cancel')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async cancelEntry(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Param('no') no: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.cancelEntry(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), Number(no), textOf(body?.reason)));
    return oldOk(`Entry ${no} cancelled`, mongoIds(out));
  }

  /** Finished { reason?: a close-short reason's code when input is left, note? } */
  @Post(':id/:seq/finish')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async finish(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.finish(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq), { reason: body?.reason, note: body?.note }));
    return oldOk(`${out.op.label} finished`, mongoIds(out));
  }

  /** The photos sent with a QC record (JPEG data addresses), kept on the work order: their file ids */
  private async photos(ctx: Parameters<Parameters<typeof runAs>[2]>[0], woId: string, given: unknown): Promise<string[]> {
    const list = Array.isArray(given) ? given : [];
    if (list.length > 4) throw new DomainError('At most 4 photos on one QC record', 422);
    const pages = list.map((value, i) => {
      const m = typeof value === 'string' ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(value) : null;
      const content = m ? Buffer.from(m[1], 'base64') : null;
      if (!content || content.length < 4 || content[0] !== 0xff || content[1] !== 0xd8) throw new DomainError(`Photo ${i + 1} could not be read: take it again`, 422);
      if (content.length > 1_500_000) throw new DomainError(`Photo ${i + 1} is too large`, 422);
      return { fileName: `qc-photo-${i + 1}.jpg`, ext: '.jpg', content };
    });
    return (await this.files.keepFromLink(ctx, woId, pages)).map((f) => f.id);
  }

  /**
   * A QC record { kind: first_sheet | lot | recheck, entryNo? (a lot's), from? (a recheck's: held | rework), quantity?,
   * inspectorId, points: [{ parameter, value }], accepted?, held?, rework?, rejected?, sortingRejected? (a lot's Sorting),
   * cause? (QC rejection cause of the rejected, scrap at once), holdReason?, note? }
   */
  @Post(':id/:seq/qc')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async inspect(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const woId = await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, QC_RIGHT, NOT_FOUND);
      return this.floor.inspect(ctx, woId, Number(seq), {
      // Its evidence (0368): up to 4 photos (JPEG, made small on the screen), kept as files of the work order
      photoFileIds: await this.photos(ctx, woId, body?.photos),
      kind: body?.kind, entryNo: body?.entryNo, from: body?.from, quantity: body?.quantity,
      inspectorId: await idOr(ctx.tx, floorPeople, body?.inspectorId, 'Inspector not found'),
      points: Array.isArray(body?.points) ? body.points as { parameter?: unknown; value?: unknown }[] : [],
      accepted: body?.accepted, held: body?.held, rework: body?.rework, rejected: body?.rejected, holdReason: body?.holdReason, note: body?.note, sortingRejected: body?.sortingRejected, sortingFinal: body?.sortingFinal, scrapFinal: body?.scrapFinal, cause: body?.cause,
      });
    });
    const what = out.inspected.kind === 'first_sheet' ? 'First sheet' : out.inspected.kind === 'lot' ? 'Lot' : 'Recheck';
    return oldOk(`${what} QC saved: ${out.inspected.words || out.inspected.result}`, mongoIds(out));
  }

  /**
   * QC's decision on a lot's rejected sheets (owner 2026-12-26) { entryNo, quantity? (all rejected not decided yet),
   * sorted?, useAsIs?, rework?, scrap?, cause (QC rejection cause code), concession? (why used as is), note? }
   */
  @Post(':id/:seq/qc/decision')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async decide(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.decide(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, QC_RIGHT, NOT_FOUND), Number(seq), {
      entryNo: body?.entryNo, quantity: body?.quantity, sorted: body?.sorted, useAsIs: body?.useAsIs, rework: body?.rework, scrap: body?.scrap, scrapFinal: body?.scrapFinal,
      cause: body?.cause, concession: body?.concession, customerBy: body?.customerBy, customerOn: body?.customerOn, note: body?.note,
    }));
    return oldOk(`Rejected decided: ${out.decided.words}`, mongoIds(out));
  }

  /** A decision on rejected sheets cancelled { reason }: they wait for a decision again */
  @Post(':id/:seq/qc/decision/:decisionId/cancel')
  @HttpCode(200)
  @RequirePermission(QC_RIGHT)
  async cancelDecision(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string, @Param('decisionId') decisionId: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.cancelDecision(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, QC_RIGHT, NOT_FOUND), Number(seq),
      await platformId(ctx.tx, workOrderQcDecisions, decisionId, 'Decision not found'), body?.reason));
    return oldOk('Decision cancelled: the rejected wait for a decision again', mongoIds(out));
  }

  /** The floor items it still needs brought from the store: a draft Store → Floor transfer */
  @Post(':id/:seq/floor-supply')
  @HttpCode(200)
  @RequirePermission(FLOOR)
  async floorSupply(@Auth() who: Principal, @Param('id') id: string, @Param('seq') seq: string) {
    const out = await runAs(this.db, who, async (ctx) => this.floor.floorSupply(ctx, await ownedDoc(this.docs, ctx, who, id, WORK_ORDER, FLOOR, NOT_FOUND), Number(seq)));
    return oldOk(`${out.transfers.map((t) => t.number).filter(Boolean).join(', ') || 'A transfer'} asked of the store`, mongoIds(out));
  }
}
