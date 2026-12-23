/**
 * After every test: the rules of test/invariants.ts on what the file has made so far (vitest setupFiles). After each
 * test, not after the file: most files empty the database before each test, so a check at the end would see only the
 * last test's documents. A file that breaks one on purpose (a guard tested by writing past it) says so with
 * allowInvariantBreaks (test/invariants.ts), with its reason.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, expect, inject } from 'vitest';
import { actionsTaken, checkInvariants, endTestSkips, invariantSkips, type Lifecycles } from './invariants';

let pool: Pool | null = null;
let since: Date | null = null;
const taken = new Set<string>();
const now = async (db: Pool) => (await db.query<{ now: Date }>('select clock_timestamp() as now')).rows[0].now;

beforeAll(async () => {
  const url = inject('ownerUrl');
  if (!url || process.env.SKIP_INVARIANTS === '1') return;
  // A check that cannot finish in 20 s fails, and is never still reading when the next test empties the tables
  pool = new Pool({ connectionString: url, max: 1, statement_timeout: 20_000 });
  since = await now(pool);
});

afterEach(async () => {
  if (!pool || !since) return;
  // Each check reads what was made or changed since the one before (the first: since the file started, its beforeAll
  // included), so a long file is not read again after every test
  const from = since;
  since = await now(pool);
  // The lifecycle actions taken so far, for the run's action coverage (scripts/test-parallel.mjs adds them up)
  for (const a of await actionsTaken(pool, from)) taken.add(a);
  const life = inject('lifecycles') as Lifecycles | undefined;
  const skip = invariantSkips();
  endTestSkips();
  const broken = await checkInvariants(pool, from, life ?? { types: {}, passive: [] }, skip);
  // What this test made or changed breaks a rule every document keeps (test/invariants.ts says each rule)
  expect(broken, 'documents or stock this test made break the rules every document keeps').toEqual({});
});

afterAll(async () => {
  if (!pool) return;
  try {
    const dir = process.env.TEST_RESULTS_DIR || join(__dirname, '../.test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `taken-${randomUUID()}.json`), JSON.stringify([...taken]));
  } finally {
    await pool.end();
    pool = null;
  }
});
