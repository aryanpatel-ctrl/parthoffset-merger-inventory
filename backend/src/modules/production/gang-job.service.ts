import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, ne, notExists, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { idOf, optionalText } from '../../common/fields';
import { paged, Paging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx } from '../../db/db.service';
import { approvalRequests, documents, gangJobs, jobCards, jobSheetRows, jobSheets, paperTypes } from '../../db/schema';
import { ItemsService } from '../masters/items.service';
import { MachinesService } from '../masters/machines.service';
import { operationsAsked } from '../masters/domain/operations';
import { OrdersService } from '../sales/orders.service';
import { SobService } from '../sales/sob.service';
import { GANGED_AS, gangChecks, GangFacts, gangFailures, GangSide, GJ, outputOf, PJC, streamOf } from './domain/gang-rules';
import { InkSide } from './domain/ink-rules';
import { JobSheetService } from './job-sheet.service';
import { ARTWORK_APPROVED, JC } from './production-types';
import { OperationTypesService } from '../masters/operation-types.service';

const SIDES: InkSide[] = ['front', 'back'];
const sideOf = (side: { colors?: Record<string, boolean>; pantoneInkIds?: string[] }) => ({ colours: side.colors ?? {}, spots: (side.pantoneInkIds ?? []).length });
const sidesAsked = (processSide: string | null): InkSide[] => (processSide === 'both' ? ['front', 'back'] : processSide === 'back' ? ['back'] : ['front']);

type Sheet = Awaited<ReturnType<JobSheetService['get']>>;
export type GangListQuery = { q?: string; status?: string; card?: string; sort?: string };
export const GANG_TABS = ['draft', 'pending_approval', 'approved', 'cancelled'] as const;
/** Its print run made (a Job Card of its sheet, not cancelled) */
const GANG_CARD_MADE = sql`exists (select 1 from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${gangJobs.sheetId} and cd.status <> 'cancelled')`;

/**
 * Gang Jobs (doc type GJ): the planning decision that the products on one complete Job Sheet can share one printing setup.
 * Made from a sheet of two or more products, checked (the seven of the final flow), sent for approval through the approval
 * rules (none set: approved as it is sent). Once sent, the sheet is linked to it and can't be reopened. A sheet of several
 * products makes its Job Card only from an approved Gang Job.
 */
@Injectable()
export class GangJobService {
  constructor(
    private readonly docs: DocumentService,
    private readonly workflow: WorkflowService,
    private readonly sheets: JobSheetService,
    private readonly sobs: SobService,
    private readonly orders: OrdersService,
    private readonly items: ItemsService,
    private readonly machines: MachinesService,
    private readonly opTypes: OperationTypesService,
  ) {}

  /** A Gang Job of this sheet that is not cancelled */
  private async liveOf(ctx: Ctx, sheetId: string) {
    const [live] = await ctx.tx.select({ id: gangJobs.id, number: documents.number, status: documents.status }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id))
      .where(and(eq(gangJobs.sheetId, sheetId), ne(documents.status, 'cancelled'))).limit(1);
    return live ?? null;
  }

  /** The approved Gang Job a sheet's Job Card is made from; a sheet of one product needs none */
  async forJobCard(ctx: Ctx, sheet: Pick<Sheet, 'id' | 'number' | 'rows'>, what: string) {
    if (sheet.rows.length < 2) return null;
    const live = await this.liveOf(ctx, sheet.id);
    if (live?.status === 'approved') return live;
    throw new DomainError(`${what}: it gangs ${sheet.rows.length} products, and ${live ? `Gang Job ${live.number} is ${live.status.replace(/_/g, ' ')}` : 'has no Gang Job'}. Its approved Gang Job comes first`, 409);
  }

  /** A new Gang Job of a complete sheet of two or more products, taking its number: the job keeps one number */
  async create(ctx: Ctx, input: { jobSheetId?: string; notes?: unknown }) {
    const sheet = await this.sheets.locked(ctx, idOf(input.jobSheetId, 'Job Sheet'));
    if (sheet.status !== 'complete') throw new DomainError(`${sheet.number} is ${sheet.status}: a Gang Job is made from a complete Job Sheet`, 409);
    if (sheet.rows.length < 2) throw new DomainError(`${sheet.number} has one product: it needs no Gang Job`, 422);
    const card = (await this.docs.flow(ctx, sheet.id)).find((f) => f.depth === 1 && f.docType === JC && f.status !== 'cancelled');
    if (card) throw new DomainError(`${sheet.number} already has Job Card ${card.label}: a Gang Job comes before it`, 409);
    const live = await this.liveOf(ctx, sheet.id);
    if (live) throw new DomainError(`${sheet.number} already has Gang Job ${live.number} (${live.status.replace(/_/g, ' ')})`, 409);
    const id = randomUUID();
    const typed = !/^JS-\d{4}-\d+$/.test(sheet.number);
    const earlier = (await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(gangJobs).where(eq(gangJobs.sheetId, sheet.id)))[0].n;
    await this.docs.register(ctx, { id, docType: GJ, companyId: sheet.companyId, plantId: sheet.plantId, number: typed ? `GJ-${sheet.number}${earlier ? `-${earlier + 1}` : ''}` : undefined });
    await ctx.tx.insert(gangJobs).values({ id, tenantId: ctx.tenantId, companyId: sheet.companyId, plantId: sheet.plantId, sheetId: sheet.id, notes: optionalText(input.notes, 'Notes', 2000), createdBy: ctx.userId });
    return this.get(ctx, id);
  }

  /** The sheet's facts as the checks read them, and each product's stream */
  private async factsOf(ctx: Ctx, sheet: Sheet) {
    const kinds = await this.opTypes.catalogue(ctx);
    const paper = await this.items.get(ctx, sheet.paperItemId);
    const a = paper.attributes as { widthIn?: number; lengthIn?: number; gsm?: number };
    const processes = [];
    const rows: GangFacts['rows'] = [];
    const streams = [];
    for (const r of sheet.rows) {
      const sob = await this.sobs.get(ctx, r.sobId);
      const order = await this.orders.get(ctx, r.orderId);
      const process = { sobId: r.sobId, sobNumber: sob.number as string, processSide: sob.processSide, front: sob.front, back: sob.back, finishing: sob as unknown as Record<string, unknown> };
      processes.push(process);
      const [type] = order.paperTypeId ? await ctx.tx.select({ name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, order.paperTypeId)).limit(1) : [];
      const sides = sidesAsked(sob.processSide);
      rows.push({
        orderNumber: r.orderNumber, productName: r.productName, artworkNumber: r.artworkNumber, artworkApproved: r.artworkStatus === ARTWORK_APPROVED, revisionMoved: r.artworkVersion !== null && r.artworkVersion !== r.artworkCurrentVersion,
        gsm: order.gsm, paperType: type?.name ?? null, ups: r.ups, productionQty: r.productionQty, sides,
        colours: Object.fromEntries(sides.map((s) => [s, sideOf(sob[s]).colours])), spots: Math.max(...sides.map((s) => sideOf(sob[s]).spots)),
        separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn, separatedSheetsPerParent: r.separatedSheetsPerParent,
      });
      const asked = operationsAsked({ paperCut: 1, sobs: [process] }, kinds).operations.map((o) => o.operation);
      streams.push({ orderNumber: r.orderNumber, productName: r.productName, artworkNumber: r.artworkNumber, ups: r.ups, productionQty: r.productionQty, outputQty: outputOf(sheet.sheetQuantity, r.ups), steps: streamOf(asked, kinds) });
    }
    const machine = sheet.machineId ? await this.machines.get(ctx, sheet.machineId) : null;
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const sides: GangSide[] = [];
    for (const side of SIDES) {
      const ink = side === 'front' ? sheet.frontInk : sheet.backInk;
      if (ink) sides.push({ side, plates: ink.plates, page: ink.pageWidthIn && ink.pageLengthIn ? { widthIn: ink.pageWidthIn, lengthIn: ink.pageLengthIn } : null, warnings: ink.warnings as string[] });
    }
    const facts: GangFacts = {
      paperName: paper.name, size: a.widthIn && a.lengthIn ? { widthIn: a.widthIn, lengthIn: a.lengthIn } : null, gsm: a.gsm ?? null, paperCut: sheet.paperCut, sheetQuantity: sheet.sheetQuantity,
      machine: machine ? { name: machine.name, maxColours: num(machine.maxColours), maxLengthIn: num(machine.maxSheetLengthIn), maxWidthIn: num(machine.maxSheetWidthIn), minLengthIn: num(machine.minSheetLengthIn), minWidthIn: num(machine.minSheetWidthIn) } : null,
      sides, rows, clashes: operationsAsked({ paperCut: sheet.paperCut, sobs: processes }, kinds).clashes,
    };
    return { facts, streams };
  }

  /** Locked: steps on it are taken one at a time */
  private async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from gang_jobs where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Gang Job not found', 404);
    return this.get(ctx, id);
  }

  /** Sent for approval while its sheet is complete and no check fails. No approval rule: approved as it is sent */
  async submit(ctx: Ctx, id: string) {
    const job = await this.locked(ctx, id);
    if (job.status !== 'draft') throw new DomainError(`${job.number} is ${job.status.replace(/_/g, ' ')}: only a draft goes for approval`, 409);
    const sheet = await this.sheets.locked(ctx, job.sheetId);
    if (sheet.status !== 'complete') throw new DomainError(`${sheet.number} is ${sheet.status}: complete the Job Sheet first`, 409);
    const { facts } = await this.factsOf(ctx, sheet);
    const checks = gangChecks(facts);
    const failed = gangFailures(checks);
    if (failed.length) throw new DomainError(`${job.number} can't go for approval. ${failed.join(' ')}`, 422);
    await ctx.tx.update(gangJobs).set({ checks, sheetRevision: sheet.revision, updatedAt: new Date() }).where(eq(gangJobs.id, id));
    await this.docs.link(ctx, { fromId: sheet.id, toId: id, relation: GANGED_AS });
    await this.workflow.submit(ctx, { docId: id, amount: null });
    return this.settled(ctx, id);
  }

  /** What follows a step: the approval kept, or the sheet let go once it is back to draft */
  private async settled(ctx: Ctx, id: string) {
    const job = await this.get(ctx, id);
    if (job.status === 'approved' && !job.approvedAt) await ctx.tx.update(gangJobs).set({ approvedBy: ctx.userId, approvedAt: new Date(), updatedAt: new Date() }).where(eq(gangJobs.id, id));
    if (job.status === 'draft') await this.letGo(ctx, job.sheetId, id);
    return this.get(ctx, id);
  }

  private async letGo(ctx: Ctx, sheetId: string, id: string) {
    await this.docs.unlink(ctx, { fromId: sheetId, toId: id, relation: GANGED_AS });
    await ctx.tx.update(gangJobs).set({ checks: null, sheetRevision: null, updatedAt: new Date() }).where(eq(gangJobs.id, id));
  }

  /** An approver's decision; rejected, it is a draft again and its sheet may change */
  async decide(ctx: Ctx, actor: Principal, id: string, decision: 'approve' | 'reject', comment?: string) {
    const job = await this.locked(ctx, id);
    const [request] = await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.docId, id), eq(approvalRequests.status, 'pending'))).limit(1);
    if (!request) throw new DomainError(`${job.number} is ${job.status.replace(/_/g, ' ')}: it is not waiting for approval`, 409);
    await this.workflow.decide(ctx, actor, { requestId: request.id, decision, comment });
    return this.settled(ctx, id);
  }

  /**
   * Its Job Sheet reopened (JobSheetHooks): a Gang Job waiting for approval or approved goes back to draft, its checks
   * and approval let go; checked and approved again once the sheet is complete. A draft stays as it is
   */
  async sheetReopened(ctx: Ctx, e: { sheetId: string; sheetNumber: string; reason: string | null }) {
    const live = await this.liveOf(ctx, e.sheetId);
    if (!live || (live.status !== 'approved' && live.status !== 'pending_approval')) return;
    if (live.status === 'pending_approval') await this.workflow.withdraw(ctx, live.id);
    await this.docs.transition(ctx, { id: live.id, action: 'sheet_reopened', reason: `${e.sheetNumber} reopened${e.reason ? ` (${e.reason})` : ''}: approve it again after the change` });
    await ctx.tx.update(gangJobs).set({ approvedBy: null, approvedAt: null, updatedAt: new Date() }).where(eq(gangJobs.id, live.id));
    await this.letGo(ctx, e.sheetId, live.id);
  }

  /** Back from waiting for approval */
  async recall(ctx: Ctx, id: string) {
    await this.locked(ctx, id);
    await this.workflow.withdraw(ctx, id);
    await this.docs.transition(ctx, { id, action: 'recall' });
    return this.settled(ctx, id);
  }

  /** Cancelled with a reason, once no Job Card made from it is open: its sheet may then be reopened */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const job = await this.locked(ctx, id);
    if (job.status === 'pending_approval') await this.workflow.withdraw(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(gangJobs).set({ cancelReason: reason, updatedAt: new Date() }).where(eq(gangJobs.id, id));
    if (job.status !== 'draft') await this.docs.unlink(ctx, { fromId: job.sheetId, toId: id, relation: GANGED_AS });
    return this.get(ctx, id);
  }

  /** It with its sheet's products and streams. Its checks: live on a draft, as they stood once it was sent */
  async get(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select().from(gangJobs).where(eq(gangJobs.id, id)).limit(1);
    if (!h) throw new DomainError('Gang Job not found', 404);
    const doc = await this.docs.get(ctx, id);
    const sheet = await this.sheets.get(ctx, h.sheetId);
    const { facts, streams } = await this.factsOf(ctx, sheet);
    const { tenantId: _t, ...rest } = h;
    const flow = (await this.docs.flow(ctx, id)).filter((f) => f.depth === 1 && f.status !== 'cancelled');
    const cards = flow.filter((f) => f.docType === JC).map((f) => ({ id: f.id, number: f.label, status: f.status }));
    const productCards = flow.filter((f) => f.docType === PJC).map((f) => ({ id: f.id, number: f.label })).sort((a, b) => a.number.localeCompare(b.number));
    return {
      ...rest, number: doc.label as string, status: doc.status, sheetNumber: sheet.number, sheetStatus: sheet.status, paperName: sheet.paperName, machineName: sheet.machineName, paperCut: sheet.paperCut,
      sheetQuantity: sheet.sheetQuantity, wastage: sheet.wastage, paperSheets: sheet.paperSheets, streams, cards, productCards,
      checks: h.checks ?? gangChecks(facts),
      frontPdf: sheet.frontInk ? { fileName: sheet.frontInk.fileName, sha256: sheet.frontInk.sha256 } : null, backPdf: sheet.backInk ? { fileName: sheet.backInk.fileName, sha256: sheet.backInk.sha256 } : null,
    };
  }

  /** The list's conditions but its status: its words (its number, its sheet's) and, for an approved one, whether its Job Cards are made */
  private listWhere(query: GangListQuery) {
    const words = typeof query.q === 'string' ? query.q.trim() : '';
    const sheetDoc = sql`(select d.number from documents d where d.id = ${gangJobs.sheetId})`;
    return and(
      words ? or(ilike(documents.number, likeText(words)), sql`${sheetDoc} ilike ${likeText(words)}`) : undefined,
      query.card === 'made' ? GANG_CARD_MADE : query.card === 'none' ? sql`not ${GANG_CARD_MADE}` : undefined,
    );
  }

  /**
   * The Gang Jobs list (owner 2026-11-09: at a glance, its next step): its sheet, clients and products, and the print run
   * made from it once approved. ?status=draft|pending_approval|approved|cancelled, ?card=made|none, ?q= its or its sheet's number
   */
  async list(ctx: Ctx, asked: GangListQuery, paging: Paging) {
    // The counts' views are the list's status words too: approved, with its Job Cards or not yet
    const view = ({ approved_no_card: 'none', card_made: 'made' } as Record<string, string>)[String(asked.status)];
    const query = view ? { ...asked, status: 'approved', card: view } : asked;
    const sheetDoc = sql`(select d.number from documents d where d.id = ${gangJobs.sheetId})`;
    const where = and(query.status ? inArray(documents.status, String(query.status).split(',').map((x) => x.trim()).filter(Boolean)) : undefined, this.listWhere(query));
    const printRun = (col: 'id' | 'number') => sql`(select ${sql.raw(col === 'id' ? 'jc.id' : 'cd.number')} from job_cards jc join documents cd on cd.id = jc.id where jc.sheet_id = ${gangJobs.sheetId} and cd.status <> 'cancelled' order by cd.created_at desc limit 1)`;
    const rows = await ctx.tx.select({
      id: gangJobs.id, number: documents.number, status: documents.status, sheetId: gangJobs.sheetId, sheetNumber: sql<string>`${sheetDoc}`, createdAt: gangJobs.createdAt, approvedAt: gangJobs.approvedAt,
      products: sql<number>`(select count(*)::int from job_sheet_rows r where r.sheet_id = ${gangJobs.sheetId})`,
      clientNames: sql<string[]>`array(select distinct c.name from job_sheet_rows r join orders_received o on o.id = r.order_id join clients c on c.id = o.client_id where r.sheet_id = ${gangJobs.sheetId} order by 1)`,
      productNames: sql<string[]>`array(select p.name from job_sheet_rows r join orders_received o on o.id = r.order_id join products p on p.id = o.product_id where r.sheet_id = ${gangJobs.sheetId} order by r.line_no)`,
      printRunId: sql<string | null>`${printRun('id')}`, printRunNumber: sql<string | null>`${printRun('number')}`,
      cancelReason: gangJobs.cancelReason,
    }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id)).where(where)
      .orderBy(...sortOf(query.sort, { number: documents.number, sheet: sheetDoc, status: documents.status, createdAt: gangJobs.createdAt }, [desc(gangJobs.createdAt)])).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id)).where(where);
    return paged(rows, total, paging);
  }

  /** The list's tab counts: per status, and the approved split by whether their Job Cards are made */
  async counts(ctx: Ctx, query: GangListQuery): Promise<TabCounts> {
    const where = this.listWhere({ q: query.q });
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id)).where(where).groupBy(documents.status);
    const counts = statusCountsOf(rows, GANG_TABS);
    const [split] = await ctx.tx.select({ made: sql<number>`count(*) filter (where ${GANG_CARD_MADE})::int`, none: sql<number>`count(*) filter (where not ${GANG_CARD_MADE})::int` })
      .from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id)).where(and(where, eq(documents.status, 'approved')));
    return { ...counts, views: { approved_no_card: split.none, card_made: split.made } };
  }

  /** Complete sheets of two or more products with no live Gang Job or Job Card: what one can be made from */
  async candidates(ctx: Ctx) {
    const made = ctx.tx.select({ id: gangJobs.id }).from(gangJobs).innerJoin(documents, eq(documents.id, gangJobs.id)).where(and(eq(gangJobs.sheetId, jobSheets.id), ne(documents.status, 'cancelled')));
    const carded = ctx.tx.select({ id: jobCards.id }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(and(eq(jobCards.sheetId, jobSheets.id), ne(documents.status, 'cancelled')));
    const rows = await ctx.tx.select({ id: jobSheets.id, number: documents.number, products: sql<number>`(select count(*)::int from job_sheet_rows r where r.sheet_id = ${jobSheets.id})` }).from(jobSheets)
      .innerJoin(documents, eq(documents.id, jobSheets.id)).where(and(eq(documents.status, 'complete'), notExists(made), notExists(carded), inArray(jobSheets.id, ctx.tx.select({ id: jobSheetRows.sheetId }).from(jobSheetRows).groupBy(jobSheetRows.sheetId).having(sql`count(*) > 1`))))
      .orderBy(desc(jobSheets.createdAt)).limit(50);
    return rows;
  }
}

