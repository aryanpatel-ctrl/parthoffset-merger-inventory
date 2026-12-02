import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { Doc, MoveStopped, Plan, plain, Source } from './core';
import { Move, MoveConfig, TargetState } from './context';
import { STEPS, SOURCE_COLLECTIONS } from './steps';
import { formerUsersPlan } from './steps/org-people';
import { madePapersPlan } from './steps/items-suppliers';
import { paperTypeLinksPlan } from './steps/order-masters';
import { Written, writePlans } from './writer';
import { startPlatform } from './platform';

export interface MoveOptions {
  mongoUri: string;
  mongoDb: string;
  confirmSource: string;
  apply: boolean;
  /** The platform database (the app's role: row-level security applies) */
  databaseUrl: string;
  config: MoveConfig;
  /** Only these object types (working on the move; the owner's runs move everything) */
  onlySteps?: string[];
}

export interface MoveReport {
  mode: 'dry_run' | 'apply';
  tenantId: string;
  sourceDb: string;
  runId: string;
  plans: { type: string; label: string; read: number; rows: Record<string, number>; summary: string[] }[];
  written: Written[];
  notes: string[];
}

/** The two names must be the same, so the source database is said twice and never taken by mistake */
export const checkConfirm = (mongoDb: string, confirmSource: string): void => {
  if (!mongoDb || !confirmSource || mongoDb !== confirmSource) {
    throw new Error(`Refused: --mongo-db (${mongoDb || 'not given'}) must be the same as --confirm-source (${confirmSource || 'not given'})`);
  }
};

/** Every collection the move reads, as plain objects (ObjectIds as hex strings) */
export const readSource = async (uri: string, dbName: string): Promise<Source> => {
  const client = new MongoClient(uri, { readPreference: 'primary', appName: 'parthoffset-data-move (read only)' });
  await client.connect();
  try {
    const db = client.db(dbName);
    const present = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    if (!present.size) throw new Error(`Refused: database ${dbName} has no collections (is it the right name?)`);
    const collections = new Map<string, Doc[]>();
    for (const name of SOURCE_COLLECTIONS) {
      collections.set(name, present.has(name) ? (await db.collection(name).find({}).toArray()).map(plain) : []);
    }
    return new Source(dbName, collections);
  } finally {
    await client.close();
  }
};

/** Tables the move writes that must hold nothing it did not write (rule move.fresh_tenant) */
const OWN_TABLES = ['companies', 'plants', 'storage_locations', 'users', 'roles', 'departments', 'designations', 'items', 'suppliers', 'clients', 'products', 'categories', 'paper_types', 'documents'];

export const readTarget = async (pool: Pool, cfg: MoveConfig): Promise<{ state: TargetState; foreign: string[] }> => {
  const client = await pool.connect();
  try {
    const t = await client.query<{ id: string }>('select id from tenants where code = $1', [cfg.tenantCode]);
    const tenantId = t.rows[0]?.id ?? null;
    if (!tenantId) return { state: { tenantId: null, companyId: null, plantId: null }, foreign: [] };
    await client.query('begin');
    await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const company = await client.query<{ id: string }>('select id from companies where code = $1', [cfg.company.code]);
    const plant = await client.query<{ id: string }>('select id from plants where code = $1', [cfg.plant.code]);
    const foreign: string[] = [];
    for (const table of OWN_TABLES) {
      const res = await client.query<{ n: string }>(`select count(*) as n from ${table} t where not exists (select 1 from data_move_ids m where m.target_id = t.id)`);
      const n = Number(res.rows[0].n);
      if (n) foreign.push(`${n} ${table.replace(/_/g, ' ')}`);
    }
    await client.query('rollback');
    return { state: { tenantId, companyId: company.rows[0]?.id ?? null, plantId: plant.rows[0]?.id ?? null }, foreign };
  } finally {
    client.release();
  }
};

/** Plan every object type (nothing written); the problems no rule covers stop here */
export const planMove = (src: Source, cfg: MoveConfig, state: TargetState, onlySteps?: string[]): { move: Move; plans: Plan[] } => {
  const move = new Move(src, cfg, state);
  const plans = STEPS.filter((s) => !onlySteps || onlySteps.includes(s.type)).map((s) => s.plan(move));
  // The former users, found while planning, are written before the people (who may name them)
  const former = formerUsersPlan(move);
  if (former) {
    const at = plans.findIndex((p) => p.type === 'people');
    plans.splice(at < 0 ? 0 : at, 0, former);
  }
  // The paper items made for the Job Sheets' papers, found while planning: written right after the items
  const papers = madePapersPlan(move);
  if (papers) {
    const at = plans.findIndex((p) => p.type === 'items');
    plans.splice(at < 0 ? plans.length : at + 1, 0, papers);
  }
  // The paper items' Paper Type: right after the paper types are written (only when they are, this run)
  const typesAt = plans.findIndex((p) => p.type === 'order-masters');
  const paperTypes = typesAt < 0 ? null : paperTypeLinksPlan(move);
  if (paperTypes) plans.splice(typesAt + 1, 0, paperTypes);
  return { move, plans };
};

const rowsOf = (p: Plan) => {
  const out: Record<string, number> = {};
  for (const op of p.ops) {
    if (op.kind !== 'insert') continue;
    const name = getTableConfig(op.table).name;
    out[name] = (out[name] ?? 0) + op.rows.length;
  }
  return out;
};

/**
 * The move: reads the current app, plans every object type, stops on what no rule covers; then writes (apply: one
 * transaction per type) or tries the writing in one transaction rolled back (dry run). Throws MoveStopped with every
 * problem, or the database's refusal.
 */
export const runMove = async (o: MoveOptions): Promise<MoveReport> => {
  checkConfirm(o.mongoDb, o.confirmSource);
  const src = await readSource(o.mongoUri, o.mongoDb);
  const pool = new Pool({ connectionString: o.databaseUrl, max: 2 });
  try {
    const { state, foreign } = await readTarget(pool, o.config);
    const { move, plans } = planMove(src, o.config, state, o.onlySteps);
    if (foreign.length) move.problems.stop('move.fresh_tenant', `Tenant ${o.config.tenantCode} already holds records the move did not write (${foreign.join(', ')}): the move writes into a new tenant, or one only it wrote into`);
    if (move.problems.stops.length) throw new MoveStopped(move.problems.stops);
    const runId = randomUUID();
    move.services = await startPlatform(o.databaseUrl);
    let written: Written[];
    try {
      written = await writePlans(pool, plans, { tenantId: move.tenantId, runId, sourceDb: o.mongoDb, trial: !o.apply });
    } finally {
      await move.services.close();
    }
    return {
      mode: o.apply ? 'apply' : 'dry_run', tenantId: move.tenantId, sourceDb: o.mongoDb, runId,
      plans: plans.map((p) => ({ type: p.type, label: p.label, read: p.read, rows: rowsOf(p), summary: p.summary })),
      written, notes: move.problems.notes,
    };
  } finally {
    await pool.end();
  }
};
