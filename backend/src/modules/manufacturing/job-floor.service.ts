import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { paged, Paging } from '../../common/paging';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { companies, documents, items, jobCardOperations, jobCardReleases, jobCardRows, jobCards, machines, plants, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { JobCardService } from '../production/job-card.service';
import { JobReleaseService } from './job-release.service';
import { inBatches, JobScheduleService, ReadOpen } from './job-schedule.service';

/** The stages of a job on the manufacturing flow, in the order it goes through them */
const ACTIVE = ['open', 'released', 'in_production', 'produced'];
const unique = (list: string[]) => [...new Set(list)];
/** Every job still on its way comes at once: the figures at the head of the page count them; past this many the page says so */
const ACTIVE_LIMIT = 2000;

/**
 * The Jobs on Floor view (SAP: order information system; Dynamics 365: the production floor workspace): every job on the
 * manufacturing flow at a plant, read from its card and steps. Its list comes first, with fixed queries whatever the number
 * of jobs; what each open job waits for and what needs a planner's eye is asked apart, so the list stays quick.
 */
@Injectable()
export class JobFloorService {
  constructor(
    private readonly docs: DocumentService,
    private readonly cards: JobCardService,
    private readonly release: JobReleaseService,
    private readonly schedule: JobScheduleService,
  ) {}

  private onFlow(plantId: string) {
    return and(eq(jobCards.plantId, plantId), eq(jobCards.flow, 'manufacturing'));
  }

  /** A word of the job's number, customer, product, SOB or order */
  private search(q: string) {
    const like = likeText(q);
    return or(sql`${documents.number} ilike ${like}`, sql`exists (select 1 from ${jobCardRows} where ${jobCardRows.cardId} = ${jobCards.id}
      and (${jobCardRows.clientName} ilike ${like} or ${jobCardRows.productName} ilike ${like} or ${jobCardRows.sobNumber} ilike ${like} or ${jobCardRows.orderNumber} ilike ${like}))`);
  }

  /** How many jobs stand at each stage */
  private async counts(ctx: Ctx, plantId: string) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id))
      .where(and(this.onFlow(plantId), inArray(documents.status, [...ACTIVE, 'complete']))).groupBy(documents.status);
    return Object.fromEntries([...ACTIVE, 'complete'].map((s) => [s, rows.find((r) => r.status === s)?.n ?? 0]));
  }

  /** The jobs still on their way, all of them (their number is small), or the finished ones a page at a time */
  async list(ctx: Ctx, input: { plantId: string; finished?: boolean; q?: string }, asked: Paging) {
    const paging = input.finished ? asked : { page: 1, limit: ACTIVE_LIMIT, offset: 0 };
    const term = typeof input.q === 'string' ? input.q.trim().slice(0, 100) : '';
    const where = and(this.onFlow(input.plantId), inArray(documents.status, input.finished ? ['complete'] : ACTIVE), term ? this.search(term) : undefined);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(where);
    const heads = await ctx.tx.select({ id: jobCards.id, number: documents.number, status: documents.status, sheets: jobCards.sheetQuantity, paperSheets: jobCards.paperSheets, press: machines.name, createdAt: documents.createdAt, companyId: jobCards.companyId })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).leftJoin(machines, eq(machines.id, jobCards.machineId))
      .where(where).orderBy(desc(documents.createdAt), desc(documents.number)).limit(paging.limit).offset((paging.page - 1) * paging.limit);
    const ids = heads.map((h) => h.id);
    const rows = ids.length ? await ctx.tx.select().from(jobCardRows).where(inArray(jobCardRows.cardId, ids)).orderBy(asc(jobCardRows.lineNo)) : [];
    const steps = ids.length ? await ctx.tx.select({ op: jobCardOperations, machine: machines.name }).from(jobCardOperations).leftJoin(machines, eq(machines.id, jobCardOperations.machineId))
      .where(inArray(jobCardOperations.cardId, ids)).orderBy(asc(jobCardOperations.liveSeq)) : [];
    const [company] = heads.length ? await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, heads[0].companyId)) : [];
    const today = company ? localToday(company.timeZone) : '';
    return {
      counts: await this.counts(ctx, input.plantId),
      ...paged(heads.map(({ companyId: _c, ...h }) => {
        const own = rows.filter((r) => r.cardId === h.id);
        const ops = steps.filter((s) => s.op.cardId === h.id);
        const left = ops.filter((s) => ['planned', 'in_progress'].includes(s.op.status));
        const next = left[0];
        return {
          ...h, customers: unique(own.map((r) => r.clientName)), products: unique(own.map((r) => r.productName)), sobs: unique(own.map((r) => r.sobNumber)), orders: unique(own.map((r) => r.orderNumber)),
          pieces: own.reduce((t, r) => t + r.productionQty, 0),
          steps: { total: ops.length, planned: ops.filter((s) => s.op.plannedDay).length, done: ops.filter((s) => s.op.status === 'done').length, late: left.filter((s) => s.op.plannedDay && s.op.plannedDay < today).length },
          next: next ? { label: OPERATION_KINDS[next.op.operation as OperationKind].label, side: next.op.side, machine: next.machine, day: next.op.plannedDay } : null,
        };
      }), n, paging),
    };
  }

  /**
   * What each open job waits for, and the released jobs that need a planner's eye, as of now (SAP: an order's missing-parts
   * status, from its last check). The screens say when it was checked; a job's own page and a release itself check again
   */
  async signals(plantId: string, open: ReadOpen) {
    const jobs = await open((ctx) => ctx.tx.select({ id: jobCards.id }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(and(this.onFlow(plantId), eq(documents.status, 'open'))));
    const readiness = await inBatches(jobs, open, async (ctx, { id }) => {
      const check = await this.release.readyCheck(ctx, id);
      return { cardId: id, ready: !check.blocks.length, waitingFor: check.items.filter((i) => i.state === 'block').map((i) => ({ label: i.label, detail: i.detail })), warnings: check.warnings.length };
    });
    return { readiness, attention: await this.schedule.attention(plantId, open) };
  }

  /** One job as Manufacturing shows it: its figures, what it makes, the documents it came from, its release */
  async job(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    if (card.flow !== 'manufacturing') throw new DomainError(`${card.number} follows the classic flow: it is not on the floor`, 409);
    const [paper] = await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, card.paperItemId)).limit(1);
    const [press] = card.machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, card.machineId)).limit(1) : [];
    const [plant] = await ctx.tx.select({ name: plants.name }).from(plants).where(eq(plants.id, card.plantId)).limit(1);
    const [release] = await ctx.tx.select({ releasedAt: jobCardReleases.releasedAt, warningReason: jobCardReleases.warningReason, checks: jobCardReleases.checks, by: users.name }).from(jobCardReleases)
      .leftJoin(users, eq(users.id, jobCardReleases.releasedBy)).where(and(eq(jobCardReleases.cardId, id), isNull(jobCardReleases.unreleasedAt))).orderBy(desc(jobCardReleases.releasedAt)).limit(1);
    const flow = await this.docs.flow(ctx, id);
    const seen = new Set<string>();
    return {
      id, number: card.number, status: card.status, plant: plant?.name ?? null, sheets: card.sheetQuantity, wastage: card.wastage, paperSheets: card.paperSheets, paperCut: card.paperCut, paper: paper?.name ?? null, press: press?.name ?? null,
      sheetId: card.sheetId, sheetNumber: card.sheetNumber, createdAt: card.createdAt,
      rows: card.rows.map((r) => ({ sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber, client: r.clientName, product: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty })),
      documents: flow.filter((f) => !seen.has(f.id) && !!seen.add(f.id)).map((f) => ({ id: f.id, docType: f.docType, label: f.label, status: f.status, depth: f.depth })),
      release: release ?? null,
    };
  }
}
