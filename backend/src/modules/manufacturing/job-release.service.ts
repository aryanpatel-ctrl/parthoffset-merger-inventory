import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { changeLog, documents, jobCardHolds, jobCardOperations, jobCardReleases, machines, shifts, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { ManufacturingSettingsService } from '../production/manufacturing-settings.service';
import { PlannedOperation } from '../production/domain/operations-plan';
import { JobDemandService } from '../production/job-demand.service';
import { JobPlanService } from '../production/job-plan.service';
import { JC } from '../production/production-types';
import { JobCardService } from '../production/job-card.service';
import { JobSheetService } from '../production/job-sheet.service';
import { MrService } from '../stock/mr.service';
import { PlanningPolicyService } from '../stock/planning-policy.service';
import { ReadyFacts, readyCheckOf } from './domain/ready-check';

type Card = Awaited<ReturnType<JobCardService['get']>>;
const CLOSED_STEP = ['done', 'approved', 'reused'];
/** How much of a job's history a screen shows, newest first */
const HISTORY = 500;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * The release of a Job Card to the floor (M1c; manufacturing spec D1, D2): its ready check, and on release the steps its
 * routing and SOBs ask, frozen as the baseline. Unreleased (with a reason)
 * while nothing has been issued to it: the steps go, the release stays as history.
 */
@Injectable()
export class JobReleaseService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly cards: JobCardService,
    private readonly sheets: JobSheetService,
    private readonly mrs: MrService,
    private readonly steps: ProcessStepsService,
    private readonly plans: JobPlanService,
    private readonly demand: JobDemandService,
    private readonly manufacturing: ManufacturingSettingsService,
    private readonly policies: PlanningPolicyService,
  ) {}

  /** The plates, die and blocks its steps need, each made or reused */
  private async toolsOf(ctx: Ctx, card: Card, operations: PlannedOperation[]): Promise<ReadyFacts['tools']> {
    const kinds = [...new Set(operations.flatMap((o) => o.toolSteps))];
    if (!kinds.length) return [];
    const printing = Math.min(...operations.filter((o) => o.operation === 'printing').map((o) => o.seq));
    const { needs, steps } = await this.steps.ofSheet(ctx, card.sheetId);
    const out: ReadyFacts['tools'] = [];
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

  /** The card now: what stands in the way of its release, what only warns, and the steps it would run */
  async readyCheck(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    const plan = await this.plans.of(ctx, card);
    const sheet = await this.sheets.get(ctx, card.sheetId);
    const jobMrs = await this.mrs.ofJob(ctx, id);
    const main = jobMrs.find((m) => m.mrType === 'job' && m.status !== 'cancelled') ?? null;
    // Every MR line counts, a supplementary MR's too: the plan held is not enough if an MR still asks more
    const stockComplete = (await Promise.all(jobMrs.filter((m) => m.status === 'approved').map((m) => this.mrs.stockComplete(ctx, m.id)))).every(Boolean);
    const { materials, skipped } = await this.cards.materials(ctx, id);
    const paper = materials.find((m) => m.itemId === card.paperItemId);
    // A short item bought for stock (inks, glue) waits on the Low stock list's MR for stock (owner 2026-11-11)
    const shortItems = materials.filter((m) => m.itemId !== card.paperItemId && m.short > 0);
    const forStock = await this.policies.boughtForStock(ctx, shortItems.map((m) => m.itemId), [card.plantId]);
    const facts: ReadyFacts = {
      artworks: sheet.rows.map((r) => ({ number: r.artworkNumber, status: r.artworkStatus })),
      tools: await this.toolsOf(ctx, card, plan.operations),
      mr: main ? { number: main.number, status: main.status, stockComplete } : null,
      paper: paper ? { name: paper.itemName, needed: paper.needed, issued: paper.issued, reserved: paper.reserved, uom: paper.uom } : null,
      short: shortItems.map((m) => ({ name: m.itemName, short: m.short, uom: m.uom, forStock: forStock.has(m.itemId) })),
      output: this.outputOf(card, plan.operations), notes: skipped, planBlocks: plan.blocks, demand: await this.demand.stateOf(ctx, id), hold: (await this.holdOf(ctx, id))?.reason ?? null,
      // What is held for it (what is short stops it already): each with its rate
      unpriced: await this.unpricedOf(ctx, card.companyId, card.plantId, materials.filter((m) => m.needed > 0 && m.short <= 0)),
    };
    return { jobCardId: id, number: card.number, status: card.status, ...readyCheckOf(facts), operations: plan.operations.map((o) => ({ ...o, label: OPERATION_KINDS[o.operation].label, machineName: o.workCentreId ? plan.machineNames.get(o.workCentreId) ?? null : null })) };
  }

  /**
   * The job's materials with no rate anywhere: no value on the company's stock of it, no PO line priced for it, no rate on
   * the item. Blocks the release when the plant's setting says so (default), else warns
   */
  private async unpricedOf(ctx: Ctx, companyId: string, plantId: string, materials: { itemId: string; itemName: string }[]): Promise<ReadyFacts['unpriced']> {
    const { releaseNeedsRates } = await this.manufacturing.of(ctx, plantId);
    const ids = [...new Set(materials.map((m) => m.itemId))];
    if (!ids.length) return { names: [], block: releaseNeedsRates };
    const res = await ctx.tx.execute<{ id: string }>(sql`
      select i.id from items i where i.id in (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)}) and not (
        coalesce(i.rate, 0) > 0
        or exists (select 1 from stock_balances b where b.item_id = i.id and b.company_id = ${companyId} and b.quantity > 0 and b.value > 0)
        or exists (select 1 from po_lines pl where pl.item_id = i.id and pl.rate > 0))`);
    const missing = new Set(res.rows.map((r) => r.id));
    return { names: materials.filter((m) => missing.has(m.itemId)).map((m) => m.itemName).filter((n, i, a) => a.indexOf(n) === i), block: releaseNeedsRates };
  }

  /** Each SOB's last step against the pieces its rows make */
  private outputOf(card: Card, operations: PlannedOperation[]): ReadyFacts['output'] {
    return [...new Set(card.rows.map((r) => r.sobId))].flatMap((sobId) => {
      const last = operations.filter((o) => o.sobId === sobId).at(-1);
      const rows = card.rows.filter((r) => r.sobId === sobId);
      return last ? [{ sob: rows[0].sobNumber, planned: last.plannedOut, asked: rows.reduce((t, r) => t + r.productionQty, 0) }] : [];
    });
  }

  /** Who released, held, resumed and unreleased the job, newest first, in names as they were */
  async historyOf(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ action: changeLog.action, changes: changeLog.changes, reason: changeLog.reason, at: changeLog.at, by: users.name }).from(changeLog)
      .leftJoin(users, eq(users.id, changeLog.userId)).where(and(eq(changeLog.docId, cardId), inArray(changeLog.action, ['update', 'transition']))).orderBy(desc(changeLog.seq)).limit(HISTORY);
    const shown = (c: unknown) => /^(Step |status|Hold)/.test((c as { field: string }).field);
    return rows.map((r) => ({ ...r, changes: (r.changes as { field: string; from: unknown; to: unknown }[]).filter(shown) })).filter((r) => r.changes.length);
  }

  /** The card's steps as released, with their machines */
  async operationsOf(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select({ op: jobCardOperations, machineName: machines.name, sobNumber: documents.number, shiftName: shifts.name }).from(jobCardOperations)
      .leftJoin(machines, eq(machines.id, jobCardOperations.machineId)).leftJoin(documents, eq(documents.id, jobCardOperations.sobId)).leftJoin(shifts, eq(shifts.id, jobCardOperations.plannedShiftId))
      .where(eq(jobCardOperations.cardId, id)).orderBy(asc(jobCardOperations.liveSeq));
    return rows.map(({ op, machineName, sobNumber, shiftName }) => ({
      ...op, label: OPERATION_KINDS[op.operation as OperationKind].label, machineName, sobNumber, shiftName, plannedIn: Number(op.plannedIn), allowance: Number(op.allowance), plannedOut: Number(op.plannedOut), setupMinutes: num(op.setupMinutes), runMinutes: num(op.runMinutes),
    }));
  }

  async release(ctx: Ctx, id: string, input: { reason?: unknown } = {}) {
    const card = await this.cards.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only an open Job Card is released`, 409);
    const check = await this.readyCheck(ctx, id);
    if (check.blocks.length) throw new DomainError(`${card.number} can't be released. ${check.blocks.join('. ')}`, 409);
    if (!check.operations.length) throw new DomainError(`${card.number} has no steps to run: check its routing`, 409);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    const accepted = check.warnings;
    if (accepted.length && reason.length < MIN_REASON) throw new DomainError(`Why release it as it stands? ${accepted.join('. ')}`, 422);
    // A card cancelled and revoked comes back open: its old steps go
    await ctx.tx.delete(jobCardOperations).where(eq(jobCardOperations.cardId, id));
    const [release] = await ctx.tx.insert(jobCardReleases).values({ tenantId: ctx.tenantId, cardId: id, checks: check.items, warningReason: reason || null, releasedBy: ctx.userId }).returning();
    await this.cards.savePlan(ctx, id, check.operations, []);
    await ctx.tx.insert(jobCardOperations).values(check.operations.map((o) => ({
      tenantId: ctx.tenantId, cardId: id, releaseId: release.id, baselineSeq: o.seq, liveSeq: o.seq, operation: o.operation, side: o.side, passNo: o.pass, colours: o.colours, sobId: o.sobId,
      required: o.required, routingStepSeq: o.routingStepSeq, baselineMachineId: o.workCentreId, machineId: o.workCentreId, outside: o.outside, supplierId: o.supplierId, mayRunOutside: o.mayRunOutside,
      unitIn: o.unitIn, unitOut: o.unitOut, plannedIn: String(o.plannedIn), allowance: String(o.allowance), plannedOut: String(o.plannedOut),
      setupMinutes: o.setupMinutes === null ? null : String(o.setupMinutes), runMinutes: o.runMinutes === null ? null : String(o.runMinutes), toolSteps: o.toolSteps, estimates: o.estimates,
    })));
    await this.docs.transition(ctx, { id, action: 'release', ...(reason ? { reason } : {}) });
    return { card: await this.cards.get(ctx, id), operations: await this.operationsOf(ctx, id), warnings: accepted };
  }

  /** Cancelled while released (production's hook): its steps go, its release ends with the card's reason */
  async cardCancelled(ctx: Ctx, cardId: string, reason: string) {
    await this.endHold(ctx, cardId);
    await ctx.tx.delete(jobCardOperations).where(eq(jobCardOperations.cardId, cardId));
    await ctx.tx.update(jobCardReleases).set({ unreleasedBy: ctx.userId, unreleasedAt: new Date(), unreleaseReason: reason }).where(and(eq(jobCardReleases.cardId, cardId), isNull(jobCardReleases.unreleasedAt)));
  }

  /**
   * Its sheets changed while released (production's hook, E1): every step's planned quantities follow by what was added
   * or taken off. The allowance stays the one frozen at release; a cut into pieces and the pieces' steps follow by their UPS;
   * the run time follows the quantity, the day it is planned on stays
   */
  async cardResized(ctx: Ctx, cardId: string, extraSheets: number, extraPaper: number) {
    const card = await this.cards.get(ctx, cardId);
    const steps = await ctx.tx.select().from(jobCardOperations).where(eq(jobCardOperations.cardId, cardId));
    const sheets = steps.some((o) => o.operation === 'sheeting') ? extraPaper * card.paperCut : extraSheets;
    const upsOf = (sobId: string | null) => card.rows.filter((r) => !sobId || r.sobId === sobId).reduce((t, r) => t + r.ups, 0);
    for (const o of steps) {
      const isSheeting = o.operation === 'sheeting';
      const moreIn = isSheeting ? extraPaper : o.unitIn === 'Sheets' ? sheets : sheets * upsOf(o.sobId);
      const moreOut = o.unitOut === 'Sheets' ? sheets : sheets * upsOf(o.sobId);
      const plannedIn = Number(o.plannedIn) + moreIn;
      const runMinutes = o.runMinutes === null || !Number(o.plannedIn) ? o.runMinutes : String(Math.round((Number(o.runMinutes) * plannedIn * 100) / Number(o.plannedIn)) / 100);
      await ctx.tx.update(jobCardOperations).set({ plannedIn: String(plannedIn), plannedOut: String(Number(o.plannedOut) + moreOut), runMinutes }).where(eq(jobCardOperations.id, o.id));
    }
  }

  /** Its open hold, with who set it */
  async holdOf(ctx: Ctx, cardId: string) {
    const [hold] = await ctx.tx.select({ id: jobCardHolds.id, reason: jobCardHolds.reason, heldAt: jobCardHolds.heldAt, by: users.name }).from(jobCardHolds)
      .leftJoin(users, eq(users.id, jobCardHolds.heldBy)).where(and(eq(jobCardHolds.cardId, cardId), isNull(jobCardHolds.resumedAt))).limit(1);
    return hold ?? null;
  }

  /** Paused with a reason (client's payment pending, a question on the job): its stock and plan stay, no material goes to it, an open job is not released */
  async hold(ctx: Ctx, id: string, input: { reason?: unknown }) {
    const card = await this.cards.locked(ctx, id);
    if (!['open', 'released', 'in_production'].includes(card.status)) throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only a job not produced yet is held`, 409);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < MIN_REASON) throw new DomainError(`Say why it is on hold (at least ${MIN_REASON} characters)`, 422);
    if (await this.holdOf(ctx, id)) throw new DomainError(`${card.number} is already on hold`, 409);
    await ctx.tx.insert(jobCardHolds).values({ tenantId: ctx.tenantId, cardId: id, reason, heldBy: ctx.userId });
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Hold', from: 'running', to: 'on hold' }], reason });
    await this.cards.planChanged(ctx, id);
    return this.holdOf(ctx, id);
  }

  async resume(ctx: Ctx, id: string) {
    const card = await this.cards.locked(ctx, id);
    if (!await this.holdOf(ctx, id)) throw new DomainError(`${card.number} is not on hold`, 409);
    await this.endHold(ctx, id);
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Hold', from: 'on hold', to: 'running' }] });
    await this.cards.planChanged(ctx, id);
    return null;
  }

  private async endHold(ctx: Ctx, id: string) {
    await ctx.tx.update(jobCardHolds).set({ resumedBy: ctx.userId, resumedAt: new Date() }).where(and(eq(jobCardHolds.cardId, id), isNull(jobCardHolds.resumedAt)));
  }

  /** A job on hold takes no material (production's hook) */
  async refuseIfHeld(ctx: Ctx, e: { cardId: string; cardNumber: string; mrNumber: string }) {
    const hold = await this.holdOf(ctx, e.cardId);
    if (hold) throw new DomainError(`${e.mrNumber} can't be issued: ${e.cardNumber} is on hold (${hold.reason})`, 409);
  }

  /** Back to open, while nothing has been issued to it */
  async unrelease(ctx: Ctx, id: string, input: { reason?: unknown } = {}) {
    const card = await this.cards.locked(ctx, id);
    if (card.status !== 'released') throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only a released Job Card is unreleased`, 409);
    await this.cards.assertNothingIssued(ctx, card);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    await this.docs.transition(ctx, { id, action: 'unrelease', reason });
    await ctx.tx.delete(jobCardOperations).where(eq(jobCardOperations.cardId, id));
    await ctx.tx.update(jobCardReleases).set({ unreleasedBy: ctx.userId, unreleasedAt: new Date(), unreleaseReason: reason }).where(and(eq(jobCardReleases.cardId, id), isNull(jobCardReleases.unreleasedAt)));
    return this.cards.get(ctx, id);
  }
}
