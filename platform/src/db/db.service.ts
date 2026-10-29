import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, Env } from '../config/env';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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

  /** Runs `work` in one transaction that sees and writes only this company's rows */
  forTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      // is_local = true: the setting ends with the transaction, so a pooled connection never carries it to the next request
      await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
      return work(tx);
    });
  }

  async databaseName(): Promise<string> {
    const res = await this.pool.query<{ name: string }>('select current_database() as name');
    return res.rows[0].name;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
