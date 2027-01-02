import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import { requestContext } from '../core/request/request-context';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** One unit of work: its transaction, the company (tenant) it is for, and who does it (null: the system) */
export interface Ctx {
  tx: Tx;
  tenantId: string;
  userId: string | null;
  /** A read limited to these plants (common/plant-scope); not set: every plant */
  plantIds?: readonly string[];
}

/** What one transaction keeps while it runs: state per key, and the work to do before it commits */
interface TxScope { tx: Tx; state: Map<string, unknown>; beforeCommit: Map<string, () => Promise<void>> }
const scopes = new AsyncLocalStorage<TxScope>();

/**
 * State kept for the transaction running now (forTenant), under `key`, made by `init` the first time (it gets the
 * transaction itself, not a savepoint inside it). Null outside a transaction
 */
export const txState = <T>(key: string, init: (tx: Tx) => T): T | null => {
  const scope = scopes.getStore();
  if (!scope) return null;
  if (!scope.state.has(key)) scope.state.set(key, init(scope.tx));
  return scope.state.get(key) as T;
};

/**
 * Work done once at the end of the transaction running now, in it, just before it commits (Frappe: before_commit hooks;
 * the hold history writes what a transaction did to the stock holds). Its error rolls the transaction back. False
 * outside a transaction (nothing is kept)
 */
export const beforeCommit = (key: string, work: () => Promise<void>): boolean => {
  const scope = scopes.getStore();
  if (!scope) return false;
  if (!scope.beforeCommit.has(key)) scope.beforeCommit.set(key, work);
  return true;
};

/**
 * The one way the app talks to PostgreSQL. A company's data is read and written only through forTenant(), which runs
 * the work in one transaction scoped to that company by row-level security: all or nothing, and never another
 * company's rows, even if a query forgets a filter.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool: Pool;
  readonly db: Db;

  constructor(@Inject(ENV) env: Env) {
    this.pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 10,
      // A query never hangs a request: it is stopped after 15 s
      statement_timeout: 15000,
      idleTimeoutMillis: 30000,
    });
    this.db = drizzle(this.pool, { schema });
  }

  /**
   * Runs `work` in one transaction that sees and writes only this company's rows. During an impersonation the
   * transaction also knows the administrator acting (app.impersonator_id), which the change log records.
   */
  /** Checks run at the end of every company transaction, before it commits (core/progress: the stored progress) */
  private readonly commitChecks: ((ctx: Ctx) => Promise<void>)[] = [];

  /**
   * Work run at the end of every company transaction, after its beforeCommit work and before it commits, in it (its
   * error rolls the transaction back). Kept cheap: it decides from transaction-local state whether there is work
   */
  onCommit(check: (ctx: Ctx) => Promise<void>): void {
    this.commitChecks.push(check);
  }

  forTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>, userId: string | null = null): Promise<T> {
    // Read before waiting for a connection: the request's own, never another's
    const impersonator = requestContext.getStore()?.impersonatorId ?? '';
    return this.db.transaction(async (tx) => {
      // is_local = true: the settings end with the transaction, so a pooled connection never carries them to the next request
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.impersonator_id', ${impersonator}, true)`);
      const scope: TxScope = { tx, state: new Map(), beforeCommit: new Map() };
      return scopes.run(scope, async () => {
        const out = await work(tx);
        // The work kept for the end, in the order it was asked for (one may ask for more)
        const finish = async () => {
          while (scope.beforeCommit.size) {
            const [key, next] = scope.beforeCommit.entries().next().value as [string, () => Promise<void>];
            scope.beforeCommit.delete(key);
            await next();
          }
        };
        await finish();
        if (this.commitChecks.length) {
          for (const check of this.commitChecks) await check({ tx, tenantId, userId });
          await finish();
        }
        return out;
      });
    });
  }

  /** forTenant, with the work's context (the services take it so every write knows its company and its user) */
  inContext<T>(scope: { tenantId: string; userId?: string | null }, work: (ctx: Ctx) => Promise<T>): Promise<T> {
    return this.forTenant(scope.tenantId, (tx) => work({ tx, tenantId: scope.tenantId, userId: scope.userId ?? null }), scope.userId ?? null);
  }

  async databaseName(): Promise<string> {
    const res = await this.pool.query<{ name: string }>('select current_database() as name');
    return res.rows[0].name;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
