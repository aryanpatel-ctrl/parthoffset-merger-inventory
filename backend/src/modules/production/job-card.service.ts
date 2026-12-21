import { isApprovedLess } from '../stock/domain/mr-rules';
import { randomUUID } from 'node:crypto';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, getTableColumns, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, STATUS_ALIASES, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { documents, items, jobCardIncreases, jobCardMaterials, jobCardRowBatches, jobCardRows, jobCards, jobSheets, ordersReceived, paperTypes } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { roundTo } from '../../common/numbers';
import { MrJobCancelled, MrJobCheck, MrJobSummary } from '../stock/mr-job-hooks';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { MrService } from '../stock/mr.service';
import { ReservationService } from '../stock/reservation.service';
import { HeldInService } from '../stock/held-in.service';
import { idOf, optionalText } from '../../common/fields';
import { ItemsService } from '../masters/items.service';
import { MachinesService } from '../masters/machines.service';
import { unitsOf } from '../masters/unit-views';
import { inScope, DataScope } from '../../core/authz/data-scope';
import type { SobChanged } from '../sales/order-flow-hooks';
import { OrdersService } from '../sales/orders.service';
import { SobService } from '../sales/sob.service';
import { askedOf, checkPaperLimit, coloursOf, fitsNote, grownRowOf, increaseOf, paperSheetsOf, positionsOf, positiveWhole, ProcessColour, wholeOrZero } from './domain/production-rules';
import { INK_SIDES, InkPlate, InkSide, platesAgainstCard } from './domain/ink-rules';
import { pageTooSmall } from './domain/sheet-checks';
import { InkCalculatorService } from './ink-calculator.service';
import { FinishCalculatorService } from './finish-calculator.service';
import { JobCalculationService } from './job-calculation.service';
import { deliveryDates } from './delivery-dates';
import { JobDemandService } from './job-demand.service';
import { mrLinesOf } from './domain/job-demand';
import { cardRowsOf, JobPlanService, processOfSob } from './job-plan.service';
import { materialStepOf } from './domain/plan-steps';
import { PlannedOperation } from './domain/operations-plan';
import { calculatedMaterial, OperationCatalogue, OperationKind, operationKindOf, operationsAsked } from '../masters/domain/operations';
import { CALCULATION_METHODS } from './domain/job-calculation';
import { JobSheetService } from './job-sheet.service';
import { DISPATCH, DISPATCH_GONE, DISPATCHED_AS, JC, JS, JOB_CARD_RUNNING, JOB_CARD_SUBMITTED, PROCESS_INKS } from './production-types';
import { OperationTypesService } from '../masters/operation-types.service';

export interface JobCardInput {
  paperItemId?: string;
  wastage?: number;
  paperCut?: number;
  jobSize?: string | null;
  /** The machine it is printed on, by id or by its name or code (an active machine of the card's plant) */
  machineId?: string | null;
  machineName?: string | null;
  notes?: string | null;
  reason?: string;
}

/** The unit a card's paper is counted in (its Job Sheet's parent sheets): its paper limit too */
const UNIT_SHEETS = 'Sheets';

/** Changed only while no MR of the card is open (the MR asks the paper they give) */
const MATERIAL_FIELDS = ['paperItemId', 'wastage', 'paperCut', 'jobSize', 'machineId', 'machineName'] as const;

/**
 * The Job Card list's filters (the current app's Job Card Scheduling report's): its orders' category and paper type too
 * (the Job Card screen's Category filter)
 */
export type JobCardListQuery = ListFilterQuery & { paperItemId?: string; plantId?: string; jobSheetId?: string; categoryId?: string; paperTypeId?: string };
/** Before its first production entry: its plan may still change with its order (E1) */
const BEFORE_PRODUCTION = ['open'];
/** A Job Card's own words: its finished status is "completed" (other documents' is "complete"), so the shared alias must not turn it into a status no card has (the All and Completed tabs then missed every completed card) */
const JOB_CARD_STATUS_ALIASES = { ...STATUS_ALIASES, completed: 'completed', complete: 'completed', done: 'completed', pending: [...JOB_CARD_RUNNING] };
/** The Job Card list's tabs for its counts: its statuses (the Job Card Scheduling report's pending / completed / deleted) */
export const JOB_CARD_TABS = [...JOB_CARD_RUNNING, 'completed', 'closed', 'cancelled'] as const;
const SUBMITTED: readonly string[] = JOB_CARD_SUBMITTED;
/** The cards whose rows count as ordered for their orders (ERPNext: Work Orders submitted, not Closed): sent to production, not closed */
export const CARDS_ORDERED: readonly string[] = [...JOB_CARD_SUBMITTED, 'completed'];
const backToOpen = (status: string) => (SUBMITTED.includes(status) ? ' (take it back to open first, on its Production Job page)' : '');
const words = (status: string) => status.replace(/_/g, ' ');
/** What a Job Card keeps of an SOB's process, the same whether it is made from the SOB or follows an edit of it */

/** A planned step in words, for a product's Job Card */

/**
 * Job Cards (doc type JC, JC-{YYYY}-{####}; a number may be typed for an import): made from a complete Job Sheet
 * whose artworks are all approved, one open card per sheet, keeping the figures of that moment (sheet quantity,
 * wastage, paper cut, paper and its sheets, rows, the SOBs' process). Open; cancelled (with a reason) and revoked back
 * to open; cancel waits until no MR made from it is open (manufacturing's statuses come with its rebuild, F2). Its MR is made from it (paper and
 * inks); the material it needs is shown live (needed, on hand, reserved, free, short), never as a stored status.
 */
@Injectable()
export class JobCardService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly items: ItemsService,
    private readonly machines: MachinesService,
    private readonly sheets: JobSheetService,
    private readonly plans: JobPlanService,
    private readonly calculation: JobCalculationService,
    private readonly demand: JobDemandService,
    private readonly sobs: SobService,
    private readonly orders: OrdersService,
    private readonly mrs: MrService,
    private readonly procurement: ProcurementHooks,
    private readonly reservations: ReservationService,
    private readonly ink: InkCalculatorService,
    private readonly finish: FinishCalculatorService,
    private readonly heldIn: HeldInService,
    private readonly opTypes: OperationTypesService,
  ) {}

  /** A Job Card from a complete Job Sheet (all its artworks approved, no other open or complete card on it) */
  async generate(ctx: Ctx, input: { jobSheetId?: string; number?: string | null; notes?: string | null }) {
    const sheet = await this.sheets.locked(ctx, idOf(input.jobSheetId, 'Job Sheet'));
    if (sheet.status !== 'complete') throw new DomainError(`${sheet.number} is ${sheet.status}: a Job Card is made from a complete Job Sheet`, 409);
    await this.sheets.assertArtworksApproved(ctx, sheet, `No Job Card from ${sheet.number}`);
    // Owner 2026-12-02: no gang jobs: one product a sheet (a sheet made before with several still makes one card of them)
    const live = (await this.docs.flow(ctx, sheet.id)).filter((f) => f.depth === 1 && f.docType === JC && f.status !== 'cancelled');
    if (live.length) throw new DomainError(`${sheet.number} already has Job Card ${live[0].label} (${live[0].status})`, 409);
    const sobIds = [...new Set(sheet.rows.map((r) => r.sobId))];
    const sobs = [];
    for (const sobId of sobIds) sobs.push(await this.sobs.get(ctx, sobId));
    // The figures of this moment (point in time): later changes of the sheet, SOB or order don't change the card
    const rows: JobCardRow[] = cardRowsOf(sheet);
    const process: JobCardProcess = {
      sobs: sobs.map(processOfSob),
      colours: coloursOf(sobs.flatMap((s) => [s.front, s.back])),
    };
    // The job keeps one number: a card takes its sheet's typed number (the second card of a sheet, after a cancelled one, -2)
    const made = (await this.docs.flow(ctx, sheet.id)).filter((f) => f.depth === 1 && f.docType === JC).length;
    const typedSheet = !/^JS-\d{4}-\d+$/.test(sheet.number);
    const number = input.number ?? (typedSheet ? (made ? `${sheet.number}-${made + 1}` : sheet.number) : null);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: JC, companyId: sheet.companyId, plantId: sheet.plantId, from: { id: sheet.id, relation: 'produced_as' }, number });
    // The SOBs (and so their orders) see the card: no order or SOB edits while it is open
    for (const sobId of sobIds) await this.docs.link(ctx, { fromId: sobId, toId: id, relation: 'produced_as' });
    await ctx.tx.insert(jobCards).values({
      id, tenantId: ctx.tenantId, companyId: sheet.companyId, plantId: sheet.plantId, sheetId: sheet.id, sheetRevision: sheet.revision,
      typedNumber: number !== undefined && number !== null, paperItemId: sheet.paperItemId, paperName: sheet.paperName, jobSize: sheet.jobSize,
      machineId: sheet.machineId, machineName: sheet.machineName, sheetQuantity: sheet.sheetQuantity, wastage: sheet.wastage, paperCut: sheet.paperCut, paperSheets: paperSheetsOf(sheet),
      process, notes: optionalText(input.notes, 'Notes', 2000) ?? sheet.notes, createdBy: ctx.userId,
    });
    await this.insertRows(ctx, id, rows);
    await this.replan(ctx, id);
    return this.get(ctx, id);
  }

  /** The steps planned from the routing, saved for the job's calculation and demand. What stands in their way is said, and stops nothing */
  async replan(ctx: Ctx, id: string) {
    const plan = await this.plans.of(ctx, await this.get(ctx, id));
    await this.savePlan(ctx, id, plan.operations as unknown as Record<string, unknown>[], plan.blocks);
    const card = await this.get(ctx, id);
    const requiredBy = (await this.deliveryOf(ctx, [id])).get(id) ?? null;
    await this.demand.follow(ctx, card, await this.calculation.snapshot(ctx, card, await this.inkPlan(ctx, card), await this.finishPlan(ctx, card)), requiredBy);
  }

  /**
   * What the job asks beside its paper and inks: what is typed on the card (owner 2026-11-17), as its demand asks it;
   * with no demand yet, as typed
   */
  private async otherMaterials(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>) {
    const demand = await this.demand.required(ctx, card.id);
    if (!demand) {
      // No demand yet: what is typed, and the coating and lamination worked out (owner 2026-12-10)
      const typed = await this.enteredPlan(ctx, card.id);
      const finish = await this.finishPlan(ctx, card);
      return { lines: [...typed.lines, ...finish.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', for: [l.specification] }))], skipped: [...typed.skipped, ...finish.notes] };
    }
    const skipped = [...demand.notes];
    const active = [];
    for (const l of demand.lines.filter((x) => x.method !== 'parent_sheet' && x.method !== 'ink' && x.method !== 'ink_estimated')) {
      if (l.status === 1) active.push({ itemId: l.itemId, quantity: l.requiredQty, uom: l.uom, how: l.how, orderNumber: l.orderNumber });
      else skipped.push(`${l.how}: ${l.itemName} is inactive`);
    }
    return { lines: mrLinesOf(active), skipped };
  }

  async savePlan(ctx: Ctx, id: string, operations: object[], blocks: string[]) {
    await ctx.tx.update(jobCards).set({ plannedOperations: operations as Record<string, unknown>[], planBlocks: blocks }).where(eq(jobCards.id, id));
  }

  /** Its demand moves with it: closed, cancelled and back as it is */
  private async moveProducts(ctx: Ctx, cardId: string, action: 'complete' | 'cancel' | 'revoke', reason?: string) {
    await this.demand.move(ctx, cardId, action, reason);
  }

  /** Lock the card (its MRs' checks, edits and steps are taken one at a time) */
  async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from job_cards where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Job Card not found', 404);
    return this.get(ctx, id);
  }

  private async openMrs(ctx: Ctx, id: string) {
    return (await this.docs.openSuccessors(ctx, id)).filter((f) => f.docType === 'MR' && f.depth === 1);
  }

  /** Its open MRs (Production Planning says its paper and cut are fixed while one is) */
  openMrsOf(ctx: Ctx, id: string) {
    return this.openMrs(ctx, id);
  }

  /**
   * An SOB's process edited (owner decision 2026-10-30): every open card made from it takes the new process of that
   * SOB (its copy, and the colours its MR asks); refused while an MR of the card is open, as its paper and inks were
   * worked out from the process (cancel or close the MR first). Each card records the change
   */
  async followSob(ctx: Ctx, e: SobChanged) {
    const onCards = (await this.docs.flow(ctx, e.sobId)).filter((f) => f.docType === JC && f.depth === 1);
    // Submitted to production: its Operation Cards were made from the process, which stays as it was
    const frozen = onCards.find((f) => SUBMITTED.includes(f.status));
    if (frozen) throw new DomainError(`${e.sobNumber} can't be edited: Job Card ${frozen.label} is ${words(frozen.status)} on its process${backToOpen(frozen.status)}`, 409);
    const cards = onCards.filter((f) => f.status === 'open');
    for (const c of cards) {
      const [row] = await ctx.tx.select({ id: jobCards.id }).from(jobCards).where(eq(jobCards.id, c.id)).limit(1);
      if (!row) continue;
      const card = await this.locked(ctx, c.id);
      const open = await this.openMrs(ctx, c.id);
      if (open.length) {
        throw new DomainError(`${e.sobNumber} can't be edited while ${open.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} of Job Card ${card.number} ${open.length > 1 ? 'are' : 'is'} open: its paper and inks were worked out from the process. Cancel or close the MR first`, 409);
      }
      const s = await this.sobs.get(ctx, e.sobId);
      const sobs = card.process.sobs.map((x) => (x.sobId !== e.sobId ? x : processOfSob(s)));
      const process: JobCardProcess = { sobs, colours: coloursOf(sobs.flatMap((x) => [x.front, x.back])) };
      await ctx.tx.update(jobCards).set({ process, updatedAt: new Date() }).where(eq(jobCards.id, c.id));
      await this.replan(ctx, c.id);
      await this.audit.record(ctx, { docType: JC, docId: c.id, action: 'update', changes: [{ field: 'process', from: card.process, to: process }], reason: `${e.sobNumber} edited (${e.fields.join(', ')})` });
    }
  }

  /** Edited while open; its paper, wastage, cut, size and machine only while no MR of it is open (its notes always) */
  async update(ctx: Ctx, id: string, input: JobCardInput) {
    const card = await this.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: it can't be edited${backToOpen(card.status)}`, 409);
    const pick = <K extends keyof JobCardInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const paperItemId = idOf(pick('paperItemId', card.paperItemId), 'paper');
    let paperName = card.paperName;
    if (paperItemId !== card.paperItemId) {
      const paper = await this.items.get(ctx, paperItemId);
      if (paper.itemType !== 'paper') throw new DomainError(`${paper.name} is not a paper`, 422);
      if (paper.status !== 1) throw new DomainError(`${paper.name} is inactive`, 422);
      paperName = paper.name;
    }
    const after = {
      paperItemId,
      wastage: wholeOrZero(pick('wastage', card.wastage), 'The wastage (sheets)', 1_000_000),
      paperCut: positiveWhole(pick('paperCut', card.paperCut), 'The paper cut (printing sheets from one paper sheet)', 100),
      jobSize: optionalText(pick('jobSize', card.jobSize), 'Job size', 50),
      ...(await this.machines.forDocument(ctx, card.plantId, input, card)),
      notes: optionalText(pick('notes', card.notes), 'Notes', 2000),
    };
    const changes = diff(card, { ...card, ...after }, [...MATERIAL_FIELDS, 'notes']);
    if (!changes.length) return card;
    const material = changes.filter((c) => c.field !== 'notes');
    if (material.length) {
      const open = await this.openMrs(ctx, id);
      if (open.length) {
        throw new DomainError(`${card.number}'s ${material.map((c) => c.field.replace(/Id$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()).join(', ')} can't change while ${open.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} ${open.length > 1 ? 'are' : 'is'} open: only its notes`, 409);
      }
    }
    const paperSheets = paperSheetsOf({ sheetQuantity: card.sheetQuantity, wastage: after.wastage, paperCut: after.paperCut });
    if (paperSheets !== card.paperSheets) changes.push({ field: 'paperSheets', from: card.paperSheets, to: paperSheets });
    await ctx.tx.update(jobCards).set({ ...after, paperName, paperSheets, updatedAt: new Date() }).where(eq(jobCards.id, id));
    await this.replan(ctx, id);
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * The press of an open job: a card made with none (every moved card) gets it here. It changes nothing an MR
   * asks, so an open MR doesn't stop it
   */
  async setPress(ctx: Ctx, id: string, machineId: string) {
    const card = await this.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: its press changes while it is open${backToOpen(card.status)}`, 409);
    const chosen = await this.machines.forDocument(ctx, card.plantId, { machineId }, card);
    const machine = await this.machines.get(ctx, chosen.machineId as string);
    if (!machine.operationKinds.includes('printing')) throw new DomainError(`${machine.name} does not print`, 422);
    if (chosen.machineId === card.machineId) return card;
    await ctx.tx.update(jobCards).set({ ...chosen, updatedAt: new Date() }).where(eq(jobCards.id, id));
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Step press', from: card.machineName, to: chosen.machineName }] });
    await this.replan(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * Its Planned Start Date and Planned End Date (0235; ERPNext: the Work Order's): manufacturing books its steps from the
   * start and keeps the end as the latest end of its booked steps. Only what is given changes; the end is never before
   * the start ("Planned End Date cannot be before Planned Start Date")
   */
  async setPlannedDates(ctx: Ctx, id: string, input: { start?: Date | null; end?: Date | null }) {
    const [h] = await ctx.tx.select({ start: jobCards.plannedStartDate, end: jobCards.plannedEndDate }).from(jobCards).where(eq(jobCards.id, id)).limit(1);
    if (!h) throw new DomainError('Job Card not found', 404);
    const start = input.start === undefined ? h.start : input.start;
    const end = input.end === undefined ? h.end : input.end;
    if (start && end && end.getTime() < start.getTime()) throw new DomainError('Planned End Date cannot be before Planned Start Date', 422);
    const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
    if (same(start, h.start) && same(end, h.end)) return { start, end };
    await ctx.tx.update(jobCards).set({ plannedStartDate: start, plannedEndDate: end }).where(eq(jobCards.id, id));
    return { start, end };
  }

  /**
   * Cancelled with a reason: only while no MR made from it is still open, and never once an order it produces for has
   * gone out on a dispatch (owner decision 2026-10-30: dispatched and not cancelled; that dispatch counted on what the
   * card produces), so the dispatch is cancelled first. The sheet may then get a new card. Its orders are locked first
   * (as a dispatch locks them; the order increase also takes the order before the card): a dispatch of them and this
   * cancel are taken one at a time
   */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const orderIds = await this.orderIdsOf(ctx, id);
    for (const o of [...orderIds].sort()) await this.orders.lock(ctx, o);
    const card = await this.locked(ctx, id);
    if (BEFORE_PRODUCTION.includes(card.status)) {
      await this.assertNotDispatched(ctx, card.number, orderIds);
      await this.assertNothingIssued(ctx, card);
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await this.moveProducts(ctx, id, 'cancel', reason);
    await ctx.tx.update(jobCards).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(jobCards.id, id));
    const openBuying = await this.openBuyingOf(ctx, id, card.number);
    return { ...(await this.get(ctx, id)), openBuying };
  }

  /**
   * What purchasing still buys for a cancelled job (finding 1 of the ten-order scenario): every open RFQ and PO line of
   * its MRs' lines, named on the cancel and noted on each document's change log. The buyer then closes the PO line
   * short (the supplier told) or lets it come in as free stock; nothing is cancelled for them
   */
  private async openBuyingOf(ctx: Ctx, cardId: string, cardNumber: string | null) {
    const lineIds = (await this.mrs.ofJob(ctx, cardId)).flatMap((m) => m.lines.map((l) => l.id));
    const open = await this.procurement.openLines(ctx, lineIds);
    for (const docId of new Set(open.map((o) => o.docId))) {
      const mine = open.filter((o) => o.docId === docId);
      await this.audit.record(ctx, {
        docType: mine[0].docType, docId, action: 'update', reason: `Its job ${cardNumber ?? ''} is cancelled: close the line short, or let it come in as stock`.replace('  ', ' '),
        changes: mine.map((o) => ({ field: `line ${o.lineNo}`, from: null, to: { jobCancelled: cardNumber, open: o.open, uom: o.uom } })),
      });
    }
    return open;
  }

  /** Nothing of any MR of the job (a supplementary one's own items too) is out with it: return it first */
  async assertNothingIssued(ctx: Ctx, card: { id: string; number: string | null }) {
    const lines = (await this.mrs.ofJob(ctx, card.id)).filter((m) => m.status !== 'cancelled').flatMap((m) => m.lines).filter((l) => l.issuedQty > 0);
    if (!lines.length) return;
    const names = [];
    for (const id of new Set(lines.map((l) => l.itemId))) names.push((await this.items.get(ctx, id)).name);
    throw new DomainError(`${card.number} has material issued (${names.join(', ')}): return it first`, 409);
  }

  /**
   * No order of the card has gone out: found through the document flow (order → dispatched_as → dispatch), each
   * dispatch that is dispatched (a draft has not gone, a cancelled one gave its pieces back)
   */
  private async assertNotDispatched(ctx: Ctx, cardNumber: string, orderIds: string[]) {
    const gone = (await this.docs.successorsOf(ctx, orderIds, DISPATCHED_AS)).filter((f) => f.docType === DISPATCH && f.status === DISPATCH_GONE);
    if (!gone.length) return;
    const numbers = new Map<string, string>();
    for (const id of new Set(gone.map((g) => g.fromId))) numbers.set(id, (await this.docs.get(ctx, id)).label);
    const byOrder = orderIds.filter((o) => numbers.has(o)).map((o) => `${numbers.get(o)} is dispatched on ${gone.filter((g) => g.fromId === o).map((g) => g.label).join(', ')}`);
    throw new DomainError(`Can't cancel ${cardNumber}: ${byOrder.join('; ')}. Cancel the ${gone.length > 1 ? 'dispatches' : 'dispatch'} first.`, 409);
  }

  /**
   * A cancelled card brought back (open again): only while its sheet is complete as the card was made from it (not
   * cancelled, not reopened or changed since) and has no other open or complete card
   */
  async revoke(ctx: Ctx, id: string, reason?: string) {
    const [head] = await ctx.tx.select({ sheetId: jobCards.sheetId }).from(jobCards).where(eq(jobCards.id, id)).limit(1);
    if (!head) throw new DomainError('Job Card not found', 404);
    // The sheet first, then the card: the order every step on a sheet takes them
    const sheet = await this.sheets.locked(ctx, head.sheetId);
    const card = await this.locked(ctx, id);
    if (card.status === 'cancelled') {
      if (sheet.status !== 'complete') throw new DomainError(`Can't revoke ${card.number}: ${sheet.number} is ${sheet.status}`, 409);
      if (sheet.revision !== card.sheetRevision) throw new DomainError(`Can't revoke ${card.number}: ${sheet.number} was reopened or changed after the card was made. Make a new Job Card from it.`, 409);
      const other = (await this.docs.flow(ctx, sheet.id)).find((f) => f.depth === 1 && f.docType === JC && f.id !== id && f.status !== 'cancelled');
      if (other) throw new DomainError(`Can't revoke ${card.number}: ${sheet.number} already has Job Card ${other.label} (${other.status})`, 409);
    }
    await this.docs.transition(ctx, { id, action: 'revoke', reason });
    await this.moveProducts(ctx, id, 'revoke');
    await ctx.tx.update(jobCards).set({ cancelReason: null, updatedAt: new Date() }).where(eq(jobCards.id, id));
    return this.get(ctx, id);
  }

  /** Supplementary MRs that ask an order increase's paper: inside the card's paper limit (they grew it) */
  private async increaseMrs(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ mrId: jobCardIncreases.mrId }).from(jobCardIncreases).where(and(eq(jobCardIncreases.cardId, cardId), isNull(jobCardIncreases.undoneAt)));
    return new Set(rows.map((r) => r.mrId).filter((x): x is string => !!x));
  }

  /**
   * Paper sheets of these lines (each in its item's stock unit): a paper kept in Sheets as it is, one kept in another unit
   * through its Sheets conversion; a paper with none can't be counted in sheets, and is left out as before
   */
  private async paperSheetsAsked(ctx: Ctx, lines: { itemId: string; sheets: number }[]) {
    if (!lines.length) return 0;
    const paper = await ctx.tx.select({ id: items.id }).from(items)
      .where(and(inArray(items.id, [...new Set(lines.map((l) => l.itemId))]), eq(items.itemType, 'paper')));
    // Stock units in one sheet (1 Sheets = factor of the stock unit)
    const perSheet = new Map<string, number>();
    for (const p of paper) {
      const item = await this.items.get(ctx, p.id);
      const factor = item.stockUom === UNIT_SHEETS ? 1 : item.purchaseUoms.find((u) => u.uom === UNIT_SHEETS)?.factor;
      if (factor && factor > 0) perSheet.set(p.id, factor);
    }
    return roundTo(lines.filter((l) => perSheet.has(l.itemId)).reduce((t, l) => t + l.sheets / (perSheet.get(l.itemId) as number), 0), 3);
  }

  /**
   * An MR for this card being made, edited or submitted (inventory's hook): only on an open card at its plant; one
   * main (job) MR per card; the paper its job MRs (and order increase MRs) ask together never more than the card's
   * paper sheets. Re-order MRs (goods a supplier settled by debit note) replace what was bought and pass; supplementary
   * MRs for wastage are extra on purpose and outside the limit; any other supplementary MR (an extra requirement, an
   * order increase, one with no reason) counts towards it, as in the current app
   */
  async checkMr(ctx: Ctx, e: MrJobCheck) {
    const card = await this.locked(ctx, e.jobDocId);
    if (e.mrType === 'reorder') return;
    if (e.mrType === 'advance') throw new DomainError(`An advance purchase is not for a Job Card: raise it without ${card.number}`, 422);
    // A job's material is its Job Material Demand, made by the system (final flow): a new main MR is never raised. A job
    // that went the old way finishes on the MR it has
    if (e.stage === 'create' && e.mrType === 'job') throw new DomainError(`${card.number}'s material is its Job Material Demand, made by the system: nothing to raise. For extra material, use Ask extra material on the Job Card`, 409);
    // The main MR while the job is open; a supplementary one until it is done
    const allowed = e.mrType === 'job' ? ['open'] : ['open', ...SUBMITTED];
    if (!allowed.includes(card.status)) {
      throw new DomainError(`${card.number} is ${words(card.status)}: ${e.mrType === 'job' ? 'an MR is raised only on an open Job Card' : 'a supplementary MR is raised only while the job is open or in production'}`, 409);
    }
    if (e.plantId !== card.plantId) throw new DomainError(`${card.number} is made at another plant: its MR is for that plant`, 422);
    // An order of the job on hold (report 2026-12-01 item 17): no MR for it until it is resumed
    if (e.stage !== 'update') await this.orders.assertNotHeld(ctx, await this.orderIdsOf(ctx, card.id), `raise an MR for ${card.number}`);
    const others = (await this.mrs.ofJob(ctx, card.id)).filter((m) => m.id !== e.mrId && m.status !== 'cancelled');
    // A second main MR: refused, after the paper limit (the current app names the sheet figures first when it asks
    // the paper again, S5c: 01-mr Job Card paper limit)
    const main = e.mrType === 'job' ? others.find((m) => m.mrType === 'job') : undefined;
    const second = main ? `${card.number} already has ${main.number}. For extra material, raise a supplementary MR (with the reason) instead of a second MR.` : null;
    const increases = await this.increaseMrs(ctx, card.id);
    const counts = (m: { id: string | null; mrType: string; purposeCategory?: string | null }) => m.mrType === 'job' || (!!m.id && increases.has(m.id))
      || (m.mrType === 'supplementary' && m.purposeCategory !== 'wastage');
    if (!counts({ id: e.mrId, mrType: e.mrType, purposeCategory: e.purposeCategory })) return;
    const counted = [];
    for (const m of others.filter((x) => counts(x))) {
      counted.push({ number: m.number, sheets: await this.paperSheetsAsked(ctx, m.lines.map((l) => ({ itemId: l.itemId, sheets: askedOf(l, ['closed', 'fulfilled'].includes(m.status)) }))) });
    }
    const mine = await this.paperSheetsAsked(ctx, e.lines.map((l) => ({ itemId: l.itemId, sheets: l.quantity })));
    checkPaperLimit({ card: card.number, paperSheets: card.paperSheets, others: counted, mine });
    if (second) throw new DomainError(second, 409);
  }

  /**
   * The ink lines an MR from the card asks (paper aside), and what could not be asked: worked out from the sheet's PDFs
   * (its sheets and wastage × each plate's inked m² × the paper's g/m²); a printed side with no PDF read is estimated
   * from its sheets and said (owner 2026-12-12: was a fixed Kg a colour, unsaid). `sheets`: the extra sheets of a
   * reprint or an order increase (`more`: no press minimum)
   */
  private async inkPlan(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, sheets = card.sheetQuantity + card.wastage, more = false) {
    const read = await this.readInk(ctx, card, sheets, more);
    const printed = (side: InkSide) => coloursOf(card.process.sobs.map((s) => ({ colors: s[side].colors ?? { c: false, m: false, y: false, k: false }, pantoneInkIds: s[side].pantoneInkIds ?? [] })));
    const lines: { itemId: string; quantity: number; for: string[]; specification?: string; estimated?: boolean }[] = read ? read.plan.lines.map((l) => ({ ...l })) : [];
    const skipped = read ? [...read.plan.skipped] : [];
    for (const side of INK_SIDES) {
      const colours = printed(side);
      const reading = read ? await this.ink.reading(ctx, read.sheet[side]) : null;
      if (reading) {
        skipped.push(...platesAgainstCard(side, reading.plates as InkPlate[], colours));
        // A one-carton PDF on a sheet of many ups would ask far too little ink (owner 2026-12-12)
        const page = reading.pageWidthIn && reading.pageLengthIn ? { widthIn: Number(reading.pageWidthIn), lengthIn: Number(reading.pageLengthIn) } : null;
        if (!more) skipped.push(...pageTooSmall(side, page, await this.paperSizeOf(ctx, card.paperItemId), card.paperCut));
        continue;
      }
      if (!colours.c && !colours.m && !colours.y && !colours.k && !colours.pantoneInkIds.length) continue;
      const estimated = await this.ink.estimate(ctx, { plantId: card.plantId, side, sheets, paperItemId: card.paperItemId, cut: card.paperCut, colours, orderIds: [...new Set(card.rows.map((r) => r.orderId))] });
      skipped.push(...estimated.skipped);
      for (const l of estimated.lines) {
        const same = lines.find((x) => x.itemId === l.itemId);
        if (!same) { lines.push(l); continue; }
        same.quantity = Math.round((same.quantity + l.quantity) * 1000) / 1000;
        same.for.push(...l.for);
        same.specification = [same.specification, l.specification].filter(Boolean).join('; ').slice(0, 500);
        same.estimated = true;
      }
    }
    return { lines, skipped };
  }

  /** The paper's size from the Item master; null when it has none */
  private async paperSizeOf(ctx: Ctx, paperItemId: string) {
    const a = (await this.items.get(ctx, paperItemId)).attributes as { widthIn?: number | string; lengthIn?: number | string };
    const widthIn = Number(a.widthIn);
    const lengthIn = Number(a.lengthIn);
    return widthIn > 0 && lengthIn > 0 ? { widthIn, lengthIn } : null;
  }

  /** What these sheets ask of the inks of the sheet's PDFs; null when no PDF was read */
  private async readInk(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, sheets: number, more = false) {
    const [sheet] = await ctx.tx.select({ front: jobSheets.frontInkReadingId, back: jobSheets.backInkReadingId }).from(jobSheets).where(eq(jobSheets.id, card.sheetId)).limit(1);
    if (!sheet?.front && !sheet?.back) return null;
    const paper = await this.items.get(ctx, card.paperItemId);
    const plan = await this.ink.plan(ctx, {
      plantId: card.plantId, sheets, paperQuality: (paper.attributes as { quality?: string }).quality, paperItemId: card.paperItemId, readings: { front: sheet.front, back: sheet.back },
      namedPantones: card.process.colours.pantoneInkIds, noPressMinimum: more,
    });
    return { sheet, plan };
  }

  /**
   * The coating and lamination these sheets ask (owner 2026-12-10): each side's options' materials and rates, the paper's
   * size and cut, the gloss read from the PDF. More sheets of a job already set up (`more`) ask no fixed Kg
   */
  private async finishPlan(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, sheets = card.sheetQuantity + card.wastage, more = false) {
    const [sheet] = await ctx.tx.select({ front: jobSheets.frontInkReadingId, back: jobSheets.backInkReadingId }).from(jobSheets).where(eq(jobSheets.id, card.sheetId)).limit(1);
    return this.finish.plan(ctx, {
      plantId: card.plantId, sheets, paperItemId: card.paperItemId, cut: card.paperCut, withFixed: !more,
      sobs: card.process.sobs.map((s) => ({ sobId: s.sobId, processSide: s.processSide, front: s.front ?? {}, back: s.back ?? {} })),
      rows: card.rows.map((r) => ({ sobId: r.sobId, orderNumber: r.orderNumber, productName: r.productName, separatedWidthIn: r.separatedWidthIn ?? null, separatedLengthIn: r.separatedLengthIn ?? null, separatedSheetsPerParent: r.separatedSheetsPerParent ?? null })),
      readings: { front: sheet?.front ?? null, back: sheet?.back ?? null },
    });
  }

  /** What is typed on the card, as an MR asks it; an inactive material is said, not asked */
  private async enteredPlan(ctx: Ctx, cardId: string) {
    const lines = [];
    const skipped: string[] = [];
    for (const e of await this.calculation.enteredOf(ctx, cardId)) {
      if (e.itemStatus !== 1) { skipped.push(`${e.remark || CALCULATION_METHODS.entered}: ${e.itemName} is inactive`); continue; }
      lines.push({ itemId: e.itemId, quantity: e.quantity, uom: e.uom, for: [e.remark || CALCULATION_METHODS.entered] });
    }
    return { lines, skipped };
  }

  /**
   * The Job Card's "Material for this job" (owner 2026-11-17): what the job uses, each line from where it comes. Its
   * paper and inks are calculated (the Job Sheet, the PDF); everything else is typed here, while the card is open. No
   * stock figures: those are on its MR. A step that uses a material with nothing typed is said, and stops nothing
   */
  async materialList(ctx: Ctx, id: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const card = await this.get(ctx, id);
    const paper = await this.items.get(ctx, card.paperItemId);
    const ink = await this.inkPlan(ctx, card);
    const lines: { id: string | null; from: 'calculated' | 'entered'; itemId: string; itemCode: string; itemName: string; itemType: string; quantity: number; uom: string; remark: string | null; inactive: boolean; operation: string | null }[] = [
      { id: null, from: 'calculated', itemId: paper.id, itemCode: paper.code, itemName: paper.name, itemType: paper.itemType, quantity: card.paperSheets, uom: 'Sheets', remark: 'Paper', inactive: paper.status !== 1, operation: null },
    ];
    for (const l of ink.lines) {
      const item = await this.items.get(ctx, l.itemId);
      lines.push({ id: null, from: 'calculated', itemId: item.id, itemCode: item.code, itemName: item.name, itemType: item.itemType, quantity: l.quantity, uom: 'Kg', remark: l.specification ?? l.for.join(', '), inactive: false, operation: 'printing' });
    }
    const finish = await this.finishPlan(ctx, card);
    for (const l of finish.lines) {
      const item = await this.items.get(ctx, l.itemId);
      lines.push({ id: null, from: 'calculated', itemId: item.id, itemCode: item.code, itemName: item.name, itemType: item.itemType, quantity: l.quantity, uom: 'Kg', remark: l.specification, inactive: false, operation: l.kind });
    }
    const entered = await this.calculation.enteredOf(ctx, id);
    for (const e of entered) lines.push({ id: e.id, from: 'entered', itemId: e.itemId, itemCode: e.itemCode, itemName: e.itemName, itemType: e.itemType, quantity: e.quantity, uom: e.uom, remark: e.remark, inactive: e.itemStatus !== 1, operation: e.operation });
    const planned = ((card.plannedOperations ?? []) as unknown as PlannedOperation[]).map((o) => o.operation);
    const asked = planned.length ? planned : operationsAsked({ paperCut: card.paperCut, sobs: card.process.sobs }, kinds).operations.map((o) => o.operation as OperationKind);
    // No general "no other material is entered" line (owner 2026-12-04): each process's own line says what it lacks
    const warnings = [...ink.skipped, ...finish.notes, ...entered.filter((e) => e.itemStatus !== 1).map((e) => `${e.itemName} is inactive: change it or remove it`)];
    // The processes a typed line may be for (Production Planning): the job's, in its order; a line with none chosen goes to
    // the first that takes its type and doesn't have it calculated (glue to pasting, not to printing's inks)
    const processes = [...new Set(asked)].map((code) => ({ code, label: kinds.label(code) }));
    for (const l of lines) {
      if (l.operation) continue;
      (l as typeof l & { defaultOperation?: string | null }).defaultOperation = materialStepOf(l, processes.map((p) => p.code), kinds);
    }
    return { jobCardId: card.id, number: card.number, status: card.status, editable: card.status === 'open', lines, warnings, processes };
  }

  /** A typed line's figures: an active item that is not a finished good, a quantity above 0 in one of its units */
  private async enteredFigures(ctx: Ctx, input: { itemId?: unknown; quantity?: unknown; uom?: unknown; remark?: unknown; operation?: unknown }, before?: { itemId: string; quantity: number; uom: string; remark: string | null; operation: string | null }) {
    const itemId = input.itemId === undefined && before ? before.itemId : idOf(input.itemId as string, 'material');
    const item = await this.items.get(ctx, itemId);
    if (item.itemType === 'finished') throw new DomainError(`${item.name} is a finished good: a job doesn't use it as a material`, 422);
    if (item.status !== 1 && itemId !== before?.itemId) throw new DomainError(`${item.name} is inactive`, 422);
    const units = await unitsOf(ctx);
    const uom = input.uom === undefined || input.uom === null || input.uom === '' ? (before && itemId === before.itemId ? before.uom : item.stockUom) : units.of(String(input.uom));
    if (uom !== item.stockUom && !item.purchaseUoms.some((u) => u.uom === uom)) throw new DomainError(`${item.name} is kept in ${item.stockUom}${item.purchaseUoms.length ? ` (or ${item.purchaseUoms.map((u) => u.uom).join(', ')})` : ''}, not ${uom}`, 422);
    const raw = input.quantity === undefined && before ? before.quantity : typeof input.quantity === 'string' && input.quantity.trim() ? Number(input.quantity) : input.quantity;
    if (!(typeof raw === 'number' && Number.isFinite(raw) && raw > 0)) throw new DomainError('The quantity is a number above 0', 422);
    if (raw > 1e9) throw new DomainError('The quantity is at most 1,00,00,00,000', 422);
    units.assertQuantity(raw, uom, `${item.name}`);
    const remark = input.remark === undefined && before ? before.remark : optionalText(input.remark as string | null, 'Remark', 200);
    // The process it is for (owner 2026-11-19): a process type, or none (the first of the job's that takes its type)
    const operation = input.operation === undefined ? before?.operation ?? null
      : input.operation === null || input.operation === '' ? null : operationKindOf(input.operation, await this.opTypes.catalogue(ctx), { forNew: false });
    return { itemId, itemName: item.name, itemType: item.itemType, quantity: raw, uom, remark, operation };
  }

  /**
   * Paper and the printing inks are calculated (owner: the Job Sheet's paper, the PDF's inks), never typed: a typed one
   * would be asked twice, and its paper outside the card's paper limit. More paper is a supplementary MR's
   */
  private async assertNotCalculated(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, f: { itemId: string; itemName: string; itemType: string }) {
    if (calculatedMaterial('', f.itemType)) throw new DomainError(`${f.itemName} is paper: the job's paper comes from its Job Sheet (${card.paperName}). Ask more paper on a supplementary MR`, 422);
    if ((await this.inkPlan(ctx, card)).lines.some((l) => l.itemId === f.itemId)) throw new DomainError(`${f.itemName} is already calculated for printing (from the PDF, or estimated with no PDF): it is not typed as well`, 422);
    const finished = (await this.finishPlan(ctx, card)).lines.find((l) => l.itemId === f.itemId);
    if (finished) throw new DomainError(`${f.itemName} is already calculated for ${finished.kind} (Master › Coating & Lamination): it is not typed as well`, 422);
  }

  private async openForMaterials(ctx: Ctx, id: string) {
    const card = await this.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: its materials change while it is open${backToOpen(card.status)}`, 409);
    return card;
  }

  private async enteredLine(ctx: Ctx, cardId: string, lineId: string) {
    const [row] = await ctx.tx.select().from(jobCardMaterials).where(and(eq(jobCardMaterials.cardId, cardId), eq(jobCardMaterials.id, idOf(lineId, 'line')))).limit(1);
    if (!row) throw new DomainError('That material is not on this Job Card', 404);
    return { ...row, quantity: Number(row.quantity) };
  }

  /** A material typed on the card: its demand and MR follow */
  async addMaterial(ctx: Ctx, id: string, input: { itemId?: unknown; quantity?: unknown; uom?: unknown; remark?: unknown; operation?: unknown }) {
    const card = await this.openForMaterials(ctx, id);
    const f = await this.enteredFigures(ctx, input);
    await this.assertNotCalculated(ctx, card, f);
    await ctx.tx.insert(jobCardMaterials).values({ tenantId: ctx.tenantId, cardId: id, itemId: f.itemId, quantity: String(f.quantity), uom: f.uom, remark: f.remark, operation: f.operation, createdBy: ctx.userId });
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Material', from: null, to: `${f.itemName} ${f.quantity} ${f.uom}` }] });
    await this.replan(ctx, id);
    return this.materialList(ctx, id);
  }

  async changeMaterial(ctx: Ctx, id: string, lineId: string, input: { itemId?: unknown; quantity?: unknown; uom?: unknown; remark?: unknown; operation?: unknown }) {
    const card = await this.openForMaterials(ctx, id);
    const before = await this.enteredLine(ctx, id, lineId);
    const f = await this.enteredFigures(ctx, input, before);
    // A line typed before this check keeps its item (it can be changed or removed)
    if (f.itemId !== before.itemId) await this.assertNotCalculated(ctx, card, f);
    if (f.itemId === before.itemId && f.quantity === before.quantity && f.uom === before.uom && f.remark === before.remark && f.operation === before.operation) return this.materialList(ctx, id);
    await ctx.tx.update(jobCardMaterials).set({ itemId: f.itemId, quantity: String(f.quantity), uom: f.uom, remark: f.remark, operation: f.operation, updatedAt: new Date() }).where(eq(jobCardMaterials.id, before.id));
    const was = (await this.items.get(ctx, before.itemId)).name;
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Material', from: `${was} ${before.quantity} ${before.uom}${before.remark ? ` (${before.remark})` : ''}`, to: `${f.itemName} ${f.quantity} ${f.uom}${f.remark ? ` (${f.remark})` : ''}` }] });
    await this.replan(ctx, id);
    return this.materialList(ctx, id);
  }

  async removeMaterial(ctx: Ctx, id: string, lineId: string) {
    await this.openForMaterials(ctx, id);
    const before = await this.enteredLine(ctx, id, lineId);
    await ctx.tx.delete(jobCardMaterials).where(eq(jobCardMaterials.id, before.id));
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'Material', from: `${(await this.items.get(ctx, before.itemId)).name} ${before.quantity} ${before.uom}`, to: null }] });
    await this.replan(ctx, id);
    return this.materialList(ctx, id);
  }

  /** The paper types of the card's orders, in the card's row order (the current app's Job Card keeps one) */
  private async paperTypesOf(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    if (!orderIds.length) return [];
    const rows = await ctx.tx.select({ orderId: ordersReceived.id, name: paperTypes.name }).from(ordersReceived)
      .innerJoin(paperTypes, eq(paperTypes.id, ordersReceived.paperTypeId)).where(inArray(ordersReceived.id, orderIds));
    return [...new Set(orderIds.map((o) => rows.find((r) => r.orderId === o)?.name).filter((x): x is string => !!x))];
  }

  /** The job's demand as its lines stand, made if a card older than demands has none, and what it could not ask */
  async demandOf(ctx: Ctx, id: string) {
    const card = await this.locked(ctx, id);
    if (!(await this.mrs.ofJob(ctx, id)).some((m) => m.mrType === 'job' && m.status !== 'cancelled')) {
      if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: its demand can't be made now`, 409);
      await this.replan(ctx, id);
    }
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status !== 'cancelled');
    // Made by the Job Card's Create MR (Production Planning): none until it is pressed
    if (!main) throw new DomainError(`${card.number} has no MR yet: press Create MR on Production Planning`, 409);
    const demand = await this.demand.required(ctx, id);
    return { mr: await this.mrs.get(ctx, main.id), skipped: demand?.notes ?? (await this.inkPlan(ctx, card)).skipped };
  }

  /** The ink the sheet's PDFs ask for the card's sheets and wastage, as the Job Sheet shows it; null when no PDF was read */
  async inkOf(ctx: Ctx, id: string) {
    const card = await this.get(ctx, id);
    const read = await this.readInk(ctx, card, card.sheetQuantity + card.wastage);
    return read ? { ...read.plan, skipped: (await this.inkPlan(ctx, card)).skipped } : null;
  }

  /**
   * Every calculated material of the job, with how it is worked out (owner 2026-12-14: "show all the calculation,
   * coating, lamination like the others"): its paper from its sheets and cut, its inks (the PDF read, or estimated), its
   * coatings and laminations from Master › Coating & Lamination. The same figures its MR asks; nothing saved
   */
  async calculationOf(ctx: Ctx, id: string) {
    const card = await this.get(ctx, id);
    const sheets = card.sheetQuantity + card.wastage;
    const paper = await this.items.get(ctx, card.paperItemId);
    const size = await this.paperSizeOf(ctx, card.paperItemId);
    const read = await this.readInk(ctx, card, sheets);
    const ink = await this.inkPlan(ctx, card, sheets);
    const finish = await this.finishPlan(ctx, card, sheets);
    const nameOf = async (itemId: string) => (await this.items.get(ctx, itemId)).name;
    const inkLines = [];
    for (const l of ink.lines) inkLines.push({ itemName: await nameOf(l.itemId), quantity: l.quantity, how: l.specification ?? null, estimated: !!l.estimated });
    const finishLines = [];
    for (const l of finish.lines) finishLines.push({ itemName: await nameOf(l.itemId), kind: l.kind, quantity: l.quantity, how: l.specification });
    return {
      number: card.number,
      paper: {
        itemName: paper.name, widthIn: size?.widthIn ?? null, lengthIn: size?.lengthIn ?? null, printingSheets: card.sheetQuantity, extraSheets: card.wastage, sheets,
        cut: card.paperCut, paperSheets: card.paperSheets,
        sheetSqm: size ? Math.round((size.widthIn * size.lengthIn * 0.00064516 / Math.max(1, card.paperCut)) * 10000) / 10000 : null,
      },
      ink: { read: read ? { rows: read.plan.rows, gsm: read.plan.gsm, paper: read.plan.paper, totalKg: read.plan.totalKg } : null, lines: inkLines, notes: ink.skipped },
      finish: { rows: finish.rows, lines: finishLines, notes: finish.notes, uncoated: finish.uncoated },
    };
  }

  /**
   * The material the card needs, live (never a stored status): per material (its paper; its inks as its MR asks
   * them; anything else its MRs ask) what it needs, what its MRs ask and were issued, the plant's usable stock, what is
   * reserved for this card's MRs and for others, what is free, and what is short: needed − issued − reserved for it
   * (owner 2026-11-05: free stock another job can take is not this job's, so a line on Hold or not decided is short)
   */
  async materials(ctx: Ctx, id: string) {
    const card = await this.get(ctx, id);
    const { lines, skipped } = await this.inkPlan(ctx, card);
    const rules = await this.otherMaterials(ctx, card);
    const mrs = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status !== 'cancelled');
    const needs = [
      { itemId: card.paperItemId, needed: card.paperSheets, for: ['Paper'] }, ...lines.map((l) => ({ itemId: l.itemId, needed: l.quantity, for: l.for, specification: l.specification })),
    ];
    for (const l of rules.lines) needs.push({ itemId: l.itemId, needed: roundTo(await this.items.toStockUnits(ctx, l.itemId, l.quantity, l.uom), 3), for: l.for });
    // What its MRs ask beyond the plan (a re-order MR only replaces a line, it asks nothing more)
    const asking = mrs.filter((m) => m.mrType !== 'reorder').flatMap((m) => m.lines.map((l) => ({ l, closed: ['closed', 'fulfilled'].includes(m.status) })));
    // Another paper taken instead of one (owner 2026-11-23, Review › Stock ▸): said so, and which it stands in for
    const allLines = mrs.flatMap((m) => m.lines);
    const insteadOf = new Map<string, string>();
    for (const l of allLines) {
      const parent = l.alternativeOf ? allLines.find((p) => p.id === l.alternativeOf) : null;
      if (parent) insteadOf.set(l.itemId, parent.itemId);
    }
    for (const itemId of new Set(asking.map((x) => x.l.itemId))) {
      if (needs.some((n) => n.itemId === itemId)) continue;
      const parent = insteadOf.get(itemId);
      const words = parent ? `Instead of ${(await this.items.get(ctx, parent)).name}` : 'MR';
      needs.push({ itemId, needed: roundTo(asking.filter((x) => x.l.itemId === itemId).reduce((t, x) => t + askedOf(x.l, x.closed), 0), 3), for: [words] });
    }
    // Every material's holds in one read (gap 8: not one per item)
    const itemIds = [...new Set(needs.map((n) => n.itemId))];
    const held = await this.reservations.allocations(ctx, itemIds, [card.plantId]);
    // Where this job's holds sit (owner 2026-11-17): its own received lots, then what it holds from free stock
    const sits = await this.heldIn.of(ctx, itemIds, [card.plantId], held);
    const out = [];
    for (const n of needs) {
      const item = await this.items.get(ctx, n.itemId);
      const a = held.get(`${n.itemId}|${card.plantId}`) as NonNullable<ReturnType<typeof held.get>>;
      const mine = mrs.flatMap((m) => m.lines.filter((l) => l.itemId === n.itemId).map((l) => ({ l, closed: ['closed', 'fulfilled'].includes(m.status) })));
      const requested = roundTo(mine.reduce((t, x) => t + askedOf(x.l, x.closed), 0), 3);
      const issued = roundTo(mine.reduce((t, x) => t + x.l.issuedQty, 0), 3);
      const reserved = roundTo(mine.reduce((t, x) => t + (a.reserved.get(x.l.id) ?? 0), 0), 3);
      // Approved for less by the reviewer (owner 2026-11-23): the job needs what was approved, not what was calculated
      const cut = mine.some((x) => isApprovedLess(x.l));
      const needed = cut ? Math.min(n.needed, requested) : n.needed;
      out.push({
        itemId: item.id, itemCode: item.code, itemName: item.name, uom: item.stockUom, for: n.for.join(', '), specification: 'specification' in n ? n.specification : undefined, needed, requested, issued,
        onHand: roundTo(a.onHand, 3), reserved, reservedForOthers: roundTo(Math.max(0, a.onHand - a.free - reserved), 3), free: roundTo(a.free, 3),
        approvedLess: cut, calculated: n.needed, insteadOf: insteadOf.get(n.itemId) ?? null,
        short: roundTo(Math.max(0, needed - issued - reserved), 3),
        heldIn: mine.flatMap((x) => {
          const h = sits.get(x.l.id);
          return h ? [{ mrLineId: h.lineId, mrId: h.mrId, mrNumber: h.number, reserved: h.reserved, own: h.own, ownQty: h.ownQty, fromFree: h.fromFree }] : [];
        }),
      });
    }
    // The demand's notes were frozen when it was worked out (owner 2026-12-04): the PDF against the Job Card is said
    // fresh above, one line a side; the general "no other material" line is said per process by the Work Order's check
    const stale = (note: string) => / PDF prints .+, which the Job Card doesn't ask$|^The Job Card prints .+, which its PDF doesn't have$| on this job: no other material is entered$/.test(note);
    return { jobCardId: card.id, number: card.number, status: card.status, paperSheets: card.paperSheets, materials: out, skipped: [...new Set([...skipped, ...rules.skipped.filter((n) => !stale(n))])] };
  }

  /** The order a card's increase is for: the one asked, else the card's only order */
  private async increaseOrderId(ctx: Ctx, id: string, asked?: string) {
    const orderIds = await this.orderIdsOf(ctx, id);
    const orderId = asked ? idOf(asked, 'order') : orderIds.length === 1 ? orderIds[0] : null;
    if (!orderId) throw new DomainError('The card is for several orders: which one grew? (orderId)', 422);
    return orderId;
  }

  /**
   * What an order increase does to the card (no change made): its order's row grown to the order's new quantity and
   * the card's printing and paper sheets by the printing sheets' rule (production-rules increaseOf)
   */
  private planIncrease(card: Awaited<ReturnType<JobCardService['get']>>, order: Awaited<ReturnType<OrdersService['get']>>) {
    // Before its production starts (E1): while it is open
    if (!BEFORE_PRODUCTION.includes(card.status)) throw new DomainError(`${card.number} is ${words(card.status)}: a Job Card grows with its order only before its production starts`, 409);
    const at = card.rows.findIndex((r) => r.orderId === order.id);
    if (at < 0) throw new DomainError(`${order.number} is not on ${card.number}`, 422);
    const row = card.rows[at];
    const fresh = row.batches.length ? order.batches.filter((b) => !row.batches.some((x) => x.batchId === b.id)) : [];
    if (fresh.length) throw new DomainError(`${order.number}'s batch ${fresh.map((b) => b.name).join(', ')} is not on ${card.number}: plan it on a Job Sheet`, 409);
    const grown = grownRowOf(row, order);
    if (grown.productionQty <= row.productionQty) throw new DomainError(`${order.number} has ${order.quantity}; ${card.number} was made for ${row.orderQuantity}: nothing to add`, 409);
    const rows = card.rows.map((r, i) => (i === at ? grown : r));
    const inc = increaseOf({ sheetQuantity: card.sheetQuantity, wastage: card.wastage, paperCut: card.paperCut, positions: positionsOf(rows) });
    return { row, grown, rows, inc };
  }

  /** The order increase as it would be now (the SOB page's panel): the card's extra printing sheets and paper sheets */
  async increasePreview(ctx: Ctx, id: string, orderId?: string) {
    const order = await this.orders.get(ctx, await this.increaseOrderId(ctx, id, orderId));
    const { inc } = this.planIncrease(await this.get(ctx, id), order);
    return inc;
  }

  /**
   * The order increase (the current app's order increase → supplementary MR), an explicit step on an open card: the
   * order now asks more than the card was made for. The card's row takes the order's new quantity (in batches: each
   * batch's) and its production grows by the extra; its printing sheets grow only as far as a grown position needs
   * more than the card prints (the printing sheets' rule; the wastage stays) and the paper sheets follow. When that
   * asks more paper and the card's MR is already submitted, a supplementary MR (draft) asks it and the ink of the extra
   * sheets (from the sheet's PDFs), undone (the card back as it was) by cancelling that MR. Without a submitted MR the card's MR asks it all; within the paper already
   * asked, the card grows alone.
   */
  async orderIncrease(ctx: Ctx, actor: Principal | undefined, id: string, input: { orderId?: string } = {}) {
    const orderId = await this.increaseOrderId(ctx, id, input.orderId);
    // The order first, then the card (as Update Quantity takes them)
    const order = await this.orders.lock(ctx, orderId);
    const card = await this.locked(ctx, id);
    const { row, grown, rows, inc } = this.planIncrease(card, order);
    await ctx.tx.update(jobCards).set({ sheetQuantity: inc.sheetQuantity, paperSheets: inc.paperSheets, updatedAt: new Date() }).where(eq(jobCards.id, id));
    await this.saveRowFigures(ctx, id, rows);
    await this.replan(ctx, id);
    await this.audit.record(ctx, {
      docType: JC, docId: id, action: 'update',
      // A card that already prints the extra copies keeps its sheets: only what changed
      changes: [{ field: 'sheetQuantity', from: card.sheetQuantity, to: inc.sheetQuantity }, { field: 'paperSheets', from: card.paperSheets, to: inc.paperSheets }, { field: `${row.orderNumber} production`, from: row.productionQty, to: grown.productionQty }]
        .filter((c) => c.from !== c.to),
      reason: `Order increase: ${order.number} ${row.orderQuantity} → ${order.quantity}`,
    });
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status !== 'cancelled');
    const extraInk = inc.extraSheets > 0 ? (await this.inkPlan(ctx, card, inc.extraSheets, true)).lines : [];
    const extraFinish = inc.extraSheets > 0 ? (await this.finishPlan(ctx, card, inc.extraSheets, true)).lines : [];
    let mr = null;
    // A job on its demand: that grew with the card, once. Only a job still on an MR asks the extra on another
    if (main && !main.systemDemand && main.status !== 'draft' && inc.extraPaper > 0) {
      // For the main MR's department, at normal urgency (the current app's order increase MR)
      const { departmentId } = await this.mrs.get(ctx, main.id);
      mr = await this.mrs.create(ctx, {
        mrType: 'supplementary', purposeCategory: 'order_increase', plantId: card.plantId, jobDocId: id, purpose: `Order increase: ${order.number} ${row.orderQuantity} → ${order.quantity} (${card.number}, main MR ${main.number})`,
        departmentId, urgency: 'normal',
        lines: [{ itemId: card.paperItemId, quantity: inc.extraPaper, uom: 'Sheets' }, ...extraInk.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification })),
          ...extraFinish.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification }))],
      }, actor, { departmentId });
      await this.docs.link(ctx, { fromId: main.id, toId: mr.id, relation: 'supplemented_by' });
    }
    await ctx.tx.insert(jobCardIncreases).values({
      tenantId: ctx.tenantId, cardId: id, orderId, fromQty: row.orderQuantity, toQty: order.quantity, extraSheets: inc.extraSheets,
      before: { sheetQuantity: card.sheetQuantity, paperSheets: card.paperSheets, rows: card.rows }, paperSheetsAfter: inc.paperSheets, mrId: mr?.id ?? null, createdBy: ctx.userId,
    });
    return {
      card: await this.get(ctx, id), mr, extraSheets: inc.extraSheets, extraPaper: inc.extraPaper,
      note: mr ? null
        : inc.extraPaper === 0 ? fitsNote(card.number, card.sheetQuantity, inc.extraSheets)
          : main?.systemDemand ? `${main.number} now asks ${inc.paperSheets} paper sheets`
          // The current app's words (orderIncrease.service statusForSob)
          : !main ? `${card.number} has no Job Material Demand yet: save the Job Card once and it is made, with the Job Card's quantity.`
            : `${main.number} is still a draft: edit its paper line (up to ${inc.paperSheets} sheets)${extraInk.length ? ' and its ink lines' : ''}`,
    };
  }

  /**
   * A reprint's supplementary MR (manufacturing F11): `sheets` printing sheets more, their paper (the paper cut: sheets
   * from the store) and the inks they take (the job's ink readings, no press minimum), as wastage (outside the paper
   * limit), a draft for the store's usual review. For the main MR's department
   */
  async reprintMr(ctx: Ctx, id: string, sheets: number, purpose: string, actor?: Principal) {
    const card = await this.get(ctx, id);
    const paper = Math.ceil(sheets / Math.max(1, card.paperCut));
    const ink = (await this.inkPlan(ctx, card, sheets, true)).lines;
    const finish = (await this.finishPlan(ctx, card, sheets, true)).lines;
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status !== 'cancelled');
    const departmentId = main ? (await this.mrs.get(ctx, main.id)).departmentId : null;
    const mr = await this.mrs.create(ctx, {
      mrType: 'supplementary', purposeCategory: 'wastage', plantId: card.plantId, jobDocId: id, purpose, departmentId, urgency: 'normal',
      lines: [{ itemId: card.paperItemId, quantity: paper, uom: 'Sheets' }, ...ink.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification })),
        ...finish.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification }))],
    }, actor, { departmentId });
    if (main) await this.docs.link(ctx, { fromId: main.id, toId: mr.id, relation: 'supplemented_by' });
    return { mr, paper };
  }

  /** What MR lists show of these cards (stock's MrJobHooks): their SOBs and customers, from their rows as made */
  async describeForMrs(ctx: Ctx, ids: string[]): Promise<Map<string, MrJobSummary>> {
    if (!ids.length) return new Map();
    const res = await ctx.tx.execute<{ id: string; sob_numbers: string[]; customers: string[] }>(sql`
      select jc.id,
        array(select distinct r.sob_number from job_card_rows r where r.card_id = jc.id order by 1) as sob_numbers,
        array(select distinct r.client_name from job_card_rows r where r.card_id = jc.id order by 1) as customers
      from job_cards jc where jc.id in ${ids}`);
    return new Map(res.rows.map((r) => [r.id, { sobNumbers: r.sob_numbers, customers: r.customers }]));
  }

  /** Back one stage at a time: a job submitted to production keeps the main MR its check passed on (inventory's hook) */
  async mrChanging(ctx: Ctx, e: { mrNumber: string; mrType: string; jobDocId: string; action: string }) {
    if (e.mrType !== 'job') return;
    const held = await this.locked(ctx, e.jobDocId);
    if (SUBMITTED.includes(held.status)) throw new DomainError(`${e.mrNumber} can't be ${e.action}: ${held.number} is ${words(held.status)} on it${backToOpen(held.status)}`, 409);
  }

  /**
   * Material goes to a job submitted to production, into its work in process (manufacturing F3; ERPNext: Material
   * Transfer for Manufacture, only on a submitted Work Order, never a stopped one). The first that goes starts it: in
   * process. The card is locked, so an issue and a cancel or back to open are taken one at a time (inventory's hook)
   */
  async mrIssuing(ctx: Ctx, e: { mrNumber: string; jobDocId: string }) {
    const held = await this.locked(ctx, e.jobDocId);
    if (held.status === 'open') throw new DomainError(`${e.mrNumber} can't be issued: ${held.number} is open, submit it to production first (Manufacturing, Production Jobs)`, 409);
    if (held.status === 'stopped') throw new DomainError(`Transaction not allowed against stopped Work Order ${held.number}: ${e.mrNumber} can't be issued, open it again first`, 409);
    if (!['not_started', 'in_process'].includes(held.status)) throw new DomainError(`${e.mrNumber} can't be issued: ${held.number} is ${words(held.status)}`, 409);
    if (held.status === 'not_started') await this.docs.transition(ctx, { id: held.id, action: 'start' });
    return { intoWip: true };
  }

  /** Anything of any MR of the job (a supplementary one's own items too) is out with it */
  async anythingIssued(ctx: Ctx, cardId: string) {
    return (await this.mrs.ofJob(ctx, cardId)).filter((m) => m.status !== 'cancelled').some((m) => m.lines.some((l) => l.issuedQty > 0));
  }

  /** An MR of the card was cancelled (inventory's hook): an order increase's MR takes the increase back, newest first */
  async mrCancelled(ctx: Ctx, e: MrJobCancelled) {
    await this.mrChanging(ctx, { ...e, action: 'cancelled' });
    const [inc] = await ctx.tx.select().from(jobCardIncreases).where(and(eq(jobCardIncreases.mrId, e.mrId), isNull(jobCardIncreases.undoneAt))).limit(1);
    if (!inc) return;
    const card = await this.locked(ctx, inc.cardId);
    const [latest] = await ctx.tx.select({ id: jobCardIncreases.id, mrId: jobCardIncreases.mrId }).from(jobCardIncreases)
      .where(and(eq(jobCardIncreases.cardId, inc.cardId), isNull(jobCardIncreases.undoneAt))).orderBy(desc(jobCardIncreases.createdAt), desc(jobCardIncreases.id)).limit(1);
    if (latest.id !== inc.id) throw new DomainError(`${e.mrNumber} can't be cancelled before the later increase of ${card.number} is undone`, 409);
    if (!BEFORE_PRODUCTION.includes(card.status)) return;
    await this.takeBack(ctx, card, inc, `${e.mrNumber} cancelled (${e.reason})`);
  }

  /** The card back to what it was before this increase: its figures and its demand */
  private async takeBack(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, inc: typeof jobCardIncreases.$inferSelect, reason: string) {
    await ctx.tx.update(jobCards).set({ sheetQuantity: inc.before.sheetQuantity, paperSheets: inc.before.paperSheets, updatedAt: new Date() }).where(eq(jobCards.id, card.id));
    await this.saveRowFigures(ctx, card.id, inc.before.rows);
    await this.replan(ctx, card.id);
    await ctx.tx.update(jobCardIncreases).set({ undoneAt: new Date(), undoReason: reason }).where(eq(jobCardIncreases.id, inc.id));
    await this.audit.record(ctx, {
      docType: JC, docId: card.id, action: 'update',
      changes: [{ field: 'sheetQuantity', from: card.sheetQuantity, to: inc.before.sheetQuantity }, { field: 'paperSheets', from: card.paperSheets, to: inc.before.paperSheets }],
      reason: `Order increase undone: ${reason}`,
    });
  }

  /** The job's latest increase undone. On a demand there is no MR to cancel: the demand follows the card back */
  async undoIncrease(ctx: Ctx, id: string, reason: string) {
    const card = await this.locked(ctx, id);
    if (!BEFORE_PRODUCTION.includes(card.status)) throw new DomainError(`${card.number} is ${words(card.status)}: an increase is undone before production`, 409);
    const [latest] = await ctx.tx.select().from(jobCardIncreases).where(and(eq(jobCardIncreases.cardId, id), isNull(jobCardIncreases.undoneAt))).orderBy(desc(jobCardIncreases.createdAt), desc(jobCardIncreases.id)).limit(1);
    if (!latest) throw new DomainError(`${card.number} has no increase to undo`, 409);
    if (latest.mrId) throw new DomainError(`Cancel its MR to undo this increase of ${card.number}`, 409);
    await this.takeBack(ctx, card, latest, reason);
    return this.get(ctx, id);
  }

  /**
   * What these orders' Job Cards are made to produce (ERPNext: the Sales Order Item's work_order_qty, the Work Orders'
   * qty): each card's rows as made (and grown by an order increase), per order and per batch for an order in batches,
   * with the cards counted. By default the cards sent to production and not closed (not started, in process, stopped,
   * completed), as ERPNext counts submitted Work Orders that are not Closed; before 2026-12-01 only completed cards were
   * counted, so an order's figure stayed 0 while its job ran (production planning bug 5). `statuses`: other card
   * statuses (the finished goods opening reads completed ones only). What was produced is the pieces received
   * (manufacturing's PlanSideService), not this. Found through the SOB → Job Card links (indexed)
   */
  async productionOf(ctx: Ctx, orderIds: string[], statuses: readonly string[] = CARDS_ORDERED) {
    const out = new Map<string, { total: number; batches: Map<string, number>; cards: string[] }>();
    if (!orderIds.length || !statuses.length) return out;
    const res = await ctx.tx.execute<{ id: string; number: string }>(sql`
      select distinct jc.id, d.number, d.created_at
      from sales_order_bookings s
      join document_links l on l.from_id = s.id and l.relation = 'produced_as'
      join job_cards jc on jc.id = l.to_id
      join documents d on d.id = jc.id
      where s.order_id in ${orderIds} and d.status in ${[...statuses]}
      order by d.created_at, jc.id`);
    const wanted = new Set(orderIds);
    const rowsOf = await this.rowsOf(ctx, res.rows.map((c) => c.id));
    for (const card of res.rows) {
      for (const r of (rowsOf.get(card.id) ?? []).filter((x) => wanted.has(x.orderId))) {
        const o = out.get(r.orderId) ?? { total: 0, batches: new Map<string, number>(), cards: [] };
        o.total += r.productionQty;
        for (const b of r.batches) if (b.batchId) o.batches.set(b.batchId, (o.batches.get(b.batchId) ?? 0) + b.productionQty);
        if (!o.cards.includes(card.number)) o.cards.push(card.number);
        out.set(r.orderId, o);
      }
    }
    return out;
  }

  /**
   * The day each card is due: the earliest of its orders' delivery dates. An order's delivery date is its date plus its ETC
   * days (Estimated Time of Completion, 15 by default), worked out and never stored, so it follows both
   */
  async deliveryOf(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
    return deliveryDates(ctx, ids);
  }

  /** Its priority on the floor (owner 2026-12-02; manufacturing's ProductionPriorityService checks and logs it): who set it and why */
  async setPriority(ctx: Ctx, id: string, input: { priority: string; reason: string }) {
    await ctx.tx.update(jobCards).set({ priority: input.priority, priorityReason: input.reason, prioritySetBy: ctx.userId, prioritySetAt: new Date(), updatedAt: new Date() }).where(eq(jobCards.id, id));
  }

  /** Its plan changed (manufacturing's steps): a screen holding the older plan is told to reload */
  async planChanged(ctx: Ctx, id: string) {
    await ctx.tx.update(jobCards).set({ updatedAt: new Date() }).where(eq(jobCards.id, id));
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(jobCards).where(eq(jobCards.id, id)).limit(1);
    if (!h) throw new DomainError('Job Card not found', 404);
    const sheet = await this.docs.get(ctx, h.sheetId);
    const increases = await ctx.tx.select({ id: jobCardIncreases.id, orderId: jobCardIncreases.orderId, fromQty: jobCardIncreases.fromQty, toQty: jobCardIncreases.toQty, extraSheets: jobCardIncreases.extraSheets,
      paperSheetsAfter: jobCardIncreases.paperSheetsAfter, mrId: jobCardIncreases.mrId, undoneAt: jobCardIncreases.undoneAt, createdAt: jobCardIncreases.createdAt })
      .from(jobCardIncreases).where(eq(jobCardIncreases.cardId, id)).orderBy(jobCardIncreases.createdAt);
    const { tenantId: _t, ...rest } = h;
    const rows = (await this.rowsOf(ctx, [id])).get(id) ?? [];
    return { ...rest, rows, number: doc.label, status: doc.status, sheetNumber: sheet.label, increases };
  }

  /**
   * Several cards for a list page (what a list shows): each card's head and rows as `get` gives them, without its SOBs'
   * process, its plan or its increases, in three reads whatever the page's length, in the order asked; one not found
   * is left out
   */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const { tenantId: _t, process: _p, plannedOperations: _o, planBlocks: _b, ...head } = getTableColumns(jobCards);
    const heads = await ctx.tx.select({ h: head, number: documents.number, status: documents.status, sheetNumber: sql<string | null>`(select sd.number from documents sd where sd.id = ${qualified(jobCards.sheetId)})` })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(inArray(jobCards.id, unique));
    const rows = await this.rowsOf(ctx, unique);
    const byId = new Map(heads.map((x) => [x.h.id, x]));
    return unique.filter((id) => byId.has(id)).map((id) => {
      const { h, number, status, sheetNumber } = byId.get(id) as (typeof heads)[number];
      return { ...h, rows: rows.get(id) ?? [], number: this.docs.labelOf(JC, number), status, sheetNumber: this.docs.labelOf(JS, sheetNumber) };
    });
  }

  /** The cards' rows (job_card_rows with their job_card_row_batches), by card, in line order, each with its id */
  private async rowsOf(ctx: Ctx, cardIds: string[]): Promise<Map<string, (JobCardRow & { id: string })[]>> {
    const out = new Map<string, (JobCardRow & { id: string })[]>();
    if (!cardIds.length) return out;
    const rows = await ctx.tx.select().from(jobCardRows).where(inArray(jobCardRows.cardId, cardIds)).orderBy(jobCardRows.cardId, jobCardRows.lineNo);
    const batches = rows.length
      ? await ctx.tx.select().from(jobCardRowBatches).where(inArray(jobCardRowBatches.rowId, rows.map((r) => r.id))).orderBy(jobCardRowBatches.rowId, jobCardRowBatches.lineNo)
      : [];
    for (const r of rows) {
      const list = out.get(r.cardId) ?? [];
      list.push({
        id: r.id, artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber,
        clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
        artworkVersion: r.artworkVersion, separatedWidthIn: r.separatedWidthIn === null ? null : Number(r.separatedWidthIn), separatedLengthIn: r.separatedLengthIn === null ? null : Number(r.separatedLengthIn), separatedSheetsPerParent: r.separatedSheetsPerParent, piecesPerPack: r.piecesPerPack,
        batches: batches.filter((b) => b.rowId === r.id).map((b) => ({ batchId: b.batchId, name: b.name, orderQuantity: b.orderQuantity, ups: b.ups, productionQty: b.productionQty })),
      });
      out.set(r.cardId, list);
    }
    return out;
  }

  /** A new card's rows, as made: one row per artwork, its batches under it, in the sheet's order */
  private async insertRows(ctx: Ctx, cardId: string, rows: JobCardRow[]) {
    for (const [i, r] of rows.entries()) {
      const [row] = await ctx.tx.insert(jobCardRows).values({
        tenantId: ctx.tenantId, cardId, lineNo: i + 1, artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber,
        orderId: r.orderId, orderNumber: r.orderNumber, clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
        artworkVersion: r.artworkVersion ?? null, separatedWidthIn: r.separatedWidthIn === null || r.separatedWidthIn === undefined ? null : String(r.separatedWidthIn), separatedLengthIn: r.separatedLengthIn === null || r.separatedLengthIn === undefined ? null : String(r.separatedLengthIn), separatedSheetsPerParent: r.separatedSheetsPerParent ?? null, piecesPerPack: r.piecesPerPack ?? null,
      }).returning({ id: jobCardRows.id });
      if (r.batches.length) {
        await ctx.tx.insert(jobCardRowBatches).values(r.batches.map((b, j) => ({
          tenantId: ctx.tenantId, rowId: row.id, lineNo: j + 1, batchId: b.batchId, name: b.name, orderQuantity: b.orderQuantity, ups: b.ups, productionQty: b.productionQty,
        })));
      }
    }
  }

  /**
   * The card's row quantities as given (an order increase, or its undo): each row's and batch's order quantity and
   * production, by its line, in place (a row keeps its id); rows are never added or taken off a card
   */
  private async saveRowFigures(ctx: Ctx, cardId: string, rows: JobCardRow[]) {
    const current = (await this.rowsOf(ctx, [cardId])).get(cardId) ?? [];
    if (current.length !== rows.length) throw new Error(`Job Card ${cardId} has ${current.length} rows, not ${rows.length}`);
    for (const [i, r] of rows.entries()) {
      const row = current[i];
      await ctx.tx.update(jobCardRows).set({ orderQuantity: r.orderQuantity, productionQty: r.productionQty }).where(eq(jobCardRows.id, row.id));
      for (const [j, b] of r.batches.entries()) {
        await ctx.tx.update(jobCardRowBatches).set({ orderQuantity: b.orderQuantity, productionQty: b.productionQty })
          .where(and(eq(jobCardRowBatches.rowId, row.id), eq(jobCardRowBatches.lineNo, j + 1)));
      }
    }
  }

  /**
   * The order increase an MR was made for (its supplementary MR), or null: the order's quantity before and after, the
   * card's extra printing sheets and its SOB (as on the card's row)
   */
  async increaseOfMr(ctx: Ctx, mrId: string) {
    const [inc] = await ctx.tx.select().from(jobCardIncreases).where(eq(jobCardIncreases.mrId, mrId)).limit(1);
    if (!inc) return null;
    const [row] = await ctx.tx.select({ sobNumber: jobCardRows.sobNumber }).from(jobCardRows)
      .where(and(eq(jobCardRows.cardId, inc.cardId), eq(jobCardRows.orderId, inc.orderId))).orderBy(jobCardRows.lineNo).limit(1);
    return { cardId: inc.cardId, orderId: inc.orderId, from: inc.fromQty, to: inc.toQty, extraSheets: inc.extraSheets, sobNumber: row?.sobNumber ?? null, undone: inc.undoneAt !== null };
  }

  /** A card's rows, in line order (none: not a Job Card) */
  async rowsOfCard(ctx: Ctx, id: string): Promise<(JobCardRow & { id: string })[]> {
    return (await this.rowsOf(ctx, [id])).get(id) ?? [];
  }

  /** The orders on a card, in its row order (Job Card not found: 404) */
  private async orderIdsOf(ctx: Ctx, cardId: string): Promise<string[]> {
    const [card] = await ctx.tx.select({ id: jobCards.id }).from(jobCards).where(eq(jobCards.id, cardId)).limit(1);
    if (!card) throw new DomainError('Job Card not found', 404);
    const rows = await ctx.tx.select({ orderId: jobCardRows.orderId }).from(jobCardRows).where(eq(jobCardRows.cardId, cardId)).orderBy(jobCardRows.lineNo);
    return [...new Set(rows.map((r) => r.orderId))];
  }

  /**
   * The Job Cards: searched, and filtered as the current app's Job Card Scheduling report (the days they were made on,
   * status: open / complete / cancelled, the report's pending, completed and deleted too), by paper, plant or Job Sheet
   */
  async list(ctx: Ctx, query: JobCardListQuery, scope: DataScope = 'all', paging: Paging = parsePaging(query)) {
    const { common, sheetNumber } = this.listConditions(query, scope);
    const where = and(common, oneOf(documents.status, statusesOf(query.status, JOB_CARD_STATUS_ALIASES)));
    const rows = await ctx.tx.select({
      id: jobCards.id, number: documents.number, status: documents.status, sheetId: jobCards.sheetId, sheetNumber: sql<string>`${sheetNumber}`, paperName: jobCards.paperName,
      sheetQuantity: jobCards.sheetQuantity, paperSheets: jobCards.paperSheets, createdAt: jobCards.createdAt,
      orderNumbers: sql<string[]>`array(select r.order_number from job_card_rows r where r.card_id = ${qualified(jobCards.id)} order by r.line_no)`,
      clientNames: sql<string[]>`array(select r.client_name from job_card_rows r where r.card_id = ${qualified(jobCards.id)} order by r.line_no)`,
      createdOn: localDayOf(jobCards.createdAt, jobCards.companyId), plantId: jobCards.plantId,
      // The Job Card report's columns: its SOBs (as the card keeps them), their reference ids, its orders' categories and GSMs
      sobNumbers: sql<string[]>`array(select distinct r.sob_number from job_card_rows r where r.card_id = ${qualified(jobCards.id)} order by 1)`,
      referenceIds: sql<string[]>`array(select distinct b.reference_id from job_card_rows r join sales_order_bookings b on b.id = r.sob_id where r.card_id = ${qualified(jobCards.id)} and b.reference_id is not null order by 1)`,
      categoryNames: sql<string[]>`array(select distinct c.name from job_card_rows r join orders_received o on o.id = r.order_id join categories c on c.id = o.category_id where r.card_id = ${qualified(jobCards.id)} order by 1)`,
      gsms: sql<number[]>`array(select distinct o.gsm from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${qualified(jobCards.id)} order by 1)`,
    }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(where).orderBy(desc(documents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(where);
    return paged(rows.map(({ orderNumbers, clientNames, ...x }) => ({ ...x, orders: [...new Set(orderNumbers)], clients: [...new Set(clientNames)] })), total, paging);
  }

  /** The list's counts per status (GET /admin/job-cards/counts): the same query but its status */
  async counts(ctx: Ctx, query: JobCardListQuery, scope: DataScope = 'all'): Promise<TabCounts> {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(this.listConditions(query, scope).common).groupBy(documents.status);
    return statusCountsOf(rows, JOB_CARD_TABS);
  }

  /** The list's conditions but its status */
  private listConditions(query: JobCardListQuery, scope: DataScope) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const sheetNumber = sql`(select number from documents sd where sd.id = ${qualified(jobCards.sheetId)})`;
    const categoryIds = idsOf(query.categoryId, 'category');
    const paperTypeIds = idsOf(query.paperTypeId, 'paper type');
    const common = and(
      inScope(scope, jobCards.companyId, jobCards.plantId),
      oneOf(jobCards.paperItemId, idsOf(query.paperItemId, 'paper')),
      oneOf(jobCards.plantId, idsOf(query.plantId, 'plant')),
      oneOf(jobCards.sheetId, idsOf(query.jobSheetId, 'Job Sheet')),
      categoryIds.length ? sql`exists (select 1 from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${qualified(jobCards.id)} and o.category_id in ${categoryIds})` : undefined,
      paperTypeIds.length ? sql`exists (select 1 from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${qualified(jobCards.id)} and o.paper_type_id in ${paperTypeIds})` : undefined,
      onLocalDays(jobCards.createdAt, jobCards.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, likeText(q)), sql`${sheetNumber} ilike ${likeText(q)}`, ilike(jobCards.paperName, likeText(q)), sql`exists (select 1 from job_card_rows r where r.card_id = ${qualified(jobCards.id)} and (r.artwork_number ilike ${likeText(q)} or r.sob_number ilike ${likeText(q)}
        or r.order_number ilike ${likeText(q)} or r.client_name ilike ${likeText(q)} or r.product_name ilike ${likeText(q)}
        or exists (select 1 from orders_received o where o.id = r.order_id and o.po_no ilike ${likeText(q)})
        or exists (select 1 from job_card_row_batches b where b.row_id = r.id and b.name ilike ${likeText(q)})
        or exists (select 1 from orders_received o left join categories cat on cat.id = o.category_id left join paper_types pt on pt.id = o.paper_type_id
          where o.id = r.order_id and (cat.name ilike ${likeText(q)} or pt.name ilike ${likeText(q)}))))`) : undefined,
    );
    return { common, sheetNumber };
  }
}

