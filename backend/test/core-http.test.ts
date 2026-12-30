/**
 * The core's endpoints through HTTP: rights, the answer envelope, organisation structure, settings.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, test } from 'vitest';
import { z } from 'zod';
import { FORM_SETTINGS } from '../src/core/settings/form-settings';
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
  const r = (await owner.query(`insert into roles (tenant_id, name, all_rights) values ($1, 'Super Admin', true), ($1, 'Store clerk', false) returning id`, [t])).rows;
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

test('the versioned API: /api/v1/admin/… is /admin/… (a query string too); the current screens\' paths are not versioned', async () => {
  const plain = await http().get('/admin/org/structure').set('Authorization', `Bearer ${clerk}`);
  const v1 = await http().get('/api/v1/admin/org/structure').set('Authorization', `Bearer ${clerk}`);
  expect([v1.status, v1.body]).toEqual([plain.status, plain.body]);
  expect((await http().get('/api/v1/admin/org/structure?x=1').set('Authorization', `Bearer ${clerk}`)).body).toEqual(plain.body);
  // Still signed in only, and only version 1 and the platform's own API
  expect((await http().get('/api/v1/admin/org/structure')).status).toBe(401);
  expect((await http().get('/api/v2/admin/org/structure').set('Authorization', `Bearer ${clerk}`)).status).toBe(404);
  expect((await http().get('/api/v1/compat/admin/inventory/dashboard').set('Authorization', `Bearer ${clerk}`)).status).toBe(404);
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

test("the forms' own settings (owner decision 2026-10-31): anyone signed in reads them, for a company or plant; every other setting needs settings_read", async () => {
  // A fixed list: a setting is opened by a decision, never by being defined
  expect(FORM_SETTINGS).toEqual(['orders.max_days_back', 'orders.po_max_months_back', 'orders.default_days_to_deliver', 'orders.batch_validity_months', 'orders.batch_mfg_months_back', 'mr.advance_purchase_purpose_required', 'production.max_over_order', 'stock.stock_frozen_upto', 'stock.stock_frozen_upto_days', 'stock.gst_input_credit', 'stock.value_includes_po_charges',
    'receiving.over_receipt_percent', 'masters.time_zone']);
  const as = (token: string) => (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`);
  const company = (await http().post('/admin/org/companies').set('Authorization', `Bearer ${admin}`).send({ code: 'BETA', name: 'Beta Boxes' })).body.data;
  const plant = (await http().post('/admin/org/plants').set('Authorization', `Bearer ${admin}`).send({ companyId: company.id, code: 'SRT', name: 'Surat' })).body.data;
  await http().put('/admin/settings/mr.advance_purchase_purpose_required').set('Authorization', `Bearer ${admin}`).send({ value: false, plantId: plant.id });
  await http().put('/admin/settings/orders.max_days_back').set('Authorization', `Bearer ${admin}`).send({ value: 3 });

  // The clerk holds no right at all: all of them at once, or one, as GET /admin/settings/:key answers
  const all = await as(clerk)(`/form-settings?plantId=${plant.id}`);
  expect([all.status, all.body.message, all.body.data]).toEqual([200, 'Form settings', {
    'orders.max_days_back': { value: 3, from: 'tenant' }, 'orders.po_max_months_back': { value: 3, from: 'default' }, 'orders.default_days_to_deliver': { value: 15, from: 'default' },
    'orders.batch_validity_months': { value: [12, 18, 24, 30, 36], from: 'default' }, 'orders.batch_mfg_months_back': { value: 3, from: 'default' }, 'mr.advance_purchase_purpose_required': { value: false, from: 'plant' }, 'production.max_over_order': { value: 5000, from: 'default' },
    'stock.stock_frozen_upto': { value: null, from: 'default' }, 'stock.stock_frozen_upto_days': { value: 62, from: 'default' }, 'stock.gst_input_credit': { value: true, from: 'default' }, 'stock.value_includes_po_charges': { value: true, from: 'default' },
    'receiving.over_receipt_percent': { value: 0, from: 'default' }, 'masters.time_zone': { value: 'Asia/Kolkata', from: 'default' },
  }]);
  // The time zone (owner decision 2026-10-31): a tenant setting, read by anyone signed in, changed only with settings_manage
  await http().put('/admin/settings/masters.time_zone').set('Authorization', `Bearer ${admin}`).send({ value: 'Asia/Dubai' });
  expect((await as(clerk)('/form-settings/masters.time_zone')).body).toEqual({ status: true, message: 'Setting', data: { value: 'Asia/Dubai', from: 'tenant' } });
  expect((await as(clerk)(`/form-settings?plantId=${plant.id}`)).body.data['masters.time_zone']).toEqual({ value: 'Asia/Dubai', from: 'tenant' });
  expect((await http().put('/admin/settings/masters.time_zone').set('Authorization', `Bearer ${clerk}`).send({ value: 'Asia/Kolkata' })).status).toBe(403);
  expect((await as(clerk)('/form-settings')).body.data['mr.advance_purchase_purpose_required']).toEqual({ value: true, from: 'default' });
  expect((await as(clerk)(`/form-settings/mr.advance_purchase_purpose_required?plantId=${plant.id}`)).body).toEqual({ status: true, message: 'Setting', data: { value: false, from: 'plant' } });
  expect((await as(clerk)(`/form-settings/mr.advance_purchase_purpose_required?companyId=${company.id}`)).body.data).toEqual({ value: true, from: 'default' });
  // Any other setting: not one of the forms', and through the settings route only with settings_read
  for (const key of ['auth.login_max_failures', 'mail.alert_emails', 'mr_review_required', 'no.such']) {
    const res = await as(clerk)(`/form-settings/${key}`);
    expect([key, res.status, res.body.message]).toEqual([key, 404, `${key} is not one of the forms' settings: reading it needs the right settings_read (GET /admin/settings/${key})`]);
  }
  for (const key of ['auth.login_max_failures', 'mr.advance_purchase_purpose_required']) {
    expect([key, (await as(clerk)(`/settings/${key}`)).body]).toEqual([key, { status: false, message: 'You do not have the right to do this (settings_read)' }]);
  }
  // A plant that is not there; not signed in
  expect((await as(clerk)('/form-settings?plantId=00000000-0000-4000-8000-000000000000')).status).toBe(404);
  expect((await http().get('/admin/form-settings')).status).toBe(401);
  expect((await http().get('/admin/form-settings/orders.max_days_back')).status).toBe(401);
});

test('a document id that is not a uuid, or not found: clear refusals', async () => {
  expect((await http().get('/admin/documents/abc/flow').set('Authorization', `Bearer ${admin}`)).status).toBe(400);
  const missing = await http().get('/admin/documents/00000000-0000-4000-8000-000000000000/flow').set('Authorization', `Bearer ${admin}`);
  expect([missing.status, missing.body]).toEqual([404, { status: false, message: 'Document not found' }]);
});

test('long answers go out compressed when the browser takes it, the same content as without; a short one goes as it is', async () => {
  const ask = (path: string, encoding: string) => http().get(path).set('Authorization', `Bearer ${admin}`).set('Accept-Encoding', encoding);
  const plain = await ask('/compat/admin/permission/all', 'identity');
  const zipped = await ask('/compat/admin/permission/all', 'gzip');
  expect(plain.headers['content-encoding']).toBeUndefined();
  expect(zipped.headers['content-encoding']).toBe('gzip');
  expect(zipped.body).toEqual(plain.body);
  expect((await ask('/admin/org/structure', 'gzip')).headers['content-encoding']).toBeUndefined();
});
