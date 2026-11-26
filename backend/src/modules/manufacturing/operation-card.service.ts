import { Injectable } from '@nestjs/common';
import { roundTo } from '../../common/numbers';
import { EXPORT_PAGING } from '../../common/paging';
import { likeText } from '../../common/like';
import { DateRange, onLocalDays } from '../../common/list-filters';
import { sortOf } from '../../common/list-sort';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { AuditService } from '../../core/audit/audit.service';

import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { assertUnitDecimals } from '../masters/domain/units';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, floorPeople, items, jobCards, jobCardSubmissions, machines, operationCardRowMaterials, operationCardRows, operationCardRowWaste, operationCards, operationCardTimers, ordersReceived, qcCheckLists, reasons, shifts, users,
} from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { JobCardService } from '../production/job-card.service';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { ReservationService } from '../stock/reservation.service';
import { FloorTopUpService } from '../stock/floor-top-up.service';
import { claimOrderOf } from '../stock/domain/lot-claims';
import { OperationReadinessService } from './operation-readiness.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { availableTo, conversionOf, finalTooEarly, givenBy, reversalRefusal, sourceOf, StepFacts, takenBy } from './domain/step-flow';
import { laneStateOf } from './domain/operation-lane';
import { CHECK_MISSING, CHECK_REJECTED, CheckAction, checkHolds, CheckState, checkStateOf, checkWords } from './domain/in-process-check';

/** The Operation Card's document type, for its timeline */
const OPC_TYPE = 'OPC';
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The setting (D6): waste above a step's allowance warns and asks a reason (warn) or is refused (block) */
export const WASTE_OVER_ALLOWANCE = 'manufacturing.waste_over_allowance';
/**
 * The setting (owner 2026-11-22, the ERPNext check: a Job Card's time logs never overlap for one employee or one
 * workstation): one operator, or one machine, is never booked for more time on a date and shift than the shift has
 * (a whole day with no shift) across all its entries. stop (the default) refuses it; off lets it be
 */
export const DESK_TIME_CHECK = 'manufacturing.desk_time_check';

/** What a corrective or rework card may still take: its own planned quantity, less what it took (F11) */
const extraAvailable = (s: StepFacts) => (s.final ? 0 : Math.max(0, Math.floor((s.plannedIn - s.good - s.waste - s.notAccounted) * 1000) / 1000));
const q3 = (n: number) => Math.round(n * 1000) / 1000;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const words = (s: string) => s.replace(/_/g, ' ');
/** An Operation Card still to work on: not started, running, or paused (ERPNext: Open, Work In Progress, On Hold) */
export const LIVE_CARD = ['open', 'work_in_progress', 'on_hold'];

export interface EntryInput {
  entryDate?: string | null;
  shiftId?: string | null;
  machineId?: string | null;
  operatorId?: string | null;
  crewIds?: string[];
  makeReadyMinutes?: number | null;
  runningMinutes?: number | null;
  good?: number;
  waste?: { phase?: string; reasonId?: string; quantity?: number }[];
  final?: boolean;
  notAccountedReasonId?: string | null;
  overWasteReasonId?: string | null;
  materials?: { mrLineId?: string; quantity?: number }[];
  note?: string | null;
}

/**
 * Operation Cards (manufacturing F4; ERPNext: Job Card): one step of a job submitted to production. What the step did is
 * typed at a desk, one entry per shift (D5): its machine and people, its minutes, its good and its waste by reason, the
 * floor stock it used (D4); a final entry closes it. No step takes more than its source gave (ERPNext: a Job Card can't
 * complete more than the operation before it); waste above its allowance asks a reason (D6). The latest entry of a card is
 * reversed with a reason, never once the next step took what it gave. Its status: open, work in progress (an entry),
 * completed (its final entry)
 */
@Injectable()
export class OperationCardService {
  constructor(
    private readonly docs: DocumentService,
    private readonly settings: SettingsService,
    private readonly org: OrgService,
    private readonly cards: JobCardService,
    private readonly mrs: MrService,
    private readonly issues: MaterialIssueService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
    private readonly reservations: ReservationService,
    private readonly opTypes: OperationTypesService,
    private readonly readiness: OperationReadinessService,
    private readonly floorSupply: FloorTopUpService,
  ) {}

  /**
   * A step not started yet starts on its own needs (owner 2026-11-19, the setting START_EACH_OPERATION): refused while
   * its material is not with the job or its tool not made, saying what it waits for. A rework card has its own
   */
  async assertCanStart(ctx: Ctx, op: { id: string; number: string; cardId: string; kind: string; status: string; operation: string; companyId: string; plantId: string }) {
    if (op.kind !== 'step' || op.status !== 'open') return;
    // The step before it holds what it gave for its quality check (owner 2026-11-21): nothing to start on yet
    const { submissionId } = await this.head(ctx, op.id);
    const steps = await this.stepsOf(ctx, submissionId);
    const me = steps.find((s) => s.id === op.id);
    const source = me ? sourceOf(steps, me) as (typeof steps)[number] | null : null;
    if (source?.held) {
      const kinds = await this.opTypes.catalogue(ctx);
      throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start yet: ${checkWords(source.check, kinds.label(source.operation))?.replace(/^W/, 'w')}`, 409);
    }
    // Nothing to take yet (owner 2026-11-22, the ERPNext check: a Job Card starts once the operation before gave some):
    // the step before gave nothing so far, or no paper is issued for the first
    if (me && availableTo(steps, me, await this.paperOf(ctx, op.cardId)) <= 0) {
      const kinds = await this.opTypes.catalogue(ctx);
      throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start yet: ${source ? `${kinds.label(source.operation)} has given nothing for it so far` : 'no paper is issued to the job yet'}`, 409);
    }
    if (!(await this.readiness.eachOperation(ctx, { companyId: op.companyId, plantId: op.plantId }))) return;
    const r = (await this.readiness.forCards(ctx, op.cardId)).get(op.id);
    if (r && !r.ready) throw new DomainError(`${op.number} (${(await this.opTypes.catalogue(ctx)).label(op.operation)}) can't start yet: ${r.waiting.join('; ')}`, 409);
  }

  private async head(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(eq(operationCards.id, id)).limit(1);
    if (!r) throw new DomainError('Operation Card not found', 404);
    return { ...r.op, number: r.number as string, status: r.status };
  }

  /** Every step of the job's open submission (its plan's: not a corrective or rework card, F11), with its live entries summed */
  async stepsOf(ctx: Ctx, submissionId: string) {
    return this.withChecks(ctx, await this.factsOf(ctx, and(eq(operationCards.submissionId, submissionId), eq(operationCards.kind, 'step'))));
  }

  /** What a step's output does while its in-process check is not done, or rejected (the settings; Stop unless set) */
  async checkActions(ctx: Ctx, at: { companyId: string; plantId: string }) {
    const of = async (key: string) => ((await this.settings.get<CheckAction>(ctx, key, at)).value === 'warn' ? 'warn' : 'stop') as CheckAction;
    return { missing: await of(CHECK_MISSING), rejected: await of(CHECK_REJECTED) };
  }

  /**
   * Each step's in-process quality check (owner 2026-11-21; domain/in-process-check.ts): needed when the Process Master
   * ticks its process and a check list fits its product (the list the check would use: its category's, or one for any);
   * its state from its latest check not cancelled; held when its output waits for it (Stop)
   */
  private async withChecks<T extends Awaited<ReturnType<OperationCardService['factsOf']>>[number]>(ctx: Ctx, facts: T[]): Promise<(T & { check: CheckState; checkRequired: boolean })[]> {
    const none = facts.map((f) => ({ ...f, check: 'none' as CheckState, checkRequired: false, held: false }));
    if (!facts.length) return none;
    const kinds = await this.opTypes.catalogue(ctx);
    const ticked = [...new Set(facts.map((f) => f.operation).filter((o) => kinds.has(o) && kinds.def(o).inProcessCheck))];
    if (!ticked.length) return none;
    const lists = await ctx.tx.select({ operation: qcCheckLists.operation, categoryIds: qcCheckLists.categoryIds }).from(qcCheckLists)
      .where(and(eq(qcCheckLists.stage, 'in_process'), eq(qcCheckLists.status, 1), inArray(qcCheckLists.operation, ticked)));
    if (!lists.length) return none;
    const job = await this.cards.get(ctx, facts[0].cardId);
    const orderIds = [...new Set(job.rows.map((r) => r.orderId).filter(Boolean) as string[])];
    const categoryOf = new Map(orderIds.length ? (await ctx.tx.select({ id: ordersReceived.id, c: ordersReceived.categoryId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds))).map((o) => [o.id, o.c]) : []);
    const categoriesOf = (sobId: string | null) => job.rows.filter((r) => !sobId || r.sobId === sobId).map((r) => (r.orderId ? categoryOf.get(r.orderId) : null)).filter(Boolean) as string[];
    const fits = (f: T) => lists.some((l) => l.operation === f.operation && (l.categoryIds.length === 0 || l.categoryIds.some((c) => categoriesOf(f.sobId).includes(c))));
    const latest = new Map((await ctx.tx.execute<{ opc_id: string; result: 'accepted' | 'rejected' }>(sql`
      select distinct on (q.opc_id) q.opc_id, q.result from process_quality_checks q join documents d on d.id = q.id
      where q.opc_id in (${sql.join(facts.map((f) => sql`${f.id}`), sql`, `)}) and d.status <> 'cancelled' order by q.opc_id, q.created_at desc`)).rows.map((r) => [r.opc_id, r.result]));
    const actions = await this.checkActions(ctx, { companyId: facts[0].companyId, plantId: facts[0].plantId });
    return facts.map((f) => {
      const checkRequired = ticked.includes(f.operation) && fits(f);
      const check = checkStateOf({ required: checkRequired, entered: f.good + f.waste + f.notAccounted, latest: latest.get(f.id) ?? null });
      return { ...f, check, checkRequired, held: checkHolds(check, actions) };
    });
  }

  /**
   * The job's operations lane (owner 2026-11-21, the Work Order page): its plan's steps in order, each with its machine,
   * planned operator, figures and state (done, running, on hold, started, ready or waiting, and why). See laneStateOf
   */
  /**
   * The outside steps' job work (owner 2026-11-26): each step's live challans, a draft to submit, what is at the job
   * worker, inwards waiting for their QC
   */
  async jobWorkOf(ctx: Ctx, opcIds: string[]) {
    const out = new Map<string, { id: string; number: string; status: string; kind: string; pieces: number | null; waitingQc: number }[]>();
    if (!opcIds.length) return out;
    const rows = (await ctx.tx.execute<{ opc_id: string; id: string; number: string; status: string; kind: string; pieces: string | null; waiting: number }>(sql`
      select c.opc_id, d.id, d.number, d.status, c.kind, c.pieces,
        (select count(*)::int from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null and w.qc_status = 'pending') as waiting
      from job_work_challans c join documents d on d.id = c.id where c.opc_id in ${opcIds} and d.status <> 'cancelled' order by c.created_at`)).rows;
    for (const r of rows) out.set(r.opc_id, [...(out.get(r.opc_id) ?? []), { id: r.id, number: r.number, status: r.status, kind: r.kind, pieces: r.pieces === null ? null : Number(r.pieces), waitingQc: Number(r.waiting) }]);
    return out;
  }

  /** What an outside step waits on now, in words (none when nothing is out) */
  jobWorkWords(list: { number: string; status: string; waitingQc: number }[] | undefined, supplier: string | null) {
    if (!list?.length) return null;
    const qc = list.filter((c) => c.waitingQc > 0);
    if (qc.length) return `Back from ${supplier ?? 'the job worker'}, waiting for QC: ${qc.map((c) => c.number).join(', ')}`;
    const drafts = list.filter((c) => c.status === 'draft');
    const out = list.filter((c) => ['sent', 'partly_received'].includes(c.status));
    if (out.length) return `At ${supplier ?? 'the job worker'}: ${out.map((c) => c.number).join(', ')}${drafts.length ? `; draft ${drafts.map((c) => c.number).join(', ')} to submit` : ''}`;
    if (drafts.length) return `Draft challan ${drafts.map((c) => c.number).join(', ')}: Submit sends it to ${supplier ?? 'the job worker'}`;
    return null;
  }

  async lane(ctx: Ctx, cardId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const [sub] = await ctx.tx.select({ id: jobCardSubmissions.id }).from(jobCardSubmissions).where(and(eq(jobCardSubmissions.cardId, cardId), isNull(jobCardSubmissions.withdrawnAt))).limit(1);
    if (!sub) return [];
    const job = await this.docs.get(ctx, cardId);
    const facts = await this.stepsOf(ctx, sub.id);
    const ids = facts.map((f) => f.id);
    if (!ids.length) return [];
    const heads = await ctx.tx.select({ id: operationCards.id, number: documents.number, side: operationCards.side, unitIn: operationCards.unitIn, unitOut: operationCards.unitOut,
      machineId: operationCards.machineId, machineName: machines.name, outside: operationCards.outside, operatorName: floorPeople.name, plannedStart: operationCards.plannedStart })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .leftJoin(floorPeople, eq(floorPeople.id, operationCards.plannedOperatorId)).where(inArray(operationCards.id, ids));
    const running = new Set((await ctx.tx.select({ opcId: operationCardTimers.opcId }).from(operationCardTimers).where(and(inArray(operationCardTimers.opcId, ids), isNull(operationCardTimers.endedAt)))).map((t) => t.opcId));
    const paper = await this.paperOf(ctx, cardId);
    const ready = ['in_process'].includes(job.status) && (await this.readiness.eachOperation(ctx, { companyId: job.companyId as string, plantId: job.plantId as string }))
      ? await this.readiness.forCards(ctx, cardId) : new Map();
    const work = await this.jobWorkOf(ctx, heads.filter((h) => h.outside).map((h) => h.id));
    const supplierOf = new Map((heads.filter((h) => h.outside).length ? (await ctx.tx.execute<{ id: string; name: string }>(sql`
      select o.id, s.name from operation_cards o join suppliers s on s.id = o.supplier_id where o.id in ${heads.filter((h) => h.outside).map((h) => h.id)}`)).rows : []).map((r) => [r.id, r.name]));
    const labelOf = (f: (typeof facts)[number]) => {
      const h = heads.find((x) => x.id === f.id);
      return `${kinds.label(f.operation)}${h?.side ? ` (${h.side})` : ''}`;
    };
    return [...facts].sort((a, b) => a.seq - b.seq).map((f) => {
      const h = heads.find((x) => x.id === f.id) as (typeof heads)[number];
      const source = sourceOf(facts, f);
      const available = availableTo(facts, f, paper);
      const { state, reason } = laneStateOf({
        id: f.id, seq: f.seq, label: labelOf(f), status: f.status, timerRunning: running.has(f.id), available,
        sourceLabel: source ? labelOf(source as (typeof facts)[number]) : null, needs: ready.get(f.id)?.waiting ?? [],
        check: f.check, sourceCheck: (source as (typeof facts)[number] | null)?.check, sourceHeld: !!source?.held,
      }, job.status);
      // An outside step's job work said in its reason (owner 2026-11-26): a draft to submit, at the job worker, waiting for QC
      const away = h.outside && !['done', 'cancelled'].includes(state) ? this.jobWorkWords(work.get(f.id), supplierOf.get(f.id) ?? null) : null;
      return {
        id: f.id, number: h.number, seq: f.seq, operation: f.operation, label: labelOf(f), status: f.status, state, reason: away ?? reason, jobWork: work.get(f.id) ?? [],
        machineId: h.machineId, machineName: h.machineName, outside: h.outside, operatorName: h.operatorName, plannedStart: h.plannedStart,
        unitIn: h.unitIn, unitOut: h.unitOut, plannedIn: f.plannedIn, plannedOut: f.plannedOut, good: f.good, waste: f.waste, taken: takenBy(f), available,
        // What it gave in its own out unit (2026-11-26: sheeting's 1,500 paper sheets good are 3,000 job sheets; die-cut's sheets, pieces)
        given: givenBy(f),
        check: f.check, checkRequired: f.checkRequired,
      };
    });
  }

  /** A corrective or rework card (F11): outside the chain, it takes only its own planned quantity */
  private async extraOf(ctx: Ctx, id: string) {
    return (await this.factsOf(ctx, eq(operationCards.id, id)))[0];
  }

  private async factsOf(ctx: Ctx, where: ReturnType<typeof and>) {
    const rows = await ctx.tx.select({ op: operationCards, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(where).orderBy(asc(operationCards.seq));
    const ids = rows.map((r) => r.op.id);
    const sums = ids.length ? await ctx.tx.select({
      cardId: operationCardRows.cardId, good: sql<string>`coalesce(sum(${operationCardRows.good}), 0)`, waste: sql<string>`coalesce(sum(${operationCardRows.waste}), 0)`,
      notAccounted: sql<string>`coalesce(sum(${operationCardRows.notAccounted}), 0)`, final: sql<boolean>`coalesce(bool_or(${operationCardRows.final}), false)`,
    }).from(operationCardRows).where(and(inArray(operationCardRows.cardId, ids), isNull(operationCardRows.reversedAt))).groupBy(operationCardRows.cardId) : [];
    return rows.map(({ op, status }): StepFacts & { status: string; operation: string; unitOut: string; cardId: string; companyId: string; plantId: string } => {
      const s = sums.find((x) => x.cardId === op.id);
      return {
        id: op.id, seq: op.seq, sobId: op.sobId, plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut),
        good: Number(s?.good ?? 0), waste: Number(s?.waste ?? 0), notAccounted: Number(s?.notAccounted ?? 0), final: !!s?.final, status, operation: op.operation, unitOut: op.unitOut,
        cardId: op.cardId, companyId: op.companyId, plantId: op.plantId,
      };
    });
  }

  /** The paper issued to the job (net of returns) and its paper sheets: what its first step may take */
  private async paperOf(ctx: Ctx, jobId: string) {
    const card = await this.cards.get(ctx, jobId);
    const { materials } = await this.cards.materials(ctx, jobId);
    // The job's paper and any other paper taken instead of it (owner 2026-11-23): sheets for sheets
    const issued = materials.filter((m) => m.itemId === card.paperItemId || m.insteadOf === card.paperItemId).reduce((t, m) => t + m.issued, 0);
    return { paperIssued: Math.round(issued * 1000) / 1000, paperSheets: card.paperSheets };
  }

  /**
   * The floor stock of the job's MRs (inks, glue: D4), with what each line still holds to use, and where its item stands
   * (owner 2026-11-23): on the floor now (what an entry can use), in the store, on its way to the floor
   */
  private async floorLinesOf(ctx: Ctx, jobId: string, plantId: string, operation: string | null = null) {
    const lines = await this.floorNeedsOf(ctx, jobId, plantId, operation);
    const figures = await this.floorSupply.floorFigures(ctx, plantId, [...new Set(lines.map((l) => l.itemId))]);
    return lines.map((l) => {
      const f = figures.get(l.itemId);
      return { ...l, onFloor: f?.onFloor ?? 0, inStore: f?.inStore ?? 0, coming: f?.coming ?? 0, storeName: f?.sourceName ?? null };
    });
  }

  /** The job's floor lines still to use (each approved line of its approved MRs whose item is used at its step) */
  private async floorNeedsOf(ctx: Ctx, jobId: string, plantId: string, operation: string | null = null) {
    // A step's own (owner 2026-11-23): only what that step uses (the glue the pasting's); one no step takes, every step's
    const stepsOf = operation ? await this.readiness.stepsOfItems(ctx, jobId) : null;
    const mine = (itemId: string) => !stepsOf || !(stepsOf.get(itemId)?.size) || (stepsOf.get(itemId) as Set<string>).has(operation as string);
    const out = [];
    for (const head of (await this.mrs.ofJob(ctx, jobId)).filter((m) => m.status === 'approved')) {
      const mr = await this.mrs.get(ctx, head.id);
      const atStep = await this.issues.usedAtStep(ctx, { mrType: mr.mrType, jobDocId: mr.jobDocId, plantId, lines: mr.lines });
      for (const l of mr.lines.filter((x) => atStep.has(x.itemId) && x.decision === 'approved' && x.stillToIssue > 0 && mine(x.itemId))) {
        out.push({ mrId: mr.id, mrNumber: mr.number, mrLineId: l.id, itemId: l.itemId, itemName: l.itemName, uom: l.uom, stillToUse: l.stillToIssue });
      }
    }
    // What the job may use of each (2026-11-26, the firm holds of owner 2026-11-17): its own reservation plus what is
    // free at the plant; the rest is another job's, held first (the floor's transfer asks only this much, the entry
    // takes no more: before, the store moved all of it to the floor and the entry then refused it)
    const alloc: Awaited<ReturnType<ReservationService['allocations']>> = out.length ? await this.reservations.allocations(ctx, [...new Set(out.map((l) => l.itemId))], [plantId]) : new Map();
    return out.map((l) => {
      const a = alloc.get(`${l.itemId}|${plantId}`);
      if (!a) return { ...l, mayTake: l.stillToUse, heldBy: [] as string[] };
      const mayTake = roundTo(Math.max(0, Math.min(l.stillToUse, (a.reserved.get(l.mrLineId) ?? 0) + a.free)), 3);
      const heldBy = [...new Set(a.demands.filter((d) => d.lineId !== l.mrLineId && (a.reserved.get(d.lineId) ?? 0) > 0).map((d) => d.number))];
      return { ...l, mayTake, heldBy: mayTake < l.stillToUse ? heldBy : [] };
    });
  }

  /** One Operation Card as its page shows it */
  async get(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const op = await this.head(ctx, id);
    const job = await this.docs.get(ctx, op.cardId);
    const card = await this.cards.get(ctx, op.cardId);
    const steps = await this.stepsOf(ctx, op.submissionId);
    const isStep = op.kind === 'step';
    const me = isStep ? steps.find((s) => s.id === id) as StepFacts : await this.extraOf(ctx, id);
    const source = isStep ? sourceOf(steps, me) : null;
    const paper = await this.paperOf(ctx, op.cardId);
    const corrects = op.correctsId ? await this.docs.get(ctx, op.correctsId) : null;
    const [machine] = op.machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, op.machineId)).limit(1) : [];
    const [sob] = op.sobId ? await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, op.sobId)).limit(1) : [];
    const rows = await ctx.tx.select({ r: operationCardRows, shiftName: shifts.name, machineName: machines.name, operatorName: floorPeople.name, by: users.name })
      .from(operationCardRows).leftJoin(shifts, eq(shifts.id, operationCardRows.shiftId)).leftJoin(machines, eq(machines.id, operationCardRows.machineId))
      .leftJoin(floorPeople, eq(floorPeople.id, operationCardRows.operatorId)).leftJoin(users, eq(users.id, operationCardRows.createdBy))
      .where(eq(operationCardRows.cardId, id)).orderBy(asc(operationCardRows.rowNo));
    const rowIds = rows.map((x) => x.r.id);
    const waste = rowIds.length ? await ctx.tx.select({ w: operationCardRowWaste, reason: reasons.label }).from(operationCardRowWaste).innerJoin(reasons, eq(reasons.id, operationCardRowWaste.reasonId))
      .where(inArray(operationCardRowWaste.rowId, rowIds)) : [];
    const used = rowIds.length ? await ctx.tx.select({ m: operationCardRowMaterials, itemName: items.name, uom: items.stockUom }).from(operationCardRowMaterials).innerJoin(items, eq(items.id, operationCardRowMaterials.itemId))
      .where(inArray(operationCardRowMaterials.rowId, rowIds)) : [];
    const reasonName = async (rid: string | null) => (rid ? (await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, rid)).limit(1))[0]?.label ?? null : null);
    const label = `${kinds.label(op.operation)}${op.side ? ` (${op.side})` : ''}`;
    return {
      id, number: op.number, status: op.status, seq: op.seq, operation: op.operation, label, side: op.side, colours: op.colours,
      job: { id: op.cardId, number: job.label, status: job.status }, sobNumber: sob?.number ?? null, plantId: op.plantId, companyId: op.companyId,
      machineId: op.machineId, machineName: machine?.name ?? null, outside: op.outside, unitIn: op.unitIn, unitOut: op.unitOut,
      plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut), setupMinutes: num(op.setupMinutes), runMinutes: num(op.runMinutes),
      conversion: conversionOf(me),
      source: !isStep ? { id: op.correctsId ?? null, seq: null, label: op.kind === 'corrective' ? `Rework of ${corrects?.label ?? 'a step'}` : `Rejected pieces of ${op.reworkOf?.checkNumber ?? 'a QC check'}`, given: Number(op.plannedIn) }
        : source ? { id: source.id, seq: source.seq, label: kinds.label((steps.find((s) => s.id === source.id) as { operation: OperationKind }).operation), given: givenBy(source) } : { id: null, seq: null, label: 'Paper issued to the job', given: paper.paperIssued },
      totals: { good: me.good, waste: me.waste, notAccounted: me.notAccounted, taken: takenBy(me), given: givenBy(me), available: isStep ? availableTo(steps, me, paper) : extraAvailable(me), final: me.final, overWaste: q3(me.waste + me.notAccounted - me.allowance) > 0 },
      // An outside step's challans (owner 2026-11-26): drafts to submit, out at the job worker, inwards waiting for QC
      jobWork: op.outside ? (await this.jobWorkOf(ctx, [id])).get(id) ?? [] : [],
      // Its in-process quality check (owner 2026-11-21): needed or not, its state, whether what it gave waits for it; and
      // the step before it's, when that one holds what this one would take
      check: (() => {
        const mine = isStep ? me as (typeof steps)[number] : null;
        const from = source as (typeof steps)[number] | null;
        return {
          required: !!mine?.checkRequired, state: mine?.check ?? 'none', holds: !!mine?.held,
          source: from && from.check !== 'none' && from.check !== 'accepted' ? { label: kinds.label(from.operation), state: from.check, holds: !!from.held } : null,
        };
      })(),
      // F11: a step of the plan, a corrective card (the one it corrects) or a rework of rejected finished goods (and what of it came in again)
      kind: op.kind, corrects: corrects ? { id: op.correctsId, number: corrects.label } : null, reworkOf: op.reworkOf, note: op.note,
      // F12: booked on its machine from-to
      plannedStart: op.plannedStart, plannedEnd: op.plannedEnd,
      // Its time (ERPNext: the Job Card's total time, actual start and end, the timer): its entries' minutes; its first run
      // or entry; its completion; its runs on the machine not entered yet (a running one up to now)
      time: await this.timeOf(ctx, id, op.status),
      reworkReceived: op.kind === 'rework' ? Number((await ctx.tx.execute<{ q: string }>(sql`
        select coalesce(sum(l.quantity), 0) as q from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id where r.rework_card_id = ${id} and d.status <> 'cancelled'`)).rows[0].q) : 0,
      rows: await Promise.all(rows.map(async ({ r, shiftName, machineName, operatorName, by }) => ({
        rowNo: r.rowNo, entryDate: r.entryDate, shiftName, machineName, operatorName, makeReadyMinutes: num(r.makeReadyMinutes), runningMinutes: num(r.runningMinutes),
        good: Number(r.good), waste: Number(r.waste), final: r.final, notAccounted: Number(r.notAccounted), notAccountedReason: await reasonName(r.notAccountedReasonId),
        overWasteReason: await reasonName(r.overWasteReasonId), note: r.note, by, at: r.createdAt,
        reversed: r.reversedAt ? { at: r.reversedAt, reason: r.reverseReason } : null,
        waste_lines: waste.filter((w) => w.w.rowId === r.id).map((w) => ({ phase: w.w.phase, reason: w.reason, quantity: Number(w.w.quantity) })),
        materials: used.filter((m) => m.m.rowId === r.id).map((m) => ({ itemName: m.itemName, batch: m.m.batch, quantity: Number(m.m.quantity), uom: m.uom })),
      }))),
      jobPieces: card.rows.reduce((t, r) => t + r.productionQty, 0),
      // Owner 2026-11-19: a step not started yet starts on its own needs; what it waits for (none: ready)
      readiness: op.kind === 'step' && op.status === 'open' && await this.readiness.eachOperation(ctx, { companyId: op.companyId, plantId: op.plantId })
        ? (await this.readiness.forCards(ctx, op.cardId)).get(id) ?? null : null,
      plannedOperatorId: op.plannedOperatorId,
      plannedOperatorName: op.plannedOperatorId ? (await ctx.tx.select({ name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.id, op.plannedOperatorId)).limit(1))[0]?.name ?? null : null,
    };
  }

  /** What the entry form offers: the plant's shifts, the machines that run this step, its people, the waste reasons, the floor stock to use */
  async entryForm(ctx: Ctx, id: string) {
    const op = await this.head(ctx, id);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, op.companyId));
    const plantMachines = await ctx.tx.select({ id: machines.id, name: machines.name, operationKinds: machines.operationKinds, status: machines.status }).from(machines)
      .where(eq(machines.plantId, op.plantId)).orderBy(asc(machines.name));
    return {
      today: localToday(company.timeZone),
      shifts: await ctx.tx.select({ id: shifts.id, name: shifts.name }).from(shifts).where(and(eq(shifts.plantId, op.plantId), eq(shifts.status, 1))).orderBy(asc(shifts.name)),
      machines: plantMachines.filter((m) => m.id === op.machineId || (m.status === 1 && m.operationKinds.includes(op.operation))).map((m) => ({ id: m.id, name: m.name })),
      // Each with the machines they run (owner 2026-11-26: Start offered every floor person; the card's machine's come first)
      people: await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, machineIds: sql<string[]>`coalesce((select array_agg(w.machine_id) from floor_person_work_centres w where w.person_id = ${floorPeople.id}), '{}')` })
        .from(floorPeople).where(and(eq(floorPeople.plantId, op.plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name)),
      wasteReasons: await ctx.tx.select({ id: reasons.id, label: reasons.label }).from(reasons).where(and(eq(reasons.kind, 'waste'), eq(reasons.status, 1))).orderBy(asc(reasons.label)),
      floorStock: await this.floorLinesOf(ctx, op.cardId, op.plantId, op.kind === 'step' ? op.operation : null),
      measured: await this.measuredOf(ctx, op.id, company.timeZone),
    };
  }

  /**
   * Ask the store for the job's floor items the floor lacks (owner 2026-11-23): a draft Store → Production Floor transfer
   * for what its lines still need beyond what the floor has and what is on its way; the store moves it by submitting it
   */
  /**
   * What the machine console measured of the card and has not gone into an entry yet (owner 2026-11-23: Complete never
   * asks what is known): its minutes so far, the machine and operator of its latest run, when it first started, and the
   * plant's shift that start falls in (a shift past midnight too). None when it has no run waiting
   */
  private async measuredOf(ctx: Ctx, opcId: string, timeZone: string) {
    const [m] = (await ctx.tx.execute<{ runs: number; minutes: string; first: Date | null; running: boolean; machine_id: string | null; machine: string | null; operator_id: string | null; operator: string | null; shift_id: string | null; shift: string | null }>(sql`
      with runs as (select * from operation_card_timers where opc_id = ${opcId} and row_id is null),
      latest as (select machine_id, operator_id from runs order by started_at desc limit 1),
      first as (select min(started_at) as at from runs)
      select (select count(*)::int from runs) as runs,
        (select coalesce(sum(extract(epoch from (coalesce(ended_at, now()) - started_at)) / 60), 0) from runs) as minutes,
        (select at from first) as first, exists (select 1 from runs where ended_at is null) as running,
        (select machine_id from latest) as machine_id, (select m.name from latest l join machines m on m.id = l.machine_id) as machine,
        (select operator_id from latest) as operator_id, (select p.name from latest l join floor_people p on p.id = l.operator_id) as operator,
        sh.id as shift_id, sh.name as shift
      from (select 1) x
      left join lateral (
        select s.id, s.name from shifts s join operation_cards o on o.id = ${opcId}
        where s.plant_id = o.plant_id and s.status = 1 and (select at from first) is not null
          and (case when s.starts_at < s.ends_at
                 then ((select at from first) at time zone ${timeZone})::time >= s.starts_at and ((select at from first) at time zone ${timeZone})::time < s.ends_at
                 else ((select at from first) at time zone ${timeZone})::time >= s.starts_at or ((select at from first) at time zone ${timeZone})::time < s.ends_at end)
        order by s.starts_at limit 1
      ) sh on true`)).rows;
    if (!m || !Number(m.runs)) return null;
    return {
      runs: Number(m.runs), minutes: Math.round(Number(m.minutes)), firstStartedAt: m.first, running: m.running,
      machineId: m.machine_id, machineName: m.machine, operatorId: m.operator_id, operatorName: m.operator, shiftId: m.shift_id, shiftName: m.shift,
    };
  }

  /**
   * A job sent to production (the setting manufacturing.floor_supply_on_submit): its floor items the floor lacks asked of
   * the store as a draft transfer, as its store items wait on a draft Material Issue. Nothing asked when nothing lacks
   */
  async supplyFloorForJob(ctx: Ctx, cardId: string, plantId: string, label: string) {
    const needs = await this.floorNeedsOf(ctx, cardId, plantId);
    if (!needs.length) return [];
    return this.floorSupply.requestForJob(ctx, plantId, label, needs.map((n) => ({ itemId: n.itemId, itemName: n.itemName, uom: n.uom, quantity: n.mayTake })));
  }

  async askStore(ctx: Ctx, id: string) {
    const op = await this.head(ctx, id);
    const needs = await this.floorNeedsOf(ctx, op.cardId, op.plantId, op.kind === 'step' ? op.operation : null);
    if (!needs.length) throw new DomainError(`${op.number} uses no floor stock still to use`, 409);
    const [job] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, op.cardId)).limit(1);
    const made = await this.floorSupply.requestForJob(ctx, op.plantId, job?.number ?? op.number, needs.map((n) => ({ itemId: n.itemId, itemName: n.itemName, uom: n.uom, quantity: n.mayTake })));
    if (!made.length) {
      // Held by jobs before it: the store keeps that for them; this job's rest is bought (the Low stock list)
      const held = needs.filter((n) => n.heldBy.length);
      if (held.length) throw new DomainError(`${held.map((n) => `${n.itemName}: the job may use ${n.mayTake} ${n.uom} now; the rest is held for ${n.heldBy.join(', ')} and is bought for this job (Low stock list)`).join('. ')}`, 409);
      const figures = await this.floorSupply.floorFigures(ctx, op.plantId, [...new Set(needs.map((n) => n.itemId))]);
      const none = needs.filter((n) => { const f = figures.get(n.itemId); return f && f.onFloor + f.coming < n.stillToUse && f.inStore <= 0; }).map((n) => n.itemName);
      throw new DomainError(none.length ? `The store has none of ${[...new Set(none)].join(', ')}: it is bought first (Low stock)` : 'The floor has what the job still needs, or it is on its way already', 409);
    }
    return { transfers: made.map((t) => ({ id: t.id, number: t.number })), form: await this.entryForm(ctx, id) };
  }

  private async wasteReason(ctx: Ctx, rid: string | null | undefined, what: string) {
    if (!rid) throw new DomainError(`${what}: choose its waste reason`, 422);
    const [r] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.id, rid), eq(reasons.kind, 'waste'), eq(reasons.status, 1))).limit(1);
    if (!r) throw new DomainError(`${what}: that is not a waste reason`, 422);
    return r.id;
  }

  /** The step's entry for one shift (D5): checked against what the step may take, its waste against its allowance */
  async addEntry(ctx: Ctx, id: string, input: EntryInput, opts: { settle?: boolean } = {}) {
    const kinds = await this.opTypes.catalogue(ctx);
    const op = await this.head(ctx, id);
    const job = await this.cards.locked(ctx, op.cardId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    const [submission] = await ctx.tx.select({ withdrawnAt: jobCardSubmissions.withdrawnAt, submittedAt: jobCardSubmissions.submittedAt }).from(jobCardSubmissions).where(eq(jobCardSubmissions.id, op.submissionId)).limit(1);
    if (op.status === 'cancelled' || submission?.withdrawnAt) throw new DomainError(`${op.number} is cancelled: its job went back to open`, 409);
    if (op.status === 'completed') throw new DomainError(`${op.number} is completed: it has its final entry (reverse it to enter more)`, 409);
    if (job.status === 'not_started') throw new DomainError(`${job.number} is not started: send its material first (Start, on its Production Job page)`, 409);
    if (job.status === 'stopped') throw new DomainError(`${job.number} is stopped: open it again first`, 409);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: its steps are entered while it is in process`, 409);
    await this.assertCanStart(ctx, op);

    const form = await this.entryForm(ctx, id);
    const entryDate = String(input.entryDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) throw new DomainError(`The entry date is a date like ${form.today}`, 422);
    if (entryDate > form.today) throw new DomainError('The entry date cannot be in the future', 422);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, op.companyId));
    if (submission && entryDate < localToday(company.timeZone, submission.submittedAt)) throw new DomainError('The entry date is before the job was submitted to production', 422);
    if (input.shiftId && !form.shifts.some((s) => s.id === input.shiftId)) throw new DomainError('That shift is not one of this plant\'s', 422);
    const machineId = input.machineId || op.machineId;
    if (machineId && !form.machines.some((m) => m.id === machineId)) throw new DomainError(`That machine does not run ${kinds.label(op.operation)}`, 422);
    if (input.operatorId && !form.people.some((p) => p.id === input.operatorId)) throw new DomainError('The operator is not one of this plant\'s floor people', 422);
    const crewIds = [...new Set(input.crewIds ?? [])];
    for (const c of crewIds) if (!form.people.some((p) => p.id === c)) throw new DomainError('Someone in the crew is not one of this plant\'s floor people', 422);
    const minutes = (v: unknown, what: string) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 24 * 60) throw new DomainError(`${what} is between 0 and 1,440 minutes`, 422);
      return n;
    };
    const makeReady = minutes(input.makeReadyMinutes, 'Make-ready time');
    const running = minutes(input.runningMinutes, 'Running time');
    const good = Number(input.good ?? 0);
    if (!Number.isFinite(good) || good < 0) throw new DomainError('Good is 0 or more', 422);
    assertUnitDecimals(good, op.unitOut, 'Good');
    const wasteLines = [];
    for (const [i, w] of (input.waste ?? []).entries()) {
      // A blank or 0 line is left out; a word or a negative is refused, never skipped
      if (w?.quantity === undefined || w?.quantity === null || (w.quantity as unknown) === '' || Number(w.quantity) === 0) continue;
      const quantity = Number(w.quantity);
      if (!Number.isFinite(quantity) || quantity < 0) throw new DomainError(`Waste line ${i + 1}: the quantity is a number more than 0`, 422);
      assertUnitDecimals(quantity, op.unitIn, `Waste line ${i + 1}`);
      const phase = w?.phase === 'make_ready' ? 'make_ready' : 'running';
      wasteLines.push({ phase, reasonId: await this.wasteReason(ctx, w?.reasonId, `Waste line ${i + 1}`), quantity });
    }
    const waste = q3(wasteLines.reduce((t, w) => t + w.quantity, 0));
    const final = !!input.final;
    if (good + waste <= 0 && !final) throw new DomainError('Enter what the step gave good, or its waste', 422);

    const steps = await this.stepsOf(ctx, op.submissionId);
    const isStep = op.kind === 'step';
    const me = isStep ? steps.find((s) => s.id === id) as StepFacts : await this.extraOf(ctx, id);
    const available = isStep ? availableTo(steps, me, await this.paperOf(ctx, op.cardId)) : extraAvailable(me);
    const early = final && isStep ? finalTooEarly(steps, me) : null;
    if (early) {
      const label = kinds.label((steps.find((s) => s.id === early.id) as unknown as { operation: OperationKind }).operation);
      throw new DomainError(`${op.number} can't take its final entry yet: the step before it (${label}) is still open, so more is to come. Enter what this step did without Final, or finish the step before it first`, 409);
    }
    if (good + waste <= 0 && (input.materials ?? []).some((m) => Number(m?.quantity) > 0)) {
      throw new DomainError(`${op.number}: floor stock is used only on an entry that made something (good or waste)`, 422);
    }
    if (q3(good + waste - available) > 0) {
      const source = isStep ? sourceOf(steps, me) : null;
      const held = isStep && source?.held ? checkWords((source as (typeof steps)[number]).check, (await this.opTypes.catalogue(ctx)).label((source as (typeof steps)[number]).operation)) : null;
      if (held) throw new DomainError(`${op.number} can't take more now: ${held.replace(/^W/, 'w')} (what it gave goes on once its check is accepted)`, 422);
      const from = !isStep ? `its ${Number(op.plannedIn)} ${op.unitIn} to rework` : source ? 'what the step before it gave' : 'the paper issued to the job';
      throw new DomainError(`${op.number} can take at most ${available} ${op.unitIn} now: ${from}, less what it took (${q3(good + waste)} entered)`, 422);
    }
    const notAccounted = final ? q3(available - good - waste) : 0;
    const notAccountedReasonId = notAccounted > 0 ? await this.wasteReason(ctx, input.notAccountedReasonId, `${notAccounted} ${op.unitIn} not accounted for on the final entry`) : null;
    // Waste above the allowance (all the step's entries together): asks a reason (D6 warn), or is refused (block)
    const overBy = q3(me.waste + me.notAccounted + waste + notAccounted - Number(op.allowance));
    let overWasteReasonId: string | null = null;
    if (overBy > 0 && waste + notAccounted > 0) {
      const rule = (await this.settings.get<string>(ctx, WASTE_OVER_ALLOWANCE, { companyId: op.companyId, plantId: op.plantId })).value;
      if (rule === 'block') throw new DomainError(`${op.number}'s waste would be ${overBy} ${op.unitIn} above its allowance of ${Number(op.allowance)}: the plant does not allow it`, 422);
      overWasteReasonId = await this.wasteReason(ctx, input.overWasteReasonId, `The waste is ${overBy} ${op.unitIn} above the allowance of ${Number(op.allowance)}: why`);
    }

    // No one and no machine booked for more time than the shift (the day) has, across all their entries
    const booked = (makeReady ?? 0) + (running ?? 0);
    if (booked > 0 && (input.operatorId || machineId) && (await this.settings.get<string>(ctx, DESK_TIME_CHECK, { companyId: op.companyId, plantId: op.plantId })).value !== 'off') {
      const [shift] = input.shiftId ? (await ctx.tx.execute<{ name: string; minutes: number }>(sql`
        select name, (extract(epoch from (ends_at - starts_at)) / 60 + case when ends_at <= starts_at then 1440 else 0 end)::float8 as minutes from shifts where id = ${input.shiftId}`)).rows : [];
      const room = shift ? Number(shift.minutes) : 24 * 60;
      const within = shift ? sql`and r.shift_id = ${input.shiftId}` : sql``;
      const already = async (column: 'operator_id' | 'machine_id', who: string) => Number((await ctx.tx.execute<{ m: string }>(sql`
        select coalesce(sum(coalesce(r.make_ready_minutes, 0) + coalesce(r.running_minutes, 0)), 0) as m from operation_card_rows r
        where r.${sql.raw(column)} = ${who} and r.entry_date = ${entryDate} and r.reversed_at is null ${within}`)).rows[0].m);
      const when = `${entryDate}${shift ? `, ${shift.name} shift` : ''}`;
      if (input.operatorId) {
        const had = await already('operator_id', input.operatorId);
        if (had + booked > room) throw new DomainError(`The operator is already booked for ${Math.round(had)} minutes on ${when}: with ${Math.round(booked)} more it is over the ${Math.round(room)} the ${shift ? 'shift' : 'day'} has`, 422);
      }
      if (machineId) {
        const had = await already('machine_id', machineId);
        if (had + booked > room) throw new DomainError(`The machine is already booked for ${Math.round(had)} minutes on ${when}: with ${Math.round(booked)} more it is over the ${Math.round(room)} the ${shift ? 'shift' : 'day'} has`, 422);
      }
    }

    const [{ next }] = (await ctx.tx.execute<{ next: number }>(sql`select coalesce(max(row_no), 0) + 1 as next from operation_card_rows where card_id = ${id}`)).rows;
    const [row] = await ctx.tx.insert(operationCardRows).values({
      tenantId: ctx.tenantId, cardId: id, rowNo: Number(next), entryDate, shiftId: input.shiftId || null, machineId: machineId || null, operatorId: input.operatorId || null, crewIds,
      makeReadyMinutes: makeReady === null ? null : String(makeReady), runningMinutes: running === null ? null : String(running),
      good: String(good), waste: String(waste), final, notAccounted: String(notAccounted), notAccountedReasonId, overWasteReasonId,
      note: input.note?.trim() || null, createdBy: ctx.userId,
    }).returning();
    for (const w of wasteLines) await ctx.tx.insert(operationCardRowWaste).values({ tenantId: ctx.tenantId, rowId: row.id, phase: w.phase, reasonId: w.reasonId, quantity: String(w.quantity) });
    await this.useFloorStock(ctx, op, job.number as string, row.id, Number(next), form.floorStock, input.materials ?? []);
    // In its timeline (Frappe: a Job Card time log row in its Version): what the entry gave and wasted
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'entry', meta: { row: Number(next) },
      text: `entered ${qtyText(good)} ${op.unitOut} good${waste ? `, ${qtyText(waste)} ${op.unitIn} waste` : ''}${final ? ' as the final entry' : ''} (entry ${next})` });

    if (final) {
      if (op.status === 'open') await this.docs.transition(ctx, { id, action: 'start' });
      await this.docs.transition(ctx, { id, action: 'complete' });
    } else if (opts.settle !== false) await this.settle(ctx, id);
    return this.get(ctx, id);
  }

  private async timeOf(ctx: Ctx, id: string, status: string) {
    const [t] = (await ctx.tx.execute<{ minutes: string; first_row: Date | null; last_final: Date | null; first_run: Date | null; running_since: Date | null; pending: string; runs: number; operator_id: string | null; operator: string | null }>(sql`
      select (select coalesce(sum(coalesce(make_ready_minutes, 0) + coalesce(running_minutes, 0)), 0) from operation_card_rows where card_id = ${id} and reversed_at is null) as minutes,
        (select min(created_at) from operation_card_rows where card_id = ${id} and reversed_at is null) as first_row,
        (select max(created_at) from operation_card_rows where card_id = ${id} and reversed_at is null and final) as last_final,
        (select min(started_at) from operation_card_timers where opc_id = ${id}) as first_run,
        (select started_at from operation_card_timers where opc_id = ${id} and ended_at is null limit 1) as running_since,
        (select coalesce(sum(extract(epoch from (coalesce(ended_at, now()) - started_at)) / 60), 0) from operation_card_timers where opc_id = ${id} and row_id is null) as pending,
        (select count(*)::int from operation_card_timers where opc_id = ${id} and row_id is null) as runs,
        (select operator_id from operation_card_timers where opc_id = ${id} order by started_at desc limit 1) as operator_id,
        (select p.name from operation_card_timers x join floor_people p on p.id = x.operator_id where x.opc_id = ${id} order by x.started_at desc limit 1) as operator`)).rows;
    const at = (d: Date | string | null) => (d ? new Date(d) : null);
    const starts = [at(t.first_row), at(t.first_run)].filter(Boolean) as Date[];
    return {
      minutes: Math.round(Number(t.minutes)), startedAt: starts.length ? new Date(Math.min(...starts.map((d) => d.getTime()))) : null,
      completedAt: status === 'completed' ? at(t.last_final) : null,
      timer: { running: !!t.running_since, runningSince: at(t.running_since), minutes: Math.round(Number(t.pending)), seconds: Math.round(Number(t.pending) * 60), runs: Number(t.runs), operatorId: t.operator_id, operator: t.operator, readAt: new Date() },
    };
  }

  /**
   * The card's status from what it has (ERPNext: Job Card set_status), but completed or cancelled: work in progress while
   * a run of it is on its machine; on hold while its runs are paused and not entered yet; work in progress once it has
   * an entry; open with none of these
   */
  async settle(ctx: Ctx, id: string) {
    const [d] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, id)).limit(1);
    if (!d || !LIVE_CARD.includes(d.status)) return d?.status ?? null;
    const [f] = (await ctx.tx.execute<{ running: number; paused: number; live: number }>(sql`
      select (select count(*)::int from operation_card_timers where opc_id = ${id} and ended_at is null) as running,
        (select count(*)::int from operation_card_timers where opc_id = ${id} and ended_at is not null and row_id is null) as paused,
        (select count(*)::int from operation_card_rows where card_id = ${id} and reversed_at is null) as live`)).rows;
    const want = Number(f.running) > 0 ? 'work_in_progress' : Number(f.paused) > 0 ? 'on_hold' : Number(f.live) > 0 ? 'work_in_progress' : 'open';
    if (want === d.status) return want;
    const path: Record<string, string[]> = {
      'open>work_in_progress': ['start'], 'open>on_hold': ['start', 'hold'], 'work_in_progress>on_hold': ['hold'], 'on_hold>work_in_progress': ['resume'],
      'work_in_progress>open': ['unstart'], 'on_hold>open': ['unstart'],
    };
    for (const action of path[`${d.status}>${want}`] ?? []) await this.docs.transition(ctx, { id, action });
    return want;
  }

  /**
   * Floor stock the entry used (D4): out of the plant's Production Floor against the job's MR line, the lots bought for
   * that line first (owner 2026-11-17), then the earliest expiry, another job's own lots last
   */
  private async useFloorStock(ctx: Ctx, op: { id: string; number: string; plantId: string }, jobNumber: string, rowId: string, rowNo: number, offered: Awaited<ReturnType<OperationCardService['floorLinesOf']>>, asked: NonNullable<EntryInput['materials']>) {
    const lines = asked.filter((m) => !(m?.quantity === undefined || m?.quantity === null || (m.quantity as unknown) === '' || Number(m.quantity) === 0));
    for (const [i, m] of lines.entries()) if (!(Number.isFinite(Number(m.quantity)) && Number(m.quantity) > 0)) throw new DomainError(`Material line ${i + 1}: the quantity is a number more than 0`, 422);
    if (!lines.length) return;
    const floor = (await this.org.manufacturingPlaces(ctx, op.plantId)).production;
    if (!floor) throw new DomainError('The plant has no Production Floor: set one up (Organisation) to record the floor stock a step uses', 409);
    for (const [i, m] of lines.entries()) {
      const line = offered.find((l) => l.mrLineId === m.mrLineId);
      if (!line) throw new DomainError(`Material line ${i + 1} is not floor stock this job still holds`, 422);
      const quantity = q3(Number(m.quantity));
      assertUnitDecimals(quantity, line.uom, `"${line.itemName}"`);
      if (q3(quantity - line.stillToUse) > 0) throw new DomainError(`"${line.itemName}": the job holds ${line.stillToUse} ${line.uom} of it (${quantity} entered): raise a supplementary MR for more`, 422);
      const byExpiry = (await this.ledger.balances(ctx, { itemId: line.itemId, storageLocationId: floor.id, stockType: 'unrestricted', freeOnly: true }))
        .filter((l) => !l.expired && l.quantity > 0).sort((a, b) => String(a.expiryDate ?? '9999').localeCompare(String(b.expiryDate ?? '9999')) || a.batch.localeCompare(b.batch));
      const lots = byExpiry.length > 1 ? claimOrderOf(byExpiry, await this.reservations.claimsFor(ctx, line.itemId, op.plantId, line.mrLineId)) : byExpiry;
      let left = quantity;
      for (const [n, lot] of lots.entries()) {
        if (left <= 0) break;
        const take = q3(Math.min(left, lot.quantity));
        const { materialDocument } = await this.mrs.issue(ctx, {
          mrId: line.mrId, lineId: line.mrLineId, storageLocationId: floor.id, batch: lot.batch, quantity: take, uom: line.uom, referenceDocId: op.id, usedAtStep: true,
          idempotencyKey: `OPC:${op.id}:row-${rowNo}:line-${i}:lot-${n}`, reason: `${op.number} (${jobNumber}): used at its entry ${rowNo}`,
        });
        await ctx.tx.insert(operationCardRowMaterials).values({ tenantId: ctx.tenantId, rowId, mrId: line.mrId, mrLineId: line.mrLineId, itemId: line.itemId, batch: lot.batch, quantity: String(take), materialDocId: materialDocument.id });
        left = q3(left - take);
      }
      if (left > 0) {
        const f = (await this.floorSupply.floorFigures(ctx, op.plantId, [line.itemId])).get(line.itemId);
        const where = [f?.inStore ? `${q3(f.inStore)} ${line.uom} is in ${f.sourceName ?? 'the store'}` : null, f?.coming ? `${q3(f.coming)} ${line.uom} is on its way to the floor` : null].filter(Boolean).join('; ');
        throw new DomainError(`"${line.itemName}": the Production Floor has ${q3(quantity - left)} ${line.uom} of it (${quantity} entered)${where ? `; ${where}` : ''}. ${f?.inStore ? 'Ask the store to move it to the floor (Ask the store), then save the entry' : f?.coming ? 'Save the entry once the store has moved it' : 'The store has none: it is bought first'}`, 409);
      }
    }
  }

  /** The latest entry reversed with a reason: never once the next step took what it gave; its floor stock goes back */
  async reverseLast(ctx: Ctx, id: string, reason: string) {
    const op = await this.head(ctx, id);
    await this.cards.locked(ctx, op.cardId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the entry is reversed (at least ${MIN_REASON} characters)`, 422);
    const [last] = await ctx.tx.select().from(operationCardRows).where(and(eq(operationCardRows.cardId, id), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
    if (!last) throw new DomainError(`${op.number} has no entry to reverse`, 409);
    // An entry a job worker's inward made goes with that inward (its stock with it)
    const [inward] = (await ctx.tx.execute<{ number: string; inward_no: number }>(sql`
      select d.number, i.inward_no from job_work_inwards i join documents d on d.id = i.challan_id where i.row_id = ${last.id} and i.cancelled_at is null limit 1`)).rows;
    if (inward) throw new DomainError(`Entry ${last.rowNo} of ${op.number} is ${inward.number}'s inward ${inward.inward_no}: cancel that inward on its challan`, 409);
    const steps = await this.stepsOf(ctx, op.submissionId);
    const refused = op.kind === 'step' ? reversalRefusal(steps, steps.find((s) => s.id === id) as StepFacts, Number(last.good)) : null;
    if (op.kind === 'rework') {
      // Never below what came in again of its reworked pieces
      const [{ good, received }] = (await ctx.tx.execute<{ good: string; received: string }>(sql`
        select (select coalesce(sum(good), 0) from operation_card_rows where card_id = ${id} and reversed_at is null) as good,
          (select coalesce(sum(l.quantity), 0) from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id where r.rework_card_id = ${id} and d.status <> 'cancelled') as received`)).rows;
      if (Number(good) - Number(last.good) < Number(received)) throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${Number(received)} of its reworked pieces came in again. Cancel that receipt first`, 409);
    }
    if (refused) throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${refused}. Reverse the next step's entry first`, 409);
    for (const m of await ctx.tx.select().from(operationCardRowMaterials).where(eq(operationCardRowMaterials.rowId, last.id))) {
      await this.ledger.reverse(ctx, m.materialDocId, `${op.number}: entry ${last.rowNo} reversed: ${why}`, { fromDocument: true });
      await this.mrs.takeReturn(ctx, m.mrId, m.mrLineId, Number(m.quantity));
    }
    await ctx.tx.update(operationCardRows).set({ reversedAt: new Date(), reversedBy: ctx.userId, reverseReason: why }).where(eq(operationCardRows.id, last.id));
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'reverse', reason: why, meta: { row: last.rowNo },
      text: `reversed entry ${last.rowNo} (${qtyText(Number(last.good))} good, ${qtyText(Number(last.waste))} waste)` });
    // The machine screen's runs it was made of (F13) count again for the next entry
    await ctx.tx.execute(sql`update operation_card_timers set row_id = null where row_id = ${last.id}`);
    if (last.final && op.status === 'completed') await this.docs.transition(ctx, { id, action: 'reopen', reason: why });
    await this.settle(ctx, id);
    return this.get(ctx, id);
  }

  /** Whether any step of the job has an entry (a job with one does not go back to open) */
  async anyEntry(ctx: Ctx, submissionId: string) {
    const [r] = (await ctx.tx.execute<{ n: number }>(sql`
      select count(*)::int as n from operation_card_rows r join operation_cards o on o.id = r.card_id where o.submission_id = ${submissionId} and r.reversed_at is null`)).rows;
    return Number(r.n) > 0;
  }

  /**
   * Operation Cards (ERPNext: the Job Card list): by status and machine, of the jobs still in production. `statuses`: a
   * tab of several (owner 2026-11-17: the Job Sheet style list), else the one `status` (none, or the layout's "all": all)
   */
  async list(ctx: Ctx, input: { plantIds: string[]; status?: string | null; statuses?: string[] | null; machineId?: string | null; q?: string | null; page?: number; limit?: number; sort?: string | null; range?: DateRange; all?: boolean }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const shown = [...LIVE_CARD, 'completed'];
    // One status (?status=), or several (the Job Sheet style list's tabs); none: every live or completed card. A cancelled
    // card is listed only when asked (owner 2026-11-17: its own Cancelled tab)
    const askable = [...shown, 'cancelled'];
    const several = (input.statuses ?? []).filter((x) => askable.includes(x));
    const statuses = several.length ? several : input.status && askable.includes(input.status) ? [input.status] : shown;
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = input.all ? EXPORT_PAGING.limit : Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const q = input.q?.trim();
    const like = q ? likeText(q) : null;
    const job = sql`(select d2.number from documents d2 where d2.id = ${operationCards.cardId})`;
    const range = input.range ?? { from: null, to: null };
    const where = and(
      inArray(documents.status, statuses), input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`,
      sql`exists (select 1 from job_card_submissions s where s.id = ${operationCards.submissionId} and s.withdrawn_at is null)`,
      input.machineId ? eq(operationCards.machineId, input.machineId) : undefined,
      like ? sql`(${documents.number} ilike ${like} or ${job} ilike ${like} or ${operationCards.operation} ilike ${like})` : undefined,
      onLocalDays(documents.createdAt, operationCards.companyId, range),
    );
    const rows = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, jobNumber: sql<string>`${job}`, createdAt: documents.createdAt })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .where(where)
      .orderBy(...sortOf(input.sort, { number: documents.number, status: documents.status, job: sql`${job}`, machine: machines.name, plannedStart: operationCards.plannedStart, createdAt: documents.createdAt }, [desc(documents.createdAt), asc(operationCards.seq)]))
      .limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(where);
    const countWhere = and(input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`, sql`exists (select 1 from job_card_submissions s where s.id = ${operationCards.submissionId} and s.withdrawn_at is null)`,
      input.machineId ? eq(operationCards.machineId, input.machineId) : undefined, onLocalDays(documents.createdAt, operationCards.companyId, range),
      like ? sql`(${documents.number} ilike ${like} or ${job} ilike ${like} or ${operationCards.operation} ilike ${like})` : undefined);
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(countWhere).groupBy(documents.status);
    const byMachine = await ctx.tx.select({ id: machines.id, name: machines.name, n: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .innerJoin(machines, eq(machines.id, operationCards.machineId))
      .where(and(inArray(documents.status, LIVE_CARD), input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`,
        sql`exists (select 1 from job_card_submissions s where s.id = ${operationCards.submissionId} and s.withdrawn_at is null)`))
      .groupBy(machines.id, machines.name).orderBy(asc(machines.name));
    const ids = rows.map((r) => r.op.id);
    const sums = ids.length ? await ctx.tx.select({ cardId: operationCardRows.cardId, good: sql<string>`coalesce(sum(${operationCardRows.good}), 0)`, waste: sql<string>`coalesce(sum(${operationCardRows.waste}), 0)` })
      .from(operationCardRows).where(and(inArray(operationCardRows.cardId, ids), isNull(operationCardRows.reversedAt))).groupBy(operationCardRows.cardId) : [];
    // Owner 2026-11-19: a step not started yet says whether its own material and tools are there (each job read once)
    const ready = new Map<string, { ready: boolean; waiting: string[] }>();
    for (const cardId of [...new Set(rows.filter((r) => r.status === 'open' && r.op.kind === 'step').map((r) => r.op.cardId))]) {
      const one = rows.find((r) => r.op.cardId === cardId) as (typeof rows)[number];
      if (!(await this.readiness.eachOperation(ctx, { companyId: one.op.companyId, plantId: one.op.plantId }))) continue;
      for (const [id, r] of await this.readiness.forCards(ctx, cardId)) ready.set(id, { ready: r.ready, waiting: r.waiting });
    }
    return {
      data: rows.map((r) => {
        const s = sums.find((x) => x.cardId === r.op.id);
        return {
          // opcStatus: the list's Card Status column (a column named Status is the layout's own)
          id: r.op.id, number: r.number, status: r.status, opcStatus: r.status, jobId: r.op.cardId, jobNumber: r.jobNumber, seq: r.op.seq, operation: r.op.operation,
          label: `${kinds.label(r.op.operation)}${r.op.side ? ` (${r.op.side})` : ''}`, machineName: r.machineName, unitIn: r.op.unitIn,
          plannedIn: Number(r.op.plannedIn), good: Number(s?.good ?? 0), waste: Number(s?.waste ?? 0), createdAt: r.createdAt,
          // ERPNext: the Job Card list's expected start and end
          plannedStart: r.op.plannedStart, plannedEnd: r.op.plannedEnd,
          readiness: ready.get(r.op.id) ?? null,
        };
      }),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
      counts: { ...Object.fromEntries(askable.map((st) => [st, counts.find((c) => c.status === st)?.n ?? 0])), all: counts.filter((c) => shown.includes(c.status)).reduce((t, c) => t + c.n, 0) },
      machines: byMachine,
    };
  }

  /** The job of a card (for its rights) */
  async jobOf(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ cardId: operationCards.cardId }).from(operationCards).where(eq(operationCards.id, id)).limit(1);
    if (!r) throw new DomainError('Operation Card not found', 404);
    const [j] = await ctx.tx.select({ id: jobCards.id }).from(jobCards).where(eq(jobCards.id, r.cardId)).limit(1);
    return j.id;
  }
}
