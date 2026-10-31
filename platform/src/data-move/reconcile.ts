import { Pool, PoolClient } from 'pg';
import { Source } from './core';
import { Move, MoveConfig } from './context';
import { checkConfirm, readSource } from './run';
import { CHECKS } from './reconcile-checks';

export interface Difference { check: string; what: string; source: unknown; target: unknown }
export interface CheckResult { name: string; compared: number; differences: number }
/** A line for the owner to review after the move (an inconsistent chain moved as it was …): never a difference */
export interface ReviewNote { check: string; line: string }
export interface Reconciliation { tenantId: string | null; checks: CheckResult[]; differences: Difference[]; notes?: ReviewNote[] }

/** What a check gets: the source, the target (one read-only transaction of the tenant), ids, and where to report */
export interface CheckCtx {
  src: Source;
  q: <T = Record<string, any>>(sql: string, params?: unknown[]) => Promise<T[]>;
  /** The platform id the move gives a record (the same formula) */
  id: (kind: string, oldId: unknown) => string;
  move: Move;
  diff: (what: string, source: unknown, target: unknown) => void;
  compared: (n?: number) => void;
  /** A line listed under "Review after the move:" (it never fails the reconciliation: only differences do) */
  note?: (line: string) => void;
}

export interface Check { name: string; run: (c: CheckCtx) => Promise<void> }

/**
 * The reconciliation: reads the current app and the platform independently and compares, per object type, the counts,
 * that every record (every document number) is there once, the statuses as mapped, the stock per item and location
 * with its value, the money of POs, GRNs and debit notes, and the open quantities. Any difference is listed.
 */
export const reconcile = async (o: { mongoUri: string; mongoDb: string; confirmSource: string; databaseUrl: string; config: MoveConfig; onlyChecks?: string[] }): Promise<Reconciliation> => {
  checkConfirm(o.mongoDb, o.confirmSource);
  const src = await readSource(o.mongoUri, o.mongoDb);
  const pool = new Pool({ connectionString: o.databaseUrl, max: 1 });
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    const t = await client.query<{ id: string }>('select id from tenants where code = $1', [o.config.tenantCode]);
    const tenantId = t.rows[0]?.id ?? null;
    if (!tenantId) return { tenantId: null, checks: [], differences: [{ check: 'tenant', what: `tenant ${o.config.tenantCode}`, source: 'to be moved', target: 'not there' }] };
    await client.query('begin read only');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const company = await client.query<{ id: string }>('select id from companies where code = $1', [o.config.company.code]);
    const plant = await client.query<{ id: string }>('select id from plants where code = $1', [o.config.plant.code]);
    const move = new Move(src, o.config, { tenantId, companyId: company.rows[0]?.id ?? null, plantId: plant.rows[0]?.id ?? null });
    const differences: Difference[] = [];
    const checks: CheckResult[] = [];
    const notes: ReviewNote[] = [];
    const c = client;
    for (const check of CHECKS.filter((x) => !o.onlyChecks || o.onlyChecks.some((n) => x.name.startsWith(n)))) {
      const result: CheckResult = { name: check.name, compared: 0, differences: 0 };
      const ctx: CheckCtx = {
        src, move, id: (k, v) => move.id(k, v),
        q: async (sql, params = []) => (await c.query(sql, params as unknown[])).rows,
        diff: (what, source, target) => { result.differences += 1; differences.push({ check: check.name, what, source, target }); },
        compared: (n = 1) => { result.compared += n; },
        note: (line) => { notes.push({ check: check.name, line }); },
      };
      try {
        await check.run(ctx);
      } catch (e) {
        ctx.diff('the check itself', 'runs', `failed: ${(e as Error).message}`);
      }
      checks.push(result);
    }
    await client.query('rollback');
    return { tenantId, checks, differences, notes };
  } finally {
    client?.release();
    await pool.end();
  }
};

export const reconciliationText = (r: Reconciliation): string => {
  const out: string[] = [`Reconciliation (tenant ${r.tenantId ?? 'none'}): ${r.differences.length ? `${r.differences.length} DIFFERENCES` : 'no differences'}`];
  for (const c of r.checks) out.push(`  ${c.differences ? 'DIFF' : 'ok  '} ${c.name}: ${c.compared} compared${c.differences ? `, ${c.differences} different` : ''}`);
  for (const d of r.differences.slice(0, 200)) out.push(`  - [${d.check}] ${d.what}: current app ${JSON.stringify(d.source)}, platform ${JSON.stringify(d.target)}`);
  if (r.differences.length > 200) out.push(`  … and ${r.differences.length - 200} more`);
  if (r.notes?.length) {
    out.push('Review after the move:');
    for (const n of r.notes) out.push(`  - [${n.check}] ${n.line}`);
  }
  return out.join('\n');
};

export const printReconciliation = (r: Reconciliation): void => {
  console.log(reconciliationText(r));
};
