import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, parsePaging } from '../../common/paging';
import { Ctx } from '../../db/db.service';
import { eventHandlerRuns, outboxEvents } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';
import { MAX_ATTEMPTS } from './event-dispatcher';

/** A pending event not handled this long after it was made is waiting too long (the dispatcher polls every few seconds) */
export const STUCK_AFTER_MINUTES = 10;
/** The monitor's views: failed (no more attempts), retrying (an attempt failed, more to come), waiting too long, done */
export const EVENT_VIEWS = ['failed', 'retrying', 'stuck', 'done'] as const;
export type EventView = (typeof EVENT_VIEWS)[number];

/**
 * The event monitor (robustness check 2026-11-03; SAP: the event / application interface monitor, D365: business
 * events and their failures): what the outbox holds that did not go through, with its last error, so a message or a
 * module's reaction that failed is seen and sent again, never lost in silence. A retry puts a failed event back in the
 * queue with its attempts anew; a handler that already ran for it never runs again (event_handler_runs)
 */
@Injectable()
export class EventMonitorService {
  constructor(private readonly audit: AuditService) {}

  private where(view: EventView) {
    const stuckBefore = new Date(Date.now() - STUCK_AFTER_MINUTES * 60_000);
    if (view === 'failed') return eq(outboxEvents.status, 'failed');
    if (view === 'retrying') return and(eq(outboxEvents.status, 'pending'), gt(outboxEvents.attempts, 0));
    if (view === 'stuck') return and(eq(outboxEvents.status, 'pending'), eq(outboxEvents.attempts, 0), lt(outboxEvents.createdAt, stuckBefore));
    return eq(outboxEvents.status, 'done');
  }

  /** How many of each (the monitor's badge and the health of the queue) and the oldest event still waiting */
  async summary(ctx: Ctx) {
    const counts = Object.fromEntries(await Promise.all(EVENT_VIEWS.filter((v) => v !== 'done').map(async (v) => {
      const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(outboxEvents).where(this.where(v));
      return [v, n];
    }))) as Record<Exclude<EventView, 'done'>, number>;
    const [oldest] = await ctx.tx.select({ at: outboxEvents.createdAt }).from(outboxEvents).where(eq(outboxEvents.status, 'pending')).orderBy(outboxEvents.createdAt).limit(1);
    return { ...counts, oldestPendingAt: oldest?.at ?? null, maxAttempts: MAX_ATTEMPTS, stuckAfterMinutes: STUCK_AFTER_MINUTES };
  }

  /** The events of one view, newest first, each with what ran for it */
  async list(ctx: Ctx, query: { view?: string; type?: string; page?: string; limit?: string }) {
    const view = (query.view ?? 'failed') as EventView;
    if (!EVENT_VIEWS.includes(view)) throw new DomainError(`The view is one of: ${EVENT_VIEWS.join(', ')}`, 422);
    const paging = parsePaging(query);
    const where = and(this.where(view), query.type ? eq(outboxEvents.type, query.type) : undefined);
    const rows = await ctx.tx.select({
      id: outboxEvents.id, type: outboxEvents.type, docType: outboxEvents.docType, docId: outboxEvents.docId, status: outboxEvents.status, attempts: outboxEvents.attempts,
      lastError: outboxEvents.lastError, runAfter: outboxEvents.runAfter, createdAt: outboxEvents.createdAt, processedAt: outboxEvents.processedAt,
      handled: sql<string[]>`array(select r.handler from event_handler_runs r where r.event_id = ${qualified(outboxEvents.id)} order by r.at)`,
    }).from(outboxEvents).where(where).orderBy(desc(outboxEvents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(outboxEvents).where(where);
    return paged(rows, total, paging);
  }

  /** A failed event sent again: back in the queue now with its attempts anew (the handlers that ran stay done) */
  async retry(ctx: Ctx, id: string, reason?: string | null) {
    const [e] = await ctx.tx.select({ id: outboxEvents.id, type: outboxEvents.type, status: outboxEvents.status, attempts: outboxEvents.attempts, lastError: outboxEvents.lastError })
      .from(outboxEvents).where(eq(outboxEvents.id, id)).for('update').limit(1);
    if (!e) throw new DomainError('Event not found', 404);
    if (e.status !== 'failed') throw new DomainError(`That ${e.type} event is ${e.status === 'done' ? 'done' : 'still being tried'}: only a failed event is sent again`, 409);
    await ctx.tx.update(outboxEvents).set({ status: 'pending', attempts: 0, runAfter: new Date() }).where(eq(outboxEvents.id, id));
    await this.audit.record(ctx, {
      docType: 'OUTBOX_EVENT', docId: id, action: 'update', changes: [{ field: 'status', from: 'failed', to: 'pending' }, { field: 'attempts', from: e.attempts, to: 0 }],
      reason: reason?.trim() || `Sent again (it failed: ${(e.lastError ?? '').slice(0, 200)})`,
    });
    const handled = await ctx.tx.select({ handler: eventHandlerRuns.handler }).from(eventHandlerRuns).where(eq(eventHandlerRuns.eventId, id));
    return { id, type: e.type, status: 'pending', alreadyHandled: handled.map((h) => h.handler) };
  }
}
