import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, SQL } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { paged } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { inPlants } from '../../common/plant-scope';
import { reasons, clients, companies, documents, jobSheetRows, jobSheets, machines, ordersReceived, products, scheduleSlots, shifts, toolReservations, workOrderIssues, workOrderOperations, workOrderQcDecisions, workOrderRuns, workOrders } from '../../db/schema';
import { qualified } from '../../db/sql-helpers';
import { ItemsService } from '../masters/items.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { ToolsService } from '../masters/tools.service';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { MrJobCancelled, MrJobCheck, MrJobHooks, MrJobIssuing, MrJobSummary } from '../stock/mr-job-hooks';
import { assertOrdersNotHeld } from './order-holds';
import { MaterialIssueService } from '../stock/material-issue.service';
import { MrService } from '../stock/mr.service';
import { fanOut, makesPieces } from './domain/sheet-flow-rules';
import { linesDiffer, mrLineWord, needByProblem, Priority, PRIORITIES, proposedNeedBy, releaseChecks, RELEASE_LATE_RULES, TOOL_STATES, TOOL_TABS, ToolState, toolState, WO_STEPS } from './domain/work-order-rules';
import { InProcessQcService, OpQc } from './in-process-qc.service';
import { makeUpShare } from './domain/in-process-qc-rules';
import { activeReasonsOf, reasonByCode } from '../masters/reason-views';
import { OPERATION_TOOLS } from './domain/schedule-rules';
import { JobPlanService } from './job-plan.service';
import { forwardTo, lineAdjustmentsOf, qcOpsOf, REJECTED, rejectedSheetsOf, runKey, runsOf, RunSummary } from './shop-floor-reads';
import { JOB_PLAN, MADE_AS, NEXT_STEP_STARTS, PLACE_AFTER_DONE, RELEASE_AFTER_DAYS, RELEASE_LATE, RELEASE_TOOLS, STANDARD_PRODUCTION_DAYS, WORK_ORDER } from './manufacturing-types';

/** What a planner changes on a work order while it is Created: the material need-by date (with its reason), the priority, notes */
export interface WorkOrderInput { needBy?: unknown; needByReason?: unknown; priority?: unknown; notes?: unknown }

/** The MR's urgency for the work order's priority */
const URGENCY: Record<Priority, 'normal' | 'high' | 'critical'> = { normal: 'normal', high: 'high', urgent: 'critical' };
const KIND_WORDS: Record<string, string> = { board: 'Board', ink: 'Ink', coating: 'Coating', film: 'Film', glue: 'Glue' };
/** A process step's statuses that gave its tool (done, approved, reused); cancelled is dropped */
const TOOL_GIVEN = ['done', 'approved', 'reused'];
/** The work orders still to make: their tools are asked for and readied (a released one's die before die cutting) */
const OPEN_WO = ['created', 'material_pending', 'ready_to_schedule', 'released', 'running'];
/** Its material goes to the floor while it is released or running (an operation started) */
export const ISSUING = ['released', 'running'];
/** Where its operations' release checklists are shown (released operation by operation, owner 2026-12-24) */
const CHECKED_AT = ['ready_to_schedule', 'released', 'running'];
/** The MR line words that count as its material ready for the operation */
const OTHER_USED = 'Other paper used';
const HELD_WORDS = ['Fully reserved', 'Issued', OTHER_USED];
// A placed day as the lists show it: 2026-12-26 → 26 Dec (the lists keep one line a row)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''));
  return m ? `${m[3]} ${MONTHS[Number(m[2]) - 1]}` : String(d ?? '');
};

/**
 * The Work Order (manufacturing step 2; the 40-page PDF "Job sheet to shop floor", pages 4, 16, 19, 21, 24, tests 06-08):
 * made by the one button of an approved Job Plan, once a plan (a second press opens the first). It copies the job (the
 * Job Sheet's first order, target, due date), proposes the material need-by date (due less the standard production
 * days), makes one process order a route step (no machine, shift or operator: those are the scheduler's) and its one MR
 * as a draft with every material line of the plan, each with its quantity, unit and need-by date. Manufacturing shows
 * no stock and runs no MRP: the MR's Review (procurement) decides stock or buying. Sending the MR moves the work order
 * to Material pending; the MR cancelled brings it back. The tools the job needs are shown from Process Approval
 */
/** Why an operation placed at a job worker has no issue slip (owner 2026-12-25) */
const OUTSIDE_NO_ISSUE = 'Its store material goes straight from the store with the sheets on the job work challan (Make job work)';
/** The units counted whole (a make-up work order's sheets are rounded up to whole sheets) */
const WHOLE_UNIT = /^(sheets?|pcs|nos|pieces?)$/i;
/** A make-up work order's link from the one it makes up (owner 2026-12-26) */
export const MADE_UP_AS = 'made_up_as';
/** The sample job of a work order (owner 2027-01-01) */
export const SAMPLE_AS = 'sample_as';
/** An operation's sales order, by its SOB's number (its label when the sheet carries several) */
const sobOfOrder = sql<string | null>`(select d.number from ${jobSheetRows} r join documents d on d.id = r.sob_id where r.sheet_id = ${qualified(workOrders.jobSheetId)} and r.order_id = ${qualified(workOrderOperations.orderId)} order by r.line_no limit 1)`;
/** What a job makes, in a word: its product, or how many */
export const productsWord = (rows: { orderId: string; productName: string | null }[]): string | null => {
  const n = new Set(rows.map((r) => r.orderId)).size;
  return n > 1 ? `${n} products` : rows[0]?.productName ?? null;
};
/** A plan's sales orders, each once with its UPS (an order on two rows of the sheet: together) */
const ordersOf = (rows: { orderId: string; ups: number }[]) => [...new Set(rows.map((r) => r.orderId))].map((orderId) => ({ orderId, ups: rows.filter((r) => r.orderId === orderId).reduce((t, r) => t + r.ups, 0) }));

/**
 * Where each sales order ends (they go on by themselves after Blanking): its own last operations, and what they gave on
 * for it; one with no operation of its own ends at the step that made the pieces
 */
export const endsOf = (ops: { seq: number; after: number[]; orderId: string | null; inUnit: string; outUnit: string }[], orders: { orderId: string; ups: number }[], qc: Map<number, OpQc>) => {
  const convert = ops.find(makesPieces);
  return new Map(orders.map((o) => {
    const own = ops.filter((x) => x.orderId === o.orderId);
    const last = own.length ? own.filter((x) => !own.some((y) => y.after.includes(x.seq))) : convert ? [convert] : [];
    return [o.orderId, { seqs: last.map((x) => x.seq), forward: last.length ? Math.min(...last.map((x) => forwardTo(qc.get(x.seq), { orderId: x.orderId }, o.orderId, orders))) : 0 }];
  }));
};

export interface ShortInput { pieces?: unknown; reason?: unknown; note?: unknown }

@Injectable()
export class WorkOrderService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly plans: JobPlanService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
    private readonly opTypes: OperationTypesService,
    private readonly steps: ProcessStepsService,
    private readonly tools: ToolsService,
    private readonly issues: MaterialIssueService,
    private readonly qc: InProcessQcService,
  ) {}

  // ------------------------------------------------------------------ made from a Job Plan

  /** The live work order of a plan (not cancelled), if any: the plan's button opens it instead of making a second */
  async liveOf(ctx: Ctx, jobPlanId: string): Promise<{ id: string; number: string | null } | null> {
    const [row] = await ctx.tx.select({ id: workOrders.id, number: documents.number }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id))
      .where(and(eq(workOrders.jobPlanId, jobPlanId), isNull(workOrders.cancelledAt), isNull(workOrders.makeUpOf))).limit(1);
    return row ? { id: row.id, number: this.docs.labelOf(WORK_ORDER, row.number) } : null;
  }

  private async today(ctx: Ctx, companyId: string): Promise<string> {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    return localToday(c?.timeZone ?? 'Asia/Kolkata');
  }

  /**
   * A work order from an approved Job Plan (PDF page 24 Work order source: the plan approved and frozen, its Job Sheet
   * not changed since, the order not on hold, none made yet for the plan), with its process orders and its draft MR
   */
  async fromJobPlan(ctx: Ctx, jobPlanId: string) {
    const plan = await this.plans.get(ctx, jobPlanId);
    if (plan.status !== 'approved') throw new DomainError(`${plan.number} is ${plan.status}: a work order is made from an approved Job Plan`, 409);
    // Made twice at the same moment: one after the other, so the second is told of the first
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`work-order-of:${jobPlanId}`}, 0))`);
    const live = await this.liveOf(ctx, jobPlanId);
    if (live) throw new DomainError(`${plan.number} already has its work order (${live.number}): open it`, 409);
    const [sheet] = await ctx.tx.select({ revision: jobSheets.revision }).from(jobSheets).where(eq(jobSheets.id, plan.jobSheetId)).limit(1);
    if (sheet && sheet.revision !== plan.sheetRevision) throw new DomainError(`${plan.jobSheetNumber} changed after ${plan.number} was approved (revision ${sheet.revision}, planned ${plan.sheetRevision}): plan it again`, 409);
    const incomplete = plan.lines.filter((l) => l.status !== 'complete');
    if (incomplete.length) throw new DomainError(`${plan.number} has lines not worked out: ${incomplete.map((l) => KIND_WORDS[l.kind] ?? l.kind).join(', ')}`, 409);

    // The sales line: the Job Sheet's first order; the due date the earliest of its orders'; none of them on hold
    const orders = await ctx.tx.select({
      orderId: jobSheetRows.orderId, number: documents.number, heldAt: ordersReceived.heldAt, due: sql<string>`(${qualified(ordersReceived.orderDate)} + ${qualified(ordersReceived.etcDays)})::text`,
    }).from(jobSheetRows).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId)).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(eq(jobSheetRows.sheetId, plan.jobSheetId)).orderBy(asc(jobSheetRows.lineNo));
    if (!orders.length) throw new DomainError(`${plan.jobSheetNumber} has no order on it`, 422);
    const held = orders.filter((o) => o.heldAt);
    if (held.length) throw new DomainError(`${held.map((o) => o.number).join(', ')} ${held.length === 1 ? 'is' : 'are'} on hold: resume ${held.length === 1 ? 'it' : 'them'} first`, 409);
    const due = orders.map((o) => o.due).sort()[0];

    const standardDays = (await this.settings.get<number>(ctx, STANDARD_PRODUCTION_DAYS, { plantId: plan.plantId })).value;
    const need = proposedNeedBy(due, standardDays, await this.today(ctx, plan.companyId));
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: WORK_ORDER, companyId: plan.companyId, plantId: plan.plantId, from: { id: jobPlanId, relation: MADE_AS } });
    await ctx.tx.insert(workOrders).values({
      id, tenantId: ctx.tenantId, companyId: plan.companyId, plantId: plan.plantId, jobPlanId, jobSheetId: plan.jobSheetId, sheetRevision: plan.sheetRevision,
      orderId: orders[0].orderId, targetQty: plan.targetQty, dueDate: due, needBy: need.needBy, needByProposed: need.needBy, standardDays, createdBy: ctx.userId,
    });
    // One process order a route step (PDF page 4 step 03), with the step's input and output as planned
    const steps = plan.steps.map((s) => ({ seq: s.seq, operation: s.operation, after: s.after, inQty: s.inQty ?? 0, inUnit: s.inUnit ?? 'pcs', outQty: s.outQty ?? 0, outUnit: s.outUnit ?? 'pcs' }));
    // After Blanking every sales order goes on by itself: an operation for each (owner 2026-12-28)
    const ops = await this.plans.sheetFlow(ctx, plan.plantId) ? fanOut(steps, ordersOf(plan.orders), await this.plans.asksOf(ctx, plan)) : steps.map((s) => ({ ...s, planSeq: s.seq, orderId: null }));
    await ctx.tx.insert(workOrderOperations).values(ops.map((s) => ({
      tenantId: ctx.tenantId, woId: id, seq: s.seq, operation: s.operation, after: s.after, planSeq: s.planSeq, orderId: s.orderId,
      inQty: s.inQty, inUnit: s.inUnit, outQty: s.outQty, outUnit: s.outUnit,
    })));
    await this.makeMr(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * The plan's lines as MR lines (an item twice: each its own line, by the plan's line number). For a make-up work order
   * (its target below the plan's) each line's share of its target, rounded up (whole sheets)
   */
  private async planLines(ctx: Ctx, jobPlanId: string, target?: number) {
    const plan = await this.plans.get(ctx, jobPlanId);
    const seen = plan.lines.reduce((m, l) => m.set(l.itemId as string, (m.get(l.itemId as string) ?? 0) + 1), new Map<string, number>());
    return plan.lines.map((l, i) => ({
      itemId: l.itemId as string, quantity: makeUpShare(l.quantity as number, target ?? plan.targetQty, plan.targetQty, WHOLE_UNIT.test(l.unit)), uom: l.unit, name: l.itemName ?? KIND_WORDS[l.kind] ?? l.kind,
      specification: (seen.get(l.itemId as string) ?? 0) > 1 ? `plan line ${i + 1}` : '',
    }));
  }

  /** The one MR (PDF page 4 step 04), a draft: every line of the plan, needed by the work order's date */
  private async makeMr(ctx: Ctx, id: string) {
    const wo = await this.header(ctx, id);
    const label = (await this.docs.get(ctx, id)).label;
    const lines = await this.planLines(ctx, wo.jobPlanId, wo.targetQty);
    await this.mrs.create(ctx, {
      mrType: 'job', plantId: wo.plantId, jobDocId: id, requiredBy: wo.needBy, urgency: URGENCY[wo.priority], remarks: `Material for ${label}`,
      lines: lines.map(({ itemId, quantity, uom, specification }) => ({ itemId, quantity, uom, specification })),
    });
  }

  /** The work order's MR made again (the one before it was cancelled): only a Created work order without a live MR */
  async remakeMr(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'created') throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: its MR is made again only while it is Created`, 409);
    const live = await this.liveMr(ctx, id);
    if (live) throw new DomainError(`${doc.label} has its MR (${live.number}): open it`, 409);
    await this.makeMr(ctx, id);
    return this.get(ctx, id);
  }

  private async liveMr(ctx: Ctx, id: string) {
    return (await this.mrs.ofJob(ctx, id)).find((m) => m.status !== 'cancelled') ?? null;
  }

  // ------------------------------------------------------------------ changed while Created

  /**
   * The material need-by date (another than proposed with its reason; PDF page 24), the priority and the notes, while
   * the work order is Created; the draft MR follows its need-by date and priority. The priority alone until it is completed
   */
  async update(ctx: Ctx, id: string, input: WorkOrderInput) {
    const wo = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    // A customer calls when the job is on its way already: its priority follows until it is made (2026-12-26)
    const onlyPriority = input.needBy === undefined && input.needByReason === undefined && input.notes === undefined && input.priority !== undefined;
    if (doc.status !== 'created' && !(onlyPriority && ['material_pending', 'ready_to_schedule', ...ISSUING].includes(doc.status))) {
      throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: ${onlyPriority ? 'its priority is not changed any more' : 'it is changed only while it is Created'}`, 409);
    }
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    const patch: Partial<typeof workOrders.$inferInsert> = {};
    if (input.needBy !== undefined) {
      const needBy = typeof input.needBy === 'string' ? input.needBy.trim() : '';
      const reason = typeof input.needByReason === 'string' && input.needByReason.trim() ? input.needByReason.trim() : null;
      if (!needBy) throw new DomainError('The material need-by date is required', 422);
      const problem = needByProblem({ needBy, proposed: wo.needByProposed, due: wo.dueDate, today: await this.today(ctx, wo.companyId), reason });
      if (problem) throw new DomainError(problem, 422);
      if (reason && reason.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
      const keptReason = needBy === wo.needByProposed ? null : reason;
      if (needBy !== wo.needBy || keptReason !== wo.needByReason) {
        patch.needBy = needBy;
        patch.needByReason = keptReason;
        changes.push({ field: 'needBy', from: wo.needBy, to: needBy });
      }
    }
    if (input.priority !== undefined) {
      if (!PRIORITIES.includes(input.priority as Priority)) throw new DomainError(`The priority is one of: ${PRIORITIES.join(', ')}`, 422);
      if (input.priority !== wo.priority) { patch.priority = input.priority as Priority; changes.push({ field: 'priority', from: wo.priority, to: input.priority }); }
    }
    if (input.notes !== undefined) {
      const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null;
      if (notes && notes.length > 2000) throw new DomainError('Notes are at most 2,000 characters', 422);
      if (notes !== wo.notes) { patch.notes = notes; changes.push({ field: 'notes', from: wo.notes, to: notes }); }
    }
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(workOrders).set(patch).where(eq(workOrders.id, id));
    const mr = await this.liveMr(ctx, id);
    if (mr && mr.status === 'draft' && (patch.needBy || patch.priority)) {
      await this.mrs.update(ctx, mr.id, { requiredBy: patch.needBy ?? wo.needBy, urgency: URGENCY[(patch.priority ?? wo.priority) as Priority] });
    }
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'update', changes, reason: patch.needByReason ?? undefined });
    await this.docs.touch(ctx, id);
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ sent to procurement, cancelled

  /** The MR sent to procurement (PDF page 4 step 05): the MR's own Submit; the work order follows to Material pending (the hook) */
  async sendMr(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    if (doc.status !== 'created') throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: its MR is sent already`, 409);
    const mr = await this.liveMr(ctx, id);
    if (!mr) throw new DomainError(`${doc.label} has no MR: make it first`, 409);
    if (mr.status !== 'draft' && mr.status !== 'rejected') throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}`, 409);
    await this.mrs.submit(ctx, mr.id);
    return this.get(ctx, id);
  }

  /** Cancelled with a reason; its draft MR goes with it. An MR sent to procurement is cancelled there first */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it is cancelled (at least ${MIN_REASON} characters)`, 422);
    await this.header(ctx, id);
    const mr = await this.liveMr(ctx, id);
    if (mr && mr.status !== 'draft' && (await this.mrs.get(ctx, mr.id)).lines.some((l) => l.issuedQty > 0)) throw new DomainError(`${(await this.docs.get(ctx, id)).label} has material issued to it: return it on its issue slips first`, 409);
    if (mr?.status === 'draft') await this.mrs.deleteDraft(ctx, mr.id, `${(await this.docs.get(ctx, id)).label} cancelled: ${why}`);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(workOrders).set({ cancelledAt: new Date() }).where(eq(workOrders.id, id));
    await this.dropSlots(ctx, id, `Cancelled: ${why}`);
    // A make-up work order cancelled: the scrap it made up is short again (made up again or closed short)
    await ctx.tx.update(workOrderQcDecisions).set({ shortage: null, makeUpWoId: null, settledAt: null, settledBy: null }).where(eq(workOrderQcDecisions.makeUpWoId, id));
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ short by QC scrap (owner 2026-12-26)

  /**
   * What QC's scrap leaves the work order short, not settled yet, and why Make up / Close short can't be pressed. Once every
   * operation is done what it really made decides: enough for its target, nothing is short; else no more than is missing
   */
  async shortage(ctx: Ctx, id: string) {
    const wo = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const ops = await ctx.tx.select().from(workOrderOperations).where(eq(workOrderOperations.woId, id)).orderBy(asc(workOrderOperations.seq));
    const labels = await this.operationLabels(ctx, [id]);
    const scrapped = await this.qc.shortageOf(ctx, id, ops.map((o) => ({ ...o, label: labels.get(`${id}:${o.seq}`) as string })));
    const missing = scrapped.lines.length ? await this.missingOf(ctx, id, wo, ops) : null;
    const lines = missing === null ? scrapped.lines : missing > 0 ? scrapped.lines.reduce<{ left: number; out: typeof scrapped.lines }>((t, l) => {
      const pieces = Math.min(l.pieces, t.left);
      return { left: t.left - pieces, out: [...t.out, { ...l, pieces }] };
    }, { left: missing, out: [] }).out : [];
    // One sales order's pieces are made again on whole sheets, which carry every order: the pieces those sheets make
    const { ups, orders } = await this.ordersOf(ctx, wo);
    const allUps = orders.reduce((t, o) => t + o.ups, 0) || ups;
    const toMake = lines.reduce((t, l) => { const own = orders.find((o) => o.orderId === ops.find((x) => x.seq === l.seq)?.orderId); return t + (own && orders.length > 1 ? Math.ceil(l.pieces / own.ups) * allUps : l.pieces); }, 0);
    const short = { ...scrapped, lines, pieces: lines.reduce((t, l) => t + l.pieces, 0), toMake };
    const why = !ISSUING.includes(doc.status) ? `${doc.label} is ${doc.status.replace(/_/g, ' ')}: scrap is settled while it runs` : !short.lines.length ? 'Nothing scrapped by QC is still to settle' : null;
    const made = await ctx.tx.select({ id: workOrders.id, number: documents.number, status: documents.status, targetQty: workOrders.targetQty })
      .from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(and(eq(workOrders.makeUpOf, id), eq(workOrders.sample, false))).orderBy(asc(workOrders.createdAt));
    return {
      ...short, makeUpWhy: why, closeShortWhy: why, makeUps: made.map((m) => ({ ...m, number: this.docs.labelOf(WORK_ORDER, m.number) })), makeUpOf: wo.makeUpOf,
      closeShortReasons: short.lines.length ? await activeReasonsOf(ctx, 'close_short') : [],
    };
  }

  /** The pieces a work order with every operation done is under its target (0: it made enough); null: still being made */
  private async missingOf(ctx: Ctx, id: string, wo: typeof workOrders.$inferSelect, ops: { seq: number; operation: string; after: number[]; orderId: string | null; inUnit: string; outUnit: string }[]) {
    const runs = await runsOf(ctx, [id]);
    if (ops.some((o) => runs.get(runKey(id, o.seq))?.status !== 'done')) return null;
    const qc = await this.qc.figures(ctx, id, qcOpsOf(id, ops, runs));
    // Each sales order's own, once they went on by themselves: what one makes too many does not cover another
    if (ops.some((o) => o.orderId)) {
      const { orders } = await this.ordersOf(ctx, wo);
      const ends = endsOf(ops, orders, qc);
      return orders.reduce((t, o) => t + Math.max(0, o.quantity - Math.floor(ends.get(o.orderId)?.forward ?? 0)), 0);
    }
    const last = ops.filter((o) => !ops.some((x) => x.after.includes(o.seq)));
    const made = Math.min(...last.map((o) => qc.get(o.seq)?.forward ?? 0));
    return Math.max(0, wo.targetQty - Math.floor(made));
  }

  /**
   * Make up (owner 2026-12-26): QC's scrap not settled yet made up by a make-up work order for the same job: the same
   * plan, route and tools, its target the pieces short (another given), each operation's figures and its MR's lines
   * the plan's share of it. Created, as any work order: its MR goes to procurement, it is placed, released and run.
   * The scrap is settled by it (cancelling it makes it short again)
   */
  async makeUp(ctx: Ctx, id: string, input: ShortInput) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const short = await this.shortage(ctx, id);
    if (short.makeUpWhy) throw new DomainError(short.makeUpWhy, 409);
    const pieces = input.pieces === undefined || input.pieces === null || input.pieces === '' ? short.toMake : Number(input.pieces);
    if (!Number.isInteger(pieces) || pieces <= 0) throw new DomainError(`The pieces to make up are a whole number above 0 (${short.pieces} short)`, 422);
    const wo = await this.header(ctx, id);
    const label = (await this.docs.get(ctx, id)).label;
    const plan = await this.plans.get(ctx, wo.jobPlanId);
    if (pieces > plan.targetQty) throw new DomainError(`At most the plan's ${plan.targetQty} pieces are made up (${pieces} given)`, 422);
    const { id: newId, label: made } = await this.shareOf(ctx, wo, plan.targetQty, pieces, { relation: MADE_UP_AS, reason: `Make-up of ${label}: ${short.pieces} ${short.unit} short by QC scrap`,
      notes: `Make-up of ${label}: ${short.lines.map((l) => `${l.scrap} ${l.unit} scrapped at ${l.seq} ${l.label}`).join('; ')}` });
    await this.qc.settle(ctx, short.lines.map((l) => l.id), { shortage: 'make_up', makeUpWoId: newId });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'update', changes: [{ field: 'QC scrap', from: `${short.pieces} ${short.unit} short`, to: `made up by ${made}` }], reason: `${made}: ${pieces} ${short.unit}` });
    return { ...(await this.shortage(ctx, id)), made: { id: newId, number: made } };
  }

  /**
   * A small work order of the same job (a make-up, a sample): the same plan, route and tools, each operation's figures and
   * its MR's lines the plan's share of `pieces`. Its material is needed now
   */
  private async shareOf(ctx: Ctx, wo: typeof workOrders.$inferSelect, planned: number, pieces: number, f: { relation: string; reason: string; notes: string; sample?: boolean }) {
    const id = wo.id;
    const today = await this.today(ctx, wo.companyId);
    const need = proposedNeedBy(today, 0, today);
    const newId = randomUUID();
    await this.docs.register(ctx, { id: newId, docType: WORK_ORDER, companyId: wo.companyId, plantId: wo.plantId, from: { id, relation: f.relation }, reason: f.reason });
    await ctx.tx.insert(workOrders).values({
      id: newId, tenantId: ctx.tenantId, companyId: wo.companyId, plantId: wo.plantId, jobPlanId: wo.jobPlanId, jobSheetId: wo.jobSheetId, sheetRevision: wo.sheetRevision,
      orderId: wo.orderId, targetQty: pieces, dueDate: wo.dueDate, priority: wo.priority, needBy: need.needBy, needByProposed: need.needBy, standardDays: 0, makeUpOf: id,
      sample: !!f.sample, notes: f.notes.slice(0, 2000), createdBy: ctx.userId,
    });
    const ops = await ctx.tx.select().from(workOrderOperations).where(eq(workOrderOperations.woId, id)).orderBy(asc(workOrderOperations.seq));
    await ctx.tx.insert(workOrderOperations).values(ops.map((o) => ({
      tenantId: ctx.tenantId, woId: newId, seq: o.seq, operation: o.operation, after: o.after, planSeq: o.planSeq, orderId: o.orderId,
      inQty: makeUpShare(o.inQty, pieces, planned, true), inUnit: o.inUnit, outUnit: o.outUnit,
      // So many out of each in stays so: 56 sheets of 4 UPS give 224
      outQty: o.inQty > 0 && o.outQty % o.inQty === 0 ? makeUpShare(o.inQty, pieces, planned, true) * (o.outQty / o.inQty) : makeUpShare(o.outQty, pieces, planned, true),
    })));
    await this.makeMr(ctx, newId);
    return { id: newId, label: (await this.docs.get(ctx, newId)).label };
  }

  // ------------------------------------------------------------------ a sample first (owner 2027-01-01)

  /** Its sample jobs, the newest last, each with the customer's word; cancelled ones left out */
  private async samplesOf(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select({ id: workOrders.id, number: documents.number, status: documents.status, targetQty: workOrders.targetQty, result: workOrders.sampleResult, by: workOrders.sampleBy, on: workOrders.sampleOn, note: workOrders.sampleNote })
      .from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(and(eq(workOrders.makeUpOf, id), eq(workOrders.sample, true), isNull(workOrders.cancelledAt))).orderBy(asc(workOrders.createdAt));
    return rows.map((r) => ({ ...r, number: this.docs.labelOf(WORK_ORDER, r.number) }));
  }

  /** Why no sample job can be made of it now; null: one may */
  private sampleWhy(wo: typeof workOrders.$inferSelect, label: string, status: string, released: boolean, samples: Awaited<ReturnType<WorkOrderService['samplesOf']>>): string | null {
    if (wo.makeUpOf) return `${label} is itself ${wo.sample ? 'a sample' : 'a make-up'} job`;
    if (released || !['created', 'material_pending', 'ready_to_schedule'].includes(status)) return 'A sample is made before the job is released';
    const last = samples.at(-1);
    return last && last.result !== 'changes' ? (last.result === 'approved' ? `The customer approved ${last.number}` : `${last.number} waits for the customer's word`) : null;
  }

  /**
   * A sample job (owner 2027-01-01): a few pieces made first for the customer, by a small work order of the same plan, with
   * its own MR. The job itself is not released until the customer's word on it is recorded as approved
   */
  async makeSample(ctx: Ctx, id: string, input: { pieces?: unknown }) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const wo = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const released = await ctx.tx.select({ seq: workOrderOperations.seq }).from(workOrderOperations).where(and(eq(workOrderOperations.woId, id), sql`${workOrderOperations.releasedAt} is not null`)).limit(1);
    const why = this.sampleWhy(wo, doc.label, doc.status, released.length > 0, await this.samplesOf(ctx, id));
    if (why) throw new DomainError(why, 409);
    const pieces = Number(input.pieces);
    if (!Number.isInteger(pieces) || pieces <= 0) throw new DomainError('How many sample pieces? A whole number above 0', 422);
    if (pieces >= wo.targetQty) throw new DomainError(`A sample is fewer than the job's ${wo.targetQty} pieces (${pieces} given)`, 422);
    const plan = await this.plans.get(ctx, wo.jobPlanId);
    const made = await this.shareOf(ctx, wo, plan.targetQty, pieces, { relation: SAMPLE_AS, reason: `Sample of ${doc.label}: ${pieces} pieces for the customer's approval`, notes: `Sample of ${doc.label} for the customer's approval`, sample: true });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'update', changes: [{ field: 'sample', from: null, to: made.label }], reason: `${pieces} pieces for the customer's approval` });
    return { ...(await this.get(ctx, id)), made: { id: made.id, number: made.label } };
  }

  /**
   * The customer's word on a sample (owner 2027-01-01): approved, or changes asked (with what), who said it and when. Once
   * something of it is made. Approved, its job may be released
   */
  async sampleAnswer(ctx: Ctx, id: string, input: { result?: unknown; by?: unknown; on?: unknown; note?: unknown }) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const wo = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    if (!wo.sample) throw new DomainError(`${doc.label} is not a sample job`, 409);
    if (wo.sampleResult) throw new DomainError(`The customer's word on ${doc.label} is recorded already`, 409);
    const why = await this.sampleAnswerWhy(ctx, id, doc.status);
    if (why) throw new DomainError(why, 409);
    const result = (['approved', 'changes'] as const).find((r) => r === input.result);
    if (!result) throw new DomainError('Did the customer approve the sample, or ask for changes?', 422);
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const by = text(input.by);
    if (by.length < 2 || by.length > 120) throw new DomainError('Who at the customer said so? Give their name (2 to 120 characters)', 422);
    const today = await this.today(ctx, wo.companyId);
    const on = text(input.on) || today;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(on))) throw new DomainError('The day the customer said so is not a date', 422);
    if (on > today) throw new DomainError('The day the customer said so is after today', 422);
    const note = text(input.note);
    if (result === 'changes' && note.length < MIN_REASON) throw new DomainError(`What does the customer want changed (at least ${MIN_REASON} characters)?`, 422);
    if (note.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    await ctx.tx.update(workOrders).set({ sampleResult: result, sampleBy: by, sampleOn: on, sampleNote: note || null }).where(eq(workOrders.id, id));
    await this.docs.touch(ctx, id);
    const change = [{ field: 'sample', from: 'waits for the customer', to: result === 'approved' ? 'approved' : 'changes asked' }];
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'update', changes: change, reason: `${by}, ${on}${note ? `: ${note}` : ''}` });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: wo.makeUpOf as string, action: 'update', changes: change, reason: `${doc.label}: ${by}, ${on}${note ? `: ${note}` : ''}` });
    return this.get(ctx, id);
  }

  private async sampleAnswerWhy(ctx: Ctx, id: string, status: string): Promise<string | null> {
    if (!['running', 'completed', 'closed'].includes(status)) return 'Once the sample is made';
    const [out] = (await ctx.tx.execute<{ id: string }>(sql`select id from work_order_outputs where wo_id = ${id} and cancelled_at is null and good_qty > 0 limit 1`)).rows;
    return out ? null : 'Once the sample is made';
  }

  /** Close short (owner 2026-12-26): QC's scrap not settled yet is not made up, with a reason (Master › Reasons › Close short) */
  async closeShort(ctx: Ctx, id: string, input: ShortInput) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const short = await this.shortage(ctx, id);
    if (short.closeShortWhy) throw new DomainError(short.closeShortWhy, 409);
    const r = await reasonByCode(ctx, 'close_short', typeof input.reason === 'string' ? input.reason : null);
    if (!r) throw new DomainError(`Why is it not made up (${short.pieces} ${short.unit} short)? Choose a reason (Master › Reasons › Close short)`, 422);
    if (!r.active) throw new DomainError(`"${r.label}" is turned off (Master › Reasons)`, 422);
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (note.length > 500) throw new DomainError('The note is at most 500 characters', 422);
    if (r.needsNote && !note) throw new DomainError(`"${r.label}" needs a note: say why`, 422);
    await this.qc.settle(ctx, short.lines.map((l) => l.id), { shortage: 'close_short', reasonId: r.id, note: note || null });
    await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'update', changes: [{ field: 'QC scrap', from: `${short.pieces} ${short.unit} short`, to: 'closed short' }], reason: `${r.label}${note ? `: ${note}` : ''}` });
    return this.shortage(ctx, id);
  }

  /** Its slots taken off the board (all, or those given) and their tools freed: cancelled with why, kept as history */
  async dropSlots(ctx: Ctx, woId: string, reason: string, slotIds?: string[]) {
    const where = and(eq(scheduleSlots.woId, woId), eq(scheduleSlots.status, 'assigned'), slotIds ? inArray(scheduleSlots.id, slotIds) : undefined);
    const gone = await ctx.tx.update(scheduleSlots).set({ status: 'cancelled', cancelReason: reason.slice(0, 500) }).where(where).returning({ id: scheduleSlots.id });
    if (gone.length) await ctx.tx.update(toolReservations).set({ status: 'released' }).where(and(inArray(toolReservations.slotId, gone.map((g) => g.id)), eq(toolReservations.status, 'active')));
    return gone.length;
  }

  /** The operations' words of these work orders, by `woId:seq` (the board's slots say what they are) */
  async operationLabels(ctx: Ctx, woIds: string[]) {
    const out = new Map<string, string>();
    if (!woIds.length) return out;
    const kinds = await this.opTypes.catalogue(ctx);
    const rows = await ctx.tx.select({
      woId: workOrderOperations.woId, seq: workOrderOperations.seq, operation: workOrderOperations.operation, orderId: workOrderOperations.orderId, sob: sobOfOrder,
    }).from(workOrderOperations).innerJoin(workOrders, eq(workOrders.id, workOrderOperations.woId)).where(inArray(workOrderOperations.woId, woIds));
    for (const r of rows) {
      const several = new Set(rows.filter((x) => x.woId === r.woId && x.orderId).map((x) => x.orderId)).size > 1;
      out.set(`${r.woId}:${r.seq}`, `${kinds.has(r.operation) ? kinds.label(r.operation) : r.operation}${several && r.orderId && r.sob ? ` · ${r.sob}` : ''}`);
    }
    return out;
  }

  /** Whether its MR is approved: planning starts then (owner 2026-12-24); each operation's material is checked at its release */
  private notReady(mr: { number: string; status: string } | null): string[] {
    if (!mr) return ['it has no MR'];
    return mr.status !== 'approved' ? [`${mr.number} is ${mr.status.replace(/_/g, ' ')}`] : [];
  }

  /**
   * Lines not fully reserved yet, each with its word (an MR not approved yet: that). A fulfilled MR (everything approved
   * on it issued, as once the first step took the board) holds back no later step: its lines say Issued. A rejected line
   * holds its step back until the requester asks for it again or accepts the rejection, the job then going on without it
   * (owner 2027-01-02); another paper refused (alternativeOf) is no need of its own: the paper it stood in for is
   */
  private linesNotHeld(mr: { number: string; status: string } | null, lines: { id: string; itemName: string; specification: string; decision: string; rejectionOpen: boolean; alternativeOf: string | null }[], words: Map<string, string>): string[] {
    const mrWhy = mr?.status === 'fulfilled' ? [] : this.notReady(mr);
    if (mrWhy.length) return mrWhy;
    const waits = (l: (typeof lines)[number]) => (l.decision === 'rejected' ? l.rejectionOpen && !l.alternativeOf : !HELD_WORDS.includes(words.get(l.id) ?? ''));
    return lines.filter(waits).map((l) => `${l.itemName}${l.specification ? ` (${l.specification})` : ''}: ${l.decision === 'rejected' ? `Rejected, resubmit it or accept the rejection on ${mr?.number}` : words.get(l.id)}`);
  }

  /**
   * Ready to schedule (PDF page 4, page 24 Scheduling gate; owner 2026-12-24): its one button once its MR is approved,
   * so planning starts while the material comes in. Each operation's own material is checked when it is released
   */
  async markReady(ctx: Ctx, id: string) {
    const view = await this.get(ctx, id);
    if (view.status !== 'material_pending') throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: only a work order waiting for material is made ready to schedule`, 409);
    if (view.readyWhy.length) throw new DomainError(`${view.number} is not ready to schedule: ${view.readyWhy.join('; ')}`, 409);
    await this.docs.transition(ctx, { id, action: 'ready' });
    return this.get(ctx, id);
  }

  /**
   * One operation released to stores and the shop floor (PDF page 8, the production manager's right; owner 2026-12-24:
   * on its own card of the Schedule Board, in route order): every blocking check of its checklist passed, read again
   * under the work order's lock. The work order is Released from its first one. Its tools are reserved for its slot by
   * the board first (ScheduleService.releaseOperation)
   */
  async releaseOperation(ctx: Ctx, id: string, seq: number) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const view = await this.get(ctx, id);
    if (!CHECKED_AT.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: its operations are released once it is Ready to schedule`, 409);
    const op = view.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${view.number} has no operation ${seq}`, 404);
    if (op.released) throw new DomainError(`Operation ${seq} (${op.label}) is released already`, 409);
    if (op.releaseWhy.length) throw new DomainError(`Operation ${seq} (${op.label}) is not released: ${op.releaseWhy.join('; ')}`, 409);
    await ctx.tx.update(workOrderOperations).set({ releasedAt: new Date(), releasedBy: ctx.userId }).where(and(eq(workOrderOperations.woId, id), eq(workOrderOperations.seq, seq)));
    if (view.status === 'ready_to_schedule') await this.docs.transition(ctx, { id, action: 'release', reason: `Operation ${seq} ${op.label} released` });
    else await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'event', kind: 'operation_released', changes: [{ field: 'released', label: `Operation ${seq} ${op.label}`, from: null, to: 'released' }], reason: `Operation ${seq} ${op.label} released` });
    return this.get(ctx, id);
  }

  /** Every operation released in route order (scripts and tests; the screens release one card at a time) */
  async releaseAll(ctx: Ctx, id: string, releaseOne: (seq: number) => Promise<unknown>) {
    for (const op of (await this.get(ctx, id)).operations) if (!op.released) await releaseOne(op.seq);
    return this.get(ctx, id);
  }

  /**
   * One operation taken back to scheduling with why (a problem found after its release, PDF page 8 step 04): its slot
   * and reservations stay, to change on the board. Refused once it is started or material is asked or issued for it,
   * and while an operation after it is released (the last one released goes back first). The last one back puts the
   * work order back to Ready to schedule
   */
  async unreleaseOperation(ctx: Ctx, id: string, seq: number, reason: unknown) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`Say why it goes back to scheduling (at least ${MIN_REASON} characters)`, 422);
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const view = await this.get(ctx, id);
    const op = view.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${view.number} has no operation ${seq}`, 404);
    if (!op.released) throw new DomainError(`Operation ${seq} (${op.label}) is not released`, 409);
    if (op.run) throw new DomainError(`Operation ${seq} (${op.label}) is started on the shop floor: it stays released`, 409);
    const slip = op.issueRequests.find((r) => r.status !== 'cancelled');
    if (slip) throw new DomainError(`${slip.number} is ${slip.status === 'draft' ? 'asked' : 'issued'} for operation ${seq} (${op.label}): ${slip.status === 'draft' ? 'cancel it' : 'return it on the slip'} first`, 409);
    if (view.mr?.lines.some((l) => l.stepSeqs.includes(seq) && l.issuedQty > 0)) throw new DomainError(`Operation ${seq} (${op.label}) has material issued to it: it stays released`, 409);
    const later = view.operations.filter((o) => o.released && o.after.includes(seq));
    if (later.length) throw new DomainError(`Take ${later.map((o) => `operation ${o.seq} (${o.label})`).join(', ')} back first: ${later.length > 1 ? 'they come' : 'it comes'} after this one`, 409);
    await ctx.tx.update(workOrderOperations).set({ releasedAt: null, releasedBy: null }).where(and(eq(workOrderOperations.woId, id), eq(workOrderOperations.seq, seq)));
    const left = view.operations.filter((o) => o.released && o.seq !== seq);
    if (!left.length && view.status === 'released') await this.docs.transition(ctx, { id, action: 'unrelease', reason: `Operation ${seq} ${op.label}: ${why}` });
    else await this.audit.record(ctx, { docType: WORK_ORDER, docId: id, action: 'event', kind: 'operation_unreleased', changes: [{ field: 'released', label: `Operation ${seq} ${op.label}`, from: 'released', to: null }], reason: `Operation ${seq} ${op.label}: ${why}` });
    return this.get(ctx, id);
  }

  /**
   * An operation's issue request (PDF page 9 step 01, the supervisor's): a draft issue slip of the stores with the
   * operation's store-kept lines still to issue, each its whole balance, to the person asking. Stores picks it by lot,
   * earliest expiry first, and Issue moves it into the job's work in process (store down, floor up, still held for the
   * job). Floor-kept items (inks, coatings, glue on the floor) are not issued: they are used from the floor at the step.
   * Refused while the operation's last request is still a draft
   */
  async requestIssue(ctx: Ctx, id: string, seq: number) {
    await ctx.tx.execute(sql`select id from documents where id = ${id} for update`);
    const view = await this.get(ctx, id);
    if (!ISSUING.includes(view.status)) throw new DomainError(`${view.number} is ${view.status.replace(/_/g, ' ')}: material is issued to a released work order`, 409);
    const op = view.operations.find((o) => o.seq === seq);
    if (!op) throw new DomainError(`${view.number} has no operation ${seq}`, 404);
    if (!op.released) throw new DomainError(`Operation ${seq} (${op.label}) is not released yet: its material is issued once it is released`, 409);
    if (op.mode === 'outside') throw new DomainError(`Operation ${seq} (${op.label}) is placed at a job worker: ${OUTSIDE_NO_ISSUE.charAt(0).toLowerCase()}${OUTSIDE_NO_ISSUE.slice(1)}`, 409);
    const open = op.issueRequests.find((r) => r.status === 'draft');
    if (open) throw new DomainError(`${open.number} for operation ${seq} (${op.label}) is still a draft: issue it or cancel it first`, 409);
    if (!view.mr) throw new DomainError(`${view.number} has no MR`, 409);
    const mine = view.mr.lines.filter((l) => l.stepSeqs.includes(seq));
    const lines = mine.filter((l) => !l.atFloor && l.stillToIssue > 0);
    if (!lines.length) {
      throw new DomainError(`Nothing to issue for operation ${seq} (${op.label}): ${!mine.length ? 'it uses no material of the MR'
        : mine.every((l) => l.atFloor) ? 'its material is kept on the floor and used there at the step' : 'all of its store material is issued'}`, 409);
    }
    const remarks = `For ${view.number} operation ${seq} ${op.label}${op.placedOn ? `, ${op.placedOn}` : ''}`;
    const mi = await this.issues.create(ctx, { mrId: view.mr.id, issuedTo: ctx.userId ?? undefined, remarks, lines: lines.map((l) => ({ mrLineId: l.id, quantity: l.stillToIssue, uom: l.uom })) });
    await ctx.tx.insert(workOrderIssues).values({ tenantId: ctx.tenantId, woId: id, seq, issueId: mi.id, createdBy: ctx.userId });
    return this.get(ctx, id);
  }

  /** What every operation's release checklist shares, read now (PDF page 8): the sheet, its artworks and orders, the plan, the settings */
  private async releaseBase(ctx: Ctx, wo: typeof workOrders.$inferSelect, sheetLabel: string) {
    const [sheet] = await ctx.tx.select({ revision: jobSheets.revision }).from(jobSheets).where(eq(jobSheets.id, wo.jobSheetId)).limit(1);
    const rows = await ctx.tx.select({ artwork: documents.number, status: documents.status, heldAt: ordersReceived.heldAt, orderStatus: sql<string | null>`(select d.status from documents d where d.id = ${qualified(jobSheetRows.orderId)})`, order: sql<string | null>`(select d.number from documents d where d.id = ${qualified(jobSheetRows.orderId)})` })
      .from(jobSheetRows).innerJoin(documents, eq(documents.id, jobSheetRows.artworkId)).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId))
      .where(eq(jobSheetRows.sheetId, wo.jobSheetId)).orderBy(asc(jobSheetRows.lineNo));
    const plan = await this.plans.get(ctx, wo.jobPlanId);
    const scope = { plantId: wo.plantId };
    const late = (await this.settings.get<string>(ctx, RELEASE_LATE, scope)).value;
    return {
      sheetRevision: sheet?.revision ?? wo.sheetRevision, plannedRevision: wo.sheetRevision, jobSheetNumber: sheetLabel,
      artworksNotApproved: rows.filter((r) => r.status !== 'approved').map((r) => `${r.artwork} (${r.status.replace(/_/g, ' ')})`),
      incompleteLines: plan.lines.filter((l) => l.status !== 'complete').map((l) => KIND_WORDS[l.kind] ?? l.kind),
      toolsAtRelease: (await this.settings.get<string[]>(ctx, RELEASE_TOOLS, scope)).value,
      heldOrders: [...new Set(rows.filter((r) => r.heldAt).map((r) => r.order ?? 'its order'))],
      cancelledOrders: [...new Set(rows.filter((r) => r.orderStatus === 'cancelled').map((r) => r.order ?? 'its order'))],
      everyOrderCancelled: rows.length > 0 && rows.every((r) => r.orderStatus === 'cancelled'),
      afterDays: (await this.settings.get<number>(ctx, RELEASE_AFTER_DAYS, scope)).value, dueDate: wo.dueDate,
      sampleWaits: wo.makeUpOf ? null : this.sampleWaits(await this.samplesOf(ctx, wo.id)),
      late: (RELEASE_LATE_RULES as readonly string[]).includes(late) ? late as (typeof RELEASE_LATE_RULES)[number] : 'allow',
    };
  }

  /** What its sample still keeps waiting; null: none was made, or the customer approved it */
  private sampleWaits(samples: Awaited<ReturnType<WorkOrderService['samplesOf']>>): string | null {
    const last = samples.at(-1);
    if (!last || last.result === 'approved') return null;
    return last.result === 'changes' ? `The customer asked changes on the sample ${last.number}: make the next sample, or cancel it` : `The sample ${last.number} waits for the customer's approval`;
  }

  /** An issue of lines whose operation is not released yet: refused, naming it */
  private async refuseUnreleased(ctx: Ctx, e: MrJobIssuing) {
    if (!e.mrLineIds?.length) return;
    const view = await this.get(ctx, e.jobDocId);
    for (const l of view.mr?.lines ?? []) {
      if (!e.mrLineIds.includes(l.id)) continue;
      // Shared by the sales orders' own operations: once one of them is released
      const its = view.operations.filter((o) => l.stepSeqs.includes(o.seq));
      const op = its.find((o) => !o.released);
      if (op && !its.some((o) => o.released)) throw new DomainError(`${l.itemName} on ${e.mrNumber} is for operation ${op.seq} (${op.label}) of ${view.number}: it is issued once that operation is released`, 409);
    }
  }

  // ------------------------------------------------------------------ its MR's steps (MrJobHooks, in the MR's transaction)

  /**
   * An MR for a work order (PDF page 21: one active MR a work order, every plan line on it): only its job MR, while the
   * work order is Created, with the plan's lines as planned; its submit moves the work order to Material pending
   */
  async checkMr(ctx: Ctx, e: MrJobCheck) {
    const doc = await this.docs.get(ctx, e.jobDocId);
    if (e.mrType !== 'job') throw new DomainError(`${doc.label} takes only its own MR, made with it`, 409);
    if (e.stage === 'create' || e.stage === 'update') {
      if (doc.status !== 'created') throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: its MR is not changed now`, 409);
      if (e.stage === 'create' && await this.liveMr(ctx, e.jobDocId)) throw new DomainError(`${doc.label} has its MR already: one MR a work order`, 409);
      const wo = await this.header(ctx, e.jobDocId);
      const planned = await this.planLines(ctx, wo.jobPlanId, wo.targetQty);
      const inStock = await Promise.all(planned.map(async (p) => ({ ...p, quantity: await this.items.toStockUnits(ctx, p.itemId, p.quantity, p.uom) })));
      const differ = linesDiffer(inStock, e.lines);
      if (differ.length) throw new DomainError(`${doc.label}'s MR asks what its plan says (a change is a new plan): ${differ.join('; ')}`, 422);
    }
    if (e.stage === 'submit') {
      if (doc.status === 'created') await this.docs.transition(ctx, { id: e.jobDocId, action: 'send_mr' });
      else if (doc.status !== 'material_pending' && doc.status !== 'ready_to_schedule') throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: its MR is not sent now`, 409);
    }
  }

  /** Its MR cancelled: a work order waiting for material is Created again (its page makes the MR again) */
  async mrCancelled(ctx: Ctx, e: MrJobCancelled) {
    const doc = await this.docs.get(ctx, e.jobDocId);
    if (doc.status === 'released') throw new DomainError(`${doc.label} is released: take its operations back to scheduling on the Shop Floor before ${e.mrNumber} is cancelled`, 409);
    if (doc.status === 'running') throw new DomainError(`${doc.label} is running on the shop floor: ${e.mrNumber} is not cancelled now`, 409);
    if (doc.status === 'material_pending' || doc.status === 'ready_to_schedule') {
      await this.docs.transition(ctx, { id: e.jobDocId, action: 'mr_back', reason: `${e.mrNumber} cancelled: ${e.reason}` });
      // Its slots and tool reservations go with it: it is scheduled again once its material is reserved again
      await this.dropSlots(ctx, e.jobDocId, `${e.mrNumber} cancelled`);
    }
  }

  /** What MR lists show of work orders: their SOBs (through the Job Sheet's rows) and customers */
  async describe(ctx: Ctx, ids: string[]): Promise<Map<string, MrJobSummary>> {
    if (!ids.length) return new Map();
    const rows = await ctx.tx.select({ woId: workOrders.id, sob: sql<string | null>`(select d.number from documents d where d.id = ${qualified(jobSheetRows.sobId)})`, customer: clients.name })
      .from(workOrders).innerJoin(jobSheetRows, eq(jobSheetRows.sheetId, workOrders.jobSheetId)).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).where(inArray(workOrders.id, ids));
    const out = new Map<string, MrJobSummary>();
    for (const r of rows) {
      const s = out.get(r.woId) ?? { sobNumbers: [], customers: [] };
      if (r.sob && !s.sobNumbers.includes(r.sob)) s.sobNumbers.push(r.sob);
      if (!s.customers.includes(r.customer)) s.customers.push(r.customer);
      out.set(r.woId, s);
    }
    return out;
  }

  // ------------------------------------------------------------------ read

  private async header(ctx: Ctx, id: string) {
    const [wo] = await ctx.tx.select().from(workOrders).where(eq(workOrders.id, id)).limit(1);
    if (!wo) throw new DomainError('Work Order not found', 404);
    return wo;
  }

  /**
   * The tools the job needs (PDF page 3: plates, the die, foil and embossing blocks), from Process Approval: each kind
   * the sheet needs, its steps (a tool given: the tool and its condition) or none sent yet. Shown only here; their
   * readiness gates the release (a later step)
   */
  private async toolsOf(ctx: Ctx, sheetId: string) {
    const of = await this.steps.ofSheet(ctx, sheetId);
    const out: { kind: string; label: string; stepId: string | null; stepNumber: string | null; stepStatus: string | null; toolId: string | null; toolCode: string | null; condition: string | null; state: ToolState; says: string; ready: boolean }[] = [];
    for (const need of of.needs.filter((n) => n.needed)) {
      const mine = of.steps.filter((s) => s.kind === need.kind && s.status !== 'cancelled');
      if (!mine.length) out.push({ kind: need.kind, label: need.label, stepId: null, stepNumber: null, stepStatus: null, toolId: null, toolCode: null, condition: null, state: 'not_requested', says: TOOL_STATES.not_requested, ready: false });
      for (const s of mine) {
        const tool = s.toolId && TOOL_GIVEN.includes(s.status) ? await this.tools.get(ctx, s.toolId) : null;
        const held = tool && tool.condition === 'ready' ? await ctx.tx.select({ id: toolReservations.id }).from(toolReservations)
          .innerJoin(workOrders, eq(workOrders.id, toolReservations.woId)).where(and(eq(toolReservations.toolId, tool.id), eq(toolReservations.status, 'active'), eq(workOrders.jobSheetId, sheetId))).limit(1) : [];
        const state = held.length ? 'reserved' : toolState(s.status, tool?.condition ?? null);
        out.push({
          kind: need.kind, label: need.label, stepId: s.id, stepNumber: s.number, stepStatus: s.status, toolId: tool?.id ?? null, toolCode: tool?.code ?? null, condition: tool?.condition ?? null,
          state, says: `${tool ? tool.code : s.number}: ${TOOL_STATES[state]}`, ready: state === 'ready' || state === 'reserved',
        });
      }
    }
    return out;
  }

  /**
   * Tooling Requests (PDF pages 3, 19): every tool the open work orders need, each with where it stands and its one next
   * action (raise the request, follow the step, inspect the tool). Open = created, material pending, ready to schedule.
   * ?tab= to_request / in_progress / not_ready / ready; ?q= a word of the work order, product, step or tool. Due first
   */
  async tooling(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await this.toolRows(ctx);
    const states = query.tab && TOOL_TABS[query.tab] ? TOOL_TABS[query.tab] : null;
    const word = query.q?.trim().toLowerCase();
    const rows = all.filter((r) => (!states || states.includes(r.state)) && (!word || [r.woNumber, r.productName, r.stepNumber, r.toolCode, r.label, r.jobSheetNumber].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    return paged(rows.slice((page - 1) * limit, page * limit), rows.length, { page, limit });
  }

  /** How many of the open work orders' tools stand in each tab */
  async toolingCounts(ctx: Ctx) {
    const all = await this.toolRows(ctx);
    const out: Record<string, number> = { all: all.length };
    for (const [tab, states] of Object.entries(TOOL_TABS)) out[tab] = all.filter((r) => states.includes(r.state)).length;
    return out;
  }

  private async toolRows(ctx: Ctx) {
    const open = await ctx.tx.select({ id: workOrders.id, number: documents.number, status: documents.status, jobSheetId: workOrders.jobSheetId, dueDate: workOrders.dueDate, priority: workOrders.priority, orderId: workOrders.orderId })
      .from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(and(inArray(documents.status, OPEN_WO), inPlants(ctx, workOrders.plantId))).orderBy(asc(workOrders.dueDate), desc(workOrders.createdAt));
    const out = [];
    for (const w of open) {
      const rows = await ctx.tx.select({ orderId: jobSheetRows.orderId, productName: products.name }).from(jobSheetRows).innerJoin(ordersReceived, eq(ordersReceived.id, jobSheetRows.orderId))
        .leftJoin(products, eq(products.id, ordersReceived.productId)).where(eq(jobSheetRows.sheetId, w.jobSheetId)).orderBy(asc(jobSheetRows.lineNo));
      const productName = productsWord(rows);
      const sheet = await this.docs.get(ctx, w.jobSheetId);
      // A tool whose operations have all finished is done with on this order (back to inspection for the next job):
      // not a request of it any more (owner 2026-12-25: PS-2026-3310 "To inspect" after its Printing was done)
      const ops = await ctx.tx.select({ operation: workOrderOperations.operation, finished: sql<boolean>`exists (select 1 from ${workOrderRuns} r where r.wo_id = ${qualified(workOrderOperations.woId)} and r.seq = ${qualified(workOrderOperations.seq)} and r.status = 'done')
        and not exists (select 1 from ${workOrderRuns} r where r.wo_id = ${qualified(workOrderOperations.woId)} and r.seq = ${qualified(workOrderOperations.seq)} and r.status <> 'done')` })
        .from(workOrderOperations).where(eq(workOrderOperations.woId, w.id));
      const usedBy = (kind: string) => ops.filter((o) => (OPERATION_TOOLS[o.operation] ?? []).includes(kind));
      const doneWith = (kind: string) => usedBy(kind).length > 0 && usedBy(kind).every((o) => o.finished);
      for (const t of (await this.toolsOf(ctx, w.jobSheetId)).filter((x) => !doneWith(x.kind))) {
        out.push({
          id: `${w.id}|${t.kind}|${t.stepId ?? ''}`, woId: w.id, woNumber: this.docs.labelOf(WORK_ORDER, w.number), woStatus: w.status, dueDate: w.dueDate, priority: w.priority, productName,
          jobSheetId: w.jobSheetId, jobSheetNumber: sheet.label, ...t, word: TOOL_STATES[t.state],
        });
      }
    }
    return out;
  }

  /**
   * Its sales orders (each once, its rows' UPS and pieces together), the sheet's UPS and its paper cut. A make-up work
   * order asks each order its share of what is made up
   */
  private async ordersOf(ctx: Ctx, wo: typeof workOrders.$inferSelect) {
    const plan = await this.plans.get(ctx, wo.jobPlanId);
    const orders = ordersOf(plan.orders).map((o) => {
      const rows = plan.orders.filter((x) => x.orderId === o.orderId);
      const asked = rows.reduce((t, r) => t + r.productionQty, 0);
      return {
        orderId: o.orderId, orderNumber: rows[0].orderNumber, sobId: rows[0].sobId, sobNumber: rows[0].sobNumber, productName: rows[0].productName, clientName: rows[0].clientName, ups: o.ups,
        quantity: wo.makeUpOf ? makeUpShare(asked, wo.targetQty, plan.targetQty, true) : asked,
      };
    });
    return { orders, ups: plan.ups, paperCut: plan.paperCut };
  }

  /** One work order: the job, its dates, its process orders, its MR (status only, no stock), its tools and the next button */
  async get(ctx: Ctx, id: string) {
    const wo = await this.header(ctx, id);
    const doc = await this.docs.get(ctx, id);
    const kinds = await this.opTypes.catalogue(ctx);
    // Where each is placed (the Schedule Board): the machine or job worker, the day and shift; the operator is the
    // supervisor's on the day
    const slots = await ctx.tx.select({ seq: scheduleSlots.seq, mode: scheduleSlots.mode, machine: machines.name, shift: shifts.name, date: scheduleSlots.slotDate, sendDate: scheduleSlots.sendDate, returnDate: scheduleSlots.returnDate, startsAt: scheduleSlots.startsAt, endsAt: scheduleSlots.endsAt })
      .from(scheduleSlots).leftJoin(machines, eq(machines.id, scheduleSlots.machineId)).leftJoin(shifts, eq(shifts.id, scheduleSlots.shiftId))
      .where(and(eq(scheduleSlots.woId, id), eq(scheduleSlots.status, 'assigned')));
    // Every sales order on it (owner 2026-12-28): its product, customer, UPS and quantity
    const { orders, ups, paperCut } = await this.ordersOf(ctx, wo);
    const labels = await this.operationLabels(ctx, [id]);
    const operations = (await ctx.tx.select().from(workOrderOperations).where(eq(workOrderOperations.woId, id)).orderBy(asc(workOrderOperations.seq))).map((o) => {
      const p = slots.find((x) => x.seq === o.seq);
      const own = orders.find((x) => x.orderId === o.orderId) ?? null;
      return {
        seq: o.seq, operation: o.operation, label: labels.get(`${id}:${o.seq}`) as string, process: kinds.has(o.operation) ? kinds.label(o.operation) : o.operation,
        // The plan's step it does, and the sales order it is for after Blanking (none: the whole sheet's)
        planSeq: o.planSeq ?? o.seq, orderId: o.orderId, orderNumber: own?.orderNumber ?? null, sobNumber: own?.sobNumber ?? null, orderProduct: own?.productName ?? null, orderClient: own?.clientName ?? null,
        after: o.after, inQty: o.inQty, inUnit: o.inUnit, outQty: o.outQty, outUnit: o.outUnit,
        placed: !!p,
        // Released on its card on the Shop Floor (owner 2026-12-24), and its checklist until then (filled in below)
        released: !!o.releasedAt, releasedAt: o.releasedAt,
        releaseChecks: [] as ReturnType<typeof releaseChecks>, releaseWhy: [] as string[],
        usesStore: false, issueRequests: [] as { id: string; number: string | null; status: string }[], issueWhy: '' as string,
        // Released: Ready in route order (the first ones; a later one waits for those before it, PDF page 8 step 03);
        // started: its run's word (Running, Paused: why, Done). Filled in below
        state: null as string | null,
        run: null as RunSummary | null,
        // The ones before it not finished yet ("2 Coating"), while it waits for them to be placed and released (owner 2026-12-25)
        waitsFor: [] as string[],
        // How it is placed on the board: machine, manual (by hand) or outside (job work); null: not placed
        mode: p ? p.mode : null,
        machine: p ? (p.mode === 'manual' ? 'By hand' : p.machine) : null,
        shift: p ? (p.mode === 'outside' ? `Out ${day(p.sendDate)}, back ${day(p.returnDate)}` : `${day(p.date)} ${p.shift ?? ''}`.trim()) : null,
        // The same with its year, for what is written on a document (the Material Issue's remarks)
        placedOn: p ? (p.mode === 'outside' ? `out ${p.sendDate}, back ${p.returnDate}` : `${p.date} ${p.shift ?? ''}`.trim()) : null,
        // The last day it runs where it is placed (a job worker's return day): the Shop Floor list's Ends
        ends: p ? String((p.mode === 'outside' ? p.returnDate : p.date) ?? '').slice(0, 10) || null : null,
        operator: null,
      };
    });
    const runs = await runsOf(ctx, [id]);
    const rejected = await rejectedSheetsOf(ctx, [id]);
    // When the next one may start (owner 2026-12-24: once the one before is finished; a setting)
    const nextStarts = (await this.settings.get<string>(ctx, NEXT_STEP_STARTS, { plantId: wo.plantId })).value === 'output' ? 'output' as const : 'finished' as const;
    // In-process QC (step 9): under lot QC only what QC accepted goes on to the ones after it
    const qc = ISSUING.includes(doc.status) ? await this.qc.figures(ctx, id, qcOpsOf(id, operations, runs)) : new Map<number, OpQc>();
    const afterDone = (await this.settings.get<boolean>(ctx, PLACE_AFTER_DONE, { plantId: wo.plantId })).value !== false;
    for (const o of operations) o.run = runs.get(runKey(id, o.seq)) ?? null;
    for (const o of operations) {
      if (afterDone && !o.released) {
        o.waitsFor = o.after.map((b) => operations.find((x) => x.seq === b)).filter((b) => b && b.run?.status !== 'done').map((b) => `${b?.seq} ${b?.label}`);
      }
      if (!ISSUING.includes(doc.status)) {
        // Completed or closed: its run's word stays (Done)
        o.state = o.run ? (wo.stoppedAt && o.run.finishedAt && o.run.finishedAt.getTime() === wo.stoppedAt.getTime() ? 'Stopped' : o.run.word) : wo.stoppedAt ? 'Not done' : null;
        continue;
      }
      const waiting = o.after.filter((b) => {
        const r = runs.get(runKey(id, b));
        if (o.orderId && (qc.get(b)?.byOrder?.get(o.orderId)?.waiting ?? 0) > 0) return true;
        return nextStarts === 'finished' ? r?.status !== 'done' : !((qc.get(b)?.forward ?? r?.good ?? 0) > 0);
      });
      // Its first sheet rejected: so it reads until the supervisor has acted (owner 2026-12-27)
      o.state = rejected.has(runKey(id, o.seq)) && o.run?.status !== 'done' ? REJECTED : o.run ? o.run.word : !o.released ? 'Not released' : waiting.length ? `Waiting for ${waiting.join(', ')}` : 'Ready';
    }
    const planDoc = await this.docs.get(ctx, wo.jobPlanId);
    const sheetDoc = await this.docs.get(ctx, wo.jobSheetId);
    const [order] = await ctx.tx.select({ number: documents.number, productName: products.name, clientName: clients.name }).from(ordersReceived)
      .innerJoin(documents, eq(documents.id, ordersReceived.id)).leftJoin(products, eq(products.id, ordersReceived.productId)).leftJoin(clients, eq(clients.id, ordersReceived.clientId))
      .where(eq(ordersReceived.id, wo.orderId)).limit(1);
    const mrs = await this.mrs.ofJob(ctx, id);
    const live = mrs.find((m) => m.status !== 'cancelled') ?? null;
    const mr = live ? await this.mrs.get(ctx, live.id) : null;
    const figures = mr && mr.status !== 'draft' ? new Map((await this.mrs.figures(ctx, mr.id)).map((f) => [f.lineId, f.figures])) : new Map();
    // A paper another one was taken for (Review › Stock ▸): its own part only; nothing of it, no step waits for it
    const shared = new Set((mr?.lines ?? []).flatMap((l) => (l.alternativeOf && l.decision !== 'rejected' ? [l.alternativeOf] : [])));
    const replaced = (l: { id: string; decision: string; approvedQty: number | null }) => shared.has(l.id) && l.decision === 'approved' && l.approvedQty === 0;
    const lineWords = new Map((mr?.lines ?? []).map((l) => [l.id, replaced(l) ? OTHER_USED : mrLineWord(l.decision, figures.get(l.id), !!l.sentForRfqAt)]));
    // Each MR line's operation (MR line N is plan line N: the step that uses it; none said: the first) and whether it
    // is kept on the floor (used there at the step, not issued: PDF page 9 Floor-managed)
    const planLines = (await this.plans.get(ctx, wo.jobPlanId)).lines;
    const firstSeq = operations[0]?.seq ?? 1;
    const atFloor = mr ? await this.issues.usedAtStep(ctx, { mrType: mr.mrType, jobDocId: mr.jobDocId, plantId: mr.plantId, lines: mr.lines }) : new Set<string>();
    // Its operations: after Blanking every sales order's own (a line one order alone uses, its glue: that order's)
    // Another paper is used where the one it stands in for is
    const stepsOf = (given: { lineNo: number; itemId: string; alternativeOf?: string | null }): number[] => {
      const l = (given.alternativeOf ? (mr?.lines ?? []).find((x) => x.id === given.alternativeOf) : null) ?? given;
      const p = planLines[l.lineNo - 1];
      if (!(p && p.itemId === l.itemId && p.stepSeq)) return [firstSeq];
      const its = operations.filter((o) => o.planSeq === p.stepSeq);
      const own = p.orderId ? its.filter((o) => o.orderId === p.orderId) : [];
      return (own.length ? own : its).map((o) => o.seq).concat(its.length ? [] : [p.stepSeq]);
    };
    // Its issue requests, by operation (the stores' slips, with their status)
    const requests = await ctx.tx.select({ seq: workOrderIssues.seq, id: workOrderIssues.issueId, number: documents.number, status: documents.status })
      .from(workOrderIssues).innerJoin(documents, eq(documents.id, workOrderIssues.issueId)).where(eq(workOrderIssues.woId, id)).orderBy(asc(workOrderIssues.createdAt));
    for (const o of operations) {
      const used = (mr?.lines ?? []).filter((l) => !replaced(l) && stepsOf(l).includes(o.seq));
      const store = used.filter((l) => !atFloor.has(l.itemId));
      const draft = requests.find((r) => r.seq === o.seq && r.status === 'draft');
      Object.assign(o, {
        // Whether it takes store material at all (one kept on the floor, or none, shows no button)
        usesStore: store.length > 0,
        issueRequests: requests.filter((r) => r.seq === o.seq).map((r) => ({ id: r.id, number: r.number, status: r.status })),
        // Its next issue request: why not (its button's hover)
        issueWhy: !ISSUING.includes(doc.status) || !o.released ? 'Material is issued once this operation is released'
          // At a job worker: its store material goes with the sheets on the job work challan, no issue slip (owner 2026-12-25)
          : o.mode === 'outside' ? OUTSIDE_NO_ISSUE
          : draft ? `${draft.number} is still a draft: the store issues it`
            : !store.some((l) => l.stillToIssue > 0) ? (store.length ? 'All of its store material is issued' : used.length ? 'Its material is kept on the floor and used there at the step' : 'It uses no material of the MR') : '',
      });
    }
    const samples = wo.makeUpOf ? [] : await this.samplesOf(ctx, id);
    const tools = await this.toolsOf(ctx, wo.jobSheetId);
    const adjust = mr ? await lineAdjustmentsOf(ctx, id) : new Map();
    // The release checklist while it is scheduled or released (PDF page 8): the day its last placed operation ends
    const lastDay = slots.length ? slots.map((x) => String(x.mode === 'outside' ? x.returnDate : x.date)).sort().at(-1) as string : null;
    // Each operation's checklist (released one by one, in route order: owner 2026-12-24): its own material and tools
    if (CHECKED_AT.includes(doc.status)) {
      const base = await this.releaseBase(ctx, wo, sheetDoc.label);
      const placedOps = operations.map((o) => ({ seq: o.seq, label: o.label, placed: o.placed }));
      const woOps = operations.map((x) => x.operation);
      for (const o of operations) {
        const own = (mr?.lines ?? []).filter((l) => !replaced(l) && stepsOf(l).includes(o.seq));
        // A process asking in-process QC needs its form (PDF page 12: a process without a template can't be used)
        const gate = await this.qc.gateOf(ctx, o.operation);
        // Placed at a job worker: what comes back is always checked before it goes on (PDF page 13 step 04)
        const outside = o.mode === 'outside';
        const asksQc = gate.firstSheet || gate.lots || outside;
        const template = asksQc && !o.released ? await this.qc.templateFor(ctx, id, o.operation, woOps) : null;
        const asks = outside ? 'lots back from the job worker' : [gate.firstSheet && 'first sheet', gate.lots && 'each lot'].filter(Boolean).join(' and ');
        o.releaseChecks = releaseChecks({
          qc: asksQc ? { asks, template: o.released ? 'in use' : template ? `${template.name} v${template.version}` : null } : null,
          ...base, step: { seq: o.seq, label: o.label }, materialWhy: this.linesNotHeld(mr, own, lineWords), hasMaterial: own.length > 0,
          tools: tools.filter((t) => (OPERATION_TOOLS[o.operation] ?? []).includes(t.kind)), operations: placedOps,
          before: o.after.filter((b) => !operations.find((x) => x.seq === b)?.released).map((b) => `${b} ${operations.find((x) => x.seq === b)?.label ?? ''}`.trim()),
          finishFirst: o.waitsFor,
          lastDay: operations.every((x) => x.placed) ? lastDay : null,
        });
        o.releaseWhy = o.released ? [] : o.releaseChecks.filter((c) => c.blocks).map((c) => `${c.label}: ${c.says}`);
      }
    }
    return {
      id: wo.id, number: doc.label, status: doc.status, companyId: wo.companyId, plantId: wo.plantId,
      jobPlanId: wo.jobPlanId, jobPlanNumber: planDoc.label, jobSheetId: wo.jobSheetId, jobSheetNumber: sheetDoc.label, sheetRevision: wo.sheetRevision,
      orderId: wo.orderId, orderNumber: order?.number ?? null, productName: productsWord(orders) ?? order?.productName ?? null, clientName: [...new Set(orders.map((o) => o.clientName).filter(Boolean))].join(', ') || order?.clientName || null,
      orders, ups, paperCut,
      targetQty: wo.targetQty, dueDate: wo.dueDate, priority: wo.priority, needBy: wo.needBy,
      // A make-up work order (owner 2026-12-26): the one whose QC scrap it makes up
      makeUpOf: wo.makeUpOf ? { id: wo.makeUpOf, number: (await this.docs.get(ctx, wo.makeUpOf)).label } : null,
      // A sample first (owner 2027-01-01): of a sample, the customer's word; of the job, its samples and whether one may be made
      sample: wo.sample ? { result: wo.sampleResult, by: wo.sampleBy, on: wo.sampleOn, note: wo.sampleNote, answerWhy: wo.sampleResult ? null : await this.sampleAnswerWhy(ctx, id, doc.status) } : null,
      samples, sampleWhy: this.sampleWhy(wo, doc.label, doc.status, operations.some((o) => o.released), samples),
      needByProposed: wo.needByProposed, standardDays: wo.standardDays, needByReason: wo.needByReason,
      needByHow: proposedNeedBy(wo.dueDate, wo.standardDays, wo.needByProposed).how, notes: wo.notes, createdBy: wo.createdBy, createdAt: wo.createdAt, cancelledAt: wo.cancelledAt,
      // Stopped for good (owner 2026-12-26): when, why and what was scrapped with it
      stopped: wo.stoppedAt ? { at: wo.stoppedAt, reason: (await ctx.tx.select({ label: reasons.label }).from(reasons).where(eq(reasons.id, wo.stopReasonId as string)).limit(1))[0]?.label ?? null, note: wo.stopNote, scrap: wo.stopScrap } : null,
      steps: WO_STEPS, operations, nextStarts,
      mr: mr ? {
        id: mr.id, number: mr.number, status: mr.status, requiredBy: mr.requiredBy,
        lines: mr.lines.map((l) => {
          // Step 12: extras approved above the plan (the plan is the rest), lost at a handover, disputed at an open one
          const a = adjust.get(l.id) ?? { extra: 0, lost: 0, disputed: 0 };
          return {
            id: l.id, itemId: l.itemId, itemName: l.itemName, quantity: l.quantity, uom: l.uom, specification: l.specification, // A closed MR has nothing still to issue: a line it never gave out says so, not Issued
            status: mr.status === 'closed' && l.decision === 'approved' && !(l.issuedQty > 0) && lineWords.get(l.id) !== OTHER_USED ? (atFloor.has(l.itemId) ? 'Not used' : 'Not issued') : lineWords.get(l.id) as string,
            stepSeq: stepsOf(l)[0], stepSeqs: replaced(l) ? [] : stepsOf(l), atFloor: atFloor.has(l.itemId), issuedQty: l.issuedQty, stillToIssue: l.stillToIssue,
            planned: Math.round(((shared.has(l.id) && l.decision === 'approved' ? l.approvedQty ?? l.quantity : l.quantity) - a.extra) * 1000) / 1000, extra: a.extra, lostQty: a.lost, disputed: a.disputed,
          };
        }),
      } : null,
      // What still keeps it from Ready to schedule (its button's hover): its MR approved (PDF page 24 Scheduling gate; owner 2026-12-24)
      readyWhy: doc.status === 'material_pending' ? this.notReady(mr) : [],
      cancelledMrs: mrs.filter((m) => m.status === 'cancelled').map((m) => ({ id: m.id, number: m.number })),
      tools,
    };
  }

  /** The work orders: ?q= a word of its number, its plan's, Job Sheet's or product's; ?status=; newest first */
  async list(ctx: Ctx, query: { q?: string | null; statuses?: string[]; page?: number; limit?: number; order?: string | null }) {
    const where: SQL[] = [inPlants(ctx, workOrders.plantId)];
    if (query.statuses?.length) where.push(inArray(documents.status, query.statuses));
    const planNo = sql<string | null>`(select d2.number from documents d2 where d2.id = ${qualified(workOrders.jobPlanId)})`;
    const sheetNo = sql<string | null>`(select d2.number from documents d2 where d2.id = ${qualified(workOrders.jobSheetId)})`;
    // Several sales orders on its sheet: "13 products", and every customer
    const rowsOf = sql`${jobSheetRows} r join ${ordersReceived} o on o.id = r.order_id left join ${products} p on p.id = o.product_id left join ${clients} c on c.id = o.client_id where r.sheet_id = ${qualified(workOrders.jobSheetId)}`;
    const productName = sql<string | null>`(select case when count(distinct r.order_id) > 1 then count(distinct r.order_id) || ' products' else max(p.name) end from ${rowsOf})`;
    const clientName = sql<string | null>`(select string_agg(distinct c.name, ', ') from ${rowsOf})`;
    if (query.q) {
      const like = likeText(query.q);
      where.push(or(ilike(documents.number, like), sql`${clientName} ilike ${like}`, sql`${planNo} ilike ${like}`, sql`${sheetNo} ilike ${like}`,
        sql`exists (select 1 from ${rowsOf} and (p.name ilike ${like} or exists (select 1 from documents x where x.id in (r.order_id, r.sob_id) and x.number ilike ${like})))`) as SQL);
    }
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const filter = where.length ? and(...where) : undefined;
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(filter);
    // For the Schedule Board's list: its operations, how many are placed, and the last day they run (a job worker's return day)
    const operations = sql<number>`(select count(*)::int from ${workOrderOperations} o where o.wo_id = ${qualified(workOrders.id)})`;
    const placed = sql<number>`(select count(distinct s.seq)::int from ${scheduleSlots} s where s.wo_id = ${qualified(workOrders.id)} and s.status = 'assigned')`;
    const ends = sql<string | null>`(select max(coalesce(s.return_date, s.slot_date))::text from ${scheduleSlots} s where s.wo_id = ${qualified(workOrders.id)} and s.status = 'assigned')`;
    const rows = await ctx.tx.select({
      id: workOrders.id, number: documents.number, status: documents.status, jobPlanNumber: planNo, jobSheetNumber: sheetNo, productName, clientName,
      // A new or a repeat job (owner 2026-12-26, as the old Job Card's badge)
      jobType: sql<string | null>`(select o.artwork_kind from ${ordersReceived} o where o.id = ${qualified(workOrders.orderId)})`,
      targetQty: workOrders.targetQty, dueDate: workOrders.dueDate, needBy: workOrders.needBy, priority: workOrders.priority, createdAt: workOrders.createdAt,
      operations, placed, ends, stopped: sql<boolean>`${workOrders.stoppedAt} is not null`,
      // A make-up work order: the one it makes up (owner 2026-12-26)
      makeUpOfNumber: sql<string | null>`(select d2.number from documents d2 where d2.id = ${qualified(workOrders.makeUpOf)})`, sample: workOrders.sample,
    }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(filter)
      // The planner's order (?order=plan): urgent, then high, then the earliest due; otherwise the newest first
      .orderBy(...(query.order === 'plan'
        ? [sql`case ${workOrders.priority} when 'urgent' then 0 when 'high' then 1 else 2 end`, sql`${workOrders.dueDate} asc nulls last`, desc(workOrders.createdAt)]
        : [desc(workOrders.createdAt)])).limit(limit).offset((page - 1) * limit);
    return paged(rows.map((r) => ({ ...r, number: this.docs.labelOf(WORK_ORDER, r.number), jobPlanNumber: this.docs.labelOf(JOB_PLAN, r.jobPlanNumber) })), total, { page, limit });
  }

  /** How many work orders stand at each status, for the list's tabs */
  async counts(ctx: Ctx) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(workOrders).innerJoin(documents, eq(documents.id, workOrders.id)).where(inPlants(ctx, workOrders.plantId)).groupBy(documents.status);
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  /** Registered by the module: the MR's steps for work orders */
  hookInto(hooks: MrJobHooks) {
    hooks.onCheck(WORK_ORDER, (ctx, e) => this.checkMr(ctx, e));
    hooks.onCancelled(WORK_ORDER, (ctx, e) => this.mrCancelled(ctx, e));
    hooks.onDescribe(WORK_ORDER, (ctx, ids) => this.describe(ctx, ids));
    // A released work order's MR is not taken apart (sent back, its decisions changed, closed): back to scheduling first
    hooks.onChanging(WORK_ORDER, async (ctx, e) => {
      const doc = await this.docs.get(ctx, e.jobDocId);
      if (doc.status === 'released') throw new DomainError(`${doc.label} is released: take its operations back to scheduling on the Shop Floor before ${e.mrNumber} is changed`, 409);
      if (doc.status === 'running') throw new DomainError(`${doc.label} is running on the shop floor: ${e.mrNumber} is not changed now`, 409);
    });
    // Material is issued to a released work order (its issue requests, PDF page 9)
    hooks.onIssuing(WORK_ORDER, async (ctx, e) => {
      const doc = await this.docs.get(ctx, e.jobDocId);
      // Released: into the job's work in process (store down, floor up, still the job's: PDF page 9 step 03); only the
      // material of a released operation (owner 2026-12-24: released operation by operation)
      if (ISSUING.includes(doc.status)) {
        await this.refuseUnreleased(ctx, e);
        // An order put on hold after the release: nothing more leaves the store for it (a step already running goes on)
        if (!e.usedAtStep) await assertOrdersNotHeld(ctx, e.jobDocId, 'issue material to it');
        return { intoWip: true };
      }
      throw new DomainError(`${e.mrNumber} is for ${doc.label}: material is issued once the work order is released`, 409);
    });
  }
}
