/**
 * Allowed document statuses as data (ERPNext comparison 2026-12-01, item 4): meta.doc_type_statuses holds every status
 * of every lifecycle the app defines, and documents.status is a foreign key to it. A status added to a lifecycle in
 * code without a migration adding it to the table fails here (and in CI) before it fails in the factory.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { statusesOf } from '../src/core/documents/lifecycle';
import { TEST_JOB, TEST_JOB_LIFECYCLE } from '../src/modules/test-mode/test-mode.controller';
import { TEST_ONLY_DOC_STATUSES } from './fixtures/doc-statuses';
import { startApp } from './helpers';

let app: INestApplication;
let owner: Pool;

beforeAll(async () => {
  ({ app } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
});
afterAll(async () => { await app.close(); await owner.end(); });

test('the table holds exactly the statuses of the lifecycles in code', async () => {
  const types = app.get(DocumentTypeRegistry).list();
  // Registered on the first test-mode job, not at start
  const code = [...types.map((d) => ({ type: d.type, statuses: statusesOf(d.lifecycle) })), { type: TEST_JOB, statuses: statusesOf(TEST_JOB_LIFECYCLE) }]
    .flatMap((d) => d.statuses.map((s) => `${d.type}|${s}`)).sort();
  const rows = (await owner.query<{ doc_type: string; status: string }>('select doc_type, status from meta.doc_type_statuses')).rows
    .filter((r) => !(r.doc_type in TEST_ONLY_DOC_STATUSES)).map((r) => `${r.doc_type}|${r.status}`).sort();
  // A difference: add the missing statuses to meta.doc_type_statuses in a new migration (or remove the old ones there)
  expect({ missingInTable: code.filter((p) => !rows.includes(p)), notInCode: rows.filter((p) => !code.includes(p)) }).toEqual({ missingInTable: [], notInCode: [] });
  expect(types.length).toBeGreaterThan(30);
});

test('the database refuses a status its type does not have; the app\'s own role cannot change the table', async () => {
  // In one transaction rolled back at the end: nothing stays for the other test files
  const c = await owner.connect();
  try {
    await c.query('begin');
    const [{ id: tenantId }] = (await c.query(`insert into tenants (code, name) values ($1, 'Status test') returning id`, [`st${Date.now()}`])).rows;
    const [{ id: companyId }] = (await c.query(`insert into companies (tenant_id, code, name) values ($1, 'ST', 'Status test') returning id`, [tenantId])).rows;
    const insert = async (status: string) => {
      await c.query('savepoint one');
      try {
        await c.query('insert into documents (id, tenant_id, doc_type, status, company_id) values ($1, $2, $3, $4, $5)', [randomUUID(), tenantId, 'MR', status, companyId]);
        return null;
      } catch (e) {
        await c.query('rollback to savepoint one');
        return (e as Error).message;
      }
    };
    expect(await insert('draft')).toBeNull();
    expect(await insert('half_done')).toMatch(/documents_status_fk/);
    // A status that is another type's is not this one's either
    expect(await insert('dispatched')).toMatch(/documents_status_fk/);
  } finally {
    await c.query('rollback');
    c.release();
  }
  const app_ = new Pool({ connectionString: inject('databaseUrl') });
  try {
    await expect(app_.query(`insert into meta.doc_type_statuses values ('MR', 'half_done')`)).rejects.toThrow(/permission denied/);
    expect((await app_.query(`select count(*)::int as n from meta.doc_type_statuses where doc_type = 'MR'`)).rows[0].n).toBeGreaterThan(5);
  } finally {
    await app_.end();
  }
});
