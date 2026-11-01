import { eq, sql } from 'drizzle-orm';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import * as schema from '../db/schema';
import { dataMoveIds, dataMoveRuns } from '../db/schema';
import { Plan } from './core';

export type TargetDb = NodePgDatabase<typeof schema>;

/** What one object type wrote: rows per table (new now / there already) */
export interface Written { type: string; tables: Record<string, { rows: number; inserted: number }> }

const CHUNK_PARAMS = 30000;

/** The database's own words for a refused write (drizzle wraps the driver's error: its cause), without the parameters */
const why = (e: unknown): string => {
  const err = e as { message?: string; detail?: string; cause?: { message?: string; detail?: string; constraint?: string } };
  const cause = err.cause?.message ? `${err.cause.message}${err.cause.detail ? ` (${err.cause.detail})` : ''}` : null;
  return cause ?? `${String(err.message ?? e).split('\nparams:')[0].slice(0, 300)}${err.detail ? ` (${err.detail})` : ''}`;
};

const tableName = (t: PgTable) => getTableConfig(t).name;

/** Insert rows in chunks; a row already there (its key) is skipped. Answers how many were new */
const insertAll = async (tx: any, op: { table: PgTable; rows: Record<string, unknown>[]; key?: any[] }): Promise<number> => {
  const columns = Math.max(1, ...op.rows.map((r) => Object.keys(r).length));
  const size = Math.max(1, Math.floor(CHUNK_PARAMS / columns));
  const cfg = getTableConfig(op.table);
  const key = op.key ?? [cfg.columns.find((c) => c.name === 'id')];
  if (!key[0]) throw new Error(`${cfg.name}: no id column, name the key of its rows`);
  let inserted = 0;
  for (let i = 0; i < op.rows.length; i += size) {
    const chunk = op.rows.slice(i, i + size);
    const res = await tx.insert(op.table).values(chunk).onConflictDoNothing({ target: key }).returning({ one: sql<number>`1` });
    inserted += res.length;
  }
  return inserted;
};

/** One plan in the given transaction (tenant set): its ops in order, then its id map rows */
export const writePlan = async (tx: any, plan: Plan, tenantId: string, runId: string): Promise<Written> => {
  const tables: Written['tables'] = {};
  for (const op of plan.ops) {
    if (op.kind === 'run') { await op.run(tx, tenantId); continue; }
    if (!op.rows.length) continue;
    const name = tableName(op.table);
    const inserted = await insertAll(tx, op);
    const t = tables[name] ?? { rows: 0, inserted: 0 };
    t.rows += op.rows.length;
    t.inserted += inserted;
    tables[name] = t;
  }
  if (plan.ids.length) {
    const rows = plan.ids.map((r) => ({ tenantId, source: r.source, sourceId: r.sourceId, targetTable: r.targetTable, targetId: r.targetId, objectType: plan.type, runId }));
    await insertAll(tx, { table: dataMoveIds, rows, key: [dataMoveIds.tenantId, dataMoveIds.source, dataMoveIds.sourceId, dataMoveIds.targetTable] });
  }
  return { type: plan.type, tables };
};

const setTenant = (tx: any, tenantId: string) => tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);

/** A tenant row written before its first run row (the run row belongs to the tenant) */
const ensureRun = async (tx: any, tenantId: string, runId: string, sourceDb: string, mode: string, plans: Plan[]) => {
  const org = plans.find((p) => p.type === 'org');
  const tenantOp = org?.ops.find((o) => o.kind === 'insert' && o.table === schema.tenants);
  if (tenantOp && tenantOp.kind === 'insert') await tx.insert(schema.tenants).values(tenantOp.rows).onConflictDoNothing({ target: schema.tenants.id });
  await setTenant(tx, tenantId);
  await tx.insert(dataMoveRuns).values({ id: runId, tenantId, sourceDb, mode }).onConflictDoNothing();
};

/**
 * Apply: one transaction per object type, in order (a later one fails: the earlier ones stay, and a second run goes on
 * from there: what is written is skipped). Dry run (`trial`): every type in one transaction, rolled back at the end,
 * so the database checks every row (keys, references, checks) and nothing stays.
 */
export const writePlans = async (pool: Pool, plans: Plan[], o: { tenantId: string; runId: string; sourceDb: string; trial: boolean }): Promise<Written[]> => {
  const db = drizzle(pool, { schema });
  const written: Written[] = [];
  if (o.trial) {
    const ROLLBACK = new Error('dry run: rolled back');
    try {
      await db.transaction(async (tx) => {
        await ensureRun(tx, o.tenantId, o.runId, o.sourceDb, 'dry_run', plans);
        for (const plan of plans) {
          await tx.execute(sql`savepoint step`);
          try {
            written.push(await writePlan(tx, plan, o.tenantId, o.runId));
          } catch (e) {
            throw new Error(`${plan.label}: ${why(e)}`);
          }
        }
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    return written;
  }
  await db.transaction(async (tx) => ensureRun(tx, o.tenantId, o.runId, o.sourceDb, 'apply', plans));
  for (const plan of plans) {
    try {
      written.push(await db.transaction(async (tx) => {
        await setTenant(tx, o.tenantId);
        return writePlan(tx, plan, o.tenantId, o.runId);
      }));
    } catch (e) {
      throw new Error(`${plan.label}: ${why(e)}`);
    }
  }
  await db.transaction(async (tx) => {
    await setTenant(tx, o.tenantId);
    await tx.update(dataMoveRuns).set({ finishedAt: new Date(), counts: written }).where(eq(dataMoveRuns.id, o.runId));
  });
  return written;
};
