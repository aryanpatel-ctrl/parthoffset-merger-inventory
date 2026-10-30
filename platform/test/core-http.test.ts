/**
 * The core's endpoints through HTTP: rights, the answer envelope, organisation structure, settings.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { z } from 'zod';
import { SettingsService } from '../src/core/settings/settings.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let admin: string;
let clerk: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  app.get(SettingsService).define({ key: 'mr_review_required', label: 'MRs need a review', schema: z.boolean(), default: true, scopes: ['tenant', 'company'] });
  owner = new Pool({ connectionString: inject('ownerUrl') });
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: t }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const hash = await bcrypt.hash('pw', 4);
  const r = (await owner.query(`insert into roles (tenant_id, name) values ($1, 'Super Admin'), ($1, 'Store clerk') returning id`, [t])).rows;
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'admin', 'Admin', $2), ($1, 'clerk', 'Clerk', $2) returning id`, [t, hash])).rows;
  await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)', [t, u[0].id, r[0].id, u[1].id, r[1].id]);
  const login = async (userName: string) => (await http().post('/admin/auth/login').send({ userName, password: 'pw' })).body.accessToken;
  [admin, clerk] = [await login('admin'), await login('clerk')];
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

test('organisation: a clerk without the right is refused; the admin builds company → plant → store', async () => {
  const refused = await http().post('/admin/org/companies').set('Authorization', `Bearer ${clerk}`).send({ code: 'ACME', name: 'Acme' });
  expect(refused.status).toBe(403);
  expect(refused.body).toEqual({ status: false, message: 'You do not have the right to do this (org_manage)' });

  const company = await http().post('/admin/org/companies').set('Authorization', `Bearer ${admin}`).send({ code: 'ACME', name: 'Acme Cartons', gstin: '24AAACA1234A1ZQ' });
  expect(company.status).toBe(201);
  expect(company.body).toMatchObject({ status: true, message: 'Company created', data: { code: 'ACME', stateCode: '24' } });
  const plant = await http().post('/admin/org/plants').set('Authorization', `Bearer ${admin}`).send({ companyId: company.body.data.id, code: 'AHD', name: 'Ahmedabad' });
  await http().post('/admin/org/storage-locations').set('Authorization', `Bearer ${admin}`).send({ plantId: plant.body.data.id, code: 'STORE', name: 'Main store' });

  const dup = await http().post('/admin/org/companies').set('Authorization', `Bearer ${admin}`).send({ code: 'ACME', name: 'Again' });
  expect([dup.status, dup.body]).toEqual([409, { status: false, message: 'A company with code ACME already exists' }]);

  // Reading the structure needs only a signed-in user
  const s = await http().get('/admin/org/structure').set('Authorization', `Bearer ${clerk}`);
  expect(s.body.data.map((c: { code: string; plants: { code: string; storageLocations: { code: string }[] }[] }) => [c.code, c.plants.map((p) => [p.code, p.storageLocations.map((l) => l.code)])]))
    .toEqual([['ACME', [['AHD', ['STORE']]]]]);
});

test('settings: read with settings_read (the current app\'s inventorySettings_read), set only with settings_manage, value checked', async () => {
  const refused = await http().get('/admin/settings/mr_review_required').set('Authorization', `Bearer ${clerk}`);
  expect([refused.status, refused.body]).toEqual([403, { status: false, message: 'You do not have the right to do this (settings_read)' }]);
  await owner.query(`update roles set permissions = '{settings_read}' where name = 'Store clerk'`);
  const read = await http().get('/admin/settings/mr_review_required').set('Authorization', `Bearer ${clerk}`);
  expect(read.body).toEqual({ status: true, message: 'Setting', data: { value: true, from: 'default' } });
  expect((await http().put('/admin/settings/mr_review_required').set('Authorization', `Bearer ${clerk}`).send({ value: false })).status).toBe(403);
  await owner.query(`update roles set permissions = '{}' where name = 'Store clerk'`);
  const bad = await http().put('/admin/settings/mr_review_required').set('Authorization', `Bearer ${admin}`).send({ value: 'no' });
  expect(bad.status).toBe(422);
  const set = await http().put('/admin/settings/mr_review_required').set('Authorization', `Bearer ${admin}`).send({ value: false });
  expect(set.body.data).toEqual({ value: false, from: 'tenant' });
});

test('a document id that is not a uuid, or not found: clear refusals', async () => {
  expect((await http().get('/admin/documents/abc/flow').set('Authorization', `Bearer ${admin}`)).status).toBe(400);
  const missing = await http().get('/admin/documents/00000000-0000-4000-8000-000000000000/flow').set('Authorization', `Bearer ${admin}`);
  expect([missing.status, missing.body]).toEqual([404, { status: false, message: 'Document not found' }]);
});
