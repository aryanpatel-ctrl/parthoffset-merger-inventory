/**
 * Row-level security: one company never sees or writes another company's rows, even through a query that forgets to
 * filter by company, and a query that names no company sees nothing.
 */
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { DbService } from '../src/db/db.service';
import { tenants, users } from '../src/db/schema';
import { testEnv } from './helpers';

let db: DbService;
let owner: Pool;
let a: string;
let b: string;

beforeAll(async () => {
  db = new DbService(testEnv());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  await owner.query('truncate table user_roles, users, roles, tenants restart identity cascade');
  [{ id: a }, { id: b }] = await db.db.insert(tenants).values([{ code: 'acme', name: 'Acme Cartons' }, { code: 'bravo', name: 'Bravo Packaging' }]).returning({ id: tenants.id });
  await db.forTenant(a, (tx) => tx.insert(users).values([
    { tenantId: a, userName: 'ravi', name: 'Ravi', passwordHash: 'x' },
    { tenantId: a, userName: 'meena', name: 'Meena', passwordHash: 'x' },
  ]));
  await db.forTenant(b, (tx) => tx.insert(users).values({ tenantId: b, userName: 'ravi', name: 'Ravi of Bravo', passwordHash: 'x' }));
});

afterAll(async () => {
  await db.onModuleDestroy();
  await owner.end();
});

describe('row-level security', () => {
  test('the app\'s database role cannot bypass it', async () => {
    const res = await db.pool.query('select rolsuper, rolbypassrls from pg_roles where rolname = current_user');
    expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  test('a query with no company filter returns only its own company\'s rows', async () => {
    const inA = await db.forTenant(a, (tx) => tx.select({ userName: users.userName }).from(users).orderBy(users.userName));
    const inB = await db.forTenant(b, (tx) => tx.select({ name: users.name }).from(users));
    expect(inA.map((u) => u.userName)).toEqual(['meena', 'ravi']);
    expect(inB.map((u) => u.name)).toEqual(['Ravi of Bravo']);
  });

  test('outside a company\'s transaction nothing is visible', async () => {
    expect(await db.db.select().from(users)).toEqual([]);
    // The rows are there (the owner sees them all)
    expect((await owner.query('select count(*)::int as n from users')).rows[0].n).toBe(3);
  });

  test('a company cannot write a row for another company, nor change or delete one', async () => {
    // Refused by PostgreSQL itself (Drizzle keeps its error as the cause)
    const refused = await db.forTenant(a, (tx) => tx.insert(users).values({ tenantId: b, userName: 'intruder', name: 'X', passwordHash: 'x' }))
      .then(() => null, (e: Error & { cause?: Error }) => e.cause?.message || e.message);
    expect(refused).toMatch(/violates row-level security policy/);
    const changed = await db.forTenant(a, (tx) => tx.update(users).set({ name: 'hacked' }).where(eq(users.tenantId, b)).returning());
    const removed = await db.forTenant(a, (tx) => tx.delete(users).where(eq(users.tenantId, b)).returning());
    expect([changed.length, removed.length]).toEqual([0, 0]);
    expect((await owner.query(`select name from users where user_name = 'ravi' and tenant_id = $1`, [b])).rows[0].name).toBe('Ravi of Bravo');
  });

  test('the company setting ends with its transaction (a pooled connection never carries it on)', async () => {
    await db.forTenant(a, async () => {});
    const client = await db.pool.connect();
    try {
      const res = await client.query(`select current_setting('app.tenant_id', true) as t`);
      expect(res.rows[0].t || '').toBe('');
    } finally {
      client.release();
    }
    expect(await db.db.execute(sql`select count(*)::int as n from users`).then((r) => r.rows[0].n)).toBe(0);
  });
});
