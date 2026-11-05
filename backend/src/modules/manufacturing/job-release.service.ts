import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { documents, jobCardHolds, jobCardOperations, jobCardReleases, machines, ordersReceived, products, shifts, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { OperationStandardsService } from '../masters/operation-standards.service';
import { RoutingsService } from '../masters/routings.service';
import { ProcessStepsService } from '../process-steps/process-steps.service';
import { ManufacturingSettingsService } from '../production/manufacturing-settings.service';
import { PlannedOperation, placedSteps, planOperations, PlanRow, PlanWorkCentre } from '../production/domain/operations-plan';
import { JC } from '../production/production-types';
import { JobCardService } from '../production/job-card.service';
import { JobSheetService } from '../production/job-sheet.service';
import { MrService } from '../stock/mr.service';
import { ReadyFacts, readyCheckOf } from './domain/ready-check';

type Card = Awaited<ReturnType<JobCardService['get']>>;
const CLOSED_STEP = ['done', 'approved', 'reused'];
/** The right to release a job with only its material short, with a reason (SAP: the user decides) */
export const RELEASE_SHORT = 'jobcardgenerate_release_short';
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
    private readonly routings: RoutingsService,
    private readonly standards: OperationStandardsService,
    private readonly manufacturing: ManufacturingSettingsService,
  ) {}

  /** The steps its routing and SOBs ask for what the card prints now, and what is missing from them */
  private async planOf(ctx: Ctx, card: Card) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    const orders = await ctx.tx.select({ id: ordersReceived.id, productId: ordersReceived.productId, categoryId: ordersReceived.categoryId, productName: products.name })
      .from(ordersReceived).leftJoin(products, eq(products.id, ordersReceived.productId)).where(inArray(ordersReceived.id, orderIds));
    const places = await ctx.tx.select({ id: machines.id, operationKinds: machines.operationKinds, outside: machines.outside }).from(machines)
      .where(and(eq(machines.plantId, card.plantId), eq(machines.status, 1))).orderBy(asc(machines.name));
    const rows: PlanRow[] = [];
    for (const r of card.rows) {
      const order = orders.find((o) => o.id === r.orderId);
      const routing = order?.categoryId ? await this.routings.forJob(ctx, { plantId: card.plantId, categoryId: order.categoryId, productId: order.productId }) : null;
      rows.push({
        sobId: r.sobId, sobNumber: r.sobNumber, ups: r.ups, productionQty: r.productionQty, routingName: order?.productName ?? r.productName,
        routing: routing ? { id: routing.id, steps: placedSteps(routing.steps.map((s) => ({ seq: s.seq, operation: s.operation as OperationKind, required: s.required, workCentreId: s.workCentreId, mayRunOutside: s.mayRunOutside })), places) } : null,
      });
    }
    const ids = [...new Set([card.machineId, ...rows.flatMap((r) => r.routing?.steps.map((s) => s.workCentreId) ?? [])].filter((x): x is string => !!x))];
    const found = ids.length ? await ctx.tx.select().from(machines).where(inArray(machines.id, ids)) : [];
    const workCentres = new Map<string, PlanWorkCentre>(found.map((m) => [m.id, {
      id: m.id, name: m.name, outside: m.outside, supplierId: m.supplierId, operationKinds: m.operationKinds, maxColours: m.maxColours, speedPerHour: m.speedPerHour,
      makeReadyMinutes: num(m.makeReadyMinutes), makeReadyWasteSheets: m.makeReadyWasteSheets, runningWastePct: num(m.runningWastePct),
    }]));
    const plan = planOperations({
      cardNumber: card.number, paperCut: card.paperCut, paperSheets: card.paperSheets, printingSheets: card.sheetQuantity + card.wastage,
      process: { paperCut: card.paperCut, sobs: card.process.sobs }, rows, workCentres, printingMachineId: card.machineId, plantId: card.plantId, standards: await this.standards.forPlant(ctx, card.plantId),
    });
    return { ...plan, machineNames: new Map(found.map((m) => [m.id, m.name])) };
  }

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
    const plan = await this.planOf(ctx, card);
    const sheet = await this.sheets.get(ctx, card.sheetId);
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status !== 'cancelled') ?? null;
    const { materials, skipped } = await this.cards.materials(ctx, id);
    const paper = materials.find((m) => m.itemId === card.paperItemId);
    const facts: ReadyFacts = {
      artworks: sheet.rows.map((r) => ({ number: r.artworkNumber, status: r.artworkStatus })),
      tools: await this.toolsOf(ctx, card, plan.operations),
      mr: main ? { number: main.number, status: main.status } : null,
      paper: paper ? { name: paper.itemName, needed: paper.needed, issued: paper.issued, reserved: paper.reserved, uom: paper.uom } : null,
      short: materials.filter((m) => m.itemId !== card.paperItemId && m.short > 0).map((m) => ({ name: m.itemName, short: m.short, uom: m.uom })),
      output: this.outputOf(card, plan.operations), notes: skipped, planBlocks: plan.blocks, materialShort: (await this.manufacturing.of(ctx, card.plantId)).materialShort, hold: (await this.holdOf(ctx, id))?.reason ?? null,
    };
    return { jobCardId: id, number: card.number, status: card.status, ...readyCheckOf(facts), operations: plan.operations.map((o) => ({ ...o, label: OPERATION_KINDS[o.operation].label, machineName: o.workCentreId ? plan.machineNames.get(o.workCentreId) ?? null : null })) };
  }

  /** Each SOB's last step against the pieces its rows make */
  private outputOf(card: Card, operations: PlannedOperation[]): ReadyFacts['output'] {
    return [...new Set(card.rows.map((r) => r.sobId))].flatMap((sobId) => {
      const last = operations.filter((o) => o.sobId === sobId).at(-1);
      const rows = card.rows.filter((r) => r.sobId === sobId);
      return last ? [{ sob: rows[0].sobNumber, planned: last.plannedOut, asked: rows.reduce((t, r) => t + r.productionQty, 0) }] : [];
    });
  }

  /** The tools its released steps still lack with nothing being made: a job can go out before a later step's tool is in */
  async toolsUnmade(ctx: Ctx, card: Card) {
    const rows = await ctx.tx.select({ seq: jobCardOperations.baselineSeq, operation: jobCardOperations.operation, toolSteps: jobCardOperations.toolSteps }).from(jobCardOperations).where(eq(jobCardOperations.cardId, card.id));
    return (await this.toolsOf(ctx, card, rows as PlannedOperation[])).filter((t) => !t.ready && !t.open.length);
  }

  /** Its tools being made (a first die after release, a plate made again): the steps wait for them */
  async toolsInWork(ctx: Ctx, sheetId: string) {
    const { steps } = await this.steps.ofSheet(ctx, sheetId);
    return steps.filter((s) => s.status !== 'cancelled' && !CLOSED_STEP.includes(s.status));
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

  async release(ctx: Ctx, id: string, input: { reason?: unknown; mayGoOnShort?: boolean } = {}) {
    const card = await this.cards.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${card.status.replace(/_/g, ' ')}: only an open Job Card is released`, 409);
    const check = await this.readyCheck(ctx, id);
    const goesOnShort = check.overridable && !!input.mayGoOnShort;
    if (check.blocks.length && !goesOnShort) throw new DomainError(`${card.number} can't be released. ${check.blocks.join('. ')}${check.overridable ? '. Only someone with the right to release with material short can go on' : ''}`, 409);
    if (!check.operations.length) throw new DomainError(`${card.number} has no steps to run: check its routing`, 409);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    const accepted = [...check.blocks, ...check.warnings];
    if (accepted.length && reason.length < MIN_REASON) throw new DomainError(`Why release it as it stands? ${accepted.join('. ')}`, 422);
    // A card cancelled and revoked comes back open: its old steps go
    await ctx.tx.delete(jobCardOperations).where(eq(jobCardOperations.cardId, id));
    const [release] = await ctx.tx.insert(jobCardReleases).values({ tenantId: ctx.tenantId, cardId: id, checks: check.items, warningReason: reason || null, releasedBy: ctx.userId }).returning();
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
