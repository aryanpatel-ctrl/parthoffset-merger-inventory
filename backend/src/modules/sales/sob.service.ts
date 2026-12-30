import { randomUUID } from 'node:crypto';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { likeText } from '../../common/like';
import { searchTokensOf } from './domain/list-search';
import { contains, dateMatches, numberMatches } from './list-search.sql';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, isNotNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, documentNumbersOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { can, Principal } from '../../core/authz/authz';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { categories, changeLog, clients, documents, items, ordersReceived, paperTypes, products, salesOrderBookings, sobRevisions, users } from '../../db/schema';
import type { PrintSide } from '../../db/schema/sales';
import { optionalText } from '../../common/fields';
import { ProcessOptionsService } from '../masters/process-options.service';
import { optionNamesById, withoutNoFinish } from '../masters/process-option-views';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { BOARD_DIRECTIONS, emptySide, PROCESS_SIDES, PrintSideInput, printSideOf, prints, revisionLabel } from './domain/order-rules';
import { OrderFlowHooks, SOB } from './order-flow-hooks';
import { OrdersService } from './orders.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { operationsAsked } from '../masters/domain/operations';

export interface SobInput {
  sizeInMm?: string | null;
  /** Master › Process Options › Box style and Label type, by id */
  boxStyleId?: string | null;
  labelTypeId?: string | null;
  boardDirection?: string | null;
  processSide?: string | null;
  referenceId?: string | null;
  front?: PrintSideInput;
  back?: PrintSideInput;
  dieCut?: boolean;
  emboss?: boolean;
  /** The emboss types chosen (Masters › Process Options › Emboss type; owner 2026-11-21): emboss is whether any */
  embossTypeIds?: string[];
  dieCutEmboss?: boolean;
  cutting?: boolean;
  folding?: boolean;
  bindingId?: string | null;
  /** Every binding asked (a calendar's may be several); the first is its bindingId */
  bindingIds?: string[];
  pestingId?: string | null;
  backToBackPesting?: boolean;
  windowPesting?: boolean;
  /** The factory's own process types it asks (Setup › Process Types: their codes) */
  otherOperations?: string[];
  comment?: string | null;
  reason?: string;
}

/** An SOB's size in mm: numbers (decimals allowed) joined by x, spaces around the x allowed */
const SIZE_FORMAT = /^[0-9]+(\.[0-9]+)?(\s*[xX]\s*[0-9]+(\.[0-9]+)?)*$/;
const FIELDS = ['sizeInMm', 'boxStyleId', 'labelTypeId', 'boardDirection', 'processSide', 'referenceId', 'front', 'back', 'dieCut', 'emboss', 'embossTypeIds', 'dieCutEmboss', 'cutting', 'folding', 'bindingId', 'bindingIds', 'pestingId',
  'backToBackPesting', 'windowPesting', 'otherOperations', 'comment'] as const;
const FLAGS = ['dieCut', 'emboss', 'dieCutEmboss', 'cutting', 'folding', 'backToBackPesting', 'windowPesting'] as const;

/** The SOB list's tabs for its counts: its statuses */
/** A SOB asking processes off the Process Master's list, in words */
const offWords = (off: string[], number: string) => `${off.join(', ')} ${off.length > 1 ? 'are' : 'is'} off the Process Master's list: untick ${off.length > 1 ? 'them' : 'it'} on ${number}, or put ${off.length > 1 ? 'them' : 'it'} back on the list (Master › Process Master)`;

export const SOB_TABS = ['pending', 'pending_approval', 'complete', 'cancelled'] as const;
/** What a revision keeps: the process as it was approved */
const SNAPSHOT = FIELDS;

/** The SOB list's filters (the current app's Sales Order Booking report's) */
/** number: one SOB number or several (comma-separated), as the current screens look an SOB up by its SOB number; paperTypeId: its order's paper type */
export type SobListQuery = ListFilterQuery & { clientId?: string; productId?: string; categoryId?: string; paperTypeId?: string; orderId?: string; plantId?: string; number?: string };

/**
 * Sales order bookings (doc type SOB, SOB-{#} as the current app): made pending when an order is completed, one open
 * per order; the process (size, box style, each side's printing, finishing) is chosen here, the order's commercial
 * figures stay on the order (shown with it). Completed (the order flow makes the ArtWork then), back to pending or
 * cancelled only while nothing made from it is open. Edited with a Job Card open too: the open card follows the new
 * process, refused while an MR of the card is open (its paper and inks were worked out from the process; owner
 * decision 2026-10-30, as the current app's own edits reaching its own Job Card).
 */
@Injectable()
export class SobService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly orders: OrdersService,
    private readonly options: ProcessOptionsService,
    private readonly hooks: OrderFlowHooks,
    private readonly workflow: WorkflowService,
    private readonly opTypes: OperationTypesService,
  ) {}

  /**
   * The order's SOB, pending (called by the order flow when the order is completed; the order is locked). Its size
   * starts as the product's (the current app's SOB took the product master's size; edited on the SOB after), with its
   * box style and grain (owner 2026-11-17). A repeat order's SOB starts as the product's last approved SOB: its whole
   * process (sides, colours, finishes, other processes, size, style, grain), still checked and completed as any SOB
   */
  async createForOrder(ctx: Ctx, order: Awaited<ReturnType<OrdersService['get']>>) {
    const open = (await this.docs.openSuccessors(ctx, order.id)).filter((f) => f.docType === SOB);
    if (open.length) throw new DomainError(`${order.number} already has ${open[0].label}`, 409);
    const id = randomUUID();
    const [product] = await ctx.tx.select({ size: products.size, boxStyleId: products.boxStyleId, boardDirection: products.boardDirection }).from(products).where(eq(products.id, order.productId)).limit(1);
    const last = order.artworkKind === 'repeat' ? await this.lastApprovedOf(ctx, order.productId, order.id) : null;
    await this.docs.register(ctx, { id, docType: SOB, companyId: order.companyId, plantId: order.plantId, from: { id: order.id, relation: 'booked_as' }, ...(last ? { reason: `A repeat order: its process from ${last.number}` } : {}) });
    const process = last
      ? {
        sizeInMm: last.sizeInMm, boxStyleId: last.boxStyleId, boardDirection: last.boardDirection, processSide: last.processSide, front: last.front, back: last.back,
        dieCut: last.dieCut, emboss: last.emboss, embossTypeIds: last.embossTypeIds, dieCutEmboss: last.dieCutEmboss, cutting: last.cutting, folding: last.folding, bindingId: last.bindingId, bindingIds: last.bindingIds, pestingId: last.pestingId,
        backToBackPesting: last.backToBackPesting, windowPesting: last.windowPesting, otherOperations: last.otherOperations,
      }
      : { sizeInMm: product?.size?.trim().slice(0, 50) || null, boxStyleId: product?.boxStyleId ?? null, boardDirection: product?.boardDirection ?? null, front: emptySide(), back: emptySide() };
    await ctx.tx.insert(salesOrderBookings).values({ id, tenantId: ctx.tenantId, companyId: order.companyId, plantId: order.plantId, orderId: order.id, ...process, createdBy: ctx.userId });
    return this.get(ctx, id);
  }

  /**
   * The product's last approved SOB (another order's), as a repeat order takes it: the SOB of the design approved last
   * (its ArtWork approved, the locked one first; Rev3 §01 repeat order), else the last completed one
   */
  private async lastApprovedOf(ctx: Ctx, productId: string, exceptOrderId: string) {
    const approved = await ctx.tx.execute(sql`select s.id from sales_order_bookings s join orders_received o on o.id = s.order_id
      join artworks a on a.sob_id = s.id join documents d on d.id = a.id
      where o.product_id = ${productId} and s.order_id <> ${exceptOrderId} and d.status = 'approved'
      order by a.locked_at desc nulls last, a.approved_at desc nulls last limit 1`);
    if (approved.rows.length) return this.get(ctx, String((approved.rows[0] as { id: string }).id));
    const [row] = await ctx.tx.select({ id: salesOrderBookings.id }).from(salesOrderBookings)
      .innerJoin(ordersReceived, eq(ordersReceived.id, salesOrderBookings.orderId)).innerJoin(documents, eq(documents.id, salesOrderBookings.id))
      .where(and(eq(ordersReceived.productId, productId), eq(documents.status, 'complete'), ne(salesOrderBookings.orderId, exceptOrderId)))
      .orderBy(desc(salesOrderBookings.completedAt), desc(documents.createdAt)).limit(1);
    return row ? this.get(ctx, row.id) : null;
  }

  /** The SOB and its order locked, order first (as every step on an order takes them) */
  async locked(ctx: Ctx, id: string) {
    const [head] = await ctx.tx.select({ orderId: salesOrderBookings.orderId }).from(salesOrderBookings).where(eq(salesOrderBookings.id, id)).limit(1);
    if (!head) throw new DomainError('SOB not found', 404);
    const order = await this.orders.lock(ctx, head.orderId);
    await ctx.tx.execute(sql`select id from sales_order_bookings where id = ${id} for update`);
    return { order, sob: await this.get(ctx, id) };
  }

  /**
   * What is newly chosen kept to the masters (owner 2026-11-21: "all the thing from the master"; the server holds what
   * the order form offers): options offered for the order's category; foils from the Foil type master; laminations
   * combined only as one base with finishes over it (else one alone); a binding only where the category's Process form
   * asks one (a brochure's; a calendar's on a paper type that allows binding). What it already had stays
   */
  private async checkAgainstMasters(ctx: Ctx, order: { categoryId: string | null; paperTypeId: string | null }, sob: { front: PrintSide; back: PrintSide; bindingIds: string[]; pestingId: string | null; embossTypeIds: string[] },
    after: { front: PrintSide; back: PrintSide; bindingIds: string[]; pestingId: string | null; embossTypeIds: string[] }) {
    const cat = order.categoryId;
    const added = (now: string[], had: string[]) => now.filter((x) => !had.includes(x));
    for (const [key, label] of [['front', 'front'], ['back', 'back']] as const) {
      const now = after[key];
      const had = sob[key];
      await this.options.assertOffered(ctx, 'coating', added(now.coatingIds, had.coatingIds), cat, `The ${label} coatings`);
      await this.options.assertOffered(ctx, 'lamination', added(now.laminationIds, had.laminationIds), cat, `The ${label} laminations`);
      if (now.laminationIds.length > 1 && added(now.laminationIds, had.laminationIds).length) {
        const rows = await this.options.activeOfKind(ctx, 'lamination', now.laminationIds, `The ${label} laminations`).catch(() => []);
        const bases = rows.filter((r) => r.role === 'base').length;
        if (bases !== 1 || rows.some((r) => r.role !== 'base' && r.role !== 'finish')) {
          throw new DomainError(`The ${label} laminations: one lamination, or one base (Silver …) with finishes over it (Master › Process Options › Lamination: Combines as)`, 422);
        }
      }
      const newFoils = now.foilsDetails.filter((f) => !had.foilsDetails.some((h) => h.trim().toLowerCase() === f.trim().toLowerCase()));
      if (newFoils.length) {
        const foils = await this.options.byNames(ctx, 'foil_type');
        for (const f of newFoils) {
          const hit = foils.find((x) => x.name.trim().toLowerCase() === f.trim().toLowerCase());
          if (!hit) throw new DomainError(`Foil ${f} is not in Master › Process Options › Foil type: add it there first`, 422);
          if (hit.categoryIds.length && (!cat || !hit.categoryIds.includes(cat))) throw new DomainError(`Foil ${hit.name} is not offered for this order's category`, 422);
        }
      }
    }
    if (after.pestingId && after.pestingId !== sob.pestingId) await this.options.assertOffered(ctx, 'pesting', [after.pestingId], cat, 'The pesting');
    await this.options.assertOffered(ctx, 'emboss_type', added(after.embossTypeIds, sob.embossTypeIds), cat, 'The emboss');
    const newBindings = added(after.bindingIds, sob.bindingIds);
    if (newBindings.length) {
      await this.options.assertOffered(ctx, 'binding', newBindings, cat, 'The binding');
      const [c] = cat ? await ctx.tx.select({ form: categories.processForm, name: categories.name }).from(categories).where(eq(categories.id, cat)).limit(1) : [];
      const [p] = order.paperTypeId ? await ctx.tx.select({ allows: paperTypes.allowsBinding, name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, order.paperTypeId)).limit(1) : [];
      const ok = c?.form === 'brochure' || (c?.form === 'calendar' && !!p?.allows);
      if (!ok) {
        throw new DomainError(c?.form === 'calendar'
          ? `A binding is offered on a paper type that allows binding: ${p?.name ?? 'this paper'} does not (Master › Paper Type)`
          : `${c?.name ?? 'This category'} asks no binding (Master › Category: Process form)`, 422);
      }
    }
  }

  private async checkSide(ctx: Ctx, side: PrintSide, label: string) {
    await this.options.activeOfKind(ctx, 'coating', side.coatingIds, `The ${label} coatings`);
    await this.options.activeOfKind(ctx, 'lamination', side.laminationIds, `The ${label} laminations`);
    if (side.pantoneInkIds.length) {
      const inks = await ctx.tx.select({ id: items.id, name: items.name, itemType: items.itemType, status: items.status }).from(items).where(inArray(items.id, side.pantoneInkIds));
      for (const id of side.pantoneInkIds) {
        const ink = inks.find((i) => i.id === id);
        if (!ink || ink.itemType !== 'ink') throw new DomainError(`The ${label} Pantone inks: ${id} is not an ink`, 422);
        if (ink.status !== 1) throw new DomainError(`The ${label} Pantone inks: ${ink.name} is inactive`, 422);
      }
    }
  }

  /**
   * The process, edited (not on a cancelled SOB); an open Job Card made from it follows (hook). An approved SOB's change
   * (owner 2026-11-09, the ERP check: SAP's engineering change) says why, and where an approval rule covers SOBs it is
   * made by someone who may approve it, so a change never skips the approval the first version went through
   */
  async update(ctx: Ctx, id: string, input: SobInput, actor?: Principal) {
    const { order, sob } = await this.locked(ctx, id);
    if (sob.status === 'cancelled') throw new DomainError(`${sob.number} is cancelled`, 409);
    if (sob.status === 'pending_approval') throw new DomainError(`${sob.number} is waiting for approval: take it back to change it`, 409);
    const pick = <K extends keyof SobInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    // The box style and a label's type: active ones of Master › Process Options (owner 2026-11-21: were lists in the code); the one it has stays
    const boxStyleId = (pick('boxStyleId', sob.boxStyleId) as string | null) || null;
    const labelTypeId = (pick('labelTypeId', sob.labelTypeId) as string | null) || null;
    if (boxStyleId && boxStyleId !== sob.boxStyleId) await this.options.activeOfKind(ctx, 'box_style', [boxStyleId], 'The box style');
    if (labelTypeId && labelTypeId !== sob.labelTypeId) await this.options.activeOfKind(ctx, 'label_type', [labelTypeId], 'The label type');
    const boardDirection = optionalText(pick('boardDirection', sob.boardDirection), 'Board direction', 20);
    if (boardDirection && !(BOARD_DIRECTIONS as readonly string[]).includes(boardDirection)) throw new DomainError(`The board direction is one of: ${BOARD_DIRECTIONS.join(', ')}`, 422);
    const processSide = optionalText(pick('processSide', sob.processSide), 'Process side', 10);
    if (processSide && !(PROCESS_SIDES as readonly string[]).includes(processSide)) throw new DomainError(`The process side is ${PROCESS_SIDES.join(', ')}`, 422);
    const front = input.front === undefined ? sob.front : printSideOf(input.front, 'front');
    const back = input.back === undefined ? sob.back : printSideOf(input.back, 'back');
    if (input.front !== undefined) await this.checkSide(ctx, front, 'front');
    if (input.back !== undefined) await this.checkSide(ctx, back, 'back');
    // Its bindings (several where a calendar asks them): bindingIds given wins, else a bindingId given is the one; the first is bindingId
    const had = sob.bindingIds?.length ? sob.bindingIds : (sob.bindingId ? [sob.bindingId] : []);
    const bindingIds = input.bindingIds !== undefined ? [...new Set(input.bindingIds.filter(Boolean))]
      : input.bindingId !== undefined ? (input.bindingId ? [input.bindingId] : []) : had;
    const bindingId = bindingIds[0] ?? null;
    const pestingId = pick('pestingId', sob.pestingId) as string | null;
    const newBindingIds = bindingIds.filter((b) => !had.includes(b));
    if (newBindingIds.length) await this.options.activeOfKind(ctx, 'binding', newBindingIds, 'The binding');
    if (pestingId && pestingId !== sob.pestingId) await this.options.activeOfKind(ctx, 'pesting', [pestingId], 'The pesting');
    const otherOperations = input.otherOperations === undefined ? sob.otherOperations : await this.otherOperationsOf(ctx, input.otherOperations, sob.otherOperations);
    // Its emboss types: each an active one (one it had stays when made inactive since); chosen, it has an emboss
    const embossTypeIds = input.embossTypeIds === undefined ? sob.embossTypeIds : [...new Set(input.embossTypeIds)];
    const newTypes = embossTypeIds.filter((t) => !sob.embossTypeIds.includes(t));
    if (newTypes.length) await this.options.activeOfKind(ctx, 'emboss_type', newTypes, 'The emboss');
    if (input.embossTypeIds !== undefined) input = { ...input, emboss: embossTypeIds.length > 0 || (input.emboss ?? false) };
    const flags = Object.fromEntries(FLAGS.map((f) => {
      const v = pick(f, sob[f]);
      if (typeof v !== 'boolean') throw new DomainError(`${f} is true or false`, 422);
      return [f, v];
    })) as Record<(typeof FLAGS)[number], boolean>;
    const after = {
      sizeInMm: optionalText(pick('sizeInMm', sob.sizeInMm), 'Size in mm', 50), boxStyleId, labelTypeId, processSide, boardDirection, referenceId: optionalText(pick('referenceId', sob.referenceId), 'Reference', 50),
      front, back, ...flags, embossTypeIds: flags.emboss ? embossTypeIds : [], bindingId, bindingIds, pestingId, otherOperations, comment: optionalText(pick('comment', sob.comment), 'Comment', 2000),
    };
    // A size typed is numbers joined by x (the current app's rule: 10x20 or 10x20x30); a size kept as it was is not asked again
    if (after.sizeInMm && after.sizeInMm !== sob.sizeInMm && !SIZE_FORMAT.test(after.sizeInMm)) throw new DomainError('Size must be in a valid format (e.g., 10x20 or 10x20x30)', 422);
    const changes = diff(sob, { ...sob, ...after }, [...FIELDS]);
    if (!changes.length) return sob;
    await this.checkAgainstMasters(ctx, order, sob, after);
    // A process newly asked that is off the Process Master's list (owner 2026-11-26); one it asked before stays
    const was = await this.offAsked(ctx, sob);
    const off = (await this.offAsked(ctx, { ...sob, ...after })).filter((x) => !was.includes(x));
    if (off.length) throw new DomainError(offWords(off, sob.number as string), 422);
    if (sob.status === 'complete') await this.assertMayChangeApproved(ctx, sob, input.reason, actor);
    await ctx.tx.update(salesOrderBookings).set({ ...after, updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
    await this.audit.record(ctx, { docType: SOB, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    // A change of an approved SOB is its next revision, with the reason given; the history keeps the one before
    if (sob.status === 'complete') await this.nextRevision(ctx, id, sob.revision, optionalText(input.reason, 'Reason'));
    await this.hooks.runSobChanged(ctx, { sobId: id, sobNumber: sob.number as string, orderId: order.id, orderNumber: order.number as string, fields: changes.map((c) => c.field) });
    return this.get(ctx, id);
  }

  /**
   * The factory's own process types ticked (owner 2026-11-17): each a code of an active one of its own (a built-in one
   * comes from its own field); one it already had stays even when made inactive since. Each once, in the floor's order
   */
  private async otherOperationsOf(ctx: Ctx, value: unknown, had: string[]): Promise<string[]> {
    if (!Array.isArray(value)) throw new DomainError('Other processes are a list of process types', 422);
    const kinds = await this.opTypes.catalogue(ctx);
    const asked = [...new Set(value.map((v) => String(v).trim()).filter(Boolean))];
    for (const code of asked) {
      if (!kinds.has(code) || kinds.def(code).builtIn) throw new DomainError(`"${code}" is not one of the factory's own process types (Setup › Process Types)`, 422);
      if (!kinds.def(code).active && !had.includes(code)) throw new DomainError(`${kinds.label(code)} is inactive (Setup › Process Types)`, 422);
    }
    return kinds.codes().filter((c) => asked.includes(c));
  }

  private async assertMayChangeApproved(ctx: Ctx, sob: { id: string; number: unknown }, reason: unknown, actor?: Principal) {
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < MIN_REASON) throw new DomainError(`${sob.number} is approved: say why it changes (at least 5 characters)`, 422);
    if (!actor) return;
    // Owner 2026-11-21: a completed SOB is changed by who holds completedOrder_edit (never by a role's name)
    const doc = await this.docs.get(ctx, sob.id);
    if (!can(actor, 'completedOrder_edit', { companyId: doc.companyId, plantId: doc.plantId })) {
      throw new DomainError(`${sob.number} is complete: it is changed by who may change completed SOBs and ArtWorks (completedOrder_edit)`, 403);
    }
    const steps = await this.workflow.stepsFor(ctx, sob.id);
    if (!steps.length) return;
    const missing = steps.filter((s) => !can(actor, s.permission, { companyId: doc.companyId, plantId: doc.plantId }));
    if (missing.length) {
      throw new DomainError(`${sob.number} is approved through ${steps.map((s) => s.label).join(', ')}: a change to it is made by its approver (${missing.map((s) => s.permission).join(', ')})`, 403);
    }
  }

  /** The next revision, frozen as the SOB now stands */
  private async nextRevision(ctx: Ctx, id: string, from: number, reason: string | null) {
    const [now] = await ctx.tx.select().from(salesOrderBookings).where(eq(salesOrderBookings.id, id)).limit(1);
    const revision = from + 1;
    await ctx.tx.insert(sobRevisions).values({ tenantId: ctx.tenantId, sobId: id, revision, snapshot: Object.fromEntries(SNAPSHOT.map((f) => [f, now[f]])), reason, approvedBy: ctx.userId });
    await ctx.tx.update(salesOrderBookings).set({ revision, approvedBy: ctx.userId, approvedAt: new Date(), updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
  }

  /** Approved (at once with no rule, or by the last approver): its revision frozen. The order flow then makes the ArtWork */
  async markApproved(ctx: Ctx, id: string) {
    const { order, sob } = await this.locked(ctx, id);
    await this.nextRevision(ctx, id, sob.revision, null);
    await ctx.tx.update(salesOrderBookings).set({ completedAt: new Date(), updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
    return { order, sob: await this.get(ctx, id) };
  }

  /** Back from waiting for approval, to change it */
  async recall(ctx: Ctx, id: string) {
    await this.locked(ctx, id);
    await this.workflow.withdraw(ctx, id);
    await this.docs.transition(ctx, { id, action: 'recall' });
    return this.get(ctx, id);
  }

  /** Why it came back: the last reason on its history, while it is pending again */
  async lastReason(ctx: Ctx, id: string) {
    const [why] = await ctx.tx.select({ reason: changeLog.reason }).from(changeLog).where(and(eq(changeLog.docId, id), isNotNull(changeLog.reason))).orderBy(desc(changeLog.seq)).limit(1);
    return why?.reason ?? null;
  }

  /** The revisions, the latest first */
  async revisions(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select({ revision: sobRevisions.revision, reason: sobRevisions.reason, approvedAt: sobRevisions.approvedAt, approvedBy: users.name }).from(sobRevisions).leftJoin(users, eq(users.id, sobRevisions.approvedBy))
      .where(eq(sobRevisions.sobId, id)).orderBy(desc(sobRevisions.revision));
    return rows.map((r) => ({ ...r, label: revisionLabel(r.revision) }));
  }

  /**
   * Sent for approval once its process is said (SAP: the order is complete, nothing missing): which side is processed,
   * and a processed side prints something. With no approval rule it is approved at once
   */
  /** The built-in processes the SOB asks that are off the Process Master's list (operationsAsked's `off`) */
  private async offAsked(ctx: Ctx, sob: { id: string; number: unknown; processSide: string | null; front: unknown; back: unknown }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const process = { sobId: sob.id, sobNumber: String(sob.number ?? ''), processSide: sob.processSide, front: sob.front as never, back: sob.back as never, finishing: sob as unknown as Record<string, unknown> };
    return operationsAsked({ paperCut: 1, sobs: await withoutNoFinish(ctx, [process]) }, kinds).off;
  }

  async submit(ctx: Ctx, id: string) {
    const { order, sob } = await this.locked(ctx, id);
    const off = await this.offAsked(ctx, sob);
    if (off.length) throw new DomainError(offWords(off, sob.number as string), 422);
    if (order.status !== 'complete') throw new DomainError(`${order.number} is ${order.status}: its SOB is completed while the order is complete`, 409);
    const missing = [];
    if (!sob.processSide) missing.push('the process side (front, back or both)');
    if ((sob.processSide === 'front' || sob.processSide === 'both') && !prints(sob.front)) missing.push('the front side\'s colours');
    if ((sob.processSide === 'back' || sob.processSide === 'both') && !prints(sob.back)) missing.push('the back side\'s colours');
    if (missing.length) throw new DomainError(`${sob.number} needs ${missing.join(' and ')} before it is completed`, 422);
    await this.workflow.submit(ctx, { docId: id, amount: null });
    return this.get(ctx, id);
  }

  async reopen(ctx: Ctx, id: string, reason?: string) {
    await this.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen', reason });
    await ctx.tx.update(salesOrderBookings).set({ completedAt: null, updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
    return this.get(ctx, id);
  }

  /**
   * Cancelled with a reason (owner 2026-11-09, as SAP's rejection of an order line: what hangs off it goes with it):
   * its open ArtWork is cancelled first with the same reason, unless a Job Sheet made from it is open (then refused,
   * naming it)
   */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const { sob } = await this.locked(ctx, id);
    if (sob.status !== 'cancelled') await this.hooks.runSobCancelling(ctx, { sobId: id, sobNumber: sob.number as string, reason });
    await this.workflow.withdraw(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(salesOrderBookings).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
    // Its order goes back to Pending (the current app's): completed again, it makes a new SOB. Not while anything else
    // made from the order is still open
    const [orderDoc] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, sob.orderId)).limit(1);
    if (sob.status !== 'cancelled' && orderDoc?.status === 'complete' && !(await this.docs.openSuccessors(ctx, sob.orderId)).length) {
      await this.docs.transition(ctx, { id: sob.orderId, action: 'reopen', reason: `${sob.number} cancelled: ${reason.trim()}` });
    }
    return this.get(ctx, id);
  }

  /**
   * A cancelled SOB restored (the Cancelled Records' Restore): only while its order is not cancelled and has no other
   * open SOB; back to the status it had, its cancel reason taken off; its cancelled ArtWork stays cancelled
   */
  async restore(ctx: Ctx, id: string, reason?: string) {
    const { order, sob } = await this.locked(ctx, id);
    if (order.status === 'cancelled') throw new DomainError(`Restore ${order.number} first: ${sob.number} is made from it`, 409);
    const open = await this.openOfOrder(ctx, sob.orderId);
    if (open && open.id !== id) throw new DomainError(`${order.number} already has ${open.number} open: an order has one open SOB`, 409);
    await this.docs.restore(ctx, { id, reason: optionalText(reason, 'Reason') ?? 'Restored from Cancelled Records' });
    // Its order, put back to Pending when the SOB was cancelled, is complete again with it
    if (order.status === 'pending') await this.docs.transition(ctx, { id: sob.orderId, action: 'complete', reason: `${sob.number} restored` });
    await ctx.tx.update(salesOrderBookings).set({ cancelReason: null, updatedAt: new Date() }).where(eq(salesOrderBookings.id, id));
    return this.get(ctx, id);
  }

  /** The open SOB of an order (null: none, or only cancelled ones) */
  async openOfOrder(ctx: Ctx, orderId: string) {
    const rows = await ctx.tx.select({ id: salesOrderBookings.id }).from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id))
      .where(and(eq(salesOrderBookings.orderId, orderId), sql`${documents.status} <> 'cancelled'`)).limit(1);
    return rows.length ? this.get(ctx, rows[0].id) : null;
  }

  /** The SOB with its order (the order's figures are the order's own) */
  async get(ctx: Ctx, id: string) {
    // One shape for one SOB and for a list page (getMany)
    const [sob] = await this.getMany(ctx, [id]);
    if (!sob) throw new DomainError('SOB not found', 404);
    return sob;
  }

  /**
   * Several SOBs as get() gives each (the same shape, in the order of `ids`; ids of no SOB are left out), in a few
   * queries for a whole list page (the compatibility layer's list rows are whole SOBs, as the current app's)
   */
  async getMany(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids)];
    const docRows = wanted.length ? await ctx.tx.select().from(documents).where(inArray(documents.id, wanted)) : [];
    const rows = wanted.length ? await ctx.tx.select().from(salesOrderBookings).where(inArray(salesOrderBookings.id, wanted)) : [];
    const orders = await this.orders.getMany(ctx, [...new Set(rows.map((r) => r.orderId))]);
    // Its box style's and label type's names, as the master has them now
    const names = await optionNamesById(ctx, rows.flatMap((r) => [r.boxStyleId, r.labelTypeId]));
    return ids.flatMap((id) => {
      const doc = docRows.find((d) => d.id === id);
      const h = rows.find((x) => x.id === id);
      const order = h && orders.find((o) => o.id === h.orderId);
      if (!doc || !h || !order) return [];
      const { tenantId: _t, ...rest } = h;
      // The order's place of supply, shown with the SOB too (display only)
      return [{
        ...rest, boxStyle: h.boxStyleId ? names.get(h.boxStyleId) ?? null : null, labelType: h.labelTypeId ? names.get(h.labelTypeId) ?? null : null,
        number: this.docs.labelOf(doc.docType, doc.number), status: doc.status, order, placeOfSupply: order.placeOfSupply,
      }];
    });
  }

  /**
   * The SOBs: searched, and filtered as the current app's Sales Order Booking report (the days they were made on,
   * status: pending / complete / cancelled, the report's completed and deleted too), by client, product, category,
   * order or plant
   */
  async list(ctx: Ctx, query: SobListQuery, scope: DataScope = 'all', paging: Paging = parsePaging(query)) {
    const { common, orderDocs } = this.listConditions(query, scope);
    const where = and(common, oneOf(documents.status, statusesOf(query.status)));
    const from = () => ctx.tx.select({
      id: salesOrderBookings.id, number: documents.number, status: documents.status, orderId: salesOrderBookings.orderId, orderNumber: sql<string>`${orderDocs}`,
      clientName: clients.name, productName: products.name, quantity: ordersReceived.quantity, artworkKind: ordersReceived.artworkKind, processSide: salesOrderBookings.processSide, completedAt: salesOrderBookings.completedAt,
      categoryName: sql<string>`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, referenceId: salesOrderBookings.referenceId, plantId: salesOrderBookings.plantId,
      createdAt: salesOrderBookings.createdAt, createdOn: localDayOf(salesOrderBookings.createdAt, salesOrderBookings.companyId),
    }).from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id)).innerJoin(ordersReceived, eq(ordersReceived.id, salesOrderBookings.orderId))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    const order = sortOf(query.sort, { number: documents.number, client: clients.name, product: products.name, quantity: ordersReceived.quantity, order: orderDocs, status: documents.status, createdAt: salesOrderBookings.createdAt,
      orderDate: ordersReceived.orderDate, category: sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})` },
      [desc(documents.createdAt)]);
    const rows = await from().orderBy(...order).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id))
      .innerJoin(ordersReceived, eq(ordersReceived.id, salesOrderBookings.orderId)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    return paged(rows, total, paging);
  }

  /** The list's counts per status (GET /admin/sales-order-bookings/counts): the same query but its status */
  async counts(ctx: Ctx, query: SobListQuery, scope: DataScope = 'all'): Promise<TabCounts> {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(salesOrderBookings).innerJoin(documents, eq(documents.id, salesOrderBookings.id))
      .innerJoin(ordersReceived, eq(ordersReceived.id, salesOrderBookings.orderId)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(this.listConditions(query, scope).common).groupBy(documents.status);
    return statusCountsOf(rows, SOB_TABS);
  }

  /** The list's conditions but its status */
  private listConditions(query: SobListQuery, scope: DataScope) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const orderDocs = sql`(select number from documents od where od.id = ${qualified(salesOrderBookings.orderId)})`;
    const common = and(
      inScope(scope, salesOrderBookings.companyId, salesOrderBookings.plantId),
      oneOf(ordersReceived.clientId, idsOf(query.clientId, 'client')),
      oneOf(ordersReceived.productId, idsOf(query.productId, 'product')),
      oneOf(ordersReceived.categoryId, idsOf(query.categoryId, 'category')),
      oneOf(ordersReceived.paperTypeId, idsOf(query.paperTypeId, 'paper type')),
      oneOf(salesOrderBookings.orderId, idsOf(query.orderId, 'order')),
      oneOf(salesOrderBookings.plantId, idsOf(query.plantId, 'plant')),
      oneOf(documents.number, documentNumbersOf(query.number)),
      onLocalDays(salesOrderBookings.createdAt, salesOrderBookings.companyId, dateRangeOf(query)),
      q ? this.searched(q, orderDocs) : undefined,
    );
    return { common, orderDocs };
  }

  /**
   * The search box, as TEAM's SOB list searched: several numbers at once ("1921, 1922"), "sob 1921" its SOB number
   * only, a bare number its SOB, order or PO number; else the SOB / order / PO number, artwork number, client, product,
   * category, consignee and the order's date (DD/MM/YYYY …)
   */
  private searched(q: string, orderDocs: SQL) {
    const tokens = searchTokensOf(q);
    if (tokens) {
      if (!tokens.length) return undefined;
      return or(...tokens.flatMap((t) => t.kind === 'sob' ? [numberMatches(documents.number, t)]
        : t.kind === 'order' ? [numberMatches(orderDocs, t)]
          : [numberMatches(documents.number, t), numberMatches(orderDocs, t), contains(ordersReceived.poNo, t.text)]));
    }
    const category = sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`;
    return or(contains(documents.number, q), contains(orderDocs, q), contains(ordersReceived.poNo, q), ilike(ordersReceived.artworkNumber, likeText(q)), contains(clients.name, q),
      contains(products.name, q), contains(category, q), contains(ordersReceived.consigneeName, q), contains(documents.status, q), dateMatches(ordersReceived.orderDate, q));
  }
}
