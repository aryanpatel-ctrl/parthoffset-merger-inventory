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
}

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
  forTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    // Read before waiting for a connection: the request's own, never another's
    const impersonator = requestContext.getStore()?.impersonatorId ?? '';
    return this.db.transaction(async (tx) => {
      // is_local = true: the settings end with the transaction, so a pooled connection never carries them to the next request
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.impersonator_id', ${impersonator}, true)`);
      return work(tx);
    });
  }

  /** forTenant, with the work's context (the services take it so every write knows its company and its user) */
  inContext<T>(scope: { tenantId: string; userId?: string | null }, work: (ctx: Ctx) => Promise<T>): Promise<T> {
    return this.forTenant(scope.tenantId, (tx) => work({ tx, tenantId: scope.tenantId, userId: scope.userId ?? null }));
  }

  async databaseName(): Promise<string> {
    const res = await this.pool.query<{ name: string }>('select current_database() as name');
    return res.rows[0].name;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
