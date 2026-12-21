import { Injectable } from '@nestjs/common';
import { roundTo } from '../../common/numbers';
import { EXPORT_PAGING } from '../../common/paging';
import { likeText } from '../../common/like';
import { DateRange, onLocalDays } from '../../common/list-filters';
import { sortOf } from '../../common/list-sort';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DocumentService } from '../../core/documents/documents.service';
import { AuditService } from '../../core/audit/audit.service';

import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { unitsOf } from '../masters/unit-views';
import { STANDING_UNIT } from '../masters/domain/units';
import { activeReasonsOf, reasonIdOf, startingReasonsOf } from '../masters/reason-views';
import { OrgService } from '../../core/org/org.service';
import { SettingsService } from '../../core/settings/settings.service';
import { QC_COUNTS_ONLY } from './domain/qc-readings';
import { fromLocalDateTime, localToday } from '../../common/local-dates';
import { runParts } from './domain/run-segments';
import type { Ctx } from '../../db/db.service';
import type { Principal } from '../../core/authz/authz';
import {
  companies, documents, floorPeople, items, jobCards, jobCardSubmissions, machines, tools, operationCardRowMaterials, operationCardRows, operationCardRowWaste, operationCards, operationCardSubOperations, operationCardTimers, ordersReceived, qcCheckLists, reasons, shifts, users,
} from '../../db/schema';
import { isKeptTool, neededToolLabel, OperationKind } from '../masters/domain/operations';
import { JobCardService } from '../production/job-card.service';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { ReservationService } from '../stock/reservation.service';
import { FloorTopUpService } from '../stock/floor-top-up.service';
import { claimOrderOf } from '../stock/domain/lot-claims';
import { MachinePlanningService } from './machine-planning.service';
import { OperationReadinessService } from './operation-readiness.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { availableTo, conversionOf, fedBy, finalTooEarly, givenBy, reversalRefusal, sourceOf, stillComing, StepFacts, takenBy, transferableFrom } from './domain/step-flow';
import { statusesOf } from './domain/process-statuses';
import { laneStateOf } from './domain/operation-lane';
import { QcRequestService } from './qc-request.service';
import { PROCESS_FLOW, PROCESS_FLOW_FROM, CHECK_BY, CHECK_MISSING, CHECK_REJECTED, CheckAction, CheckBy, checkHolds, CheckState, checkStateOf, checkWords, quantityCheckOf } from './domain/in-process-check';
import { FloorPeopleService } from '../masters/floor-people.service';

/** The Operation Card's document type, for its timeline */
const OPC_TYPE = 'OPC';
const qtyText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The setting (D6): waste above a step's allowance warns and asks a reason (warn) or is refused (block) */
export const WASTE_OVER_ALLOWANCE = 'manufacturing.waste_over_allowance';
/** The setting (ERPNext: Manufacturing Settings › Enforce Time Logs): a card is completed only with its time; off as before */
export const ENFORCE_TIME_LOGS = 'manufacturing.enforce_time_logs';
/**
 * The setting (owner 2026-12-13): a step's final entry says how much of each floor material it uses (the inks, the
 * varnish, the glue) was used, 0 when none: before, nothing asked and the job's account showed none used
 */
export const FINAL_ENTRY_FLOOR_USE = 'manufacturing.final_entry_asks_floor_use';
/** Start needs this step's share of its floor items on the Production Floor, not just some (audit 2026-12-13; off: any) */
export const START_NEEDS_FLOOR_SHARE = 'manufacturing.start_needs_floor_share';
/**
 * The setting (owner 2026-11-22, the ERPNext check: a Job Card's time logs never overlap for one employee or one
 * workstation): one operator, or one machine, is never booked for more time on a date and shift than the shift has
 * (a whole day with no shift) across all its entries. stop (the default) refuses it; off lets it be
 */
export const DESK_TIME_CHECK = 'manufacturing.desk_time_check';

/** What a corrective or rework card may still take: its own planned quantity, less what it took (F11) */
const extraAvailable = (s: StepFacts) => (s.final ? 0 : Math.max(0, Math.floor((s.plannedIn - s.good - s.waste - s.notAccounted) * 1000) / 1000));
const q3 = (n: number) => Math.round(n * 1000) / 1000;

/** What waits after QC (owner 2026-12-15): its rework for Start rework, its rejected for a Rejection Note */
export const waitingWords = (waiting: number, rework: number, unit: string) => {
  const rejected = q3(Math.max(0, waiting - rework));
  return [rework > 0 ? `${qtyText(rework)} ${unit} for rework: Start rework` : null, rejected > 0 ? `${qtyText(rejected)} ${unit} rejected at QC wait for a Rejection Note's decision` : null].filter(Boolean).join('; ');
};

/**
 * A step's in-process check as the flow reads it (withChecks): its state, whether what it gave waits (held), its way
 * (quantity or whole card), what the next step sees of it, what is still to inspect and what rejected waits for a
 * Rejection Note, its checks' accepted and rejected, and what it made that may be inspected (its unit in)
 */
export interface StepCheck {
  check: CheckState; checkRequired: boolean; held: boolean; passed?: number; checkBy: CheckBy | null; nextSees: CheckState;
  toInspect: number; rejectedWaiting: number; inspected: { accepted: number; rejected: number }; made: number;
  /** Quality Hold (owner 2026-12-14): what its checks hold that no later check decided */
  onHold?: number;
  /** The final flow: of the rejected waiting, what QC sent to rework (its checks with no submitted Rejection Note) */
  reworkWaiting?: number;
}
/** A process that waits for the step before it to finish (owner 2026-12-13; the Process Master) */
const withWaits = <T extends { operation: string }>(kinds: { has: (o: string) => boolean; def: (o: never) => { waitsForPrevious: boolean } }, steps: T[]) =>
  steps.map((s) => (kinds.has(s.operation) && kinds.def(s.operation as never).waitsForPrevious ? { ...s, waitsForPrevious: true } : s));
const NO_CHECK = { check: 'none', checkRequired: false, held: false, checkBy: null, nextSees: 'none', toInspect: 0, rejectedWaiting: 0, inspected: { accepted: 0, rejected: 0 }, made: 0 } satisfies Omit<StepCheck, 'passed'>;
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
  /** ERPNext's Time Log: From Time and To Time (local 'YYYY-MM-DD HH:mm' or ISO), both or neither */
  fromTime?: string | null;
  toTime?: string | null;
  good?: number;
  waste?: { phase?: string; reasonId?: string; quantity?: number }[];
  final?: boolean;
  notAccountedReasonId?: string | null;
  overWasteReasonId?: string | null;
  /** The same by its code in Master › Reasons › waste (the starting list brought in when the company has none yet) */
  overWasteReasonCode?: string | null;
  materials?: { mrLineId?: string; quantity?: number }[];
  note?: string | null;
  /** ERPNext: Job Card Time Log › Operation (0239): the sub operation the entry is for, a card with sub operations */
  subOperation?: string | null;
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
    private readonly planning: MachinePlanningService,
    private readonly qcRequests: QcRequestService,
    private readonly floorPeopleSvc: FloorPeopleService,
  ) {}

  /** The final flow (owner 2026-12-14; PROCESS_FLOW): on unless the plant turned it off */
  async flowOn(ctx: Ctx, at: { companyId: string; plantId: string }) {
    return (await this.settings.get<boolean>(ctx, PROCESS_FLOW, at)).value !== false;
  }

  /** The final flow's cutover (PROCESS_FLOW_FROM): entries before it count as checked and handed on; null: none */
  private async flowFrom(ctx: Ctx, at: { companyId: string; plantId: string }) {
    return (await this.settings.get<string | null>(ctx, PROCESS_FLOW_FROM, at)).value || null;
  }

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
      // ERPNext's words (Job Card: OperationSequenceError) when a step before it gave nothing
      if (source && me.waitsForPrevious && !source.final) {
        throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start yet: it waits for ${kinds.label(source.operation)} to finish (the Process Master: waits for the step before)`, 409);
      }
      if (source) {
        const [job] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, op.cardId)).limit(1);
        throw new DomainError(`As per the sequence of the operations in the work order ${job?.number ?? ''}, complete the operation ${kinds.label(source.operation)} before the operation ${kinds.label(op.operation)}. (${op.number}: ${kinds.label(source.operation)} has given nothing for it so far)`, 409);
      }
      const paper = await this.paperOf(ctx, op.cardId);
      if (paper.waitingSheets > 0) throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start yet: its paper on ${paper.waitingIssues.join(', ')} (${paper.waitingSheets} sheets) waits for the floor to confirm it arrived (the Material Issue: Confirm receipt)`, 409);
      if (paper.blockedSheets > 0 && paper.blockedByRetest) throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start: the job's paper of batch ${paper.blockedBatches.join(', ')} failed its retest and is blocked (${paper.blockedSheets} sheets). Issue other paper, or a retest that passes releases it`, 409);
      if (paper.blockedSheets > 0) throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start: the job's paper of ${paper.blockedWords} is on a Quality Hold (${paper.blockedSheets} sheets may still be blank). Return them (Return Components: they go to blocked stock) and issue other paper, or wait for QC to release the hold`, 409);
      throw new DomainError(`${op.number} (${kinds.label(op.operation)}) can't start yet: no paper is issued to the job yet`, 409);
    }
    // Enough on the floor for this step (audit 2026-12-13, the PDF: "verify the required floor stock" at each start): its
    // share of what is still to use of each of its floor items, not just some (0.01 Kg of cyan let a whole run start)
    const head = await this.head(ctx, op.id);
    if (!head.outside && (await this.settings.get<boolean>(ctx, START_NEEDS_FLOOR_SHARE, { companyId: op.companyId, plantId: op.plantId })).value !== false) {
      const lines = await this.withShares(ctx, head, await this.floorLinesOf(ctx, op.cardId, op.plantId, op.operation));
      const short = lines.filter((l) => l.own && (l.need ?? 0) > 0 && roundTo(l.onFloor - (l.need ?? 0), 3) < 0);
      if (short.length) {
        throw new DomainError(`${op.number} (${(await this.opTypes.catalogue(ctx)).label(op.operation)}) can't start yet: the Production Floor has too little ${short.map((l) => `${l.itemName} (${l.onFloor} of the ${l.need} ${l.uom} this step needs${l.coming > 0 ? `, ${l.coming} on its way` : l.inStore > 0 ? '; Ask the store' : ''})`).join(', ')}`, 409);
      }
    }
    if (!(await this.readiness.eachOperation(ctx, { companyId: op.companyId, plantId: op.plantId }))) return;
    const r = (await this.readiness.forCards(ctx, op.cardId)).get(op.id);
    if (r && !r.ready) throw new DomainError(`${op.number} (${(await this.opTypes.catalogue(ctx)).label(op.operation)}) can't start yet: ${r.waiting.join('; ')}`, 409);
  }

  /**
   * What keeps an outside step from Complete (owner 2026-12-04: "Complete only when the QC is finished"): a draft
   * challan, pieces still at the job worker, pieces back waiting for their Quality check, rejected pieces waiting for a
   * Rejection Note's decision. Everything accounted for: nothing
   */
  async outsideBlockers(ctx: Ctx, id: string, unit: string) {
    const rows = (await ctx.tx.execute<{ kind: string; number: string; qty: string; extra: string | null }>(sql`
      select 'draft' as kind, d.number, coalesce(c.pieces, 0) as qty, null as extra from job_work_challans c join documents d on d.id = c.id
        where c.opc_id = ${id} and d.status = 'draft'
      union all
      select 'out', d.number, c.pieces - coalesce((select sum(w.received) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null), 0), s.name
        from job_work_challans c join documents d on d.id = c.id join suppliers s on s.id = c.supplier_id
        where c.opc_id = ${id} and c.pieces is not null and d.status in ('sent', 'partly_received')
      union all
      select 'qc', d.number, w.received, null from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
        where c.opc_id = ${id} and w.cancelled_at is null and w.qc_status = 'pending'
      union all
      select 'held', d.number, w.rejected, (select nd.number from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1)
        from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
        where c.opc_id = ${id} and w.cancelled_at is null and w.rejected_as = 'hold'
          and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')`)).rows;
    const n = (v: string) => q3(Number(v)).toLocaleString('en-IN', { maximumFractionDigits: 3 });
    return rows.filter((r) => r.kind !== 'out' || Number(r.qty) > 0.0005).map((r) => ({
      kind: r.kind, number: r.number,
      text: r.kind === 'draft' ? `${r.number} is a draft: submit it or cancel it`
        : r.kind === 'out' ? `${n(r.qty)} ${unit} still at ${r.extra} (${r.number})`
          : r.kind === 'qc' ? `${n(r.qty)} ${unit} back on ${r.number} wait for the Quality check`
            : `${n(r.qty)} ${unit} rejected on ${r.number} wait for a decision (${r.extra ? `submit ${r.extra}` : 'Create Rejection Note'})`,
    }));
  }

  /** An outside step's rejected pieces waiting for a Rejection Note's decision (owner 2026-12-04), with its draft note if any */
  async heldRejections(ctx: Ctx, id: string) {
    return (await ctx.tx.execute<{ challan_id: string; number: string; inward_no: number; rejected: string; reason: string | null; note_id: string | null; note: string | null }>(sql`
      select c.id as challan_id, d.number, w.inward_no, w.rejected, w.qc_reason as reason,
        (select n.id from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note_id,
        (select nd.number from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'draft' limit 1) as note
      from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
      where c.opc_id = ${id} and w.cancelled_at is null and w.rejected_as = 'hold'
        and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')
      order by w.qc_at`)).rows.map((r) => ({ challanId: r.challan_id, challanNumber: r.number, inwardNo: r.inward_no, rejected: Number(r.rejected), qcReason: r.reason, noteId: r.note_id, noteNumber: r.note }));
  }

  /**
   * First-piece QC (owner 2026-12-20, plan.txt rule 6): whether its process asks for it (the Process Master tick; an
   * in-house plan step only: a job worker's work and corrective cards are not asked) and its latest check's state
   */
  async firstPieceOf(ctx: Ctx, op: { id: string; kind: string; outside: boolean; operation: string }, kinds?: Awaited<ReturnType<OperationTypesService['catalogue']>>) {
    const k = kinds ?? await this.opTypes.catalogue(ctx);
    const required = op.kind === 'step' && !op.outside && k.has(op.operation) && !!k.def(op.operation as never).firstPieceCheck;
    if (!required) return { required: false as const, status: null, id: null, blocked: null };
    const [fp] = (await ctx.tx.execute<{ id: string; status: 'requested' | 'passed' | 'failed' }>(sql`
      select id, status from first_piece_checks where opc_id = ${op.id} order by created_at desc, id desc limit 1`)).rows;
    // A card that already gave good output with no first-piece check (its run began before the tick) is past its first piece
    const ran = !fp && (await ctx.tx.execute(sql`select 1 from operation_card_rows where card_id = ${op.id} and reversed_at is null and good > 0 limit 1`)).rows.length > 0;
    const status = fp?.status ?? (ran ? 'passed' : 'none');
    const blocked = status === 'passed' ? null : status === 'requested' ? 'its first piece waits for QC (only setup waste may be entered until QC passes it)'
      : status === 'failed' ? 'its first piece failed QC: set it right, then Request first piece QC again'
      : 'its first piece is not checked yet: Request first piece QC; QC passes it before the run';
    return { required: true as const, status, id: fp?.id ?? null, blocked };
  }

  private async head(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(eq(operationCards.id, id)).limit(1);
    if (!r) throw new DomainError('Operation Card not found', 404);
    return { ...r.op, number: r.number as string, status: r.status };
  }

  /** Every step of the job's open submission (its plan's: not a corrective or rework card, F11), with its live entries summed */
  async stepsOf(ctx: Ctx, submissionId: string) {
    const steps = await this.withChecks(ctx, await this.factsOf(ctx, and(eq(operationCards.submissionId, submissionId), eq(operationCards.kind, 'step'))));
    return steps.length ? withWaits(await this.opTypes.catalogue(ctx), steps) : steps;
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
  private async withChecks<T extends Awaited<ReturnType<OperationCardService['factsOf']>>[number]>(ctx: Ctx, facts: T[]): Promise<(T & StepCheck)[]> {
    const none = facts.map((f) => ({ ...f, ...NO_CHECK }));
    if (!facts.length) return none;
    const kinds = await this.opTypes.catalogue(ctx);
    const ticked = [...new Set(facts.map((f) => f.operation).filter((o) => kinds.has(o) && kinds.def(o).inProcessCheck))];
    if (!ticked.length) return none;
    // Counts only (owner 2026-12-14, the setting): the tick alone asks for the check, no check list needed
    const countsOnly = (await this.settings.get<boolean>(ctx, QC_COUNTS_ONLY, { companyId: facts[0].companyId, plantId: facts[0].plantId })).value !== false;
    const lists = countsOnly ? [] : await ctx.tx.select({ operation: qcCheckLists.operation, categoryIds: qcCheckLists.categoryIds }).from(qcCheckLists)
      .where(and(eq(qcCheckLists.stage, 'in_process'), eq(qcCheckLists.status, 1), inArray(qcCheckLists.operation, ticked)));
    if (!countsOnly && !lists.length && !ticked.some((o) => kinds.def(o).qcTemplateId)) return none;
    const job = await this.cards.get(ctx, facts[0].cardId);
    const orderIds = [...new Set(job.rows.map((r) => r.orderId).filter(Boolean) as string[])];
    const categoryOf = new Map(orderIds.length ? (await ctx.tx.select({ id: ordersReceived.id, c: ordersReceived.categoryId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds))).map((o) => [o.id, o.c]) : []);
    const categoriesOf = (sobId: string | null) => job.rows.filter((r) => !sobId || r.sobId === sobId).map((r) => (r.orderId ? categoryOf.get(r.orderId) : null)).filter(Boolean) as string[];
    // The Process Master's QC template (owner 2026-12-14) fits every product of its process
    const fits = (f: T) => !!kinds.def(f.operation).qcTemplateId || lists.some((l) => l.operation === f.operation && (l.categoryIds.length === 0 || l.categoryIds.some((c) => categoriesOf(f.sobId).includes(c))));
    const ids = sql.join(facts.map((f) => sql`${f.id}`), sql`, `);
    // The final flow: QC by quantity always (an outside step's is its return QC, at the inward); the rework bucket waits
    // for a Rejection Note's decision as the rejected do
    const flow = await this.flowOn(ctx, { companyId: facts[0].companyId, plantId: facts[0].plantId });
    // Each card's live checks: the latest (its result, and whether it counted quantities), and the quantities summed
    // Quality Hold (owner 2026-12-14): what live checks put on hold that no live later check decided (hold_of) yet
    const checks = new Map((await ctx.tx.execute<{ opc_id: string; result: 'accepted' | 'rejected'; by_quantity: boolean; accepted: string; rejected: string; on_hold: string; rework_open: string }>(sql`
      select distinct on (q.opc_id) q.opc_id, q.result, q.accepted is not null as by_quantity,
        sum(case when not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id where n.check_id = q.id and nd.status = 'submitted' and n.part is distinct from 'rejected') then coalesce(q.rework, 0) else 0 end) over (partition by q.opc_id) as rework_open,
        sum(coalesce(q.accepted, 0)) over (partition by q.opc_id) as accepted, sum(coalesce(q.rejected, 0) + coalesce(q.rework, 0)) over (partition by q.opc_id) as rejected,
        sum(case when q.on_hold is not null and not exists (select 1 from process_quality_checks h join documents hd on hd.id = h.id where h.hold_of = q.id and hd.status <> 'cancelled')
          then q.on_hold else 0 end) over (partition by q.opc_id) as on_hold
      from process_quality_checks q join documents d on d.id = q.id
      where q.opc_id in (${ids}) and d.status <> 'cancelled' order by q.opc_id, q.created_at desc`)).rows.map((r) => [r.opc_id, r]));
    // Of the rejected, what submitted Rejection Notes decided; and what their corrective cards reworked (in their unit out)
    const notes = new Map((await ctx.tx.execute<{ opc_id: string; decided: string; reworked: string }>(sql`
      select n.opc_id, sum(n.rework + n.scrap + n.waste) as decided,
        coalesce(sum((select coalesce(sum(r.good), 0) from operation_card_rows r join documents cd on cd.id = r.card_id
          where r.card_id = n.corrective_id and r.reversed_at is null and cd.status <> 'cancelled')), 0) as reworked
      from rejection_notes n join documents d on d.id = n.id
      where n.check_id is not null and n.opc_id in (${ids}) and d.status = 'submitted' group by n.opc_id`)).rows.map((r) => [r.opc_id, r]));
    const actions = await this.checkActions(ctx, { companyId: facts[0].companyId, plantId: facts[0].plantId });
    const setting = (await this.settings.get<CheckBy>(ctx, CHECK_BY, { companyId: facts[0].companyId, plantId: facts[0].plantId })).value === 'whole' ? 'whole' : 'quantity';
    return facts.map((f) => {
      const checkRequired = ticked.includes(f.operation) && (countsOnly || fits(f)) && !(flow && f.outside);
      if (!checkRequired) return { ...f, ...NO_CHECK };
      const c = checks.get(f.id);
      // A card's way: its latest check's (a check of the whole card made before stays one), else the setting (the final flow: by quantity)
      const by: CheckBy = c ? (c.by_quantity ? 'quantity' : 'whole') : flow ? 'quantity' : setting;
      if (by === 'whole') {
        const check = checkStateOf({ required: true, entered: f.good + f.waste + f.notAccounted, latest: c?.result ?? null });
        const held = checkHolds(check, actions);
        return { ...f, check, checkRequired, held, checkBy: by, nextSees: check, toInspect: held ? f.good : 0, rejectedWaiting: 0, inspected: { accepted: 0, rejected: 0 }, made: f.good };
      }
      const n = notes.get(f.id);
      const made = q3(f.good + Number(n?.reworked ?? 0) / conversionOf(f));
      // The cutover: good entered before it that no check made then counted is accepted, as before the flow
      const accepted = q3(Number(c?.accepted ?? 0) + (f.before ? Math.max(0, f.before.good - f.before.checked) : 0));
      const rejected = Number(c?.rejected ?? 0);
      const q = quantityCheckOf({ required: true, made, accepted, rejected, decided: Number(n?.decided ?? 0), onHold: Number(c?.on_hold ?? 0) }, actions.missing);
      return {
        ...f, check: q.state, checkRequired, held: q.held, passed: q.passed, checkBy: by, nextSees: q.nextSees, toInspect: q.toInspect, rejectedWaiting: q.rejectedWaiting,
        inspected: { accepted, rejected }, made, onHold: q.onHold, reworkWaiting: Math.min(q.rejectedWaiting, Number(c?.rework_open ?? 0)),
      };
    });
  }

  /**
   * A step's three statuses (owner 2026-12-14, the final flow; domain/process-statuses.ts): production, QC, transfer
   */
  private statusesFor(a: { kinds: Awaited<ReturnType<OperationTypesService['catalogue']>>; steps: Awaited<ReturnType<OperationCardService['stepsOf']>>; me: Awaited<ReturnType<OperationCardService['stepsOf']>>[number];
    cardStatus: string; jobStatus: string; available: number; flow: boolean; outside: (id: string) => boolean }) {
    const { me, steps } = a;
    const next = fedBy(steps, me);
    const partialTransfer = a.kinds.has(me.operation) ? a.kinds.def(me.operation).partialTransfer : true;
    const minTransfer = partialTransfer && a.kinds.has(me.operation) ? a.kinds.def(me.operation).minTransfer : null;
    return statusesOf({
      cardStatus: a.cardStatus, jobStatus: a.jobStatus, available: a.available, firstStep: !sourceOf(steps, me),
      checkRequired: me.checkRequired, made: me.made || me.good, accepted: me.inspected.accepted, rejected: me.inspected.rejected, toInspect: me.toInspect, onHold: me.onHold ?? 0,
      rejectedWaiting: me.rejectedWaiting, reworkWaiting: me.reworkWaiting ?? 0,
      flow: a.flow, hasNext: next.length > 0, nextOutside: next.length > 0 && next.every((n) => a.outside(n.id)), final: me.final,
      transferable: transferableFrom(me, { partialTransfer, minTransfer }), transferredOut: me.transferredOut ?? 0, inTransitOut: me.inTransitOut ?? 0,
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
    const out = new Map<string, { id: string; number: string; status: string; kind: string; pieces: number | null; waitingQc: number; atJobWorker: number; sentAt: Date | null }[]>();
    if (!opcIds.length) return out;
    const rows = (await ctx.tx.execute<{ opc_id: string; id: string; number: string; status: string; kind: string; pieces: string | null; waiting: number; back: string; sent_at: Date | null }>(sql`
      select c.opc_id, d.id, d.number, d.status, c.kind, c.pieces, c.submitted_at as sent_at,
        (select count(*)::int from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null and w.qc_status = 'pending') as waiting,
        (select coalesce(sum(w.received), 0) from job_work_inwards w where w.challan_id = c.id and w.cancelled_at is null) as back
      from job_work_challans c join documents d on d.id = c.id where c.opc_id in ${opcIds} and d.status <> 'cancelled' order by c.created_at`)).rows;
    // Its pieces still at the job worker (sent, not back yet) and when it was sent (owner 2026-12-03: Complete's time)
    for (const r of rows) out.set(r.opc_id, [...(out.get(r.opc_id) ?? []), { id: r.id, number: r.number, status: r.status, kind: r.kind, pieces: r.pieces === null ? null : Number(r.pieces), waitingQc: Number(r.waiting),
      atJobWorker: ['sent', 'partly_received'].includes(r.status) && r.pieces !== null ? Math.max(0, q3(Number(r.pieces) - Number(r.back))) : 0, sentAt: r.sent_at ? new Date(r.sent_at) : null }]);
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
    return (await this.lanes(ctx, [cardId])).get(cardId) ?? [];
  }

  /**
   * The lanes of many jobs at once (the Work Orders / Shop Floor list): their submissions, steps, cards, timers, job work
   * and suppliers each read in one query for all the jobs; only what is a job's own (its paper, its checks' job, its
   * readiness) is read per job. Each lane as lane() gives it
   */
  async lanes(ctx: Ctx, cardIds: string[]) {
    const out = new Map<string, Awaited<ReturnType<OperationCardService['laneOf']>>>();
    const asked = [...new Set(cardIds)];
    if (!asked.length) return out;
    const kinds = await this.opTypes.catalogue(ctx);
    const subs = await ctx.tx.select({ id: jobCardSubmissions.id, cardId: jobCardSubmissions.cardId }).from(jobCardSubmissions)
      .where(and(inArray(jobCardSubmissions.cardId, asked), isNull(jobCardSubmissions.withdrawnAt)));
    if (!subs.length) return out;
    const jobs = new Map((await ctx.tx.select({ id: documents.id, status: documents.status, companyId: documents.companyId, plantId: documents.plantId }).from(documents)
      .where(inArray(documents.id, subs.map((s) => s.cardId)))).map((j) => [j.id, j]));
    const allFacts = await this.factsOf(ctx, and(inArray(operationCards.submissionId, subs.map((s) => s.id)), eq(operationCards.kind, 'step')));
    const ids = allFacts.map((f) => f.id);
    if (!ids.length) return out;
    const heads = await this.headsOf(ctx, ids);
    const running = new Set((await ctx.tx.select({ opcId: operationCardTimers.opcId }).from(operationCardTimers).where(and(inArray(operationCardTimers.opcId, ids), isNull(operationCardTimers.endedAt)))).map((t) => t.opcId));
    const outsideIds = heads.filter((h) => h.outside).map((h) => h.id);
    const work = await this.jobWorkOf(ctx, outsideIds);
    const supplierOf = new Map((outsideIds.length ? (await ctx.tx.execute<{ id: string; name: string }>(sql`
      select o.id, s.name from operation_cards o join suppliers s on s.id = o.supplier_id where o.id in ${outsideIds}`)).rows : []).map((r) => [r.id, r.name]));
    // Whether each operation starts on its own readiness: one setting read per company and plant
    const eachOp = new Map<string, boolean>();
    for (const sub of subs) {
      const job = jobs.get(sub.cardId);
      const facts = allFacts.filter((f) => f.cardId === sub.cardId);
      if (!job || !facts.length) continue;
      let ready: Awaited<ReturnType<OperationReadinessService['forCards']>> = new Map();
      if (job.status === 'in_process') {
        const at = { companyId: job.companyId as string, plantId: job.plantId as string };
        const key = `${at.companyId}|${at.plantId}`;
        if (!eachOp.has(key)) eachOp.set(key, await this.readiness.eachOperation(ctx, at));
        if (eachOp.get(key)) ready = await this.readiness.forCards(ctx, sub.cardId);
      }
      const flow = await this.flowOn(ctx, { companyId: job.companyId as string, plantId: job.plantId as string });
      out.set(sub.cardId, this.laneOf({ kinds, jobStatus: job.status, facts: withWaits(kinds, await this.withChecks(ctx, facts)), heads, running, paper: await this.paperOf(ctx, sub.cardId), ready, work, supplierOf, flow }));
    }
    return out;
  }

  /** The cards' heads a lane shows: number, side, units, machine, outside, planned operator and start */
  private headsOf(ctx: Ctx, ids: string[]) {
    return ctx.tx.select({ id: operationCards.id, number: documents.number, side: operationCards.side, unitIn: operationCards.unitIn, unitOut: operationCards.unitOut,
      machineId: operationCards.machineId, machineName: machines.name, outside: operationCards.outside, operatorName: floorPeople.name, plannedStart: operationCards.plannedStart })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .leftJoin(floorPeople, eq(floorPeople.id, operationCards.plannedOperatorId)).where(inArray(operationCards.id, ids));
  }

  /** One job's lane from what lanes() read */
  private laneOf(a: {
    kinds: Awaited<ReturnType<OperationTypesService['catalogue']>>; jobStatus: string;
    facts: Awaited<ReturnType<OperationCardService['stepsOf']>>; heads: Awaited<ReturnType<OperationCardService['headsOf']>>;
    running: Set<string>; paper: Awaited<ReturnType<OperationCardService['paperOf']>>; ready: Awaited<ReturnType<OperationReadinessService['forCards']>>;
    work: Awaited<ReturnType<OperationCardService['jobWorkOf']>>; supplierOf: Map<string, string>; flow: boolean;
  }) {
    const { kinds, facts, heads, running, paper, ready, work, supplierOf } = a;
    const job = { status: a.jobStatus };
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
        check: f.check, sourceCheck: (source as (typeof facts)[number] | null)?.nextSees, sourceHeld: !!source?.held,
        qcReason: f.checkBy === 'quantity' ? (f.check === 'pending' ? `${qtyText(f.toInspect)} ${h.unitIn} waiting for its quality check` : f.check === 'rejected' ? waitingWords(f.rejectedWaiting, f.reworkWaiting ?? 0, h.unitIn)
          : f.check === 'on_hold' ? `${qtyText(f.onHold ?? 0)} ${h.unitIn} on quality hold: decide the hold` : null) : null,
        sourceQc: (() => {
          const src = source as (typeof facts)[number] | null;
          return src && src.checkBy === 'quantity' && src.toInspect > 0 && src.nextSees === 'none' ? `Waits for ${labelOf(src)}'s quality check (${qtyText(src.toInspect)} ${heads.find((x) => x.id === src.id)?.unitIn ?? ''} to inspect)` : null;
        })(),
        sourceDone: (source as (typeof facts)[number] | null)?.status === 'completed',
        waitsForSource: !!f.waitsForPrevious && !!source && !source.final,
        allTaken: f.plannedIn > 0 && takenBy(f) >= f.plannedIn - 0.001,
      }, job.status);
      // An outside step's job work said in its reason (owner 2026-11-26): a draft to submit, at the job worker, waiting for QC
      const away = h.outside && !['done', 'cancelled'].includes(state) ? this.jobWorkWords(work.get(f.id), supplierOf.get(f.id) ?? null) : null;
      return {
        id: f.id, number: h.number, seq: f.seq, operation: f.operation, label: labelOf(f), status: f.status, state, reason: away ?? reason, jobWork: work.get(f.id) ?? [],
        // A product's step: its SOB (the Shop Floor board names the product on its card); the sheet's: null
        sobId: f.sobId,
        machineId: h.machineId, machineName: h.machineName, outside: h.outside, operatorName: h.operatorName, plannedStart: h.plannedStart,
        unitIn: h.unitIn, unitOut: h.unitOut, plannedIn: f.plannedIn, plannedOut: f.plannedOut, good: f.good, waste: f.waste, taken: takenBy(f), available,
        // What it gave in its own out unit (2026-11-26: sheeting's 1,500 paper sheets good are 3,000 job sheets; die-cut's sheets, pieces)
        given: givenBy(f),
        check: f.check, checkRequired: f.checkRequired,
        // The final flow (owner 2026-12-14): its production, QC and transfer statuses; what it may send on, sent, in transit
        statuses: this.statusesFor({ kinds, steps: facts, me: f, cardStatus: f.status, jobStatus: job.status, available, flow: a.flow, outside: (id) => !!heads.find((x) => x.id === id)?.outside }),
        transfer: { may: transferableFrom(f, { partialTransfer: kinds.has(f.operation) ? kinds.def(f.operation).partialTransfer : true, minTransfer: kinds.has(f.operation) && kinds.def(f.operation).partialTransfer ? kinds.def(f.operation).minTransfer : null }), sent: f.transferredOut ?? 0, inTransit: f.inTransitOut ?? 0, received: f.received ?? null },
        execution: kinds.has(f.operation) ? kinds.def(f.operation).execution : 'ask',
      };
    });
  }

  /**
   * Each card's good and what it may take now, as its page's totals say, for many cards at once (a machine's queue):
   * each job's steps and paper read once, not each card's whole page
   */
  async figuresOf(ctx: Ctx, cards: { id: string; kind: string; submissionId: string; cardId: string }[]) {
    const out = new Map<string, { good: number; available: number }>();
    const steps = new Map<string, Awaited<ReturnType<OperationCardService['stepsOf']>>>();
    const papers = new Map<string, Awaited<ReturnType<OperationCardService['paperOf']>>>();
    for (const c of cards) {
      if (c.kind !== 'step') {
        const me = await this.extraOf(ctx, c.id);
        if (me) out.set(c.id, { good: me.good, available: extraAvailable(me) });
        continue;
      }
      if (!steps.has(c.submissionId)) steps.set(c.submissionId, await this.stepsOf(ctx, c.submissionId));
      if (!papers.has(c.cardId)) papers.set(c.cardId, await this.paperOf(ctx, c.cardId));
      const all = steps.get(c.submissionId) ?? [];
      const me = all.find((s) => s.id === c.id);
      if (me) out.set(c.id, { good: me.good, available: availableTo(all, me, papers.get(c.cardId) as Awaited<ReturnType<OperationCardService['paperOf']>>) });
    }
    return out;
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
    // What corrective cards reworked of each step's waste (owner 2026-12-12): their good goes on as the step's
    const reworked = ids.length ? (await ctx.tx.execute<{ corrects_id: string; good: string }>(sql`
      select o.corrects_id, coalesce(sum(r.good), 0) as good from operation_cards o join documents d on d.id = o.id and d.status <> 'cancelled'
        join operation_card_rows r on r.card_id = o.id and r.reversed_at is null
      where o.kind = 'corrective' and o.reworks_waste and o.corrects_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) group by o.corrects_id`)).rows : [];
    // The final flow (owner 2026-12-14): each step's WIP Transfers in (received) and out (in transit and received)
    const flow = rows.length ? await this.flowOn(ctx, { companyId: rows[0].op.companyId, plantId: rows[0].op.plantId }) : false;
    const moves = ids.length ? (await ctx.tx.execute<{ from_opc_id: string; to_opc_id: string; status: string; q: string }>(sql`
      select t.from_opc_id, t.to_opc_id, d.status, sum(t.quantity) as q from wip_transfers t join documents d on d.id = t.id
      where (t.from_opc_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) or t.to_opc_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})) and d.status <> 'cancelled'
      group by t.from_opc_id, t.to_opc_id, d.status`)).rows : [];
    const sumOf = (pick: (m: (typeof moves)[number]) => boolean) => q3(moves.filter(pick).reduce((t, m) => t + Number(m.q), 0));
    // The cutover (owner 2026-12-15): each step's good entered before it, and what checks made before it counted (accepted,
    // failed and on hold) and failed or held
    const from = flow ? await this.flowFrom(ctx, { companyId: rows[0].op.companyId, plantId: rows[0].op.plantId }) : null;
    const old = from && ids.length ? (await ctx.tx.execute<{ id: string; good: string; checked: string; failed: string }>(sql`
      select o.id,
        (select coalesce(sum(r.good), 0) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null and r.created_at < ${from}::timestamptz) as good,
        (select coalesce(sum(coalesce(q.accepted, 0) + coalesce(q.rejected, 0) + coalesce(q.rework, 0) + coalesce(q.on_hold, 0)), 0) from process_quality_checks q join documents d on d.id = q.id
          where q.opc_id = o.id and d.status <> 'cancelled' and q.hold_of is null and q.created_at < ${from}::timestamptz) as checked,
        (select coalesce(sum(coalesce(q.rejected, 0) + coalesce(q.rework, 0) + coalesce(q.on_hold, 0)), 0) from process_quality_checks q join documents d on d.id = q.id
          where q.opc_id = o.id and d.status <> 'cancelled' and q.hold_of is null and q.created_at < ${from}::timestamptz) as failed
      from operation_cards o where o.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`)).rows.filter((r) => Number(r.good) > 0) : [];
    const facts = rows.map(({ op, status }): StepFacts & { status: string; operation: string; unitOut: string; cardId: string; companyId: string; plantId: string } => {
      const s = sums.find((x) => x.cardId === op.id);
      const back = Number(reworked.find((x) => x.corrects_id === op.id)?.good ?? 0);
      const out = sumOf((m) => m.from_opc_id === op.id);
      return {
        id: op.id, seq: op.seq, sobId: op.sobId, plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut),
        good: Number(s?.good ?? 0), waste: Number(s?.waste ?? 0), notAccounted: Number(s?.notAccounted ?? 0), final: !!s?.final, status, operation: op.operation, unitOut: op.unitOut,
        ...(back > 0 ? { reworked: back } : {}),
        ...(op.outside ? { outside: true } : {}),
        // An in-house step of the chain takes only what it received; its first step's source is the paper (unused)
        ...(flow && op.kind === 'step' && !op.outside ? { received: sumOf((m) => m.to_opc_id === op.id && m.status === 'received') } : {}),
        ...(out > 0 ? { transferredOut: out, inTransitOut: sumOf((m) => m.from_opc_id === op.id && m.status === 'in_transit') } : {}),
        ...((b) => (b ? { before: { good: Number(b.good), checked: Number(b.checked) }, handedOn: q3(Math.max(0, Number(b.good) - Number(b.failed)) * conversionOf(op as unknown as StepFacts)) } : {}))(old.find((x) => x.id === op.id)),
        cardId: op.cardId, companyId: op.companyId, plantId: op.plantId,
      };
    });
    // What an in-house step's source handed on before the cutover reached it as if received
    if (old.length) for (const f of facts) {
      const source = f.received !== undefined ? sourceOf(facts, f) : null;
      if (source?.handedOn) f.received = q3((f.received ?? 0) + source.handedOn);
    }
    return facts;
  }

  /** The paper issued to the job (net of returns) and its paper sheets: what its first step may take */
  private async paperOf(ctx: Ctx, jobId: string) {
    const card = await this.cards.get(ctx, jobId);
    const { materials } = await this.cards.materials(ctx, jobId);
    // The job's paper and any other paper taken instead of it (owner 2026-11-23): sheets for sheets
    const paper = materials.filter((m) => m.itemId === card.paperItemId || m.insteadOf === card.paperItemId);
    const issued = paper.reduce((t, m) => t + m.issued, 0);
    // A paper lot that failed its retest (audit 2026-12-13, the PDF: "block the suspect lot at the store and on the floor"):
    // its sheets still with the job are not taken; a retest that passes gives them back
    const itemIds = [...new Set([card.paperItemId, ...paper.map((m) => m.itemId)].filter((x): x is string => !!x))];
    // Owner 2026-12-21 (plan.txt step 25): a lot on a Quality Hold, or rejected on one, the same way. Only what may still be
    // blank is held back: the job's blank sheets less its other paper there (the unusable lot's sheets taken as printed
    // first), so other paper issued in its place is taken in full
    const blocked = (await ctx.tx.execute<{ batch: string; status: string; hold: string | null; quantity: string }>(sql`
      with lots as (
        select b.batch, coalesce(p.status, sb.status) as status, coalesce(p.id, sb.id) as root_id, b.quantity
        from stock_balances b join storage_locations l on l.id = b.storage_location_id and l.kind = 'wip'
          join stock_batches sb on sb.company_id = b.company_id and sb.item_id = b.item_id and sb.batch = b.batch
          left join stock_batches p on p.id = sb.parent_id
        where b.special_stock = 'job' and b.special_ref = ${jobId} and b.quantity > 0 and b.item_id in ${itemIds.length ? itemIds : [jobId]}
          and coalesce(p.status, sb.status) in ('blocked', 'held', 'rejected'))
      select x.batch, x.status, sum(x.quantity) as quantity,
        (select d.number from lot_quality_holds h join documents d on d.id = h.id where h.batch_id = x.root_id and d.status in ('on_hold', 'rejected') order by d.created_at desc limit 1) as hold
      from lots x group by x.batch, x.status, x.root_id order by x.batch`)).rows;
    let blockedSheets = blocked.reduce((t, r) => t + Number(r.quantity), 0);
    if (blockedSheets > 0) {
      const [{ total }] = (await ctx.tx.execute<{ total: string }>(sql`
        select coalesce(sum(b.quantity), 0) as total from stock_balances b join storage_locations l on l.id = b.storage_location_id and l.kind = 'wip'
        where b.special_stock = 'job' and b.special_ref = ${jobId} and b.quantity > 0 and b.item_id in ${itemIds}`)).rows;
      const { blank } = await this.paperUse(ctx, jobId);
      blockedSheets = Math.max(0, Math.min(blockedSheets, blank - (Number(total) - blockedSheets)));
    }
    const lotWords = (r: (typeof blocked)[number]) => (r.status === 'blocked' ? `batch ${r.batch} (failed its retest)` : `batch ${r.batch} (${r.hold ?? 'Quality Hold'}${r.status === 'rejected' ? ', rejected' : ', on hold'})`);
    // Paper on a slip the floor has not confirmed yet (owner 2026-12-13, setting stock.issue_receiver_confirms): not
    // taken until the floor says it arrived
    const waiting = (await ctx.tx.execute<{ number: string; quantity: string }>(sql`
      select d.number, sum(lo.quantity) - coalesce((select sum(r.quantity) from material_issue_returns r where r.issue_id = mi.id and r.cancelled_at is null
          and r.line_id in (select il2.id from material_issue_lines il2 where il2.issue_id = mi.id and il2.item_id in ${itemIds.length ? itemIds : [jobId]})), 0) as quantity
      from material_issues mi join documents d on d.id = mi.id join material_requisitions mr on mr.id = mi.mr_id
        join material_issue_lines il on il.issue_id = mi.id join material_issue_lots lo on lo.line_id = il.id
      where mr.job_doc_id = ${jobId} and mi.needs_receipt and mi.received_at is null and d.status = 'issued' and il.item_id in ${itemIds.length ? itemIds : [jobId]}
      group by mi.id, d.number order by d.number`)).rows.filter((r) => Number(r.quantity) > 0);
    const waitingSheets = waiting.reduce((t, r) => t + Number(r.quantity), 0);
    return {
      paperIssued: Math.round(Math.max(0, issued - blockedSheets - waitingSheets) * 1000) / 1000, paperSheets: card.paperSheets,
      blockedBatches: blocked.map((r) => r.batch), blockedSheets: Math.round(blockedSheets * 1000) / 1000, blockedWords: blocked.map(lotWords).join(', '),
      blockedByRetest: blocked.length > 0 && blocked.every((r) => r.status === 'blocked'),
      waitingIssues: waiting.map((r) => r.number), waitingSheets: Math.round(waitingSheets * 1000) / 1000,
    };
  }

  /**
   * The job's paper as its steps used it (owner 2026-12-12: a return took back sheets already printed): the paper
   * items (its own and any taken instead of it), what was issued (net of returns), what its first steps took (good,
   * waste and not accounted, in paper sheets as their plan scales them) and what is still blank: issued less taken.
   * Only blank sheets go back to the store; the rest was used
   */
  async paperUse(ctx: Ctx, jobId: string) {
    const card = await this.cards.get(ctx, jobId);
    const { materials } = await this.cards.materials(ctx, jobId);
    const paper = materials.filter((m) => m.itemId === card.paperItemId || m.insteadOf === card.paperItemId);
    const itemIds = [...new Set([card.paperItemId, ...paper.map((m) => m.itemId)].filter((x): x is string => !!x))];
    const issued = roundTo(paper.reduce((t, m) => t + m.issued, 0), 3);
    const subs = await ctx.tx.select({ id: jobCardSubmissions.id }).from(jobCardSubmissions).where(eq(jobCardSubmissions.cardId, jobId));
    let taken = 0;
    for (const s of subs) {
      const steps = await this.factsOf(ctx, and(eq(operationCards.submissionId, s.id), eq(operationCards.kind, 'step')));
      // Each first step (no step before it) draws on the paper, scaled as availableTo scales it
      const firsts = steps.filter((x) => !sourceOf(steps, x)).map((x) => takenBy(x) * (x.plannedIn > 0 ? card.paperSheets / x.plannedIn : 1));
      taken += firsts.length ? Math.max(...firsts) : 0;
    }
    taken = Math.ceil(roundTo(taken, 6) * 1000) / 1000;
    return { itemIds, issued, taken, blank: roundTo(Math.max(0, issued - taken), 3) };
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

  /**
   * Each floor line with this step's share (owner 2026-12-13): what is still to use split between the job's steps that use
   * it and are not complete yet (the front and the back printing share the CMYK), at most what the job may take; `own`:
   * the item is this step's (a line no step takes is offered to every step, asked of none)
   */
  private async withShares(ctx: Ctx, op: { cardId: string; submissionId: string; kind: string; operation: string }, lines: Awaited<ReturnType<OperationCardService['floorLinesOf']>>) {
    if (op.kind !== 'step' || !lines.length) return lines.map((l) => ({ ...l, share: null as number | null, need: null as number | null, own: false }));
    const stepsOf = await this.readiness.stepsOfItems(ctx, op.cardId);
    const open = (await this.stepsOf(ctx, op.submissionId)).filter((x) => x.status !== 'completed');
    return lines.map((l) => {
      const takes = stepsOf.get(l.itemId);
      const own = !!takes?.has(op.operation);
      const sharing = own ? Math.max(1, open.filter((x) => takes?.has(x.operation)).length) : 1;
      // need: its share of what is still to use, however little the floor has now (what Start asks to be there)
      return { ...l, share: own ? roundTo(Math.min(l.stillToUse / sharing, l.mayTake ?? l.stillToUse), 3) : null, need: own ? roundTo(l.stillToUse / sharing, 3) : null, own };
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
    const waste = rowIds.length ? await ctx.tx.select({ w: operationCardRowWaste, reason: reasons.label }).from(operationCardRowWaste).leftJoin(reasons, eq(reasons.id, operationCardRowWaste.reasonId))
      .where(inArray(operationCardRowWaste.rowId, rowIds)).orderBy(asc(operationCardRowWaste.rowId), asc(operationCardRowWaste.lineNo)) : [];
    const used = rowIds.length ? await ctx.tx.select({ m: operationCardRowMaterials, itemName: items.name, uom: items.stockUom }).from(operationCardRowMaterials).innerJoin(items, eq(items.id, operationCardRowMaterials.itemId))
      .where(inArray(operationCardRowMaterials.rowId, rowIds)).orderBy(asc(operationCardRowMaterials.rowId), asc(operationCardRowMaterials.lineNo)) : [];
    const userName = async (uid: string | null) => (uid ? (await ctx.tx.select({ name: users.name }).from(users).where(eq(users.id, uid)).limit(1))[0]?.name ?? null : null);
    const reasonName = async (rid: string | null) => (rid ? (await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, rid)).limit(1))[0]?.label ?? null : null);
    const label = `${kinds.label(op.operation)}${op.side ? ` (${op.side})` : ''}`;
    return {
      id, number: op.number, status: op.status, seq: op.seq, operation: op.operation, label, side: op.side, colours: op.colours,
      job: { id: op.cardId, number: job.label, status: job.status }, sobNumber: sob?.number ?? null, plantId: op.plantId, companyId: op.companyId,
      // First-piece QC (owner 2026-12-20): asked by its process, and where it stands
      firstPiece: await this.firstPieceOf(ctx, op, kinds),
      machineId: op.machineId, machineName: machine?.name ?? null, outside: op.outside, unitIn: op.unitIn, unitOut: op.unitOut,
      plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut), setupMinutes: num(op.setupMinutes), runMinutes: num(op.runMinutes),
      conversion: conversionOf(me),
      source: !isStep ? { id: op.correctsId ?? null, seq: null, label: op.kind === 'corrective' ? `Rework of ${corrects?.label ?? 'a step'}` : `Rejected pieces of ${op.reworkOf?.checkNumber ?? 'a QC check'}`, given: Number(op.plannedIn) }
        // complete: the step before is fully done (owner 2026-12-02: an outside step's order is made only then)
        : source ? { id: source.id, seq: source.seq, label: kinds.label((steps.find((s) => s.id === source.id) as { operation: OperationKind }).operation), given: givenBy(source), complete: !!source.final } : { id: null, seq: null, label: 'Paper issued to the job', given: paper.paperIssued, complete: true, first: true },
      totals: { good: me.good, waste: me.waste, notAccounted: me.notAccounted, taken: takenBy(me), given: givenBy(me), available: isStep ? availableTo(steps, me, paper) : extraAvailable(me), final: me.final, overWaste: q3(me.waste + me.notAccounted - me.allowance) > 0 },
      // An outside step's challans (owner 2026-11-26): drafts to submit, out at the job worker, inwards waiting for QC
      jobWork: op.outside ? (await this.jobWorkOf(ctx, [id])).get(id) ?? [] : [],
      // What keeps an outside step from Complete (owner 2026-12-04: the button shows, disabled, saying why) and its
      // rejected pieces waiting for a Rejection Note's decision
      completeBlockers: op.outside && op.kind === 'step' ? (await this.outsideBlockers(ctx, id, op.unitIn)).map((b) => b.text) : [],
      heldRejections: op.outside ? await this.heldRejections(ctx, id) : [],
      // The final flow (owner 2026-12-14): its production, QC and transfer statuses; its WIP Transfers' figures
      statuses: isStep ? this.statusesFor({ kinds, steps, me: me as (typeof steps)[number], cardStatus: op.status, jobStatus: job.status, available: availableTo(steps, me, paper),
        flow: await this.flowOn(ctx, { companyId: op.companyId, plantId: op.plantId }),
        outside: (sid) => !!(steps.find((x) => x.id === sid) as { outside?: boolean } | undefined)?.outside }) : null,
      transfer: isStep ? { sent: me.transferredOut ?? 0, inTransit: me.inTransitOut ?? 0, received: me.received ?? null } : null,
      execution: kinds.has(op.operation) ? kinds.def(op.operation).execution : 'ask',
      // Its in-process quality check (owner 2026-11-21): needed or not, its state, whether what it gave waits for it; and
      // the step before it's, when that one holds what this one would take
      check: (() => {
        const mine = isStep ? me as (typeof steps)[number] : null;
        const from = source as (typeof steps)[number] | null;
        return {
          required: !!mine?.checkRequired, state: mine?.check ?? 'none', holds: !!mine?.held,
          // QC by quantity (owner 2026-12-13): what it made, accepted, rejected, still to inspect, rejected waiting for a note
          by: mine?.checkBy ?? null, made: mine?.made ?? 0, accepted: mine?.inspected.accepted ?? 0, rejected: mine?.inspected.rejected ?? 0,
          toInspect: mine?.toInspect ?? 0, rejectedWaiting: mine?.rejectedWaiting ?? 0, reworkWaiting: mine?.reworkWaiting ?? 0, onHold: mine?.onHold ?? 0,
          source: from && from.nextSees !== 'none' ? { label: kinds.label(from.operation), state: from.nextSees, holds: !!from.held } : null,
        };
      })(),
      // F11: a step of the plan, a corrective card (the one it corrects) or a rework of rejected finished goods (and what of it came in again)
      kind: op.kind, corrects: corrects ? { id: op.correctsId, number: corrects.label } : null, reworksWaste: op.reworksWaste, reworkOf: op.reworkOf, note: op.note,
      // ERPNext Job Card › For Operation: what a corrective card reworks (the step's process or one of its sub operations)
      forOperation: op.forOperation ? { code: op.forOperation, label: kinds.has(op.forOperation) ? kinds.label(op.forOperation) : op.forOperation } : null,
      // F12: booked on its machine from-to
      plannedStart: op.plannedStart, plannedEnd: op.plannedEnd, bookingNote: op.plannedStart ? null : op.bookingNote ?? null,
      // ERPNext's Job Card › Scheduled Time: one row per working slot its booking takes, and the minutes it expects
      scheduledTimeLogs: ((await this.planning.slotsOfCards(ctx, [id])).get(id) ?? []).map((x) => ({ fromTime: x.fromTime, toTime: x.toTime, timeInMins: x.timeInMins })),
      timeRequired: Math.round(Number(op.setupMinutes ?? 0) + Number(op.runMinutes ?? 0)),
      // Its time (ERPNext: the Job Card's total time, actual start and end, the timer): its entries' minutes; its first run
      // or entry; its completion; its runs on the machine not entered yet (a running one up to now)
      time: await this.timeOf(ctx, id, op.status),
      reworkReceived: op.kind === 'rework' ? Number((await ctx.tx.execute<{ q: string }>(sql`
        select coalesce(sum(l.quantity), 0) as q from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id where r.rework_card_id = ${id} and d.status <> 'cancelled'`)).rows[0].q) : 0,
      // ERPNext Job Card › Sub Operations: each one's status (Pending, Complete once it has an entry), Completed Time and
      // Completed Qty from its entries
      subOperations: await (async () => {
        const subs = await this.subOperationsOf(ctx, id);
        if (!subs.length) return [];
        const done = await this.subDoneOf(ctx, id);
        return subs.map((s) => {
          const d = done.get(s.subOperation);
          return { lineNo: s.lineNo, subOperation: s.subOperation, label: s.label, timeInMins: s.timeInMins, status: d?.entries ? 'Complete' : 'Pending', completedTime: q3(d?.minutes ?? 0), completedQty: q3(d?.qty ?? 0) };
        });
      })(),
      rows: await Promise.all(rows.map(async ({ r, shiftName, machineName, operatorName, by }) => ({
        subOperation: r.subOperation, subOperationLabel: r.subOperation ? (kinds.has(r.subOperation) ? kinds.label(r.subOperation) : r.subOperation) : null,
        completedQty: r.completedQty === null ? null : Number(r.completedQty),
        rowNo: r.rowNo, entryDate: r.entryDate, shiftName, machineName, operatorName, makeReadyMinutes: num(r.makeReadyMinutes), runningMinutes: num(r.runningMinutes),
        good: Number(r.good), waste: Number(r.waste), final: r.final, notAccounted: Number(r.notAccounted), notAccountedReason: await reasonName(r.notAccountedReasonId),
        overWasteReason: await reasonName(r.overWasteReasonId), note: r.note, by, at: r.createdAt, fromTime: r.fromTime ?? null, toTime: r.toTime ?? null,
        reversed: r.reversedAt ? { at: r.reversedAt, reason: r.reverseReason, by: await userName(r.reversedBy) } : null,
        // A correction (owner 2026-12-13): the entry it corrects, and the entry that corrected it
        correctsRowNo: r.correctsRowId ? rows.find((x) => x.r.id === r.correctsRowId)?.r.rowNo ?? null : null,
        correctedByRowNo: rows.find((x) => x.r.correctsRowId === r.id)?.r.rowNo ?? null,
        waste_lines: waste.filter((w) => w.w.rowId === r.id).map((w) => ({ phase: w.w.phase, reason: w.reason, quantity: Number(w.w.quantity) })),
        materials: used.filter((m) => m.m.rowId === r.id).map((m) => ({ itemName: m.itemName, batch: m.m.batch, quantity: Number(m.m.quantity), uom: m.uom })),
      }))),
      jobPieces: card.rows.reduce((t, r) => t + r.productionQty, 0),
      // Owner 2026-11-19: a step not started yet starts on its own needs; what it waits for (none: ready)
      readiness: op.kind === 'step' && op.status === 'open' && await this.readiness.eachOperation(ctx, { companyId: op.companyId, plantId: op.plantId })
        ? (await this.readiness.forCards(ctx, op.cardId)).get(id) ?? null : null,
      plannedOperatorId: op.plannedOperatorId,
      // Owner 2026-12-03: where it runs (in_house / outward), asked once when it is opened Ready (askRunAt): a step of
      // the plan not outside, not answered, with no entry and no run yet, of a job in process, with something to take
      runAt: op.runAt ?? null,
      askRunAt: isStep && !op.outside && !op.runAt && !['completed', 'cancelled'].includes(op.status) && job.status === 'in_process' && rows.length === 0
        && (isStep ? availableTo(steps, me, paper) : 0) > 0
        && !(await ctx.tx.execute(sql`select 1 from operation_card_timers where opc_id = ${id} limit 1`)).rows.length,
      supplierId: op.supplierId ?? null,
      supplierName: op.supplierId ? (await ctx.tx.execute<{ name: string }>(sql`select name from suppliers where id = ${op.supplierId}`)).rows[0]?.name ?? null : null,
      // What happened on its machine (owner 2026-12-03)
      machineEvents: await this.machineEvents(ctx, id),
      // Its machine down now (owner 2026-12-03: a breakdown is its Downtime Entry): the entry running on it
      machineDown: op.machineId && !op.outside ? (await ctx.tx.execute<{ id: string; number: string; from_at: Date; reason: string; opc_id: string | null }>(sql`
        select e.id, d.number, e.from_at, r.label as reason, e.opc_id from downtime_entries e join documents d on d.id = e.id join reasons r on r.id = e.reason_id
        where e.machine_id = ${op.machineId} and d.status = 'running' order by e.from_at desc limit 1`)).rows.map((x) => ({ id: x.id, number: x.number, from: x.from_at, reason: x.reason, opcId: x.opc_id }))[0] ?? null : null,
      plannedOperatorName: op.plannedOperatorId ? (await ctx.tx.select({ name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.id, op.plannedOperatorId)).limit(1))[0]?.name ?? null : null,
      // The kept tools it needs (a Spot UV film): chosen here too once its plan is locked (owner 2026-12-04, the stress run)
      toolChoices: await this.toolChoicesOf(ctx, op),
      // Another card running on its machine now (owner 2026-12-04: something urgent may pause it and start this one)
      machineRuns: op.machineId && !op.outside ? (await ctx.tx.execute<{ opc_id: string; number: string; job: string; operation: string }>(sql`
        select t.opc_id, d.number, jd.number as job, o.operation from operation_card_timers t join documents d on d.id = t.opc_id join operation_cards o on o.id = t.opc_id
        join documents jd on jd.id = o.card_id where t.machine_id = ${op.machineId} and t.ended_at is null and t.opc_id <> ${id} limit 1`)).rows
        .map((x) => ({ opcId: x.opc_id, number: x.number, jobNumber: x.job, operation: kinds.label(x.operation) }))[0] ?? null : null,
    };
  }

  /** Each kept tool the card needs (Spot UV's film): the Tool master's active ones of its kind, and the one chosen */
  private async toolChoicesOf(ctx: Ctx, op: { toolSteps: string[] | null; toolIds: string[] | null }) {
    const needs = (op.toolSteps ?? []).filter((t) => isKeptTool(t));
    if (!needs.length) return [];
    const offered = await ctx.tx.select({ id: tools.id, kind: tools.kind, code: tools.code, name: tools.name }).from(tools).where(and(inArray(tools.kind, needs), eq(tools.status, 1))).orderBy(asc(tools.code));
    return needs.map((need) => {
      const options = offered.filter((t) => t.kind === need).map((t) => ({ id: t.id, code: t.code, name: t.name }));
      return { need, label: neededToolLabel(need), options, chosen: options.find((o) => (op.toolIds ?? []).includes(o.id))?.id ?? null };
    });
  }

  /**
   * A kept tool chosen on the card itself (owner 2026-12-04: the plan is locked once the job is in production, so a Spot
   * UV film found missing on the floor was a dead end): while the step is not completed, from the Tool master
   */
  async chooseTool(ctx: Ctx, opcId: string, toolId: string) {
    const op = await this.head(ctx, opcId);
    if (['completed', 'cancelled'].includes(op.status)) throw new DomainError(`${op.number} is ${op.status}: its tools are kept as they were`, 409);
    const [tool] = await ctx.tx.select({ id: tools.id, kind: tools.kind, name: tools.name, status: tools.status }).from(tools).where(eq(tools.id, toolId)).limit(1);
    if (!tool || tool.status !== 1) throw new DomainError('Choose an active tool of the Tool master', 422);
    const [away] = (await ctx.tx.execute<{ number: string; supplier: string | null }>(sql`
      select d.number, s.name as supplier from tools x join documents d on d.id = x.out_order_id left join suppliers s on s.id = x.out_supplier_id where x.id = ${toolId} and x.out_order_id is not null`)).rows;
    if (away) throw new DomainError(`${tool.name} is at ${away.supplier ?? 'a job worker'} on ${away.number}: mark it returned there first`, 409);
    if (!isKeptTool(tool.kind) || !(op.toolSteps ?? []).includes(tool.kind)) throw new DomainError(`${op.number} does not take a ${neededToolLabel(tool.kind).toLowerCase()}`, 422);
    const kept = (op.toolIds ?? []).length ? await ctx.tx.select({ id: tools.id, kind: tools.kind }).from(tools).where(inArray(tools.id, op.toolIds ?? [])) : [];
    const next = [...kept.filter((t) => t.kind !== tool.kind).map((t) => t.id), tool.id];
    await ctx.tx.update(operationCards).set({ toolIds: next }).where(eq(operationCards.id, opcId));
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: opcId, kind: 'tool_chosen', text: `${neededToolLabel(tool.kind)} chosen: ${tool.name}` });
    return this.get(ctx, opcId);
  }

  /** What the entry form offers: the plant's shifts, the machines that run this step, its people, the waste reasons, the floor stock to use */
  /**
   * Why a step can't take its final entry yet because the step before it still has pieces on their way (stillComing),
   * named with their documents; null when nothing is coming. Its rework cards still open count too
   */
  async finalWaits(ctx: Ctx, steps: StepFacts[], me: StepFacts, op: { number: string; outside: boolean; companyId: string; plantId: string }, entering = 0): Promise<string | null> {
    const flow = await this.flowOn(ctx, { companyId: op.companyId, plantId: op.plantId });
    const coming = stillComing(steps, me, { flow, entering });
    const source = sourceOf(steps, me);
    if (!source || !source.final) return null;
    const reworkCards = (await ctx.tx.execute<{ number: string }>(sql`
      select d.number from operation_cards o join documents d on d.id = o.id where o.corrects_id = ${source.id} and o.kind = 'corrective' and d.status not in ('completed', 'cancelled') order by d.number`)).rows.map((r) => r.number);
    if (!coming && !reworkCards.length) return null;
    const [src] = (await ctx.tx.execute<{ number: string; operation: string; unit_in: string; unit_out: string }>(sql`
      select d.number, o.operation, o.unit_in, o.unit_out from operation_cards o join documents d on d.id = o.id where o.id = ${source.id}`)).rows;
    const kinds = await this.opTypes.catalogue(ctx);
    const label = kinds.has(src.operation) ? kinds.label(src.operation) : src.operation;
    const [mine] = (await ctx.tx.execute<{ unit_in: string }>(sql`select unit_in from operation_cards where id = ${me.id}`)).rows;
    const parts = [
      coming?.toInspect ? `${qtyText(coming.toInspect)} ${src.unit_in} waiting for their QC` : '',
      coming?.onHold ? `${qtyText(coming.onHold)} ${src.unit_in} on hold at QC (Decide hold)` : '',
      coming?.rework ? `${qtyText(coming.rework)} ${src.unit_in} put in rework (Start rework)` : '',
      reworkCards.length ? `rework still running on ${reworkCards.join(', ')}` : '',
      coming?.inTransit ? `${qtyText(coming.inTransit)} ${src.unit_out} on their way on a WIP Transfer (receive them)` : '',
      coming?.notSent ? `${qtyText(coming.notSent)} ${op.outside ? mine.unit_in : src.unit_out} accepted and not sent on (${op.outside ? 'a challan to the job worker' : 'a WIP Transfer'})` : '',
    ].filter(Boolean);
    return `${op.number} can't take its final entry yet: ${label} (${src.number}) still has ${parts.join(', ')}. Send them on first, or end them at QC (Decide hold; a Rejection Note's scrap or waste)`;
  }

  async entryForm(ctx: Ctx, id: string) {
    const op = await this.head(ctx, id);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, op.companyId));
    const plantMachines = await ctx.tx.select({ id: machines.id, name: machines.name, operationKinds: machines.operationKinds, status: machines.status }).from(machines)
      .where(eq(machines.plantId, op.plantId)).orderBy(asc(machines.name));
    return {
      today: localToday(company.timeZone),
      // Each with its length in minutes (a timer left running past a shift is entered by hand: owner 2026-12-03)
      shifts: await ctx.tx.select({ id: shifts.id, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt, minutes: sql<number>`(extract(epoch from (${shifts.endsAt} - ${shifts.startsAt})) / 60 + case when ${shifts.endsAt} <= ${shifts.startsAt} then 1440 else 0 end)::float8` })
        .from(shifts).where(and(eq(shifts.plantId, op.plantId), eq(shifts.status, 1))).orderBy(asc(shifts.name)),
      machines: plantMachines.filter((m) => m.id === op.machineId || (m.status === 1 && m.operationKinds.includes(op.operation))).map((m) => ({ id: m.id, name: m.name })),
      // Each with the machines they run (owner 2026-11-26: Start offered every floor person; the card's machine's come first)
      // Authorised operator (owner 2026-12-21): why each may not run this step on its machine (null: may; the setting off: all may)
      people: await (async () => {
        const refused = await this.floorPeopleSvc.refusals(ctx, op.plantId, { machineId: op.machineId, operation: op.operation });
        return (await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name, machineIds: sql<string[]>`coalesce((select array_agg(w.machine_id) from floor_person_work_centres w where w.person_id = ${qualified(floorPeople.id)}), '{}')` })
          .from(floorPeople).where(and(eq(floorPeople.plantId, op.plantId), eq(floorPeople.status, 1))).orderBy(asc(floorPeople.name)))
          .map((p) => ({ ...p, refused: refused.get(p.id) ?? null }));
      })(),
      wasteReasons: await ctx.tx.select({ id: reasons.id, label: reasons.label }).from(reasons).where(and(eq(reasons.kind, 'waste'), eq(reasons.status, 1))).orderBy(asc(reasons.label)),
      // Why the waste is above the allowance (owner 2026-12-04): the master's list by code, its starting list for a company with none yet
      wasteWhys: await this.wasteWhysOf(ctx),
      floorStock: await this.withShares(ctx, op, await this.floorLinesOf(ctx, op.cardId, op.plantId, op.kind === 'step' ? op.operation : null)),
      // A final entry says how much of its own floor materials it used (FINAL_ENTRY_FLOOR_USE)
      floorUseAsked: op.kind === 'step' && !op.outside && (await this.settings.get<boolean>(ctx, FINAL_ENTRY_FLOOR_USE, { companyId: op.companyId, plantId: op.plantId })).value !== false,
      // Why Fully complete is not offered yet: the step before still has pieces on their way (finalWaits); null: it may
      finalWaits: await (async () => {
        if (op.kind !== 'step') return null;
        const steps = await this.stepsOf(ctx, op.submissionId);
        const me = steps.find((x) => x.id === id);
        return me ? this.finalWaits(ctx, steps, me, { number: op.number, outside: !!op.outside, companyId: op.companyId, plantId: op.plantId }) : null;
      })(),
      // Why a first step takes less paper now: sheets of a lot on a Quality Hold (or one that failed its retest) may still
      // be blank in the job's work in process (owner 2026-12-21)
      heldPaper: await (async () => {
        if (op.kind !== 'step') return null;
        const steps = await this.stepsOf(ctx, op.submissionId);
        const me = steps.find((x) => x.id === id);
        if (!me || sourceOf(steps, me)) return null;
        const paper = await this.paperOf(ctx, op.cardId);
        return paper.blockedSheets > 0 ? `${paper.blockedSheets.toLocaleString('en-IN')} sheets of ${paper.blockedWords} may still be blank in the job's work in process: return them (Return Components: they go to blocked stock) and issue other paper` : null;
      })(),
      measured: await (async () => {
        const m = await this.measuredOf(ctx, op.id, company.timeZone);
        // Its time split by date and shift, as Complete will enter it (owner 2026-12-03)
        return m ? { ...m, parts: await this.runPartsOf(ctx, op.id) } : null;
      })(),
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
    return this.floorSupply.requestForJob(ctx, plantId, label, needs.map((n) => ({ itemId: n.itemId, itemName: n.itemName, uom: n.uom, quantity: n.mayTake, mrLineId: n.mrLineId })));
  }

  async askStore(ctx: Ctx, id: string) {
    const op = await this.head(ctx, id);
    const needs = await this.floorNeedsOf(ctx, op.cardId, op.plantId, op.kind === 'step' ? op.operation : null);
    if (!needs.length) throw new DomainError(`${op.number} uses no floor stock still to use`, 409);
    const [job] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, op.cardId)).limit(1);
    const made = await this.floorSupply.requestForJob(ctx, op.plantId, job?.number ?? op.number, needs.map((n) => ({ itemId: n.itemId, itemName: n.itemName, uom: n.uom, quantity: n.mayTake, mrLineId: n.mrLineId })));
    if (!made.length) {
      // Held by jobs before it: the store keeps that for them; this job's rest is bought (the Low stock list)
      const held = needs.filter((n) => n.heldBy.length);
      if (held.length) throw new DomainError(`${held.map((n) => `${n.itemName}: the job may use ${n.mayTake} ${n.uom} now; the rest is kept for ${n.heldBy.length <= 2 ? n.heldBy.join(' and ') : `${n.heldBy.length} other jobs (${n.heldBy.slice(0, 3).join(', ')}…)`}; this job's own is being bought (Low stock list)`).join('. ')}`, 409);
      const figures = await this.floorSupply.floorFigures(ctx, op.plantId, [...new Set(needs.map((n) => n.itemId))]);
      const none = needs.filter((n) => { const f = figures.get(n.itemId); return f && f.onFloor + f.coming < n.stillToUse && f.inStore <= 0; }).map((n) => n.itemName);
      throw new DomainError(none.length ? `The store has none of ${[...new Set(none)].join(', ')}: it is bought first (Low stock)` : 'The floor has what the job still needs, or it is on its way already', 409);
    }
    return { transfers: made.map((t) => ({ id: t.id, number: t.number })), form: await this.entryForm(ctx, id) };
  }

  /** A waste reason given, checked; none given is none (owner 2026-12-02: the entry's waste takes no reason) */
  private async wasteReason(ctx: Ctx, rid: string | null | undefined, what: string) {
    if (!rid) return null;
    const [r] = await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.id, rid), eq(reasons.kind, 'waste'), eq(reasons.status, 1))).limit(1);
    if (!r) throw new DomainError(`${what}: that is not a waste reason`, 422);
    return r.id;
  }

  /** The step's entry for one shift (D5): checked against what the step may take, its waste against its allowance */
  /**
   * Its runs on the machine not entered yet, split by date and shift (owner 2026-12-03: worked out by itself, never
   * typed): each part its date, shift, from-to and minutes. A run still going counts to now
   */
  async runPartsOf(ctx: Ctx, opcId: string) {
    const op = await this.head(ctx, opcId);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, op.companyId));
    const runs = await ctx.tx.select({ from: operationCardTimers.startedAt, to: operationCardTimers.endedAt, operatorId: operationCardTimers.operatorId }).from(operationCardTimers)
      .where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.rowId))).orderBy(asc(operationCardTimers.startedAt));
    const plantShifts = await ctx.tx.select({ id: shifts.id, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts)
      .where(and(eq(shifts.plantId, op.plantId), eq(shifts.status, 1))).orderBy(asc(shifts.startsAt));
    const names = new Map(plantShifts.map((x) => [x.id, x.name]));
    const people = new Map((await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.plantId, op.plantId))).map((p) => [p.id, p.name]));
    const now = new Date();
    return runParts(runs.map((r) => ({ from: r.from, to: r.to ?? now, operatorId: r.operatorId })), plantShifts, company.timeZone)
      .map((p) => ({ ...p, shiftName: p.shiftId ? names.get(p.shiftId) ?? null : null, operatorName: p.operatorId ? people.get(p.operatorId) ?? null : null }));
  }

  /**
   * The job's raw material, as the Operation Card's Raw material tab shows it (owner 2026-12-04: "how much material we
   * gave to the floor for this job, how much is used, what is left goes back to the store; after the job, all of it").
   * Per material: what the job needs (its plan), what was asked extra and why, issued, used at its steps, returned to the
   * store, still with the job (on the floor, not used yet) and over or under its plan. Per step: what it took, made good,
   * wasted (by reason) against its allowance, and when it started and was completed. The extra material asked (each MR
   * with its reason and where it stands), and the leftovers returned. Quantities only (no cost: owner 2026-11-17)
   */
  async rawMaterial(ctx: Ctx, opcId: string) {
    const op = await this.head(ctx, opcId);
    const jobId = op.cardId;
    const job = await this.cards.get(ctx, jobId);
    const { materials } = await this.cards.materials(ctx, jobId);
    const mrs = (await this.mrs.ofJob(ctx, jobId)).filter((m) => m.status !== 'cancelled');
    const extraMrs = mrs.filter((m) => m.mrType === 'supplementary');
    const q = (n: number) => Math.round(n * 1000) / 1000;
    const lane = (await this.lanes(ctx, [jobId])).get(jobId) ?? [];
    // Paper is used by the steps that take from the paper issued (the first, on the whole sheet)
    const firstSteps = lane.filter((l) => !lane.some((x) => x.seq < l.seq && (x.sobId === null || x.sobId === l.sobId)));
    const paperUsed = q(firstSteps.reduce((t, l) => t + Number(l.taken ?? 0), 0));
    const atSteps = new Map((await ctx.tx.execute<{ item_id: string; q: string }>(sql`
      select m.item_id, sum(m.quantity) as q from operation_card_row_materials m join operation_card_rows r on r.id = m.row_id and r.reversed_at is null
      join operation_cards o on o.id = r.card_id where o.card_id = ${jobId} group by m.item_id`)).rows.map((r) => [r.item_id, Number(r.q)]));
    const returns = (await ctx.tx.execute<{ item_id: string; name: string; uom: string; q: string; at: string; place: string | null; number: string | null }>(sql`
      select m.item_id, i.name, i.stock_uom as uom, -sum(m.quantity) as q, min(m.moment) as at, null as place, d.number
      from stock_movements m join storage_locations l on l.id = m.storage_location_id join items i on i.id = m.item_id left join documents d on d.id = m.material_doc_id
      where l.kind = 'wip' and m.special_stock = 'job' and m.special_ref = ${jobId} and m.movement_type = 'return_from_job'
      group by m.item_id, i.name, i.stock_uom, m.material_doc_id, d.number order by min(m.moment)`)).rows;
    const returnedOf = (itemId: string) => q(returns.filter((r) => r.item_id === itemId).reduce((t, r) => t + Number(r.q), 0));
    const extraOf = (itemId: string) => q(extraMrs.flatMap((m) => m.lines).filter((l) => l.itemId === itemId).reduce((t, l) => t + Number(l.quantity), 0));
    const items_ = materials.map((m) => {
      const paper = m.itemId === job.paperItemId || m.insteadOf === job.paperItemId;
      const extra = extraOf(m.itemId);
      const planned = q(Math.max(0, Number(m.calculated ?? m.needed) || 0));
      const used = paper ? paperUsed : q(atSteps.get(m.itemId) ?? 0);
      const returned = returnedOf(m.itemId);
      const issued = q(Number(m.issued) || 0);
      return {
        itemId: m.itemId, itemName: m.itemName, uom: paper ? 'Sheets' : m.uom, kind: paper ? 'paper' : 'other', for: m.for,
        planned, extra, issued, used, returned,
        // On the floor with the job, not used yet (what a return gives back)
        withJob: q(Math.max(0, issued - returned - used)),
        // Still to come from the store (asked, not issued)
        toIssue: q(Math.max(0, planned + extra - issued)),
        overPlan: q(used - planned),
      };
    });
    // Each step: what it took, made, wasted (by reason) against its allowance; when it started and was completed
    const wasteBy = (await ctx.tx.execute<{ card_id: string; reason: string | null; q: string }>(sql`
      select r.card_id, coalesce(rs.label, ow.label) as reason, sum(w.quantity) as q from operation_card_row_waste w join operation_card_rows r on r.id = w.row_id and r.reversed_at is null
      left join reasons rs on rs.id = w.reason_id left join reasons ow on ow.id = r.over_waste_reason_id
      join operation_cards o on o.id = r.card_id where o.card_id = ${jobId} group by r.card_id, coalesce(rs.label, ow.label)`)).rows;
    const times = new Map((await ctx.tx.execute<{ id: string; first_run: string | null; first_row: string | null; done_at: string | null }>(sql`
      select o.id, (select min(t.started_at) from operation_card_timers t where t.opc_id = o.id) as first_run,
        (select min(coalesce(r.from_time, r.created_at)) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null) as first_row,
        (select max(r.created_at) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null and r.final) as done_at
      from operation_cards o where o.card_id = ${jobId}`)).rows.map((r) => [r.id, r]));
    const allowanceOf = new Map((await ctx.tx.select({ id: operationCards.id, allowance: operationCards.allowance }).from(operationCards).where(eq(operationCards.cardId, jobId))).map((r) => [r.id, Number(r.allowance ?? 0)]));
    const steps = lane.map((l) => {
      const t = times.get(l.id);
      const starts = [t?.first_run, t?.first_row].filter(Boolean).map((d) => new Date(d as string).getTime());
      const waste = q(Number(l.waste ?? 0));
      return {
        opcId: l.id, number: l.number, seq: l.seq, label: l.label, unitIn: l.unitIn, status: l.status, state: l.state,
        plannedIn: Number(l.plannedIn ?? 0), allowance: allowanceOf.get(l.id) ?? 0, taken: Number(l.taken ?? 0), good: Number(l.good ?? 0), waste,
        wasteBy: wasteBy.filter((w) => w.card_id === l.id).map((w) => ({ reason: w.reason ?? 'No reason given', quantity: q(Number(w.q)) })),
        startedAt: starts.length ? new Date(Math.min(...starts)) : null, completedAt: l.status === 'completed' && t?.done_at ? new Date(t.done_at) : null,
      };
    });
    const names = new Map(materials.map((m) => [m.itemId, m.itemName]));
    return {
      job: { id: jobId, number: job.number, status: job.status },
      items: items_,
      steps,
      // The extra material asked (owner 2026-12-04: a machine fault, a paper defect …), each MR with its reason and where it stands
      requests: await Promise.all(extraMrs.map(async (m) => {
        const full = await this.mrs.get(ctx, m.id);
        return {
          mrId: m.id, number: m.number, status: m.status, purpose: (full as { purpose?: string | null }).purpose ?? null, createdAt: (full as { createdAt?: Date }).createdAt ?? null,
          lines: m.lines.map((l) => ({ itemName: names.get(l.itemId) ?? '', quantity: Number(l.quantity), issued: Number(l.issuedQty), uom: l.uom })),
        };
      })),
      returns: returns.map((r) => ({ itemName: r.name, uom: r.uom, quantity: q(Number(r.q)), at: r.at ? new Date(r.at) : null, number: r.number })),
      // Once the job is done (owner 2026-12-04: what is left goes back to the store after the job); in process it is still needed
      mayReturn: ['completed', 'closed'].includes(job.status) && items_.some((i) => i.withJob > 0),
      mayAsk: ['open', 'not_started', 'in_process'].includes(job.status),
      // Why more is asked: the waste reasons of the master (Machine fault, Paper defect …)
      whys: (await this.wasteWhysOf(ctx)).map((r) => r.label),
    };
  }

  /** The waste reasons offered (Master › Reasons › waste; a company with none yet: the starting list, brought in on save) */
  private async wasteWhysOf(ctx: Ctx) {
    const own = (await activeReasonsOf(ctx, 'waste')).map((r) => ({ code: r.code, label: r.label }));
    return own.length ? own : startingReasonsOf('waste').map((r) => ({ code: r.code.toLowerCase(), label: r.label }));
  }

  /**
   * How much more to ask (owner 2026-12-13, the workflow PDF's "a machine fault destroys 1,000 sheets"): for the job's
   * paper at its first step, the good still to make (its planned good less what it made), the setup sheets the restart
   * needs, less what it may still take on the floor (unused, not blocked); then what the store has free for it and what
   * is still uncovered (to buy). Another material or a later step: only the free stock (how much more is typed)
   */
  async askMaterialForm(ctx: Ctx, opcId: string, input: { itemId?: string | null; setup?: unknown }) {
    const op = await this.head(ctx, opcId);
    const job = await this.cards.get(ctx, op.cardId);
    const { materials } = await this.cards.materials(ctx, op.cardId);
    const m = materials.find((x) => x.itemId === input.itemId) ?? materials.find((x) => x.itemId === job.paperItemId) ?? materials[0];
    if (!m) return { itemId: null, suggested: null, free: 0, uncovered: null, words: null };
    const setup = Math.max(0, Number(input.setup ?? 0) || 0);
    const free = q3(Math.max(0, Number((m as { free?: number }).free ?? 0)));
    const isPaper = m.itemId === job.paperItemId || m.insteadOf === job.paperItemId;
    const steps = op.kind === 'step' ? await this.stepsOf(ctx, op.submissionId) : [];
    const me = steps.find((x) => x.id === opcId);
    if (!isPaper || !me || sourceOf(steps, me)) return { itemId: m.itemId, suggested: null, free, uncovered: null, words: null };
    const paper = await this.paperOf(ctx, op.cardId);
    const target = q3(Math.max(0, me.plannedIn - me.allowance));
    const stillGood = q3(Math.max(0, target - me.good));
    const onFloor = availableTo(steps, me, paper);
    const perUnit = paper.paperSheets > 0 && me.plannedIn > 0 ? paper.paperSheets / me.plannedIn : 1;
    const suggested = Math.ceil(q3(Math.max(0, stillGood + setup - onFloor) * perUnit));
    const unit = op.unitIn;
    return {
      itemId: m.itemId, suggested, free, uncovered: Math.max(0, q3(suggested - free)), target, good: me.good, stillGood, setup, onFloor,
      words: `${qtyText(stillGood)} ${unit} good still to make (of ${qtyText(target)}, ${qtyText(me.good)} made)${setup ? ` + ${qtyText(setup)} setup` : ''} − ${qtyText(onFloor)} still on the floor = ${qtyText(suggested)} Sheets more`,
    };
  }

  /**
   * More material for the job from this card (owner 2026-12-04: a machine fault spoils 1,000 sheets, a defect in the
   * paper): a supplementary MR, as a draft (nothing automatic: it is submitted from its page and goes to Review and the
   * store as any MR). Wastage: outside the job's paper limit on purpose. Its reason says this card and why
   */
  async askMaterial(ctx: Ctx, actor: Principal | undefined, opcId: string, input: { itemId?: string; quantity?: unknown; why?: string | null }) {
    const op = await this.head(ctx, opcId);
    if (['completed', 'cancelled'].includes(op.status)) throw new DomainError(`${op.number} is ${op.status}: ask more material on a step still going on`, 409);
    const why = String(input.why ?? '').trim();
    if (why.length < 3) throw new DomainError('Say why more is needed (for example: machine fault, paper defect)', 422);
    const quantity = Number(input.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new DomainError('How much more? Give a quantity above 0', 422);
    const job = await this.cards.get(ctx, op.cardId);
    const { materials } = await this.cards.materials(ctx, op.cardId);
    const m = materials.find((x) => x.itemId === input.itemId);
    if (!m) throw new DomainError('Choose one of the job\'s materials', 422);
    const paper = m.itemId === job.paperItemId || m.insteadOf === job.paperItemId;
    const main = (await this.mrs.ofJob(ctx, op.cardId)).find((x) => x.mrType === 'job' && x.status !== 'cancelled');
    const departmentId = main ? (await this.mrs.get(ctx, main.id)).departmentId ?? null : null;
    const kinds = await this.opTypes.catalogue(ctx);
    const mr = await this.mrs.create(ctx, {
      mrType: 'supplementary', purposeCategory: 'wastage', plantId: job.plantId, jobDocId: op.cardId, urgency: 'high',
      purpose: `Extra for ${op.number} (${kinds.label(op.operation)}): ${why}`, departmentId,
      lines: [{ itemId: m.itemId, quantity: Math.round(quantity * 1000) / 1000, uom: paper ? 'Sheets' : m.uom }],
    } as never, actor, { departmentId });
    await this.docs.link(ctx, { fromId: opcId, toId: mr.id, relation: 'asked_material' });
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: opcId, kind: 'material_asked', reason: why, text: `asked ${Math.round(quantity * 1000) / 1000} ${paper ? 'Sheets' : m.uom} more ${m.itemName} on ${mr.number} (a draft: submit it from its page)` });
    return { mr: { id: mr.id, number: mr.number, status: mr.status }, ...(await this.rawMaterial(ctx, opcId)) };
  }

  /**
   * What happened on its machine, in order (owner 2026-12-03: the machine events beside its shift-wise time): started,
   * the shift or the date changing while it ran, handed over to another operator, paused and resumed, its machine down
   * and running again, completed. From its runs, its plant's shifts and its machine's downtime
   */
  async machineEvents(ctx: Ctx, opcId: string) {
    const op = await this.head(ctx, opcId);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, op.companyId));
    const runs = await ctx.tx.select({ from: operationCardTimers.startedAt, to: operationCardTimers.endedAt, operatorId: operationCardTimers.operatorId, rowId: operationCardTimers.rowId,
      machineId: operationCardTimers.machineId, startedBy: operationCardTimers.startedBy, endedBy: operationCardTimers.endedBy, endedHow: operationCardTimers.endedHow }).from(operationCardTimers)
      .where(eq(operationCardTimers.opcId, opcId)).orderBy(asc(operationCardTimers.startedAt));
    // Its entries (owner 2026-12-04: the card's whole timeline): each Complete (partly or fully, what it gave), those at the desk
    const rows = (await ctx.tx.execute<{ id: string; created_at: string; good: string; waste: string; final: boolean; running_minutes: string | null }>(sql`
      select id, created_at, good, (waste + not_accounted) as waste, final, running_minutes from operation_card_rows where card_id = ${opcId} and reversed_at is null order by created_at, row_no`)).rows
      .map((r) => ({ ...r, at: new Date(r.created_at) }));
    // The material asked for it (Ask more material)
    const asked = (await ctx.tx.execute<{ at: string; number: string; purpose: string | null; by: string | null }>(sql`
      select d.created_at as at, d.number, m.purpose, d.created_by as by from document_links k join documents d on d.id = k.to_id join material_requisitions m on m.id = d.id
      where k.from_id = ${opcId} and k.relation = 'asked_material' order by d.created_at`)).rows;
    if (!runs.length && !rows.length && !asked.length) return [];
    const plantShifts = await ctx.tx.select({ id: shifts.id, name: shifts.name, startsAt: shifts.startsAt, endsAt: shifts.endsAt }).from(shifts)
      .where(and(eq(shifts.plantId, op.plantId), eq(shifts.status, 1)));
    const shiftName = new Map(plantShifts.map((x) => [x.id, x.name]));
    const people = new Map((await ctx.tx.select({ id: floorPeople.id, name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.plantId, op.plantId))).map((p) => [p.id, p.name]));
    const who = (id: string | null) => (id ? people.get(id) ?? 'an operator' : 'no operator chosen');
    const fmt = (n: number) => (Math.round(n * 1000) / 1000).toLocaleString('en-IN');
    const now = new Date();
    // Each line with all it can say (owner 2026-12-04): its shift, workstation, operator, the minutes it ran, who pressed it
    const machineIds = [...new Set(runs.map((r) => r.machineId))];
    const machineName = new Map(machineIds.length ? (await ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(inArray(machines.id, machineIds))).map((m) => [m.id, m.name]) : []);
    const userIds = [...new Set([...runs.flatMap((r) => [r.startedBy, r.endedBy]), ...asked.map((m) => m.by)].filter(Boolean) as string[])];
    const userName = new Map(userIds.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.name]) : []);
    const shiftAt = (t: Date) => { const [p] = runParts([{ from: t, to: new Date(t.getTime() + 60_000) }], plantShifts, company.timeZone); return p?.shiftId ? shiftName.get(p.shiftId) ?? null : null; };
    type Event = { at: Date; kind: string; text: string; shiftName?: string | null; machineName?: string | null; operatorName?: string | null; minutes?: number | null; by?: string | null };
    const events: Event[] = [];
    const of = (r: (typeof runs)[number]) => ({ machineName: machineName.get(r.machineId) ?? null, operatorName: r.operatorId ? people.get(r.operatorId) ?? null : null });
    runs.forEach((r, i) => {
      const prev = runs[i - 1];
      const handover = prev && prev.to && Math.abs(prev.to.getTime() - r.from.getTime()) < 1000;
      const head = { ...of(r), shiftName: shiftAt(r.from), by: r.startedBy ? userName.get(r.startedBy) ?? null : null };
      if (i === 0) events.push({ at: r.from, kind: 'started', text: 'Started', ...head });
      else if (handover) events.push({ at: r.from, kind: 'handover', text: `Handed over from ${who(prev.operatorId)}`, ...head });
      else events.push({ at: r.from, kind: 'resumed', text: 'Resumed', ...head });
      // The shift or the date changing while it ran
      const parts = runParts([{ from: r.from, to: r.to ?? now }], plantShifts, company.timeZone);
      for (const p of parts.slice(1)) {
        const before = parts[parts.indexOf(p) - 1];
        events.push({ at: p.from, kind: 'shift', text: before.shiftId === p.shiftId ? `New date (${p.date}): it goes on` : `Shift change: ${p.shiftId ? `${shiftName.get(p.shiftId)} shift` : 'between shifts'}, it goes on` });
      }
      const next = runs[i + 1];
      if (r.to && !(next && Math.abs(r.to.getTime() - next.from.getTime()) < 1000)) {
        // Ended by Complete (its entries made with it) or by Pause
        const entry = r.rowId ? rows.find((x) => x.id === r.rowId) : null;
        if (entry) {
          const same = rows.filter((x) => Math.abs(x.at.getTime() - entry.at.getTime()) < 2000);
          const good = same.reduce((t, x) => t + Number(x.good), 0);
          const waste = same.reduce((t, x) => t + Number(x.waste), 0);
          events.push({ at: r.to, kind: entry.final ? 'completed' : 'partly', text: `${entry.final ? 'Completed fully' : 'Completed partly'}: ${fmt(good)} good, ${fmt(waste)} waste` });
        } else {
          const how = r.endedHow === 'urgent' ? 'Paused for an urgent card' : r.endedHow === 'downtime' ? 'Stopped: the machine went down' : 'Paused';
          // The minutes it ran since it was started or resumed
          let from = r.from;
          for (let k = i - 1; k >= 0 && runs[k].to && Math.abs((runs[k].to as Date).getTime() - from.getTime()) < 1000; k -= 1) from = runs[k].from;
          events.push({ at: r.to, kind: 'paused', text: how, ...of(r), shiftName: shiftAt(new Date(r.to.getTime() - 1000)), minutes: Math.round((r.to.getTime() - from.getTime()) / 600) / 100, by: r.endedBy ? userName.get(r.endedBy) ?? null : null });
        }
      }
    });
    // Entries made at the desk (no run of its own on the machine)
    const fromRuns = new Set(runs.map((r) => r.rowId).filter(Boolean));
    const consoleAt = rows.filter((x) => fromRuns.has(x.id)).map((x) => x.at.getTime());
    for (const x of rows.filter((x) => !fromRuns.has(x.id) && !consoleAt.some((t) => Math.abs(t - x.at.getTime()) < 2000))) {
      events.push({ at: x.at, kind: x.final ? 'completed' : 'entry', text: `${x.final ? 'Completed fully' : 'Entered'} at the desk: ${fmt(Number(x.good))} good, ${fmt(Number(x.waste))} waste` });
    }
    for (const m of asked) events.push({ at: new Date(m.at), kind: 'material', text: `More material asked on ${m.number}${m.purpose ? `: ${m.purpose.replace(/^Extra for [^:]+: /, '')}` : ''}`, by: m.by ? userName.get(m.by) ?? null : null });
    if (!runs.length) return events.sort((a, b) => a.at.getTime() - b.at.getTime());
    // Its machine down while it ran
    const first = runs[0].from;
    const last = runs.at(-1)?.to ?? now;
    if (op.machineId) {
      const downs = (await ctx.tx.execute<{ from_at: Date; to_at: Date | null; reason: string; number: string }>(sql`
        select e.from_at, e.to_at, r.label as reason, d.number from downtime_entries e join documents d on d.id = e.id join reasons r on r.id = e.reason_id
        where e.machine_id = ${op.machineId} and d.status <> 'cancelled' and e.from_at < ${last.toISOString()}::timestamptz and coalesce(e.to_at, now()) > ${first.toISOString()}::timestamptz`)).rows;
      // Read as SQL text: made dates again
      for (const d of downs) {
        const m = machineName.get(op.machineId) ?? null;
        events.push({ at: new Date(d.from_at), kind: 'down', text: `Machine down: ${d.reason} (${d.number})`, machineName: m, shiftName: shiftAt(new Date(d.from_at)) });
        if (d.to_at) events.push({ at: new Date(d.to_at), kind: 'up', text: `Machine running again (${d.number})`, machineName: m, shiftName: shiftAt(new Date(d.to_at)) });
      }
    }
    return events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  }

  async addEntry(ctx: Ctx, id: string, input: EntryInput, opts: { settle?: boolean; fromConsole?: boolean; wholeOperation?: boolean; timeOnly?: boolean; measured?: boolean; once?: boolean } = {}) {
    const kinds = await this.opTypes.catalogue(ctx);
    const op = await this.head(ctx, id);
    const job = await this.cards.locked(ctx, op.cardId);
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    // Sent twice from a screen (a double click, a retry: `once`): the same entry by the same person moments ago is not
    // saved again (owner 2026-12-12). Its own request's parts share its start time and are left out
    if (opts.once && !opts.timeOnly) {
      const wasteGiven = Math.round((input.waste ?? []).reduce((t, w) => t + Number(w?.quantity ?? 0), 0) * 1000) / 1000;
      const [twin] = (await ctx.tx.execute<{ row_no: number }>(sql`
        select row_no from operation_card_rows where card_id = ${id} and reversed_at is null and created_by is not distinct from ${ctx.userId}
          and created_at > now() - interval '20 seconds' and created_at <> now() and final = ${!!input.final}
          and coalesce(completed_qty, good) = ${Number(input.good ?? 0)} and waste = ${wasteGiven} order by row_no desc limit 1`)).rows;
      if (twin) throw new DomainError(`${op.number}: this entry was saved a moment ago (entry ${twin.row_no}); it is not saved twice`, 409);
    }
    // A card on its machine (running, or paused with runs not entered) is entered by the console's Complete, not at the desk
    if (!opts.fromConsole) {
      const [run] = (await ctx.tx.execute<{ running: boolean }>(sql`
        select bool_or(ended_at is null) as running from operation_card_timers where opc_id = ${id} and row_id is null having count(*) > 0`)).rows;
      if (run) throw new DomainError(`${op.number} is ${run.running ? 'running' : 'paused'} on its machine: ${run.running ? 'pause or complete' : 'resume or complete'} it there (Complete enters what it gave)`, 409);
    }
    const [submission] = await ctx.tx.select({ withdrawnAt: jobCardSubmissions.withdrawnAt, submittedAt: jobCardSubmissions.submittedAt }).from(jobCardSubmissions).where(eq(jobCardSubmissions.id, op.submissionId)).limit(1);
    // ERPNext's Job Card words first, ours after
    if (op.status === 'cancelled' || submission?.withdrawnAt) throw new DomainError(`Cancelled Job Card cannot be processed: ${op.number} is cancelled (its job went back to open)`, 409);
    if (op.status === 'completed') throw new DomainError(`${op.number} is completed: it has its final entry (reverse it to enter more)`, 409);
    if (job.status === 'not_started') throw new DomainError(`${job.number} is not started: send its material first (Start, on its Production Job page)`, 409);
    if (job.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${job.number}: open it again first`, 409);
    if (job.status === 'closed') throw new DomainError(`You can't make any changes to Job Card since Work Order ${job.number} is closed`, 409);
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${words(job.status)}: its steps are entered while it is in process`, 409);
    // A job worker's own entries (an inward's QC, its Short, its Complete: opts.wholeOperation) are never asked to start:
    // the work is already out at the job worker, so its tools and material were settled when it was sent (2026-12-15:
    // a receipt was refused because the foil block still read "being made")
    if (!opts.wholeOperation) await this.assertCanStart(ctx, op);
    // An outside step's Complete (owner 2026-12-04): only once everything sent is back, checked and decided; the job
    // work's own entries (an inward's QC) go on
    if (input.final && op.outside && op.kind === 'step' && !opts.wholeOperation) {
      const open = await this.outsideBlockers(ctx, id, op.unitIn);
      if (open.length) throw new DomainError(`${op.number} can't be completed yet: ${open.map((b) => b.text).join('; ')}`, 409);
    }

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
    // ERPNext's Time Log (0237): From Time and To Time, checked against the workstation's and the operator's other time
    // measured: the times are what the machine's timer measured, not typed (owner 2026-12-04: a Complete is never refused
    // for time the operator can't change): the overlap and shift checks are for time typed at the desk
    const log = await this.timeLogOf(ctx, { id, number: op.number, machineId: machineId ?? null, operatorId: input.operatorId || null, tz: company.timeZone }, input.fromTime, input.toTime, !opts.measured);
    const running = minutes(input.runningMinutes ?? (log ? Math.round((log.to.getTime() - log.from.getTime()) / 60000) - (makeReady ?? 0) : null), 'Running time');
    const good = Number(input.good ?? 0);
    if (!Number.isFinite(good) || good < 0) throw new DomainError('Good is 0 or more', 422);
    // Good is counted in what the step takes (its unit in), as its waste; what it gives is good × its conversion
    const units = await unitsOf(ctx);
    units.assertQuantity(good, op.unitIn, 'Good');
    // First-piece QC (owner 2026-12-20, plan.txt rule 6): a step of a ticked process makes no good output until QC passed
    // a first piece of it; make-ready waste may be entered before (an entry with no good). A job worker's own entries and
    // corrective cards are not asked
    if (good > 0 && !opts.wholeOperation) {
      const fp = await this.firstPieceOf(ctx, op, kinds);
      if (fp.required && fp.status !== 'passed') throw new DomainError(`${op.number}: ${fp.blocked}`, 409);
    }
    const wasteLines = [];
    for (const [i, w] of (input.waste ?? []).entries()) {
      // A blank or 0 line is left out; a word or a negative is refused, never skipped
      if (w?.quantity === undefined || w?.quantity === null || (w.quantity as unknown) === '' || Number(w.quantity) === 0) continue;
      const quantity = Number(w.quantity);
      if (!Number.isFinite(quantity) || quantity < 0) throw new DomainError(`Waste line ${i + 1}: the quantity is a number more than 0`, 422);
      units.assertQuantity(quantity, op.unitIn, `Waste line ${i + 1}`);
      const phase = w?.phase === 'make_ready' ? 'make_ready' : 'running';
      wasteLines.push({ phase, reasonId: await this.wasteReason(ctx, w?.reasonId, `Waste line ${i + 1}`), quantity });
    }
    const waste = q3(wasteLines.reduce((t, w) => t + w.quantity, 0));
    const final = !!input.final;
    // A part of a run on another date or shift (timeOnly: the console's Complete) carries only its time
    if (good + waste <= 0 && !final && !opts.timeOnly) throw new DomainError('Enter what the step gave good, or its waste', 422);

    const steps = await this.stepsOf(ctx, op.submissionId);
    const isStep = op.kind === 'step';
    const me = isStep ? steps.find((s) => s.id === id) as StepFacts : await this.extraOf(ctx, id);
    const available = isStep ? availableTo(steps, me, await this.paperOf(ctx, op.cardId)) : extraAvailable(me);
    // ERPNext Job Card › Sub Operations (0239): an entry names its sub operation; a later one completes no more than the
    // one before it did, so the last one's completed quantity is the card's good (ERPNext: the least of them)
    const sub = await this.subEntryOf(ctx, { id, number: op.number, unitIn: op.unitIn, cardGood: me.good, available }, input.subOperation, good, waste, final, !!opts.wholeOperation);
    const cardGood = sub ? sub.cardGood : good;
    const early = final && isStep ? finalTooEarly(steps, me) : null;
    if (early) {
      const label = kinds.label((steps.find((s) => s.id === early.id) as unknown as { operation: OperationKind }).operation);
      throw new DomainError(`${op.number} can't take its final entry yet: the step before it (${label}) is still open, so more is to come. Enter what this step did without Final, or finish the step before it first`, 409);
    }
    // Nothing left behind (plan.txt walk 2026-12-20): not final while the step before still has pieces on their way
    const waits = final && isStep ? await this.finalWaits(ctx, steps, me, { number: op.number, outside: !!op.outside, companyId: op.companyId, plantId: op.plantId }, q3(good + waste)) : null;
    if (waits) throw new DomainError(waits, 409);
    // A step's final entry says how much of its own floor materials it used, 0 when none (owner 2026-12-13); a job
    // worker's inward (wholeOperation) and an outside step use none of the floor's
    if (final && isStep && !op.outside && !opts.wholeOperation && form.floorUseAsked) {
      const said = new Set((input.materials ?? []).filter((m) => m && m.quantity !== undefined && m.quantity !== null && (m.quantity as unknown) !== '').map((m) => m.mrLineId));
      const unsaid = form.floorStock.filter((l) => l.own && l.stillToUse > 0 && !said.has(l.mrLineId));
      if (unsaid.length) {
        throw new DomainError(`${op.number}'s final entry: say how much of ${unsaid.map((l) => `${l.itemName} (${l.share ?? l.stillToUse} ${l.uom} is this step's share of what is still to use)`).join(', ')} this step used, 0 if none`, 422);
      }
    }
    if (good + waste <= 0 && (input.materials ?? []).some((m) => Number(m?.quantity) > 0)) {
      throw new DomainError(`${op.number}: floor stock is used only on an entry that made something (good or waste)`, 422);
    }
    if (q3(cardGood + waste - available) > 0) {
      const source = isStep ? sourceOf(steps, me) : null;
      const held = isStep && source?.held ? checkWords((source as (typeof steps)[number]).check, (await this.opTypes.catalogue(ctx)).label((source as (typeof steps)[number]).operation)) : null;
      if (held) throw new DomainError(`${op.number} can't take more now: ${held.replace(/^W/, 'w')} (what it gave goes on once its check is accepted)`, 422);
      const paper = !isStep || source ? null : await this.paperOf(ctx, op.cardId);
      const from = !isStep ? `its ${Number(op.plannedIn)} ${op.unitIn} to rework` : source ? 'what the step before it gave'
        : paper && paper.blockedSheets > 0 ? `the paper issued to the job less ${paper.blockedSheets} sheets of ${paper.blockedWords} that may still be blank (return them: Return Components)` : 'the paper issued to the job';
      throw new DomainError(`${op.number} can take at most ${available} ${op.unitIn} now: ${from}, less what it took (${q3(cardGood + waste)} entered)`, 422);
    }
    // What a final entry leaves of what it could take is lost at the step (not accounted), except at a first step: the
    // paper it did not take is still blank, in the job's work in process, and goes back to the store (owner 2026-12-12)
    const firstStep = isStep && !sourceOf(steps, me);
    const notAccounted = final && !firstStep ? q3(available - cardGood - waste) : 0;
    const notAccountedReasonId = notAccounted > 0 ? await this.wasteReason(ctx, input.notAccountedReasonId, `${notAccounted} ${op.unitIn} not accounted for on the final entry`) : null;
    // Waste above the allowance (all the step's entries together): asks a reason (D6 warn), or is refused (block)
    const overBy = q3(me.waste + me.notAccounted + waste + notAccounted - Number(op.allowance));
    let overWasteReasonId: string | null = null;
    if (overBy > 0 && waste + notAccounted > 0) {
      const rule = (await this.settings.get<string>(ctx, WASTE_OVER_ALLOWANCE, { companyId: op.companyId, plantId: op.plantId })).value;
      if (rule === 'block') throw new DomainError(`${op.number}'s waste would be ${overBy} ${op.unitIn} above its allowance of ${Number(op.allowance)}: the plant does not allow it`, 422);
      const byCode = !input.overWasteReasonId && input.overWasteReasonCode ? await reasonIdOf(ctx, 'waste', input.overWasteReasonCode) : null;
      overWasteReasonId = await this.wasteReason(ctx, input.overWasteReasonId ?? byCode, `The waste is ${overBy} ${op.unitIn} above the allowance of ${Number(op.allowance)}: why`);
    }

    // ERPNext's Manufacturing Settings › Enforce Time Logs (a Job Card is submitted only with its time logs): here a card
    // is completed by its final entry only once it has time, its entries' minutes or a run on its machine
    if (final && (await this.settings.get<boolean>(ctx, ENFORCE_TIME_LOGS, { companyId: op.companyId, plantId: op.plantId })).value === true) {
      const [had] = (await ctx.tx.execute<{ minutes: string; runs: number }>(sql`
        select (select coalesce(sum(coalesce(make_ready_minutes, 0) + coalesce(running_minutes, 0)), 0) from operation_card_rows where card_id = ${id} and reversed_at is null) as minutes,
          (select count(*)::int from operation_card_timers where opc_id = ${id}) as runs`)).rows;
      if (Number(had.minutes) + (makeReady ?? 0) + (running ?? 0) <= 0 && Number(had.runs) === 0) {
        throw new DomainError(`${op.number} can't be completed without its time logs: enter the make-ready or running minutes (Manufacturing Settings › Enforce Time Logs)`, 422);
      }
    }

    // No one and no machine booked for more time than the shift (the day) has, across all their entries
    const booked = (makeReady ?? 0) + (running ?? 0);
    if (booked > 0 && !opts.measured && (input.operatorId || machineId) && (await this.settings.get<string>(ctx, DESK_TIME_CHECK, { companyId: op.companyId, plantId: op.plantId })).value !== 'off') {
      const [shift] = input.shiftId ? (await ctx.tx.execute<{ name: string; minutes: number }>(sql`
        select name, (extract(epoch from (ends_at - starts_at)) / 60 + case when ends_at <= starts_at then 1440 else 0 end)::float8 as minutes from shifts where id = ${input.shiftId}`)).rows : [];
      const room = shift ? Number(shift.minutes) : 24 * 60;
      const within = shift ? sql`and r.shift_id = ${input.shiftId}` : sql``;
      const already = async (column: 'operator_id' | 'machine_id', who: string) => Number((await ctx.tx.execute<{ m: string }>(sql`
        select coalesce(sum(coalesce(r.make_ready_minutes, 0) + coalesce(r.running_minutes, 0)), 0) as m from operation_card_rows r
        where r.${sql.raw(column)} = ${who} and r.entry_date = ${entryDate} and r.reversed_at is null ${within}`)).rows[0].m);
      const when = `${entryDate}${shift ? `, ${shift.name} shift` : ''}`;
      // Said in words (owner 2026-12-03): who, how much, and what to do (a timer left running is the usual cause)
      const over = (who: string, had: number) => new DomainError(`${who} would have ${Math.round(had + booked)} minutes on ${when}: more than the ${Math.round(room)} the ${shift ? 'shift' : 'day'} has`
        + `${had > 0 ? ` (${Math.round(had)} entered already, ${Math.round(booked)} in this entry)` : ` (${Math.round(booked)} in this entry)`}. Enter the real running minutes`
        + `${booked > room ? ': its timer was left running' : ''}`, 422);
      if (input.operatorId) {
        const had = await already('operator_id', input.operatorId);
        const [p] = await ctx.tx.select({ name: floorPeople.name }).from(floorPeople).where(eq(floorPeople.id, input.operatorId)).limit(1);
        if (had + booked > room) throw over(p?.name ?? 'The operator', had);
      }
      if (machineId) {
        const had = await already('machine_id', machineId);
        const [m] = await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, machineId)).limit(1);
        if (had + booked > room) throw over(m?.name ?? 'The machine', had);
      }
    }

    const [{ next }] = (await ctx.tx.execute<{ next: number }>(sql`select coalesce(max(row_no), 0) + 1 as next from operation_card_rows where card_id = ${id}`)).rows;
    const [row] = await ctx.tx.insert(operationCardRows).values({
      tenantId: ctx.tenantId, cardId: id, rowNo: Number(next), entryDate, shiftId: input.shiftId || null, machineId: machineId || null, operatorId: input.operatorId || null, crewIds,
      makeReadyMinutes: makeReady === null ? null : String(makeReady), runningMinutes: running === null ? null : String(running), fromTime: log?.from ?? null, toTime: log?.to ?? null,
      good: String(cardGood), waste: String(waste), final, notAccounted: String(notAccounted), notAccountedReasonId, overWasteReasonId,
      subOperation: sub?.subOperation ?? null, completedQty: sub ? String(good) : null,
      note: input.note?.trim() || null, createdBy: ctx.userId,
    }).returning();
    for (const w of wasteLines) await ctx.tx.insert(operationCardRowWaste).values({ tenantId: ctx.tenantId, rowId: row.id, phase: w.phase, reasonId: w.reasonId, quantity: String(w.quantity) });
    // The final flow (owner 2026-12-14): Complete raises an IPQC Request for the batch, of a process whose QC is required;
    // a Rejection Note's corrective card's batch is its step's pieces to inspect again
    if (cardGood > 0 && !op.outside && await this.flowOn(ctx, { companyId: op.companyId, plantId: op.plantId })) {
      const [noteOf] = op.kind === 'corrective' ? (await ctx.tx.execute<{ opc_id: string }>(sql`
        select n.opc_id from rejection_notes n join documents d on d.id = n.id where n.corrective_id = ${id} and d.status = 'submitted' limit 1`)).rows : [];
      const step = steps.find((s) => s.id === (isStep ? id : noteOf?.opc_id));
      if (step?.checkRequired && step.checkBy === 'quantity') {
        const [{ unit_in: unit }] = (await ctx.tx.execute<{ unit_in: string }>(sql`select unit_in from operation_cards where id = ${step.id}`)).rows;
        await this.qcRequests.raise(ctx, {
          opcId: step.id, cardId: op.cardId, sourceOpcId: id, rowId: row.id, quantity: isStep ? cardGood : q3(cardGood / conversionOf(step)), unit,
          companyId: op.companyId, plantId: op.plantId, what: `${job.number} ${kinds.label(op.operation)} (${op.number}, entry ${next})`,
        });
      }
    }
    // Worked on in the plant: In house from now (owner 2026-12-03: never asked again)
    if (!op.outside) await this.keepInHouse(ctx, id);
    await this.useFloorStock(ctx, op, job.number as string, row.id, Number(next), form.floorStock, input.materials ?? []);
    // In its timeline (Frappe: a Job Card time log row in its Version): what the entry gave and wasted
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'entry', meta: { row: Number(next) },
      text: opts.timeOnly && good + waste <= 0 ? `entered its time on ${entryDate}: ${running ?? 0} min (entry ${next})`
        : `entered ${sub ? `${sub.label}: ${qtyText(good)} ${op.unitIn} completed` : `${qtyText(good)} ${op.unitIn} good`}${waste ? `, ${qtyText(waste)} ${op.unitIn} waste` : ''}${final ? ' as the final entry' : ''} (entry ${next})` });

    if (final) {
      if (op.status === 'open') await this.docs.transition(ctx, { id, action: 'start' });
      await this.docs.transition(ctx, { id, action: 'complete' });
      // Done: what is left of its booking is freed for other jobs (bug 3: a completed card held its whole booking)
      await this.planning.freeAfter(ctx, id, new Date());
    } else if (opts.settle !== false) await this.settle(ctx, id);
    return this.get(ctx, id);
  }

  /** Worked on in the plant (an entry, a run on its machine): In house, unless already answered */
  async keepInHouse(ctx: Ctx, id: string) {
    await ctx.tx.update(operationCards).set({ runAt: 'in_house' }).where(and(eq(operationCards.id, id), isNull(operationCards.runAt), eq(operationCards.outside, false)));
  }

  /** In house, chosen when it was opened Ready (owner 2026-12-03): kept, never asked again */
  async chooseInHouse(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    const op = await this.head(ctx, id);
    if (op.outside) throw new DomainError(`${op.number} is Outward, at its job worker: its Subcontracting Order carries it`, 409);
    if (['completed', 'cancelled'].includes(op.status)) throw new DomainError(`${op.number} is ${op.status}`, 409);
    if (!op.runAt) {
      await ctx.tx.update(operationCards).set({ runAt: 'in_house' }).where(eq(operationCards.id, id));
      await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'run_at', text: 'chose In house: it runs in the plant' });
    }
    return this.get(ctx, id);
  }

  /**
   * Outward (owner 2026-12-03): the step goes to a job worker of the Job Workers list. Chosen when it is opened Ready, or
   * while its machine is down: what it did in the plant stays its own, the rest goes out. Refused while it runs on its
   * machine (Complete it first: what it did so far is then known), or when another job worker already has its work
   */
  async makeOutward(ctx: Ctx, id: string, supplierId: string) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    const op = await this.head(ctx, id);
    if (op.kind !== 'step') throw new DomainError(`${op.number} is a ${op.kind} card: only a step of the plan goes to a job worker`, 422);
    if (['completed', 'cancelled'].includes(op.status)) throw new DomainError(`${op.number} is ${op.status}`, 409);
    const [worker] = (await ctx.tx.execute<{ id: string; name: string; status: number; roles: string[] }>(sql`select id, name, status, roles from suppliers where id = ${supplierId}`)).rows;
    if (!worker) throw new DomainError('Job worker not found', 404);
    if (worker.status !== 1) throw new DomainError(`${worker.name} is inactive`, 422);
    if (!worker.roles.includes('job_work')) throw new DomainError(`${worker.name} is not on the Job Workers list (Master › Job Workers)`, 422);
    const [running] = (await ctx.tx.execute(sql`select 1 from operation_card_timers where opc_id = ${id} and ended_at is null limit 1`)).rows;
    if (running) throw new DomainError(`${op.number} is running on its machine: Complete it first (enter what it did so far), then send the rest to a job worker`, 409);
    if (op.outside && op.supplierId === worker.id) {
      if (op.runAt !== 'outward') await ctx.tx.update(operationCards).set({ runAt: 'outward' }).where(eq(operationCards.id, id));
      return;
    }
    if (op.outside) {
      const [busy] = (await ctx.tx.execute<{ number: string }>(sql`
        select d.number from subcontracting_orders o join documents d on d.id = o.id where o.opc_id = ${id} and d.status <> 'cancelled'
        union all select d.number from job_work_challans c join documents d on d.id = c.id where c.opc_id = ${id} and d.status <> 'cancelled' limit 1`)).rows;
      if (busy) throw new DomainError(`${op.number} already has ${busy.number} with its job worker: cancel it first to change the job worker`, 409);
    }
    // Its booking on the plant's machine is freed; the job worker's own place, when it has one, is its workstation
    if (op.plannedStart) await this.planning.unbook(ctx, id, `Outward: at ${worker.name}`);
    const [place] = (await ctx.tx.execute<{ id: string }>(sql`select id from machines where outside and supplier_id = ${worker.id} and plant_id = ${op.plantId} and status = 1 order by name limit 1`)).rows;
    await ctx.tx.update(operationCards).set({ outside: true, supplierId: worker.id, runAt: 'outward', machineId: place?.id ?? null, queueRank: null, queueMovedBy: null, queueMovedAt: null, queueNote: null })
      .where(eq(operationCards.id, id));
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'run_at', text: `sent Outward to ${worker.name}${op.status === 'open' ? '' : ': what it did in the plant stays, the rest goes out'}` });
  }

  /** A card's Sub Operations (ERPNext: Job Card › Sub Operations), in order, as copied when it was made */
  async subOperationsOf(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const rows = await ctx.tx.select({ lineNo: operationCardSubOperations.lineNo, subOperation: operationCardSubOperations.subOperation, timeInMins: operationCardSubOperations.timeInMins })
      .from(operationCardSubOperations).where(eq(operationCardSubOperations.cardId, id)).orderBy(asc(operationCardSubOperations.lineNo));
    return rows.map((r) => ({ ...r, label: kinds.has(r.subOperation) ? kinds.label(r.subOperation) : r.subOperation, timeInMins: Number(r.timeInMins) }));
  }

  /** Each sub operation's entries not reversed: their completed quantity and minutes */
  private async subDoneOf(ctx: Ctx, id: string) {
    const rows = (await ctx.tx.execute<{ sub: string; qty: string; minutes: string; n: number }>(sql`
      select sub_operation as sub, coalesce(sum(completed_qty), 0) as qty, coalesce(sum(coalesce(make_ready_minutes, 0) + coalesce(running_minutes, 0)), 0) as minutes, count(*)::int as n
      from operation_card_rows where card_id = ${id} and reversed_at is null and sub_operation is not null group by sub_operation`)).rows;
    return new Map(rows.map((r) => [r.sub, { qty: Number(r.qty), minutes: Number(r.minutes), entries: Number(r.n) }]));
  }

  /**
   * The sub operation of an entry, a card with sub operations (none: null): one of the card's (`whole`: a job worker's
   * inward, the last); the final entry the last one's; a later one completing no more than the one before it completed
   * less what it completed already; the first one taking no more than the card can take less what it completed beyond
   * the card's good. An earlier one's completed quantity is not the card's good (0): the last one's is
   */
  private async subEntryOf(ctx: Ctx, card: { id: string; number: string; unitIn: string; cardGood: number; available: number }, named: string | null | undefined, completed: number, waste: number, final: boolean, whole: boolean) {
    const subs = await this.subOperationsOf(ctx, card.id);
    if (!subs.length) return null;
    const last = subs[subs.length - 1];
    const code = (typeof named === 'string' && named.trim()) || (whole ? last.subOperation : null);
    if (!code) throw new DomainError(`Choose the Sub Operation this entry is for: ${subs.map((s) => s.label).join(', ')}`, 422);
    const at = subs.findIndex((s) => s.subOperation === code);
    if (at < 0) throw new DomainError(`${code} is not a Sub Operation of ${card.number} (${subs.map((s) => s.label).join(', ')})`, 422);
    const me = subs[at];
    const isLast = at === subs.length - 1;
    if (final && !isLast) throw new DomainError(`${card.number}'s final entry is its last Sub Operation's (${last.label}): enter ${me.label} without Final`, 409);
    const done = await this.subDoneOf(ctx, card.id);
    const mine = done.get(me.subOperation)?.qty ?? 0;
    if (at > 0) {
      const prev = subs[at - 1];
      const room = q3((done.get(prev.subOperation)?.qty ?? 0) - mine);
      if (q3(completed - room) > 0) throw new DomainError(`${me.label} can complete at most ${Math.max(0, room)} ${card.unitIn} now: what ${prev.label} completed, less what ${me.label} completed already (${completed} entered)`, 422);
    } else if (!isLast) {
      const room = q3(card.available - (mine - card.cardGood));
      if (q3(completed + waste - room) > 0) throw new DomainError(`${me.label} can take at most ${Math.max(0, room)} ${card.unitIn} now: what ${card.number} can take, less what ${me.label} completed already (${q3(completed + waste)} entered)`, 422);
    }
    return { subOperation: me.subOperation, label: me.label, cardGood: isLast ? completed : 0 };
  }

  /**
   * An entry's Time Log (ERPNext: Job Card Time Log): none, or both times with to after from ("Row {0}: From time must be
   * less than to time"), not in the future, and no clash: on its workstation, with the other cards' entries and runs beyond
   * its Job Capacity; for its operator, with any other card's ("Row {0}: From Time and To Time of {1} is overlapping with
   * {2}"). Unlike ERPNext, a running card blocks too and one person can't run two cards at once (its bugs B12–B14)
   */
  private async timeLogOf(ctx: Ctx, card: { id: string; number: string; machineId: string | null; operatorId: string | null; tz: string }, fromText?: string | null, toText?: string | null, checkOverlap = true) {
    const given = (v?: string | null) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const f = given(fromText);
    const t = given(toText);
    if (!f && !t) return null;
    if (!f || !t) throw new DomainError('Row 1: From Time and To Time fields are required', 422);
    const at = (v: string) => (v.includes('Z') || /[+-]\d\d:\d\d$/.test(v) ? new Date(v) : fromLocalDateTime(v.replace(' ', 'T').slice(0, 16), card.tz));
    const from = at(f);
    const to = at(t);
    if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new DomainError('Give From Time and To Time as a date and time', 422);
    if (to.getTime() <= from.getTime()) throw new DomainError('Row 1: From time must be less than to time', 422);
    if (to.getTime() > Date.now() + 5 * 60000) throw new DomainError('Row 1: To Time is in the future', 422);
    if (!checkOverlap) return { from, to };
    const clashes = (await ctx.tx.execute<{ number: string; kind: string; machine: boolean }>(sql`
      select d.number, 'entry' as kind, (r.machine_id is not distinct from ${card.machineId}) as machine
        from operation_card_rows r join documents d on d.id = r.card_id
        where r.reversed_at is null and r.card_id <> ${card.id} and r.from_time < ${to} and r.to_time > ${from}
          and ((${card.machineId}::uuid is not null and r.machine_id = ${card.machineId}) or (${card.operatorId}::uuid is not null and r.operator_id = ${card.operatorId}))
      union all
      select d.number, 'run' as kind, (t.machine_id is not distinct from ${card.machineId}) as machine
        from operation_card_timers t join documents d on d.id = t.opc_id
        where t.opc_id <> ${card.id} and t.started_at < ${to} and coalesce(t.ended_at, now()) > ${from}
          and ((${card.machineId}::uuid is not null and t.machine_id = ${card.machineId}) or (${card.operatorId}::uuid is not null and t.operator_id = ${card.operatorId}))`)).rows;
    const [m] = card.machineId ? await ctx.tx.select({ capacity: machines.productionCapacity }).from(machines).where(eq(machines.id, card.machineId)).limit(1) : [];
    const onMachine = clashes.filter((c) => c.machine);
    const byOperator = clashes.filter((c) => !c.machine);
    const clash = byOperator[0] ?? (onMachine.length >= Math.max(1, m?.capacity ?? 1) ? onMachine[0] : null);
    if (clash) throw new DomainError(`Row 1: From Time and To Time of ${card.number} is overlapping with ${clash.number}`, 409);
    return { from, to };
  }

  private async timeOf(ctx: Ctx, id: string, status: string) {
    const [t] = (await ctx.tx.execute<{ minutes: string; first_row: Date | null; last_final: Date | null; first_run: Date | null; running_since: Date | null; pending: string; runs: number; operator_id: string | null; operator: string | null; run_size: string | null }>(sql`
      select (select coalesce(sum(coalesce(make_ready_minutes, 0) + coalesce(running_minutes, 0)), 0) from operation_card_rows where card_id = ${id} and reversed_at is null) as minutes,
        (select min(created_at) from operation_card_rows where card_id = ${id} and reversed_at is null) as first_row,
        (select max(created_at) from operation_card_rows where card_id = ${id} and reversed_at is null and final) as last_final,
        (select min(started_at) from operation_card_timers where opc_id = ${id}) as first_run,
        (select started_at from operation_card_timers where opc_id = ${id} and ended_at is null limit 1) as running_since,
        (select coalesce(sum(extract(epoch from (coalesce(ended_at, now()) - started_at)) / 60), 0) from operation_card_timers where opc_id = ${id} and row_id is null) as pending,
        (select count(*)::int from operation_card_timers where opc_id = ${id} and row_id is null) as runs,
        (select operator_id from operation_card_timers where opc_id = ${id} order by started_at desc limit 1) as operator_id,
        (select run_size from operation_card_timers where opc_id = ${id} and row_id is null order by started_at desc limit 1) as run_size,
        (select p.name from operation_card_timers x join floor_people p on p.id = x.operator_id where x.opc_id = ${id} order by x.started_at desc limit 1) as operator`)).rows;
    const at = (d: Date | string | null) => (d ? new Date(d) : null);
    const starts = [at(t.first_row), at(t.first_run)].filter(Boolean) as Date[];
    return {
      minutes: Math.round(Number(t.minutes)), startedAt: starts.length ? new Date(Math.min(...starts.map((d) => d.getTime()))) : null,
      completedAt: status === 'completed' ? at(t.last_final) : null,
      timer: { running: !!t.running_since, runningSince: at(t.running_since), minutes: Math.round(Number(t.pending)), seconds: Math.round(Number(t.pending) * 60), runs: Number(t.runs), operatorId: t.operator_id, operator: t.operator,
        // The input this run was started for (owner 2026-12-20); null: none given
        runSize: t.run_size === null ? null : Number(t.run_size), readAt: new Date() },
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
    // The floor each item is used from: where the floor supply sends it (its storage policy's floor, else the plant's first)
    const places = await this.floorSupply.floorFigures(ctx, op.plantId, [...new Set(offered.filter((l) => lines.some((m) => m.mrLineId === l.mrLineId)).map((l) => l.itemId))]);
    for (const [i, m] of lines.entries()) {
      const line = offered.find((l) => l.mrLineId === m.mrLineId);
      if (!line) throw new DomainError(`Material line ${i + 1} is not floor stock this job still holds`, 422);
      const floorId = places.get(line.itemId)?.floorId;
      if (!floorId) throw new DomainError('The plant has no Production Floor: set one up (Organisation) to record the floor stock a step uses', 409);
      const quantity = q3(Number(m.quantity));
      (await unitsOf(ctx)).assertQuantity(quantity, line.uom, `"${line.itemName}"`);
      if (q3(quantity - line.stillToUse) > 0) throw new DomainError(`"${line.itemName}": the job holds ${line.stillToUse} ${line.uom} of it (${quantity} entered): raise a supplementary MR for more`, 422);
      const byExpiry = (await this.ledger.balances(ctx, { itemId: line.itemId, storageLocationId: floorId, stockType: 'unrestricted', freeOnly: true }))
        .filter((l) => !l.expired && l.quantity > 0).sort((a, b) => String(a.expiryDate ?? '9999').localeCompare(String(b.expiryDate ?? '9999')) || a.batch.localeCompare(b.batch));
      const lots = byExpiry.length > 1 ? claimOrderOf(byExpiry, await this.reservations.claimsFor(ctx, line.itemId, op.plantId, line.mrLineId)) : byExpiry;
      let left = quantity;
      for (const [n, lot] of lots.entries()) {
        if (left <= 0) break;
        const take = q3(Math.min(left, lot.quantity));
        const { materialDocument } = await this.mrs.issue(ctx, {
          mrId: line.mrId, lineId: line.mrLineId, storageLocationId: floorId, batch: lot.batch, quantity: take, uom: line.uom, referenceDocId: op.id, usedAtStep: true,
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

  /**
   * Correct the latest entry (owner 2026-12-13, the workflow PDF's acceptance test): it is reversed with the reason and
   * the corrected entry saved in its place, in one go; the new entry names the one it corrects (both stay on the card)
   */
  async correctLast(ctx: Ctx, id: string, input: { reason?: string | null; entry: EntryInput }) {
    await ctx.tx.execute(sql`select id from operation_cards where id = ${id} for update`);
    const [last] = await ctx.tx.select({ id: operationCardRows.id, rowNo: operationCardRows.rowNo }).from(operationCardRows)
      .where(and(eq(operationCardRows.cardId, id), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
    if (!last) throw new DomainError('There is no entry to correct', 409);
    const why = String(input.reason ?? '').trim();
    await this.reverseLast(ctx, id, why);
    await this.addEntry(ctx, id, input.entry);
    const [made] = await ctx.tx.select({ id: operationCardRows.id, rowNo: operationCardRows.rowNo }).from(operationCardRows)
      .where(and(eq(operationCardRows.cardId, id), isNull(operationCardRows.reversedAt))).orderBy(desc(operationCardRows.rowNo)).limit(1);
    await ctx.tx.update(operationCardRows).set({ correctsRowId: last.id }).where(eq(operationCardRows.id, made.id));
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'correct', reason: why, meta: { row: last.rowNo, by: made.rowNo }, text: `corrected entry ${last.rowNo} with entry ${made.rowNo}` });
    return this.get(ctx, id);
  }

  /** The latest entry reversed with a reason: never once the next step took what it gave; its floor stock goes back */
  async reverseLast(ctx: Ctx, id: string, reason: string) {
    const op = await this.head(ctx, id);
    const job = await this.cards.locked(ctx, op.cardId);
    // Owner 2026-12-12: a job completed, closed or stopped has its figures settled (its receipt used what the steps gave)
    if (job.status !== 'in_process') throw new DomainError(`${job.number} is ${job.status.replace(/_/g, ' ')}: an entry is reversed only while the job is in process`, 409);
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
    // QC by quantity (owner 2026-12-13): never below what its checks inspected; a Rejection Note's corrective card made
    // its step's pieces to inspect again, so the same of that step. What it passed on under Warn goes with it
    const [noteOf] = op.kind === 'corrective' ? (await ctx.tx.execute<{ opc_id: string; number: string }>(sql`
      select n.opc_id, d.number from rejection_notes n join documents d on d.id = n.id where n.corrective_id = ${id} and d.status = 'submitted' limit 1`)).rows : [];
    const checked = steps.find((s) => s.id === (op.kind === 'step' ? id : noteOf?.opc_id));
    const less = checked ? (op.kind === 'step' ? Number(last.good) : Number(last.good) / conversionOf(checked)) : 0;
    if (checked?.checkBy === 'quantity' && q3(checked.inspected.accepted + checked.inspected.rejected - (checked.made - less)) > 0) {
      const n = `${qtyText(checked.inspected.accepted + checked.inspected.rejected)} ${op.unitIn}`;
      throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${op.kind === 'step' ? `${n} of it were inspected` : `${n} of its step were inspected, with what it reworked for ${noteOf?.number}`}, more than would be left. Cancel the latest in-process check first`, 409);
    }
    const lessPassed = (s: (typeof steps)[number], by: number) => (s.passed === undefined ? s : { ...s, passed: q3(s.passed - Math.min(by, Math.max(0, s.passed - s.inspected.accepted))) });
    // A corrective card reworking its step's waste: never below what the next step took of it (owner 2026-12-12)
    const corrected = op.kind === 'corrective' && op.reworksWaste ? steps.find((s) => s.id === op.correctsId) : undefined;
    const refused = op.kind === 'step' ? reversalRefusal(steps, lessPassed(steps.find((s) => s.id === id) as (typeof steps)[number], less), Number(last.good))
      : corrected ? reversalRefusal(steps, { ...corrected, reworked: Math.max(0, (corrected.reworked ?? 0) - Number(last.good)) }, 0)
        : checked ? reversalRefusal(steps, lessPassed(checked, less), 0) : null;
    if (op.kind === 'rework') {
      // Never below what came in again of its reworked pieces
      const [{ good, received }] = (await ctx.tx.execute<{ good: string; received: string }>(sql`
        select (select coalesce(sum(good), 0) from operation_card_rows where card_id = ${id} and reversed_at is null) as good,
          (select coalesce(sum(l.quantity), 0) from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id where r.rework_card_id = ${id} and d.status <> 'cancelled') as received`)).rows;
      if (Number(good) - Number(last.good) < Number(received)) throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${Number(received)} of its reworked pieces came in again. Cancel that receipt first`, 409);
    }
    if (refused) throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${refused}. Reverse the next step's entry first`, 409);
    // The job's last step: never below the pieces already received from it (they are in the finished goods store)
    const me = steps.find((s) => s.id === id);
    if (op.kind === 'step' && me && !steps.some((s) => s.seq > me.seq)) {
      const [{ received }] = (await ctx.tx.execute<{ received: string }>(sql`
        select coalesce(sum(l.quantity), 0) as received from production_receipt_lines l join production_receipts r on r.id = l.receipt_id join documents d on d.id = r.id
        where r.card_id = ${op.cardId} and r.rework_card_id is null and d.status <> 'cancelled'`)).rows;
      const ups = job.rows.reduce((t, r) => t + r.ups, 0) || 1;
      const left = givenBy({ ...me, good: q3(me.good - Number(last.good)) }) * (me.unitOut === STANDING_UNIT.pcs ? 1 : ups);
      if (Number(received) > 0 && q3(Number(received) - left) > 0) throw new DomainError(`Entry ${last.rowNo} of ${op.number} can't be reversed: ${Number(received)} pieces of the job were received, more than its last step would have given without it (${Math.floor(q3(left))}). Cancel the receipt first`, 409);
    }
    for (const m of await ctx.tx.select().from(operationCardRowMaterials).where(eq(operationCardRowMaterials.rowId, last.id))) {
      await this.ledger.reverse(ctx, m.materialDocId, `${op.number}: entry ${last.rowNo} reversed: ${why}`, { fromDocument: true });
      await this.mrs.takeReturn(ctx, m.mrId, m.mrLineId, Number(m.quantity));
    }
    // Its IPQC Request (the final flow) goes with it while pending; once inspected its check is cancelled first
    await this.qcRequests.cancelForRow(ctx, last.id, why);
    await ctx.tx.update(operationCardRows).set({ reversedAt: new Date(), reversedBy: ctx.userId, reverseReason: why }).where(eq(operationCardRows.id, last.id));
    await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'reverse', reason: why, meta: { row: last.rowNo },
      text: `reversed entry ${last.rowNo} (${qtyText(Number(last.good))} good, ${qtyText(Number(last.waste))} waste)` });
    // The machine screen's runs it was made of (F13) count again for the next entry; the time-only parts the same
    // Complete entered with it (its runs on other dates and shifts: owner 2026-12-03) go back with it
    const parts = last.fromTime ? (await ctx.tx.execute<{ id: string; row_no: number }>(sql`
      update operation_card_rows set reversed_at = now(), reversed_by = ${ctx.userId}, reverse_reason = ${why}
      where card_id = ${id} and reversed_at is null and id <> ${last.id} and created_at = (select r.created_at from operation_card_rows r where r.id = ${last.id}) and good = 0 and waste = 0 and not final
      returning id, row_no`)).rows : [];
    if (parts.length) {
      await this.audit.event(ctx, { docType: OPC_TYPE, docId: id, kind: 'reverse', reason: why, meta: { rows: parts.map((p) => p.row_no) },
        text: `reversed its time on other dates and shifts with it (entries ${parts.map((p) => p.row_no).sort((a, b) => a - b).join(', ')})` });
    }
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
    const job = sql`(select d2.number from documents d2 where d2.id = ${qualified(operationCards.cardId)})`;
    const range = input.range ?? { from: null, to: null };
    const where = and(
      inArray(documents.status, statuses), input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`,
      sql`exists (select 1 from job_card_submissions s where s.id = ${qualified(operationCards.submissionId)} and s.withdrawn_at is null)`,
      input.machineId ? eq(operationCards.machineId, input.machineId) : undefined,
      like ? sql`(${documents.number} ilike ${like} or ${job} ilike ${like} or ${operationCards.operation} ilike ${like})` : undefined,
      onLocalDays(documents.createdAt, operationCards.companyId, range),
    );
    const rows = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, jobNumber: sql<string>`${job}`, createdAt: documents.createdAt })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .where(where)
      .orderBy(...sortOf(input.sort, { number: documents.number, status: documents.status, job: sql`${job}`, machine: machines.name, plannedStart: operationCards.plannedStart, plannedEnd: operationCards.plannedEnd, createdAt: documents.createdAt }, [desc(documents.createdAt), asc(operationCards.seq)]))
      .limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(where);
    const countWhere = and(input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`, sql`exists (select 1 from job_card_submissions s where s.id = ${qualified(operationCards.submissionId)} and s.withdrawn_at is null)`,
      input.machineId ? eq(operationCards.machineId, input.machineId) : undefined, onLocalDays(documents.createdAt, operationCards.companyId, range),
      like ? sql`(${documents.number} ilike ${like} or ${job} ilike ${like} or ${operationCards.operation} ilike ${like})` : undefined);
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(countWhere).groupBy(documents.status);
    const byMachine = await ctx.tx.select({ id: machines.id, name: machines.name, n: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .innerJoin(machines, eq(machines.id, operationCards.machineId))
      .where(and(inArray(documents.status, LIVE_CARD), input.plantIds.length ? inArray(operationCards.plantId, input.plantIds) : sql`false`,
        sql`exists (select 1 from job_card_submissions s where s.id = ${qualified(operationCards.submissionId)} and s.withdrawn_at is null)`))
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
