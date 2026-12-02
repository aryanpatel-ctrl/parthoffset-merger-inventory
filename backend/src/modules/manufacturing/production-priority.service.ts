import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql, TransactionRollbackError } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { endOfLocalDay } from '../../common/local-dates';
import { qualified } from '../../db/sql-helpers';
import type { Ctx } from '../../db/db.service';
import { companies, documents, jobCards, machines, operationCards, operationCardTimers, plants } from '../../db/schema';
import { OperationTypesService } from '../masters/operation-types.service';
import { JobCardService } from '../production/job-card.service';
import { checkQueueOrder, PRIORITY_LABEL, priorityOf, priorityWeight, queueOrder, type Priority, type QueueCard } from './domain/queue-order';
import { MachinePlanningService, PLAN_ON_SUBMIT } from './machine-planning.service';
import { LIVE_CARD } from './operation-card.service';

/** A preview's work is thrown away with this (its savepoint rolled back) */
class Preview extends Error {}

const reasonOf = (v: unknown, what: string) => {
  const s = String(v ?? '').trim();
  if (s.length < 5) throw new DomainError(`Say why ${what} (at least 5 characters)`, 422);
  if (s.length > 500) throw new DomainError('The reason is at most 500 characters', 422);
  return s;
};

export interface JobImpact {
  id: string; number: string; priority: Priority; due: string | null;
  endBefore: Date | null; endAfter: Date | null; movedMinutes: number | null; lateBefore: boolean; lateAfter: boolean; isThis: boolean;
}

/**
 * The floor's priorities (owner 2026-12-02: "a client asks it urgent: do it first, carefully, every Work Order's
 * delivery date in view"): a Work Order's priority, set with why (and the machines planned again with it first, its
 * effect on every other job shown before anything moves); a machine's queue put in the planner's order (dragged on the
 * Plant Floor) within the rules of queue-order; a card moved to another machine that does its process
 */
@Injectable()
export class ProductionPriorityService {
  constructor(
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly planning: MachinePlanningService,
    private readonly cards: JobCardService,
    private readonly opTypes: OperationTypesService,
  ) {}

  private async jobOf(ctx: Ctx, id: string) {
    const [j] = await ctx.tx.select({ id: jobCards.id, number: documents.number, status: documents.status, priority: jobCards.priority, plantId: jobCards.plantId, companyId: jobCards.companyId, end: jobCards.plannedEndDate, timeZone: companies.timeZone })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).innerJoin(plants, eq(plants.id, jobCards.plantId)).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(eq(jobCards.id, id)).limit(1);
    if (!j) throw new DomainError('Work Order not found', 404);
    return j;
  }

  /** Each job's delivery date (its orders' earliest) and priority, read at once */
  private async factsOfJobs(ctx: Ctx, ids: string[]) {
    if (!ids.length) return new Map<string, { number: string; priority: Priority; due: string | null; end: Date | null; tz: string }>();
    const due = await this.cards.deliveryOf(ctx, ids);
    const rows = await ctx.tx.select({ id: jobCards.id, number: documents.number, priority: jobCards.priority, end: jobCards.plannedEndDate, tz: companies.timeZone })
      .from(jobCards).innerJoin(documents, eq(documents.id, jobCards.id)).innerJoin(plants, eq(plants.id, jobCards.plantId)).innerJoin(companies, eq(companies.id, plants.companyId))
      .where(inArray(jobCards.id, ids));
    return new Map(rows.map((r) => [r.id, { number: r.number as string, priority: r.priority as Priority, due: due.get(r.id) ?? null, end: r.end, tz: r.tz }]));
  }

  private late(end: Date | null, due: string | null, tz: string) {
    return !!end && !!due && end.getTime() > endOfLocalDay(due, tz).getTime();
  }

  /**
   * A Work Order's priority set, with why; `replan`: its machines planned again with it first (it in production, the
   * plant planning on capacity). `preview`: the same done and thrown away, its effect returned (nothing moves)
   */
  async setPriority(ctx: Ctx, jobId: string, input: { priority?: unknown; reason?: unknown; replan?: boolean; preview?: boolean }) {
    const job = await this.jobOf(ctx, jobId);
    if (['completed', 'closed', 'cancelled'].includes(job.status)) throw new DomainError(`${job.number} is ${job.status}: its priority changes no more`, 409);
    const priority = priorityOf(input.priority);
    const reason = reasonOf(input.reason, `${job.number}'s priority changes`);
    const inProduction = ['not_started', 'in_process'].includes(job.status);
    const planningOn = (await this.settings.get<boolean>(ctx, PLAN_ON_SUBMIT, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    const replan = !!input.replan && inProduction && planningOn;
    const why = !input.replan ? null : !inProduction ? `${job.number} is not in production yet: its steps are booked when it is sent` : !planningOn ? 'Capacity planning is off at the plant: the queues put it first, nothing is booked' : null;

    const work = async (c: Ctx) => {
      await this.cards.setPriority(c, jobId, { priority, reason });
      if (!replan) return { jobs: [] as JobImpact[], note: why };
      const plan = await this.planning.replanFirst(c, jobId, async (others) => {
        const facts = await this.factsOfJobs(c, others.map((o) => o.id));
        return [...others].sort((a, b) => {
          const fa = facts.get(a.id);
          const fb = facts.get(b.id);
          return priorityWeight(fa?.priority) - priorityWeight(fb?.priority)
            || (fa?.due ?? '9999').localeCompare(fb?.due ?? '9999')
            || (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity);
        }).map((o) => o.id);
      });
      if (!plan.planned) return { jobs: [] as JobImpact[], note: `${job.number}: ${plan.why}` };
      const after = await this.factsOfJobs(c, plan.jobs);
      const jobs: JobImpact[] = plan.jobs.map((id) => {
        const f = after.get(id);
        const endBefore = plan.before.get(id) ?? null;
        const endAfter = f?.end ?? null;
        return {
          id, number: f?.number ?? '', priority: f?.priority ?? 'normal', due: f?.due ?? null, endBefore, endAfter,
          movedMinutes: endBefore && endAfter ? Math.round((endAfter.getTime() - endBefore.getTime()) / 60000) : null,
          lateBefore: this.late(endBefore, f?.due ?? null, f?.tz ?? job.timeZone), lateAfter: this.late(endAfter, f?.due ?? null, f?.tz ?? job.timeZone), isThis: id === jobId,
        };
      });
      return { jobs, note: null };
    };

    const head = { jobId, number: job.number, from: job.priority, to: priority, replanned: replan };
    if (input.preview) {
      let result: Awaited<ReturnType<typeof work>> | null = null;
      try {
        await ctx.tx.transaction(async (sp) => {
          result = await work({ ...ctx, tx: sp } as Ctx);
          throw new Preview();
        });
      } catch (e) {
        if (!(e instanceof Preview) && !(e instanceof TransactionRollbackError)) throw e;
      }
      return { ...head, preview: true, ...(result as unknown as Awaited<ReturnType<typeof work>>) };
    }
    const done = await work(ctx);
    await this.audit.record(ctx, {
      docType: 'JC', docId: jobId, action: 'update', reason,
      changes: [
        ...(job.priority === priority ? [] : [{ field: 'Priority', from: PRIORITY_LABEL[priorityOf(job.priority)], to: PRIORITY_LABEL[priority] }]),
        ...(replan ? [{ field: 'Machines', from: 'as booked', to: `planned again with ${job.number} first` }] : []),
      ],
    });
    await this.cards.planChanged(ctx, jobId);
    return { ...head, preview: false, ...done };
  }

  /** A machine's live cards as its queue sees them (each with its job's priority and delivery date), in the queue's order */
  async queueOf(ctx: Ctx, machineId: string) {
    const kinds = await this.opTypes.catalogue(ctx);
    const rows = await ctx.tx.select({
      id: operationCards.id, number: documents.number, status: documents.status, jobId: operationCards.cardId, seq: operationCards.seq, operation: operationCards.operation,
      rank: operationCards.queueRank, plannedStart: operationCards.plannedStart, createdAt: documents.createdAt,
      jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`,
      priority: sql<string>`(select priority from job_cards j where j.id = ${qualified(operationCards.cardId)})`,
    }).from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id))
      .where(and(eq(operationCards.machineId, machineId), inArray(documents.status, LIVE_CARD),
        sql`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)}) in ('not_started', 'in_process', 'stopped')`));
    const ids = rows.map((r) => r.id);
    const running = new Set(ids.length ? (await ctx.tx.select({ opcId: operationCardTimers.opcId }).from(operationCardTimers).where(and(inArray(operationCardTimers.opcId, ids), isNull(operationCardTimers.endedAt)))).map((t) => t.opcId) : []);
    const due = await this.cards.deliveryOf(ctx, [...new Set(rows.map((r) => r.jobId))]);
    const cards: QueueCard[] = rows.map((r) => ({
      id: r.id, number: r.number as string, jobId: r.jobId, jobNumber: r.jobNumber, seq: r.seq, operation: kinds.label(r.operation), priority: r.priority ?? 'normal',
      running: running.has(r.id), started: r.status !== 'open', rank: r.rank, due: due.get(r.jobId) ?? null, plannedStart: r.plannedStart, createdAt: r.createdAt,
    }));
    return queueOrder(cards);
  }

  private async machineOf(ctx: Ctx, machineId: string) {
    const [m] = await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId, status: machines.status, outside: machines.outside, placeKind: machines.placeKind, operationKinds: machines.operationKinds })
      .from(machines).where(eq(machines.id, machineId)).limit(1);
    if (!m) throw new DomainError('Machine not found', 404);
    return m;
  }

  /** A machine's queue put in the planner's order (the Plant Floor's drag), with why; refused by the queue's rules */
  async reorderQueue(ctx: Ctx, machineId: string, input: { order?: unknown; moved?: unknown; reason?: unknown }) {
    const machine = await this.machineOf(ctx, machineId);
    await ctx.tx.execute(sql`select id from machines where id = ${machineId} for update`);
    const order = Array.isArray(input.order) ? input.order.map(String) : [];
    const moved = String(input.moved ?? '');
    const current = await this.queueOf(ctx, machineId);
    const card = current.find((c) => c.id === moved);
    if (!card) throw new DomainError('That card is not in this machine\'s queue: read the page again', 409);
    const reason = reasonOf(input.reason, `${card.number} moves`);
    const ranks = checkQueueOrder(current, order, moved);
    const was = current.findIndex((c) => c.id === moved);
    const now = order.indexOf(moved);
    if (was === now) return { machineId, queue: current };
    for (const c of current) {
      const rank = ranks.get(c.id) as number;
      await ctx.tx.update(operationCards).set(c.id === moved ? { queueRank: rank, queueMovedBy: ctx.userId, queueMovedAt: new Date(), queueNote: reason } : { queueRank: rank })
        .where(eq(operationCards.id, c.id));
    }
    await this.audit.record(ctx, { docType: 'OPC', docId: moved, action: 'update', reason, changes: [{ field: `Place in ${machine.name}'s queue`, from: was + 1, to: now + 1 }] });
    return { machineId, queue: await this.queueOf(ctx, machineId) };
  }

  /**
   * A card not started moved to another machine of its plant that does its process (the Plant Floor's drag to another
   * column), with why; its job's steps not started booked again (capacity planning on). `before`: the card it goes
   * before in the new machine's queue (refused by the queue's rules: it takes the queue's own place, said in `note`)
   */
  async moveToMachine(ctx: Ctx, opcId: string, input: { machineId?: unknown; before?: unknown; reason?: unknown }) {
    const kinds = await this.opTypes.catalogue(ctx);
    const [c] = await ctx.tx.select({ op: operationCards, number: documents.number, status: documents.status, jobNumber: sql<string>`(select number from documents jd where jd.id = ${qualified(operationCards.cardId)})`, jobStatus: sql<string>`(select status from documents jd where jd.id = ${qualified(operationCards.cardId)})` })
      .from(operationCards).innerJoin(documents, eq(documents.id, operationCards.id)).where(eq(operationCards.id, opcId)).limit(1);
    if (!c) throw new DomainError('Operation Card not found', 404);
    const label = kinds.label(c.op.operation);
    const target = await this.machineOf(ctx, String(input.machineId ?? ''));
    if (c.op.machineId === target.id) throw new DomainError(`${c.number} is on ${target.name} already`, 409);
    if (c.status !== 'open') throw new DomainError(`${c.number} has started on its machine: it is finished there (or Pause and reverse its entries first)`, 409);
    const [timer] = await ctx.tx.select({ id: operationCardTimers.id }).from(operationCardTimers).where(and(eq(operationCardTimers.opcId, opcId), isNull(operationCardTimers.endedAt))).limit(1);
    if (timer) throw new DomainError(`${c.number} runs on its machine now: it can't move`, 409);
    if (c.op.outside) throw new DomainError(`${c.number} is done outside (job work): its job worker is chosen on its Subcontracting Order`, 409);
    if (target.status !== 1 || target.outside || target.placeKind === 'job_worker') throw new DomainError(`${target.name} is not an active machine of the plant`, 422);
    if (target.plantId !== c.op.plantId) throw new DomainError(`${target.name} is at another plant`, 422);
    if (!target.operationKinds.includes(c.op.operation)) throw new DomainError(`${target.name} does not do ${label} (its Processes It Does, on the Machine master)`, 422);
    const reason = reasonOf(input.reason, `${c.number} moves to ${target.name}`);
    const [from] = c.op.machineId ? await ctx.tx.select({ name: machines.name }).from(machines).where(eq(machines.id, c.op.machineId)).limit(1) : [];
    await ctx.tx.update(operationCards).set({ machineId: target.id, machineTypeId: null, queueRank: null, queueMovedBy: ctx.userId, queueMovedAt: new Date(), queueNote: reason }).where(eq(operationCards.id, opcId));
    // Booked again on its new machine with the job's other steps not started (capacity planning on); else unbooked
    const [job] = await ctx.tx.select({ companyId: jobCards.companyId, plantId: jobCards.plantId }).from(jobCards).where(eq(jobCards.id, c.op.cardId)).limit(1);
    const planningOn = (await this.settings.get<boolean>(ctx, PLAN_ON_SUBMIT, { companyId: job.companyId, plantId: job.plantId })).value !== false;
    if (planningOn && ['not_started', 'in_process'].includes(c.jobStatus)) await this.planning.planJob(ctx, c.op.cardId);
    else await this.planning.unbookOpen(ctx, c.op.cardId);
    await this.audit.record(ctx, { docType: 'OPC', docId: opcId, action: 'update', reason, changes: [{ field: 'Workstation', from: from?.name ?? '-', to: target.name }] });
    await this.cards.planChanged(ctx, c.op.cardId);
    // Its place on the new machine: before the card asked, if the queue's rules allow
    let note: string | null = null;
    const before = input.before ? String(input.before) : null;
    if (before) {
      const queue = await this.queueOf(ctx, target.id);
      const ids = queue.map((q) => q.id).filter((id) => id !== opcId);
      const at = ids.indexOf(before);
      if (at >= 0) {
        ids.splice(at, 0, opcId);
        try {
          const ranks = checkQueueOrder(queue, ids, opcId);
          for (const q of queue) await ctx.tx.update(operationCards).set({ queueRank: ranks.get(q.id) as number }).where(eq(operationCards.id, q.id));
        } catch (e) {
          if (!(e instanceof DomainError)) throw e;
          note = `${c.number} is on ${target.name}, in the queue's own place: ${e.message}`;
        }
      }
    }
    return { opcId, machineId: target.id, machineName: target.name, note };
  }
}
