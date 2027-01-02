import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { qualified } from '../../db/sql-helpers';
import {
  documents, floorPeople, holdStops, items, machines, operatorJobs, operatorReports, reasons, scheduleSlots, shifts, stockBalances, storageLocations, toolReservations, tools, workOrderOutputMaterials, workOrderOutputs,
  workOrderMakeReadyUses, workOrderReceipts, workOrderRunPauses, workOrderRunPhases, workOrderRuns, workOrders, jobWorkReceipts } from '../../db/schema';
import { FloorPeopleService } from '../masters/floor-people.service';
import { MachinesService } from '../masters/machines.service';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { ToolsService } from '../masters/tools.service';
import { unitsOf } from '../masters/unit-views';
import { FloorTopUpService } from '../stock/floor-top-up.service';
import { BATCH_ROOT_JOIN, BATCH_USABLE } from '../stock/reservation.service';
import { MrService } from '../stock/mr.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { conditionLabel, TOOL_MOVES, ToolMove } from '../masters/domain/tool-cycle';
import { machineFitWhy, OPERATION_TOOLS } from './domain/schedule-rules';
import { jobAskOf } from './job-ask';
import { JobDetailsService } from './job-details.service';
import { defaultUse, inputFor, inputReady, PHASE_WORDS, startWhy } from './domain/shop-floor-rules';
import { ReusableWasteService } from './reusable-waste.service';
import { Category, leftAfter, makesPieces, NO_SHEETS, openingOf, perUnit, setupTakes, Sheets, totalOf, wastedIn, workedSeconds } from './domain/sheet-flow-rules';
import { BLANKING } from './domain/job-plan-rules';
import { Forecast, forecastOf } from './domain/forecast-rules';
import { assertOrdersNotHeld, orderHeld } from './order-holds';
import { holdNow, holdReasonId, stopSince } from './hold-stops';
import { DecideInput, InspectInput, InProcessQcService, OpQc, QueueRow } from './in-process-qc.service';
import { atWorkersAfter, dryingBefore } from './between-steps';
import { USE_AS_IS_CUSTOMER_OK, COLOURS_OVER_PRESS, FIRST_SHEET_AT_START, SHEET_FLOW, START_WAITS_FOR_FLOOR, WORK_ORDER } from './manufacturing-types';
import { BACK_FROM_OUT, extrasOf, forwardTo, handoversOf, qcOpsOf, machineDownOf, openJobWorkOf, outsideOf, REJECTED, rejectedSheetsOf, runKey, runsOf, RunSummary, WITH_QC } from './shop-floor-reads';
import { stillToRun } from './domain/job-work-rules';
import { endsOf, ISSUING, WorkOrderService } from './work-order.service';

type View = Awaited<ReturnType<WorkOrderService['get']>>;
type Op = View['operations'][number];
type Line = NonNullable<View['mr']>['lines'][number];

/** An operation's planned part of a material line: the whole of it, or its share by input where the sales orders' own operations share it */
export const plannedOf = (view: View, l: Line, seq: number): number => {
  if (l.stepSeqs.length < 2) return l.planned;
  const inputs = view.operations.filter((o) => l.stepSeqs.includes(o.seq));
  const all = inputs.reduce((t, o) => t + o.inQty, 0);
  return all > 0 ? roundTo((l.planned * (inputs.find((o) => o.seq === seq)?.inQty ?? 0)) / all, 3) : l.planned;
};

/** firstSheet: its first sheet's QC at Start (the inspector, every check point), when its process asks it (owner 2026-12-25) */
/** The most helpers one operation takes */
const MAX_HELPERS = 10;
export interface StartInput { wayReason?: unknown; machineId?: string | null; operatorId?: string | null; helperIds?: string[] | null; shiftId?: string | null; firstSheet?: { inspectorId?: string | null; points?: { parameter?: unknown; value?: unknown }[]; note?: unknown } | null }
export interface PauseInput { reason?: unknown; note?: unknown }
/** An output entry: the good, and the sheets run (`run`, in the in unit: the waste is worked out) or the waste typed */
export interface EntryInput { scanId?: unknown; good?: unknown; run?: unknown; waste?: unknown; wasteReason?: unknown; note?: unknown; operatorId?: string | null; shiftId?: string | null; materials?: { mrLineId?: string; quantity?: unknown }[] }
export interface FinishInput { reason?: unknown; note?: unknown }

/** A whole count of sheets or pieces, 0 or more */
const countOf = (v: unknown, what: string): number => {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what} is a whole number, 0 or more`, 422);
  return n;
};
const noteOf = (v: unknown): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > 500) throw new DomainError('The note is at most 500 characters', 422);
  return t || null;
};
/** The tab a shop-floor row stands in */
const TABS = { schedule: ['To place', 'Placed'], ready: ['Ready'], waiting: ['Waiting'], running: ['Running', 'Paused'], done: ['Done'] } as const;
/** The work orders the Shop Floor shows (owner 2026-12-25: the Schedule Board is merged into it): to schedule, released, running */
const ON_THE_BOARD = ['ready_to_schedule', ...ISSUING];
/** A run going on, in any of its parts (owner 2026-12-28: Make Ready, Production, its count) */
const MOVING: string[] = ['Running', ...Object.values(PHASE_WORDS)];
const tabOf = (state: string) => (state === 'To place' || state === 'Placed' ? 'schedule' : state.startsWith('Waiting') || state === 'Not released' || state === 'Job work' ? 'waiting' : state.startsWith('Paused') ? 'running' : MOVING.includes(state) || state === 'At the job worker' || state === BACK_FROM_OUT || state === WITH_QC ? 'running' : state === 'Done' ? 'done' : 'ready');

/** Operations of one process side by side: the sales orders' own ones go on together after Blanking */
const together = <T extends { process: string }>(ops: T[]): T[][] => [...new Set(ops.map((o) => o.process))].map((p) => ops.filter((o) => o.process === p));
/** Where operations stand, in words: "5 Pasting: Running", or for several sales orders "Pasting: 3 Ready, 2 Running" */
const nowWords = (ops: { seq: number; label: string; process: string; state: string }[]) => together(ops).map((g) => (g.length === 1 ? `${g[0].seq} ${g[0].label}: ${g[0].state}`
  : `${g[0].process}: ${[...new Set(g.map((o) => o.state))].map((w) => `${g.filter((o) => o.state === w).length} ${w}`).join(', ')}`)).join('; ');

/**
 * The Shop Floor (manufacturing step 8; the 40-page PDF pages 10-11, tests 13-16). An operation of a released work order
 * is started in house once its readiness checks pass: its input is there (the first: its board issued into the job's
 * work in process; a later one: good output of those before it), its tools are ready (the die before die cutting), its
 * machine runs nothing else, its operator is authorised (Employees: machines and skills). Another machine than planned
 * says why. In house or outside is decided once, when it is placed on the Shop Floor (owner 2026-12-25): one placed
 * outside goes to its job worker, not here (Start greyed, saying so). At the start its reserved tools are issued to it.
 * It is paused with a downtime reason (Master › Reasons › Downtime) and resumed. Each output entry gives good and waste
 * (waste with its reason) and the material it used: the board from the job's work in process (Job consumption, SAP
 * 261), the inks, coatings and glue from the floor (each its MR line's issue, used at the step); by default the plan's
 * share of the input it used, changed by the operator. Finished once the ones before it are done and its input is
 * accounted for (what is left unused with a close-short reason): its tools go back to inspection. The work order is
 * Running from its first start. Job work comes with its own step
 */
/** Scrap a Make Ready may use: a process's reusable waste, of this job (woId null) or of another on the same sheet and board */
export interface ScrapLot { key: string; seq: number; woId: string | null; woNumber: string; label: string; made: number; there: number }

@Injectable()
export class ShopFloorService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly workOrders: WorkOrderService,
    private readonly mrs: MrService,
    private readonly ledger: StockLedgerService,
    private readonly floor: FloorTopUpService,
    private readonly tools: ToolsService,
    private readonly people: FloorPeopleService,
    private readonly settings: SettingsService,
    private readonly qc: InProcessQcService,
    private readonly details: JobDetailsService,
    private readonly reusable: ReusableWasteService,
    private readonly machineMaster: MachinesService,
  ) {}

  /** Each operation's in-process QC (step 9): its gate, first sheet, lots, and what goes on to the ones after it */
  private async qcOf(ctx: Ctx, view: View, runs: Map<string, RunSummary>): Promise<Map<number, OpQc>> {
    return this.qc.figures(ctx, view.id, qcOpsOf(view.id, view.operations, runs));
  }

  /** What an operation has given on (its accepted count under lot QC, else its good count), to one of a sales order: that order's */
  private forwardOf(view: View, seq: number, qc: Map<number, OpQc>, to: Op | null = null) {
    return forwardTo(qc.get(seq), this.opOf(view, seq), to?.orderId ?? null, view.orders);
  }

  /** The draft transfers asking the store for an operation's floor items (its Floor supply), by number */
  private async askedFor(ctx: Ctx, view: View, op: Op) {
    return (await ctx.tx.execute<{ number: string | null }>(sql`select d.number from stock_transfers t join documents d on d.id = t.id
      where d.status = 'draft' and t.reason = ${`Floor supply: ${view.number} operation ${op.seq} ${op.label}`} order by d.created_at`)).rows.map((r) => r.number ?? 'a draft transfer');
  }

  /**
   * What an operation still needs from the floor, when the start waits for it (setting; owner 2026-12-25): with the
   * floor's stock and the transfers asking the store. Also asked: the top-ups of the floor Min / Max
   */
  private async floorNeeds(ctx: Ctx, view: View, op: Op) {
    if (!(await this.settings.get<boolean>(ctx, START_WAITS_FOR_FLOOR, { plantId: view.plantId })).value) return [];
    const mats = (await this.materialsOf(ctx, view, op)).filter((m) => m.source === 'floor' && m.left > 0);
    if (!mats.length) return [];
    const mine = await this.askedFor(ctx, view, op);
    const topUps = (await ctx.tx.execute<{ item_id: string; number: string | null }>(sql`select distinct tl.item_id, d.number from stock_transfers t join documents d on d.id = t.id
      join stock_transfer_lines tl on tl.transfer_id = t.id where d.status = 'draft' and t.reason like 'Floor top-up:%' and tl.item_id in ${mats.map((m) => m.itemId)}`)).rows;
    return mats.map((m) => ({ itemName: m.itemName, uom: m.uom, need: m.left, there: m.there, asked: [...new Set([...(m.coming > 0 ? mine : []), ...topUps.filter((t) => t.item_id === m.itemId).map((t) => t.number ?? 'a draft transfer')])] }));
  }

  async lock(ctx: Ctx, woId: string) {
    await ctx.tx.execute(sql`select id from documents where id = ${woId} for update`);
  }

  private opOf(view: View, seq: number): Op {
    const op = view.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${view.number} has no operation ${seq}`, 404);
    return op;
  }

  private async slotOf(ctx: Ctx, woId: string, seq: number) {
    const [s] = await ctx.tx.select().from(scheduleSlots).where(and(eq(scheduleSlots.woId, woId), eq(scheduleSlots.seq, seq), eq(scheduleSlots.status, 'assigned'))).limit(1);
    return s ?? null;
  }

  /** The job workers an operation may go to, the one its card is placed at first (kept there though turned off since) */
  private async workersFor(ctx: Ctx, plantId: string, operation: string, plannedId: string | null) {
    const all = await this.machineMaster.jobWorkersOf(ctx, plantId, operation);
    const [planned] = plannedId ? await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(eq(machines.id, plannedId)).limit(1) : [];
    return [...(planned ? [{ ...planned, does: true, planned: true }] : []), ...all.filter((m) => m.id !== planned?.id).map((m) => ({ ...m, planned: false }))];
  }

  /** The in-house machines of the plant that do an operation */
  private async machinesFor(ctx: Ctx, plantId: string, operation: string) {
    const rows = await ctx.tx.select({
      id: machines.id, name: machines.name, plantId: machines.plantId, floorStatus: machines.floorStatus, maxColours: machines.maxColours, minGsm: machines.minGsm, maxGsm: machines.maxGsm,
      minSheetLengthIn: machines.minSheetLengthIn, minSheetWidthIn: machines.minSheetWidthIn, maxSheetLengthIn: machines.maxSheetLengthIn, maxSheetWidthIn: machines.maxSheetWidthIn,
    }).from(machines)
      .where(and(eq(machines.status, 1), eq(machines.outside, false), sql`${operation} = any(${machines.operationKinds})`)).orderBy(asc(machines.name));
    return rows.filter((m) => !m.plantId || m.plantId === plantId);
  }

  /** What runs on a machine now (another operation, running): its words, or null */
  private async busyWith(ctx: Ctx, machineId: string | null, woId: string, seq: number): Promise<string | null> {
    if (!machineId) return null;
    const [r] = await ctx.tx.select({ number: documents.number, seq: workOrderRuns.seq }).from(workOrderRuns).innerJoin(documents, eq(documents.id, workOrderRuns.woId))
      .where(and(eq(workOrderRuns.machineId, machineId), eq(workOrderRuns.status, 'running'), isNull(workOrderRuns.operatorDoneAt), sql`coalesce(${workOrderRuns.phase}, '') not in ('count', 'counted')`, sql`not (${workOrderRuns.woId} = ${woId} and ${workOrderRuns.seq} = ${seq})`)).limit(1);
    return r ? `${this.docs.labelOf(WORK_ORDER, r.number)} operation ${r.seq}` : null;
  }

  /** The job's work in process of an item, lot by lot (its own, usable), oldest batch first */
  private async wipLots(ctx: Ctx, woId: string, itemId: string) {
    return ctx.tx.select({ storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity }).from(stockBalances)
      .innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(stockBalances.itemId, itemId), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, woId), eq(stockBalances.stockType, 'unrestricted'), eq(storageLocations.kind, 'wip'), sql`${stockBalances.quantity} > 0`))
      .orderBy(asc(stockBalances.batch)).then((rows) => rows.map((r) => ({ ...r, quantity: Number(r.quantity) })));
  }

  /** A floor place's usable free lots of an item, for what goes with a job work order from the floor */
  floorLotsOf(ctx: Ctx, itemId: string, placeId: string) {
    return this.floorLots(ctx, itemId, placeId);
  }

  /** A floor place's usable free lots of an item (not expired, not held), the earliest expiry first */
  private async floorLots(ctx: Ctx, itemId: string, placeId: string) {
    const res = await ctx.tx.execute<{ batch: string; quantity: string }>(sql`
      select b.batch, b.quantity from stock_balances b ${BATCH_ROOT_JOIN}
      where b.item_id = ${itemId} and b.storage_location_id = ${placeId} and b.stock_type = 'unrestricted' and b.special_stock = '' and b.quantity > 0 and ${BATCH_USABLE}
      order by r.expiry_date nulls last, b.batch`);
    return res.rows.map((r) => ({ batch: r.batch, quantity: Number(r.quantity) }));
  }

  /** What an operation's material lines stand at: planned, used so far by its entries, left to use, and on the floor */
  private async materialsOf(ctx: Ctx, view: View, op: Op) {
    const mine = (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(op.seq));
    if (!mine.length) return [];
    const units = await unitsOf(ctx);
    const used = await ctx.tx.select({ mrLineId: workOrderOutputMaterials.mrLineId, q: sql<string>`sum(${workOrderOutputMaterials.quantity})` }).from(workOrderOutputMaterials)
      .innerJoin(workOrderOutputs, eq(workOrderOutputs.id, workOrderOutputMaterials.outputId))
      .where(and(eq(workOrderOutputs.woId, view.id), eq(workOrderOutputs.seq, op.seq), isNull(workOrderOutputs.cancelledAt))).groupBy(workOrderOutputMaterials.mrLineId);
    const mr = view.mr ? await this.mrs.get(ctx, view.mr.id) : null;
    const figures = await this.floor.floorFigures(ctx, view.plantId, [...new Set(mine.filter((l) => l.atFloor).map((l) => l.itemId))]);
    const out = [];
    for (const l of mine) {
      const line = mr?.lines.find((x) => x.id === l.id);
      const usedQty = roundTo(Number(used.find((u) => u.mrLineId === l.id)?.q ?? 0), 3);
      const decimals = units.decimals(l.uom);
      // A line the sales orders' own operations share: this one's part of it
      const planned = plannedOf(view, l, op.seq);
      const shared = l.stepSeqs.length > 1;
      if (l.atFloor) {
        const f = figures.get(l.itemId);
        const lots = f?.floorId ? await this.floorLots(ctx, l.itemId, f.floorId) : [];
        out.push({
          mrLineId: l.id, itemId: l.itemId, itemName: l.itemName, uom: l.uom, decimals, source: 'floor' as const, planned, extra: l.extra, disputed: 0, used: usedQty,
          left: roundTo(Math.max(0, shared ? Math.min(l.stillToIssue, planned - usedQty) : l.stillToIssue), decimals), room: roundTo(Math.max(0, line?.issueRoom ?? l.stillToIssue), decimals),
          place: f?.floorName ?? null, placeId: f?.floorId ?? null, there: roundTo(lots.reduce((t, x) => t + x.quantity, 0), decimals),
          // On draft transfers to the floor already (asked of the store, not posted yet)
          coming: roundTo(f?.coming ?? 0, decimals),
        });
      } else {
        const lots = await this.wipLots(ctx, view.id, l.itemId);
        const inWip = roundTo(lots.reduce((t, x) => t + x.quantity, 0), decimals);
        // What an open handover difference disputes is not used until it is resolved (PDF page 29)
        const free = roundTo(Math.max(0, inWip - l.disputed), decimals);
        out.push({
          mrLineId: l.id, itemId: l.itemId, itemName: l.itemName, uom: l.uom, decimals, source: 'wip' as const, planned, extra: l.extra, disputed: l.disputed, used: usedQty,
          left: free, room: free, place: 'Work in process', placeId: lots[0]?.storageLocationId ?? null, there: inWip, coming: 0,
          // What the line may still be issued (a job worker's challan takes it straight from the store: owner 2026-12-25)
          issueRoom: roundTo(Math.max(0, line?.issueRoom ?? l.stillToIssue), decimals),
        });
      }
    }
    return out;
  }

  /** The input still ready for an operation (its board issued, or good output of those before it), less what it used */
  private ready(view: View, op: Op, runs: Map<string, RunSummary>, qc: Map<number, OpQc>, outside = 0) {
    const store = (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(op.seq) && !l.atFloor);
    // What is at a job worker on its job work orders runs there, not here (PDF page 14: input − processed − sent outside)
    // Placed at a job worker: its store material goes straight from the store on the challan (owner 2026-12-25), so all
    // of it is there for it, issued or not
    const atJobWorker = op.mode === 'outside';
    return stillToRun(inputReady({ inQty: op.inQty, outQty: op.outQty, before: op.after }, {
      // Its plan (an extra approved replaces what was spoiled: PDF page 26), less what a handover lost (PDF page 29)
      storeLines: store.map((l) => ({ quantity: l.planned, issuedQty: atJobWorker ? Math.max(l.planned, l.issuedQty - l.lostQty) : Math.max(0, l.issuedQty - l.lostQty) })),
      // Only what QC accepted goes on (PDF page 32), from an operation under lot QC
      beforeGood: op.after.map((b) => this.forwardOf(view, b, qc, op)),
      used: runs.get(runKey(view.id, op.seq))?.input ?? 0,
    }), outside);
  }

  /**
   * What an operation has ready for it, for job work (step 10): its input ready less what is outside already, with the
   * work order's view, runs and QC
   */
  async readyFor(ctx: Ctx, woId: string, seq: number) {
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    const outside = (await outsideOf(ctx, woId)).get(seq) ?? 0;
    // Sheets that come back Sorting stay so only while something after it takes sheets, as the count in house (owner 2026-12-30)
    const sorting = op.outUnit !== 'pcs' && view.operations.some((o) => o.after.includes(op.seq)) && await this.flowOn(ctx, view.plantId);
    return { view, op, runs, qc, outside, sorting, ready: this.ready(view, op, runs, qc, outside), materials: await this.materialsOf(ctx, view, op) };
  }

  /**
   * A work order's last operations (none comes after them), for its finished goods (step 13): what each gave on (what QC
   * accepted under lot QC, else its good output), whether it is done, and what of it still waits for QC
   */
  async finalOutput(ctx: Ctx, woId: string) {
    const view = await this.workOrders.get(ctx, woId);
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    const last = view.operations.filter((o) => !view.operations.some((x) => x.after.includes(o.seq)));
    return {
      view, runs,
      // Each sales order's end, once they went on by themselves: what it gave on, whether done, what waits (QC, or its Sorting pieces)
      orders: !view.operations.some((o) => o.orderId) ? null : (() => {
        const ends = endsOf(view.operations, view.orders, qc);
        return view.orders.map((o) => {
          const e = ends.get(o.orderId) as { seqs: number[]; forward: number };
          return { ...o, forward: Math.floor(e.forward), done: e.seqs.every((s) => runs.get(runKey(woId, s))?.status === 'done'), waitingSorting: [...qc.values()].reduce((t, q) => t + (q.byOrder?.get(o.orderId)?.waiting ?? 0), 0) };
        });
      })(),
      last: last.map((o) => {
        const q = qc.get(o.seq);
        return { seq: o.seq, label: o.label, outUnit: o.outUnit, orderId: o.orderId, forward: this.forwardOf(view, o.seq, qc), status: runs.get(runKey(woId, o.seq))?.status ?? null, waitingQc: q ? q.pending + q.held + q.rework + q.rejected : 0 };
      }),
    };
  }

  /**
   * How many finished pieces a running job will give, from what it made and lost so far (owner 2027-01-01): each sales
   * order's expected count and what it will be short. Null: nothing has run yet, or the job is not running
   */
  async forecast(ctx: Ctx, woId: string): Promise<Forecast | null> {
    const view = await this.workOrders.get(ctx, woId);
    if (view.status !== 'running') return null;
    const runs = await runsOf(ctx, [woId]);
    return this.forecastFrom(view, runs, await this.qcOf(ctx, view, runs));
  }

  private forecastFrom(view: View, runs: Map<string, RunSummary>, qc: Map<number, OpQc>): Forecast | null {
    if (view.status !== 'running') return null;
    const several = view.orders.length > 1;
    return forecastOf(view.operations.map((o) => {
      const run = runs.get(runKey(view.id, o.seq));
      const q = qc.get(o.seq);
      const store = (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(o.seq) && !l.atFloor && l.planned > 0);
      const held = q ? q.pending + q.held + q.rework + q.sortingPending : 0;
      return {
        seq: o.seq, label: o.label, after: o.after, orderId: o.orderId, inQty: o.inQty, outQty: o.outQty, inUnit: o.inUnit, outUnit: o.outUnit,
        done: run?.status === 'done', used: run?.input ?? 0,
        supply: store.length ? Math.min(...store.map((l) => (o.inQty * Math.max(0, l.planned + l.extra - l.lostQty)) / l.planned)) : o.inQty,
        given: (orderId: string | null) => forwardTo(q, o, orderId, view.orders),
        // At Blanking a sales order's Sorting pieces not checked yet; else what QC has in hand, in the orders' share
        waiting: (orderId: string | null) => {
          const sorting = orderId && !o.orderId && several ? q?.byOrder?.get(orderId)?.waiting ?? 0 : [...(q?.byOrder?.values() ?? [])].reduce((t, b) => t + b.waiting, 0);
          const ups = view.orders.reduce((t, x) => t + x.ups, 0);
          return sorting + (orderId && !o.orderId && several && ups > 0 ? (held * (view.orders.find((x) => x.orderId === orderId)?.ups ?? 0)) / ups : held);
        },
      };
    }), view.orders);
  }

  /**
   * What a job stopped now leaves unfinished between its operations (owner 2026-12-26): after each one, what it made
   * and the next one did not use, waiting for QC or passed. Scrapped with the job; the last operation's own is received
   */
  async leftBetween(ctx: Ctx, woId: string) {
    const { view, runs } = await this.finalOutput(ctx, woId);
    const qc = await this.qcOf(ctx, view, runs);
    const out: { seq: number; label: string; quantity: number; unit: string }[] = [];
    for (const o of view.operations) {
      const next = view.operations.filter((x) => x.after.includes(o.seq));
      if (!next.length || !runs.get(runKey(woId, o.seq))) continue;
      const q = qc.get(o.seq);
      // After Blanking each sales order uses its own: their uses together
      const inputs = next.map((x) => runs.get(runKey(woId, x.seq))?.input ?? 0);
      const used = !o.orderId && next.some((x) => x.orderId) ? inputs.reduce((t, x) => t + x, 0) : Math.max(...inputs);
      const unsorted = [...(q?.byOrder?.values() ?? [])].reduce((t, b) => t + b.waiting, 0);
      const quantity = Math.max(0, Math.floor(this.forwardOf(view, o.seq, qc) - used)) + (q ? q.pending + q.held + q.rework + q.rejected + q.sortingPending : 0) + unsorted;
      if (quantity > 0) out.push({ seq: o.seq, label: o.label, quantity, unit: o.outUnit });
    }
    return out;
  }

  /**
   * A work order's work in process between its operations (the architecture flow: the process-wise WIP ledger), each
   * operation that has run with what lies after it now: passed and waiting for the next operation (what it gave on less
   * what the next one took in), with QC (to check, held, its Sorting to check), in rework, rejected and waiting for a
   * decision. The last operation's passed pieces are not here: they wait for their finished goods receipt
   */
  async wipBetween(ctx: Ctx, woId: string) {
    const { view, runs } = await this.finalOutput(ctx, woId);
    const qc = await this.qcOf(ctx, view, runs);
    const out: { seq: number; label: string; process: string; unit: string; passed: number; withQc: number; rework: number; rejected: number; total: number; next: { seq: number; label: string; process: string; status: string | null; way: string | null }[] }[] = [];
    for (const o of view.operations) {
      if (!runs.get(runKey(woId, o.seq))) continue;
      const next = view.operations.filter((x) => x.after.includes(o.seq));
      const q = qc.get(o.seq);
      const inputs = next.map((x) => runs.get(runKey(woId, x.seq))?.input ?? 0);
      const used = !next.length ? 0 : !o.orderId && next.some((x) => x.orderId) ? inputs.reduce((t, x) => t + x, 0) : Math.max(...inputs);
      const unsorted = [...(q?.byOrder?.values() ?? [])].reduce((t, b) => t + b.waiting, 0);
      const passed = next.length ? Math.max(0, Math.floor(this.forwardOf(view, o.seq, qc) - used)) : 0;
      const withQc = (q ? q.pending + q.held + q.sortingPending : 0) + unsorted;
      const [rework, rejected] = [q?.rework ?? 0, q?.rejected ?? 0];
      const total = passed + withQc + rework + rejected;
      if (total <= 0) continue;
      out.push({
        seq: o.seq, label: o.label, process: o.process, unit: o.outUnit, passed, withQc, rework, rejected, total,
        next: next.map((x) => { const r = runs.get(runKey(woId, x.seq)); return { seq: x.seq, label: x.label, process: x.process, status: r?.status ?? null, way: r?.way ?? null }; }),
      });
    }
    return { woId, woNumber: view.number, lines: out };
  }

  /** The work orders on the floor now (released or running), for the WIP view */
  async openOrders(ctx: Ctx) {
    return (await this.orderRows(ctx)).filter((r) => r.woStatus !== 'ready_to_schedule').map((r) => ({ woId: r.woId, woNumber: r.woNumber, productName: r.productName, dueDate: r.dueDate, priority: r.priority }));
  }

  /** A stopped job off the floor: its open runs ended, its tools back, its places on the board and its operators' jobs given up */
  async endAll(ctx: Ctx, woId: string, why: string, at: Date) {
    const view = await this.workOrders.get(ctx, woId);
    const runs = await runsOf(ctx, [woId]);
    for (const op of view.operations) {
      const run = runs.get(runKey(woId, op.seq));
      if (!run || run.status === 'done') continue;
      await ctx.tx.update(workOrderRunPauses).set({ resumedAt: new Date(), resumedBy: ctx.userId }).where(and(eq(workOrderRunPauses.runId, run.id), isNull(workOrderRunPauses.resumedAt)));
      await this.closePhase(ctx, run.id);
      await ctx.tx.update(workOrderRuns).set({ status: 'done', finishedAt: at, finishedBy: ctx.userId, countDue: false }).where(eq(workOrderRuns.id, run.id));
      const ids = this.toolIdsOf(view, op);
      const out = ids.length ? await ctx.tx.select({ id: tools.id }).from(tools).where(and(inArray(tools.id, ids), eq(tools.condition, 'issued'), eq(tools.issuedDocId, woId))) : [];
      for (const t of out) await this.tools.move(ctx, t.id, 'return', { uses: Math.max(1, Math.round(run.input)), note: `Back from ${view.number}, stopped` });
    }
    // The slots of what ran stay as history (their tools' reservations end); the rest come off the board
    const slots = await ctx.tx.select({ id: scheduleSlots.id, seq: scheduleSlots.seq }).from(scheduleSlots).where(and(eq(scheduleSlots.woId, woId), eq(scheduleSlots.status, 'assigned')));
    const ran = slots.filter((s) => runs.has(runKey(woId, s.seq))).map((s) => s.id);
    if (ran.length) await ctx.tx.update(toolReservations).set({ status: 'released' }).where(and(inArray(toolReservations.slotId, ran), eq(toolReservations.status, 'active')));
    const rest = slots.filter((s) => !ran.includes(s.id)).map((s) => s.id);
    if (rest.length) await this.workOrders.dropSlots(ctx, woId, why, rest);
    await ctx.tx.update(operatorJobs).set({ endedAt: new Date() }).where(and(eq(operatorJobs.woId, woId), isNull(operatorJobs.endedAt)));
    await ctx.tx.update(operatorReports).set({ status: 'done', answeredBy: ctx.userId, answeredAt: new Date() }).where(and(eq(operatorReports.woId, woId), sql`${operatorReports.status} <> 'done'`));
  }

  /** The tools an operation needs, each ready or not (for job work: the die goes with it) */
  toolsFor(view: View, op: Op) {
    const kinds = OPERATION_TOOLS[op.operation] ?? [];
    return view.tools.filter((t) => kinds.includes(t.kind)).map((t) => ({ label: t.label, ready: t.ready, says: t.says }));
  }

  /**
   * The tools of an operation on its Shop Floor page (owner 2026-12-25: "so we have a perfect idea"): each one it needs,
   * its Tooling Request, the tool itself (code, name, revision, where it is kept), where it is now (the tool room, issued
   * on the floor, at a job worker on which order, waiting for inspection, damaged), since when, its uses so far and its
   * last move (what, when, by whom)
   */
  private async toolBoard(ctx: Ctx, view: View, op: Op) {
    const kinds = OPERATION_TOOLS[op.operation] ?? [];
    const mine = view.tools.filter((t) => kinds.includes(t.kind));
    const ids = mine.map((t) => t.toolId).filter((x): x is string => !!x);
    const rows = ids.length ? (await ctx.tx.execute<{
      id: string; code: string; name: string | null; revision: string | null; location: string | null; condition: string; usage_count: number; issued_to: string | null; issued_at: Date | null; issued_doc_id: string | null;
      out_since: Date | null; supplier: string | null; out_order_id: string | null; out_number: string | null; out_type: string | null; move: string | null; move_at: Date | null; move_by: string | null; move_note: string | null;
    }>(sql`
      select t.id, t.code, t.name, t.revision, t.location, t.condition, t.usage_count, t.issued_to, t.issued_at, t.issued_doc_id, t.out_since, s.name as supplier,
        t.out_order_id, od.number as out_number, od.doc_type as out_type, m.action as move, m.at as move_at, u.name as move_by, m.note as move_note
      from tools t left join suppliers s on s.id = t.out_supplier_id left join documents od on od.id = t.out_order_id
      left join lateral (select x.action, x.at, x.by, x.note from tool_moves x where x.tool_id = t.id order by x.at desc, x.id desc limit 1) m on true
      left join users u on u.id = m.by
      where t.id in ${ids}`)).rows : [];
    return mine.map((t) => {
      const r = rows.find((x) => x.id === t.toolId);
      const outOrder = r?.out_order_id ? { id: r.out_order_id, label: this.docs.labelOf(r.out_type ?? 'JWO', r.out_number) } : null;
      const where = !r ? t.says
        : r.supplier ? `At ${r.supplier}${outOrder ? ` on ${outOrder.label}` : ''}`
          : r.condition === 'issued' ? (r.issued_doc_id === view.id ? `On the floor: issued to ${r.issued_to ?? 'this job'}` : `Issued to ${r.issued_to ?? 'another job'}`)
            : r.condition === 'ready' ? `In the tool room${r.location ? ` (${r.location})` : ''}`
              : r.condition === 'inspect' ? 'Back: waiting for inspection'
                : r.condition === 'damaged' ? 'Damaged: blocked until repaired' : conditionLabel(r.condition);
      return {
        kind: t.kind, label: t.label, stepId: t.stepId, stepNumber: t.stepNumber, toolId: t.toolId, toolCode: t.toolCode, name: r?.name ?? null, revision: r?.revision ?? null, location: r?.location ?? null,
        condition: r?.condition ?? null, conditionLabel: r ? conditionLabel(r.condition) : null, state: t.state, says: t.says, ready: t.ready, where,
        since: r ? (r.supplier ? r.out_since : r.condition === 'issued' ? r.issued_at : null) : null, outOrder, uses: r?.usage_count ?? null,
        lastMove: r?.move ? { label: r.move === 'registered' ? 'Registered' : TOOL_MOVES[r.move as ToolMove]?.label ?? r.move, at: r.move_at, by: r.move_by, note: r.move_note } : null,
      };
    });
  }

  /** The registered tools an operation uses (for job work: issued to the job worker) */
  toolIds(view: View, op: Op): string[] {
    return this.toolIdsOf(view, op);
  }

  private async startFacts(ctx: Ctx, view: View, op: Op, runs: Map<string, RunSummary>, machineId: string | null, outside: boolean, qc: Map<number, OpQc>) {
    const kinds = OPERATION_TOOLS[op.operation] ?? [];
    const [m] = machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, machineId)).limit(1) : [];
    return startWhy({
      woNumber: view.number, woStatus: view.status, label: op.label, started: !!op.run, released: op.released, outside,
      before: op.after.map((b) => ({ seq: b, label: this.opOf(view, b).label, good: this.forwardOf(view, b, qc, op), done: runs.get(runKey(view.id, b))?.status === 'done', sorting: op.orderId ? qc.get(b)?.byOrder?.get(op.orderId)?.waiting ?? 0 : 0 })),
      nextStarts: view.nextStarts,
      held: op.run ? null : (await orderHeld(ctx, view.id, `start ${op.label}`, op.orderId))?.message ?? null,
      drying: op.run ? [] : await dryingBefore(ctx, view.id, op.after.map((b) => ({ seq: b, label: this.opOf(view, b).label })), view.nextStarts),
      away: op.run ? [] : await atWorkersAfter(ctx, view.id, op.after), inUnit: op.inUnit,
      storeLines: (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(op.seq) && !l.atFloor).map((l) => ({ itemName: l.itemName, issuedQty: l.issuedQty })),
      tools: view.tools.filter((t) => kinds.includes(t.kind)).map((t) => ({ label: t.label, ready: t.ready, says: t.says })),
      floor: await this.floorNeeds(ctx, view, op),
      machineName: m?.name ?? null, machineBusyWith: await this.busyWith(ctx, machineId, view.id, op.seq),
      machineDown: (await machineDownOf(ctx, machineId))?.number ?? null,
    });
  }

  // ------------------------------------------------------------------ Make Ready and Production (owner 2026-12-28)

  /** Whether the floor runs Make Ready, Production and Blanking (a setting, at the plant); a run keeps the flow it started with */
  private async flowOn(ctx: Ctx, plantId: string) {
    return (await this.settings.get<boolean>(ctx, SHEET_FLOW, { plantId })).value !== false;
  }

  async openPhase(ctx: Ctx, runId: string, kind: 'make_ready' | 'production', operatorId: string | null) {
    await ctx.tx.insert(workOrderRunPhases).values({ tenantId: ctx.tenantId, runId, kind, operatorId, startedAt: new Date(), startedBy: ctx.userId });
  }

  async closePhase(ctx: Ctx, runId: string) {
    await ctx.tx.update(workOrderRunPhases).set({ endedAt: sql`greatest(now(), ${workOrderRunPhases.startedAt})`, endedBy: ctx.userId }).where(and(eq(workOrderRunPhases.runId, runId), isNull(workOrderRunPhases.endedAt)));
  }

  /**
   * The scrap of the processes before one (owner 2026-12-31), each its own: what it made (at its count, and what QC
   * rejected), less what setups used of it. In the unit this one takes; after Blanking its own sales order's pieces: the
   * waste of the steps before it, their setups' apart, and the Sorting pieces found bad
   */
  async scrapBefore(ctx: Ctx, view: View, op: Op, qc: Map<number, OpQc>): Promise<ScrapLot[]> {
    const before = new Set<number>();
    const walk = (seqs: number[]) => { for (const s of seqs) if (!before.has(s)) { before.add(s); walk(this.opOf(view, s).after); } };
    walk(op.after);
    const from = view.operations.filter((o) => before.has(o.seq) && o.outUnit === op.inUnit && (!o.orderId || o.orderId === op.orderId));
    // Sheets (owner 2027-01-01): the reusable waste of its own job's processes before it, then of other jobs on the same
    // sheet and board. Its final scrap is not there for a setting
    if (op.inUnit !== 'pcs') {
      const own = from.length ? await this.reusable.ofWorkOrder(ctx, view.id) : new Map();
      const mine: ScrapLot[] = from.map((o) => ({ key: `${o.seq}`, seq: o.seq, woId: null, woNumber: view.number, label: o.label, made: Math.max(0, own.get(o.seq)?.made ?? 0), there: Math.max(0, own.get(o.seq)?.there ?? 0) }));
      const others = await this.reusable.offered(ctx, view, op.inUnit, { seq: op.seq, operation: op.operation, route: view.operations });
      return [...mine, ...others.map((b) => ({ key: `${b.woId}:${b.seq}`, seq: b.seq, woId: b.woId, woNumber: b.woNumber, label: `${b.woNumber} ${b.process}`, made: b.made, there: b.there }))];
    }
    if (!from.length) return [];
    const uses = await ctx.tx.select({ seq: workOrderRuns.seq, fromSeq: workOrderMakeReadyUses.fromSeq, quantity: workOrderMakeReadyUses.quantity, again: workOrderMakeReadyUses.again }).from(workOrderMakeReadyUses)
      .innerJoin(workOrderRuns, eq(workOrderRuns.id, workOrderMakeReadyUses.runId)).where(eq(workOrderRuns.woId, view.id));
    const pieces = op.inUnit === 'pcs';
    const outs = pieces ? await ctx.tx.select({ seq: workOrderOutputs.seq, orderId: workOrderOutputs.orderId, waste: workOrderOutputs.wasteQty, bad: workOrderOutputs.sortingBad }).from(workOrderOutputs)
      .where(and(eq(workOrderOutputs.woId, view.id), isNull(workOrderOutputs.cancelledAt), isNull(workOrderOutputs.jobWorkId))) : [];
    return from.map((o) => {
      let made = qc.get(o.seq)?.scrapMade ?? 0;
      if (pieces) {
        for (const x of outs) if (x.seq === o.seq && (o.orderId || !op.orderId || x.orderId === op.orderId)) made += x.waste + (x.bad ?? 0);
        made -= Math.floor(uses.filter((u) => u.seq === o.seq && !u.fromSeq && !u.again).reduce((t, u) => t + u.quantity, 0) * perUnit(o, { ups: view.ups, paperCut: view.paperCut }));
      }
      const used = uses.filter((u) => u.fromSeq === o.seq && (this.opOf(view, u.seq).orderId ?? null) === (op.orderId ?? null)).reduce((t, u) => t + u.quantity, 0);
      return { key: `${o.seq}`, seq: o.seq, woId: null, woNumber: view.number, label: o.label, made: Math.max(0, made), there: Math.max(0, made - used) };
    });
  }

  /**
   * Where an operation stands in the new flow, for the page and the operator's phone: what it received as Good, Sorting
   * and Scrap, what its Make Ready used and what is left for Production, its checks, both times, and its count as it
   * would be saved. Null: it runs the flow before this one, or at a job worker
   */
  private async flowOf(ctx: Ctx, view: View, op: Op, run: RunSummary | null, qc: Map<number, OpQc>, ready: number, slotMode: string | null) {
    if (run ? !run.phase : slotMode === 'outside' || !(await this.flowOn(ctx, view.plantId))) return null;
    const entries = run ? await ctx.tx.select().from(workOrderOutputs).where(and(eq(workOrderOutputs.runId, run.id), isNull(workOrderOutputs.cancelledAt), isNull(workOrderOutputs.jobWorkId))).orderBy(asc(workOrderOutputs.entryNo)) : [];
    const here = roundTo(ready + entries.reduce((t, e) => t + Number(e.inputQty), 0), 3);
    // What the ones before gave: from the one that gave the least, when several come together here
    const gave = op.after.map((b) => (op.orderId ? { ...NO_SHEETS, good: this.forwardOf(view, b, qc, op) } : qc.get(b)?.goes ?? NO_SHEETS)).sort((a, b) => totalOf(a) - totalOf(b))[0] ?? { ...NO_SHEETS, good: here };
    const opening = openingOf(gave, here);
    const allUses = run ? await ctx.tx.select().from(workOrderMakeReadyUses).where(eq(workOrderMakeReadyUses.runId, run.id)).orderBy(asc(workOrderMakeReadyUses.createdAt)) : [];
    // Its own sheets, thrown away once used; a run counted before 2026-12-31 as it was then
    const uses = !run || !run.scrapApart ? allUses : allUses.filter((u) => u.category !== 'scrap' || u.fromSeq).map((u) => ({ ...u, again: false }));
    const left = leftAfter(opening, uses);
    const scraps = run && !run.scrapApart ? [] : await this.scrapBefore(ctx, view, op, qc);
    const canScrap = await this.reusable.mayUse(ctx, op.operation);
    const scrapFirst = canScrap ? scraps.find((s) => s.there > 0) : undefined;
    const others = await this.reusable.namesOf(ctx, uses.filter((u) => u.fromWoId && u.fromSeq).map((u) => ({ woId: u.fromWoId as string, seq: u.fromSeq as number })));
    const phases = run ? await ctx.tx.select().from(workOrderRunPhases).where(eq(workOrderRunPhases.runId, run.id)).orderBy(asc(workOrderRunPhases.startedAt)) : [];
    const pauses = run ? (await ctx.tx.select({ from: workOrderRunPauses.pausedAt, to: workOrderRunPauses.resumedAt }).from(workOrderRunPauses).where(eq(workOrderRunPauses.runId, run.id))) : [];
    const now = new Date();
    const spans = (kind: string) => phases.filter((p) => p.kind === kind).map((p) => ({ from: p.startedAt, to: p.endedAt }));
    const makeReady = workedSeconds(spans('make_ready'), pauses, now);
    const production = workedSeconds(spans('production'), pauses, now);
    const f = { ups: view.ups, paperCut: view.paperCut };
    const per = perUnit(op, f);
    const convert = makesPieces(op);
    const next = view.operations.filter((o) => o.after.includes(op.seq));
    // Its Sorting and Scrap are counted only while something after it takes sheets
    const onSheets = op.outUnit !== 'pcs' && next.length > 0;
    const kinds = OPERATION_TOOLS[op.operation] ?? [];
    const toolsNeeded = view.tools.filter((t) => kinds.includes(t.kind)).map((t) => ({ kind: t.kind, label: t.label, code: t.toolCode, toolId: t.toolId }));
    const mine = qc.get(op.seq) as OpQc;
    const byOrder = convert && view.operations.some((o) => o.orderId);
    const wasted = wastedIn(uses);
    const waits = [
      toolsNeeded.length && !run?.toolsOkAt ? `Check the ${toolsNeeded.map((t) => t.label.toLowerCase()).filter((x, i, a) => a.indexOf(x) === i).join(' and ')} first` : null,
      ['waiting', 'rejected'].includes(mine.firstSheet) ? (mine.firstSheet === 'rejected' ? 'The first sheet is not OK: correct it and check a new one' : 'Check the first sheet first') : null,
    ].filter((x): x is string => !!x);
    return {
      phase: run?.phase ?? null, makeReadyNeeded: op.operation !== BLANKING, unit: op.inUnit, outUnit: op.outUnit, perUnit: per,
      opening: { ...opening, total: totalOf(opening) },
      uses: uses.map((u) => ({ id: u.id, category: u.category as Category, quantity: u.quantity, again: u.again, fromSeq: u.fromSeq, fromWoId: u.fromWoId, from: !u.fromSeq ? null : u.fromWoId ? (others.get(`${u.fromWoId}:${u.fromSeq}`) ?? `Another job operation ${u.fromSeq}`) : this.opOf(view, u.fromSeq).label, at: u.createdAt })),
      left: { ...left, total: totalOf(left) }, usedTotal: uses.reduce((t, u) => t + u.quantity, 0), wasted, kept: uses.filter((u) => u.again).reduce((t, u) => t + u.quantity, 0),
      // The scrap of the processes before it, each its own; only the Make Ready of Die-cut and Pasting may use it (owner 2026-12-31)
      scraps, canScrap, scrapApart: !run || run.scrapApart,
      takesFirst: scrapFirst ? 'scrap' as const : setupTakes({ ...left, scrap: 0 }), scrapFirst: scrapFirst?.seq ?? null, scrapFirstWoId: scrapFirst?.woId ?? null,
      tools: toolsNeeded, toolsOkAt: run?.toolsOkAt ?? null, firstSheet: mine.firstSheet, stopMakeReadyWhy: waits.join('; ') || null,
      seconds: { makeReady: makeReady.worked, production: production.worked, paused: makeReady.paused + production.paused },
      ticking: run?.status === 'running' && (run.phase === 'make_ready' || run.phase === 'production') ? run.phase : null,
      // What the count must make, and what it starts from
      count: {
        must: Math.floor(roundTo((totalOf(opening) - wasted) * per, 3)), sorting: onSheets, scrap: onSheets, waste: !onSheets,
        starts: onSheets ? { good: Math.floor(roundTo(left.good * per, 3)), sorting: Math.floor(roundTo(left.sorting * per, 3)), scrap: Math.floor(roundTo(left.scrap * per, 3)) } : { good: Math.floor(roundTo(totalOf(left) * per, 3)), sorting: 0, scrap: 0 },
        // Blanking: each sales order's pieces by its UPS
        orders: !byOrder ? null : view.orders.map((o) => ({
          orderId: o.orderId, sobNumber: o.sobNumber, productName: o.productName, clientName: o.clientName, ups: o.ups, asked: o.quantity,
          must: Math.floor(roundTo((totalOf(left) * per * o.ups) / view.ups, 3)), good: Math.floor(roundTo(((left.good + left.scrap) * per * o.ups) / view.ups, 3)), sorting: Math.floor(roundTo((left.sorting * per * o.ups) / view.ups, 3)),
        })),
      },
      // Blanking's Sorting pieces, checked an order each before it goes on
      sorting: entries.filter((e) => e.orderId && e.sortingQty > 0).map((e) => {
        const o = view.orders.find((x) => x.orderId === e.orderId);
        return { orderId: e.orderId as string, sobNumber: o?.sobNumber ?? null, productName: o?.productName ?? null, quantity: e.sortingQty, good: e.sortingGood, bad: e.sortingBad, at: e.sortingAt, note: e.sortingNote };
      }),
    };
  }

  // ------------------------------------------------------------------ read

  /** One operation on the shop floor: its run, entries, pauses, what it may use, and what each button needs */
  async console(ctx: Ctx, woId: string, seq: number) {
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const runs = await runsOf(ctx, [woId]);
    const run = runs.get(runKey(woId, seq)) ?? null;
    const slot = await this.slotOf(ctx, woId, seq);
    const plannedMachineId = slot?.mode === 'machine' ? slot.machineId : null;
    const inHouse = await this.machinesFor(ctx, view.plantId, op.operation);
    const qc = await this.qcOf(ctx, view, runs);
    const why = await this.startFacts(ctx, view, op, runs, run?.machineId ?? plannedMachineId, slot?.mode === 'outside', qc);
    const refusals = await this.people.refusals(ctx, view.plantId, { machineId: run?.machineId ?? plannedMachineId, operation: op.operation });
    const people = (await ctx.tx.select({ id: floorPeople.id, code: floorPeople.code, name: floorPeople.name }).from(floorPeople)
      .where(and(eq(floorPeople.plantId, view.plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name)))
      .map((p) => ({ ...p, why: refusals.get(p.id) ?? null })).sort((a, b) => Number(!!a.why) - Number(!!b.why));
    const plantShifts = await ctx.tx.select({ id: shifts.id, name: shifts.name }).from(shifts).where(and(eq(shifts.plantId, view.plantId), eq(shifts.status, 1))).orderBy(asc(shifts.startsAt));
    const entries = await this.entriesOf(ctx, woId, seq);
    const pauses = run ? await ctx.tx.select({ id: workOrderRunPauses.id, reasonCode: reasons.code, reasonLabel: reasons.label, note: workOrderRunPauses.note, pausedAt: workOrderRunPauses.pausedAt, resumedAt: workOrderRunPauses.resumedAt })
      .from(workOrderRunPauses).innerJoin(reasons, eq(reasons.id, workOrderRunPauses.reasonId)).where(eq(workOrderRunPauses.runId, run.id)).orderBy(asc(workOrderRunPauses.pausedAt)) : [];
    const materials = await this.materialsOf(ctx, view, op);
    const outside = (await outsideOf(ctx, woId)).get(seq) ?? 0;
    const left = this.ready(view, op, runs, qc, outside);
    const jobWork = await openJobWorkOf(ctx, woId, seq);
    const down = await machineDownOf(ctx, run?.machineId ?? plannedMachineId);
    const atJobWorker = run?.way === 'job_work';
    const beforeOpen = op.after.filter((b) => runs.get(runKey(woId, b))?.status !== 'done');
    const myQc = qc.get(seq) as OpQc;
    const qcRecordWhy = this.qc.recordWhy(myQc);
    const qcFinishWhy = this.qc.finishWhy(myQc);
    // Asked by the process, or by receipts from a job worker (always checked)
    const qcAsked = myQc.gate.firstSheet || myQc.gate.lots || myQc.lots.length > 0 || slot?.mode === 'outside' || atJobWorker;
    const template = qcAsked ? await this.qc.templateFor(ctx, woId, op.operation, view.operations.map((o) => o.operation)) : null;
    const operatorIds = [...new Set([run?.operatorId, ...entries.map((e) => e.operatorId)].filter((x): x is string => !!x))];
    const short = materials.filter((m) => m.source === 'floor' && m.left > 0 && m.there < m.left);
    // Asked already (owner walk 2026-12-25): what the floor lacks is on a draft transfer the store has not posted yet
    const asked = short.length && short.every((m) => m.there + m.coming >= m.left)
      ? (await ctx.tx.execute<{ number: string | null }>(sql`select d.number from stock_transfers t join documents d on d.id = t.id
          where d.status = 'draft' and t.reason = ${`Floor supply: ${view.number} operation ${seq} ${op.label}`} order by d.created_at`)).rows.map((r) => r.number ?? 'a draft transfer')
      : [];
    const flow = await this.flowOf(ctx, view, op, run, qc, left, slot?.mode ?? null);
    return {
      // What the job will be short by, as it stands now
      forecast: this.forecastFrom(view, runs, qc),
      useAsIsOk: (await this.settings.get<boolean>(ctx, USE_AS_IS_CUSTOMER_OK, { plantId: view.plantId })).value !== false,
      wo: { id: view.id, number: view.number, status: view.status, productName: view.productName, clientName: view.clientName, dueDate: view.dueDate, priority: view.priority, targetQty: view.targetQty, orders: view.orders },
      // Make Ready, Production and the count (owner 2026-12-28); null: the flow before it
      flow,
      op: {
        seq: op.seq, operation: op.operation, label: op.label, process: op.process, orderId: op.orderId, sobNumber: op.sobNumber, orderNumber: op.orderNumber, orderProduct: op.orderProduct, orderClient: op.orderClient, after: op.after.map((b) => ({ seq: b, label: this.opOf(view, b).label, state: this.opOf(view, b).state })),
        inQty: op.inQty, inUnit: op.inUnit, outQty: op.outQty, outUnit: op.outUnit, state: op.state, plannedMachine: op.machine, plannedShift: op.shift, plannedMode: slot?.mode ?? null,
      },
      // What of the job this operation needs to read (owner 2026-12-26): its colours, coatings, film, die … of each side
      job: await this.details.forOperation(ctx, view, op.operation, op.orderId),
      run, inputLeft: left, inputUsed: run?.input ?? 0,
      // Its order on hold while it is under way (owner 2027-01-02)
      hold: await this.holdOf(ctx, view, op, run),
      startWhy: why, canStart: !why.length,
      start: {
        machines: inHouse.map((m) => ({ id: m.id, name: m.name })), plannedMachineId, plannedShiftId: slot?.shiftId ?? null,
        people, shifts: plantShifts,
      },
      materials, entries, pauses,
      tools: await this.toolBoard(ctx, view, op),
      reasons: { downtime: await activeReasonsOf(ctx, 'downtime'), waste: await activeReasonsOf(ctx, 'waste'), closeShort: await activeReasonsOf(ctx, 'close_short'), qcCause: await activeReasonsOf(ctx, 'qc_cause'), qcReject: await activeReasonsOf(ctx, 'qc_reject') },
      recordWhy: !run ? 'Start it first' : flow ? 'Its count is given once Production is stopped' : atJobWorker ? `It runs at the job worker: receive what comes back on its job work order${jobWork.length ? ` (${jobWork.map((j) => j.number ?? 'a draft').join(', ')})` : ''}` : run.status === 'paused' && !run.countDue ? 'It is paused: resume it first' : run.status === 'done' ? 'It is finished' : (run.countDue ? null : qcRecordWhy) ?? (left <= 0 ? `No ${op.inUnit} ready for it now${op.after.length ? ` (the ones before it give more as they record${op.after.some((b) => qc.get(b)?.gate.lots) ? ' and QC accepts' : ''})` : ''}` : null),
      finishWhy: !run ? 'Start it first' : run.status === 'done' ? 'It is finished' : flow && run.phase !== 'counted' ? 'Its Make Ready, Production and count come first' : jobWork.length ? `${jobWork.map((j) => j.number ?? 'A draft job work order').join(', ')} ${jobWork.length === 1 ? 'is' : 'are'} still open: close ${jobWork.length === 1 ? 'it' : 'them'} (or cancel a draft) first` : beforeOpen.length ? `Finish ${beforeOpen.map((b) => `${b} ${this.opOf(view, b).label}`).join(', ')} first: more may still come from it` : !run.entries ? 'Record its output first' : qcFinishWhy,
      // In-process QC (step 9): what the process asks, its form, the first sheet, each lot and the records
      qc: {
        firstSheetNeeded: myQc.gate.firstSheet, lotsNeeded: myQc.gate.lots, reworkAllowed: myQc.gate.reworkAllowed,
        // Its first sheet is checked in the Start dialog (owner 2026-12-25): in house, not started yet, the setting on
        firstSheetAtStart: !run && !flow && myQc.gate.firstSheet && slot?.mode !== 'outside' && await this.firstSheetAtStart(ctx, view.plantId),
        template, firstSheet: myQc.firstSheet,
        lots: myQc.lots.map((l) => ({ entryNo: l.entryNo, ...l.standing })),
        totals: { accepted: myQc.accepted, held: myQc.held, rework: myQc.rework, rejected: myQc.rejected, pending: myQc.pending, sorted: myQc.sorted, useAsIs: myQc.useAsIs, scrapped: myQc.scrapped, sortingPending: myQc.sortingPending, sortingRejected: myQc.sortingRejected },
        rejectsToScrap: myQc.rejectsToScrap,
        lotsChecked: myQc.gate.lots || myQc.lots.length > 0,
        records: qcAsked ? await this.qc.recordsOf(ctx, woId, seq) : [],
        // QC's decisions on rejected sheets (owner 2026-12-26), and why a new one can't be made
        decisions: qcAsked ? await this.qc.decisionsOf(ctx, woId, seq) : [],
        decideWhy: !ISSUING.includes(view.status) ? `${view.number} is ${view.status.replace(/_/g, ' ')}` : !myQc.rejected ? 'Nothing rejected waits for a decision' : null,
        inspectors: qcAsked ? await this.qc.inspectors(ctx, view.plantId, operatorIds) : [],
        why: !qcAsked ? 'This process asks no in-process QC (Process Master)' : !template ? 'No QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)'
          : !run ? 'Once it is started' : null,
      },
      // Job work (step 10): what is at job workers now, still to run here, its open orders and why a new one can't be made
      jobWork: {
        outside, stillToRun: left, orders: jobWork,
        // Of its input, what is still at the job workers who made it: it may go on from there (owner 2027-01-01)
        away: await atWorkersAfter(ctx, view.id, op.after),
        planned: slot?.mode === 'outside' ? { machineId: slot.machineId, returnDate: slot.returnDate } : null,
        why: !ISSUING.includes(view.status) ? 'Once the work order is released' : run?.status === 'done' ? 'It is finished' : !op.released ? 'Once it is released on its Shop Floor card'
          // Placed at a job worker (owner 2026-12-25): its draft is made once the operation before it is finished
          : slot?.mode === 'outside' && !run && view.nextStarts === 'finished' && op.after.some((b) => runs.get(runKey(view.id, b))?.status !== 'done')
            ? op.after.filter((b) => runs.get(runKey(view.id, b))?.status !== 'done').map((b) => `Waiting for ${b} ${this.opOf(view, b).label}: its job work is made once ${this.opOf(view, b).label} is finished`).join('\n')
          : slot?.mode === 'outside' || atJobWorker ? (left > 0 ? null
            // Nothing to send yet because its own store material is not issued: say so (the 50-order run's film, the first step's board)
            : !outside && (view.mr?.lines ?? []).some((l) => l.stepSeqs.includes(op.seq) && !l.atFloor && !(l.issuedQty > 0))
              ? (view.mr?.lines ?? []).filter((l) => l.stepSeqs.includes(op.seq) && !l.atFloor && !(l.issuedQty > 0)).map((l) => `"${l.itemName}" is not issued yet: ask the store (Send for material issue, on its Shop Floor card)`).join('\n')
              : `Nothing more is still to run (${outside} at the job worker)`)
            : !down ? 'It runs in house: job work is made from its machine\'s breakdown entry (Machine down)'
              : !['open', 'under_repair'].includes(down.status) ? `${down.number} is ${down.status.replace(/_/g, ' ')}: job work is made while the machine is open or under repair`
                : left > 0 ? null : 'Nothing more is still to run',
        downtimeId: down && ['open', 'under_repair'].includes(down.status) && slot?.mode !== 'outside' ? down.id : null,
        // Every job worker (owner 2026-12-27: any process may go), the card's first, then those the master names for it
        workers: await this.workersFor(ctx, view.plantId, op.operation, slot?.mode === 'outside' ? slot.machineId : null),
      },
      // Its machine's breakdown (step 11): open, under repair or tested blocks it; Machine down makes one
      downtime: {
        open: down, machineId: run?.machineId ?? plannedMachineId,
        why: atJobWorker ? 'It runs at a job worker' : !(run?.machineId ?? plannedMachineId) ? 'It is not on a machine' : down ? `${down.number} is ${down.status.replace(/_/g, ' ')} already` : run?.status === 'done' ? 'It is finished' : null,
      },
      // Material beyond the plan (step 12): extra asks, unused material back, shift handovers
      material: await this.materialFacts(ctx, view, op, run, materials),
      // What the ones before it gave on (accepted under lot QC)
      beforeForward: op.after.map((b) => ({ seq: b, label: this.opOf(view, b).label, forward: this.forwardOf(view, b, qc, op), underQc: !!qc.get(b)?.gate.lots })),
      // Its input from the operations before it, as the first lines of its material (owner 2026-12-25): what each gave on
      // (its good output, or what QC accepted), what this one used of it and what is there for it now
      inputs: op.after.map((b) => {
        const gave = this.forwardOf(view, b, qc, op);
        return { seq: b, label: this.opOf(view, b).label, uom: op.inUnit, planned: op.inQty, gave, goes: op.orderId ? null : qc.get(b)?.goes ?? null, underQc: !!qc.get(b)?.gate.lots, used: run?.input ?? 0, left: left, there: roundTo(Math.max(0, gave - (run?.input ?? 0) - outside), 3) };
      }),
      floorSupply: {
        short: short.map((m) => ({ itemName: m.itemName, uom: m.uom, need: m.left, there: m.there, place: m.place })),
        why: !ISSUING.includes(view.status) ? 'Once the work order is released' : run?.status === 'done' ? 'It is finished' : !short.length ? 'The floor has what it still needs'
          : asked.length ? `Asked of the store already: ${asked.join(', ')}, the store posts it (Stores › Stock Transfer)` : null,
      },
    };
  }

  /** Step 12 on the operation page: its extra asks, what may go back unused, its handovers, and why each button is greyed */
  private async materialFacts(ctx: Ctx, view: View, op: Op, run: RunSummary | null, materials: Awaited<ReturnType<ShopFloorService['materialsOf']>>) {
    const extras = await extrasOf(ctx, view.id, op.seq);
    const handovers = await handoversOf(ctx, view.id, op.seq);
    const store = materials.filter((m) => m.source === 'wip');
    const openHandover = handovers.find((h) => h.status === 'open') ?? null;
    const running = !run ? 'Start it first' : run.status === 'done' ? 'It is finished' : run.way === 'job_work' ? 'It runs at the job worker' : null;
    const issued = (view.operations.find((o) => o.seq === op.seq)?.issueRequests ?? []).some((r) => ['issued', 'partially_returned'].includes(r.status));
    return {
      extras,
      askWhy: !ISSUING.includes(view.status) ? 'Once the work order is released' : running ?? (!materials.length ? 'It uses no material of the MR' : null),
      // What of its store material is unused in the job's work in process now (less what a handover disputes)
      unused: store.map((m) => ({ mrLineId: m.mrLineId, itemName: m.itemName, uom: m.uom, decimals: m.decimals, unused: m.left, disputed: m.disputed })),
      returnWhy: !store.length ? 'It uses no store material (floor items stay on the floor)' : !issued ? 'Nothing was issued for it yet' : !store.some((m) => m.left > 0) ? 'Nothing of it is unused in the work in process' : null,
      handovers,
      handoverWhy: running ?? (openHandover ? 'The last handover has a difference open: it is resolved first' : null),
      openHandoverId: openHandover?.id ?? null,
    };
  }

  private async entriesOf(ctx: Ctx, woId: string, seq: number) {
    const rows = await ctx.tx.select({
      id: workOrderOutputs.id, entryNo: workOrderOutputs.entryNo, good: workOrderOutputs.goodQty, sorting: workOrderOutputs.sortingQty, scrap: workOrderOutputs.scrapQty, scrapFinal: workOrderOutputs.scrapFinalQty, orderId: workOrderOutputs.orderId,
      scrapReason: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderOutputs.scrapReasonId)})`, reusableReason: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderOutputs.reusableReasonId)})`,
      sobNumber: sql<string | null>`(select d.number from job_sheet_rows r join work_orders w on w.job_sheet_id = r.sheet_id join documents d on d.id = r.sob_id where w.id = ${qualified(workOrderOutputs.woId)} and r.order_id = ${qualified(workOrderOutputs.orderId)} order by r.line_no limit 1)`,
      sortingGood: workOrderOutputs.sortingGood, sortingBad: workOrderOutputs.sortingBad, sortingAt: workOrderOutputs.sortingAt, sortingNote: workOrderOutputs.sortingNote,
      sortingReason: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderOutputs.sortingReasonId)})`,
      waste: workOrderOutputs.wasteQty, input: workOrderOutputs.inputQty, note: workOrderOutputs.note,
      wasteReason: sql<string | null>`(select r.label from reasons r where r.id = ${qualified(workOrderOutputs.wasteReasonId)})`, operatorName: floorPeople.name,
      shiftName: sql<string | null>`(select s.name from shifts s where s.id = ${qualified(workOrderOutputs.shiftId)})`, createdAt: workOrderOutputs.createdAt,
      cancelledAt: workOrderOutputs.cancelledAt, cancelReason: workOrderOutputs.cancelReason, operatorId: workOrderOutputs.operatorId,
      jobWorkId: workOrderOutputs.jobWorkId, jobWorkNumber: sql<string | null>`(select d.number from documents d where d.id = ${qualified(workOrderOutputs.jobWorkId)})`,
    }).from(workOrderOutputs).leftJoin(floorPeople, eq(floorPeople.id, workOrderOutputs.operatorId))
      .where(and(eq(workOrderOutputs.woId, woId), eq(workOrderOutputs.seq, seq))).orderBy(asc(workOrderOutputs.entryNo));
    const mats = rows.length ? await ctx.tx.select({ outputId: workOrderOutputMaterials.outputId, itemName: items.name, quantity: workOrderOutputMaterials.quantity, uom: workOrderOutputMaterials.uom, source: workOrderOutputMaterials.source, docNumber: sql<string | null>`(select d.number from documents d where d.id = ${qualified(workOrderOutputMaterials.materialDocId)})` })
      .from(workOrderOutputMaterials).innerJoin(items, eq(items.id, workOrderOutputMaterials.itemId)).where(inArray(workOrderOutputMaterials.outputId, rows.map((r) => r.id))) : [];
    return rows.map((r) => ({ ...r, input: Number(r.input), materials: mats.filter((m) => m.outputId === r.id).map((m) => ({ itemName: m.itemName, quantity: Number(m.quantity), uom: m.uom, source: m.source, docNumber: m.docNumber })) }));
  }

  /**
   * The Shop Floor list: every operation of the released and running work orders, with where it stands. ?tab= ready /
   * waiting / running (and paused) / done; ?q= a word of the work order, product or operation. Urgent first, then due
   */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await this.rows(ctx);
    const word = query.q?.trim().toLowerCase();
    const rows = all.filter((r) => (!query.tab || !(query.tab in TABS) || r.tab === query.tab) && (!word || [r.woNumber, r.productName, r.label, r.machine, r.operatorName].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    return paged(rows.slice((page - 1) * limit, page * limit), rows.length, { page, limit });
  }

  async counts(ctx: Ctx) {
    const all = await this.rows(ctx);
    const out: Record<string, number> = { all: all.length };
    for (const tab of Object.keys(TABS)) out[tab] = all.filter((r) => r.tab === tab).length;
    return out;
  }

  /**
   * The Shop Floor's work orders (owner 2026-12-25: the list shows one row a work order; it opens its operations as a
   * board; the Schedule Board is merged into it): each work order to schedule, released or running, with its operations
   * counted by where they stand, how many are placed and the last day they run, and what stands now. It stands To
   * schedule until it is released, then Running while one of its operations runs (or is paused), else Ready while one
   * can start, else Waiting, else To schedule while one is still to release, else Done. ?tab=, ?q= as the operations' list
   */
  async orders(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await this.orderRows(ctx);
    const word = query.q?.trim().toLowerCase();
    const rows = all.filter((r) => (!query.tab || !(query.tab in TABS) || r.tab === query.tab) && (!word || [r.woNumber, r.productName, r.now].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    // What each running one on the page will give (owner 2027-01-01)
    const shown = [];
    for (const r of rows.slice((page - 1) * limit, page * limit)) shown.push({ ...r, forecast: r.woStatus === 'running' ? await this.forecast(ctx, r.woId) : null });
    return paged(shown, rows.length, { page, limit });
  }

  async orderCounts(ctx: Ctx) {
    const all = await this.orderRows(ctx);
    const out: Record<string, number> = { all: all.length };
    for (const tab of Object.keys(TABS)) out[tab] = all.filter((r) => r.tab === tab).length;
    return out;
  }

  private async orderRows(ctx: Ctx) {
    const byWo = new Map<string, Awaited<ReturnType<ShopFloorService['rows']>>>();
    for (const r of await this.rows(ctx, ON_THE_BOARD)) byWo.set(r.woId, [...(byWo.get(r.woId) ?? []), r]);
    return [...byWo.values()].map((ops) => {
      const count = (tab: string) => ops.filter((o) => o.tab === tab).length;
      // To schedule while it is not released; then Running, Ready, Waiting, an operation still to release, Done
      const tab = ops[0].woStatus === 'ready_to_schedule' ? 'schedule' : count('running') ? 'running' : count('ready') ? 'ready' : count('waiting') ? 'waiting' : count('schedule') ? 'schedule' : 'done';
      const at = ops.filter((o) => o.tab === tab);
      const first = ops[0];
      return {
        id: first.woId, woId: first.woId, woNumber: first.woNumber, woStatus: first.woStatus, productName: first.productName, priority: first.priority, dueDate: first.dueDate,
        operations: ops.length, ready: count('ready'), waiting: count('waiting'), running: count('running'), done: count('done'), tab,
        placed: ops.filter((o) => o.placed).length, ends: ops.map((o) => o.ends).filter((d): d is string => !!d).sort().at(-1) ?? null,
        now: tab === 'done' ? 'All done' : tab === 'schedule' ? this.scheduleNext(ops) : nowWords(at),
      };
    });
  }

  /** What a work order being scheduled needs next: its operations still to place, else the first one to release */
  private scheduleNext(ops: { seq: number; label: string; process: string; state: string }[]) {
    const toPlace = ops.filter((o) => o.state === 'To place');
    if (toPlace.length) return `To place: ${together(toPlace).map((g) => (g.length > 1 ? `${g[0].process} (${g.length} orders)` : `${g[0].seq} ${g[0].label}`)).join(', ')}`;
    const next = ops.find((o) => o.state === 'Placed');
    return next ? `Release ${next.seq} ${next.label}` : '';
  }

  /**
   * One work order on the Shop Floor as a board (owner 2026-12-25): its operations as cards in the columns Waiting,
   * Ready, Running and Done, each with its machine, operator, output and in-process QC; a card opens its operation
   */
  async board(ctx: Ctx, woId: string) {
    const view = await this.workOrders.get(ctx, woId);
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    const rejected = await rejectedSheetsOf(ctx, [woId]);
    // Its job work orders (placed at a job worker, or sent while its machine was down): the card links them
    const jobWork = (await ctx.tx.execute<{ id: string; number: string | null; status: string; seq: number; worker: string }>(sql`select j.id, d.number, d.status, j.seq, s.name as worker from job_work_orders j
      join documents d on d.id = j.id join suppliers s on s.id = j.supplier_id where j.wo_id = ${woId} and d.status <> 'cancelled' order by d.created_at`)).rows;
    const cards = this.rowsOf([view]).map((r) => {
      const run = runs.get(runKey(woId, r.seq));
      const q = qc.get(r.seq);
      const op = this.opOf(view, r.seq);
      return {
        ...r, after: op.after.map((b) => ({ seq: b, label: this.opOf(view, b).label })),
        plannedMachine: op.machine, way: run?.way ?? null, mode: op.mode,
        // Why its first sheet is rejected, until the supervisor has acted
        rejectedWhy: rejected.get(runKey(woId, r.seq)) ?? null,
        jobWork: jobWork.filter((j) => j.seq === r.seq).map((j) => ({ id: j.id, number: j.number, status: j.status, worker: j.worker })), startedAt: run?.startedAt ?? null, finishedAt: run?.finishedAt ?? null,
        pause: run?.pause ? `${run.pause.reasonLabel}${run.pause.note ? `: ${run.pause.note}` : ''}` : null,
        qc: !q ? null : {
          firstSheet: q.gate.firstSheet ? q.firstSheet : 'not_needed', lots: q.gate.lots || q.lots.length > 0,
          pending: q.pending, accepted: q.accepted, held: q.held, rework: q.rework, rejected: q.rejected,
        },
      };
    });
    return {
      wo: { id: view.id, number: view.number, status: view.status, productName: view.productName, clientName: view.clientName, dueDate: view.dueDate, priority: view.priority, targetQty: view.targetQty, orders: view.orders },
      cards, forecast: this.forecastFrom(view, runs, qc),
    };
  }

  private async rows(ctx: Ctx, statuses: string[] = ISSUING) {
    const rank = sql`case ${workOrders.priority} when 'urgent' then 0 when 'high' then 1 else 2 end`;
    const open = await ctx.tx.select({ id: workOrders.id }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id))
      .where(and(inArray(documents.status, statuses), inPlants(ctx, workOrders.plantId))).orderBy(rank, asc(workOrders.dueDate), desc(workOrders.createdAt));
    const views = [];
    for (const w of open) views.push(await this.workOrders.get(ctx, w.id));
    return this.rowsOf(views);
  }

  private rowsOf(views: View[]) {
    const out = [];
    for (const v of views) {
      for (const o of v.operations) {
        // Being scheduled: To place, then Placed until it is released on its card. Placed outside (job work): not run
        // here; it reads Job work while it waits for that step
        const state = !o.released && !o.run ? (o.placed ? 'Placed' : 'To place') : o.mode === 'outside' && !o.run ? 'Job work' : o.state ?? '';
        out.push({
          id: `${v.id}|${o.seq}`, woId: v.id, woNumber: v.number, woStatus: v.status, productName: v.productName, priority: v.priority, dueDate: v.dueDate,
          seq: o.seq, label: o.label, process: o.process, orderId: o.orderId, sobNumber: o.sobNumber, orderProduct: o.orderProduct, orderClient: o.orderClient, machine: o.run?.machineName ?? (o.run ? 'By hand' : o.machine), shift: o.run?.shiftName ?? o.shift, operatorName: o.run?.operatorName ?? null,
          inQty: o.inQty, inUnit: o.inUnit, outQty: o.outQty, outUnit: o.outUnit, good: o.run?.good ?? 0, sorting: o.run?.sorting ?? 0, scrap: o.run?.scrap ?? 0, waste: o.run?.waste ?? 0, state, tab: state === REJECTED && o.run ? 'running' : tabOf(state),
          placed: o.placed, ends: o.ends,
        });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ start, pause, resume

  /**
   * Started (PDF page 10): in house (one placed outside is refused: it goes by Job Work), on the planned machine or another that
   * does the operation (with why), by an authorised operator, in a shift; refused naming every readiness check not met.
   * Its reserved tools are issued to it; the work order is Running from its first start
   */
  async start(ctx: Ctx, woId: string, seq: number, input: StartInput, phone: { selfCheck?: boolean; firstSheetLater?: boolean } = {}) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const slot = await this.slotOf(ctx, woId, seq);
    const inHouse = await this.machinesFor(ctx, view.plantId, op.operation);
    const planned = slot?.mode === 'machine' ? slot.machineId : null;
    let machineId: string | null = input.machineId ?? planned;
    if (!machineId && inHouse.length) {
      if (slot?.mode === 'manual') machineId = null;
      else throw new DomainError(`Which machine runs ${op.label}? (${inHouse.map((m) => m.name).join(', ')})`, 422);
    }
    if (machineId && !inHouse.some((m) => m.id === machineId)) throw new DomainError(`That machine does not do ${op.label} in house: choose one of ${inHouse.map((m) => m.name).join(', ') || 'none (by hand)'}`, 422);
    // Started on a machine other than the planned one: what that machine can take is asked again, as when it was placed
    // (the architecture flow, APS: a 6-colour job only on a 6-colour press)
    if (machineId && machineId !== planned) {
      const unfit = machineFitWhy(inHouse.find((m) => m.id === machineId)!, op, await jobAskOf(this.details, ctx, view), (await this.settings.get<string>(ctx, COLOURS_OVER_PRESS, { plantId: view.plantId })).value);
      if (unfit) throw new DomainError(unfit, 409);
    }
    const wayReason = typeof input.wayReason === 'string' ? input.wayReason.trim() : '';
    const differs = machineId !== planned && slot?.mode === 'machine' ? 'it is planned on another machine' : null;
    if (differs && wayReason.length < MIN_REASON) throw new DomainError(`Say why it is started this way (at least ${MIN_REASON} characters): ${differs}`, 422);
    if (wayReason.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
    if (machineId) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`run-machine:${machineId}`}))`);
    const runs = await runsOf(ctx, [woId]);
    const why = await this.startFacts(ctx, view, op, runs, machineId, slot?.mode === 'outside', await this.qcOf(ctx, view, runs));
    if (why.length) throw new DomainError(`${op.label} can't start: ${why.join('; ')}`, 409);
    const operatorId = await this.operatorOf(ctx, view.plantId, input.operatorId, { machineId, operation: op.operation });
    const shiftId = await this.shiftOf(ctx, view.plantId, input.shiftId ?? slot?.shiftId ?? null);
    const helperIds = await this.helpersOf(ctx, view.plantId, input.helperIds, operatorId);
    // The QC its process asks now stays with this run (step 9)
    const gate = await this.qc.gateOf(ctx, op.operation);
    // Its first sheet checked at Start (owner 2026-12-25; a setting): it starts, its start time now, once a first sheet passes
    // The new flow (owner 2026-12-28): Start opens the Make Ready, its die and first sheet are checked in there
    const flow = await this.flowOn(ctx, view.plantId);
    if (flow && machineId && !gate.firstSheet && op.operation !== BLANKING) gate.firstSheet = !!await this.qc.templateFor(ctx, woId, op.operation, view.operations.map((o) => o.operation));
    const phase = !flow ? null : op.operation !== BLANKING && (machineId || gate.firstSheet) ? 'make_ready' as const : 'production' as const;
    const atStart = !flow && gate.firstSheet && await this.firstSheetAtStart(ctx, view.plantId);
    // From the operator's phone, a process whose first sheet QC passes itself: started, its first sheet waits for QC
    if (atStart && !input.firstSheet && !phone.firstSheetLater) throw new DomainError(`${op.label} asks first-sheet QC: give its result at Start (the inspector and every check point); it starts once a first sheet passes`, 422);
    const [made] = await ctx.tx.insert(workOrderRuns).values({
      tenantId: ctx.tenantId, woId, seq, phase, way: 'in_house', wayReason: differs ? wayReason : (wayReason || null), machineId, operatorId, helperIds, shiftId, startedBy: ctx.userId,
      qcFirstSheet: gate.firstSheet, qcLots: gate.lots, qcRework: gate.reworkAllowed,
    }).returning({ id: workOrderRuns.id });
    if (phase) await this.openPhase(ctx, made.id, phase, operatorId);
    if (atStart && !phone.firstSheetLater) {
      const qc = (await this.qcOf(ctx, view, await runsOf(ctx, [woId]))).get(seq) as OpQc;
      const checked = await this.qc.inspect(ctx, { id: view.id, number: view.number, plantId: view.plantId, status: view.status, operations: view.operations.map((o) => o.operation) }, op, qc,
        { kind: 'first_sheet', inspectorId: input.firstSheet?.inspectorId ?? null, points: input.firstSheet?.points ?? [], note: input.firstSheet?.note }, { selfCheck: phone.selfCheck });
      // Not started on a failed first sheet: the setup is adjusted and a new first sheet checked
      if (checked.result !== 'approved') throw new DomainError(`The first sheet failed QC: adjust the setup and check a new first sheet; ${op.label} starts once one passes`, 422);
    }
    // Its tools go out to it (the PDF tool cycle: Ready > Reserved > Issued): every registered tool it uses
    for (const toolId of this.toolIdsOf(view, op)) await this.tools.move(ctx, toolId, 'issue', { docId: woId, issuedTo: `${view.number} operation ${seq} ${op.label}` });
    if (view.status === 'released') await this.docs.transition(ctx, { id: woId, action: 'start' });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: op.state, to: phase ? PHASE_WORDS[phase] : 'Running' }], reason: differs ? `Started on another machine: ${wayReason}` : `Operation ${seq} ${op.label} started` });
    return this.console(ctx, woId, seq);
  }

  /** Whether the first sheet is checked at Start (owner 2026-12-25), at the plant */
  private async firstSheetAtStart(ctx: Ctx, plantId: string) {
    return (await this.settings.get<boolean>(ctx, FIRST_SHEET_AT_START, { plantId })).value !== false;
  }

  /** The registered tools an operation uses (its kinds: plates for printing, the die for die cutting …) */
  private toolIdsOf(view: View, op: Op): string[] {
    const kinds = OPERATION_TOOLS[op.operation] ?? [];
    return [...new Set(view.tools.filter((t) => kinds.includes(t.kind) && t.toolId).map((t) => t.toolId as string))];
  }

  /** An operator of the plant, active and authorised for the machine and process (Employees' machines and skills) */
  async operatorOf(ctx: Ctx, plantId: string, given: string | null | undefined, at: { machineId: string | null; operation: string }) {
    if (!given) throw new DomainError('Who runs it? Choose the operator (Master › Employees)', 422);
    const [p] = await ctx.tx.select({ id: floorPeople.id, plantId: floorPeople.plantId, status: floorPeople.status, name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.id, given)).limit(1);
    if (!p) throw new DomainError('Operator not found', 404);
    if (p.plantId !== plantId) throw new DomainError(`${p.name} works at another plant`, 422);
    if (p.status !== 1) throw new DomainError(`${p.name} is inactive (Master › Employees)`, 422);
    const why = await this.people.refusal(ctx, p.id, at);
    if (why) throw new DomainError(why, 422);
    return p.id;
  }

  /** The helpers of a run: active people of the plant, each once, never the operator; none is fine */
  async helpersOf(ctx: Ctx, plantId: string, given: string[] | null | undefined, operatorId: string | null) {
    const ids = [...new Set((given ?? []).filter(Boolean))];
    if (!ids.length) return [];
    if (ids.length > MAX_HELPERS) throw new DomainError(`At most ${MAX_HELPERS} helpers on one operation`, 422);
    const found = await ctx.tx.select({ id: floorPeople.id, plantId: floorPeople.plantId, status: floorPeople.status, name: floorPeople.name }).from(floorPeople).where(inArray(floorPeople.id, ids));
    for (const id of ids) {
      const p = found.find((x) => x.id === id);
      if (!p) throw new DomainError('Helper not found', 404);
      if (p.id === operatorId) throw new DomainError(`${p.name} runs it: the operator is not also a helper`, 422);
      if (p.plantId !== plantId) throw new DomainError(`${p.name} works at another plant`, 422);
      if (p.status !== 1) throw new DomainError(`${p.name} is inactive (Master › Employees)`, 422);
    }
    return ids;
  }

  async shiftOf(ctx: Ctx, plantId: string, given: string | null) {
    if (!given) return null;
    const [s] = await ctx.tx.select({ id: shifts.id, plantId: shifts.plantId, status: shifts.status, name: shifts.name }).from(shifts).where(eq(shifts.id, given)).limit(1);
    if (!s || s.plantId !== plantId) throw new DomainError('Shift not found at this plant', 404);
    if (s.status !== 1) throw new DomainError(`The ${s.name} shift is turned off`, 422);
    return s.id;
  }

  private async liveRun(ctx: Ctx, woId: string, seq: number, label: string) {
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, woId), eq(workOrderRuns.seq, seq))).for('update').limit(1);
    if (!run) throw new DomainError(`${label} is not started`, 409);
    if (run.status === 'done') throw new DomainError(`${label} is finished`, 409);
    return run;
  }

  /** Paused with a downtime reason (Master › Reasons › Downtime; its note when the reason asks for one) */
  async pause(ctx: Ctx, woId: string, seq: number, input: PauseInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    if (run.way === 'job_work') throw new DomainError(`${op.label} runs at the job worker: nothing to pause here`, 409);
    if (run.status === 'paused') throw new DomainError(`${op.label} is paused already: resume it first`, 409);
    if (run.phase === 'count' || run.phase === 'counted') throw new DomainError(`${op.label}'s production is stopped: give its count`, 409);
    const reason = await this.reasonOf(ctx, 'downtime', input.reason, input.note, 'Why is it paused?');
    await ctx.tx.insert(workOrderRunPauses).values({ tenantId: ctx.tenantId, runId: run.id, reasonId: reason.id, note: noteOf(input.note), pausedBy: ctx.userId });
    await ctx.tx.update(workOrderRuns).set({ status: 'paused' }).where(eq(workOrderRuns.id, run.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: 'Running', to: 'Paused' }], reason: `${reason.label}${noteOf(input.note) ? `: ${noteOf(input.note)}` : ''}` });
    return this.console(ctx, woId, seq);
  }

  /**
   * Its order's hold, for an operation under way (owner 2027-01-02): since when and why, who stopped it, and whether that
   * still has to be said. Counting what was made already is not held
   */
  private async holdOf(ctx: Ctx, view: View, op: Op, run: RunSummary | null) {
    const hold = run && run.status !== 'done' ? await holdNow(ctx, view.id, op.orderId) : null;
    if (!hold) return null;
    const inHouse = run?.way !== 'job_work' && !run?.operatorDoneAt && !['count', 'counted'].includes(run?.phase ?? '');
    const stopped = inHouse ? await stopSince(ctx, view.id, op.seq, hold.since) : null;
    return { ...hold, inHouse, stopped, needsStop: inHouse && !stopped, why: (await orderHeld(ctx, view.id, `go on with ${op.label}`, op.orderId))?.message ?? '' };
  }

  /** Stopped because its order is on hold: said by its operator (personId) or the supervisor; a running one is paused with that reason */
  async holdStopped(ctx: Ctx, woId: string, seq: number, input: { personId?: string | null; note?: unknown } = {}) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    const hold = await this.holdOf(ctx, view, op, (await runsOf(ctx, [woId])).get(runKey(woId, seq)) ?? null);
    if (!hold) throw new DomainError(`No order of ${view.number} is on hold`, 409);
    if (!hold.inHouse) throw new DomainError(run.way === 'job_work' ? `${op.label} runs at the job worker: say it on its job work order` : `${op.label} is stopped: only its count is left`, 409);
    if (hold.stopped) return this.console(ctx, woId, seq);
    const note = noteOf(input.note);
    if (run.status === 'running') {
      await ctx.tx.insert(workOrderRunPauses).values({ tenantId: ctx.tenantId, runId: run.id, reasonId: await holdReasonId(ctx), note: `${hold.orders.join(', ')}: ${hold.reason}`.slice(0, 500), pausedBy: ctx.userId });
      await ctx.tx.update(workOrderRuns).set({ status: 'paused' }).where(eq(workOrderRuns.id, run.id));
    }
    await ctx.tx.insert(holdStops).values({ tenantId: ctx.tenantId, woId, seq, personId: input.personId ?? null, note, stoppedAt: new Date(), createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: run.status === 'running' ? 'Running' : 'Paused', to: 'Stopped' }], reason: `${hold.orders.join(', ')} on hold: ${op.label} stopped${note ? `: ${note}` : ''}`.slice(0, 500) });
    return this.console(ctx, woId, seq);
  }

  /** Resumed (its machine running nothing else meanwhile, its order not on hold) */
  async resume(ctx: Ctx, woId: string, seq: number) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    if (run.status !== 'paused') throw new DomainError(`${op.label} is running: nothing to resume`, 409);
    await assertOrdersNotHeld(ctx, woId, `go on with ${op.label}`, op.orderId);
    const down = await machineDownOf(ctx, run.machineId);
    if (down) throw new DomainError(`Its machine is down (${down.number}, ${down.status.replace(/_/g, ' ')}): it resumes once maintenance releases it`, 409);
    if (run.machineId) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`run-machine:${run.machineId}`}))`);
    const busy = await this.busyWith(ctx, run.machineId, woId, seq);
    if (busy) throw new DomainError(`Its machine is running ${busy}: pause or finish that first`, 409);
    await ctx.tx.update(workOrderRunPauses).set({ resumedAt: new Date(), resumedBy: ctx.userId }).where(and(eq(workOrderRunPauses.runId, run.id), isNull(workOrderRunPauses.resumedAt)));
    await ctx.tx.update(workOrderRuns).set({ status: 'running' }).where(eq(workOrderRuns.id, run.id));
    // Its machine was repaired meanwhile and asks its first sheet again: a new Make Ready (owner 2026-12-28)
    if (run.phase === 'make_ready' || run.phase === 'ready' || run.phase === 'production') {
      const [last] = await ctx.tx.select({ startedAt: workOrderRunPhases.startedAt }).from(workOrderRunPhases).where(eq(workOrderRunPhases.runId, run.id)).orderBy(desc(workOrderRunPhases.startedAt)).limit(1);
      if (run.firstSheetSince && last && run.firstSheetSince > last.startedAt) {
        if (run.phase !== 'make_ready') { await this.closePhase(ctx, run.id); await this.openPhase(ctx, run.id, 'make_ready', run.operatorId); }
        await ctx.tx.update(workOrderRuns).set({ phase: 'make_ready', toolsOkAt: null }).where(eq(workOrderRuns.id, run.id));
      }
    }
    // Running again answers a plate / die problem told from the phone
    await ctx.tx.update(operatorReports).set({ status: 'done', answeredBy: ctx.userId, answeredAt: new Date() })
      .where(and(eq(operatorReports.woId, woId), eq(operatorReports.seq, seq), eq(operatorReports.kind, 'tool'), sql`${operatorReports.status} <> 'done'`));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: 'Paused', to: 'Running' }], reason: `Operation ${seq} ${op.label} resumed` });
    return this.console(ctx, woId, seq);
  }

  /** A reason of the kind by its code: active, with its note when it asks for one */
  private async reasonOf(ctx: Ctx, kind: 'downtime' | 'waste' | 'close_short' | 'qc_cause', code: unknown, note: unknown, ask: string) {
    const r = await reasonByCode(ctx, kind, typeof code === 'string' ? code : null);
    if (!r) throw new DomainError(`${ask} Choose a reason (Master › Reasons)`, 422);
    if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    if (r.needsNote && !noteOf(note)) throw new DomainError(`"${r.label}" needs a note: say what happened`, 422);
    return r;
  }

  /**
   * The waste of an entry worked out (owner 2026-12-25: only the good is typed): what was run, in the out unit, less the
   * good. Its reason the one chosen, else Process waste (Master › Reasons)
   */
  async wasteOf(ctx: Ctx, op: { inQty: number; outQty: number; label: string; inUnit: string; outUnit: string }, good: number, run: unknown, given: { waste?: unknown; wasteReason?: unknown; note?: unknown }, sorting = 0) {
    const kept = good + sorting;
    let waste: number;
    let used: number;
    if (run !== undefined && run !== null && run !== '') {
      const r = Number(run);
      if (!Number.isFinite(r) || r <= 0) throw new DomainError(`How many ${op.inUnit} were run? A number above 0`, 422);
      used = roundTo(r, 3);
      const made = op.outQty > 0 && op.inQty > 0 ? Math.floor(roundTo((used * op.outQty) / op.inQty, 3)) : Math.floor(used);
      if (kept > made) throw new DomainError(`${good} good${sorting ? ` and ${sorting} sorting` : ''} ${op.outUnit} is more than the ${used} ${op.inUnit} run make (${made} ${op.outUnit})`, 422);
      waste = made - kept;
    } else {
      waste = countOf(given.waste, `Waste ${op.outUnit}`);
      used = inputFor(op as never, kept, waste);
    }
    if (kept + waste <= 0) throw new DomainError(`Give the good ${op.outUnit} (and the ${op.inUnit} run)`, 422);
    const chosen = typeof given.wasteReason === 'string' && given.wasteReason.trim() ? given.wasteReason : null;
    const reason = waste > 0 ? await this.reasonOf(ctx, 'waste', chosen ?? 'PROCESS', given.note, 'Why is it waste?') : null;
    return { waste, used, reason };
  }

  // ------------------------------------------------------------------ output entries

  /**
   * An output entry (PDF page 11 Run and record): good and waste in the out unit (waste with its reason), never more
   * input than is ready for it; the material it used posted at once: the board out of the job's work in process (Job
   * consumption), the floor items out of the floor on their MR lines. Each material's quantity is the plan's share by
   * default, or the one given
   */
  async record(ctx: Ctx, woId: string, seq: number, input: EntryInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    if (run.way === 'job_work') throw new DomainError(`${op.label} runs at the job worker: receive what comes back on its job work order`, 409);
    if (run.phase) throw new DomainError(`${op.label}: stop its Production, then give its count`, 409);
    const good = countOf(input.good, `Good ${op.outUnit}`);
    const worked = await this.wasteOf(ctx, op, good, input.run, input);
    const waste = worked.waste;
    // Posted again with its scan ID (a double click, a scanner sending twice: PDF page 26): the entry it made, once
    const scanId = typeof input.scanId === 'string' && input.scanId.trim() ? input.scanId.trim() : null;
    if (scanId && scanId.length > 80) throw new DomainError('The scan ID is at most 80 characters', 422);
    if (scanId) {
      const [was] = await ctx.tx.select({ entryNo: workOrderOutputs.entryNo, good: workOrderOutputs.goodQty, waste: workOrderOutputs.wasteQty, cancelledAt: workOrderOutputs.cancelledAt })
        .from(workOrderOutputs).where(and(eq(workOrderOutputs.runId, run.id), eq(workOrderOutputs.scanId, scanId))).limit(1);
      if (was) {
        if (was.cancelledAt) throw new DomainError(`Scan ${scanId} was entry ${was.entryNo}, which is cancelled: record it with a new scan`, 409);
        if (was.good !== good || was.waste !== waste) throw new DomainError(`Scan ${scanId} is entry ${was.entryNo} already (${was.good} good, ${was.waste} waste): another count needs a new scan`, 409);
        return { ...(await this.console(ctx, woId, seq)), repeated: was.entryNo };
      }
    }
    // What was made before a sudden stop (machine broken, plate problem) is counted while it stands
    if (run.status === 'paused' && !run.countDue) throw new DomainError(`${op.label} is paused: resume it first`, 409);
    const wasteReason = worked.reason;
    const used = worked.used;
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    // The first sheet passes QC before any output is recorded (PDF page 25 First sheet)
    const firstSheet = run.countDue ? null : this.qc.recordWhy(qc.get(seq));
    if (firstSheet) throw new DomainError(`${op.label}: ${firstSheet}`, 409);
    const outside = (await outsideOf(ctx, woId)).get(seq) ?? 0;
    const left = this.ready(view, op, runs, qc, outside);
    if (roundTo(used - left, 3) > 0) {
      if (outside > 0) throw new DomainError(`Only ${left} ${op.inUnit} ${left === 1 ? 'is' : 'are'} still to run in house (${outside} at the job worker): this entry uses ${used}`, 422);
      const from = op.after.length ? `the good output of ${op.after.map((b) => `${b} ${this.opOf(view, b).label}`).join(', ')} so far` : 'what was issued for it';
      throw new DomainError(`Only ${left} ${op.inUnit} ${left === 1 ? 'is' : 'are'} ready for ${op.label} (${from}): this entry uses ${used}`, 422);
    }
    const operatorId = input.operatorId && input.operatorId !== run.operatorId ? await this.operatorOf(ctx, view.plantId, input.operatorId, { machineId: run.machineId, operation: op.operation }) : run.operatorId as string;
    const shiftId = input.shiftId ? await this.shiftOf(ctx, view.plantId, input.shiftId) : run.shiftId;
    const [{ n }] = await ctx.tx.select({ n: sql<number>`coalesce(max(${workOrderOutputs.entryNo}), 0)::int` }).from(workOrderOutputs).where(eq(workOrderOutputs.runId, run.id));
    const entryNo = n + 1;
    const [out] = await ctx.tx.insert(workOrderOutputs).values({
      tenantId: ctx.tenantId, runId: run.id, woId, seq, entryNo, goodQty: good, wasteQty: waste, wasteReasonId: wasteReason?.id ?? null, inputQty: String(used), operatorId, shiftId,
      note: noteOf(input.note), scanId, createdBy: ctx.userId,
    }).returning({ id: workOrderOutputs.id });
    await this.useMaterials(ctx, view, op, { outputId: out.id, entryNo, used, materials: input.materials });
    if (run.countDue) await ctx.tx.update(workOrderRuns).set({ countDue: false }).where(eq(workOrderRuns.id, run.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} entry ${entryNo}`, from: null, to: `${good} good, ${waste} waste ${op.outUnit}` }], reason: `${view.number} operation ${seq} ${op.label}, entry ${entryNo}` });
    return { ...(await this.console(ctx, woId, seq)), repeated: null as number | null };
  }

  /** The material an entry used, posted: store material out of the job's work in process, floor items out of the floor; the plan's share, or as given */
  async useMaterials(ctx: Ctx, view: View, op: Op, e: { outputId: string; entryNo: number; used: number; materials?: EntryInput['materials'] }) {
    const { entryNo, used } = e;
    const woId = view.id;
    const seq = op.seq;
    const given = new Map((Array.isArray(e.materials) ? e.materials : []).filter((m) => m?.mrLineId).map((m) => [String(m.mrLineId), m.quantity]));
    const lines = await this.materialsOf(ctx, view, op);
    for (const id of given.keys()) if (!lines.some((l) => l.mrLineId === id)) throw new DomainError('A material given is not one of this operation\'s', 422);
    const reason = `${view.number} operation ${seq} ${op.label}, entry ${entryNo}`;
    for (const l of lines) {
      const raw = given.has(l.mrLineId) ? Number(given.get(l.mrLineId)) : defaultUse(l.planned, op.inQty, used, l.decimals, l.left);
      if (!Number.isFinite(raw) || raw < 0) throw new DomainError(`"${l.itemName}": the quantity used is 0 or more`, 422);
      const q = roundTo(raw, l.decimals);
      if (q <= 0) continue;
      if (roundTo(q - l.room, 3) > 0) {
        throw new DomainError(l.source === 'wip'
          ? `"${l.itemName}": only ${l.room} ${l.uom} of it ${l.room === 1 ? 'is' : 'are'} in the job's work in process${l.disputed > 0 ? ` free of the handover difference (${l.disputed} disputed)` : ''} (${q} used): ask for more (Extra material)`
          : `"${l.itemName}": only ${l.room} ${l.uom} of it ${l.room === 1 ? 'is' : 'are'} left on its MR line (${q} used)`, 422);
      }
      if (l.source === 'wip') {
        // Out of the job's work in process, its oldest lots first (SAP 261 against the order)
        let rest = q;
        const legs = [];
        for (const lot of await this.wipLots(ctx, woId, l.itemId)) {
          if (rest <= 0) break;
          const take = roundTo(Math.min(rest, lot.quantity), 3);
          legs.push({ movementType: 'used_by_job', itemId: l.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, stockType: 'unrestricted', specialStock: 'job', specialRef: woId, quantity: take });
          rest = roundTo(rest - take, 3);
        }
        const posted = await this.ledger.post(ctx, { reference: { docId: woId }, idempotencyKey: `WO:${woId}:${seq}:${entryNo}:${l.mrLineId}`, reason, lines: legs }, { fromDocument: true });
        await ctx.tx.insert(workOrderOutputMaterials).values({ tenantId: ctx.tenantId, outputId: e.outputId, mrLineId: l.mrLineId, itemId: l.itemId, source: l.source, quantity: String(q), uom: l.uom, materialDocId: posted.id });
      } else {
        // Out of the floor on its MR line (floor stock used at the step: manufacturing F4, D4)
        if (!l.placeId) throw new DomainError(`"${l.itemName}" has no floor place at this plant (Master › Storage Policy or a Production floor location)`, 422);
        if (roundTo(q - l.there, 3) > 0) throw new DomainError(`"${l.itemName}": ${l.place} has ${l.there} ${l.uom} (${q} used): bring it from the store first (Floor supply)`, 409);
        // Lot by lot, the earliest expiry first: one issue on its MR line each
        let rest = q;
        for (const lot of await this.floorLots(ctx, l.itemId, l.placeId)) {
          if (rest <= 0) break;
          const take = roundTo(Math.min(rest, lot.quantity), l.decimals);
          if (take <= 0) continue;
          const r = await this.mrs.issue(ctx, {
            mrId: (view.mr as NonNullable<View['mr']>).id, lineId: l.mrLineId, storageLocationId: l.placeId, batch: lot.batch, quantity: take, uom: l.uom, referenceDocId: woId,
            idempotencyKey: `WO:${woId}:${seq}:${entryNo}:${l.mrLineId}:${lot.batch}`, reason, usedAtStep: true,
          });
          await ctx.tx.insert(workOrderOutputMaterials).values({ tenantId: ctx.tenantId, outputId: e.outputId, mrLineId: l.mrLineId, itemId: l.itemId, source: l.source, quantity: String(take), uom: l.uom, materialDocId: r.materialDocument.id });
          rest = roundTo(rest - take, l.decimals);
        }
      }
    }
  }

  /**
   * An entry cancelled with why (a wrong count): its stock postings reversed (the board back into the work in process,
   * the floor items back on the floor and on their MR lines). Refused once the operation is finished, or when a later
   * operation already used its good output
   */
  async cancelEntry(ctx: Ctx, woId: string, seq: number, entryNo: number, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why the entry is cancelled (at least ${MIN_REASON} characters)`, 422);
    if (why.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const [was] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, woId), eq(workOrderRuns.seq, seq))).limit(1);
    if (was?.phase) return this.recount(ctx, view, op, was, entryNo, why);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    const [e] = await ctx.tx.select().from(workOrderOutputs).where(and(eq(workOrderOutputs.runId, run.id), eq(workOrderOutputs.entryNo, entryNo))).limit(1);
    if (!e) throw new DomainError(`${op.label} has no entry ${entryNo}`, 404);
    if (e.cancelledAt) throw new DomainError(`Entry ${entryNo} is cancelled already`, 409);
    if (e.jobWorkId) {
      const [j] = await ctx.tx.select({ status: documents.status, number: documents.number }).from(documents).where(eq(documents.id, e.jobWorkId)).limit(1);
      if (j?.status !== 'sent') throw new DomainError(`Entry ${entryNo} came back on ${j?.number ?? 'a job work order'}, which is ${j?.status ?? 'gone'}: it stays`, 409);
    }
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    // What goes on after the cancel: less what this entry gave, its accepted good (all of it, not under QC: PDF page 33) and its sorting
    const mineQc = qc.get(seq) as OpQc;
    const goodAfter = mineQc.forward - (mineQc.lots.find((l) => l.outputId === e.id)?.standing.accepted ?? e.goodQty) - e.sortingQty;
    for (const next of view.operations.filter((o) => o.after.includes(seq))) {
      const usedNext = runs.get(runKey(woId, next.seq))?.input ?? 0;
      if (roundTo(usedNext - goodAfter, 3) > 0) throw new DomainError(`${next.seq} ${next.label} used ${usedNext} ${next.inUnit} of ${op.label}'s output: cancel its entries first`, 409);
    }
    await this.undoEntry(ctx, view, op, e, why);
    // What came back from a job worker: its Job Work Receipt is cancelled with it (0367)
    if (e.jobWorkId) {
      const [r] = await ctx.tx.select({ id: jobWorkReceipts.id }).from(jobWorkReceipts).where(eq(jobWorkReceipts.outputId, e.id)).limit(1);
      if (r) await this.docs.transition(ctx, { id: r.id, action: 'cancel', reason: why });
      // Its reusable waste that came back unused is at the job worker again: not when it is used since
      await this.reusable.lock(ctx);
      const lots = await this.reusable.withJobWork(ctx, e.jobWorkId);
      await this.reusable.cancelBack(ctx, e.id, why);
      for (const l of lots) await this.reusable.notOverdrawn(ctx, l.woId, l.seq, l.woNumber);
    }
    return this.console(ctx, woId, seq);
  }

  /** An entry's stock postings reversed and its QC records with it */
  private async undoEntry(ctx: Ctx, view: View, op: Op, e: typeof workOrderOutputs.$inferSelect, why: string) {
    const { id: woId } = view;
    const { seq } = op;
    const { entryNo } = e;
    const mats = await ctx.tx.select().from(workOrderOutputMaterials).where(eq(workOrderOutputMaterials.outputId, e.id));
    const text = `${view.number} operation ${seq} ${op.label}, entry ${entryNo} cancelled: ${why}`;
    for (const m of mats) {
      if (m.source === 'floor') {
        await this.ledger.reverse(ctx, m.materialDocId, text, { forMrLineId: m.mrLineId, fromDocument: true });
        await this.mrs.takeReturn(ctx, (view.mr as NonNullable<View['mr']>).id, m.mrLineId, Number(m.quantity));
      } else {
        await this.ledger.reverse(ctx, m.materialDocId, text, { fromDocument: true });
      }
    }
    await ctx.tx.update(workOrderOutputs).set({ cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: why }).where(eq(workOrderOutputs.id, e.id));
    await this.qc.cancelWithEntry(ctx, e.id);
    // Its reusable waste goes with it: not when a Make Ready (of this job or another) already used it
    if (e.scrapQty > 0 || e.sortingQty > 0) {
      await this.reusable.lock(ctx);
      await this.reusable.notOverdrawn(ctx, woId, seq, op.label);
    }
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq} entry ${entryNo}`, from: `${e.goodQty} good, ${e.sortingQty ? `${e.sortingQty} sorting, ` : ''}${e.scrapQty ? `${e.scrapQty} scrap, ` : ''}${e.wasteQty} waste`, to: 'cancelled' }], reason: why });
  }

  /**
   * A count given wrong (owner 2026-12-28): all of it goes, its postings reversed, and the operation waits for its count
   * again, finished or not. Refused once the one after it started, its Sorting pieces are checked, or its pieces are received
   */
  private async recount(ctx: Ctx, view: View, op: Op, run: typeof workOrderRuns.$inferSelect, entryNo: number, why: string) {
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: its counts stay`, 409);
    const live = await ctx.tx.select().from(workOrderOutputs).where(and(eq(workOrderOutputs.runId, run.id), isNull(workOrderOutputs.cancelledAt), isNull(workOrderOutputs.jobWorkId)));
    if (!live.some((e) => e.entryNo === entryNo)) throw new DomainError(`${op.label} has no count ${entryNo} to cancel`, 404);
    const next = view.operations.filter((o) => o.after.includes(op.seq) && o.run);
    if (next.length) throw new DomainError(`${next.map((o) => `${o.seq} ${o.label}`).join(', ')} ${next.length === 1 ? 'is' : 'are'} started already: the count stays`, 409);
    if (live.some((e) => e.sortingAt)) throw new DomainError('Its Sorting pieces are checked already: the count stays', 409);
    if (!view.operations.some((o) => o.after.includes(op.seq))) {
      const [got] = await ctx.tx.select({ id: workOrderReceipts.id }).from(workOrderReceipts).innerJoin(documents, eq(documents.id, workOrderReceipts.id)).where(and(eq(workOrderReceipts.woId, view.id), sql`${documents.status} <> 'cancelled'`)).limit(1);
      if (got) throw new DomainError('Finished goods are received already: cancel the receipt first', 409);
    }
    for (const e of live) await this.undoEntry(ctx, view, op, e, why);
    await ctx.tx.update(workOrderRuns).set({ phase: 'count', status: 'running', finishedAt: null, finishedBy: null, operatorDoneAt: null, operatorDoneReason: null, operatorDoneNote: null }).where(eq(workOrderRuns.id, run.id));
    return this.console(ctx, view.id, op.seq);
  }

  // ------------------------------------------------------------------ finish

  /**
   * Finished (PDF page 11 Complete operation): the ones before it done, at least one entry, and its input accounted for:
   * what is left unused (input ready for it, not run) with a close-short reason. Its tools are returned (their uses: the
   * input it ran) and go to inspection; their reservations end
   */
  async finish(ctx: Ctx, woId: string, seq: number, input: FinishInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    const runs = await runsOf(ctx, [woId]);
    const open = op.after.filter((b) => runs.get(runKey(woId, b))?.status !== 'done');
    if (open.length) throw new DomainError(`Finish ${open.map((b) => `${b} ${this.opOf(view, b).label}`).join(', ')} first: more may still come from it`, 409);
    if (run.phase && run.phase !== 'counted') throw new DomainError(`${op.label}: its Make Ready, Production and count come first`, 409);
    const mine = runs.get(runKey(woId, seq)) as RunSummary;
    const jobWork = await openJobWorkOf(ctx, woId, seq);
    if (jobWork.length) throw new DomainError(`${jobWork.map((j) => j.number ?? 'A draft job work order').join(', ')} ${jobWork.length === 1 ? 'is' : 'are'} still open: close ${jobWork.length === 1 ? 'it' : 'them'} (or cancel a draft) before ${op.label} finishes`, 409);
    if (!mine.entries) throw new DomainError(`Record ${op.label}'s output first`, 409);
    const qc = await this.qcOf(ctx, view, runs);
    // QC has accounted for every lot (PDF page 11 step 05): nothing waiting, held or in rework
    const qcOpen = this.qc.finishWhy(qc.get(seq));
    if (qcOpen) throw new DomainError(`${op.label} can't finish yet. ${qcOpen}`, 409);
    const left = this.ready(view, op, runs, qc);
    let short: { id: string; label: string } | null = null;
    if (left > 0) short = await this.reasonOf(ctx, 'close_short', input.reason, input.note, `${left} ${op.inUnit} ready for it are not used: why?`);
    await ctx.tx.update(workOrderRunPauses).set({ resumedAt: new Date(), resumedBy: ctx.userId }).where(and(eq(workOrderRunPauses.runId, run.id), isNull(workOrderRunPauses.resumedAt)));
    await ctx.tx.update(workOrderRuns).set({ status: 'done', finishedAt: new Date(), finishedBy: ctx.userId, shortReasonId: short?.id ?? null, shortNote: short ? noteOf(input.note) : null }).where(eq(workOrderRuns.id, run.id));
    // Its tools back (Ready, or to inspection when the setting says), the input it ran as their uses; their reservations for its slot end
    const ids = this.toolIdsOf(view, op);
    const out = ids.length ? await ctx.tx.select({ id: tools.id }).from(tools).where(and(inArray(tools.id, ids), eq(tools.condition, 'issued'), eq(tools.issuedDocId, woId))) : [];
    for (const t of out) await this.tools.move(ctx, t.id, 'return', { uses: Math.max(1, Math.round(mine.input)), note: `Back from ${view.number} operation ${seq} ${op.label}` });
    const slot = await this.slotOf(ctx, woId, seq);
    if (slot) await ctx.tx.update(toolReservations).set({ status: 'released' }).where(and(eq(toolReservations.slotId, slot.id), eq(toolReservations.status, 'active')));
    await this.audit.record(ctx, {
      docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: mine.word, to: 'Done' }],
      reason: short ? `${left} ${op.inUnit} not used: ${short.label}${noteOf(input.note) ? `, ${noteOf(input.note)}` : ''}` : `Operation ${seq} ${op.label} finished`,
    });
    return this.console(ctx, woId, seq);
  }

  /**
   * The operator's own Finish, from the phone (owner 2026-12-26: "click on the finish then goes to QC"): the ones before
   * it done, its output counted, what is left unused with a close-short reason. Finished at once when nothing waits for
   * QC; else it reads With QC, its machine free for the next job, and is finished once QC has accounted for its output
   */
  async operatorDone(ctx: Ctx, woId: string, seq: number, input: FinishInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    if (run.way === 'job_work') throw new DomainError(`${op.label} runs at the job worker`, 409);
    if (run.countDue || (run.phase && run.phase !== 'counted')) throw new DomainError('Count what was made first', 409);
    const runs = await runsOf(ctx, [woId]);
    const qc = await this.qcOf(ctx, view, runs);
    if (!this.qc.finishWhy(qc.get(seq))) return this.finish(ctx, woId, seq, input);
    const open = op.after.filter((b) => runs.get(runKey(woId, b))?.status !== 'done');
    if (open.length) throw new DomainError(`Finish ${open.map((b) => `${b} ${this.opOf(view, b).label}`).join(', ')} first: more may still come from it`, 409);
    if ((await openJobWorkOf(ctx, woId, seq)).length) throw new DomainError(`${op.label} has a job work order open: close it first`, 409);
    const left = this.ready(view, op, runs, qc);
    const short = left > 0 ? await this.reasonOf(ctx, 'close_short', input.reason, input.note, `${left} ${op.inUnit} ready for it are not used: why?`) : null;
    await ctx.tx.update(workOrderRunPauses).set({ resumedAt: new Date(), resumedBy: ctx.userId }).where(and(eq(workOrderRunPauses.runId, run.id), isNull(workOrderRunPauses.resumedAt)));
    await ctx.tx.update(workOrderRuns).set({ status: 'running', operatorDoneAt: new Date(), operatorDoneReason: short ? String(input.reason) : null, operatorDoneNote: short ? noteOf(input.note) : null }).where(eq(workOrderRuns.id, run.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: run.status === 'paused' ? 'Paused' : 'Running', to: WITH_QC }],
      reason: short ? `${left} ${op.inUnit} not used: ${short.label}` : `Operation ${seq} ${op.label}: the operator finished, QC checks its output` });
    return this.console(ctx, woId, seq);
  }

  /** Back to the operator (a Finish pressed too early): it runs again on their phone */
  async operatorNotDone(ctx: Ctx, woId: string, seq: number) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const run = await this.liveRun(ctx, woId, seq, op.label);
    if (!run.operatorDoneAt) throw new DomainError(`${op.label} is not finished by its operator`, 409);
    if (run.machineId) await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`run-machine:${run.machineId}`}))`);
    const busy = await this.busyWith(ctx, run.machineId, woId, seq);
    if (busy) throw new DomainError(`Its machine is running ${busy}: pause or finish that first`, 409);
    await ctx.tx.update(workOrderRuns).set({ operatorDoneAt: null, operatorDoneReason: null, operatorDoneNote: null }).where(eq(workOrderRuns.id, run.id));
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: woId, action: 'update', changes: [{ field: `operation ${seq}`, from: WITH_QC, to: 'Running' }], reason: 'Given back to the operator' });
    return this.console(ctx, woId, seq);
  }

  /** The operator finished it already: once QC has accounted for all of its output it is finished, as they asked */
  private async finishDone(ctx: Ctx, woId: string, seq: number) {
    const [run] = await ctx.tx.select().from(workOrderRuns).where(and(eq(workOrderRuns.woId, woId), eq(workOrderRuns.seq, seq))).limit(1);
    if (!run?.operatorDoneAt || run.status === 'done') return;
    const c = await this.console(ctx, woId, seq);
    // Input came free since (an entry cancelled): the supervisor finishes it, saying why it is not used
    if (c.finishWhy || (c.inputLeft > 0 && !run.operatorDoneReason)) return;
    await this.finish(ctx, woId, seq, { reason: run.operatorDoneReason, note: run.operatorDoneNote });
  }

  // ------------------------------------------------------------------ in-process QC

  /**
   * A QC record on an operation (step 9; PDF pages 12 and 32): its first sheet, a lot (an output entry) split into
   * accepted, held, rework and rejected, or the recheck of what was held or reworked
   */
  async inspect(ctx: Ctx, woId: string, seq: number, input: InspectInput, phone: { selfCheck?: boolean } = {}) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const runs = await runsOf(ctx, [woId]);
    const qc = (await this.qcOf(ctx, view, runs)).get(seq) as OpQc;
    const made = await this.qc.inspect(ctx, { id: view.id, number: view.number, plantId: view.plantId, status: view.status, operations: view.operations.map((o) => o.operation) }, op, qc, input, phone);
    // The operator's first sheet beside it: passed by QC, it is answered; rejected, the operation is held for the supervisor
    if (made.kind === 'first_sheet') await ctx.tx.update(operatorReports).set(made.result === 'approved' ? { status: 'done', answeredBy: ctx.userId, answeredAt: new Date() }
      : { result: 'rejected', note: `QC: ${(typeof input.note === 'string' && input.note.trim()) || 'first sheet not OK'}`.slice(0, 500) }).where(and(eq(operatorReports.woId, woId), eq(operatorReports.seq, seq), eq(operatorReports.kind, 'first_sheet'), eq(operatorReports.status, 'open')));
    // What QC rejects is this process's scrap at once, with its cause (owner 2026-12-31): nothing to decide
    if (made.rejected > 0 && qc.rejectsToScrap && !qc.lots.find((l) => l.entryNo === made.entryNo)?.jobWorkId) {
      const cause = await this.reasonOf(ctx, 'qc_cause', input.cause, input.note, 'Whose are the rejected sheets?');
      const now = (await this.qcOf(ctx, view, runs)).get(seq) as OpQc;
      const decided = await this.qc.decide(ctx, { id: view.id, number: view.number, status: view.status, plantId: view.plantId, companyId: view.companyId }, op, now, { entryNo: made.entryNo, quantity: made.rejected, scrap: made.rejected, scrapFinal: input.scrapFinal, note: input.note }, cause);
      if (decided.reusable > 0) await this.reusable.keep(ctx, view, seq, op.outUnit);
    }
    // The Sorting it rejected as reusable waste is of this process's lot
    if ((made.reusable ?? 0) > 0) await this.reusable.keep(ctx, view, seq, op.outUnit);
    await this.finishDone(ctx, woId, seq);
    return { ...(await this.console(ctx, woId, seq)), inspected: made };
  }

  /**
   * QC's decision on a lot's rejected sheets (owner 2026-12-26): sorted good, use as is, rework, scrap, with the cause
   * (Master › Reasons › QC rejection cause); no settings, QC decides each time
   */
  async decide(ctx: Ctx, woId: string, seq: number, input: DecideInput) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const runs = await runsOf(ctx, [woId]);
    const qc = (await this.qcOf(ctx, view, runs)).get(seq) as OpQc;
    const cause = await this.reasonOf(ctx, 'qc_cause', input.cause, input.note, 'Whose are the rejected sheets?');
    const made = await this.qc.decide(ctx, { id: view.id, number: view.number, status: view.status, plantId: view.plantId, companyId: view.companyId }, op, qc, input, cause);
    if (made.reusable > 0) await this.reusable.keep(ctx, view, seq, op.outUnit);
    await this.finishDone(ctx, woId, seq);
    return { ...(await this.console(ctx, woId, seq)), decided: made };
  }

  /**
   * A decision cancelled with why (its rejected wait for a decision again): while its scrap is not settled, its rework
   * is not checked again yet and what it let go on is not used by the operations after it
   */
  async cancelDecision(ctx: Ctx, woId: string, seq: number, id: string, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why the decision is cancelled (at least ${MIN_REASON} characters)`, 422);
    if (why.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    const d = await this.qc.decisionOf(ctx, woId, id);
    if (d.seq !== seq) throw new DomainError('Decision not found', 404);
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: its decisions stay`, 409);
    const runs = await runsOf(ctx, [woId]);
    const qc = (await this.qcOf(ctx, view, runs)).get(seq) as OpQc;
    const lot = qc.lots.find((l) => l.outputId === d.outputId);
    if (!lot) throw new DomainError('Its output entry is cancelled', 409);
    if (lot.standing.rework < d.reworkQty) throw new DomainError(`Its ${d.reworkQty} rework ${d.reworkQty === 1 ? 'was' : 'were'} checked again already: the decision stays`, 409);
    const goes = d.sortedQty + d.useAsIsQty;
    for (const next of view.operations.filter((o) => o.after.includes(seq))) {
      const usedNext = runs.get(runKey(woId, next.seq))?.input ?? 0;
      if (goes > 0 && roundTo(usedNext - (forwardTo(qc, op, next.orderId, view.orders) - goes), 3) > 0) throw new DomainError(`${next.seq} ${next.label} used ${usedNext} ${next.inUnit} of ${op.label}'s accepted output: the ${goes} it let go on stay`, 409);
    }
    if (d.scrapQty > 0 && op.outUnit === 'pcs') {
      const [{ used }] = await ctx.tx.select({ used: sql<number>`coalesce(sum(${workOrderMakeReadyUses.quantity}), 0)::int` }).from(workOrderMakeReadyUses).innerJoin(workOrderRuns, eq(workOrderRuns.id, workOrderMakeReadyUses.runId))
        .where(and(eq(workOrderRuns.woId, woId), eq(workOrderMakeReadyUses.fromSeq, seq)));
      if (used > 0 && used > qc.scrapMade - d.scrapQty) throw new DomainError(`A later Make Ready used ${used} of ${op.label}'s scrap: the decision stays`, 409);
    }
    if (d.scrapQty > 0) await this.reusable.lock(ctx);
    await this.qc.cancelDecision(ctx, woId, d, lot.entryNo, why);
    // Its reusable waste goes with it: not when a Make Ready (of this job or another) already used it
    if (d.scrapQty > 0 && op.outUnit !== 'pcs') await this.reusable.notOverdrawn(ctx, woId, seq, op.label);
    return this.console(ctx, woId, seq);
  }

  /** In-process QC's queue (the In-process QC page): first sheets and lots waiting, held, in rework, rejected, or done */
  async qcQueue(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    return this.qc.queue(ctx, () => this.qcRows(ctx), query);
  }

  private async qcRows(ctx: Ctx): Promise<QueueRow[]> {
    const out: QueueRow[] = [];
    for (const id of await this.qc.liveWorkOrders(ctx)) {
      const v = await this.workOrders.get(ctx, id);
      const runs = await runsOf(ctx, [id]);
      const qc = await this.qcOf(ctx, v, runs);
      for (const o of v.operations) {
        const q = qc.get(o.seq);
        const run = runs.get(runKey(id, o.seq));
        if (!q || !run || !(q.gate.firstSheet || q.gate.lots || q.lots.length || q.byOrder)) continue;
        const base = { woId: id, woNumber: v.number, productName: v.productName, priority: v.priority, dueDate: v.dueDate, seq: o.seq, label: o.label };
        if (q.gate.firstSheet) {
          const word = q.firstSheet === 'approved' ? 'First sheet approved' : q.firstSheet === 'rejected' ? 'First sheet failed: a new one waits' : 'First sheet waits for QC';
          out.push({ ...base, id: `${id}|${o.seq}|first`, what: 'First sheet', entryNo: null, good: 0, pending: q.firstSheet === 'approved' ? 0 : 1, accepted: 0, held: 0, rework: 0, rejected: 0, scrapped: 0, word, tab: q.firstSheet === 'approved' ? 'done' : 'waiting' });
        }
        // Blanking's Sorting pieces, an order each (owner 2026-12-28): checked before the order goes on
        for (const [orderId, b] of q.byOrder ?? []) {
          if (!b.sorting) continue;
          const w = v.orders.find((x) => x.orderId === orderId);
          out.push({ ...base, productName: w?.productName ?? v.productName, id: `${id}|${o.seq}|sorting|${orderId}`, what: `Sorting pieces${v.orders.length > 1 && w?.sobNumber ? ` ${w.sobNumber}` : ''}`, entryNo: null, good: b.sorting, pending: b.waiting, accepted: b.passed, held: 0, rework: 0, rejected: 0, scrapped: b.waiting ? 0 : b.sorting - b.passed,
            word: b.waiting ? 'Sorting pieces wait for their check' : `${b.passed} good, ${b.sorting - b.passed} bad`, tab: b.waiting ? 'waiting' : 'done' });
        }
        for (const l of q.lots) {
          const st = l.standing;
          const tab = st.pending > 0 || st.sortingPending > 0 ? 'waiting' : st.held > 0 ? 'held' : st.rework > 0 ? 'rework' : st.rejected > 0 ? 'rejected' : 'done';
          out.push({ ...base, id: `${id}|${o.seq}|${l.entryNo}`, what: `Entry ${l.entryNo}`, entryNo: l.entryNo, good: st.good, pending: st.pending + st.sortingPending, accepted: st.accepted, held: st.held, rework: st.rework, rejected: st.rejected, scrapped: st.scrapped, word: st.word, tab });
        }
      }
    }
    const rank = (p: string) => (p === 'urgent' ? 0 : p === 'high' ? 1 : 2);
    return out.sort((a, b) => rank(a.priority) - rank(b.priority) || String(a.dueDate).localeCompare(String(b.dueDate)) || a.woNumber.localeCompare(b.woNumber) || a.seq - b.seq || (a.entryNo ?? 0) - (b.entryNo ?? 0));
  }

  // ------------------------------------------------------------------ floor supply

  /**
   * The floor items it still needs brought from the store (owner 2026-11-23: the floor is the production house): a draft
   * Store → Floor transfer the store moves by submitting it (one per job: a later ask adds to its open draft)
   */
  async floorSupply(ctx: Ctx, woId: string, seq: number) {
    await this.lock(ctx, woId);
    const view = await this.workOrders.get(ctx, woId);
    const op = this.opOf(view, seq);
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: floor supply is asked once it is released`, 409);
    const mats = (await this.materialsOf(ctx, view, op)).filter((m) => m.source === 'floor' && m.left > 0);
    if (!mats.length) throw new DomainError(`${op.label} uses nothing more from the floor`, 409);
    const made = await this.floor.requestForJob(ctx, view.plantId, `${view.number} operation ${seq} ${op.label}`, mats.map((m) => ({ itemId: m.itemId, itemName: m.itemName, uom: m.uom, quantity: m.left, mrLineId: m.mrLineId })));
    if (!made.length) throw new DomainError(`Nothing to bring: the floor has what ${op.label} still needs (or the store has none of it)`, 409);
    return { ...(await this.console(ctx, woId, seq)), transfers: made.map((t) => ({ id: t.id, number: (t as { number?: string | null }).number ?? null })) };
  }
}

