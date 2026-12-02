/**
 * Who changed what, over HTTP: the change documents by user, document type, document, action and local days, a page
 * at a time; one change; the document types; counts. Every route needs deletelogs_read (the current app's Audit Logs
 * right): your own changes; everyone's with audit_read for the whole tenant (never a role's name); a record's history
 * in the core with audit_read (a business document's readers read its own: test/document-history.test.ts). An
 * impersonating administrator is named on the changes made meanwhile; reading never writes; another company's changes
 * are never seen.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let bravoId: string;
let companyId: string;
let ids: Record<string, string>;
let t: Record<string, string>;
const PW = 'Demo@1234';

const tokenOf = async (userName: string, company?: string) => {
  const res = await http().post('/admin/auth/login').send({ userName, password: PW, ...(company ? { company } : {}) });
  if (!res.body.accessToken) throw new Error(`login ${userName}: ${JSON.stringify(res.body)}`);
  return res.body.accessToken as string;
};
const as = (token: string) => ({
  get: (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
type Row = {
  id: string; action: string; docType: string; docId: string; number: string | null; label: string | null; changedFields: string[]; reason: string | null;
  user: { name: string } | null; impersonatedBy: { name: string } | null;
};
const rowsOf = (res: { body: { data: { data: Row[] } } }) => res.body.data.data.map((r) => [r.action, r.docType, r.label, r.user?.name ?? null]);

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  [{ id: tenantId }, { id: bravoId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme'), ('bravo', 'Bravo') returning id`)).rows;
  // The company and plant are made by the system (no user): two changes of their own
  const plantId = await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    const c = await app.get(OrgService).createCompany(ctx, { code: 'ACME', name: 'Acme Cartons' });
    companyId = c.id;
    return (await app.get(OrgService).createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' })).id;
  });
  const hash = await bcrypt.hash(PW, 4);
  const role = Object.fromEntries((await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'),
    ($1, 'Auditor', '{deletelogs_read,audit_read,department_create,department_update}'),
    ($1, 'Clerk', '{deletelogs_read,department_create,department_read}'),
    ($1, 'Support', '{user_impersonate,deletelogs_read,department_create,department_read}'),
    ($1, 'Storeman', '{department_create}'),
    ($1, 'Store Admin', '{department_create,department_read}') returning id, name`, [tenantId])).rows.map((r) => [r.name, r.id]));
  await owner.query('update roles set all_rights = true where id = $1', [role['Super Admin']]);
  ids = Object.fromEntries((await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values
    ($1, 'root', 'Root', $2), ($1, 'audit', 'Anil Auditor', $2), ($1, 'plantaudit', 'Pallavi', $2), ($1, 'ravi', 'Ravi', $2),
    ($1, 'support', 'Sonal Support', $2), ($1, 'store', 'Suresh', $2), ($1, 'storeadmin', 'Sima', $2)
    returning id, user_name`, [tenantId, hash])).rows.map((r) => [r.user_name, r.id]));
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values
    ($1, $2, $3, null, null), ($1, $4, $5, null, null), ($1, $6, $5, $7, $8), ($1, $9, $10, null, null), ($1, $11, $12, null, null),
    ($1, $13, $14, null, null), ($1, $15, $16, null, null)`,
  [tenantId, ids.root, role['Super Admin'], ids.audit, role.Auditor, ids.plantaudit, companyId, plantId, ids.ravi, role.Clerk, ids.support, role.Support,
    ids.store, role.Storeman, ids.storeadmin, role['Store Admin']]);
  t = {};
  for (const u of Object.keys(ids)) t[u] = await tokenOf(u);
});

/** Root makes Stores and renames it, Ravi makes Dispatch */
const someChanges = async () => {
  const stores = (await as(t.root).post('/departments', { name: 'Stores' })).body.data;
  await as(t.root).patch(`/departments/${stores.id}`, { name: 'Main Stores', reason: 'bigger' });
  const dispatch = (await as(t.ravi).post('/departments', { name: 'Dispatch' })).body.data;
  return { stores, dispatch };
};

describe('who changed what', () => {
  test('by document type, user and document, newest first, a page at a time; who, the record\'s name or number, the fields', async () => {
    const { stores } = await someChanges();
    const all = await as(t.audit).get('/audit/changes?docType=department');
    expect(all.body.message).toBe('Changes');
    expect(rowsOf(all)).toEqual([['create', 'DEPARTMENT', 'Dispatch', 'Ravi'], ['update', 'DEPARTMENT', 'Main Stores', 'Root'], ['create', 'DEPARTMENT', 'Main Stores', 'Root']]);
    expect(all.body.data.data[1]).toMatchObject({
      docId: stores.id, number: null, changes: [{ field: 'name', from: 'Stores', to: 'Main Stores' }], changedFields: ['name'], reason: 'bigger',
      user: { id: ids.root, name: 'Root', userName: 'root' }, impersonatedBy: null, at: expect.any(String),
    });
    expect(all.body.data.pagination).toEqual({ total: 3, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false });
    expect(rowsOf(await as(t.audit).get(`/audit/users/${ids.ravi}`))).toEqual([['create', 'DEPARTMENT', 'Dispatch', 'Ravi']]);
    expect(rowsOf(await as(t.audit).get(`/audit/documents/${stores.id}`)).map((r) => r[0])).toEqual(['update', 'create']);
    expect(rowsOf(await as(t.audit).get('/audit/changes?docType=DEPARTMENT&action=update'))).toEqual([['update', 'DEPARTMENT', 'Main Stores', 'Root']]);
    expect(rowsOf(await as(t.audit).get('/audit/changes?q=bigg'))).toHaveLength(1);
    expect(rowsOf(await as(t.audit).get('/audit/changes?q=ravi'))).toEqual([['create', 'DEPARTMENT', 'Dispatch', 'Ravi']]);
    // The current screen's "no filter" choices
    expect(rowsOf(await as(t.audit).get('/audit/changes?docType=All%20Modules&action=All%20Actions'))).toHaveLength(5);
    // Made by the system: no user; the company named
    expect(rowsOf(await as(t.audit).get('/audit/changes?docType=COMPANY'))).toEqual([['create', 'COMPANY', 'Acme Cartons', null]]);
    const page2 = (await as(t.audit).get('/audit/changes?docType=department&limit=1&page=2')).body.data;
    expect([page2.data.map((r: Row) => r.action), page2.pagination.hasNextPage]).toEqual([['update'], true]);
    expect((await as(t.audit).get('/audit/changes?action=erase')).body.message).toBe('The action is one of: create, update, transition, cancel, delete, impersonate, event, print');
    expect((await as(t.audit).get('/audit/changes?userId=nope')).body.message).toBe('Not a valid user id: nope');
    expect((await as(t.audit).get('/audit/changes?docType=MR;drop')).body.message).toBe('Not a document type: MR;drop');
  });

  test('one change by its id (the current screen\'s detail); outside your scope it is not found', async () => {
    await someChanges();
    const list = (await as(t.audit).get('/audit/changes?docType=DEPARTMENT')).body.data.data as Row[];
    const ravis = list.find((r) => r.user?.name === 'Ravi') as Row;
    const roots = list.find((r) => r.user?.name === 'Root') as Row;
    const one = await as(t.audit).get(`/audit/changes/${roots.id}`);
    expect([one.status, one.body.message, one.body.data]).toEqual([200, 'Change', roots]);
    expect((await as(t.ravi).get(`/audit/changes/${ravis.id}`)).body.data).toEqual(ravis);
    const hidden = await as(t.ravi).get(`/audit/changes/${roots.id}`);
    expect([hidden.status, hidden.body.message]).toEqual([404, 'Change not found']);
    expect((await as(t.audit).get(`/audit/changes/${randomUUID()}`)).status).toBe(404);
  });

  test('a business document is named by its number, a draft without one by its type; dates are the tenant\'s local days (masters.time_zone)', async () => {
    const docId = randomUUID();
    const draftId = randomUUID();
    await owner.query(`insert into documents (id, tenant_id, doc_type, number, status, company_id) values ($1, $2, 'MR', 'MR-2026-0007', 'draft', $3), ($4, $2, 'PO', null, 'draft', $3)`, [docId, tenantId, companyId, draftId]);
    // 00:30 in India on the 30th is the 29th in UTC
    await owner.query(`insert into change_log (tenant_id, doc_type, doc_id, action, user_id, at) values
      ($1, 'MR', $2, 'create', $3, '2026-10-29T18:00:00Z'), ($1, 'MR', $2, 'transition', $3, '2026-10-29T19:00:00Z'), ($1, 'MR', $2, 'cancel', $3, '2026-10-30T18:29:59Z'),
      ($1, 'PO', $4, 'create', $3, '2026-10-29T19:00:00Z')`, [tenantId, docId, ids.ravi, draftId]);
    const actions = async (q: string) => (await as(t.audit).get(`/audit/changes?docType=MR${q}`)).body.data.data.map((r: Row) => r.action);
    expect(await actions('&from=2026-10-30&to=2026-10-30')).toEqual(['cancel', 'transition']);
    expect(await actions('&to=2026-10-29')).toEqual(['create']);
    expect(await actions('&from=2026-10-31')).toEqual([]);
    expect((await as(t.audit).get('/audit/changes?docType=MR')).body.data.data[0]).toMatchObject({ number: 'MR-2026-0007', label: 'MR-2026-0007', user: { name: 'Ravi' } });
    expect((await as(t.audit).get('/audit/changes?docType=PO')).body.data.data[0]).toMatchObject({ number: null, label: 'Draft PO' });
    expect(rowsOf(await as(t.audit).get('/audit/changes?q=MR-2026'))).toHaveLength(3);
    // Another time zone moves the days
    await http().put('/admin/settings/masters.time_zone').set('Authorization', `Bearer ${t.root}`).send({ value: 'UTC' });
    expect(await actions('&from=2026-10-30&to=2026-10-30')).toEqual(['cancel']);
    expect((await as(t.audit).get('/audit/changes?from=2026-02-30')).body.message).toBe('From is a date YYYY-MM-DD ("2026-02-30")');
    expect((await as(t.audit).get('/audit/changes?from=2026-10-31&to=2026-10-30')).body.message).toBe('From (2026-10-31) is after To (2026-10-30)');
  });

  test('deletelogs_read: your own changes, whatever the filter; someone else\'s refused; everyone\'s need audit_read for the whole tenant', async () => {
    const { stores } = await someChanges();
    expect(rowsOf(await as(t.ravi).get('/audit/changes'))).toEqual([['create', 'DEPARTMENT', 'Dispatch', 'Ravi']]);
    expect(rowsOf(await as(t.ravi).get('/audit/changes?docType=DEPARTMENT&action=create'))).toHaveLength(1);
    const refused = await as(t.ravi).get(`/audit/changes?userId=${ids.root}`);
    expect([refused.status, refused.body.message]).toEqual([403, "You may see only your own changes: everyone's need the right audit_read for the whole tenant"]);
    expect((await as(t.ravi).get(`/audit/users/${ids.root}`)).status).toBe(403);
    expect(rowsOf(await as(t.ravi).get(`/audit/users/${ids.ravi}`))).toHaveLength(1);
    // Root's department: none of its changes are Ravi's
    expect(rowsOf(await as(t.ravi).get(`/audit/documents/${stores.id}`))).toEqual([]);
    expect((await as(t.ravi).get('/audit/doc-types')).body.data).toEqual([{ docType: 'DEPARTMENT', label: null, count: 1, lastAt: expect.any(String) }]);
    // audit_read given for a plant: the change log is the tenant's, so their own only
    expect(rowsOf(await as(t.plantaudit).get('/audit/changes'))).toEqual([]);
    expect((await as(t.plantaudit).get('/audit/statistics')).body.message).toBe('The change log needs the right audit_read for the whole tenant');
    expect((await as(t.ravi).get('/audit/statistics')).body.message).toBe('You do not have the right to do this (audit_read)');
    // A Super Admin reads it all
    expect(rowsOf(await as(t.root).get('/audit/changes?docType=DEPARTMENT'))).toHaveLength(3);
  });

  test('without deletelogs_read nothing of the change log; a role\'s name gives nothing (the current app let any "admin" role read it all)', async () => {
    await someChanges();
    await as(t.store).post('/departments', { name: 'Packing' });
    for (const user of ['store', 'storeadmin']) {
      for (const path of ['/audit/changes', `/audit/changes/${randomUUID()}`, `/audit/users/${ids[user]}`, `/audit/documents/${randomUUID()}`, '/audit/doc-types']) {
        const res = await as(t[user]).get(path);
        expect([user, path, res.status, res.body]).toEqual([user, path, 403, { status: false, message: 'You do not have the right to do this (deletelogs_read)' }]);
      }
      expect((await as(t[user]).get('/audit/statistics')).status).toBe(403);
    }
  });

  test('a record\'s change history in the core: audit_read for the whole tenant (it was open to anyone signed in)', async () => {
    const { stores } = await someChanges();
    const history = await as(t.audit).get(`/documents/${stores.id}/changes`);
    expect([history.status, history.body.data.map((c: { action: string }) => c.action)]).toEqual([200, ['create', 'update']]);
    expect((await as(t.root).get(`/documents/${ids.ravi}/changes`)).status).toBe(200);
    const clerk = await as(t.ravi).get(`/documents/${stores.id}/changes`);
    expect([clerk.status, clerk.body.message]).toEqual([403, 'You do not have the right to do this (audit_read)']);
    // A user's history (roles given, impersonations) is no longer anyone's to read
    expect((await as(t.store).get(`/documents/${ids.root}/changes`)).status).toBe(403);
    const plant = await as(t.plantaudit).get(`/documents/${stores.id}/changes`);
    expect([plant.status, plant.body.message]).toEqual([403, 'The change log needs the right audit_read for the whole tenant']);
  });

  test('counts for a period: in all, by action, document type and user (the system\'s too); the document types for the filter', async () => {
    await someChanges();
    const stats = (await as(t.audit).get('/audit/statistics')).body.data;
    expect(stats).toEqual({
      total: 5,
      byAction: { create: 4, update: 1 },
      byDocType: [{ docType: 'DEPARTMENT', count: 3 }, { docType: 'COMPANY', count: 1 }, { docType: 'PLANT', count: 1 }],
      byUser: [
        { userId: ids.root, name: 'Root', userName: 'root', count: 2 },
        { userId: null, name: 'The system', userName: null, count: 2 },
        { userId: ids.ravi, name: 'Ravi', userName: 'ravi', count: 1 },
      ],
    });
    expect((await as(t.audit).get('/audit/statistics?from=2000-01-01&to=2000-01-31')).body.data.total).toBe(0);
    expect((await as(t.audit).get('/audit/statistics?to=2000-13-01')).body.message).toBe('To is a date YYYY-MM-DD ("2000-13-01")');
    expect((await as(t.audit).get('/audit/doc-types')).body.data.map((d: { docType: string; count: number }) => [d.docType, d.count])).toEqual([['COMPANY', 1], ['DEPARTMENT', 3], ['PLANT', 1]]);
  });

  test('an administrator acting as a user: the start is recorded, and every change meanwhile names them', async () => {
    const start = (await as(t.support).post(`/auth/impersonate/${ids.ravi}`, { reason: 'show him' })).body;
    const made = (await as(start.token).post('/departments', { name: 'Packing' })).body.data;
    await as(t.ravi).post('/departments', { name: 'Ravi himself' });
    const rows = ((await as(t.audit).get('/audit/changes')).body.data.data as Row[]).slice(0, 3);
    expect(rows.map((r) => [r.action, r.docType, r.label, r.user?.name, r.impersonatedBy?.name ?? null])).toEqual([
      ['create', 'DEPARTMENT', 'Ravi himself', 'Ravi', null],
      ['create', 'DEPARTMENT', 'Packing', 'Ravi', 'Sonal Support'],
      ['impersonate', 'USER', 'ravi', 'Sonal Support', null],
    ]);
    expect(rows[1].docId).toBe(made.id);
    expect(rows[2]).toMatchObject({ reason: 'show him', changes: [{ field: 'impersonation', from: null, to: { by: 'support', until: start.expiresAt } }] });
    expect(rowsOf(await as(t.audit).get('/audit/changes?action=impersonate'))).toHaveLength(1);
    // Ravi reads his own changes: the one made as him is his, and names who made it
    expect((await as(t.ravi).get('/audit/changes')).body.data.data.map((r: Row) => [r.label, r.impersonatedBy?.name ?? null])).toEqual([['Ravi himself', null], ['Packing', 'Sonal Support']]);
  });

  test('reading never writes; another company\'s changes are never seen', async () => {
    const { stores } = await someChanges();
    const counts = async () => (await owner.query(`select (select count(*) from change_log)::int as c, (select count(*) from outbox_events)::int as o, (select count(*) from settings)::int as s`)).rows[0];
    const before = await counts();
    const one = (await as(t.audit).get('/audit/changes')).body.data.data[0].id;
    for (const path of ['/audit/changes', `/audit/changes/${one}`, `/audit/users/${ids.root}`, `/audit/documents/${stores.id}`, '/audit/statistics', '/audit/doc-types',
      '/audit/changes?from=2026-01-01&to=2026-12-31', `/documents/${stores.id}/changes`]) {
      expect([path, (await as(t.audit).get(path)).status]).toEqual([path, 200]);
    }
    expect(await counts()).toEqual(before);
    const hash = await bcrypt.hash(PW, 4);
    const [bravoRoot] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'root', 'Bravo Root', $2) returning id`, [bravoId, hash])).rows;
    const [sa] = (await owner.query(`insert into roles (tenant_id, name, all_rights) values ($1, 'Super Admin', true) returning id`, [bravoId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [bravoId, bravoRoot.id, sa.id]);
    const bravo = await tokenOf('root', 'bravo');
    expect((await as(bravo).get('/audit/changes')).body.data.data).toEqual([]);
    expect((await as(bravo).get(`/audit/users/${ids.root}`)).body.data.data).toEqual([]);
    expect((await as(bravo).get(`/audit/changes/${one}`)).status).toBe(404);
    expect((await as(bravo).get(`/documents/${stores.id}/changes`)).body.data).toEqual([]);
    expect((await as(bravo).get('/audit/statistics')).body.data.total).toBe(0);
    expect((await as(bravo).get('/audit/doc-types')).body.data).toEqual([]);
  });
});
