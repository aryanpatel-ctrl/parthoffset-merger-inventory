import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { Ctx, DbService } from '../../db/db.service';
import { eventHandlerRuns, outboxEvents, tenants } from '../../db/schema';

export interface StoredEvent {
  id: string;
  type: string;
  docType: string | null;
  docId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
}
type Handler = { name: string; run: (ctx: Ctx, event: StoredEvent) => Promise<void> };

/** Thrown by a handler that can't work yet (WhatsApp not connected): the same event is looked at again after ms, no attempt used up */
export class Postpone extends Error {
  constructor(message: string, readonly ms: number) { super(message); }
}

export const MAX_ATTEMPTS = 8;
/** Wait before the next attempt: 5 s, 10 s, 20 s … up to 1 hour */
export const backoffMs = (attempts: number): number => Math.min(5000 * 2 ** (attempts - 1), 3600000);

/**
 * Runs the handlers of saved business events (the modules' reactions to each other's events). One event at a time,
 * in one transaction with all its handlers: they all take effect or none does. A handler is recorded as run with
 * that event, so it never runs twice for it; a failure is retried with growing waits, then marked failed.
 */
@Injectable()
export class EventDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Events');
  private readonly handlers = new Map<string, Handler[]>();
  private timer: NodeJS.Timeout | null = null;
  private draining = false;

  constructor(
    private readonly db: DbService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Register a module's reaction to an event type; the name identifies it in the run records */
  on(type: string, name: string, run: Handler['run']): void {
    const list = this.handlers.get(type) || [];
    if (list.some((h) => h.name === name)) throw new Error(`Handler ${name} is registered twice for ${type}`);
    this.handlers.set(type, [...list, { name, run }]);
  }

  onApplicationBootstrap(): void {
    if (this.env.OUTBOX_POLL === 'false') return;
    this.timer = setInterval(() => { this.drain().catch((e) => this.logger.error(e)); }, 1000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Process every due event of every active tenant (the poller calls it; tests call it directly) */
  async drain(): Promise<{ done: number; retried: number; failed: number }> {
    const totals = { done: 0, retried: 0, failed: 0 };
    if (this.draining) return totals;
    this.draining = true;
    try {
      const active = await this.db.db.select({ id: tenants.id }).from(tenants).where(eq(tenants.status, 1));
      for (const { id: tenantId } of active) {
        for (;;) {
          const outcome = await this.processOne(tenantId);
          if (!outcome) break;
          totals[outcome] += 1;
        }
      }
      return totals;
    } finally {
      this.draining = false;
    }
  }

  private async processOne(tenantId: string): Promise<'done' | 'retried' | 'failed' | null> {
    let event: StoredEvent | null = null;
    try {
      const handled = await this.db.inContext({ tenantId }, async (ctx) => {
        const res = await ctx.tx.execute<{ id: string; type: string; doc_type: string | null; doc_id: string | null; payload: Record<string, unknown>; attempts: number }>(sql`
          select id, type, doc_type, doc_id, payload, attempts from outbox_events
          where status = 'pending' and run_after <= now()
          order by seq
          limit 1
          for update skip locked`);
        const row = res.rows[0];
        if (!row) return false;
        event = { id: row.id, type: row.type, docType: row.doc_type, docId: row.doc_id, payload: row.payload, attempts: row.attempts };
        for (const handler of this.handlers.get(row.type) || []) {
          const [ran] = await ctx.tx.select({ h: eventHandlerRuns.handler }).from(eventHandlerRuns)
            .where(and(eq(eventHandlerRuns.eventId, row.id), eq(eventHandlerRuns.handler, handler.name))).limit(1);
          if (ran) continue;
          await handler.run(ctx, event);
          await ctx.tx.insert(eventHandlerRuns).values({ tenantId, eventId: row.id, handler: handler.name });
        }
        await ctx.tx.update(outboxEvents).set({ status: 'done', processedAt: new Date(), lastError: null }).where(eq(outboxEvents.id, row.id));
        return true;
      });
      return handled ? 'done' : null;
    } catch (error) {
      if (!event) throw error;
      const failed: StoredEvent = event;
      if (error instanceof Postpone) {
        await this.db.forTenant(tenantId, (tx) => tx.update(outboxEvents).set({ lastError: error.message, runAfter: new Date(Date.now() + error.ms) }).where(eq(outboxEvents.id, failed.id)));
        return 'retried';
      }
      const attempts = failed.attempts + 1;
      const final = attempts >= MAX_ATTEMPTS;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`${failed.type} ${failed.id} attempt ${attempts} failed: ${message}`);
      await this.db.forTenant(tenantId, (tx) => tx.update(outboxEvents).set({
        attempts,
        lastError: message.slice(0, 2000),
        status: final ? 'failed' : 'pending',
        runAfter: new Date(Date.now() + backoffMs(attempts)),
      }).where(eq(outboxEvents.id, failed.id)));
      return final ? 'failed' : 'retried';
    }
  }
}
