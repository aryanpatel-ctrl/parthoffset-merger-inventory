import { Body, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { floorPeople, items, machines, mrLines, reasons, shifts, tools } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DowntimeService } from '../../../modules/manufacturing/downtime.service';
import { EntryInput, OperationCardService } from '../../../modules/manufacturing/operation-card.service';
import { ProductionReceiptService } from '../../../modules/manufacturing/production-receipt.service';
import { ReworkService } from '../../../modules/manufacturing/rework.service';
import { MachinePlanningService } from '../../../modules/manufacturing/machine-planning.service';
import { MachineScreenService } from '../../../modules/manufacturing/machine-screen.service';
import { OPC } from '../../../modules/manufacturing/production-job.service';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { listAsk } from './list-ask';
import { dateRangeOf } from '../../../common/list-filters';
import { sendXlsx, XlsxColumn } from '../../../integration/excel/xlsx';

type CardRow = Awaited<ReturnType<OperationCardService['list']>>['data'][number];
const day = (d: Date | string | null) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') : '');
/** The Operation Cards list's columns in its Excel file */
const CARD_SHEET: XlsxColumn<CardRow>[] = [
  { header: 'Card', value: 'number' }, { header: 'Job', value: 'jobNumber' }, { header: 'Step', value: 'seq' }, { header: 'Operation', value: 'label' },
  { header: 'Status', value: (r) => String(r.status).replace(/_/g, ' ') }, { header: 'Machine', value: 'machineName' }, { header: 'Unit', value: 'unitIn' },
  { header: 'Planned', value: 'plannedIn' }, { header: 'Good', value: 'good' }, { header: 'Waste', value: 'waste' },
  { header: 'Planned start', value: (r) => day(r.plannedStart) }, { header: 'Planned end', value: (r) => day(r.plannedEnd) },
];
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';

const READ = 'jobcardgenerate_read';
const ENTER = 'jobcardgenerate_update';
const NOT_FOUND = 'Operation Card not found';
type Body = Record<string, unknown> | undefined;

/**
 * Operation Cards (backend/docs/manufacturing-erp-flow.md F4; ERPNext: the Job Card list and form): each step of a job in
 * production, its entries typed at a desk. Read with jobcardgenerate_read, entered and reversed with jobcardgenerate_update,
 * at the card's plant
 */
@CompatController('operation-cards')
export class CompatOperationCardsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly cards: OperationCardService, private readonly downtime: DowntimeService, private readonly rework: ReworkService, private readonly receipts: ProductionReceiptService, private readonly planning: MachinePlanningService, private readonly screen: MachineScreenService) {}

  private async plantIdsOf(ctx: Parameters<Parameters<typeof readAs>[2]>[0], who: Principal, query: Record<string, unknown>) {
    return query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
  }

  /**
   * ?status= open, work_in_progress, on_hold, completed, cancelled (none: all but cancelled), ?machineId=, ?q=, paging; or the Job Sheet style
   * list's words (owner 2026-11-17: ?search=, its tab as ?filter= on opcStatus, ?sort=)
   */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const { page, limit } = oldPaging(query, 25);
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      const r = await this.cards.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), ...listAsk(query, 'opcStatus'), machineId, page, limit, range: dateRangeOf(query) });
      return { data: r.data, pagination: r.pagination, machines: r.machines };
    });
    return oldOk('Operation Cards', mongoIds(out));
  }

  /** The list as an Excel file: the same tab, machine, search, dates and sort, every row */
  @Get('export')
  @RequirePermission(READ)
  async export(@Auth() who: Principal, @Query() query: Record<string, unknown>, @Res() res: Response) {
    const rows = await readAs(this.db, who, async (ctx) => {
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return (await this.cards.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), ...listAsk(query, 'opcStatus'), machineId, range: dateRangeOf(query), all: true })).data;
    });
    await sendXlsx(res, 'OperationCards.xlsx', CARD_SHEET, rows, { sheetName: 'Operation Cards' });
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const machineId = textOf(query.machineId) ? await platformId(ctx.tx, machines, query.machineId, 'Machine not found') : null;
      return (await this.cards.list(ctx, { plantIds: await this.plantIdsOf(ctx, who, query), machineId, q: textOf(query.q), limit: 1, range: dateRangeOf(query) })).counts;
    });
    return oldOk('Operation Card counts', out);
  }

  @Get(':id')
  @RequirePermission(READ)
  async card(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Operation Card', mongoIds(await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, READ, NOT_FOUND);
      // Its downtime (F9): the machine stopped while it ran
      // Its job work challans (an outside step)
      const challans = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`select c.id, d.number, d.status from job_work_challans c join documents d on d.id = c.id where c.opc_id = ${uuid} order by c.created_at`)).rows;
      // Its corrective cards (F11: rework at this step)
      const correctives = (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`select o.id, d.number, d.status from operation_cards o join documents d on d.id = o.id where o.corrects_id = ${uuid} order by o.created_at`)).rows;
      // Its in-process quality checks (J5)
      // Each check's count (QC by quantity, owner 2026-12-13) and its rejected pieces' live Rejection Note
      // Quality Hold (owner 2026-12-14): what it put on hold, why, and whether a live later check decided it
      // Its rework (owner 2026-12-15): started (Start rework, or a whole-check note made before) and its rework card
      const qualityChecks = (await ctx.tx.execute<{ id: string; number: string; status: string; result: string; accepted: number | null; rejected: number | null; rework: number | null; on_hold: number | null; hold_reason: string | null; hold_open: boolean; note_id: string | null; note_number: string | null; note_status: string | null; rework_started: boolean; rework_card_id: string | null; rework_card_number: string | null }>(sql`
        select q.id, d.number, d.status, q.result, q.accepted::float8 as accepted, q.rejected::float8 as rejected, q.rework::float8 as rework, q.on_hold::float8 as on_hold, q.hold_reason,
          rw.id is not null as rework_started, rw.corrective_id as rework_card_id, (select x.number from documents x where x.id = rw.corrective_id) as rework_card_number,
          (q.on_hold is not null and d.status <> 'cancelled' and not exists (select 1 from process_quality_checks h join documents hd on hd.id = h.id where h.hold_of = q.id and hd.status <> 'cancelled')) as hold_open,
          n.id as note_id, nd.number as note_number, nd.status as note_status
        from process_quality_checks q join documents d on d.id = q.id
        left join lateral (select n.id from rejection_notes n join documents x on x.id = n.id where n.check_id = q.id and x.status <> 'cancelled' and n.part is distinct from 'rework' limit 1) n on true
        left join lateral (select n.id, n.corrective_id from rejection_notes n join documents x on x.id = n.id where n.check_id = q.id and x.status <> 'cancelled' and n.part is distinct from 'rejected' limit 1) rw on true
        left join documents nd on nd.id = n.id
        where q.opc_id = ${uuid} order by q.created_at desc`)).rows
        .map(({ note_id: noteId, note_number: noteNumber, note_status: noteStatus, on_hold: onHold, hold_reason: holdReason, hold_open: holdOpen, rework_started: reworkStarted, rework_card_id: reworkCardId, rework_card_number: reworkCardNumber, ...q }) => ({ ...q, onHold, holdReason, holdOpen, noteId, noteNumber, noteStatus, reworkStarted, reworkCardId, reworkCardNumber }));
      return { ...(await this.cards.get(ctx, uuid)), downtime: await this.downtime.ofOperationCard(ctx, uuid), challans, correctives, qualityChecks };
    })));
  }

  /** What the entry form offers: shifts, machines, people, waste reasons, the job's floor stock */
  @Get(':id/entry-form')
  @RequirePermission(READ)
  async entryForm(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Entry form', mongoIds(await readAs(this.db, who, async (ctx) => this.cards.entryForm(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, READ, NOT_FOUND)))));
  }

  /** An entry: { entryDate, shiftId, machineId, operatorId, crewIds, makeReadyMinutes, runningMinutes, good, waste: [{ phase, reasonId, quantity }], final, notAccountedReasonId, overWasteReasonId, materials: [{ mrLineId, quantity }], note } */
  @Post(':id/entries')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async addEntry(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      return this.cards.addEntry(ctx, uuid, await this.entryOf(ctx, body), { once: true });
    });
    return oldOk(`${done.number}: entry saved`, mongoIds(done));
  }

  /** An entry's fields from the body, the old ids made the platform's */
  private async entryOf(ctx: Parameters<Parameters<typeof runAs>[2]>[0], body: Body): Promise<EntryInput> {
    const b = body ?? {};
    const ref = async <T extends Parameters<typeof platformId>[1]>(table: T, v: unknown, what: string) => (textOf(v) ? platformId(ctx.tx, table, v, `${what} not found`) : null);
    const waste = Array.isArray(b.waste) ? b.waste as Record<string, unknown>[] : [];
    const materials = Array.isArray(b.materials) ? b.materials as Record<string, unknown>[] : [];
    return {
      entryDate: textOf(b.entryDate) || null,
      shiftId: await ref(shifts, b.shiftId, 'Shift'),
      machineId: await ref(machines, b.machineId, 'Machine'),
      operatorId: await ref(floorPeople, b.operatorId, 'Operator'),
      crewIds: Array.isArray(b.crewIds) ? await Promise.all((b.crewIds as unknown[]).map((c) => platformId(ctx.tx, floorPeople, c, 'Crew member not found'))) : [],
      makeReadyMinutes: b.makeReadyMinutes === undefined || b.makeReadyMinutes === '' ? null : Number(b.makeReadyMinutes),
      runningMinutes: b.runningMinutes === undefined || b.runningMinutes === '' || b.runningMinutes === null ? null : Number(b.runningMinutes),
      // ERPNext's Time Log: From Time and To Time (0237)
      fromTime: textOf(b.fromTime) || null, toTime: textOf(b.toTime) || null,
      good: Number(b.good ?? 0),
      waste: await Promise.all(waste.map(async (w) => ({ phase: textOf(w.phase), reasonId: (await ref(reasons, w.reasonId, 'Waste reason')) ?? undefined, quantity: Number(w.quantity) }))),
      final: b.final === true,
      notAccountedReasonId: await ref(reasons, b.notAccountedReasonId, 'Reason'),
      overWasteReasonId: await ref(reasons, b.overWasteReasonId, 'Reason'),
      overWasteReasonCode: textOf(b.overWasteReasonCode) || null,
      materials: await Promise.all(materials.map(async (m) => ({ mrLineId: (await ref(mrLines, m.mrLineId, 'MR line')) ?? undefined, quantity: Number(m.quantity) }))),
      note: textOf(b.note) || null,
      subOperation: textOf(b.subOperation) || null,
    };
  }

  /**
   * Ask the store for the job's floor items the Production Floor lacks (owner 2026-11-23): a draft Store → Floor
   * transfer the store moves; who makes the entries asks. Answers the drafts and the entry form as it stands now
   */
  @Post(':id/ask-store')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async askStore(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.cards.askStore(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND)));
    return oldOk(`Asked the store: ${done.transfers.map((t) => t.number).join(', ')}`, mongoIds(done));
  }

  /** A kept tool (Spot UV's film) chosen on the card while the step is not completed: { toolId } */
  @Post(':id/tool')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async chooseTool(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      return this.cards.chooseTool(ctx, uuid, await platformId(ctx.tx, tools, body?.toolId, 'Tool not found'));
    });
    return oldOk(`${done.number}: tool chosen`, mongoIds(done));
  }

  /** The job's raw material (owner 2026-12-04, the card's Raw material tab): per material, per step, the extra asked, the returns */
  @Get(':id/raw-material')
  @RequirePermission(READ)
  async rawMaterial(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Raw material', mongoIds(await readAs(this.db, who, async (ctx) => this.cards.rawMaterial(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, READ, NOT_FOUND)))));
  }

  /** How much more to ask (owner 2026-12-13): ?itemId=&setup= — the suggestion, the free stock and what is uncovered */
  @Get(':id/ask-material-form')
  @RequirePermission(READ)
  async askMaterialForm(@Auth() who: Principal, @Param('id') id: string, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, READ, NOT_FOUND);
      const itemId = textOf(query.itemId) ? await platformId(ctx.tx, items, query.itemId, 'Material not found') : null;
      return this.cards.askMaterialForm(ctx, uuid, { itemId, setup: query.setup });
    });
    return oldOk('How much more to ask', mongoIds(out));
  }

  /** More material for the job from this card: { itemId, quantity, why } — a supplementary MR, as a draft */
  @Post(':id/ask-material')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async askMaterial(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      const b = body ?? {};
      const itemId = textOf(b.itemId) ? await platformId(ctx.tx, items, b.itemId, 'Material not found') : undefined;
      return this.cards.askMaterial(ctx, who, uuid, { itemId, quantity: b.quantity, why: textOf(b.why) });
    });
    return oldOk(`${done.mr.number} made as a draft: submit it from its page`, mongoIds(done));
  }

  /** The latest entry reversed: { reason } */
  /** Correct the latest entry (owner 2026-12-13): { reason, ...the corrected entry's fields } */
  @Post(':id/correct')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async correct(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      return this.cards.correctLast(ctx, uuid, { reason: textOf(body?.reason), entry: await this.entryOf(ctx, body) });
    });
    return oldOk(`${done.number}: its latest entry is corrected`, mongoIds(done));
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async reverse(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.cards.reverseLast(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND), textOf(body?.reason)));
    return oldOk(`${done.number}: its latest entry is reversed`, mongoIds(done));
  }

  /** What its corrective card may be (ERPNext's dialog): { operations: the step's process and every Corrective Operation, forOperations: the step's process and its sub operations } */
  @Get(':id/corrective-options')
  @RequirePermission(READ)
  async correctiveOptions(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Corrective options', await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, READ, NOT_FOUND);
      return this.rework.correctiveOptions(ctx, uuid, (await this.cards.get(ctx, uuid)).operation);
    }));
  }

  /** A corrective Operation Card for rework at this step (F11): { quantity, operation?, forOperation?, machineId?, note } */
  @Post(':id/corrective')
  @HttpCode(201)
  @RequirePermission(ENTER)
  async corrective(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      const machineId = body?.machineId === undefined ? undefined : textOf(body.machineId) ? await platformId(ctx.tx, machines, body.machineId, 'Machine not found') : null;
      const made = await this.rework.corrective(ctx, uuid, { quantity: Number(body?.quantity), operation: textOf(body?.operation) || null, forOperation: textOf(body?.forOperation) || null, machineId, note: textOf(body?.note), reworksWaste: body?.reworksWaste === true });
      return this.cards.get(ctx, made.id);
    });
    return oldOk(`${done.number}: corrective card made`, mongoIds(done));
  }

  /** A rework card's reworked pieces received again (F11): { quantity, final?, receiptDate?, note? } */
  @Post(':id/rework-receipt')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async reworkReceipt(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.receipts.receiveRework(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND), {
      quantity: Number(body?.quantity ?? 0), final: body?.final === true, receiptDate: textOf(body?.receiptDate) || null, note: textOf(body?.note) || null,
    }));
    return oldOk(`${done.number}: ${done.cost.pieces} reworked pieces received`, mongoIds(done));
  }

  /** Booked by hand on its machine (F12): { start } (a local date and time) */
  @Post(':id/book')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async book(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.planning.bookCard(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND), { start: textOf(body?.start) || null }));
    return oldOk(`${done.number} booked: ${done.from.replace('T', ' ')} to ${done.to.replace('T', ' ')}`, mongoIds(done));
  }

  /** Its booking taken off */
  @Post(':id/unbook')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async unbook(@Auth() who: Principal, @Param('id') id: string) {
    await runAs(this.db, who, async (ctx) => this.planning.unbook(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND)));
    return oldOk('Booking taken off', null);
  }

  /** In house, chosen when it is opened Ready (owner 2026-12-03): kept, never asked again (Outward: the subcontracting-order/outward route) */
  @Post(':id/in-house')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async inHouse(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.cards.chooseInHouse(ctx, await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND)));
    return oldOk(`${done.number} runs in house`, mongoIds(done));
  }

  /** Handed over to the next operator, still running (owner 2026-12-03): { operatorId } */
  @Post(':id/hand-over')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async handOver(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      const operatorId = textOf(body?.operatorId) ? await platformId(ctx.tx, floorPeople, body?.operatorId, 'Operator not found') : '';
      return this.screen.handOver(ctx, uuid, operatorId);
    });
    return oldOk('Handed over', mongoIds(done));
  }

  /** Started (or resumed) on its machine, the machine screen's Start (F13): { operatorId?, runSize? (the input it runs on) } */
  @Post(':id/start')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async start(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      const operatorId = textOf(body?.operatorId) ? await platformId(ctx.tx, floorPeople, body?.operatorId, 'Operator not found') : null;
      return this.screen.start(ctx, uuid, { operatorId, pauseOther: body?.pauseOther === true, runSize: body?.runSize === undefined || body?.runSize === '' ? null : (body?.runSize as number | string | null) });
    });
    return oldOk('Started', mongoIds(done));
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async pause(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    // { reasonId?, note? }: a downtime reason makes the machine down from now (a Downtime Entry), ended by Resume
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      const reasonId = textOf(body?.reasonId) ? await platformId(ctx.tx, reasons, body?.reasonId, 'Reason not found') : null;
      return this.screen.pause(ctx, uuid, { reasonId, note: textOf(body?.note) || null });
    });
    return oldOk('Paused', mongoIds(done));
  }

  /** Completed for now: its run becomes its entry (the entry's fields, its minutes measured unless given) */
  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission(ENTER)
  async complete(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, OPC, ENTER, NOT_FOUND);
      return this.screen.complete(ctx, uuid, await this.entryOf(ctx, body));
    });
    return oldOk(`${done.number}: entry saved`, mongoIds(done));
  }
}
