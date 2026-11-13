import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { paged, Paging } from '../../common/paging';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { companies, documents, items, jobCardHolds, jobCardOperations, jobCardReleases, jobCardRows, jobCards, machines, plants, users } from '../../db/schema';
import { OPERATION_KINDS, OperationKind } from '../masters/domain/operations';
import { JobCardService } from '../production/job-card.service';
import { JobDemandService } from '../production/job-demand.service';
import { JOB_CARD_RUNNING } from '../production/production-types';
import { JobReleaseService } from './job-release.service';

/** The stages of a job, in the order it goes through them */
const ACTIVE: string[] = [...JOB_CARD_RUNNING];
const unique = (list: string[]) => [...new Set(list)];
/** Every job still on its way comes at once: the figures at the head of the page count them; past this many the page says so */
const ACTIVE_LIMIT = 2000;
/** The most jobs one collective release takes */
const RELEASE_AT_ONCE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A short read transaction, as the caller opens it */
export type ReadOpen = <T>(work: (ctx: Ctx) => Promise<T>) => Promise<T>;
const BATCH = 20;
const SIDE_BY_SIDE = 4;

/** Much reading job by job: in short transactions side by side, so a busy plant's check holds no connection for long */
export const inBatches = async <T, R>(list: T[], open: ReadOpen, work: (ctx: Ctx, item: T) => Promise<R>): Promise<R[]> => {
  const batches: T[][] = [];
  for (let i = 0; i < list.length; i += BATCH) batches.push(list.slice(i, i + BATCH));
  const out: R[][] = new Array(batches.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(SIDE_BY_SIDE, batches.length) }, async () => {
    while (next < batches.length) {
      const at = next;
      next += 1;
      out[at] = await open(async (ctx) => {
        const done: R[] = [];
        for (const item of batches[at]) done.push(await work(ctx, item));
        return done;
      });
    }
  }));
  return out.flat();
};

/**
 * The Jobs on Floor view (SAP: order information system; Dynamics 365: the production floor workspace): every job at a
 * plant, read from its card and steps. Its list comes first, with fixed queries whatever the number
 * of jobs; what each open job waits for and what needs a planner's eye is asked apart, so the list stays quick.
 */
@Injectable()
export class JobFloorService {
  constructor(
    private readonly docs: DocumentService,
    private readonly demand: JobDemandService,
    private readonly cards: JobCardService,
    private readonly release: JobReleaseService,
  ) {}

  /** The plant, to check who may see it */
  async plantOf(ctx: Ctx, plantId: unknown) {
    const [plant] = typeof plantId === 'string' && UUID.test(plantId) ? await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1) : [];
    if (!plant) throw new DomainError('Plant not found', 404);
    return plant;
  }

  private onFlow(plantId: string) {
    return eq(jobCards.plantId, plantId);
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
      .where(and(this.onFlow(plantId), inArray(documents.status, [...ACTIVE, 'complete', 'cancelled']))).groupBy(documents.status);
    return Object.fromEntries([...ACTIVE, 'complete', 'cancelled'].map((s) => [s, rows.find((r) => r.status === s)?.n ?? 0]));
  }

  /** The jobs still on their way, all of them (their number is small), or the finished or the cancelled ones a page at a time */
  async list(ctx: Ctx, input: { plantId: string; finished?: boolean; cancelled?: boolean; q?: string }, asked: Paging) {
    const done = input.finished || input.cancelled;
    // An export asks for everything: it is never cut to what a screen holds
    const paging = done || asked.limit > ACTIVE_LIMIT ? asked : { page: 1, limit: ACTIVE_LIMIT, offset: 0 };
    const term = typeof input.q === 'string' ? input.q.trim().slice(0, 100) : '';
    const where = and(this.onFlow(input.plantId), inArray(documents.status, input.cancelled ? ['cancelled'] : input.finished ? ['complete'] : ACTIVE), term ? this.search(term) : undefined);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(where);
    const heads = await ctx.tx.select({ id: jobCards.id, number: documents.number, status: documents.status, sheets: jobCards.sheetQuantity, paperSheets: jobCards.paperSheets, press: machines.name, createdAt: documents.createdAt, companyId: jobCards.companyId,
      // The Job Sheet it was made from (owner 2026-11-09: the one list of Job Cards shows it)
      sheetNumber: sql<string | null>`(select sd.number from documents sd where sd.id = ${jobCards.sheetId})` })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).leftJoin(machines, eq(machines.id, jobCards.machineId))
      .where(where).orderBy(desc(documents.createdAt), desc(documents.number)).limit(paging.limit).offset((paging.page - 1) * paging.limit);
    const ids = heads.map((h) => h.id);
    const rows = ids.length ? await ctx.tx.select().from(jobCardRows).where(inArray(jobCardRows.cardId, ids)).orderBy(asc(jobCardRows.lineNo)) : [];
    const steps = ids.length ? await ctx.tx.select({ op: jobCardOperations, machine: machines.name }).from(jobCardOperations).leftJoin(machines, eq(machines.id, jobCardOperations.machineId))
      .where(inArray(jobCardOperations.cardId, ids)).orderBy(asc(jobCardOperations.liveSeq)) : [];
    const [company] = heads.length ? await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, heads[0].companyId)) : [];
    const today = company ? localToday(company.timeZone) : '';
    const due = await this.cards.deliveryOf(ctx, ids);
    const holds = ids.length ? await ctx.tx.select({ cardId: jobCardHolds.cardId, reason: jobCardHolds.reason }).from(jobCardHolds).where(and(inArray(jobCardHolds.cardId, ids), isNull(jobCardHolds.resumedAt))) : [];
    return {
      counts: await this.counts(ctx, input.plantId),
      ...paged(heads.map(({ companyId: _c, ...h }) => {
        const own = rows.filter((r) => r.cardId === h.id);
        const ops = steps.filter((s) => s.op.cardId === h.id);
        const left = ops.filter((s) => ['planned', 'in_progress'].includes(s.op.status));
        const next = left[0];
        const deliveryDate = due.get(h.id) ?? null;
        return {
          ...h, deliveryDate, overdue: !!deliveryDate && deliveryDate < today && ACTIVE.slice(0, 3).includes(h.status), hold: holds.find((x) => x.cardId === h.id)?.reason ?? null, customers: unique(own.map((r) => r.clientName)), products: unique(own.map((r) => r.productName)), sobs: unique(own.map((r) => r.sobNumber)), orders: unique(own.map((r) => r.orderNumber)),
          pieces: own.reduce((t, r) => t + r.productionQty, 0),
          steps: { total: ops.length, planned: ops.filter((s) => s.op.plannedDay).length, done: ops.filter((s) => s.op.status === 'done').length, late: left.filter((s) => s.op.plannedDay && s.op.plannedDay < today).length },
          next: next ? { label: OPERATION_KINDS[next.op.operation as OperationKind].label, side: next.op.side, machine: next.machine, day: next.op.plannedDay } : null,
        };
      }), n, paging),
    };
  }

  /**
   * What each open job waits for, as of now (SAP: an order's missing-parts status, from its last check). The screens say
   * when it was checked; a job's own page and a release itself check again
   */
  async signals(plantId: string, open: ReadOpen) {
    const jobs = await open((ctx) => ctx.tx.select({ id: jobCards.id }).from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).where(and(this.onFlow(plantId), eq(documents.status, 'open'))));
    const readiness = await inBatches(jobs, open, async (ctx, { id }) => {
      try {
        const check = await this.release.readyCheck(ctx, id);
        return { cardId: id, ready: !check.blocks.length, waitingFor: check.items.filter((i) => i.state === 'block').map((i) => ({ label: i.label, detail: i.detail })), warnings: check.warnings.length };
      } catch (e) {
        // One job that can't be checked stays that job's: the list of the others still comes
        if (!(e instanceof DomainError)) throw e;
        return { cardId: id, ready: false, waitingFor: [{ label: 'Could not be checked', detail: e.message }], warnings: 0 };
      }
    });
    return { readiness };
  }

  /**
   * Several jobs released at one go (SAP: collective release), each on its own: its own check, its own transaction, so one
   * refused leaves the others released; the answer says what became of each. `open` opens a write transaction.
   */
  async releaseMany(input: { ids: unknown; reason?: unknown }, open: ReadOpen, idOf: (ctx: Ctx, id: string) => Promise<string>) {
    const ids = Array.isArray(input.ids) ? [...new Set(input.ids as string[])] : [];
    if (!ids.length) throw new DomainError('Choose the jobs to release', 422);
    if (ids.length > RELEASE_AT_ONCE) throw new DomainError(`At most ${RELEASE_AT_ONCE} jobs at one go`, 422);
    const out: { id: string; number: string | null; released: boolean; message: string | null }[] = [];
    for (const id of ids) {
      try {
        const number = await open(async (ctx) => {
          const uuid = await idOf(ctx, id);
          await this.release.release(ctx, uuid, { reason: input.reason });
          return (await this.cards.get(ctx, uuid)).number as string;
        });
        out.push({ id, number, released: true, message: null });
      } catch (e) {
        // A refusal stays this job's; anything else is a fault, not an answer
        if (!(e instanceof DomainError)) throw e;
        out.push({ id, number: null, released: false, message: (e as Error).message });
      }
    }
    return out;
  }

  /** The presses a job at this plant may print on (an open job made without one chooses it on its page); its own stays listed */
  private async pressesOf(ctx: Ctx, plantId: string, own: string | null) {
    const rows = await ctx.tx.select({ id: machines.id, name: machines.name, status: machines.status, outside: machines.outside, operationKinds: machines.operationKinds }).from(machines)
      .where(eq(machines.plantId, plantId)).orderBy(asc(machines.name));
    return rows.filter((m) => m.id === own || (m.status === 1 && !m.outside && m.operationKinds.includes('printing'))).map((m) => ({ id: m.id, name: m.name }));
  }

  /** One job as Manufacturing shows it: its figures, what it makes, the documents it came from, its release, its history */
  async job(ctx: Ctx, id: string) {
    const card = await this.cards.get(ctx, id);
    const [paper] = await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, card.paperItemId)).limit(1);
    const [press] = card.machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, card.machineId)).limit(1) : [];
    const [plant] = await ctx.tx.select({ name: plants.name }).from(plants).where(eq(plants.id, card.plantId)).limit(1);
    const [release] = await ctx.tx.select({ releasedAt: jobCardReleases.releasedAt, warningReason: jobCardReleases.warningReason, checks: jobCardReleases.checks, by: users.name }).from(jobCardReleases)
      .leftJoin(users, eq(users.id, jobCardReleases.releasedBy)).where(and(eq(jobCardReleases.cardId, id), isNull(jobCardReleases.unreleasedAt))).orderBy(desc(jobCardReleases.releasedAt)).limit(1);
    // The job's documents, with its demand: that follows the card and is not a step of its flow
    const demandId = await this.demand.idOf(ctx, id);
    const demandDoc = demandId ? await this.docs.get(ctx, demandId) : null;
    const flow = [...await this.docs.flow(ctx, id), ...(demandDoc ? [{ id: demandDoc.id, docType: demandDoc.docType, label: demandDoc.label, status: demandDoc.status, depth: 1 }] : [])] as Awaited<ReturnType<DocumentService['flow']>>;
    const seen = new Set<string>();
    const hold = await this.release.holdOf(ctx, id);
    const orders = await ctx.tx.execute<{ id: string; day: string }>(sql`select id, to_char(order_date + etc_days, 'YYYY-MM-DD') as day from orders_received where id in ${[...new Set(card.rows.map((r) => r.orderId))]}`);
    const dayOf = new Map(orders.rows.map((o) => [o.id, o.day]));
    return {
      hold, deliveryDate: (await this.cards.deliveryOf(ctx, [id])).get(id) ?? null,
      id, number: card.number, status: card.status, plant: plant?.name ?? null, sheets: card.sheetQuantity, wastage: card.wastage, paperSheets: card.paperSheets, paperCut: card.paperCut, paper: paper?.name ?? null, press: press?.name ?? null, pressId: card.machineId,
      sheetId: card.sheetId, sheetNumber: card.sheetNumber, createdAt: card.createdAt,
      rows: card.rows.map((r) => ({ sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber, client: r.clientName, product: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty, deliveryDate: dayOf.get(r.orderId) ?? null })),
      documents: flow.filter((f) => !seen.has(f.id) && !!seen.add(f.id)).map((f) => ({ id: f.id, docType: f.docType, label: f.label, status: f.status, depth: f.depth })),
      release: release ?? null,
      presses: await this.pressesOf(ctx, card.plantId, card.machineId),
      history: await this.release.historyOf(ctx, id),
    };
  }
}
