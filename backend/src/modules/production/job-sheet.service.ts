import { randomUUID } from 'node:crypto';
import { holdRefusal } from '../sales/domain/holds';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { fingerprintProblems } from '../artwork/artwork-fingerprint.service';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { artworks, companies, documents, items, jobSheetBatches, jobSheetPendingClosures, jobSheetRows, jobSheets, plants } from '../../db/schema';
import { dateOf, idOf, optionalText } from '../../common/fields';
import { DEFAULT_TIME_ZONE, localToday } from '../../common/local-dates';
import { CARD_IN_PROCESS, DEMAND_REQUESTED, PLAN_STATUSES, PlanStatus, planStatusAsked } from './domain/plan-status';
import { ItemsService } from '../masters/items.service';
import { operationsAsked } from '../masters/domain/operations';
import { MachinesService } from '../masters/machines.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { QuantityChange } from '../sales/order-flow-hooks';
import { OrdersService } from '../sales/orders.service';
import { SobService } from '../sales/sob.service';
import { checkProduction, closeReasonOf, closingOf, coloursOf, followedProduction, paperSheetsOf, pendingOf, positionsOf, positiveWhole, producedOf, remainingOf, sheetQuantityOf, wholeOrZero } from './domain/production-rules';
import { cardRowsOf, JobPlanService, processOfSob } from './job-plan.service';
import { checkSeparated, pageAgainstSheet, Separated, separatedAgainstSheet, SheetSize, unseparatedLamination } from './domain/sheet-checks';
import { InkSide, plateWarnings, unreadSides, unreadWords } from './domain/ink-rules';
import { revisionOf } from '../artwork/domain/artwork-rules';
import { InkCalculatorService } from './ink-calculator.service';
import { JobSheetHooks } from './job-sheet-hooks';
import { ARTWORK, ARTWORK_APPROVED, JC, JS, MAX_OVER_ORDER, ORDER_CLOSED, SOB_TYPE } from './production-types';
import { toolPicture, toolWarnings } from './domain/tool-needs';
import { ToolsService } from '../masters/tools.service';
import { OperationTypesService } from '../masters/operation-types.service';
import { ProductsService } from '../masters/products.service';

/** The setting (owner 2026-11-22): a Job Sheet's paper of another paper type than its orders' warns, or stops its completion */
export const PAPER_TYPE_MATCH = 'production.paper_type_match';
/** The same for the paper's GSM against its orders' GSM: warn (the default), or stop its completion */
export const PAPER_GSM_MATCH = 'production.paper_gsm_match';
export interface JobSheetBatchInput { batchId?: string; ups?: number; productionQty?: number }
export interface JobSheetRowInput {
  artworkId?: string; ups?: number; productionQty?: number; batches?: JobSheetBatchInput[];
  /** A ganged sheet cut into stacks: all three, or null to clear them. Not sent: they stay as they are */
  separatedWidthIn?: unknown; separatedLengthIn?: unknown; separatedSheetsPerParent?: unknown;
  /** Finished pieces in one pack; null to clear */
  piecesPerPack?: unknown;
}
export interface JobSheetInput {
  plantId?: string;
  /** The job's number as the factory types it (261030-A); none: the next of the range */
  number?: string | null;
  paperItemId?: string;
  jobSize?: string | null;
  paperCut?: number;
  wastage?: number;
  /** The machine it is printed on, by id or by its name or code (an active machine of the sheet's plant) */
  machineId?: string | null;
  machineName?: string | null;
  frontImageUrl?: string;
  backImageUrl?: string | null;
  /** What each side's PDF prints: a reading made when it was uploaded */
  frontInkReadingId?: string | null;
  backInkReadingId?: string | null;
  notes?: string | null;
  /** ERPNext's Posting Date ('YYYY-MM-DD'): today where its company is when not given */
  postingDate?: string | null;
  rows?: JobSheetRowInput[];
  reason?: string;
}

const HEAD_FIELDS = ['postingDate', 'paperItemId', 'jobSize', 'paperCut', 'wastage', 'machineId', 'machineName', 'frontImageUrl', 'backImageUrl', 'frontInkReadingId', 'backInkReadingId', 'notes'] as const;
const URL = /^https?:\/\/\S+$/i;
/** An uploaded file's path, as the screens keep it: files/<id>, or a moved sheet's jobSheetPreparation/<name> */
const STORED = /^[\w.-]+\/[^\s/:]+$/;
const UPS_MAX = 99999;

const imageUrl = (value: unknown, what: string, required: boolean): string | null => {
  const url = optionalText(value, what, 1000);
  if (!url) {
    if (required) throw new DomainError(`${what} is required (the uploaded image's link)`, 422);
    return null;
  }
  if (!URL.test(url) && !STORED.test(url)) throw new DomainError(`${what} is a link (http:// or https://) or an uploaded file`, 422);
  return url;
};

type RowInputs = Separated & { piecesPerPack: number | null };

type RowValue = {
  artworkId: string; sobId: string; orderId: string; ups: number; productionQty: number;
  batches: { batchId: string; batchName: string; ups: number; productionQty: number }[];
};

type PlanRow = { artworkId?: string; ups?: number; productionQty?: number; batches?: { batchId?: string | null; ups?: number; productionQty?: number }[] };
const planOf = (rows: PlanRow[]) => rows.map((r) => {
  const batches = (r.batches ?? []).filter((b) => b.batchId).map((b) => ({ batchId: b.batchId, ups: b.ups, productionQty: b.productionQty }));
  return { artworkId: r.artworkId, ...(batches.length ? { batches } : { ups: r.ups, productionQty: r.productionQty }) };
});
/**
 * The rows sent are the ones it has. Nothing changed is not checked again: a sheet moved from the current app may break
 * today's rules (a row over what is pending, an order in batches planned as one row) and must stay editable for the rest
 */
const samePlan = (before: PlanRow[], sent: PlanRow[]) => JSON.stringify(planOf(before)) === JSON.stringify(planOf(sent));

/** The Job Sheet list's tabs for its counts: its statuses (the Job Sheet report's pending / completed / deleted) */
export const JOB_SHEET_TABS = ['pending', 'complete', 'cancelled'] as const;
/** A Job Card (not cancelled) is made from the sheet */
const SHEET_VIEWS: Record<string, string> = { complete_no_card: 'none', card_made: 'made' };
const CARD_MADE = sql`exists (select 1 from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${qualified(jobSheets.id)} and cd.status <> 'cancelled')`;
/**
 * The sheet's plan status with ERPNext's words (domain/plan-status.ts planStatusOf, the same rule in SQL for the list and
 * its filter): from the sheet, its live Job Card (the latest not cancelled) and that card's MR
 */
export const PLAN_STATUS_SQL = sql<PlanStatus>`(case when ${qualified(documents.status)} = 'cancelled' then 'Cancelled' when ${qualified(documents.status)} <> 'complete' then 'Draft' else coalesce((
  select case when cd.status = 'closed' then 'Closed' when cd.status = 'completed' then 'Completed' when cd.status in ${[...CARD_IN_PROCESS]} then 'In Process'
    when exists (select 1 from job_material_demands jmd join documents dd on dd.id = jmd.id where jmd.card_id = jc.id and dd.status in ${[...DEMAND_REQUESTED]}) then 'Material Requested'
    else 'Submitted' end
  from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${qualified(jobSheets.id)} and cd.status <> 'cancelled' order by cd.created_at desc, jc.id limit 1), 'Submitted') end)`;

/**
 * The Job Sheet list's filters (the current app's Job Sheet report's): its orders' category and paper type too (the
 * Job Sheet screen's Category filter: a sheet with an order of that category / paper type)
 */
/**
 * card: made (a Job Card not cancelled is made from it) or none (not yet). planStatus: ERPNext's plan statuses, comma
 * separated ("Not Started" is Submitted); hideClosed: leave Closed plans out (ERPNext's list default, status != Closed)
 */
export type JobSheetListQuery = ListFilterQuery & { paperItemId?: string; plantId?: string; orderId?: string; artworkId?: string; categoryId?: string; paperTypeId?: string; card?: string; planStatus?: string; hideClosed?: string | boolean };

/**
 * Job Sheets (doc type JS, JS-{YYYY}-{####}): the production plan that puts one or more artworks (orders, through
 * their SOBs and ArtWorks) on one paper and sheet size. Pending while it is planned (edited), complete once every
 * artwork on it is approved (its Job Card may be made then), back to pending or cancelled only while nothing made
 * from it is open. The quantities ordered stay the order's: a row keeps its UPS and production; what is pending is
 * worked out from the order and the other sheets. The process stays the SOB's (the Job Card copies it when made).
 */
@Injectable()
export class JobSheetService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly items: ItemsService,
    private readonly machines: MachinesService,
    private readonly orders: OrdersService,
    private readonly products: ProductsService,
    private readonly sobs: SobService,
    private readonly hooks: JobSheetHooks,
    private readonly outbox: OutboxService,
    private readonly ink: InkCalculatorService,
    private readonly toolMaster: ToolsService,
    private readonly plans: JobPlanService,
    private readonly opTypes: OperationTypesService,
  ) {}

  /**
   * What the steps give, for each SOB of the sheet, from what it prints with its wastage, against what it asks (the
   * Job Card's own plan: the routing, the machines' make-ready and running waste). Short: the wastage that would be
   * enough. Said at planning, before the paper is bought (the ten-order scenario: every job fell 1–10% short, found only
   * at Submit to Production)
   */
  async outputOf(ctx: Ctx, sheet: Awaited<ReturnType<JobSheetService['get']>>) {
    const sobs = [];
    for (const id of [...new Set(sheet.rows.map((r) => r.sobId))]) sobs.push(await this.sobs.get(ctx, id));
    const card = {
      number: sheet.number, plantId: sheet.plantId, paperCut: sheet.paperCut, paperSheets: paperSheetsOf(sheet), sheetQuantity: sheet.sheetQuantity, wastage: sheet.wastage,
      machineId: sheet.machineId, process: { sobs: sobs.map((x) => processOfSob(x)), colours: coloursOf(sobs.flatMap((x) => [x.front, x.back])) }, rows: cardRowsOf(sheet),
    };
    // The routings, machines and standards read once: the search below plans many wastages
    const planFor = await this.plans.planner(ctx, card);
    const giveWith = (wastage: number) => {
      const plan = planFor({ wastage, paperSheets: paperSheetsOf({ ...sheet, wastage }) });
      return [...new Set(card.rows.map((r) => r.sobId))].flatMap((sobId) => {
        const last = plan.operations.filter((o) => o.sobId === sobId || o.sobId === null).at(-1);
        const rows = card.rows.filter((r) => r.sobId === sobId);
        return last ? [{ sobNumber: rows[0].sobNumber, gives: Math.floor(last.plannedOut), asks: rows.reduce((t, r) => t + r.productionQty, 0) }] : [];
      });
    };
    const now = giveWith(sheet.wastage);
    const short = now.filter((o) => o.gives < o.asks);
    if (!short.length) return { short: [], enough: null as number | null };
    // The least wastage that gives every SOB what it asks (up to the sheets printed again: beyond that, a reprint)
    let lo = sheet.wastage;
    let hi = sheet.wastage + Math.max(sheet.sheetQuantity, 1);
    if (giveWith(hi).some((o) => o.gives < o.asks)) return { short, enough: null };
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (giveWith(mid).some((o) => o.gives < o.asks)) lo = mid; else hi = mid;
    }
    return { short, enough: hi };
  }

  private async plant(ctx: Ctx, plantId: string | undefined) {
    if (!plantId) throw new DomainError('Which plant prints it? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, status: plants.status }).from(plants).where(eq(plants.id, idOf(plantId, 'plant'))).limit(1);
    if (!p || p.status !== 1) throw new DomainError('Plant not found', 404);
    return p;
  }

  private async paper(ctx: Ctx, paperItemId: string | undefined, changed: boolean) {
    if (!paperItemId) throw new DomainError('Which paper is it printed on? (paperItemId)', 422);
    const item = await this.items.get(ctx, idOf(paperItemId, 'paper'));
    if (item.itemType !== 'paper') throw new DomainError(`${item.name} is not a paper`, 422);
    if (changed && item.status !== 1) throw new DomainError(`${item.name} is inactive`, 422);
    return item;
  }

  /** The SOB an ArtWork was made from (the document before it in the flow) */
  private async sobOfArtwork(ctx: Ctx, artworkId: string, label: string) {
    const sob = (await this.docs.flow(ctx, artworkId)).find((f) => f.depth === -1 && f.docType === SOB_TYPE);
    if (!sob) throw new DomainError(`ArtWork ${label} is not made from an SOB`, 422);
    return this.sobs.get(ctx, sob.id);
  }

  /**
   * The orders a sheet plans (its rows' ArtWorks' and those it had), locked in a fixed order before the sheet: what is
   * pending of an order is worked out and taken one save at a time, so two sheets saved at the same moment never plan
   * it twice (robustness check 2026-11-03); the order every step that takes an order and its sheets keeps (Set to 0,
   * Update Quantity). A row whose ArtWork can't be read is left to rowValues, which says why
   */
  private async lockOrders(ctx: Ctx, rows: JobSheetRowInput[] | undefined, had: string[] = []) {
    const ids = new Set(had);
    for (const r of Array.isArray(rows) ? rows : []) {
      try {
        const artworkId = idOf(r?.artworkId, 'ArtWork');
        const sob = (await this.docs.flow(ctx, artworkId)).find((f) => f.depth === -1 && f.docType === SOB_TYPE);
        if (sob) ids.add((await this.sobs.get(ctx, sob.id)).order.id);
      } catch {
        // rowValues refuses the row in its own words
      }
    }
    for (const id of [...ids].sort()) await this.orders.lock(ctx, id);
  }

  /** The orders a sheet's rows are for now (read without locking the sheet) */
  private async ordersOn(ctx: Ctx, sheetId: string): Promise<string[]> {
    return (await ctx.tx.select({ orderId: jobSheetRows.orderId }).from(jobSheetRows).where(eq(jobSheetRows.sheetId, sheetId))).map((r) => r.orderId);
  }

  /** What other sheets (not cancelled) plan of an order and of its batches: max(completed, production) counts */
  private async plannedElsewhere(ctx: Ctx, orderId: string, exceptSheetId: string | null) {
    const others = and(eq(jobSheetRows.orderId, orderId), ne(documents.status, 'cancelled'), exceptSheetId ? ne(jobSheetRows.sheetId, exceptSheetId) : undefined);
    const rows = await ctx.tx.select({ productionQty: jobSheetRows.productionQty, completedQty: jobSheetRows.completedQty }).from(jobSheetRows)
      .innerJoin(documents, eq(documents.id, jobSheetRows.sheetId)).where(others);
    const batches = await ctx.tx.select({ batchId: jobSheetBatches.batchId, productionQty: jobSheetBatches.productionQty, completedQty: jobSheetBatches.completedQty })
      .from(jobSheetBatches).innerJoin(jobSheetRows, eq(jobSheetRows.id, jobSheetBatches.rowId)).innerJoin(documents, eq(documents.id, jobSheetRows.sheetId)).where(others);
    return { rows, batchesOf: (batchId: string) => batches.filter((b) => b.batchId === batchId) };
  }

  /** plannedElsewhere for several orders in two queries: what other sheets plan of each order, by order id */
  private async plannedElsewhereMany(ctx: Ctx, orderIds: string[], exceptSheetId: string | null) {
    if (!orderIds.length) return () => ({ rows: [] as { productionQty: number; completedQty: number }[], batchesOf: (_batchId: string) => [] as { batchId: string | null; productionQty: number; completedQty: number }[] });
    const others = and(inArray(jobSheetRows.orderId, orderIds), ne(documents.status, 'cancelled'), exceptSheetId ? ne(jobSheetRows.sheetId, exceptSheetId) : undefined);
    const rows = await ctx.tx.select({ orderId: jobSheetRows.orderId, sheetId: jobSheetRows.sheetId, at: documents.createdAt, productionQty: jobSheetRows.productionQty, completedQty: jobSheetRows.completedQty }).from(jobSheetRows)
      .innerJoin(documents, eq(documents.id, jobSheetRows.sheetId)).where(others);
    const batches = await ctx.tx.select({ orderId: jobSheetRows.orderId, sheetId: jobSheetRows.sheetId, at: documents.createdAt, batchId: jobSheetBatches.batchId, productionQty: jobSheetBatches.productionQty, completedQty: jobSheetBatches.completedQty })
      .from(jobSheetBatches).innerJoin(jobSheetRows, eq(jobSheetRows.id, jobSheetBatches.rowId)).innerJoin(documents, eq(documents.id, jobSheetRows.sheetId)).where(others);
    // With `before` (a sheet's own made time and id): only the sheets made before it, as the old app's Pending is by date
    const earlier = (r: { sheetId: string; at: Date }, before?: { at: Date; id: string }) => !before || r.at.getTime() < before.at.getTime() || (r.at.getTime() === before.at.getTime() && r.sheetId < before.id);
    return (orderId: string, before?: { at: Date; id: string }) => ({
      rows: rows.filter((r) => r.orderId === orderId && earlier(r, before)).map(({ productionQty, completedQty }) => ({ productionQty, completedQty })),
      batchesOf: (batchId: string) => batches.filter((b) => b.orderId === orderId && b.batchId === batchId && earlier(b, before)).map(({ batchId: b, productionQty, completedQty }) => ({ batchId: b, productionQty, completedQty })),
    });
  }

  /** closedOf for several orders in one query, by order id */
  private async closedOfMany(ctx: Ctx, orderIds: string[]) {
    const rows = orderIds.length ? await ctx.tx.select({ orderId: jobSheetPendingClosures.orderId, batchId: jobSheetPendingClosures.batchId, pendingQty: jobSheetPendingClosures.pendingQty }).from(jobSheetPendingClosures)
      .where(inArray(jobSheetPendingClosures.orderId, orderIds)) : [];
    const sum = (list: typeof rows) => list.reduce((t, r) => t + r.pendingQty, 0);
    return (orderId: string) => {
      const mine = rows.filter((r) => r.orderId === orderId);
      return { order: sum(mine.filter((r) => !r.batchId)), batchOf: (batchId: string | null) => (batchId ? sum(mine.filter((r) => r.batchId === batchId)) : 0) };
    };
  }

  /** What was closed by hand of an order ("Set to 0"): of the order (not in batches) and of each of its batches, signed */
  private async closedOf(ctx: Ctx, orderId: string) {
    const rows = await ctx.tx.select({ batchId: jobSheetPendingClosures.batchId, pendingQty: jobSheetPendingClosures.pendingQty }).from(jobSheetPendingClosures)
      .where(eq(jobSheetPendingClosures.orderId, orderId));
    const sum = (list: typeof rows) => list.reduce((t, r) => t + r.pendingQty, 0);
    return { order: sum(rows.filter((r) => !r.batchId)), batchOf: (batchId: string | null) => (batchId ? sum(rows.filter((r) => r.batchId === batchId)) : 0) };
  }

  /**
   * The rows as they will be stored, each checked against its ArtWork, SOB and order, and what is still pending. A
   * closed order (fully dispatched) is never put on a sheet (owner decision 2026-10-30): not on a new one, nor added to
   * one; `onSheet`: the orders the sheet has already (their rows are kept as they are)
   */
  private async rowValues(ctx: Ctx, sheet: { id: string | null; plantId: string; onSheet: string[] }, input: JobSheetRowInput[] | undefined): Promise<RowValue[]> {
    if (!Array.isArray(input) || !input.length) throw new DomainError('A Job Sheet needs at least one artwork (rows)', 422);
    // Owner 2026-12-02: no gang jobs: a Job Sheet is for one product (a sheet made before with several keeps them)
    if (input.length > Math.max(1, sheet.onSheet.length)) throw new DomainError('A Job Sheet is for one product: make a Job Sheet for each product', 422);
    const maxOver = (await this.settings.get<number>(ctx, MAX_OVER_ORDER, { plantId: sheet.plantId })).value;
    const seen = new Map<string, number>();
    const seenOrders = new Map<string, number>();
    const out: RowValue[] = [];
    for (const [i, raw] of input.entries()) {
      const r = raw ?? {};
      const at = `Row ${i + 1}`;
      const artworkId = idOf(r.artworkId, `${at}'s ArtWork`);
      if (seen.has(artworkId)) throw new DomainError(`${at} repeats row ${seen.get(artworkId)} (the same ArtWork)`, 422);
      seen.set(artworkId, i + 1);
      const aw = await this.docs.get(ctx, artworkId);
      if (aw.docType !== ARTWORK) throw new DomainError(`${at}: ${aw.label} is not an ArtWork`, 422);
      if (aw.status === 'cancelled') throw new DomainError(`${at}: ArtWork ${aw.label} is cancelled`, 409);
      const sob = await this.sobOfArtwork(ctx, artworkId, aw.label);
      const order = sob.order;
      if (sob.status === 'cancelled') throw new DomainError(`${at}: ${sob.number} is cancelled`, 409);
      if (order.status === 'cancelled') throw new DomainError(`${at}: ${order.number} is cancelled`, 409);
      if (order.status === ORDER_CLOSED && !sheet.onSheet.includes(order.id)) throw new DomainError(`${order.number} is closed (fully dispatched): reopen it for dispatch first ("Reopen for dispatch" on the order)`, 409);
      // On hold (it or its Customer PO; report 2026-12-01 item 17): no new Job Sheet for it until it is resumed
      if (order.heldAt && !sheet.onSheet.includes(order.id)) throw holdRefusal(order, 'put it on a Job Sheet');
      if (sob.plantId !== sheet.plantId) throw new DomainError(`${at}: ${order.number} is made at another plant`, 422);
      if (seenOrders.has(order.id)) throw new DomainError(`${at} is for ${order.number} again (row ${seenOrders.get(order.id)})`, 422);
      seenOrders.set(order.id, i + 1);
      const what = `${at} (${aw.label})`;
      const elsewhere = await this.plannedElsewhere(ctx, order.id, sheet.id);
      const closed = await this.closedOf(ctx, order.id);
      if (order.batchRequired) {
        if (r.ups !== undefined || r.productionQty !== undefined) throw new DomainError(`${what}: ${order.number} is in batches: give the UPS and production of each batch`, 422);
        if (!Array.isArray(r.batches) || !r.batches.length) throw new DomainError(`${what}: ${order.number} is in batches: plan at least one of them`, 422);
        const seenBatches = new Set<string>();
        const batches = r.batches.map((b) => {
          const batchId = idOf(b?.batchId, `${what}'s batch`);
          const batch = order.batches.find((x) => x.id === batchId);
          if (!batch) throw new DomainError(`${what}: that batch is not one of ${order.number}'s`, 422);
          if (seenBatches.has(batchId)) throw new DomainError(`${what}: batch ${batch.name} is listed twice`, 422);
          seenBatches.add(batchId);
          const label = `${what}, batch ${batch.name}`;
          return {
            batchId, batchName: batch.name, ups: positiveWhole(b.ups, `${label}: the UPS`, UPS_MAX),
            productionQty: checkProduction(b.productionQty, pendingOf(batch.quantity, elsewhere.batchesOf(batchId), closed.batchOf(batchId)), maxOver, label, closed.batchOf(batchId) !== 0),
          };
        });
        out.push({ artworkId, sobId: sob.id, orderId: order.id, ups: batches.reduce((t, b) => t + b.ups, 0), productionQty: batches.reduce((t, b) => t + b.productionQty, 0), batches });
      } else {
        // The current app kept a default "Batch 1" on an order not in batches: a moved row sends it back with no batch of the order
        if (Array.isArray(r.batches) && r.batches.some((b) => b.batchId)) throw new DomainError(`${what}: ${order.number} is not in batches`, 422);
        // The form shows that default batch on a new row too, with the row's UPS and production on it
        const onBatches = (field: 'ups' | 'productionQty') => (r.batches?.length ? r.batches.reduce((t, b) => t + (b[field] ?? 0), 0) : undefined);
        out.push({
          artworkId, sobId: sob.id, orderId: order.id, ups: positiveWhole(r.ups ?? onBatches('ups'), `${what}: the UPS`, UPS_MAX),
          productionQty: checkProduction(r.productionQty ?? onBatches('productionQty'), pendingOf(order.quantity, elsewhere.rows, closed.order), maxOver, what, closed.order !== 0), batches: [],
        });
      }
    }
    return out;
  }

  private async saveRows(ctx: Ctx, sheetId: string, rows: RowValue[]) {
    await ctx.tx.delete(jobSheetRows).where(eq(jobSheetRows.sheetId, sheetId));
    for (const [i, r] of rows.entries()) {
      const [row] = await ctx.tx.insert(jobSheetRows).values({
        tenantId: ctx.tenantId, sheetId, lineNo: i + 1, artworkId: r.artworkId, sobId: r.sobId, orderId: r.orderId, ups: r.ups, productionQty: r.productionQty,
      }).returning({ id: jobSheetRows.id });
      if (r.batches.length) await ctx.tx.insert(jobSheetBatches).values(r.batches.map((b, j) => ({ tenantId: ctx.tenantId, rowId: row.id, lineNo: j + 1, ...b })));
    }
  }

  /**
   * What the rows sent say beyond the plan: their separated sheet and pack. A row that says nothing keeps what it had
   */
  private async inputsOf(ctx: Ctx, input: JobSheetRowInput[] | undefined, had: (RowInputs & { artworkId: string })[]) {
    const out = new Map<string, RowInputs>(had.map((r) => [r.artworkId, {
      separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn, separatedSheetsPerParent: r.separatedSheetsPerParent, piecesPerPack: r.piecesPerPack,
    }]));
    for (const [i, r] of (Array.isArray(input) ? input : []).entries()) {
      if (!r.artworkId) continue;
      const at = `Row ${i + 1}`;
      let row = out.get(r.artworkId);
      if (!row) {
        await this.sobOfArtwork(ctx, r.artworkId, at);
        row = { separatedWidthIn: null, separatedLengthIn: null, separatedSheetsPerParent: null, piecesPerPack: null };
      }
      const separated = [r.separatedWidthIn, r.separatedLengthIn, r.separatedSheetsPerParent].some((v) => v !== undefined) ? checkSeparated(r, at) : row;
      out.set(r.artworkId, {
        separatedWidthIn: separated.separatedWidthIn, separatedLengthIn: separated.separatedLengthIn, separatedSheetsPerParent: separated.separatedSheetsPerParent,
        piecesPerPack: r.piecesPerPack === undefined ? row.piecesPerPack : r.piecesPerPack === null || r.piecesPerPack === '' ? null : positiveWhole(Number(r.piecesPerPack), `${at}: the pieces in one pack`),
      });
    }
    return out;
  }

  private async saveInputs(ctx: Ctx, sheetId: string, inputs: Map<string, RowInputs>) {
    for (const [artworkId, r] of inputs) {
      await ctx.tx.update(jobSheetRows).set({
        separatedWidthIn: r.separatedWidthIn === null ? null : String(r.separatedWidthIn), separatedLengthIn: r.separatedLengthIn === null ? null : String(r.separatedLengthIn),
        separatedSheetsPerParent: r.separatedSheetsPerParent, piecesPerPack: r.piecesPerPack,
      }).where(and(eq(jobSheetRows.sheetId, sheetId), eq(jobSheetRows.artworkId, artworkId)));
    }
  }

  /** The ArtWorks on the sheet in the document flow (ArtWork → Job Sheet), following the rows */
  private async relink(ctx: Ctx, sheetId: string, before: string[], after: string[]) {
    for (const id of before.filter((x) => !after.includes(x))) await this.docs.unlink(ctx, { fromId: id, toId: sheetId, relation: 'planned_in' });
    for (const id of after.filter((x) => !before.includes(x))) await this.docs.link(ctx, { fromId: id, toId: sheetId, relation: 'planned_in' });
  }

  private head(input: JobSheetInput, before?: Awaited<ReturnType<JobSheetService['get']>>) {
    const pick = <K extends keyof JobSheetInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    return {
      ...(input.postingDate !== undefined && input.postingDate !== null && input.postingDate !== '' ? { postingDate: dateOf(input.postingDate, 'The Posting Date') as string } : {}),
      jobSize: optionalText(pick('jobSize', before?.jobSize ?? null), 'Job size', 50),
      paperCut: positiveWhole(pick('paperCut', before?.paperCut), 'The paper cut (printing sheets from one paper sheet)', 100),
      wastage: wholeOrZero(pick('wastage', before?.wastage ?? 0), 'The wastage (sheets)', 1_000_000),
      frontImageUrl: imageUrl(pick('frontImageUrl', before?.frontImageUrl), 'The front image', true) as string,
      backImageUrl: imageUrl(pick('backImageUrl', before?.backImageUrl ?? null), 'The back image', false),
      frontInkReadingId: pick('frontInkReadingId', before?.frontInkReadingId ?? null) as string | null,
      backInkReadingId: pick('backInkReadingId', before?.backInkReadingId ?? null) as string | null,
      notes: optionalText(pick('notes', before?.notes ?? null), 'Notes', 2000),
    };
  }

  /**
   * ERPNext's Sales Order › Create › Production Plan (make_production_plan, spec A 6.14): a new Job Sheet's rows from
   * orders, not saved: each order's ArtWork with what is still to plan of it (of each batch, for an order in batches).
   * An order cancelled, closed, on hold, not completed (no SOB yet), with no ArtWork, at another plant than the first,
   * or with nothing left to plan is not available; with none available it is refused in ERPNext's words. The sheet is
   * then saved by the form, where every row is checked again (rowValues)
   */
  async draftFromOrders(ctx: Ctx, orderIds: string[], label: string) {
    const rows: {
      orderId: string; orderNumber: string; sobId: string; sobNumber: string; artworkId: string; artworkNumber: string; artworkStatus: string;
      clientName: string; productName: string; categoryId: string; paperTypeId: string | null; orderQuantity: number; productionQty: number;
      batches: { batchId: string; name: string; orderQuantity: number; productionQty: number }[];
    }[] = [];
    const skipped: { orderNumber: string; reason: string }[] = [];
    let plantId: string | null = null;
    const orders = await this.orders.getMany(ctx, orderIds);
    const elsewhereOf = await this.plannedElsewhereMany(ctx, orders.map((o) => o.id), null);
    const closedOfOrder = await this.closedOfMany(ctx, orders.map((o) => o.id));
    for (const order of orders) {
      const skip = (reason: string) => skipped.push({ orderNumber: order.number as string, reason });
      if (order.status === 'cancelled') { skip('it is cancelled'); continue; }
      if (order.status === ORDER_CLOSED) { skip('it is closed'); continue; }
      if (order.heldAt) { skip('it is on hold'); continue; }
      const flow = await this.docs.flow(ctx, order.id);
      const sob = flow.find((f) => f.depth === 1 && f.docType === SOB_TYPE && f.status !== 'cancelled');
      const aw = flow.find((f) => f.depth > 1 && f.docType === ARTWORK && f.status !== 'cancelled');
      if (!sob) { skip('its SOB is not made yet'); continue; }
      if (!aw) { skip('it has no ArtWork yet'); continue; }
      if (plantId && order.plantId !== plantId) { skip('it is made at another plant'); continue; }
      const elsewhere = elsewhereOf(order.id);
      const closed = closedOfOrder(order.id);
      const batches = order.batchRequired
        ? order.batches.map((b) => ({ batchId: b.id, name: b.name, orderQuantity: b.quantity, productionQty: pendingOf(b.quantity, elsewhere.batchesOf(b.id), closed.batchOf(b.id)) })).filter((b) => b.productionQty > 0)
        : [];
      const productionQty = order.batchRequired ? batches.reduce((t, b) => t + b.productionQty, 0) : pendingOf(order.quantity, elsewhere.rows, closed.order);
      if (productionQty <= 0) { skip('nothing is left to plan (all of it is on other Job Sheets)'); continue; }
      plantId = order.plantId;
      rows.push({
        orderId: order.id, orderNumber: order.number as string, sobId: sob.id, sobNumber: sob.label, artworkId: aw.id, artworkNumber: aw.label, artworkStatus: aw.status,
        clientName: order.clientName, productName: order.productName, categoryId: order.categoryId, paperTypeId: order.paperTypeId, orderQuantity: order.quantity, productionQty, batches,
      });
    }
    if (!rows.length) {
      throw new DomainError(`Sales Order ${label} is not available for production${skipped.length ? ` (${skipped.map((s) => (skipped.length > 1 ? `${s.orderNumber}: ${s.reason}` : s.reason)).join('; ')})` : ''}`, 409);
    }
    // Owner 2026-12-02: no gang jobs: a Job Sheet is for one product, so one order's ArtWork
    if (rows.length > 1) throw new DomainError(`${label} has ${rows.length} products to plan (${rows.map((r) => r.orderNumber).join(', ')}): a Job Sheet is for one product, make a Job Sheet from each Order`, 422);
    return { plantId: plantId as string, rows, skipped };
  }

  /**
   * A back PDF only for a job printed on the back (owner 2026-12-04: "why allow a back PDF when nothing is ticked"):
   * a new back PDF on a sheet whose orders print nothing on the back is refused. One kept from before the SOB changed
   * stays until removed (the Work Order's check says it once)
   */
  private async assertBackPrinted(ctx: Ctx, sobIds: string[], head: { backImageUrl?: string | null; backInkReadingId?: string | null }, before?: { backImageUrl?: string | null; backInkReadingId?: string | null }) {
    const added = (!!head.backImageUrl && head.backImageUrl !== (before?.backImageUrl ?? null)) || (!!head.backInkReadingId && head.backInkReadingId !== (before?.backInkReadingId ?? null));
    if (!added) return;
    for (const id of [...new Set(sobIds)]) {
      const back = (await this.sobs.get(ctx, id)).back as { colors?: Record<string, boolean> | null; pantoneInkIds?: string[] | null } | null;
      const c = back?.colors ?? {};
      if (c.c || c.m || c.y || c.k || c.pantone || (back?.pantoneInkIds ?? []).length) return;
    }
    throw new DomainError('This job prints nothing on the back (no back colour on its SOB): no back PDF. Tick the back colours on the SOB first if the back is printed', 422);
  }

  /** A new Job Sheet, pending */
  async create(ctx: Ctx, input: JobSheetInput) {
    const plant = await this.plant(ctx, input.plantId);
    await this.lockOrders(ctx, input.rows);
    const paper = await this.paper(ctx, input.paperItemId, true);
    const head = { ...this.head(input), ...(await this.machines.forDocument(ctx, plant.id, input)) };
    await this.ink.reading(ctx, head.frontInkReadingId);
    await this.ink.reading(ctx, head.backInkReadingId);
    const rows = await this.rowValues(ctx, { id: null, plantId: plant.id, onSheet: [] }, input.rows);
    await this.assertBackPrinted(ctx, rows.map((r) => r.sobId), head);
    const inputs = await this.inputsOf(ctx, input.rows, []);
    const id = randomUUID();
    // Its Posting Date: today where its company is, unless given (ERPNext: Production Plan › Posting Date, default Today)
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, plant.companyId)).limit(1);
    const postingDate = head.postingDate ?? localToday(company?.timeZone ?? DEFAULT_TIME_ZONE);
    await this.docs.register(ctx, { id, docType: JS, companyId: plant.companyId, plantId: plant.id, number: input.number });
    await ctx.tx.insert(jobSheets).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, paperItemId: paper.id, ...head, postingDate, sheetQuantity: sheetQuantityOf(positionsOf(rows)), createdBy: ctx.userId,
    });
    await this.saveRows(ctx, id, rows);
    await this.saveInputs(ctx, id, inputs);
    await this.relink(ctx, id, [], rows.map((r) => r.artworkId));
    return this.get(ctx, id);
  }

  /** Lock the sheet: steps on it (edits, completion, its Job Card) are taken one at a time */
  async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from job_sheets where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Job Sheet not found', 404);
    return this.get(ctx, id);
  }

  /** Edited while pending: its paper, sizes, images, notes and rows (sent rows replace the plan) */
  async update(ctx: Ctx, id: string, input: JobSheetInput) {
    // Its orders first (new rows' and those it has), then the sheet
    if (input.rows !== undefined) await this.lockOrders(ctx, input.rows, await this.ordersOn(ctx, id));
    const before = await this.locked(ctx, id);
    if (before.status !== 'pending') throw new DomainError(`${before.number} is ${before.status}: ${before.status === 'complete' ? 'reopen it to change the plan' : 'it can\'t be edited'}`, 409);
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('A Job Sheet\'s plant can\'t change: cancel it and make a new one', 422);
    const paperItemId = input.paperItemId === undefined ? before.paperItemId : input.paperItemId;
    await this.paper(ctx, paperItemId, paperItemId !== before.paperItemId);
    const head = { paperItemId: paperItemId as string, ...this.head(input, before), ...(await this.machines.forDocument(ctx, before.plantId, input, before)) };
    await this.ink.reading(ctx, head.frontInkReadingId);
    await this.ink.reading(ctx, head.backInkReadingId);
    const changes = diff(before, { ...before, ...head }, [...HEAD_FIELDS]);
    let rows: RowValue[] | null = null;
    if (input.rows !== undefined && !samePlan(before.rows, input.rows)) {
      rows = await this.rowValues(ctx, { id, plantId: before.plantId, onSheet: before.rows.map((r) => r.orderId) }, input.rows);
      const was = before.rows.map((r) => ({ artworkId: r.artworkId, ups: r.ups, productionQty: r.productionQty, batches: r.batches.filter((b) => b.batchId).map((b) => ({ batchId: b.batchId, ups: b.ups, productionQty: b.productionQty })) }));
      const now = rows.map((r) => ({ artworkId: r.artworkId, ups: r.ups, productionQty: r.productionQty, batches: r.batches.map((b) => ({ batchId: b.batchId, ups: b.ups, productionQty: b.productionQty })) }));
      if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ field: 'rows', from: was, to: now });
      else rows = null;
    }
    await this.assertBackPrinted(ctx, (rows ?? before.rows).map((r) => r.sobId), head, before);
    const inputs = await this.inputsOf(ctx, input.rows, before.rows);
    const listed = (list: { artworkId: string }[]) => list.flatMap(({ artworkId }) => { const r = inputs.get(artworkId); return r ? [{ artworkId, ...r }] : []; });
    const inputsWas = before.rows.map(({ artworkId, separatedWidthIn, separatedLengthIn, separatedSheetsPerParent, piecesPerPack }) => ({ artworkId, separatedWidthIn, separatedLengthIn, separatedSheetsPerParent, piecesPerPack }));
    const inputsNow = listed(rows ?? before.rows);
    if (JSON.stringify(inputsWas) !== JSON.stringify(inputsNow)) changes.push({ field: 'rowInputs', from: inputsWas, to: inputsNow });
    if (!changes.length) return before;
    const sheetQuantity = rows ? sheetQuantityOf(positionsOf(rows)) : before.sheetQuantity;
    if (sheetQuantity !== before.sheetQuantity) changes.push({ field: 'sheetQuantity', from: before.sheetQuantity, to: sheetQuantity });
    // The revision stays: a pending sheet is the revision being prepared (it moved when the sheet was reopened), so one
    // reopen, its changes and the complete are one revision; nothing is made from a pending sheet
    await ctx.tx.update(jobSheets).set({ ...head, sheetQuantity, updatedAt: new Date() }).where(eq(jobSheets.id, id));
    if (rows) {
      await this.saveRows(ctx, id, rows);
      await this.relink(ctx, id, before.rows.map((r) => r.artworkId), rows.map((r) => r.artworkId));
    }
    await this.saveInputs(ctx, id, inputs);
    await this.audit.record(ctx, { docType: JS, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    if (rows) {
      const gone = before.rows.filter((r) => !(rows as RowValue[]).some((x) => x.artworkId === r.artworkId));
      await this.hooks.runArtworksRemoved(ctx, { sheetId: id, sheetNumber: before.number, artworkIds: gone.map((r) => r.artworkId), artworkNumbers: gone.map((r) => r.artworkNumber) });
    }
    return this.get(ctx, id);
  }

  /** Every artwork on it is approved (a cancelled one counts as not ready: take it off the sheet) */
  async assertArtworksApproved(ctx: Ctx, sheet: Awaited<ReturnType<JobSheetService['get']>>, what: string) {
    if (!sheet.rows.length) throw new DomainError(`${sheet.number} has no artwork on it`, 422);
    const notReady = sheet.rows.filter((r) => r.artworkStatus !== ARTWORK_APPROVED);
    if (notReady.length) {
      throw new DomainError(`${what}: every artwork on ${sheet.number} must be approved (${notReady.map((r) => `${r.artworkNumber} is ${r.artworkStatus.replace(/_/g, ' ')}${r.artworkStatus === 'cancelled' ? ': take it off the sheet' : ''}`).join('; ')})`, 409);
    }
    // Completed on one revision and approved again on another: the sheet's layout was checked against the old design
    const moved = sheet.rows.filter((r) => r.artworkVersion !== null && r.artworkVersion !== r.artworkCurrentVersion);
    if (moved.length) {
      throw new DomainError(`${what}: ${moved.map((r) => `${r.artworkNumber} is now ${revisionOf(r.artworkCurrentVersion)}, and ${sheet.number} was completed on ${revisionOf(r.artworkVersion as number)}`).join('; ')}. Reopen the sheet and complete it again`, 409);
    }
    // The design approved is the one that goes to production: a file gone or changed since its approval stops it
    for (const r of sheet.rows) {
      const problems = await fingerprintProblems(ctx, r.artworkId);
      if (problems.length) throw new DomainError(`${what}: ${r.artworkNumber}: ${problems.join('; ')}. Approve its design again`, 409);
    }
  }

  /**
   * Completed once every artwork on it is approved; what it plans then counts as completed production (the current app).
   * A side its SOBs print needs its imposed PDF read: without it the Job Card only estimates that side's ink from its sheets
   * (SOB-5 printed K on the back with no back PDF: 1.017 Kg of black asked for some 0.03 Kg). That fallback stays the
   * owner's (2026-11-04), so the sheet completes without the PDF only with the reason, kept with its warnings
   */
  async complete(ctx: Ctx, id: string, input: { withoutPdfReason?: unknown } = {}) {
    await this.locked(ctx, id);
    const sheet = await this.get(ctx, id);
    if (sheet.status === 'pending') await this.assertArtworksApproved(ctx, sheet, `${sheet.number} can't be completed`);
    if (sheet.sheetQuantity <= 0) throw new DomainError(`${sheet.number} has no printing sheets`, 422);
    const warnings = await this.checks(ctx, sheet);
    // The paper against its orders' paper type (owner 2026-11-22): a warning, or refused when the setting says stop
    const mismatched = await this.paperTypeMismatches(ctx, sheet.paperItemId, sheet.rows.map((r) => r.orderId));
    if (mismatched.length) {
      const rule = (await this.settings.get<string>(ctx, PAPER_TYPE_MATCH, { plantId: sheet.plantId })).value;
      if (rule === 'stop') throw new DomainError(`${sheet.number} can't be completed: ${mismatched.join('; ')}. Choose a paper of that type (or change the setting)`, 422);
      warnings.push(...mismatched);
    }
    // The paper's GSM against its orders' (a warning, or refused when the setting says stop)
    const gsmOff = await this.gsmMismatches(ctx, sheet.paperItemId, sheet.rows.map((r) => r.orderId));
    if (gsmOff.length) {
      const rule = (await this.settings.get<string>(ctx, PAPER_GSM_MATCH, { plantId: sheet.plantId })).value;
      if (rule === 'stop') throw new DomainError(`${sheet.number} can't be completed: ${gsmOff.join('; ')}. Choose a paper of that GSM (or change the setting)`, 422);
      warnings.push(...gsmOff);
    }
    const unread = await this.unreadSidesOf(ctx, sheet);
    const why = optionalText(input.withoutPdfReason, 'The reason to complete it without the PDF');
    if (unread.length && (!why || why.length < MIN_REASON)) {
      throw new DomainError(`${sheet.number} can't be completed: ${unreadWords(unread)}, so its ink would only be estimated, not measured (System Settings › Production). Upload that side's imposed PDF, or complete it with the reason (at least 5 characters)`, 422);
    }
    if (unread.length) warnings.unshift(`Completed without the PDF: ${unreadWords(unread)}; its ink is estimated from the sheets, not measured (System Settings › Production). Reason: ${why}`);
    await this.docs.transition(ctx, { id, action: 'complete' });
    await ctx.tx.update(jobSheetRows).set({ completedQty: sql`${jobSheetRows.productionQty}` }).where(eq(jobSheetRows.sheetId, id));
    for (const r of sheet.rows) await ctx.tx.update(jobSheetRows).set({ artworkVersion: r.artworkCurrentVersion }).where(eq(jobSheetRows.id, r.id));
    await ctx.tx.update(jobSheetBatches).set({ completedQty: sql`${jobSheetBatches.productionQty}` })
      .where(inArray(jobSheetBatches.rowId, ctx.tx.select({ id: jobSheetRows.id }).from(jobSheetRows).where(eq(jobSheetRows.sheetId, id))));
    await ctx.tx.update(jobSheets).set({ completedAt: new Date(), completionWarnings: warnings, updatedAt: new Date() }).where(eq(jobSheets.id, id));
    if (warnings.length) await this.audit.record(ctx, { docType: JS, docId: id, action: 'update', changes: [{ field: 'completionWarnings', from: null, to: warnings }], ...(unread.length && why ? { reason: why } : {}) });
    // Each row's product learns the UPS it prints, when it has none yet (owner 2026-11-17: the next sheet starts with it)
    for (const r of sheet.rows) {
      const order = await this.orders.get(ctx, r.orderId);
      if (order.productId) await this.products.learnSpecs(ctx, order.productId, { ups: r.ups }, sheet.number as string);
    }
    return this.get(ctx, id);
  }

  /**
   * The orders whose paper type is not the paper's (owner 2026-11-22: a paper item has its Paper Type), in words; none
   * when the paper has no type yet or the order names none
   */
  async paperTypeMismatches(ctx: Ctx, paperItemId: string, orderIds: string[]): Promise<string[]> {
    if (!orderIds.length) return [];
    const rows = (await ctx.tx.execute<{ number: string; order_type: string; paper_type: string; paper: string }>(sql`
      select od.number, opt.name as order_type, ppt.name as paper_type, i.name as paper
      from orders_received o join documents od on od.id = o.id join paper_types opt on opt.id = o.paper_type_id
      join items i on i.id = ${paperItemId} join paper_types ppt on ppt.id = i.paper_type_id
      where o.id in ${[...new Set(orderIds)]} and o.paper_type_id <> ppt.id order by od.number`)).rows;
    return rows.map((r) => `${r.number} is for ${r.order_type}, but the paper ${r.paper} is ${r.paper_type}`);
  }

  /** The orders whose GSM is not the paper's, in words; none when the paper has no GSM in its master */
  async gsmMismatches(ctx: Ctx, paperItemId: string, orderIds: string[]): Promise<string[]> {
    if (!orderIds.length) return [];
    const rows = (await ctx.tx.execute<{ number: string; order_gsm: number; paper_gsm: string; paper: string }>(sql`
      select od.number, o.gsm as order_gsm, i.attributes->>'gsm' as paper_gsm, i.name as paper
      from orders_received o join documents od on od.id = o.id join items i on i.id = ${paperItemId}
      where o.id in ${[...new Set(orderIds)]} and (i.attributes->>'gsm') ~ '^[0-9]+$' and o.gsm <> (i.attributes->>'gsm')::int order by od.number`)).rows;
    return rows.map((r) => `${r.number} asks ${r.order_gsm} GSM, but the paper ${r.paper} is ${r.paper_gsm} GSM`);
  }

  /**
   * What a person should look at on this sheet, worked out from what is saved now: the PDFs against the sheet and their
   * plates, the separated sheets and the tools. Nothing here stops the sheet:
   * Complete records what it said.
   */
  async checks(ctx: Ctx, sheet: Awaited<ReturnType<JobSheetService['get']>>): Promise<string[]> {
    const kinds = await this.opTypes.catalogue(ctx);
    const paper = await this.paperFacts(ctx, sheet.paperItemId);
    const out: string[] = [];
    for (const [side, ink] of [['front', sheet.frontInk], ['back', sheet.backInk]] as [InkSide, typeof sheet.frontInk][]) {
      if (!ink) continue;
      const page = ink.pageWidthIn && ink.pageLengthIn ? { widthIn: ink.pageWidthIn, lengthIn: ink.pageLengthIn } : null;
      out.push(...pageAgainstSheet(side, page, paper.size, sheet.paperCut), ...plateWarnings(side, ink.plates), ...(ink.warnings as string[]));
    }
    const laminating = [];
    for (const r of sheet.rows) {
      const asked = await this.askedBy(ctx, r.sobId);
      out.push(...separatedAgainstSheet(`${r.orderNumber} ${r.productName}`, r, paper.size, sheet.paperCut));
      laminating.push({ orderNumber: r.orderNumber, laminated: asked.includes('lamination'), separated: r.separatedWidthIn !== null });
      // Its tools: a repeat order should find its die and blocks in the Tool master
      const order = await this.orders.get(ctx, r.orderId);
      const held = await this.toolMaster.heldFor(ctx, { productIds: order.productId ? [order.productId] : [], artworkNumbers: order.artworkNumber ? [order.artworkNumber] : [] });
      out.push(...toolWarnings(r.orderNumber, toolPicture(asked, held.map((t) => ({ id: t.id, kind: t.kind, code: t.code, name: t.name, ups: t.ups, artworkNumber: t.artworkNumber })), kinds).needs, order.artworkKind === 'repeat'));
    }
    const output = await this.outputOf(ctx, sheet);
    if (output.short.length) {
      out.push(`${output.short.map((o) => `${o.sobNumber}: the steps give ${o.gives.toLocaleString('en-IN')} of ${o.asks.toLocaleString('en-IN')} pieces`).join(', ')} with ${sheet.wastage} sheets wastage (the machines' make-ready and running waste)${output.enough !== null ? `. About ${output.enough} sheets wastage would give them all` : ''}`);
    }
    return [...out, ...unseparatedLamination(laminating)];
  }

  /** The sides the sheet's SOBs print that have no PDF read on the sheet */
  private async unreadSidesOf(ctx: Ctx, sheet: Awaited<ReturnType<JobSheetService['get']>>) {
    const sobs = [];
    for (const sobId of [...new Set(sheet.rows.map((r) => r.sobId))]) {
      const sob = await this.sobs.get(ctx, sobId);
      sobs.push({ number: sob.number as string, front: sob.front as never, back: sob.back as never });
    }
    return unreadSides(sobs, { front: !!sheet.frontInkReadingId, back: !!sheet.backInkReadingId });
  }

  /** The operations a row's SOB asks, from its process */
  private async askedBy(ctx: Ctx, sobId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const sob = await this.sobs.get(ctx, sobId);
    const process = { paperCut: 1, sobs: [{ sobId, sobNumber: sob.number as string, processSide: sob.processSide, front: sob.front, back: sob.back, finishing: sob as unknown as Record<string, unknown> }] };
    return operationsAsked(process, kinds).operations.map((o) => o.operation);
  }

  /** The paper's size and GSM, as the master holds them; either may be missing */
  private async paperFacts(ctx: Ctx, itemId: string) {
    const a = (await this.items.get(ctx, itemId)).attributes as { widthIn?: number; lengthIn?: number; gsm?: number };
    const size: SheetSize | null = a.widthIn && a.lengthIn ? { widthIn: a.widthIn, lengthIn: a.lengthIn } : null;
    return { size, gsm: a.gsm ?? null };
  }

  /** A Job Card of the sheet that is not cancelled (open or complete): the plan is then the card's */
  private async liveCards(ctx: Ctx, id: string) {
    return (await this.docs.flow(ctx, id)).filter((f) => f.depth === 1 && f.docType === JC && f.status !== 'cancelled');
  }

  /**
   * Back to pending (to change the plan): only while no Job Card made from it is open or complete. Its next revision
   * starts here (the one place it moves): the edits until it is completed again belong to that revision, and a card
   * or calculation frozen on the earlier one sees the sheet moved even if nothing was edited (the designs are
   * read again on completion)
   */
  async reopen(ctx: Ctx, id: string, reason?: string) {
    const sheet = await this.locked(ctx, id);
    const cards = await this.liveCards(ctx, id);
    if (cards.length) throw new DomainError(`Can't reopen ${sheet.number}: Job Card ${cards.map((c) => `${c.label} (${c.status})`).join(', ')} is made from it. Cancel it first.`, 409);
    await this.hooks.runReopened(ctx, { sheetId: id, sheetNumber: sheet.number, reason: reason?.trim() || null });
    await this.docs.transition(ctx, { id, action: 'reopen', reason });
    await ctx.tx.update(jobSheetRows).set({ completedQty: 0, artworkVersion: null }).where(eq(jobSheetRows.sheetId, id));
    await ctx.tx.update(jobSheetBatches).set({ completedQty: 0 })
      .where(inArray(jobSheetBatches.rowId, ctx.tx.select({ id: jobSheetRows.id }).from(jobSheetRows).where(eq(jobSheetRows.sheetId, id))));
    await ctx.tx.update(jobSheets).set({ completedAt: null, completionWarnings: [], revision: sql`${jobSheets.revision} + 1`, updatedAt: new Date() }).where(eq(jobSheets.id, id));
    return this.get(ctx, id);
  }

  /** Cancelled with a reason, only while no Job Card made from it is open or complete: what it planned is pending again */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const sheet = await this.locked(ctx, id);
    const cards = await this.liveCards(ctx, id);
    if (cards.length) throw new DomainError(`Can't cancel ${sheet.number}: Job Card ${cards.map((c) => `${c.label} (${c.status})`).join(', ')} is made from it. Cancel it first.`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(jobSheets).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(jobSheets.id, id));
    await this.hooks.runCancelled(ctx, { sheetId: id, sheetNumber: sheet.number, reason: reason.trim() });
    return this.get(ctx, id);
  }

  /**
   * A cancelled Job Sheet restored (the Cancelled Records' Restore): only while every ArtWork on it and its order are
   * not cancelled, and its production still within what is pending (checked as an edit is); back to the status it had,
   * its cancel reason taken off; its cancelled process steps and Job Card stay cancelled
   */
  async restore(ctx: Ctx, id: string, reason?: string) {
    await this.lockOrders(ctx, [], await this.ordersOn(ctx, id));
    const sheet = await this.locked(ctx, id);
    for (const r of sheet.rows) {
      const aw = await this.docs.get(ctx, r.artworkId);
      const order = await this.docs.get(ctx, r.orderId);
      for (const parent of [order, aw]) if (parent.status === 'cancelled') throw new DomainError(`Restore ${parent.label} first: it is on ${sheet.number}`, 409);
    }
    // The orders it had are its own (a closed one stays on the sheet it was on)
    await this.rowValues(ctx, { id, plantId: sheet.plantId, onSheet: sheet.rows.map((r) => r.orderId) }, sheet.rows.map((r) => ({
      artworkId: r.artworkId, ups: r.ups, productionQty: r.productionQty, batches: r.batches.length ? r.batches.map((b) => ({ batchId: b.batchId ?? undefined, ups: b.ups, productionQty: b.productionQty })) : undefined,
    })));
    await this.docs.restore(ctx, { id, reason: optionalText(reason, 'Reason') ?? 'Restored from Cancelled Records' });
    await ctx.tx.update(jobSheets).set({ cancelReason: null, updatedAt: new Date() }).where(eq(jobSheets.id, id));
    return this.get(ctx, id);
  }

  /**
   * An order's quantity changed (Update Quantity or an edit; the order flow's hook, in its transaction). On the open,
   * pending sheets of the order, production follows where it was not planned by hand (still equal to the old order
   * or batch quantity) and the sheet's quantity is worked out again; a batch the order dropped leaves the plan (and
   * stays named, without its id, on sheets already complete or cancelled). Complete sheets and Job Cards never change
   * here: a Job Card grows through the order increase.
   */
  async followQuantity(ctx: Ctx, change: QuantityChange) {
    const removed = change.removedBatches.map((b) => b.id);
    const affected = await ctx.tx.selectDistinct({ id: jobSheetRows.sheetId, status: documents.status }).from(jobSheetRows)
      .innerJoin(documents, eq(documents.id, jobSheetRows.sheetId)).where(eq(jobSheetRows.orderId, change.orderId));
    for (const s of affected.sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const sheet = await this.locked(ctx, s.id);
      if (sheet.status !== 'pending') continue;
      const changes = [];
      const gone: typeof sheet.rows = [];
      for (const row of sheet.rows.filter((r) => r.orderId === change.orderId)) {
        if (!row.batches.length) {
          const to = followedProduction(row.productionQty, change.from, change.to);
          if (to !== row.productionQty) {
            await ctx.tx.update(jobSheetRows).set({ productionQty: to }).where(eq(jobSheetRows.id, row.id));
            changes.push({ field: `row ${row.lineNo} production`, from: row.productionQty, to });
          }
          continue;
        }
        const kept = [];
        for (const b of row.batches) {
          if (b.batchId && removed.includes(b.batchId)) {
            await ctx.tx.delete(jobSheetBatches).where(eq(jobSheetBatches.id, b.id));
            changes.push({ field: `row ${row.lineNo} batch ${b.name}`, from: b.productionQty, to: null });
            continue;
          }
          const c = change.batches.find((x) => x.id === b.batchId);
          const to = c ? followedProduction(b.productionQty, c.from, c.to) : b.productionQty;
          if (to !== b.productionQty) {
            await ctx.tx.update(jobSheetBatches).set({ productionQty: to }).where(eq(jobSheetBatches.id, b.id));
            changes.push({ field: `row ${row.lineNo} batch ${b.name} production`, from: b.productionQty, to });
          }
          kept.push({ ...b, productionQty: to });
        }
        if (!kept.length) {
          await ctx.tx.delete(jobSheetRows).where(eq(jobSheetRows.id, row.id));
          await this.docs.unlink(ctx, { fromId: row.artworkId, toId: sheet.id, relation: 'planned_in' });
          changes.push({ field: `row ${row.lineNo}`, from: row.artworkNumber, to: null });
          gone.push(row);
        } else {
          await ctx.tx.update(jobSheetRows).set({ ups: kept.reduce((t, b) => t + b.ups, 0), productionQty: kept.reduce((t, b) => t + b.productionQty, 0) }).where(eq(jobSheetRows.id, row.id));
        }
      }
      if (!changes.length) continue;
      const after = await this.get(ctx, sheet.id);
      const sheetQuantity = sheetQuantityOf(positionsOf(after.rows));
      if (sheetQuantity !== sheet.sheetQuantity) changes.push({ field: 'sheetQuantity', from: sheet.sheetQuantity, to: sheetQuantity });
      await ctx.tx.update(jobSheets).set({ sheetQuantity, updatedAt: new Date() }).where(eq(jobSheets.id, sheet.id));
      await this.audit.record(ctx, { docType: JS, docId: sheet.id, action: 'update', changes, reason: `${change.orderNumber}: quantity ${change.from} → ${change.to}${change.reason ? ` (${change.reason})` : ''}` });
      await this.hooks.runArtworksRemoved(ctx, { sheetId: sheet.id, sheetNumber: sheet.number, artworkIds: gone.map((r) => r.artworkId), artworkNumbers: gone.map((r) => r.artworkNumber) });
    }
    // Sheets already complete or cancelled keep the dropped batch by its name (the order no longer has its id)
    if (removed.length) await ctx.tx.update(jobSheetBatches).set({ batchId: null }).where(inArray(jobSheetBatches.batchId, removed));
  }

  /**
   * Set to 0 (the current app's Pending Qty report, by hand, with a reason): what is left of an order, or of one of its
   * batches, is closed on its latest Job Sheet that is not cancelled. A shortfall is closed short (nothing more to
   * plan), an excess written off; recorded on the sheet's change log and announced (JS.pending_closed). The order is
   * locked: two closes, or a close and a quantity change, are taken one at a time. `expectedPendingQty`: the pending
   * the person saw, which must still be it.
   */
  async closePending(ctx: Ctx, input: { jobSheetId?: string; orderId?: string; batchId?: string | null; reason?: unknown; expectedPendingQty?: unknown }) {
    const sheetId = idOf(input.jobSheetId, 'Job Sheet');
    const orderId = idOf(input.orderId, 'order');
    // The order first, then the sheet: the order of an Update Quantity (order, then its sheets), so the two never deadlock
    await ctx.tx.execute(sql`select id from orders_received where id = ${orderId} for update`);
    const sheet = await this.locked(ctx, sheetId);
    if (sheet.status === 'cancelled') throw new DomainError(`${sheet.number} is cancelled: close the pending on the order's latest Job Sheet`, 409);
    const row = sheet.rows.find((r) => r.orderId === orderId);
    if (!row) throw new DomainError(`${sheet.number} does not plan that order`, 422);
    const order = await this.orders.get(ctx, orderId);
    if (order.status === 'cancelled') throw new DomainError(`${order.number} is cancelled`, 409);
    const reason = closeReasonOf(input.reason);
    let batch: { id: string; name: string; quantity: number } | null = null;
    if (order.batchRequired) {
      if (!input.batchId) throw new DomainError(`${order.number} is in batches: which batch's pending is set to 0? (batchId)`, 422);
      batch = order.batches.find((b) => b.id === input.batchId) ?? null;
      if (!batch || !row.batches.some((b) => b.batchId === input.batchId)) throw new DomainError(`That batch of ${order.number} is not planned on ${sheet.number}`, 422);
    } else if (input.batchId) {
      throw new DomainError(`${order.number} is not in batches`, 422);
    }
    const what = `${order.number}${batch ? `, batch ${batch.name}` : ''}`;
    // Only on its latest Job Sheet (the current app shows Set to 0 on the latest entry only)
    const latest = await ctx.tx.select({ id: jobSheetRows.sheetId, number: documents.number }).from(jobSheetRows)
      .innerJoin(documents, eq(documents.id, jobSheetRows.sheetId))
      .where(and(eq(jobSheetRows.orderId, orderId), ne(documents.status, 'cancelled'),
        batch ? sql`exists (select 1 from job_sheet_batches b where b.row_id = ${qualified(jobSheetRows.id)} and b.batch_id = ${batch.id})` : undefined))
      .orderBy(desc(documents.createdAt), desc(documents.number)).limit(1);
    if (latest[0] && latest[0].id !== sheet.id) throw new DomainError(`Set the pending of ${what} to 0 on ${latest[0].number}, its latest Job Sheet`, 409);
    const planned = await this.plannedElsewhere(ctx, orderId, null);
    const closed = await this.closedOf(ctx, orderId);
    const quantity = batch ? batch.quantity : order.quantity;
    const lines = batch ? planned.batchesOf(batch.id) : planned.rows;
    const pendingQty = closingOf(remainingOf(quantity, lines, batch ? closed.batchOf(batch.id) : closed.order), what, input.expectedPendingQty);
    const [closure] = await ctx.tx.insert(jobSheetPendingClosures).values({
      tenantId: ctx.tenantId, companyId: sheet.companyId, plantId: sheet.plantId, sheetId: sheet.id, orderId, batchId: batch?.id ?? null, batchName: batch?.name ?? null,
      orderQty: quantity, producedQty: producedOf(lines), pendingQty, reason, closedBy: ctx.userId,
    }).returning();
    await this.audit.record(ctx, { docType: JS, docId: sheet.id, action: 'update', changes: [{ field: `pending ${what}`, from: pendingQty, to: 0 }], reason });
    await this.outbox.publish(ctx, {
      type: `${JS}.pending_closed`, docType: JS, docId: sheet.id,
      payload: { number: sheet.number, orderId, orderNumber: order.number, batchId: batch?.id ?? null, batchName: batch?.name ?? null, pendingQty, reason },
    });
    const { tenantId: _t, ...rest } = closure;
    return { closure: rest, sheet: await this.get(ctx, sheet.id) };
  }

  /**
   * The sheet with its rows; each row with its ArtWork, SOB and order now, and what of the order is still pending.
   * warnings (as a client's duplicate GSTIN / email): on a pending sheet, each order on it that is closed (fully
   * dispatched; it stays on the sheet it was on before it closed, owner decision 2026-10-31)
   */
  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(jobSheets).where(eq(jobSheets.id, id)).limit(1);
    if (!h) throw new DomainError('Job Sheet not found', 404);
    const [paper] = await ctx.tx.select({ code: items.code, name: items.name }).from(items).where(eq(items.id, h.paperItemId));
    const rows = await ctx.tx.select().from(jobSheetRows).where(eq(jobSheetRows.sheetId, id)).orderBy(asc(jobSheetRows.lineNo));
    const lines = rows.length ? await ctx.tx.select().from(jobSheetBatches).where(inArray(jobSheetBatches.rowId, rows.map((r) => r.id))).orderBy(asc(jobSheetBatches.lineNo)) : [];
    const revisions = await ctx.tx.select({ id: artworks.id, currentVersion: artworks.currentVersion }).from(artworks).where(inArray(artworks.id, rows.length ? rows.map((r) => r.artworkId) : [id]));
    const out = [];
    const warnings: string[] = [];
    // The rows' ArtWorks, SOBs and orders, and what other sheets plan and was closed of each order: read once for the sheet
    const docsOf = new Map(rows.length ? (await ctx.tx.select().from(documents).where(inArray(documents.id, [...rows.map((r) => r.artworkId), ...rows.map((r) => r.sobId)])))
      .map((d) => [d.id, { ...d, label: this.docs.labelOf(d.docType, d.number) }]) : []);
    const docOf = (docId: string) => {
      const found = docsOf.get(docId);
      if (!found) throw new DomainError('Document not found', 404);
      return found;
    };
    const ordersOf = new Map((await this.orders.getMany(ctx, rows.map((r) => r.orderId))).map((o) => [o.id, o]));
    const orderIds = [...new Set(rows.map((r) => r.orderId))];
    const elsewhereOf = await this.plannedElsewhereMany(ctx, orderIds, id);
    const closedOfOrder = await this.closedOfMany(ctx, orderIds);
    for (const r of rows) {
      const aw = docOf(r.artworkId);
      const sob = docOf(r.sobId);
      const order = ordersOf.get(r.orderId);
      if (!order) throw new DomainError('Order not found', 404);
      if (doc.status === 'pending' && order.status === ORDER_CLOSED) warnings.push(`${order.number} is closed (fully dispatched)`);
      if (doc.status === 'pending') warnings.push(...await this.paperTypeMismatches(ctx, h.paperItemId, [r.orderId]), ...await this.gsmMismatches(ctx, h.paperItemId, [r.orderId]));
      // Pending after this sheet (the earlier sheets and this one)
      const counts = doc.status === 'cancelled' ? null : { productionQty: r.productionQty, completedQty: r.completedQty };
      // Pending as the old app shows it, by date: the order less what the sheets made before this one plan, then less this one
      const elsewhere = elsewhereOf(r.orderId, { at: doc.createdAt, id });
      const closed = closedOfOrder(r.orderId);
      out.push({
        id: r.id, lineNo: r.lineNo, artworkId: r.artworkId, artworkNumber: aw.label, artworkStatus: aw.status, sobId: r.sobId, sobNumber: sob.label, orderId: r.orderId,
        // The design's Art Work number on its order (the old app's Art Work No); artworkNumber is the A- document
        designNumber: order.artworkNumber ?? null,
        orderNumber: order.number as string, clientName: order.clientName, productName: order.productName, orderQuantity: order.quantity,
        ups: r.ups, productionQty: r.productionQty, completedQty: r.completedQty, closedQty: closed.order,
        artworkVersion: r.artworkVersion, artworkCurrentVersion: revisions.find((x) => x.id === r.artworkId)?.currentVersion ?? 0, artworkRevision: r.artworkVersion === null ? null : revisionOf(r.artworkVersion),
        piecesPerPack: r.piecesPerPack,
        separatedWidthIn: r.separatedWidthIn === null ? null : Number(r.separatedWidthIn), separatedLengthIn: r.separatedLengthIn === null ? null : Number(r.separatedLengthIn), separatedSheetsPerParent: r.separatedSheetsPerParent,
        pendingQty: pendingOf(order.quantity, [...elsewhere.rows, ...(counts ? [counts] : [])], closed.order),
        // Pending before this sheet: the order less what the sheets made before it plan
        openingPendingQty: pendingOf(order.quantity, elsewhere.rows, closed.order),
        batches: lines.filter((b) => b.rowId === r.id).map((b) => {
          const batch = order.batches.find((x) => x.id === b.batchId);
          const mine = doc.status === 'cancelled' ? [] : [{ productionQty: b.productionQty, completedQty: b.completedQty }];
          const others = b.batchId ? elsewhere.batchesOf(b.batchId) : [];
          return {
            id: b.id, lineNo: b.lineNo, batchId: b.batchId, name: batch?.name ?? b.batchName, orderQuantity: batch?.quantity ?? null, ups: b.ups,
            productionQty: b.productionQty, completedQty: b.completedQty, closedQty: closed.batchOf(b.batchId),
            pendingQty: batch ? pendingOf(batch.quantity, [...others, ...mine], closed.batchOf(b.batchId)) : 0,
            openingPendingQty: batch ? pendingOf(batch.quantity, others, closed.batchOf(b.batchId)) : 0,
          };
        }),
      });
    }
    const { tenantId: _t, ...rest } = h;
    return {
      ...rest, number: doc.label, status: doc.status, paperCode: paper.code, paperName: paper.name,
      paperSheets: h.sheetQuantity > 0 ? paperSheetsOf(h) : 0, rows: out, warnings,
      // How many pieces a row may plan above its opening pending (the setting, for the sheet's plant)
      maxOverOrder: (await this.settings.get<number>(ctx, MAX_OVER_ORDER, { plantId: h.plantId })).value,
      frontInk: await this.ink.reading(ctx, h.frontInkReadingId), backInk: await this.ink.reading(ctx, h.backInkReadingId),
    };
  }

  /**
   * The Job Sheets: searched, and filtered as the current app's Job Sheet report (the days they were made on, status:
   * pending / complete / cancelled, the report's completed and deleted too), by paper, plant, or an order / ArtWork on it
   */
  async list(ctx: Ctx, asked: JobSheetListQuery, scope: DataScope = 'all', paging: Paging = parsePaging(asked)) {
    // The counts' views are the list's status words too (the shared counts contract): complete, with its Job Card or not yet
    const view = SHEET_VIEWS[String(asked.status)];
    const query = view ? { ...asked, status: 'complete', card: view } : asked;
    const where = and(this.listWhere(query, scope), oneOf(documents.status, statusesOf(query.status)));
    const rows = await ctx.tx.select({
      id: jobSheets.id, number: documents.number, status: documents.status, paperName: items.name, sheetQuantity: jobSheets.sheetQuantity, wastage: jobSheets.wastage,
      // ERPNext's Production Plan list: its Posting Date and its status
      postingDate: jobSheets.postingDate, planStatus: PLAN_STATUS_SQL,
      paperCut: jobSheets.paperCut, machineId: jobSheets.machineId, machineName: jobSheets.machineName, artworks: sql<number>`(select count(*)::int from job_sheet_rows r where r.sheet_id = ${qualified(jobSheets.id)})`,
      createdAt: jobSheets.createdAt, createdOn: localDayOf(jobSheets.createdAt, jobSheets.companyId), plantId: jobSheets.plantId,
      // The Job Sheet report's columns: its ArtWorks and SOBs, how many ArtWorks are approved of all, a Job Card made (not cancelled)
      artworkNumbers: sql<string[]>`array(select coalesce(nullif(o.artwork_number, ''), ad.number) from job_sheet_rows r join documents ad on ad.id = r.artwork_id join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(jobSheets.id)} order by r.line_no)`,
      // Row by row, as artworkNumbers: the two pair up
      sobNumbers: sql<string[]>`array(select sd.number from job_sheet_rows r join documents sd on sd.id = r.sob_id where r.sheet_id = ${qualified(jobSheets.id)} order by r.line_no)`,
      artworkStatus: sql<string>`(select count(*) filter (where ad.status = 'approved') || '/' || count(*) from job_sheet_rows r join documents ad on ad.id = r.artwork_id where r.sheet_id = ${qualified(jobSheets.id)})`,
      // Its artworks with the client (sent, or sent back for changes): the list's Job Card button says Approval Pending
      artworksWithClient: sql<number>`(select count(*)::int from job_sheet_rows r join documents ad on ad.id = r.artwork_id where r.sheet_id = ${qualified(jobSheets.id)} and ad.status in ('approval_pending', 'correction_required'))`,
      jobCardFlag: sql<string>`case when exists (select 1 from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${qualified(jobSheets.id)} and cd.status <> 'cancelled') then 'Done' else 'Pending' end`,
      // Its next step's facts (owner 2026-11-09, the list's Next step): its Job Card
      jobCardId: sql<string | null>`(select jc.id from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${qualified(jobSheets.id)} and cd.status <> 'cancelled' order by cd.created_at desc limit 1)`,
      jobCardNumber: sql<string | null>`(select cd.number from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${qualified(jobSheets.id)} and cd.status <> 'cancelled' order by cd.created_at desc limit 1)`,
      clientNames: sql<string[]>`array(select distinct c.name from job_sheet_rows r join orders_received o on o.id = r.order_id join clients c on c.id = o.client_id where r.sheet_id = ${qualified(jobSheets.id)} order by 1)`,
      // The Job Sheet report's Product Name (TEAM 2026-11-17): its products, each once, in row order
      productNames: sql<string[]>`array(select p.name from job_sheet_rows r join orders_received o on o.id = r.order_id join products p on p.id = o.product_id where r.sheet_id = ${qualified(jobSheets.id)} group by p.name order by min(r.line_no))`,
      // The Job Sheet list's columns from its orders: categories, paper types, GSMs, and a repeat job among them
      categoryNames: sql<string[]>`array(select distinct c.name from job_sheet_rows r join orders_received o on o.id = r.order_id join categories c on c.id = o.category_id where r.sheet_id = ${qualified(jobSheets.id)} order by 1)`,
      paperTypeNames: sql<string[]>`array(select distinct pt.name from job_sheet_rows r join orders_received o on o.id = r.order_id join paper_types pt on pt.id = o.paper_type_id where r.sheet_id = ${qualified(jobSheets.id)} order by 1)`,
      gsms: sql<number[]>`array(select distinct o.gsm from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(jobSheets.id)} and o.gsm is not null order by 1)`,
      repeatJob: sql<boolean>`exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(jobSheets.id)} and o.artwork_kind = 'repeat')`,
    }).from(jobSheets).innerJoin(documents, eq(documents.id, jobSheets.id)).innerJoin(items, eq(items.id, jobSheets.paperItemId)).where(where)
      .orderBy(...sortOf(query.sort, { number: documents.number, jobCardNo: documents.number, jobSheetNo: documents.number, date: documents.createdAt, paper: items.name, sheets: jobSheets.sheetQuantity, status: documents.status, createdAt: documents.createdAt, postingDate: jobSheets.postingDate }, [desc(documents.createdAt)]))
      .limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(jobSheets).innerJoin(documents, eq(documents.id, jobSheets.id))
      .innerJoin(items, eq(items.id, jobSheets.paperItemId)).where(where);
    return paged(rows.map((r) => ({ ...r, paperSheets: r.sheetQuantity > 0 ? paperSheetsOf(r) : 0 })), total, paging);
  }

  /** The list's counts per status (GET /admin/job-sheets/counts): the same query but its status */
  async counts(ctx: Ctx, query: JobSheetListQuery, scope: DataScope = 'all'): Promise<TabCounts> {
    const where = this.listWhere({ ...query, card: undefined }, scope);
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(jobSheets).innerJoin(documents, eq(documents.id, jobSheets.id))
      .innerJoin(items, eq(items.id, jobSheets.paperItemId)).where(where).groupBy(documents.status);
    const counts = statusCountsOf(rows, JOB_SHEET_TABS);
    // Complete ones split: a Job Card made from it, or not yet (the list's two tabs)
    const [split] = await ctx.tx.select({
      made: sql<number>`count(*) filter (where ${CARD_MADE})::int`, none: sql<number>`count(*) filter (where not ${CARD_MADE})::int`,
    }).from(jobSheets).innerJoin(documents, eq(documents.id, jobSheets.id)).innerJoin(items, eq(items.id, jobSheets.paperItemId))
      .where(and(where, eq(documents.status, 'complete')));
    return { ...counts, views: { ...counts.views, complete_no_card: split.none, card_made: split.made } };
  }

  /** The list's conditions but its status */
  private listWhere(query: JobSheetListQuery, scope: DataScope) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const orderIds = idsOf(query.orderId, 'order');
    const artworkIds = idsOf(query.artworkId, 'ArtWork');
    const categoryIds = idsOf(query.categoryId, 'category');
    const paperTypeIds = idsOf(query.paperTypeId, 'paper type');
    const planStatuses = this.planStatusesAsked(query.planStatus);
    return and(
      inScope(scope, jobSheets.companyId, jobSheets.plantId),
      oneOf(jobSheets.paperItemId, idsOf(query.paperItemId, 'paper')),
      oneOf(jobSheets.plantId, idsOf(query.plantId, 'plant')),
      orderIds.length ? sql`exists (select 1 from job_sheet_rows r where r.sheet_id = ${qualified(jobSheets.id)} and r.order_id in ${orderIds})` : undefined,
      artworkIds.length ? sql`exists (select 1 from job_sheet_rows r where r.sheet_id = ${qualified(jobSheets.id)} and r.artwork_id in ${artworkIds})` : undefined,
      categoryIds.length ? sql`exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(jobSheets.id)} and o.category_id in ${categoryIds})` : undefined,
      paperTypeIds.length ? sql`exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(jobSheets.id)} and o.paper_type_id in ${paperTypeIds})` : undefined,
      onLocalDays(jobSheets.createdAt, jobSheets.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, likeText(q)), ilike(items.name, likeText(q)), ilike(jobSheets.machineName, likeText(q)),
        sql`exists (select 1 from job_sheet_rows r join documents rd on rd.id in (r.artwork_id, r.sob_id, r.order_id) where r.sheet_id = ${qualified(jobSheets.id)} and rd.number ilike ${likeText(q)})`,
        // TEAM's Job Sheet list searched the client, product, category, paper type and its status too
        sql`exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id join clients c on c.id = o.client_id join products p on p.id = o.product_id
          left join categories cat on cat.id = o.category_id left join paper_types pt on pt.id = o.paper_type_id
          where r.sheet_id = ${qualified(jobSheets.id)} and (c.name ilike ${likeText(q)} or o.artwork_number ilike ${likeText(q)} or p.name ilike ${likeText(q)} or cat.name ilike ${likeText(q)} or pt.name ilike ${likeText(q)}))`,
        ilike(documents.status, likeText(q))) : undefined,
      query.card === 'made' ? CARD_MADE : query.card === 'none' ? sql`not ${CARD_MADE}` : undefined,
      planStatuses.length ? sql`${PLAN_STATUS_SQL} in ${planStatuses}` : undefined,
      query.hideClosed === true || query.hideClosed === 'true' ? sql`${PLAN_STATUS_SQL} <> 'Closed'` : undefined,
    );
  }

  /** The plan statuses a list asks (ERPNext's words, comma separated): an unknown word is refused, not ignored */
  private planStatusesAsked(raw: unknown): PlanStatus[] {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    return [...new Set(raw.split(',').map((w) => w.trim()).filter(Boolean).map((w) => {
      const s = planStatusAsked(w);
      if (!s) throw new DomainError(`"${w}" is not a plan status (one of: ${PLAN_STATUSES.join(', ')}, Not Started)`, 422);
      return s;
    }))];
  }
}
