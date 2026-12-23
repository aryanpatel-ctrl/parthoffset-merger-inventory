import { APPROVED_LESS } from '../stock/domain/mr-rules';
import { isEstimatedNote } from '../production/domain/ink-rules';
import { materialStepOf } from '../production/domain/plan-steps';
import { DEFAULT_TIME_ZONE, endOfLocalDay, toLocalDateTime } from '../../common/local-dates';
import { Injectable } from '@nestjs/common';
import { roundTo } from '../../common/numbers';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import type { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { changeLog, ClosureFigures, companies, documents, items, jobCardClosures, jobCards, jobCardSubmissions, machines, machineTypes, materialIssues, operationCards, stockBalances, storageLocations, tools, users } from '../../db/schema';
import { isKeptTool, neededToolLabel } from '../masters/domain/operations';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { PlannedOperation } from '../production/domain/operations-plan';
import { JobCardService } from '../production/job-card.service';
import { JobDemandService } from '../production/job-demand.service';
import { JobPlanService } from '../production/job-plan.service';
import { JobSheetService } from '../production/job-sheet.service';
import { JC, JOB_CARD_SUBMITTED } from '../production/production-types';
import { JMD } from '../production/domain/job-demand';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { HoldHistoryService } from '../stock/hold-history.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { SubmitFacts, submitCheckOf } from './domain/submit-check';
import { JobCostService } from './job-cost.service';
import { JobHoldsService } from './job-holds.service';
import { ReworkService } from './rework.service';
import { PlanSideService } from './plan-side.service';
import { FLOOR_SUPPLY_ON_SUBMIT, MachinePlanningService, PLAN_ON_SUBMIT, STOP_RELEASES_BOOKINGS } from './machine-planning.service';
import { OperationCardService } from './operation-card.service';
import { sortOf } from '../../common/list-sort';
import { DateRange, onLocalDays } from '../../common/list-filters';
import { likeText } from '../../common/like';
import { EXPORT_PAGING } from '../../common/paging';
import { OperationTypesService } from '../masters/operation-types.service';
import { ProductionReceiptService } from './production-receipt.service';
import { OperationReadinessService } from './operation-readiness.service';
import { laneSummaryOf } from './domain/operation-lane';

/** The Operation Card's document type (ERPNext: Job Card) */
export const OPC = 'OPC';
/** The setting (D2): short material stops Submit to Production (on) or only warns (off) */
export const SUBMIT_NEEDS_STOCK_COMPLETE = 'manufacturing.submit_needs_stock_complete';
/** The setting (W3): a closed job may be re-opened (off: ERPNext's way, a closed Work Order can't be resumed) */
export const REOPEN_CLOSED = 'manufacturing.reopen_closed';
/**
 * The setting (owner 2026-12-13, the workflow PDF's "return or formally reassign the last 2 kg before technical
 * closure"): a job is closed only once what its work in process still holds unused went back (on: Return leftovers
 * first; off: it stays, returned after the close)
 */
export const CLOSE_NEEDS_LEFTOVERS_BACK = 'manufacturing.close_needs_leftovers_back';

type Card = Awaited<ReturnType<JobCardService['get']>>;
/** A plate, die or block step that is finished or reused */
const CLOSED_STEP = ['done', 'approved', 'reused'];
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const words = (s: string) => s.replace(/_/g, ' ');
const q2 = (n: number) => Math.round(n * 100) / 100;
const q4 = (n: number) => Math.round(n * 10000) / 10000;
/** The statuses a job closes from (ERPNext: Close, to end a Work Order short; a completed one is done) */
const CLOSABLE: readonly string[] = JOB_CARD_SUBMITTED; // the JC lifecycle's close reads it too (production.module.ts)
const them = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * A Job Card as ERPNext's Work Order (backend/docs/manufacturing-erp-flow.md F2): submitted to production once its check
 * passes, which freezes the check and makes its Operation Cards (one per planned step); taken back to open with a reason
 * while nothing has been sent to it; stopped with a reason and opened again. What the job is doing (not started, in
 * process, ...) is its status, moved only here
 */

/** An MR asked for a job and not approved yet, other than its main MR: cancelled when the job closes (owner 2026-12-22) */
const leftoverAsk = (m: { status: string; mrType: string }) => m.mrType !== 'job' && ['draft', 'pending_approval', 'under_review'].includes(m.status);
@Injectable()
export class ProductionJobService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly cards: JobCardService,
    private readonly sheets: JobSheetService,
    private readonly plans: JobPlanService,
    private readonly demand: JobDemandService,
    private readonly mrs: MrService,
    private readonly steps: ProcessStepsService,
    private readonly policies: PlanningPolicyService,
    private readonly opcs: OperationCardService,
    private readonly receipts: ProductionReceiptService,
    private readonly issues: MaterialIssueService,
    private readonly costs: JobCostService,
    private readonly rework: ReworkService,
    private readonly planning: MachinePlanningService,
    private readonly holds: JobHoldsService,
    private readonly holdHistory: HoldHistoryService,
    private readonly opTypes: OperationTypesService,
    private readonly readiness: OperationReadinessService,
    private readonly planSide: PlanSideService,
  ) {}

  /**
   * ERPNext's Work Order › Stock Reservation › Unreserve (BUILD-PLAN Phase 4): its approved MR lines (all, or those given)
   * give up their hold, with a reason; Reserve puts them back in the queue. A job still to run only
   */
  async unreserve(ctx: Ctx, id: string, input: { lineIds?: string[] | null; reason?: string | null }) {
    const card = await this.cards.get(ctx, id);
    if (!['not_started', 'in_process', 'stopped'].includes(card.status)) throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only a job in production has stock to unreserve`, 409);
    const mrs = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status !== 'cancelled');
    let n = 0;
    for (const m of mrs) {
      const ids = m.lines.filter((l) => l.decision === 'approved' && (!input.lineIds?.length || input.lineIds.includes(l.id))).map((l) => l.id);
      if (ids.length) n += await this.mrs.unreserveLines(ctx, m.id, ids, input.reason ?? '').catch((e) => { if (e instanceof DomainError && e.httpStatus === 409) return 0; throw e; });
    }
    if (!n) throw new DomainError('Nothing to unreserve: no approved line holds stock now', 409);
    return n;
  }

  async reserve(ctx: Ctx, id: string, input: { lineIds?: string[] | null }) {
    const mrs = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status !== 'cancelled');
    let n = 0;
    for (const m of mrs) {
      const ids = m.lines.filter((l) => !input.lineIds?.length || input.lineIds.includes(l.id)).map((l) => l.id);
      if (ids.length) n += await this.mrs.reserveLines(ctx, m.id, ids).catch((e) => { if (e instanceof DomainError && e.httpStatus === 409) return 0; throw e; });
    }
    if (!n) throw new DomainError('Nothing to reserve: no line was unreserved', 409);
    return n;
  }

  /** The plates, die and blocks its steps need, each made or reused */
  private async toolsOf(ctx: Ctx, card: Card, operations: PlannedOperation[]): Promise<SubmitFacts['tools']> {
    const kinds = [...new Set(operations.flatMap((o) => o.toolSteps))];
    if (!kinds.length) return [];
    // A tool for a step after printing may be made while the job runs; a job with no printing step: after its first step
    // (the press is the Process Master's: Printing unless the factory says otherwise)
    const catalogue = await this.opTypes.catalogue(ctx);
    const presses = operations.filter((o) => catalogue.has(o.operation) && catalogue.def(o.operation).isPress).map((o) => o.seq);
    const printing = Math.min(...(presses.length ? presses : operations.map((o) => o.seq)));
    const { needs, steps } = await this.steps.ofSheet(ctx, card.sheetId);
    const out: SubmitFacts['tools'] = [];
    const chosenIds = [...new Set(operations.flatMap((o) => o.toolIds ?? []))];
    const chosenKinds = chosenIds.length ? await ctx.tx.select({ id: tools.id, kind: tools.kind }).from(tools).where(inArray(tools.id, chosenIds)) : [];
    for (const kind of kinds) {
      const first = Math.min(...operations.filter((o) => o.toolSteps.includes(kind)).map((o) => o.seq));
      // A kept tool (owner 2026-11-26: Spot UV's film): ready once each step that needs it has one chosen on Production Planning
      if (isKeptTool(kind)) {
        const ready = operations.filter((o) => o.toolSteps.includes(kind)).every((o) => (o.toolIds ?? []).some((id) => chosenKinds.some((t) => t.id === id && t.kind === kind)));
        out.push({ label: neededToolLabel(kind), ready, open: [], laterStep: first > printing, notReady: 'Not chosen: choose it on Production Planning (from the Tool master)' });
        continue;
      }
      const need = needs.find((n) => n.kind === kind);
      // The SOBs say this job takes none (a coating with no plate)
      if (!need?.needed) continue;
      const mine = steps.filter((s) => s.kind === kind && s.status !== 'cancelled');
      const closed = mine.filter((s) => CLOSED_STEP.includes(s.status));
      const ready = need.artworks ? need.artworks.every((a) => closed.some((s) => s.artworkId === a.artworkId)) : closed.length > 0;
      out.push({ label: need.label, ready, open: need.open, laterStep: first > printing });
    }
    return out;
  }

  /** Each SOB's last step against the pieces its rows make */
  private outputOf(card: Card, operations: PlannedOperation[]): SubmitFacts['output'] {
    return [...new Set(card.rows.map((r) => r.sobId))].flatMap((sobId) => {
      const last = operations.filter((o) => o.sobId === sobId).at(-1);
      const rows = card.rows.filter((r) => r.sobId === sobId);
      return last ? [{ sob: rows[0].sobNumber, planned: last.plannedOut, asked: rows.reduce((t, r) => t + r.productionQty, 0) }] : [];
    });
  }

  /** The check now: what stops Submit to Production, what only warns, and the steps it would make Operation Cards of */
  async check(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const card = await this.cards.get(ctx, id);
    const plan = await this.plans.of(ctx, card);
    const sheet = await this.sheets.get(ctx, card.sheetId);
    const jobMrs = await this.mrs.ofJob(ctx, id);
    const main = jobMrs.find((m) => m.mrType === 'job' && m.status !== 'cancelled') ?? null;
    // Every MR line counts, a supplementary MR's too
    const stockComplete = (await Promise.all(jobMrs.filter((m) => m.status === 'approved').map((m) => this.mrs.stockComplete(ctx, m.id)))).every(Boolean);
    const { materials, skipped } = await this.cards.materials(ctx, id);
    // Before its MR is approved nothing is held: short is only what the free stock can't give it (2026-11-26: inks in
    // stock read "short: bought for stock, create an MR for stock" while its MR waited for review)
    const held = jobMrs.some((m) => ['approved', 'fulfilled', 'closed'].includes(m.status));
    const shortItems = materials.map((m) => (held ? m : { ...m, short: roundTo(Math.max(0, m.short - m.free), 3) })).filter((m) => m.short > 0);
    const forStock = await this.policies.boughtForStock(ctx, shortItems.map((m) => m.itemId), [card.plantId]);
    const demand = await this.demand.stateOf(ctx, id);
    // Why it is short (owner 2026-11-17, gap 7): stock it held lost (a batch expired, failed its retest, a wrong receipt reversed)
    const causes = shortItems.length
      ? await this.holdHistory.shortCauses(ctx, jobMrs.filter((m) => m.status !== 'cancelled').flatMap((m) => m.lines.filter((l) => shortItems.some((x) => x.itemId === l.itemId)).map((l) => ({ id: l.id, itemId: l.itemId }))), card.plantId)
      : new Map<string, string[]>();
    // An item added (or asked more of) after the MR was approved waits for its review (owner 2026-11-23): said as its cause
    for (const m of jobMrs.filter((x) => x.status === 'approved' && x.systemDemand)) {
      for (const l of m.lines) {
        const reason = l.decisionReason ?? '';
        const open = l.decision === 'pending' || l.decision === 'held'
          || (l.decision === 'approved' && l.quantity > (l.approvedQty ?? 0) + 0.0005 && !reason.startsWith('Extra rejected:') && !reason.startsWith(APPROVED_LESS));
        if (open && shortItems.some((x) => x.itemId === l.itemId)) causes.set(l.itemId, [...(causes.get(l.itemId) ?? []), `waits for its review on ${m.number}`]);
      }
    }
    // Owner 2026-11-19: a material only a later step takes doesn't hold the job back (that step waits for it)
    const laterOf = new Map<string, string>();
    const missingTypes: string[] = [];
    if (plan.operations.length && await this.readiness.eachOperation(ctx, { companyId: card.companyId, plantId: card.plantId })) {
      const ready = await this.readiness.of(ctx, id, plan.operations.map((o) => ({ key: String(o.seq), seq: o.seq, operation: o.operation, toolSteps: o.toolSteps, outside: !!o.outside, toolIds: o.toolIds ?? [] })));
      for (const r of ready.values()) missingTypes.push(...r.missing);
      const first = Math.min(...plan.operations.map((o) => o.seq));
      const firstShort = new Set(ready.get(String(first))?.shortItems ?? []);
      for (const o of [...plan.operations].sort((a, b) => a.seq - b.seq)) {
        if (o.seq === first) continue;
        for (const itemId of ready.get(String(o.seq))?.shortItems ?? []) if (!firstShort.has(itemId) && !laterOf.has(itemId)) laterOf.set(itemId, kinds.label(o.operation));
      }
      // Any material only a later step uses (owner 2026-11-23: glue added late, waiting for its review or in the store):
      // that step waits for it, the job goes; by the step each material line goes to, as readiness gives them
      const firstOp = plan.operations.find((o) => o.seq === first)?.operation;
      const operations = [...new Set([...plan.operations].sort((a, b) => a.seq - b.seq).map((o) => o.operation))];
      const list = await this.cards.materialList(ctx, id);
      for (const l of list.lines.filter((x) => !x.inactive)) {
        const step = materialStepOf(l, operations, kinds);
        if (!step || step === firstOp || laterOf.has(l.itemId)) continue;
        if (list.lines.some((x) => x.itemId === l.itemId && !x.inactive && materialStepOf(x, operations, kinds) === firstOp)) continue;
        laterOf.set(l.itemId, kinds.label(step));
      }
    }
    const facts: SubmitFacts = {
      artworks: sheet.rows.map((r) => ({ number: r.artworkNumber, status: r.artworkStatus })),
      tools: await this.toolsOf(ctx, card, plan.operations),
      mr: main ? { number: main.number as string, status: main.status, stockComplete } : null,
      mrNotMadeYet: ['draft', 'in_planning'].includes(demand?.status ?? ''),
      short: shortItems.map((m) => ({ name: m.itemName, short: m.short, uom: m.uom, forStock: forStock.has(m.itemId), causes: causes.get(m.itemId) ?? [], laterStep: laterOf.get(m.itemId) ?? null })),
      output: this.outputOf(card, plan.operations),
      // A material type the Process Master says a step needs, with none on the job: said, and the job may still go
      // A side with no PDF, its ink estimated: the Job Sheet's Complete already took its reason (owner 2026-12-12)
      notes: [...skipped.filter((n) => !isEstimatedNote(n)), ...missingTypes],
      // A sheet step on a machine its sheet doesn't fit (audit 2026-12-13): the planner picks another machine first
      planBlocks: [...plan.blocks, ...await this.orderBlocks(ctx, card), ...await this.sheetSizeBlocks(ctx, id, plan.operations)],
      demand: demand ? { number: demand.number, completeness: demand.completeness, unanswered: demand.unanswered } : null,
      stockMustBeComplete: (await this.settings.get<boolean>(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, { companyId: card.companyId, plantId: card.plantId })).value !== false,
    };
    return {
      jobCardId: id, number: card.number, status: card.status, ...submitCheckOf(facts),
      operations: plan.operations.map((o) => ({ ...o, label: kinds.label(o.operation), machineName: o.workCentreId ? plan.machineNames.get(o.workCentreId) ?? null : null })),
    };
  }

  /** Its steps before cutting on a machine its printing sheet is bigger or smaller than */
  private async sheetSizeBlocks(ctx: Ctx, id: string, operations: PlannedOperation[]) {
    const sheetSteps = operations.filter((o) => !o.outside && o.workCentreId && o.unitIn === 'Sheets');
    const misfits = await this.planning.sheetMisfits(ctx, id, sheetSteps.map((o) => o.workCentreId as string));
    return [...new Set(sheetSteps.filter((o) => misfits.has(o.workCentreId as string)).map((o) => `${misfits.get(o.workCentreId as string)}: choose another machine`))];
  }

  /** Its orders closed or cancelled (ERPNext: a Work Order's Sales Order closed or on hold stops its submit) */
  private async orderBlocks(ctx: Ctx, card: Card) {
    const ids = [...new Set(card.rows.map((r) => r.orderId).filter(Boolean))] as string[];
    if (!ids.length) return [];
    const rows = await ctx.tx.select({ number: documents.number, status: documents.status }).from(documents).where(and(inArray(documents.id, ids), inArray(documents.status, ['closed', 'cancelled'])));
    return rows.map((r) => `Order ${r.number} is ${r.status}: nothing more is made for it`);
  }

  /** The open submission of the card (none: it is open) */
  private async openSubmission(ctx: Ctx, cardId: string) {
    const [s] = await ctx.tx.select().from(jobCardSubmissions).where(and(eq(jobCardSubmissions.cardId, cardId), isNull(jobCardSubmissions.withdrawnAt))).limit(1);
    return s ?? null;
  }

  /**
   * Submitted to production (ERPNext: Work Order submit): refused while its check blocks; a warning needs a reason. The
   * check is frozen as it stood, the card's planned steps with it, and each step becomes its Operation Card
   */
  async submit(ctx: Ctx, id: string, input: { reason?: string | null } = {}) {
    const card = await this.cards.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: only an open Job Card is submitted to production`, 409);
    // Its items' holds (owner 2026-11-17): with the hold order by need date a submitted job comes first, so its submit
    // waits for (and holds back) any posting or approval of those items
    await this.mrs.lockHoldsOfJob(ctx, id);
    const check = await this.check(ctx, id);
    if (check.blocks.length) throw new DomainError(`${card.number} can't be submitted to production. ${check.blocks.join('. ')}`, 409);
    const reason = input.reason?.trim() || null;
    if (check.warnings.length && (!reason || reason.length < MIN_REASON)) {
      throw new DomainError(`Why submit it as it stands? ${check.warnings.join('. ')} (a reason of ${MIN_REASON} characters or more)`, 422);
    }
    const [submission] = await ctx.tx.insert(jobCardSubmissions).values({ tenantId: ctx.tenantId, cardId: id, checks: check.items, warningReason: check.warnings.length ? reason : null, submittedBy: ctx.userId }).returning();
    const plan = await this.plans.of(ctx, await this.cards.get(ctx, id));
    await this.cards.savePlan(ctx, id, plan.operations as unknown as Record<string, unknown>[], plan.blocks);
    for (const o of plan.operations) {
      const opcId = crypto.randomUUID();
      await this.docs.register(ctx, { id: opcId, docType: OPC, companyId: card.companyId, plantId: card.plantId, from: { id, relation: 'operation_card' } });
      await ctx.tx.insert(operationCards).values({
        id: opcId, tenantId: ctx.tenantId, companyId: card.companyId, plantId: card.plantId, cardId: id, submissionId: submission.id,
        seq: o.seq, operation: o.operation, side: o.side, passNo: o.pass, colours: o.colours, sobId: o.sobId, required: o.required, routingStepSeq: o.routingStepSeq,
        machineId: o.workCentreId, machineTypeId: o.outside ? null : o.workCentreTypeId ?? null, outside: o.outside, supplierId: o.supplierId, unitIn: o.unitIn, unitOut: o.unitOut,
        plannedIn: String(o.plannedIn), allowance: String(o.allowance), plannedOut: String(o.plannedOut),
        setupMinutes: o.setupMinutes === null ? null : String(o.setupMinutes), runMinutes: o.runMinutes === null ? null : String(o.runMinutes),
        toolSteps: o.toolSteps, estimates: o.estimates,
        // Production Planning's choices (owner 2026-11-19): its operator and tools, frozen with its order
        plannedOperatorId: o.operatorId ?? null, toolIds: o.toolIds ?? [],
      });
    }
    // What it is planned to cost, frozen now (F10): its cost sheet's planned side
    await this.costs.freeze(ctx, id, submission.id);
    await this.docs.transition(ctx, { id, action: 'submit', ...(reason ? { reason } : {}) });
    // Its Planned Start Date (ERPNext: the Work Order's, now by default): set on Production Planning, else now
    if (!card.plannedStartDate) await this.cards.setPlannedDates(ctx, id, { start: new Date() });
    // Its steps booked on their machines (F12; ERPNext: capacity planning at the Work Order's submit), when the plant says
    // so: what was booked and what was not, with why (bug 1: the steps not booked were thrown away). Off: its Planned End
    // Date worked out on its machines' working time, nothing booked
    const booking = (await this.settings.get<boolean>(ctx, PLAN_ON_SUBMIT, { companyId: card.companyId, plantId: card.plantId })).value !== false
      ? await this.planning.planJob(ctx, id) : (await this.planning.estimateJob(ctx, id), null);
    // Send for material issue (owner 2026-11-17): its material waits for the store as a draft Material Issue
    await this.draftIssue(ctx, id, card.number as string);
    // Its floor items (glue, CMYK, varnish: used on the Production Floor, never issued): what the floor lacks asked of the
    // store as a draft Store → Floor transfer (owner 2026-11-23), when the plant says so
    if ((await this.settings.get<boolean>(ctx, FLOOR_SUPPLY_ON_SUBMIT, { companyId: card.companyId, plantId: card.plantId })).value !== false) {
      await this.opcs.supplyFloorForJob(ctx, id, card.plantId, card.number as string);
    }
    return { ...(await this.job(ctx, id)), plan: booking };
  }

  /**
   * The job's draft Material Issue (owner 2026-11-17: the Work Order's last step makes it; it waits on 2 Issue Material):
   * every approved line of its main MR still to issue, at what it still needs, floor stock left out (used at its step).
   * Issued to the person who sent it until the store changes it. None when nothing is left to issue or a draft waits already
   */
  async draftIssue(ctx: Ctx, id: string, number: string) {
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status === 'approved');
    if (!main) return null;
    if ((await this.docs.flow(ctx, main.id)).some((f) => f.depth === 1 && f.docType === 'MI' && f.status === 'draft')) return null;
    const mr = await this.mrs.get(ctx, main.id);
    const atStep = await this.issues.usedAtStep(ctx, mr);
    const lines = mr.lines.filter((l) => l.decision === 'approved' && l.stillToIssue > 0 && !atStep.has(l.itemId)).map((l) => ({ mrLineId: l.id, quantity: l.stillToIssue, uom: l.uom }));
    if (!lines.length) return null;
    return this.issues.create(ctx, { mrId: mr.id, issuedTo: ctx.userId as string, lines, remarks: `Sent for material issue from ${number}` });
  }

  /** Its Material Issues not issued yet (drafts), cancelled with the reason: the job went back to open */
  private async cancelDraftIssues(ctx: Ctx, id: string, reason: string) {
    for (const m of await this.mrs.ofJob(ctx, id)) {
      for (const f of await this.docs.flow(ctx, m.id)) {
        if (f.depth === 1 && f.docType === 'MI' && f.status === 'draft') await this.issues.cancel(ctx, f.id, reason);
      }
    }
  }

  /**
   * Back to open, with a reason, while nothing has been sent to it: its Operation Cards are cancelled, its submission kept
   * as history. ERPNext cancels a Work Order and amends it; here the same card is open again to correct and submit
   */
  async withdraw(ctx: Ctx, id: string, input: { reason?: string | null }) {
    const card = await this.cards.locked(ctx, id);
    if (!['not_started', 'in_process'].includes(card.status)) throw new DomainError(`${card.number} is ${words(card.status)}: a job goes back to open only before anything is sent to it`, 409);
    const reason = input.reason?.trim() ?? '';
    await this.cards.assertNothingIssued(ctx, card);
    const submission = await this.openSubmission(ctx, id);
    if (submission && await this.opcs.anyEntry(ctx, submission.id)) throw new DomainError(`${card.number} has entries on its Operation Cards: reverse them first`, 409);
    await this.docs.transition(ctx, { id, action: 'withdraw', reason });
    await this.cancelDraftIssues(ctx, id, `${card.number} back to open: ${reason}`);
    if (submission) {
      await ctx.tx.update(jobCardSubmissions).set({ withdrawnBy: ctx.userId, withdrawnAt: new Date(), withdrawReason: reason }).where(eq(jobCardSubmissions.id, submission.id));
      for (const o of await ctx.tx.select({ id: operationCards.id }).from(operationCards).where(eq(operationCards.submissionId, submission.id))) {
        await this.docs.transition(ctx, { id: o.id, action: 'cancel', reason: `${card.number} back to open: ${reason}` });
      }
    }
    // Its steps are no more: no Planned End Date until it is submitted again
    await this.cards.setPlannedDates(ctx, id, { end: null });
    return this.job(ctx, id);
  }

  /** Stopped with a reason (ERPNext: Stop): no material goes to it and none of its steps is entered until it is opened again */
  async stop(ctx: Ctx, id: string, input: { reason?: string | null }) {
    const card = await this.cards.locked(ctx, id);
    const reason = input.reason?.trim() ?? '';
    await this.docs.transition(ctx, { id, action: 'stop', reason });
    // What its MRs hold is freed while it is stopped (ERPNext: the reservation released at Stopped)
    const { stillHolding } = await this.holds.release(ctx, id, 'stopped', `${card.number} stopped: ${reason}`);
    // Its machines freed meanwhile (owner 2026-12-01, bug 6: a stopped job kept its bookings), unless the plant says not
    if (await this.stopReleases(ctx, card)) await this.planning.release(ctx, id, `Released: ${card.number} is stopped (${reason})`);
    return { ...(await this.job(ctx, id)), stillHolding };
  }

  /** Whether its Stop releases its bookings (and its Re-open books them again): the setting, with capacity planning on */
  private async stopReleases(ctx: Ctx, card: { companyId: string; plantId: string }) {
    const at = { companyId: card.companyId, plantId: card.plantId };
    return (await this.settings.get<boolean>(ctx, STOP_RELEASES_BOOKINGS, at)).value !== false && (await this.settings.get<boolean>(ctx, PLAN_ON_SUBMIT, at)).value !== false;
  }

  /**
   * Opened again (ERPNext: Re-open): back where it was before it stopped, in process when material went to it. Its stop
   * released its bookings: its steps not started are booked again, from now or its Planned Start Date
   */
  async reopen(ctx: Ctx, id: string) {
    const card = await this.cards.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen' });
    await this.holds.restore(ctx, id, 'stopped', `${card.number} opened again`);
    if (await this.cards.anythingIssued(ctx, id)) await this.docs.transition(ctx, { id, action: 'start' });
    const plan = await this.stopReleases(ctx, card) ? await this.planning.planJob(ctx, id) : null;
    return { ...(await this.job(ctx, id)), plan };
  }

  /** Its Planned Start Date changed (ERPNext: the Work Order's): once submitted, its steps not started are booked anew from it */
  async setPlannedStart(ctx: Ctx, id: string, input: { plannedStartDate?: string | null }) {
    await this.cards.locked(ctx, id);
    const { plan } = await this.planning.setPlannedStart(ctx, id, input);
    return { ...(await this.job(ctx, id)), plan };
  }

  /**
   * Everything still in its work in process back to the store (or quarantine) with a reason (F8; ERPNext: Return
   * Components, on a job in process, completed or closed): each lot on the issue slip it came on, its MR line asking it
   * again while the job goes on. A completed or closed job's MRs hold nothing again; a closed one's frozen figures take
   * the return. A stopped job takes none (ERPNext: no entry against a stopped Work Order)
   */
  async returnLeftovers(ctx: Ctx, id: string, input: { reason?: string | null; returnTo?: 'stock' | 'quarantine'; returnDate?: string | null }, actor?: Principal) {
    const card = await this.cards.locked(ctx, id);
    if (!['in_process', 'completed', 'closed'].includes(card.status)) throw new DomainError(`${card.number} is ${words(card.status)}: its leftovers go back while it is in process, completed or closed`, 409);
    const mrIds = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status !== 'cancelled').map((m) => m.id);
    // A stock posting: the one asking needs the right to post stock at the plant too (as a return on the issue slip)
    const returned = await this.issues.returnFromWip(ctx, id, mrIds, input, actor);
    await this.audit.event(ctx, { docType: JC, docId: id, kind: 'leftovers', reason: input.reason ?? null, meta: { returnTo: input.returnTo ?? 'stock' }, text: `returned its leftovers to ${input.returnTo === 'quarantine' ? 'quarantine' : 'the store'}` });
    if (card.status !== 'in_process') {
      // An MR the return made unfulfilled would hold again for a job that is done: freed
      await this.holds.release(ctx, id, card.status === 'closed' ? 'closed' : 'completed', `${card.number} ${card.status}: leftovers returned`);
      // Closed (plan.txt 2026-12-20): the pieces stay as they stood at the close; only what went back changes its material figures
      if (card.status === 'closed') {
        const live = and(eq(jobCardClosures.cardId, id), isNull(jobCardClosures.reopenedAt));
        const [closure] = await ctx.tx.select({ figures: jobCardClosures.figures }).from(jobCardClosures).where(live);
        if (closure) {
          const now = await this.figuresOf(ctx, id);
          const f = closure.figures;
          const total = q2(Math.max(0, now.materialUsed + f.operating - (f.scrap ?? 0)));
          await ctx.tx.update(jobCardClosures).set({ figures: { ...f, materialReturned: now.materialReturned, materialUsed: now.materialUsed, total, perPiece: f.received > 0 ? q4(total / f.received) : 0 } }).where(live);
        }
      }
    }
    return { ...(await this.job(ctx, id)), returned };
  }

  /**
   * How far it is (ERPNext: the Work Order's produced, process loss, actual start and end dates): its pieces received,
   * what its last receipt found short, its first run or entry on a step, and once done its last receipt
   */
  private async progressOf(ctx: Ctx, id: string, status: string) {
    const form = await this.receipts.finishForm(ctx, id);
    const [t] = (await ctx.tx.execute<{ first_entry: Date | null; first_run: Date | null; last_receipt: Date | null }>(sql`
      select (select min(e.created_at) from operation_card_rows e join operation_cards o on o.id = e.card_id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null where o.card_id = ${id} and e.reversed_at is null) as first_entry,
        (select min(x.started_at) from operation_card_timers x join operation_cards o on o.id = x.opc_id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null where o.card_id = ${id}) as first_run,
        (select max(r.created_at) from production_receipts r join documents d on d.id = r.id where r.card_id = ${id} and d.status <> 'cancelled') as last_receipt`)).rows;
    const starts = [t.first_entry, t.first_run].filter(Boolean).map((d) => new Date(d as Date).getTime());
    const actualStart = starts.length ? new Date(Math.min(...starts)) : null;
    const actualEnd = ['completed', 'closed'].includes(status) && t.last_receipt ? new Date(t.last_receipt) : null;
    return { received: form.received, toMake: form.toMake, processLoss: form.processLoss, actualStart, actualEnd, leadMinutes: actualStart && actualEnd ? Math.max(0, Math.round((actualEnd.getTime() - actualStart.getTime()) / 60000)) : null };
  }

  /**
   * The job's Pick List (Q3; ERPNext: Pick List from a Work Order, purpose Material Transfer for Manufacture): what its
   * approved MRs still issue, its main MR first, where each is picked from, by bin, and what is short
   */
  async pickList(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    const mrs = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status === 'approved').sort((a, b) => Number(b.mrType === 'job') - Number(a.mrType === 'job'));
    const list = await this.issues.pickList(ctx, mrs.map((m) => m.id));
    const [company] = (await ctx.tx.execute<{ time_zone: string }>(sql`select time_zone from companies where id = ${card.companyId}`)).rows;
    return { job: { id, number: card.number, status: card.status }, ...list, today: list.today ?? new Date().toLocaleDateString('en-CA', { timeZone: company?.time_zone ?? DEFAULT_TIME_ZONE }) };
  }

  /** The job's figures now, as its close freezes them */
  async figuresOf(ctx: Ctx, id: string): Promise<ClosureFigures> {
    const form = await this.receipts.finishForm(ctx, id);
    const qc = await this.qcOf(ctx, id);
    const moves = (await ctx.tx.execute<{ movement_type: string; value: string }>(sql`
      select m.movement_type, coalesce(sum(m.value), 0) as value from stock_movements m join storage_locations l on l.id = m.storage_location_id
      where l.kind = 'wip' and m.special_stock = 'job' and m.special_ref = ${id} group by m.movement_type`)).rows;
    const at = (type: string) => Number(moves.find((m) => m.movement_type === type)?.value ?? 0);
    const cost = await this.receipts.costOf(ctx, id);
    const total = q4(Math.max(0, cost.material + cost.operating - cost.scrap));
    return {
      toMake: form.toMake, received: form.received, accepted: qc.accepted, rejected: qc.rejected,
      materialIssued: q2(at('issue_to_job')), materialReturned: q2(-at('return_from_job')), materialUsed: q2(cost.material), operating: q2(cost.operating), scrap: q2(cost.scrap),
      total: q2(total), perPiece: form.received > 0 ? q4(total / form.received) : 0,
    };
  }

  /** What stops its Close now, and what the Close will do: the Operation Cards it cancels, the MRs whose holds it frees */
  async closeCheck(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    const blocks: string[] = [];
    // A completed job is closed too, after this same check (owner 2026-12-14): a submitted one ends short
    if (card.status !== 'completed' && !CLOSABLE.includes(card.status)) blocks.push(`${card.number} is ${words(card.status)}: a job is closed once it is submitted to production`);
    const operations = await this.operationsOf(ctx, id);
    const running = operations.filter((o) => o.status === 'work_in_progress' || o.status === 'on_hold');
    if (running.length) blocks.push(`${running.map((o) => o.number).join(', ')} ${them(running.length, 'is', 'are')} in progress, not completed: finish ${them(running.length, 'it', 'them')} with a final entry, or reverse ${them(running.length, 'its', 'their')} entries`);
    const out = (await ctx.tx.execute<{ number: string }>(sql`
      select d.number from job_work_challans c join documents d on d.id = c.id where c.card_id = ${id} and d.status in ('sent', 'partly_received') order by d.number`)).rows.map((r) => r.number);
    if (out.length) blocks.push(`Its work is still at the job worker on ${out.join(', ')}: record ${them(out.length, 'its', 'their')} inward first`);
    // Audit 2026-12-13 (the PDF's "resolve open QC, rework, vendor balances before closure"): what came back and still
    // waits for its QC or a Rejection Note, and challans drafted (a rework promised) but never sent or cancelled
    const loose = (await ctx.tx.execute<{ kind: string; number: string }>(sql`
      select 'draft' as kind, d.number from job_work_challans c join documents d on d.id = c.id where c.card_id = ${id} and d.status = 'draft'
      union all select 'qc', d.number from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
        where c.card_id = ${id} and w.cancelled_at is null and w.qc_status = 'pending'
      union all select 'note', d.number from job_work_inwards w join job_work_challans c on c.id = w.challan_id join documents d on d.id = c.id
        where c.card_id = ${id} and w.cancelled_at is null and w.rejected_as = 'hold' and not exists (select 1 from rejection_notes n join documents nd on nd.id = n.id
          where n.challan_id = w.challan_id and n.inward_no = w.inward_no and nd.status = 'submitted')
      order by 2`)).rows;
    const of = (k: string) => [...new Set(loose.filter((r) => r.kind === k).map((r) => r.number))];
    if (of('qc').length) blocks.push(`What came back on ${of('qc').join(', ')} waits for its QC: inspect it first`);
    if (of('note').length) blocks.push(`Rejected pieces on ${of('note').join(', ')} wait for a Rejection Note's decision (rework, scrap or waste): submit it first`);
    if (of('draft').length) blocks.push(`${of('draft').join(', ')} ${them(of('draft').length, 'is a draft', 'are drafts')}: send or cancel ${them(of('draft').length, 'it', 'them')} first`);
    const submission = await this.openSubmission(ctx, id);
    const steps = submission ? await this.opcs.stepsOf(ctx, submission.id) : [];
    // QC by quantity (owner 2026-12-13): pieces still to inspect (Stop: they have not gone on), rejected waiting for a note
    const heldSteps = steps.filter((s) => (s.checkBy === 'quantity' ? s.toInspect > 0 && (s.passed ?? 0) <= s.inspected.accepted : s.held && s.good > 0));
    if (heldSteps.length) {
      const names = heldSteps.map((s) => operations.find((o) => o.id === s.id)?.number ?? '').filter(Boolean);
      blocks.push(`What ${names.join(', ')} made waits for ${them(names.length, 'its', 'their')} in-process QC check: accept or reject it first`);
    }
    const onHold = steps.filter((s) => (s.onHold ?? 0) > 0).map((s) => operations.find((o) => o.id === s.id)?.number ?? '').filter(Boolean);
    if (onHold.length) blocks.push(`Part of what ${onHold.join(', ')} made is on quality hold: decide the hold first (accept or reject the held pieces)`);
    const undecided = steps.filter((s) => s.rejectedWaiting > 0).map((s) => operations.find((o) => o.id === s.id)?.number ?? '').filter(Boolean);
    if (undecided.length) blocks.push(`What the in-process check rejected or put in rework on ${undecided.join(', ')} waits: Start rework, or a Rejection Note's decision (scrap or waste)`);
    const waiting = (await ctx.tx.execute<{ number: string }>(sql`
      select d.number from production_receipts r join documents d on d.id = r.id
      where r.card_id = ${id} and d.status = 'posted' and (r.receipt_doc_id is not null or r.extra_doc_id is not null)
        and exists (select 1 from stock_movements m where m.material_doc_id in (r.receipt_doc_id, r.extra_doc_id) and m.stock_type = 'quality')
        and not exists (select 1 from fg_quality_checks c join documents cd on cd.id = c.id where c.receipt_id = r.id and cd.status <> 'cancelled')
      order by d.number`)).rows.map((r) => r.number);
    if (waiting.length) blocks.push(`${waiting.join(', ')} ${them(waiting.length, 'waits', 'wait')} for ${them(waiting.length, 'its', 'their')} QC: inspect ${them(waiting.length, 'it', 'them')} first (FG Quality Checks)`);
    // Final QC's hold (owner 2026-12-20): pieces a check put on hold wait for Decide hold
    const fgHeld = (await ctx.tx.execute<{ number: string; q: string }>(sql`
      select d.number, sum(l.held) as q from fg_quality_checks c join documents d on d.id = c.id and d.status <> 'cancelled' join fg_quality_check_lines l on l.check_id = c.id
      where c.card_id = ${id} and l.held > 0 and l.hold_decided_at is null group by d.number order by d.number`)).rows;
    if (fgHeld.length) blocks.push(`${fgHeld.map((h) => `${Number(h.q)} pieces on ${h.number}`).join(', ')} ${them(fgHeld.length, 'is', 'are')} on hold at final QC: Decide hold first`);
    // Owner 2026-12-14 (the flowchart's Final QC → Available Finished Goods before the closure): its packs on hold, the
    // pieces its FG Quality Checks rejected still blocked (not reworked, written off or released), its open Loss Claims
    const packs = (await ctx.tx.execute<{ code: string; quantity: string }>(sql`
      select code, quantity from fg_packs where card_id = ${id} and held order by code`)).rows;
    if (packs.length) blocks.push(`${packs.length === 1 ? `Pack ${packs[0].code} is` : `Packs ${packs.map((p) => p.code).join(', ')} are`} on hold: release ${them(packs.length, 'it', 'them')} or take ${them(packs.length, 'its', 'their')} pieces out of stock first (Production Receipt › Packs)`);
    const heldPieces = packs.reduce((t, p) => t + Number(p.quantity), 0);
    const [blockedFg] = (await ctx.tx.execute<{ quantity: string | null }>(sql`
      select sum(b.quantity) as quantity from stock_balances b
      where b.special_stock = 'order' and b.stock_type = 'blocked' and b.quantity > 0
        and (b.item_id, b.batch, b.special_ref) in (select m.item_id, m.batch, m.special_ref from stock_movements m join production_receipts r on m.material_doc_id in (r.receipt_doc_id, r.extra_doc_id)
          join documents rd on rd.id = r.id where r.card_id = ${id} and rd.status = 'posted')`)).rows;
    const rejectedFg = Math.round((Number(blockedFg?.quantity ?? 0) - heldPieces) * 1000) / 1000;
    if (rejectedFg > 0) blocks.push(`${rejectedFg} of its finished pieces are blocked (rejected by FG QC): rework, write off or release them first (Finished Goods Stock)`);
    const claims = (await ctx.tx.execute<{ number: string }>(sql`
      select d.number from loss_claims l join documents d on d.id = l.id where l.card_id = ${id} and d.status in ('draft', 'submitted') order by d.number`)).rows.map((r) => r.number);
    if (claims.length) blocks.push(`Loss ${them(claims.length, 'Claim', 'Claims')} ${claims.join(', ')} ${them(claims.length, 'is', 'are')} not settled: settle or cancel ${them(claims.length, 'it', 'them')} first`);
    if (card.status !== 'completed') {
      const form = await this.receipts.finishForm(ctx, id);
      const notIn = form.rows.filter((r) => !r.stopped && r.made > r.received);
      if (notIn.length) blocks.push(`Its last step gave pieces not received yet (${notIn.map((r) => `${r.productName}: ${r.made - r.received}`).join(', ')}): receive them first (Finish)`);
    }
    const jobMrs = await this.mrs.ofJob(ctx, id);
    // What its work in process still holds stays there: returned after the close (ERPNext: Return Components). The
    // paper its steps printed or wasted is used by the close (owner 2026-12-12): only the blank sheets stay
    const usedAtClose = new Map<string, number>();
    for (const u of await this.receipts.paperUsedAtClose(ctx, id)) usedAtClose.set(`${u.itemId}|${u.batch}`, (usedAtClose.get(`${u.itemId}|${u.batch}`) ?? 0) + u.take);
    const wip = (await this.wipOf(ctx, id)).map((w) => ({ ...w, quantity: Math.round((w.quantity - (usedAtClose.get(`${w.itemId}|${w.batch}`) ?? 0)) * 1000) / 1000 })).filter((w) => w.quantity > 0);
    if (wip.length && (await this.settings.get<boolean>(ctx, CLOSE_NEEDS_LEFTOVERS_BACK, { companyId: card.companyId, plantId: card.plantId })).value !== false) {
      blocks.push(`Its work in process still holds ${wip.map((w) => `${w.quantity} ${w.uom} ${w.itemName}${w.batch ? ` (batch ${w.batch})` : ''} at ${w.locationName}`).join(', ')}: send them back first (Status › Return Components)`);
    }
    // Each outstanding item with the documents it names (owner 2026-12-20, plan.txt step 32: "the user should be able to
    // open each outstanding document directly"): the numbers in its words, as documents of this tenant
    const named = [...new Set(blocks.flatMap((b) => b.match(/\b[A-Z]{2,5}(?:-[A-Z]{2,5})?-\d{4}(?:-\d{2})?-\d{4,6}\b/g) ?? []))];
    const found = named.length ? (await ctx.tx.execute<{ id: string; number: string; doc_type: string }>(sql`
      select id, number, doc_type from documents where number in ${named} and plant_id is not distinct from ${card.plantId}`)).rows : [];
    const blockLinks = blocks.map((text) => ({ text, docs: found.filter((d) => text.includes(d.number)).map((d) => ({ id: d.id, number: d.number, docType: d.doc_type })) }));
    return {
      jobCardId: id, number: card.number, status: card.status, blocks, blockLinks,
      leftovers: wip.map((w) => `${w.quantity} ${w.uom} ${w.itemName}${w.batch ? ` (${w.batch})` : ''}`),
      cancels: operations.filter((o) => o.status === 'open').map((o) => o.number as string),
      frees: jobMrs.filter((m) => m.status === 'approved').map((m) => m.number as string),
      // Asked for it and not approved yet (owner 2026-12-22): a closed job needs no more material, so Close cancels them
      cancelsMrs: jobMrs.filter(leftoverAsk).map((m) => m.number as string),
      figures: await this.figuresOf(ctx, id),
    };
  }

  /**
   * Closed with a reason (F8; ERPNext: Close): refused while its check blocks. Its untouched Operation Cards are cancelled,
   * what its MRs still hold is freed (closed), and its figures are frozen as they stand. Nothing more goes to it, comes
   * from it or changes on it until it is re-opened
   */
  async close(ctx: Ctx, id: string, input: { reason?: string | null }) {
    const card = await this.cards.locked(ctx, id);
    // A completed job is closed without a why (it is done; the check is the point), a submitted one ends short and says why
    const done = card.status === 'completed';
    const reason = input.reason?.trim() || (done ? 'Finished: received, checked and settled' : '');
    if (reason.length < MIN_REASON) throw new DomainError(`Say why ${card.number} is closed (at least ${MIN_REASON} characters)`, 422);
    const check = await this.closeCheck(ctx, id);
    if (check.blocks.length) throw new DomainError(`${card.number} can't be closed. ${check.blocks.join('. ')}`, 409);
    await this.docs.transition(ctx, { id, action: done ? 'close_done' : 'close', reason });
    const why = `${card.number} closed: ${reason}`;
    const cancelledOpcIds: string[] = [];
    for (const o of (await this.operationsOf(ctx, id)).filter((x) => x.status === 'open')) {
      await this.docs.transition(ctx, { id: o.id, action: 'cancel', reason: why });
      cancelledOpcIds.push(o.id);
    }
    const freedMrIds: string[] = [];
    // An MR still buying for it (an open RFQ or purchase order) keeps what it holds: said, not refused
    const stillHolding: string[] = [];
    for (const m of (await this.mrs.ofJob(ctx, id)).filter((x) => x.status === 'approved')) {
      await this.mrs.lock(ctx, m.id);
      try {
        await this.docs.transition(ctx, { id: m.id, action: 'close', reason: why });
        freedMrIds.push(m.id);
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        stillHolding.push(`${m.number}: ${e.message}`);
      }
    }
    // Its asks not approved yet (an Ask more material draft, a wastage MR in review) are cancelled with it (owner
    // 2026-12-22): a closed job takes no more material. Its main MR is not one of them (its own guard keeps it)
    for (const m of (await this.mrs.ofJob(ctx, id)).filter(leftoverAsk)) await this.mrs.cancel(ctx, m.id, why);
    // The paper its steps used goes out of its work in process with the close; its figures as they then stand
    const closureId = crypto.randomUUID();
    await this.receipts.useAtClose(ctx, id, closureId, card.number as string);
    await ctx.tx.insert(jobCardClosures).values({ id: closureId, tenantId: ctx.tenantId, cardId: id, fromStatus: card.status, reason, figures: await this.figuresOf(ctx, id), freedMrIds, cancelledOpcIds, closedBy: ctx.userId });
    return { ...(await this.job(ctx, id)), stillHolding };
  }

  /**
   * Re-opened with a reason, only where the plant allows it (setting manufacturing.reopen_closed, off: ERPNext's way, a
   * closed Work Order can't be resumed): completed again when it closed completed (a close before 2026-11-15), else
   * stopped (opened again from there as any stopped job). The MRs its close freed hold again and its cancelled Operation
   * Cards are open again
   */
  async reopenClosed(ctx: Ctx, id: string, input: { reason?: string | null }) {
    const card = await this.cards.locked(ctx, id);
    if (card.status !== 'closed') throw new DomainError(`${card.number} is ${words(card.status)}: only a closed job is re-opened`, 409);
    if ((await this.settings.get<boolean>(ctx, REOPEN_CLOSED, { companyId: card.companyId, plantId: card.plantId })).value !== true) {
      throw new DomainError(`${card.number} is closed: a closed job is not re-opened. The setting Re-open closed jobs (System Settings › Production) allows it`, 409);
    }
    const reason = input.reason?.trim() ?? '';
    if (reason.length < MIN_REASON) throw new DomainError(`Say why ${card.number} is re-opened (at least ${MIN_REASON} characters)`, 422);
    const [closure] = await ctx.tx.select().from(jobCardClosures).where(and(eq(jobCardClosures.cardId, id), isNull(jobCardClosures.reopenedAt))).limit(1);
    await this.docs.transition(ctx, { id, action: closure?.fromStatus === 'completed' ? 'unclose_completed' : 'unclose', reason });
    const why = `${card.number} re-opened: ${reason}`;
    if (closure) await this.receipts.undoCloseUse(ctx, closure.id, why);
    for (const mrId of closure?.freedMrIds ?? []) {
      await this.mrs.lock(ctx, mrId);
      if ((await this.docs.get(ctx, mrId)).status === 'closed') await this.docs.transition(ctx, { id: mrId, action: 'reopen', reason: why });
    }
    for (const opcId of closure?.cancelledOpcIds ?? []) await this.docs.transition(ctx, { id: opcId, action: 'restore', reason: why });
    await this.holds.restore(ctx, id, 'closed', why);
    if (closure) await ctx.tx.update(jobCardClosures).set({ reopenedBy: ctx.userId, reopenedAt: new Date(), reopenReason: reason }).where(eq(jobCardClosures.id, closure.id));
    return this.job(ctx, id);
  }

  /** Its standing close: when, by whom, why, from which status, its frozen figures */
  private async closureOf(ctx: Ctx, cardId: string) {
    const [c] = await ctx.tx.select({ c: jobCardClosures, by: users.name }).from(jobCardClosures).leftJoin(users, eq(users.id, jobCardClosures.closedBy))
      .where(and(eq(jobCardClosures.cardId, cardId), isNull(jobCardClosures.reopenedAt))).limit(1);
    return c ? { at: c.c.closedAt, by: c.by ?? null, reason: c.c.reason, fromStatus: c.c.fromStatus, figures: c.c.figures } : null;
  }

  /** The job's Operation Cards, in their order, with their machines and statuses */
  async operationsOf(ctx: Ctx, cardId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const submission = await this.openSubmission(ctx, cardId);
    if (!submission) return [];
    const rows = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name, machineTypeName: machineTypes.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId)).leftJoin(machineTypes, eq(machineTypes.id, operationCards.machineTypeId))
      .where(eq(operationCards.submissionId, submission.id)).orderBy(asc(operationCards.seq));
    const sobNumbers = await this.sobNumbers(ctx, rows.map((r) => r.op.sobId).filter((x): x is string => !!x));
    return rows.map(({ op, number, status, machineName, machineTypeName }) => ({
      // F11: a step of the plan, a corrective card or a rework card
      kind: op.kind, correctsId: op.correctsId,
      // F12: booked on its machine from-to; why it is not booked (0235), its Workstation Type when booked by type
      plannedStart: op.plannedStart, plannedEnd: op.plannedEnd, bookingNote: op.plannedStart ? null : op.bookingNote,
      machineTypeId: op.machineTypeId, machineTypeName: machineTypeName ?? null,
      id: op.id, number, status, seq: op.seq, operation: op.operation, label: kinds.label(op.operation), side: op.side, passNo: op.passNo,
      colours: op.colours, sobId: op.sobId, sobNumber: op.sobId ? sobNumbers.get(op.sobId) ?? null : null, required: op.required,
      machineId: op.machineId, machineName, outside: op.outside, unitIn: op.unitIn, unitOut: op.unitOut,
      plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut), setupMinutes: num(op.setupMinutes), runMinutes: num(op.runMinutes),
    }));
  }

  private async sobNumbers(ctx: Ctx, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, [...new Set(ids)]));
    return new Map(rows.map((r) => [r.id, r.number as string]));
  }

  /** Why it is stopped: the reason given when it stopped (its latest stop) */
  private async stoppedWhy(ctx: Ctx, cardId: string) {
    const [r] = await ctx.tx.select({ reason: changeLog.reason, at: changeLog.at, by: users.name }).from(changeLog).leftJoin(users, eq(users.id, changeLog.userId))
      .where(and(eq(changeLog.docId, cardId), eq(changeLog.action, 'transition'), sql`${changeLog.changes}::text like '%"stopped"%'`)).orderBy(desc(changeLog.seq)).limit(1);
    return r ?? null;
  }

  /** What is in the job's work in process now (manufacturing F3: issued into it, not used yet), per item and batch */
  async wipOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, batch: stockBalances.batch, quantity: stockBalances.quantity, value: stockBalances.value, locationName: storageLocations.name })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, cardId), sql`${stockBalances.quantity} > 0`))
      .orderBy(asc(items.name), asc(stockBalances.batch));
    return rows.map((r) => ({ ...r, quantity: Number(r.quantity), value: Number(r.value) }));
  }

  /** The job's FG Quality Checks, newest first, with what each accepted and rejected */
  private async qcOf(ctx: Ctx, cardId: string) {
    const rows = (await ctx.tx.execute<{ id: string; number: string; status: string; accepted: string; rejected: string; rework: string; on_hold: string }>(sql`
      select c.id, d.number, d.status, coalesce(sum(l.accepted), 0) as accepted, coalesce(sum(l.rejected), 0) as rejected, coalesce(sum(l.rework), 0) as rework,
        coalesce(sum(l.held) filter (where l.hold_decided_at is null), 0) as on_hold
      from fg_quality_checks c join documents d on d.id = c.id left join fg_quality_check_lines l on l.check_id = c.id
      where c.card_id = ${cardId} group by c.id, d.number, d.status, c.created_at order by c.created_at desc`)).rows;
    const live = rows.filter((r) => r.status !== 'cancelled');
    return {
      checks: rows.map((r) => ({ id: r.id, number: r.number, status: r.status, accepted: Number(r.accepted), rejected: Number(r.rejected), rework: Number(r.rework), onHold: Number(r.on_hold) })),
      accepted: live.reduce((t, r) => t + Number(r.accepted), 0), rejected: live.reduce((t, r) => t + Number(r.rejected), 0),
      rework: live.reduce((t, r) => t + Number(r.rework), 0), onHold: live.reduce((t, r) => t + Number(r.on_hold), 0),
    };
  }

  /**
   * Its planned dates (ERPNext: the Work Order's Planned Start Date, Planned End Date and Expected Delivery Date, the
   * earliest delivery of its orders) and, when the end is after the delivery day, the words that it will finish late
   */
  private async datesOf(ctx: Ctx, card: Card) {
    const expectedDeliveryDate = (await this.cards.deliveryOf(ctx, [card.id as string])).get(card.id as string) ?? null;
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, card.companyId)).limit(1);
    const tz = company?.timeZone ?? DEFAULT_TIME_ZONE;
    const end = card.plannedEndDate ?? null;
    const late = !!end && !!expectedDeliveryDate && end.getTime() > endOfLocalDay(expectedDeliveryDate, tz).getTime();
    // Its priority on the floor (owner 2026-12-02), why and who set it last
    const [p] = await ctx.tx.select({ priority: jobCards.priority, reason: jobCards.priorityReason, at: jobCards.prioritySetAt,
      by: sql<string | null>`(select coalesce(u.name, u.user_name) from users u where u.id = ${qualified(jobCards.prioritySetBy)})` })
      .from(jobCards).where(eq(jobCards.id, card.id as string)).limit(1);
    return {
      priority: p?.priority ?? 'normal', priorityReason: p?.reason ?? null, prioritySetAt: p?.at ?? null, prioritySetBy: p?.by ?? null,
      plannedStartDate: card.plannedStartDate ?? null, plannedEndDate: end, expectedDeliveryDate,
      plannedStartLocal: card.plannedStartDate ? toLocalDateTime(card.plannedStartDate, tz) : null,
      lateWarning: late ? `Planned End Date ${toLocalDateTime(end as Date, tz).replace('T', ' ')} is after the Expected Delivery Date ${expectedDeliveryDate}: the job will be late` : null,
    };
  }

  /**
   * The Operations grid (ERPNext: the Work Order's operations): each Operation Card with its Workstation, its status in
   * ERPNext's words, what it completed and lost, what is pending, its booking (or why it is not booked), its planned
   * minutes and its actual start and end
   */
  private async operationRowsOf(ctx: Ctx, operations: Awaited<ReturnType<ProductionJobService['operationsOf']>>, lane: Awaited<ReturnType<OperationCardService['lane']>>) {
    if (!operations.length) return [];
    const ids = operations.map((o) => o.id);
    const actual = new Map((await ctx.tx.execute<{ id: string; actual_start: Date | null; actual_end: Date | null; minutes: string; waste: string; not_accounted: string; qc_lost: string }>(sql`
      select o.id,
        least((select min(t.started_at) from operation_card_timers t where t.opc_id = o.id), (select min(r.created_at) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null)) as actual_start,
        (select max(r.created_at) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null and r.final) as actual_end,
        (select coalesce(sum(coalesce(r.make_ready_minutes, 0) + coalesce(r.running_minutes, 0)), 0) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null) as minutes,
        (select coalesce(sum(r.waste), 0) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null) as waste,
        (select coalesce(sum(r.not_accounted), 0) from operation_card_rows r where r.card_id = o.id and r.reversed_at is null) as not_accounted,
        -- What an in-house Rejection Note scrapped or threw away (owner 2026-12-13): made at the step, lost at its check
        (select coalesce(sum(n.scrap + n.waste), 0) from rejection_notes n join documents nd on nd.id = n.id where n.opc_id = o.id and n.check_id is not null and nd.status = 'submitted') as qc_lost
      from operation_cards o where o.id in ${ids}`)).rows.map((r) => [r.id, r]));
    const STATUS: Record<string, string> = { open: 'Pending', work_in_progress: 'Work in Progress', on_hold: 'Work in Progress', completed: 'Completed', cancelled: 'Cancelled' };
    return operations.map((o) => {
      const a = actual.get(o.id);
      const l = lane.find((x) => x.id === o.id);
      const qcLost = Number(a?.qc_lost ?? 0);
      const completed = Math.max(0, (l?.good ?? 0) - qcLost);
      const loss = Number(a?.waste ?? 0) + Number(a?.not_accounted ?? 0) + qcLost;
      const taken = l?.taken ?? completed + loss;
      return {
        id: o.id, number: o.number, operation: o.label, side: o.side, workstation: o.machineName ?? (o.outside ? 'Job worker' : null), workstationType: o.machineTypeName,
        status: STATUS[o.status] ?? o.status, rawStatus: o.status, unit: o.unitIn,
        completedQty: completed, processLossQty: q2(loss), pendingQty: o.status === 'completed' || o.status === 'cancelled' ? 0 : q2(Math.max(0, o.plannedIn - taken)),
        plannedStartTime: o.plannedStart, plannedEndTime: o.plannedEnd, bookingNote: o.bookingNote,
        timeInMins: Math.round((o.setupMinutes ?? 0) + (o.runMinutes ?? 0)), actualOperationTime: Math.round(Number(a?.minutes ?? 0)),
        actualStartTime: a?.actual_start ?? null, actualEndTime: o.status === 'completed' ? a?.actual_end ?? null : null,
      };
    });
  }

  /**
   * The Required Items grid (ERPNext: the Work Order's required items), per item of its MRs: what it needs (approved, or
   * asked while not decided), what went to the job (Transferred Qty), what its steps used (Consumed Qty), what came
   * back (Returned Qty) and what the plant's store has now (Available Qty at Source Warehouse; a floor item: the
   * Production Floor's). A floor item is used at its step as it is issued
   */
  private async requiredItemsOf(ctx: Ctx, card: Card, jobMrs: Awaited<ReturnType<MrService['ofJob']>>) {
    const live = jobMrs.filter((m) => m.status !== 'cancelled');
    if (!live.length) return [];
    const lines = (await Promise.all(live.map((m) => this.mrs.get(ctx, m.id)))).flatMap((m) => m.lines.filter((l) => l.decision !== 'rejected'));
    if (!lines.length) return [];
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const moves = (await ctx.tx.execute<{ item_id: string; movement_type: string; q: string }>(sql`
      select m.item_id, m.movement_type, coalesce(sum(m.quantity), 0) as q from stock_movements m join storage_locations l on l.id = m.storage_location_id
      where l.kind = 'wip' and m.special_stock = 'job' and m.special_ref = ${card.id} group by m.item_id, m.movement_type`)).rows;
    const facts = (await ctx.tx.execute<{ id: string; section: string; store: string; floor: string }>(sql`
      select i.id, i.stock_section as section,
        (select coalesce(sum(b.quantity), 0) from stock_balances b join storage_locations l on l.id = b.storage_location_id
          where b.item_id = i.id and l.plant_id = ${card.plantId} and l.kind = 'store' and b.stock_type = 'unrestricted' and b.special_stock = '') as store,
        (select coalesce(sum(b.quantity), 0) from stock_balances b join storage_locations l on l.id = b.storage_location_id
          where b.item_id = i.id and l.plant_id = ${card.plantId} and l.kind = 'production' and b.stock_type = 'unrestricted' and b.special_stock = '') as floor
      from items i where i.id in ${itemIds}`)).rows;
    const at = (itemId: string, type: string) => Number(moves.find((m) => m.item_id === itemId && m.movement_type === type)?.q ?? 0);
    return itemIds.map((itemId) => {
      const mine = lines.filter((l) => l.itemId === itemId);
      const f = facts.find((x) => x.id === itemId);
      const floor = f?.section === 'floor';
      const required = q4(mine.reduce((t, l) => t + (l.decision === 'approved' ? l.approvedQty ?? l.quantity : l.quantity), 0));
      const issued = q4(mine.reduce((t, l) => t + l.issuedQty, 0));
      const transferred = floor ? issued : q4(at(itemId, 'issue_to_job'));
      return {
        itemId, itemCode: mine[0].itemCode, itemName: mine[0].itemName, uom: mine[0].uom, requiredQty: required, transferredQty: transferred,
        consumedQty: floor ? issued : q4(-at(itemId, 'used_by_job')), returnedQty: floor ? 0 : q4(-at(itemId, 'return_from_job')),
        availableQtyAtSourceWarehouse: q4(Number(floor ? f?.floor ?? 0 : f?.store ?? 0)), sourceWarehouse: floor ? 'Production Floor' : 'Store',
      };
    });
  }

  /** One job as the Production Jobs page shows it: its figures, its check (frozen once submitted, and now), its Operation Cards, its material */
  async job(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    const submission = await this.openSubmission(ctx, id);
    const [submitter] = submission?.submittedBy ? await ctx.tx.select({ name: users.name }).from(users).where(eq(users.id, submission.submittedBy)).limit(1) : [];
    const operations = await this.operationsOf(ctx, id);
    const jobMrs = await this.mrs.ofJob(ctx, id);
    const issues = jobMrs.length ? await ctx.tx.select({ id: materialIssues.id, number: documents.number, status: documents.status }).from(materialIssues)
      .innerJoin(documents, eq(documents.id, materialIssues.id)).where(and(inArray(materialIssues.mrId, jobMrs.map((m) => m.id)), sql`${documents.status} <> 'cancelled'`)).orderBy(asc(documents.number)) : [];
    const stopped = await this.rework.stoppedOf(ctx, id);
    const products = card.rows.map((r) => ({
      sobId: r.sobId, sobNumber: r.sobNumber, orderNumber: r.orderNumber, productName: r.productName, ups: r.ups, pieces: r.productionQty,
      // F11: stopped on the job (its order went away), and why
      stopped: stopped.has(r.sobId) ? { reason: stopped.get(r.sobId)?.reason, at: stopped.get(r.sobId)?.stoppedAt } : null,
    }));
    const lane = await this.opcs.lane(ctx, id);
    const dates = await this.datesOf(ctx, card);
    return {
      id, number: card.number, status: card.status, plantId: card.plantId, companyId: card.companyId,
      // Its Time (ERPNext: Planned Start Date, Planned End Date, Expected Delivery Date) and whether it finishes late
      ...dates,
      // Its Operations grid and Required Items grid (ERPNext: the Work Order's operations and required items)
      operationRows: await this.operationRowsOf(ctx, operations, lane),
      requiredItems: await this.requiredItemsOf(ctx, card, jobMrs),
      // Its Stock Reservation (ERPNext: Stock Reserved / Stock Partially Reserved, each line's word)
      stockReservation: card.status === 'open' ? null : await this.planSide.reservationOf(ctx, id, card.plantId),
      sheets: card.sheetQuantity, wastage: card.wastage, paperSheets: card.paperSheets, paperCut: card.paperCut, paperName: card.paperName, press: card.machineName,
      pieces: card.rows.reduce((t, r) => t + r.productionQty, 0), customers: [...new Set(card.rows.map((r) => r.clientName))], products,
      check: card.status === 'open' ? await this.check(ctx, id) : null,
      submitted: submission ? { at: submission.submittedAt, by: submitter?.name ?? null, checks: submission.checks, warningReason: submission.warningReason } : null,
      stopped: card.status === 'stopped' ? await this.stoppedWhy(ctx, id) : null,
      // Closed (F8): its close and the figures it froze
      closure: card.status === 'closed' ? await this.closureOf(ctx, id) : null,
      operations,
      // Its operations as the supervisor works them (owner 2026-11-21): in plan order, each ready, running or waiting and why
      lane,
      // Its steps done of its steps, and where it is now (the Shop Floor's job page, owner 2026-11-21)
      laneSummary: laneSummaryOf(lane),
      wip: await this.wipOf(ctx, id),
      // The MR its Start (Material Issue into its work in process) is made from: the job's main MR, approved
      mainMrId: jobMrs.find((m) => m.mrType === 'job' && m.status === 'approved')?.id ?? null,
      // Its linked documents (ERPNext: the form's Connections): its MRs, the issues made from them, its Operation Cards
      connections: {
        mrs: jobMrs.filter((m) => m.status !== 'cancelled').map((m) => ({ id: m.id, number: m.number, status: m.status })),
        issues: issues.map((i) => ({ id: i.id, number: i.number, status: i.status })),
        operationCards: operations.length,
        receipts: await this.receipts.ofJob(ctx, id),
        // Its job work challans and the downtime entered against its steps
        challans: (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
          select c.id, d.number, d.status from job_work_challans c join documents d on d.id = c.id where c.card_id = ${id} order by c.created_at`)).rows,
        downtime: (await ctx.tx.execute<{ id: string; number: string; status: string }>(sql`
          select e.id, d.number, d.status from downtime_entries e join documents d on d.id = e.id join operation_cards o on o.id = e.opc_id
          where o.card_id = ${id} and d.status <> 'cancelled' order by e.from_at`)).rows,
      },
      // Its QC (F6): its checks, what they accepted and rejected
      qc: await this.qcOf(ctx, id),
      // Its reprints (F11)
      reprints: await this.rework.reprintsOf(ctx, id),
      // Its pieces received so far (Production Receipts), of what it makes; its process loss; its actual start and end
      ...await this.progressOf(ctx, id, card.status),
      // Whether the plant lets a closed job be re-opened (W3)
      reopenClosedAllowed: (await this.settings.get<boolean>(ctx, REOPEN_CLOSED, { companyId: card.companyId, plantId: card.plantId })).value === true,
      steps: { total: operations.length, byStatus: operations.reduce<Record<string, number>>((t, o) => ({ ...t, [o.status]: (t[o.status] ?? 0) + 1 }), {}) },
    };
  }

  /**
   * The Manufacturing home board (owner 2026-11-17; the ERPNext flow's stages): every job that needs something, by where
   * it stands. To submit (open) → waiting for material (submitted, not started) → on the floor (in process, or stopped)
   * → to finish (every step completed, pieces still to receive) → QC (received pieces not inspected) → to close (done,
   * leftovers still in its work in process). A job done with nothing left to do is not on the board
   */
  async board(ctx: Ctx, plantIds: string[] | 'all') {
    const scope = plantIds === 'all' ? sql`true` : plantIds.length ? sql`c.plant_id in (${sql.join(plantIds.map((p) => sql`${p}`), sql`, `)})` : sql`false`;
    const rows = (await ctx.tx.execute<{
      id: string; number: string; status: string; press: string | null; created_at: Date; customers: string[] | null; products: string[] | null; pieces: string;
      steps: number; steps_done: number; steps_running: number; produced: string; waiting_qc: string; leftovers: number; mr_id: string | null; mr_number: string | null; mr_status: string | null;
      draft_issue_id: string | null; draft_issue_number: string | null;
    }>(sql`
      select c.id, d.number, d.status, c.machine_name as press, d.created_at,
        (select array_agg(distinct r.client_name) from job_card_rows r where r.card_id = c.id) as customers,
        (select array_agg(distinct r.product_name) from job_card_rows r where r.card_id = c.id) as products,
        (select coalesce(sum(r.production_qty), 0) from job_card_rows r where r.card_id = c.id) as pieces,
        (select count(*)::int from operation_cards o join documents od on od.id = o.id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null where o.card_id = c.id and od.status <> 'cancelled') as steps,
        (select count(*)::int from operation_cards o join documents od on od.id = o.id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null where o.card_id = c.id and od.status = 'completed') as steps_done,
        (select count(*)::int from operation_cards o join documents od on od.id = o.id join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null where o.card_id = c.id and od.status = 'work_in_progress') as steps_running,
        (select coalesce(sum(l.quantity), 0) from production_receipts r join documents rd on rd.id = r.id and rd.status <> 'cancelled' join production_receipt_lines l on l.receipt_id = r.id where r.card_id = c.id and r.rework_card_id is null) as produced,
        (select coalesce(sum(l.quantity), 0) from production_receipts r join documents rd on rd.id = r.id and rd.status = 'posted' join production_receipt_lines l on l.receipt_id = r.id
          where r.card_id = c.id
            and not exists (select 1 from fg_quality_checks q join documents qd on qd.id = q.id where q.receipt_id = r.id and qd.status <> 'cancelled')
            and exists (select 1 from stock_movements m where m.material_doc_id in (r.receipt_doc_id, r.extra_doc_id) and m.stock_type = 'quality'))
          -- its extra pieces wait for the same QC (audit 2026-12-13)
          + (select coalesce(sum(r.extra_pieces), 0) from production_receipts r join documents rd on rd.id = r.id and rd.status = 'posted'
          where r.card_id = c.id and r.extra_doc_id is not null
            and not exists (select 1 from fg_quality_checks q join documents qd on qd.id = q.id where q.receipt_id = r.id and qd.status <> 'cancelled')
            and exists (select 1 from stock_movements m where m.material_doc_id = r.extra_doc_id and m.stock_type = 'quality')) as waiting_qc,
        (select count(*)::int from stock_balances b join storage_locations sl on sl.id = b.storage_location_id where sl.kind = 'wip' and b.special_stock = 'job' and b.special_ref = c.id and b.quantity > 0) as leftovers,
        mr.id as mr_id, mr.number as mr_number, mr.status as mr_status, di.id as draft_issue_id, di.number as draft_issue_number
      from job_cards c join documents d on d.id = c.id
      left join lateral (select m.id, md.number, md.status from material_requisitions m join documents md on md.id = m.id
        where m.job_doc_id = c.id and m.mr_type = 'job' and md.status <> 'cancelled' order by md.created_at limit 1) mr on true
      left join lateral (select mi.id, mid.number from material_issues mi join documents mid on mid.id = mi.id
        where mi.mr_id = mr.id and mid.status = 'draft' order by mid.created_at limit 1) di on true
      where d.doc_type = ${JC} and ${scope} and (d.status in ('open', 'not_started', 'in_process', 'stopped')
        -- a job done is on the board only while pieces wait for their QC or leftovers wait in its work in process
        or (d.status in ('completed', 'closed') and (
          exists (select 1 from production_receipts r join documents rd on rd.id = r.id and rd.status = 'posted'
            where r.card_id = c.id
              and not exists (select 1 from fg_quality_checks q join documents qd on qd.id = q.id where q.receipt_id = r.id and qd.status <> 'cancelled')
              and exists (select 1 from stock_movements m where m.material_doc_id in (r.receipt_doc_id, r.extra_doc_id) and m.stock_type = 'quality'))
          or exists (select 1 from stock_balances b join storage_locations sl on sl.id = b.storage_location_id where sl.kind = 'wip' and b.special_stock = 'job' and b.special_ref = c.id and b.quantity > 0))))
      order by d.created_at`)).rows;
    const jobs = rows.flatMap((r) => {
      const pieces = Number(r.pieces);
      const produced = Number(r.produced);
      const waitingQc = Number(r.waiting_qc);
      const done = ['completed', 'closed'].includes(r.status);
      const stage = r.status === 'open' ? 'to_submit'
        : r.status === 'not_started' ? 'waiting_material'
          : r.status === 'stopped' ? 'on_floor'
            : r.status === 'in_process' ? (r.steps > 0 && r.steps_done === r.steps && produced < pieces ? 'to_finish' : 'on_floor')
              : waitingQc > 0 ? 'qc' : r.leftovers > 0 ? 'to_close' : null;
      if (!stage) return [];
      const mrWords = !r.mr_status ? 'MR not made yet' : r.mr_status === 'approved' ? null : `${r.mr_number} ${r.mr_status.replace(/_/g, ' ')}`;
      const note = stage === 'to_submit' ? (mrWords ?? 'Ready for its check')
        : stage === 'waiting_material' ? (mrWords ?? (r.draft_issue_number ? `${r.draft_issue_number} waits in Issue Material` : 'Waits in Issue Material'))
          : stage === 'on_floor' ? (r.status === 'stopped' ? 'Stopped' : `${r.steps_done} of ${r.steps} steps done${r.steps_running ? `, ${r.steps_running} running` : ''}`)
            : stage === 'to_finish' ? `${produced.toLocaleString('en-IN')} of ${pieces.toLocaleString('en-IN')} pieces received`
              : stage === 'qc' ? `${waitingQc.toLocaleString('en-IN')} pieces to inspect`
                : `${r.leftovers} ${r.leftovers > 1 ? 'materials' : 'material'} left in its work in process`;
      return [{
        id: r.id, number: r.number, status: r.status, stage, press: r.press, createdAt: r.created_at, customers: r.customers ?? [], products: r.products ?? [], pieces, produced,
        steps: r.steps, stepsDone: r.steps_done, waitingQc, leftovers: r.leftovers, done, note,
        // Its pieces can be received (Finish & Quality): in process, and a step has given something (as the Work Order's Finish)
        canFinish: r.status === 'in_process' && r.steps_done + r.steps_running > 0,
        // Start is made from its approved main MR (the Material Issue into its work in process)
        mainMrId: r.mr_status === 'approved' ? r.mr_id : null,
        // The draft Material Issue its Send for material issue made (owner 2026-11-17), waiting on Issue Material
        draftIssue: r.draft_issue_id ? { id: r.draft_issue_id, number: r.draft_issue_number } : null,
      }];
    });
    const stages = ['to_submit', 'waiting_material', 'on_floor', 'to_finish', 'qc', 'to_close'] as const;
    return { jobs, counts: Object.fromEntries(stages.map((s) => [s, jobs.filter((j) => j.stage === s).length])) };
  }

  /** Production Jobs: the Job Cards by what they are doing, open ones first in need of submit; counts per status */
  async list(ctx: Ctx, input: { plantIds: string[] | 'all'; status?: string | null; statuses?: string[] | null; q?: string | null; page?: number; limit?: number; sort?: string | null; range?: DateRange; all?: boolean; waitingQc?: boolean; readyToReceive?: boolean }) {
    // Cancelled too (owner 2026-11-17: its own tab, as ERPNext's Work Order list)
    const shown = ['open', ...JOB_CARD_SUBMITTED, 'completed', 'closed', 'cancelled'];
    // One status (?status=), or several (the Job Sheet style list's tabs); none: all of them
    const several = (input.statuses ?? []).filter((x) => shown.includes(x));
    const statuses = several.length ? several : input.status && shown.includes(input.status) ? [input.status] : shown;
    const scope = input.plantIds === 'all' ? sql`true` : input.plantIds.length ? inArray(jobCards.plantId, input.plantIds) : sql`false`;
    const page = Math.max(1, Math.floor(input.page ?? 1));
    // The export takes every row (common/paging EXPORT_PAGING)
    const limit = input.all ? EXPORT_PAGING.limit : Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const q = input.q?.trim();
    const like = q ? likeText(q) : null;
    const text = like ? sql`(${documents.number} ilike ${like} or exists (select 1 from job_card_rows r where r.card_id = ${qualified(jobCards.id)} and (r.client_name ilike ${like} or r.product_name ilike ${like} or r.sob_number ilike ${like})))` : sql`true`;
    // Made between two days, in the company's time zone (the list's From / To)
    const dated = and(text, onLocalDays(documents.createdAt, jobCards.companyId, input.range ?? { from: null, to: null })) ?? sql`true`;
    // Waiting for QC (owner 2026-11-21, the Shop Floor's tab): a step of its plan whose process needs an in-process check,
    // with a check list for it, that gave something and has no accepted check as its latest
    const ticked = input.waitingQc ? (await this.opTypes.catalogue(ctx)).list().filter((d) => d.inProcessCheck).map((d) => d.code as string) : [];
    const waitingQc = !input.waitingQc ? sql`true` : !ticked.length ? sql`false` : sql`exists (
      select 1 from operation_cards o join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null join documents od on od.id = o.id
      where o.card_id = ${qualified(jobCards.id)} and o.kind = 'step' and od.status <> 'cancelled' and o.operation in (${sql.join(ticked.map((t) => sql`${t}`), sql`, `)})
        and exists (select 1 from qc_check_lists l where l.stage = 'in_process' and l.status = 1 and l.operation = o.operation
          -- the list fits the step's product, as the Operation Card's own check does (withChecks): any category, or the product's
          and (jsonb_array_length(l.category_ids) = 0 or exists (select 1 from job_card_rows jr join orders_received ord on ord.id = jr.order_id
            where jr.card_id = o.card_id and (o.sob_id is null or jr.sob_id = o.sob_id) and l.category_ids @> jsonb_build_array(ord.category_id::text))))
        and exists (select 1 from operation_card_rows e where e.card_id = o.id and e.reversed_at is null and e.good + e.waste + e.not_accounted > 0)
        and coalesce((select q.result from process_quality_checks q join documents qd on qd.id = q.id where q.opc_id = o.id and qd.status <> 'cancelled' order by q.created_at desc limit 1), 'none') <> 'accepted')`;
    // Ready to receive (owner 2026-12-02, Production Receipts' first tab; the board's canFinish): in process, a step of its
    // plan done or running
    const ready = !input.readyToReceive ? sql`true` : sql`${documents.status} = 'in_process' and exists (
      select 1 from operation_cards o join job_card_submissions s on s.id = o.submission_id and s.withdrawn_at is null join documents od on od.id = o.id
      where o.card_id = ${qualified(jobCards.id)} and o.kind = 'step' and od.status in ('completed', 'work_in_progress'))`;
    const search = and(dated, waitingQc, ready) ?? sql`true`;
    const rows = await ctx.tx.select({ id: jobCards.id, number: documents.number, status: documents.status, sheets: jobCards.sheetQuantity, paperSheets: jobCards.paperSheets, press: jobCards.machineName, createdAt: documents.createdAt,
      plannedStartDate: jobCards.plannedStartDate, plannedEndDate: jobCards.plannedEndDate, priority: jobCards.priority, priorityReason: jobCards.priorityReason })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(eq(documents.docType, JC), inArray(documents.status, statuses), scope, search))
      // Priority sorts by its weight: Urgent, High, Normal, Low (owner 2026-12-02)
      .orderBy(...sortOf(input.sort, { number: documents.number, createdAt: documents.createdAt, status: documents.status, press: jobCards.machineName, plannedStartDate: jobCards.plannedStartDate, plannedEndDate: jobCards.plannedEndDate,
        priority: sql`case ${jobCards.priority} when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end` }, [desc(documents.createdAt), desc(documents.id)]))
      .limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(eq(documents.docType, JC), inArray(documents.status, statuses), scope, search));
    const counts = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(eq(documents.docType, JC), inArray(documents.status, shown), scope, search)).groupBy(documents.status);
    const rowsOf = new Map<string, { clientName: string; productName: string; productionQty: number }[]>();
    if (rows.length) {
      const res = await ctx.tx.execute<{ card_id: string; client_name: string; product_name: string; production_qty: number }>(sql`
        select card_id, client_name, product_name, production_qty from job_card_rows where card_id in ${rows.map((r) => r.id)} order by line_no`);
      for (const r of res.rows) rowsOf.set(r.card_id, [...(rowsOf.get(r.card_id) ?? []), { clientName: r.client_name, productName: r.product_name, productionQty: Number(r.production_qty) }]);
    }
    const steps = rows.length ? await ctx.tx.select({ cardId: operationCards.cardId, n: sql<number>`count(*)::int` }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(inArray(operationCards.cardId, rows.map((r) => r.id)), sql`${documents.status} <> 'cancelled'`)).groupBy(operationCards.cardId) : [];
    const stepsOf = new Map(steps.map((s) => [s.cardId, s.n]));
    // ERPNext's list: produced against the quantity (its live receipts' pieces)
    const made = rows.length ? (await ctx.tx.execute<{ card_id: string; q: string }>(sql`
      select r.card_id, coalesce(sum(l.quantity), 0) as q from production_receipts r join documents d on d.id = r.id and d.status <> 'cancelled'
      join production_receipt_lines l on l.receipt_id = r.id where r.card_id in (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)}) and r.rework_card_id is null group by r.card_id`)).rows : [];
    const madeOf = new Map(made.map((m) => [m.card_id, Number(m.q)]));
    // ERPNext's list: Expected Delivery Date (the earliest delivery of its orders)
    const deliveryOf = rows.length ? await this.cards.deliveryOf(ctx, rows.map((r) => r.id)) : new Map<string, string>();
    // Where each job in production is now (owner 2026-11-21): its steps done of all, and its current step in words
    const lanes = new Map<string, ReturnType<typeof laneSummaryOf>>();
    // (the listed jobs' lanes read together: OperationCardService.lanes)
    if (!input.all) {
      const inProduction = rows.filter((x) => (JOB_CARD_SUBMITTED as readonly string[]).includes(x.status) || x.status === 'completed').map((r) => r.id);
      const read = await this.opcs.lanes(ctx, inProduction);
      for (const id of inProduction) lanes.set(id, laneSummaryOf(read.get(id) ?? []));
    }
    return {
      data: rows.map((r) => {
        const lines = rowsOf.get(r.id) ?? [];
        const lane = lanes.get(r.id);
        return {
          ...r, expectedDeliveryDate: deliveryOf.get(r.id) ?? null, customers: [...new Set(lines.map((l) => l.clientName))], products: [...new Set(lines.map((l) => l.productName))], pieces: lines.reduce((t, l) => t + l.productionQty, 0), steps: stepsOf.get(r.id) ?? 0, produced: madeOf.get(r.id) ?? 0,
          stepsDone: lane?.done ?? 0, stepsTotal: lane?.total ?? stepsOf.get(r.id) ?? 0, nowAt: lane?.nowAt ?? (r.status === 'open' ? 'Not sent to production yet' : null), nowState: lane?.nowState ?? null,
        };
      }),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
      counts: Object.fromEntries(shown.map((s) => [s, counts.find((c) => c.status === s)?.n ?? 0])),
    };
  }
}
