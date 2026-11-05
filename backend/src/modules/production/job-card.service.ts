import { randomUUID } from 'node:crypto';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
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
import { documents, items, jobCardIncreases, jobCardRowBatches, jobCardRows, jobCards, jobCardStockChecks, jobSheets, ordersReceived, paperTypes } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { roundTo } from '../../common/numbers';
import { MrJobCancelled, MrJobCheck, MrJobSummary } from '../stock/mr-job-hooks';
import { MrService } from '../stock/mr.service';
import { ReservationService } from '../stock/reservation.service';
import { idOf, optionalText } from '../../common/fields';
import { ItemsService } from '../masters/items.service';
import { MachinesService } from '../masters/machines.service';
import { materialsFor } from '../masters/domain/material-norms';
import { UNITS } from '../masters/domain/units';
import { MaterialRulesService } from '../masters/material-rules.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import type { SobChanged } from '../sales/order-flow-hooks';
import { OrdersService } from '../sales/orders.service';
import { SobService } from '../sales/sob.service';
import { askedOf, checkPaperLimit, coloursOf, fitsNote, grownRowOf, increaseOf, inkLinesOf, paperSheetsOf, positionsOf, positiveWhole, ProcessColour, wholeOrZero } from './domain/production-rules';
import { INK_SIDES, InkPlate, InkSide, platesAgainstCard } from './domain/ink-rules';
import { InkCalculatorService } from './ink-calculator.service';
import { JobCardHooks } from './job-card-hooks';
import { JobSheetService } from './job-sheet.service';
import { ManufacturingSettingsService } from './manufacturing-settings.service';
import { DISPATCH, DISPATCH_GONE, DISPATCHED_AS, JC, PROCESS_INKS } from './production-types';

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

/** Changed only while no MR of the card is open (the MR asks the paper they give) */
const MATERIAL_FIELDS = ['paperItemId', 'wastage', 'paperCut', 'jobSize', 'machineId', 'machineName'] as const;

/**
 * The Job Card list's filters (the current app's Job Card Scheduling report's): its orders' category and paper type too
 * (the Job Card screen's Category filter)
 */
export type JobCardListQuery = ListFilterQuery & { paperItemId?: string; plantId?: string; jobSheetId?: string; categoryId?: string; paperTypeId?: string };
/**
 * A Job Card's statuses on the way to complete (M1): open, released, in production, produced; the Job Card Scheduling
 * report's pending (not complete) is every one of them
 */
export const JOB_CARD_RUNNING = ['open', 'released', 'in_production', 'produced'] as const;
/** Before its first production entry: its plan may still change with its order (E1) */
const BEFORE_PRODUCTION = ['open', 'released'];
const JOB_CARD_STATUS_ALIASES = { ...STATUS_ALIASES, pending: [...JOB_CARD_RUNNING] };
/** The Job Card list's tabs for its counts: its statuses (the Job Card Scheduling report's pending / completed / deleted) */
export const JOB_CARD_TABS = ['open', 'released', 'in_production', 'produced', 'complete', 'cancelled'] as const;
const words = (status: string) => status.replace(/_/g, ' ');

/**
 * Job Cards (doc type JC, JC-{YYYY}-{####}; a number may be typed for an import): made from a complete Job Sheet
 * whose artworks are all approved, one open card per sheet, keeping the figures of that moment (sheet quantity,
 * wastage, paper cut, paper and its sheets, rows, the SOBs' process). Open → complete; cancelled (with a reason) and
 * revoked back to open; complete and cancel wait until no MR made from it is open. Its MR is made from it (paper and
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
    private readonly materialRules: MaterialRulesService,
    private readonly sheets: JobSheetService,
    private readonly sobs: SobService,
    private readonly orders: OrdersService,
    private readonly mrs: MrService,
    private readonly reservations: ReservationService,
    private readonly manufacturing: ManufacturingSettingsService,
    private readonly ink: InkCalculatorService,
    private readonly hooks: JobCardHooks,
  ) {}

  /** A Job Card from a complete Job Sheet (all its artworks approved, no other open or complete card on it) */
  async generate(ctx: Ctx, input: { jobSheetId?: string; number?: string | null; notes?: string | null }) {
    const sheet = await this.sheets.locked(ctx, idOf(input.jobSheetId, 'Job Sheet'));
    if (sheet.status !== 'complete') throw new DomainError(`${sheet.number} is ${sheet.status}: a Job Card is made from a complete Job Sheet`, 409);
    await this.sheets.assertArtworksApproved(ctx, sheet, `No Job Card from ${sheet.number}`);
    const live = (await this.docs.flow(ctx, sheet.id)).filter((f) => f.depth === 1 && f.docType === JC && f.status !== 'cancelled');
    if (live.length) throw new DomainError(`${sheet.number} already has Job Card ${live[0].label} (${live[0].status})`, 409);
    const sobIds = [...new Set(sheet.rows.map((r) => r.sobId))];
    const sobs = [];
    for (const sobId of sobIds) sobs.push(await this.sobs.get(ctx, sobId));
    // The figures of this moment (point in time): later changes of the sheet, SOB or order don't change the card
    const rows: JobCardRow[] = sheet.rows.map((r) => ({
      artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber,
      clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
      batches: r.batches.map((b) => ({ batchId: b.batchId, name: b.name, orderQuantity: b.orderQuantity, ups: b.ups, productionQty: b.productionQty })),
    }));
    const process: JobCardProcess = {
      sobs: sobs.map((s) => ({
        sobId: s.id, sobNumber: s.number as string, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
        finishing: {
          dieCut: s.dieCut, emboss: s.emboss, dieCutEmboss: s.dieCutEmboss, cutting: s.cutting, folding: s.folding, bindingId: s.bindingId, pestingId: s.pestingId,
          backToBackPesting: s.backToBackPesting, windowPesting: s.windowPesting, comment: s.comment,
        },
      })),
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
      // Its flow, fixed now (E9): manufacturing when its plant follows it today, else today's classic flow
      flow: (await this.manufacturing.onToday(ctx, sheet.plantId)) ? 'manufacturing' : 'classic',
    });
    await this.insertRows(ctx, id, rows);
    return this.get(ctx, id);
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

  /**
   * An SOB's process edited (owner decision 2026-10-30): every open card made from it takes the new process of that
   * SOB (its copy, and the colours its MR asks); refused while an MR of the card is open, as its paper and inks were
   * worked out from the process (cancel or close the MR first). Each card records the change
   */
  async followSob(ctx: Ctx, e: SobChanged) {
    const onCards = (await this.docs.flow(ctx, e.sobId)).filter((f) => f.docType === JC && f.depth === 1);
    // Released (M1): its operations were made from the process, which stays as it was (unrelease it to change it)
    const frozen = onCards.find((f) => ['released', 'in_production', 'produced'].includes(f.status));
    if (frozen) throw new DomainError(`${e.sobNumber} can't be edited: Job Card ${frozen.label} is ${words(frozen.status)} on its process (unrelease it first, before production starts)`, 409);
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
      const sobs = card.process.sobs.map((x) => (x.sobId !== e.sobId ? x : {
        sobId: s.id, sobNumber: s.number as string, processSide: s.processSide, boxStyle: s.boxStyle, sizeInMm: s.sizeInMm, front: s.front, back: s.back,
        finishing: {
          dieCut: s.dieCut, emboss: s.emboss, dieCutEmboss: s.dieCutEmboss, cutting: s.cutting, folding: s.folding, bindingId: s.bindingId, pestingId: s.pestingId,
          backToBackPesting: s.backToBackPesting, windowPesting: s.windowPesting, comment: s.comment,
        },
      }));
      const process: JobCardProcess = { sobs, colours: coloursOf(sobs.flatMap((x) => [x.front, x.back])) };
      await ctx.tx.update(jobCards).set({ process, updatedAt: new Date() }).where(eq(jobCards.id, c.id));
      await this.audit.record(ctx, { docType: JC, docId: c.id, action: 'update', changes: [{ field: 'process', from: card.process, to: process }], reason: `${e.sobNumber} edited (${e.fields.join(', ')})` });
    }
  }

  /** Edited while open; its paper, wastage, cut, size and machine only while no MR of it is open (its notes always) */
  async update(ctx: Ctx, id: string, input: JobCardInput) {
    const card = await this.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: it can't be edited${card.status === 'released' ? ' (unrelease it first)' : ''}`, 409);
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
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Complete: only while no MR made from it is still open */
  async complete(ctx: Ctx, id: string) {
    const card = await this.locked(ctx, id);
    // A manufacturing card (M1) closes once produced; a classic card from open, as today
    if (card.flow === 'manufacturing' && card.status !== 'produced') {
      throw new DomainError(`${card.number} is ${words(card.status)}: a manufacturing Job Card is completed once it is produced (released, its production entered)`, 409);
    }
    await this.docs.transition(ctx, { id, action: 'complete' });
    await ctx.tx.update(jobCards).set({ completedAt: new Date(), updatedAt: new Date() }).where(eq(jobCards.id, id));
    return this.get(ctx, id);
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
    if (BEFORE_PRODUCTION.includes(card.status)) await this.assertNotDispatched(ctx, card.number, orderIds);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(jobCards).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(jobCards.id, id));
    await this.hooks.cancelled(ctx, { cardId: id, reason: reason.trim() });
    return this.get(ctx, id);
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
    await ctx.tx.update(jobCards).set({ cancelReason: null, updatedAt: new Date() }).where(eq(jobCards.id, id));
    return this.get(ctx, id);
  }

  /** Supplementary MRs that ask an order increase's paper: inside the card's paper limit (they grew it) */
  private async increaseMrs(ctx: Ctx, cardId: string) {
    const rows = await ctx.tx.select({ mrId: jobCardIncreases.mrId }).from(jobCardIncreases).where(and(eq(jobCardIncreases.cardId, cardId), isNull(jobCardIncreases.undoneAt)));
    return new Set(rows.map((r) => r.mrId).filter((x): x is string => !!x));
  }

  /** Paper sheets of these lines: lines of paper items kept in Sheets */
  private async paperSheetsAsked(ctx: Ctx, lines: { itemId: string; sheets: number }[]) {
    if (!lines.length) return 0;
    const paper = await ctx.tx.select({ id: items.id }).from(items)
      .where(and(inArray(items.id, [...new Set(lines.map((l) => l.itemId))]), eq(items.itemType, 'paper'), eq(items.stockUom, 'Sheets')));
    const ids = new Set(paper.map((p) => p.id));
    return roundTo(lines.filter((l) => ids.has(l.itemId)).reduce((t, l) => t + l.sheets, 0), 3);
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
    // The main MR before release (its ready check asks it approved and reserved); a supplementary one while the job runs
    const allowed = e.mrType === 'job' ? ['open'] : ['open', 'released', 'in_production'];
    if (!allowed.includes(card.status)) {
      throw new DomainError(`${card.number} is ${words(card.status)}: ${e.mrType === 'job' || card.flow === 'classic' ? 'an MR is raised only on an open Job Card' : 'a supplementary MR is raised only before the Job Card is produced'}`, 409);
    }
    if (e.plantId !== card.plantId) throw new DomainError(`${card.number} is made at another plant: its MR is for that plant`, 422);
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
   * (its sheets and wastage × each plate's inked m² × the paper's g/m²); a printed side with no PDF read asks 1 Kg a colour
   */
  private async inkPlan(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>) {
    const read = await this.readInk(ctx, card, card.sheetQuantity + card.wastage);
    if (!read) return this.fixedInkPlan(ctx, card, card.process.colours);
    const { sheet, plan } = read;
    const printed = (side: InkSide) => coloursOf(card.process.sobs.map((s) => ({ colors: s[side].colors ?? { c: false, m: false, y: false, k: false }, pantoneInkIds: s[side].pantoneInkIds ?? [] })));
    const lines: { itemId: string; quantity: number; for: string[]; specification?: string }[] = [...plan.lines];
    const skipped = [...plan.skipped];
    for (const side of INK_SIDES) {
      const colours = printed(side);
      const reading = await this.ink.reading(ctx, sheet[side]);
      if (reading) { skipped.push(...platesAgainstCard(side, reading.plates as InkPlate[], colours)); continue; }
      if (!colours.c && !colours.m && !colours.y && !colours.k && !colours.pantoneInkIds.length) continue;
      const fixed = await this.fixedInkPlan(ctx, card, colours);
      skipped.push(`The ${side} has no PDF read: its inks are asked at 1 Kg a colour`, ...fixed.skipped);
      for (const l of fixed.lines) {
        const same = lines.find((x) => x.itemId === l.itemId);
        if (same) { same.quantity = Math.round((same.quantity + l.quantity) * 1000) / 1000; same.for.push(...l.for); } else lines.push(l);
      }
    }
    return { lines, skipped };
  }

  /** What these sheets ask of the inks of the sheet's PDFs; null when no PDF was read */
  private async readInk(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, sheets: number, more = false) {
    const [sheet] = await ctx.tx.select({ front: jobSheets.frontInkReadingId, back: jobSheets.backInkReadingId }).from(jobSheets).where(eq(jobSheets.id, card.sheetId)).limit(1);
    if (!sheet?.front && !sheet?.back) return null;
    const paper = await this.items.get(ctx, card.paperItemId);
    const plan = await this.ink.plan(ctx, {
      plantId: card.plantId, sheets, paperQuality: (paper.attributes as { quality?: string }).quality, readings: { front: sheet.front, back: sheet.back },
      namedPantones: card.process.colours.pantoneInkIds, noPressMinimum: more,
    });
    return { sheet, plan };
  }

  /** The fixed ink lines: 1 Kg a colour, and the colours skipped because no ink is set for them */
  private async fixedInkPlan(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>, colours: Parameters<typeof inkLinesOf>[0]) {
    const processInks = (await this.settings.get<Partial<Record<ProcessColour, string | null>>>(ctx, PROCESS_INKS, { plantId: card.plantId })).value;
    const plan = inkLinesOf(colours, processInks);
    const lines = [];
    for (const l of plan.lines) {
      const [item] = await ctx.tx.select({ id: items.id, itemType: items.itemType, name: items.name, status: items.status }).from(items).where(eq(items.id, l.itemId)).limit(1);
      if (!item || item.itemType !== 'ink') plan.skipped.push(`${l.for.join(', ')}: the item set for it is not an ink`);
      else if (item.status !== 1) plan.skipped.push(`${l.for.join(', ')}: ${item.name} is inactive`);
      else lines.push(l);
    }
    return { lines: lines as { itemId: string; quantity: number; for: string[]; specification?: string }[], skipped: plan.skipped };
  }

  /**
   * The lines its material rules give (decision 18): film, foil, varnish, glue, plates … for what its job asks, per
   * printing sheet (its sheets and wastage), m² of printing sheet (the paper's size ÷ its cut), piece (its rows' pieces)
   * or plate; each rounded up to its unit; a rule whose material is inactive or that can't be worked out is said
   */
  private async rulePlan(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>) {
    const rules = await this.materialRules.active(ctx);
    if (!rules.length) return { lines: [] as { itemId: string; quantity: number; uom: string; for: string[] }[], skipped: [] as string[] };
    const paper = await this.items.get(ctx, card.paperItemId);
    const a = paper.attributes as { widthIn?: number; lengthIn?: number };
    const sheetAreaSqm = a.widthIn && a.lengthIn ? (a.widthIn * 0.0254 * a.lengthIn * 0.0254) / card.paperCut : null;
    const piecesBySob = new Map<string, number>();
    for (const r of card.rows) piecesBySob.set(r.sobId, (piecesBySob.get(r.sobId) ?? 0) + r.productionQty);
    const plan = materialsFor({ printingSheets: card.sheetQuantity + card.wastage, sheetAreaSqm, process: { paperCut: card.paperCut, sobs: card.process.sobs }, piecesBySob }, rules);
    const lines = [];
    for (const l of plan.lines) {
      const item = await this.items.get(ctx, l.itemId);
      if (item.status !== 1) { plan.skipped.push(`${l.for}: ${item.name} is inactive`); continue; }
      const step = 10 ** (UNITS[l.uom]?.decimals ?? 3);
      lines.push({ itemId: l.itemId, quantity: Math.ceil(l.quantity * step - 1e-9) / step, uom: l.uom, for: [l.for] });
    }
    return { lines, skipped: plan.skipped };
  }

  /** The paper types of the card's orders, in the card's row order (the current app's Job Card keeps one) */
  private async paperTypesOf(ctx: Ctx, card: Awaited<ReturnType<JobCardService['get']>>) {
    const orderIds = [...new Set(card.rows.map((r) => r.orderId))];
    if (!orderIds.length) return [];
    const rows = await ctx.tx.select({ orderId: ordersReceived.id, name: paperTypes.name }).from(ordersReceived)
      .innerJoin(paperTypes, eq(paperTypes.id, ordersReceived.paperTypeId)).where(inArray(ordersReceived.id, orderIds));
    return [...new Set(orderIds.map((o) => rows.find((r) => r.orderId === o)?.name).filter((x): x is string => !!x))];
  }

  /**
   * The card's MR (job, draft): its paper (the card's paper sheets, in Sheets) and its inks (inkPlan: from the sheet's
   * PDFs, else 1 Kg per process colour and per Pantone ink). Only from an open card, one per card (supplementary MRs aside). Its remarks, unless typed,
   * are the current app's (materialRequisition.service createSimpleFromJobCard): "Auto-generated from Job Card
   * (Paper: <the paper type>, Colors: <its ink lines>)"
   */
  async raiseMr(ctx: Ctx, actor: Principal | undefined, id: string, input: { requiredBy?: string | null; remarks?: string | null; departmentId?: string | null; urgency?: string | null } = {}) {
    const card = await this.locked(ctx, id);
    if (card.status !== 'open') throw new DomainError(`${card.number} is ${words(card.status)}: an MR is raised only on an open Job Card`, 409);
    const { lines, skipped } = await this.inkPlan(ctx, card);
    const rules = await this.rulePlan(ctx, card);
    const paper = (await this.paperTypesOf(ctx, card)).join(', ') || 'N/A';
    const mr = await this.mrs.create(ctx, {
      mrType: 'job', plantId: card.plantId, jobDocId: card.id, requiredBy: input.requiredBy ?? null, departmentId: input.departmentId ?? null, urgency: input.urgency ?? null,
      remarks: optionalText(input.remarks, 'Remarks', 500) ?? `Auto-generated from Job Card (Paper: ${paper}, Colors: ${lines.length})`,
      lines: [
        { itemId: card.paperItemId, quantity: card.paperSheets, uom: 'Sheets' }, ...lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification })),
        // The material rules' lines (decision 18), each with what it is for
        ...rules.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: l.uom, specification: l.for.join('; ').slice(0, 500) })),
      ],
    }, actor);
    return { mr, skipped: [...skipped, ...rules.skipped] };
  }

  /** The ink the sheet's PDFs ask for the card's sheets and wastage, as the Job Sheet shows it; null when no PDF was read */
  async inkOf(ctx: Ctx, id: string) {
    const card = await this.get(ctx, id);
    const read = await this.readInk(ctx, card, card.sheetQuantity + card.wastage);
    return read ? { ...read.plan, skipped: (await this.inkPlan(ctx, card)).skipped } : null;
  }

  /**
   * The material the card needs, live (never a stored status): per material (its paper; its inks as its MR asks
   * them) what it needs, what its MRs ask and were issued, the plant's usable stock, what is reserved for this card's
   * MRs and for others, what is free, and what is short (needed − issued − reserved for it − free)
   */
  async materials(ctx: Ctx, id: string) {
    const card = await this.get(ctx, id);
    const { lines, skipped } = await this.inkPlan(ctx, card);
    const rules = await this.rulePlan(ctx, card);
    const mrs = (await this.mrs.ofJob(ctx, id)).filter((m) => m.status !== 'cancelled');
    const needs = [
      { itemId: card.paperItemId, needed: card.paperSheets, for: ['Paper'] }, ...lines.map((l) => ({ itemId: l.itemId, needed: l.quantity, for: l.for, specification: l.specification })),
    ];
    for (const l of rules.lines) needs.push({ itemId: l.itemId, needed: roundTo(await this.items.toStockUnits(ctx, l.itemId, l.quantity, l.uom), 3), for: l.for });
    const out = [];
    for (const n of needs) {
      const item = await this.items.get(ctx, n.itemId);
      const a = await this.reservations.allocation(ctx, n.itemId, card.plantId);
      const mine = mrs.flatMap((m) => m.lines.filter((l) => l.itemId === n.itemId).map((l) => ({ l, closed: ['closed', 'fulfilled'].includes(m.status) })));
      const requested = roundTo(mine.reduce((t, x) => t + askedOf(x.l, x.closed), 0), 3);
      const issued = roundTo(mine.reduce((t, x) => t + x.l.issuedQty, 0), 3);
      const reserved = roundTo(mine.reduce((t, x) => t + (a.reserved.get(x.l.id) ?? 0), 0), 3);
      out.push({
        itemId: item.id, itemCode: item.code, itemName: item.name, uom: item.stockUom, for: n.for.join(', '), specification: 'specification' in n ? n.specification : undefined, needed: n.needed, requested, issued,
        onHand: roundTo(a.onHand, 3), reserved, reservedForOthers: roundTo(Math.max(0, a.onHand - a.free - reserved), 3), free: roundTo(a.free, 3),
        short: roundTo(Math.max(0, n.needed - issued - reserved - a.free), 3),
      });
    }
    return { jobCardId: card.id, number: card.number, status: card.status, paperSheets: card.paperSheets, materials: out, skipped: [...skipped, ...rules.skipped] };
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
    // Before its production starts (E1): open or released (a released card's operations grow with it)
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
    await this.audit.record(ctx, {
      docType: JC, docId: id, action: 'update',
      // A card that already prints the extra copies keeps its sheets: only what changed
      changes: [{ field: 'sheetQuantity', from: card.sheetQuantity, to: inc.sheetQuantity }, { field: 'paperSheets', from: card.paperSheets, to: inc.paperSheets }, { field: `${row.orderNumber} production`, from: row.productionQty, to: grown.productionQty }]
        .filter((c) => c.from !== c.to),
      reason: `Order increase: ${order.number} ${row.orderQuantity} → ${order.quantity}`,
    });
    if (card.status === 'released') await this.hooks.resized(ctx, { cardId: id, extraSheets: inc.extraSheets, extraPaper: inc.extraPaper });
    const main = (await this.mrs.ofJob(ctx, id)).find((m) => m.mrType === 'job' && m.status !== 'cancelled');
    const extraInk = inc.extraSheets > 0 ? (await this.readInk(ctx, card, inc.extraSheets, true))?.plan.lines ?? [] : [];
    let mr = null;
    if (main && main.status !== 'draft' && inc.extraPaper > 0) {
      // For the main MR's department, at normal urgency (the current app's order increase MR)
      const { departmentId } = await this.mrs.get(ctx, main.id);
      mr = await this.mrs.create(ctx, {
        mrType: 'supplementary', purposeCategory: 'order_increase', plantId: card.plantId, jobDocId: id, purpose: `Order increase: ${order.number} ${row.orderQuantity} → ${order.quantity} (${card.number}, main MR ${main.number})`,
        departmentId, urgency: 'normal',
        lines: [{ itemId: card.paperItemId, quantity: inc.extraPaper, uom: 'Sheets' }, ...extraInk.map((l) => ({ itemId: l.itemId, quantity: l.quantity, uom: 'Kg', specification: l.specification }))],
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
          // The current app's words (orderIncrease.service statusForSob)
          : !main ? `${card.number} has no MR yet: raise its MR from the Job Card; it will ask for the Job Card's quantity.`
            : `${main.number} is still a draft: edit its paper line (up to ${inc.paperSheets} sheets)${extraInk.length ? ' and its ink lines' : ''}`,
    };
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

  /** An MR of the card was cancelled (inventory's hook): an order increase's MR takes the increase back, newest first */
  /** Back one stage at a time: a job on the floor keeps the main MR its release checked (inventory's hook) */
  async mrChanging(ctx: Ctx, e: { mrNumber: string; mrType: string; jobDocId: string; action: string }) {
    if (e.mrType !== 'job') return;
    const held = await this.locked(ctx, e.jobDocId);
    if (['released', 'in_production', 'produced'].includes(held.status)) throw new DomainError(`${e.mrNumber} can't be ${e.action}: ${held.number} is ${words(held.status)} on it (unrelease it first)`, 409);
  }

  /**
   * Material goes to a released job (spec D4; SAP: no goods issue before release); a classic card as today. The card is
   * locked, so an issue and an unrelease are taken one at a time (inventory's hook)
   */
  async mrIssuing(ctx: Ctx, e: { mrNumber: string; jobDocId: string }) {
    const held = await this.locked(ctx, e.jobDocId);
    if (held.flow !== 'manufacturing') return;
    if (!['released', 'in_production'].includes(held.status)) throw new DomainError(`${e.mrNumber} can't be issued: ${held.number} is ${words(held.status)}, material goes to a released job`, 409);
    await this.hooks.issuing(ctx, { cardId: held.id, cardNumber: held.number as string, mrNumber: e.mrNumber });
  }

  async mrCancelled(ctx: Ctx, e: MrJobCancelled) {
    await this.mrChanging(ctx, { ...e, action: 'cancelled' });
    const [inc] = await ctx.tx.select().from(jobCardIncreases).where(and(eq(jobCardIncreases.mrId, e.mrId), isNull(jobCardIncreases.undoneAt))).limit(1);
    if (!inc) return;
    const card = await this.locked(ctx, inc.cardId);
    const [latest] = await ctx.tx.select({ id: jobCardIncreases.id, mrId: jobCardIncreases.mrId }).from(jobCardIncreases)
      .where(and(eq(jobCardIncreases.cardId, inc.cardId), isNull(jobCardIncreases.undoneAt))).orderBy(desc(jobCardIncreases.createdAt), desc(jobCardIncreases.id)).limit(1);
    if (latest.id !== inc.id) throw new DomainError(`${e.mrNumber} can't be cancelled before the later increase of ${card.number} is undone`, 409);
    if (!BEFORE_PRODUCTION.includes(card.status)) return;
    await ctx.tx.update(jobCards).set({ sheetQuantity: inc.before.sheetQuantity, paperSheets: inc.before.paperSheets, updatedAt: new Date() }).where(eq(jobCards.id, card.id));
    await this.saveRowFigures(ctx, card.id, inc.before.rows);
    await ctx.tx.update(jobCardIncreases).set({ undoneAt: new Date(), undoReason: e.reason }).where(eq(jobCardIncreases.id, inc.id));
    if (card.status === 'released') await this.hooks.resized(ctx, { cardId: card.id, extraSheets: inc.before.sheetQuantity - card.sheetQuantity, extraPaper: inc.before.paperSheets - card.paperSheets });
    await this.audit.record(ctx, {
      docType: JC, docId: card.id, action: 'update',
      changes: [{ field: 'sheetQuantity', from: card.sheetQuantity, to: inc.before.sheetQuantity }, { field: 'paperSheets', from: card.paperSheets, to: inc.before.paperSheets }],
      reason: `Order increase undone: ${e.mrNumber} cancelled (${e.reason})`,
    });
  }

  /**
   * What the Job Cards (open or complete; not cancelled) produce for these orders, from each card's rows as made (and
   * grown by an order increase): per order, and per batch for an order in batches. Read by dispatch (nothing goes
   * beyond what was produced). Found through the SOB → Job Card links (indexed)
   */
  /**
   * What these orders' Job Cards produce, for dispatch: a classic card its planned pieces, as today; a manufacturing card
   * nothing until it is produced (a released job has made nothing yet: nothing goes out on paper)
   */
  async productionOf(ctx: Ctx, orderIds: string[]) {
    const out = new Map<string, { total: number; batches: Map<string, number>; cards: string[] }>();
    if (!orderIds.length) return out;
    const res = await ctx.tx.execute<{ id: string; number: string }>(sql`
      select distinct jc.id, d.number, d.created_at
      from sales_order_bookings s
      join document_links l on l.from_id = s.id and l.relation = 'produced_as'
      join job_cards jc on jc.id = l.to_id
      join documents d on d.id = jc.id
      where s.order_id in ${orderIds} and d.status <> 'cancelled' and (jc.flow <> 'manufacturing' or d.status in ('produced', 'complete'))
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

  /** The orders that moved after the card was made for them (each row keeps the order's quantity it was made for) */
  async orderChanges(ctx: Ctx, id: string) {
    const out: { number: string; madeFor: number; now: number }[] = [];
    for (const r of (await this.get(ctx, id)).rows) {
      const order = await this.orders.get(ctx, r.orderId);
      if (order.quantity !== r.orderQuantity) out.push({ number: order.number as string, madeFor: r.orderQuantity, now: order.quantity });
    }
    return out;
  }

  /**
   * The day each card is due: the earliest of its orders' delivery dates. An order's delivery date is its date plus its ETC
   * days (Estimated Time of Completion, 15 by default), worked out and never stored, so it follows both
   */
  async deliveryOf(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const res = await ctx.tx.execute<{ card_id: string; day: string }>(sql`
      select r.card_id, to_char(min(o.order_date + o.etc_days), 'YYYY-MM-DD') as day
      from job_card_rows r join orders_received o on o.id = r.order_id
      where r.card_id in ${ids} group by r.card_id`);
    return new Map(res.rows.map((r) => [r.card_id, r.day]));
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
    return { ...rest, rows, number: doc.label, status: doc.status, sheetNumber: sheet.label, increases, stockCheck: await this.latestStockCheck(ctx, id) };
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
   * A stock check of an open card (the current app's Verify Stock and auto verify): auto works the result out from
   * the material now (a line short: stock_shortfall, else stock_available); by hand the user says it (stock_available
   * or stock_shortfall, as the current app). Kept with the material figures of that moment, by whom and when
   * (point-in-time, owner rule), beside the live material (materials); the latest is the card's stock status.
   */
  async checkStock(ctx: Ctx, id: string, input: { method?: unknown; result?: unknown; remarks?: unknown }) {
    const card = await this.locked(ctx, id);
    if (!BEFORE_PRODUCTION.includes(card.status)) throw new DomainError(`${card.number} is ${words(card.status)}: its stock is checked before its production starts`, 409);
    const method = input.method === 'manual' ? 'manual' : 'auto';
    const figures = await this.materials(ctx, id);
    const short = figures.materials.some((m) => m.short > 0);
    let result: string;
    if (method === 'auto') result = short ? 'stock_shortfall' : 'stock_available';
    else if (input.result === 'stock_available' || input.result === 'stock_shortfall') result = input.result;
    else throw new DomainError('Invalid stock status. Must be stock_available or stock_shortfall', 422);
    const remarks = optionalText(input.remarks, 'Stock remarks', 1000);
    const [made] = await ctx.tx.insert(jobCardStockChecks).values({
      tenantId: ctx.tenantId, cardId: id, result, method, remarks, figures: { materials: figures.materials, skipped: figures.skipped }, checkedBy: ctx.userId,
    }).returning({ id: jobCardStockChecks.id });
    const before = await this.latestStockCheck(ctx, id, made.id);
    await this.audit.record(ctx, { docType: JC, docId: id, action: 'update', changes: [{ field: 'stockCheck', from: before?.result ?? null, to: result }], reason: remarks ?? undefined });
    return this.latestStockCheck(ctx, id);
  }

  /** The card's latest stock check (null: never checked); `except`: the one just made, to read the one before it */
  async latestStockCheck(ctx: Ctx, id: string, except?: string) {
    const rows = await ctx.tx.select().from(jobCardStockChecks).where(eq(jobCardStockChecks.cardId, id)).orderBy(desc(jobCardStockChecks.checkedAt), desc(jobCardStockChecks.id)).limit(2);
    const row = rows.find((r) => r.id !== except);
    if (!row) return null;
    const { tenantId: _t, ...rest } = row;
    return rest;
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
      orderNumbers: sql<string[]>`array(select r.order_number from job_card_rows r where r.card_id = ${jobCards.id} order by r.line_no)`,
      clientNames: sql<string[]>`array(select r.client_name from job_card_rows r where r.card_id = ${jobCards.id} order by r.line_no)`,
      createdOn: localDayOf(jobCards.createdAt, jobCards.companyId), plantId: jobCards.plantId,
      // The Job Card report's columns: its SOBs (as the card keeps them), their reference ids, its orders' categories and GSMs
      sobNumbers: sql<string[]>`array(select distinct r.sob_number from job_card_rows r where r.card_id = ${jobCards.id} order by 1)`,
      referenceIds: sql<string[]>`array(select distinct b.reference_id from job_card_rows r join sales_order_bookings b on b.id = r.sob_id where r.card_id = ${jobCards.id} and b.reference_id is not null order by 1)`,
      categoryNames: sql<string[]>`array(select distinct c.name from job_card_rows r join orders_received o on o.id = r.order_id join categories c on c.id = o.category_id where r.card_id = ${jobCards.id} order by 1)`,
      gsms: sql<number[]>`array(select distinct o.gsm from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${jobCards.id} order by 1)`,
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
    const sheetNumber = sql`(select number from documents sd where sd.id = ${jobCards.sheetId})`;
    const categoryIds = idsOf(query.categoryId, 'category');
    const paperTypeIds = idsOf(query.paperTypeId, 'paper type');
    const common = and(
      inScope(scope, jobCards.companyId, jobCards.plantId),
      oneOf(jobCards.paperItemId, idsOf(query.paperItemId, 'paper')),
      oneOf(jobCards.plantId, idsOf(query.plantId, 'plant')),
      oneOf(jobCards.sheetId, idsOf(query.jobSheetId, 'Job Sheet')),
      categoryIds.length ? sql`exists (select 1 from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${jobCards.id} and o.category_id in ${categoryIds})` : undefined,
      paperTypeIds.length ? sql`exists (select 1 from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = ${jobCards.id} and o.paper_type_id in ${paperTypeIds})` : undefined,
      onLocalDays(jobCards.createdAt, jobCards.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, likeText(q)), sql`${sheetNumber} ilike ${likeText(q)}`, ilike(jobCards.paperName, likeText(q)), sql`exists (select 1 from job_card_rows r where r.card_id = ${jobCards.id} and (r.artwork_number ilike ${likeText(q)} or r.sob_number ilike ${likeText(q)}
        or r.order_number ilike ${likeText(q)} or r.client_name ilike ${likeText(q)} or r.product_name ilike ${likeText(q)}
        or exists (select 1 from orders_received o where o.id = r.order_id and o.po_no ilike ${likeText(q)})
        or exists (select 1 from job_card_row_batches b where b.row_id = r.id and b.name ilike ${likeText(q)})))`) : undefined,
    );
    return { common, sheetNumber };
  }
}

