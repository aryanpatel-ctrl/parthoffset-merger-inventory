import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { changeLog, documents, items, jobCards, jobCardSubmissions, machines, materialIssues, operationCards, stockBalances, storageLocations, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { PlannedOperation } from '../production/domain/operations-plan';
import { JobCardService } from '../production/job-card.service';
import { JobDemandService } from '../production/job-demand.service';
import { JobPlanService } from '../production/job-plan.service';
import { JobSheetService } from '../production/job-sheet.service';
import { JC, JOB_CARD_SUBMITTED } from '../production/production-types';
import { MrService } from '../stock/mr.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { SubmitFacts, submitCheckOf } from './domain/submit-check';
import { OperationCardService } from './operation-card.service';
import { ProductionReceiptService } from './production-receipt.service';

/** The Operation Card's document type (ERPNext: Job Card) */
export const OPC = 'OPC';
/** The setting (D2): short material stops Submit to Production (on) or only warns (off) */
export const SUBMIT_NEEDS_STOCK_COMPLETE = 'manufacturing.submit_needs_stock_complete';

type Card = Awaited<ReturnType<JobCardService['get']>>;
/** A plate, die or block step that is finished or reused */
const CLOSED_STEP = ['done', 'approved', 'reused'];
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const words = (s: string) => s.replace(/_/g, ' ');

/**
 * A Job Card as ERPNext's Work Order (backend/docs/manufacturing-erp-flow.md F2): submitted to production once its check
 * passes, which freezes the check and makes its Operation Cards (one per planned step); taken back to open with a reason
 * while nothing has been sent to it; stopped with a reason and opened again. What the job is doing (not started, in
 * process, ...) is its status, moved only here
 */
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
  ) {}

  /** The plates, die and blocks its steps need, each made or reused */
  private async toolsOf(ctx: Ctx, card: Card, operations: PlannedOperation[]): Promise<SubmitFacts['tools']> {
    const kinds = [...new Set(operations.flatMap((o) => o.toolSteps))];
    if (!kinds.length) return [];
    const printing = Math.min(...operations.filter((o) => o.operation === 'printing').map((o) => o.seq));
    const { needs, steps } = await this.steps.ofSheet(ctx, card.sheetId);
    const out: SubmitFacts['tools'] = [];
    for (const kind of kinds) {
      const need = needs.find((n) => n.kind === kind);
      // The SOBs say this job takes none (a coating with no plate)
      if (!need?.needed) continue;
      const mine = steps.filter((s) => s.kind === kind && s.status !== 'cancelled');
      const closed = mine.filter((s) => CLOSED_STEP.includes(s.status));
      const ready = need.artworks ? need.artworks.every((a) => closed.some((s) => s.artworkId === a.artworkId)) : closed.length > 0;
      const first = Math.min(...operations.filter((o) => o.toolSteps.includes(kind)).map((o) => o.seq));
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
    const card = await this.cards.get(ctx, id);
    const plan = await this.plans.of(ctx, card);
    const sheet = await this.sheets.get(ctx, card.sheetId);
    const jobMrs = await this.mrs.ofJob(ctx, id);
    const main = jobMrs.find((m) => m.mrType === 'job' && m.status !== 'cancelled') ?? null;
    // Every MR line counts, a supplementary MR's too
    const stockComplete = (await Promise.all(jobMrs.filter((m) => m.status === 'approved').map((m) => this.mrs.stockComplete(ctx, m.id)))).every(Boolean);
    const { materials, skipped } = await this.cards.materials(ctx, id);
    const shortItems = materials.filter((m) => m.short > 0);
    const forStock = await this.policies.boughtForStock(ctx, shortItems.map((m) => m.itemId), [card.plantId]);
    const demand = await this.demand.stateOf(ctx, id);
    const facts: SubmitFacts = {
      artworks: sheet.rows.map((r) => ({ number: r.artworkNumber, status: r.artworkStatus })),
      tools: await this.toolsOf(ctx, card, plan.operations),
      mr: main ? { number: main.number as string, status: main.status, stockComplete } : null,
      mrNotMadeYet: ['draft', 'in_planning'].includes(demand?.status ?? ''),
      short: shortItems.map((m) => ({ name: m.itemName, short: m.short, uom: m.uom, forStock: forStock.has(m.itemId) })),
      output: this.outputOf(card, plan.operations),
      notes: skipped,
      planBlocks: plan.blocks,
      demand: demand ? { number: demand.number, completeness: demand.completeness, unanswered: demand.unanswered } : null,
      stockMustBeComplete: (await this.settings.get<boolean>(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, { companyId: card.companyId, plantId: card.plantId })).value !== false,
    };
    return {
      jobCardId: id, number: card.number, status: card.status, ...submitCheckOf(facts),
      operations: plan.operations.map((o) => ({ ...o, label: OPERATION_KINDS[o.operation].label, machineName: o.workCentreId ? plan.machineNames.get(o.workCentreId) ?? null : null })),
    };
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
        machineId: o.workCentreId, outside: o.outside, supplierId: o.supplierId, unitIn: o.unitIn, unitOut: o.unitOut,
        plannedIn: String(o.plannedIn), allowance: String(o.allowance), plannedOut: String(o.plannedOut),
        setupMinutes: o.setupMinutes === null ? null : String(o.setupMinutes), runMinutes: o.runMinutes === null ? null : String(o.runMinutes),
        toolSteps: o.toolSteps, estimates: o.estimates,
      });
    }
    await this.docs.transition(ctx, { id, action: 'submit', ...(reason ? { reason } : {}) });
    return this.job(ctx, id);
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
    if (submission) {
      await ctx.tx.update(jobCardSubmissions).set({ withdrawnBy: ctx.userId, withdrawnAt: new Date(), withdrawReason: reason }).where(eq(jobCardSubmissions.id, submission.id));
      for (const o of await ctx.tx.select({ id: operationCards.id }).from(operationCards).where(eq(operationCards.submissionId, submission.id))) {
        await this.docs.transition(ctx, { id: o.id, action: 'cancel', reason: `${card.number} back to open: ${reason}` });
      }
    }
    return this.job(ctx, id);
  }

  /** Stopped with a reason (ERPNext: Stop): no material goes to it and none of its steps is entered until it is opened again */
  async stop(ctx: Ctx, id: string, input: { reason?: string | null }) {
    await this.cards.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'stop', reason: input.reason?.trim() ?? '' });
    return this.job(ctx, id);
  }

  /** Opened again (ERPNext: Re-open): back where it was before it stopped, in process when material went to it */
  async reopen(ctx: Ctx, id: string) {
    await this.cards.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen' });
    if (await this.cards.anythingIssued(ctx, id)) await this.docs.transition(ctx, { id, action: 'start' });
    return this.job(ctx, id);
  }

  /** The job's Operation Cards, in their order, with their machines and statuses */
  async operationsOf(ctx: Ctx, cardId: string) {
    const submission = await this.openSubmission(ctx, cardId);
    if (!submission) return [];
    const rows = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, machineName: machines.name }).from(operationCards)
      .innerJoin(documents, eq(documents.id, operationCards.id)).leftJoin(machines, eq(machines.id, operationCards.machineId))
      .where(eq(operationCards.submissionId, submission.id)).orderBy(asc(operationCards.seq));
    const sobNumbers = await this.sobNumbers(ctx, rows.map((r) => r.op.sobId).filter((x): x is string => !!x));
    return rows.map(({ op, number, status, machineName }) => ({
      id: op.id, number, status, seq: op.seq, operation: op.operation, label: OPERATION_KINDS[op.operation as OperationKind].label, side: op.side, passNo: op.passNo,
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
    const rows = await ctx.tx.select({ itemId: stockBalances.itemId, itemName: items.name, uom: items.stockUom, batch: stockBalances.batch, quantity: stockBalances.quantity, value: stockBalances.value })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
      .where(and(eq(storageLocations.kind, 'wip'), eq(stockBalances.specialStock, 'job'), eq(stockBalances.specialRef, cardId), sql`${stockBalances.quantity} > 0`))
      .orderBy(asc(items.name), asc(stockBalances.batch));
    return rows.map((r) => ({ ...r, quantity: Number(r.quantity), value: Number(r.value) }));
  }

  /** The job's FG Quality Checks, newest first, with what each accepted and rejected */
  private async qcOf(ctx: Ctx, cardId: string) {
    const rows = (await ctx.tx.execute<{ id: string; number: string; status: string; accepted: string; rejected: string }>(sql`
      select c.id, d.number, d.status, coalesce(sum(l.accepted), 0) as accepted, coalesce(sum(l.rejected), 0) as rejected
      from fg_quality_checks c join documents d on d.id = c.id left join fg_quality_check_lines l on l.check_id = c.id
      where c.card_id = ${cardId} group by c.id, d.number, d.status, c.created_at order by c.created_at desc`)).rows;
    const live = rows.filter((r) => r.status !== 'cancelled');
    return {
      checks: rows.map((r) => ({ id: r.id, number: r.number, status: r.status, accepted: Number(r.accepted), rejected: Number(r.rejected) })),
      accepted: live.reduce((t, r) => t + Number(r.accepted), 0), rejected: live.reduce((t, r) => t + Number(r.rejected), 0),
    };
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
    const products = card.rows.map((r) => ({ sobNumber: r.sobNumber, orderNumber: r.orderNumber, productName: r.productName, ups: r.ups, pieces: r.productionQty }));
    return {
      id, number: card.number, status: card.status, plantId: card.plantId, companyId: card.companyId,
      sheets: card.sheetQuantity, wastage: card.wastage, paperSheets: card.paperSheets, paperCut: card.paperCut, paperName: card.paperName, press: card.machineName,
      pieces: card.rows.reduce((t, r) => t + r.productionQty, 0), customers: [...new Set(card.rows.map((r) => r.clientName))], products,
      check: card.status === 'open' ? await this.check(ctx, id) : null,
      submitted: submission ? { at: submission.submittedAt, by: submitter?.name ?? null, checks: submission.checks, warningReason: submission.warningReason } : null,
      stopped: card.status === 'stopped' ? await this.stoppedWhy(ctx, id) : null,
      operations,
      wip: await this.wipOf(ctx, id),
      // The MR its Start (Material Issue into its work in process) is made from: the job's main MR, approved
      mainMrId: jobMrs.find((m) => m.mrType === 'job' && m.status === 'approved')?.id ?? null,
      // Its linked documents (ERPNext: the form's Connections): its MRs, the issues made from them, its Operation Cards
      connections: {
        mrs: jobMrs.filter((m) => m.status !== 'cancelled').map((m) => ({ id: m.id, number: m.number, status: m.status })),
        issues: issues.map((i) => ({ id: i.id, number: i.number, status: i.status })),
        operationCards: operations.length,
        receipts: await this.receipts.ofJob(ctx, id),
      },
      // Its QC (F6): its checks, what they accepted and rejected
      qc: await this.qcOf(ctx, id),
      // Its pieces received so far (Production Receipts), of what it makes
      received: (await this.receipts.finishForm(ctx, id)).received,
      steps: { total: operations.length, byStatus: operations.reduce<Record<string, number>>((t, o) => ({ ...t, [o.status]: (t[o.status] ?? 0) + 1 }), {}) },
    };
  }

  /** Production Jobs: the Job Cards by what they are doing, open ones first in need of submit; counts per status */
  async list(ctx: Ctx, input: { plantIds: string[] | 'all'; status?: string | null; q?: string | null; page?: number; limit?: number }) {
    const shown = ['open', ...JOB_CARD_SUBMITTED, 'completed'];
    const statuses = input.status && shown.includes(input.status) ? [input.status] : shown;
    const scope = input.plantIds === 'all' ? sql`true` : input.plantIds.length ? inArray(jobCards.plantId, input.plantIds) : sql`false`;
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const q = input.q?.trim();
    const like = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const search = like ? sql`(${documents.number} ilike ${like} or exists (select 1 from job_card_rows r where r.card_id = ${jobCards.id} and (r.client_name ilike ${like} or r.product_name ilike ${like} or r.sob_number ilike ${like})))` : sql`true`;
    const rows = await ctx.tx.select({ id: jobCards.id, number: documents.number, status: documents.status, sheets: jobCards.sheetQuantity, paperSheets: jobCards.paperSheets, press: jobCards.machineName, createdAt: documents.createdAt })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(eq(documents.docType, JC), inArray(documents.status, statuses), scope, search)).orderBy(desc(documents.createdAt))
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
    return {
      data: rows.map((r) => {
        const lines = rowsOf.get(r.id) ?? [];
        return { ...r, customers: [...new Set(lines.map((l) => l.clientName))], products: [...new Set(lines.map((l) => l.productName))], pieces: lines.reduce((t, l) => t + l.productionQty, 0), steps: stepsOf.get(r.id) ?? 0 };
      }),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
      counts: Object.fromEntries(shown.map((s) => [s, counts.find((c) => c.status === s)?.n ?? 0])),
    };
  }
}
