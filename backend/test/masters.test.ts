/**
 * Items and suppliers through the API, on the database: codes, details by type, units and conversions, change
 * documents, lists, rights, and the tenant's own code pattern (Parth Offset keeps PARS0001).
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { ItemsService } from '../src/modules/masters/items.service';
import { DbService } from '../src/db/db.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let admin: string;
let buyer: string;

const as = (token: string) => ({
  get: (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object) => http().put(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const artCard = { itemType: 'paper', hsnCode: '4810', gstRate: 18, attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } };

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
  [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const hash = await bcrypt.hash('pw', 4);
  const r = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'), ($1, 'Buyer', '{item_read,supplier_read,supplier_create}') returning id`, [tenantId])).rows;
  await owner.query('update roles set all_rights = true where id = $1', [r[0].id]);
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'admin', 'Admin', $2), ($1, 'buyer', 'Buyer', $2) returning id`, [tenantId, hash])).rows;
  await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)', [tenantId, u[0].id, r[0].id, u[1].id, r[1].id]);
  const login = async (userName: string) => (await http().post('/admin/auth/login').send({ userName, password: 'pw' })).body.accessToken;
  [admin, buyer] = [await login('admin'), await login('buyer')];
});

describe('items', () => {
  test('paper: code by type, name from its details, Ream and Kg conversions, standard answer', async () => {
    const res = await as(admin).post('/items', artCard);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: true, message: 'Item created' });
    const item = res.body.data;
    expect(item).toMatchObject({ code: 'PAP00001', itemType: 'paper', name: 'Art Card - 300 GSM - ITC', stockUom: 'Sheets', hsnCode: '4810', gstRate: 18, status: 1 });
    expect(item.purchaseUoms.map((u: { uom: string; factor: number }) => [u.uom, Math.round(u.factor * 100) / 100])).toEqual([['Kg', 6.24], ['Ream', 500]]);
    const ink = (await as(admin).post('/items', { itemType: 'ink', name: 'Process Cyan', hsnCode: '3215' })).body.data;
    expect([ink.code, ink.stockUom]).toEqual(['INK00001', 'Kg']);
    // Another paper (one active item per name and type)
    expect((await as(admin).post('/items', { ...artCard, attributes: { ...artCard.attributes, gsm: 350 } })).body.data.code).toBe('PAP00002');
  });

  test('details are checked by type; units must be known and convert from the stock unit', async () => {
    const bad = async (body: object) => (await as(admin).post('/items', body)).body.message;
    expect(await bad({ itemType: 'paper', attributes: { quality: 'Art Card' } })).toMatch(/Paper details: gsm/);
    expect(await bad({ itemType: 'board' })).toMatch(/Unknown item type "board"/);
    expect(await bad({ itemType: 'other' })).toBe('An item needs a name');
    expect(await bad({ ...artCard, purchaseUoms: [{ uom: 'Sheets', factor: 1 }] })).toBe('Sheets is the stock unit: it needs no conversion');
    expect(await bad({ ...artCard, purchaseUoms: [{ uom: 'Ream', factor: 0 }] })).toBe('1 Ream must be more than 0 Sheets');
    expect(await bad({ ...artCard, rate: 9, rateUom: 'Ltr' })).toBe("The rate's unit Ltr is not one of this item's units");
    expect(await bad({ ...artCard, hsnCode: '48' })).toMatch(/HSN code is 4, 6 or 8 digits/);
  });

  test('editing paper details renames it; every change is in its change documents; code and type never change', async () => {
    const item = (await as(admin).post('/items', artCard)).body.data;
    const edited = await as(admin).patch(`/items/${item.id}`, { attributes: { ...artCard.attributes, gsm: 350 }, shelfLifeDays: 365 });
    expect(edited.body.data).toMatchObject({ name: 'Art Card - 350 GSM - ITC', shelfLifeDays: 365 });
    // The calculated Kg conversion follows the GSM (350 GSM: fewer sheets per kg); a factor set by hand would be kept
    const kg = (i: { purchaseUoms: { uom: string; factor: number }[] }) => i.purchaseUoms.find((u) => u.uom === 'Kg')?.factor;
    expect(kg(edited.body.data)).toBe(5.348527);
    await as(admin).patch(`/items/${item.id}`, { purchaseUoms: [{ uom: 'Ream', factor: 500 }, { uom: 'Kg', factor: 5.4 }] });
    // A name given by hand is kept when the details change again
    await as(admin).patch(`/items/${item.id}`, { name: 'Art Card 350 (ITC, special)' });
    const again = (await as(admin).patch(`/items/${item.id}`, { attributes: { ...artCard.attributes, gsm: 400 } })).body.data;
    expect(again.name).toBe('Art Card 350 (ITC, special)');
    expect(kg(again)).toBe(5.4);
    const changes = (await as(admin).get(`/documents/${item.id}/changes`)).body.data.map((c: { action: string; changes: { field: string }[] }) => [c.action, c.changes.map((x) => x.field)]);
    // A paper is a variant of its family's template (quality × GSM × mill, 0208): a new GSM moves it to that family's
    expect(changes).toEqual([
      ['create', ['code', 'name', 'itemType', 'variantOf']],
      ['update', ['name', 'shelfLifeDays', 'attributes', 'variantOf', 'purchaseUoms']],
      ['update', ['purchaseUoms']],
      ['update', ['name']],
      ['update', ['attributes', 'variantOf']],
    ]);
    expect((await as(admin).patch(`/items/${item.id}`, { itemType: 'ink' })).body.message).toBe("An item's type can't change: make a new item");
    expect((await as(admin).patch(`/items/${item.id}`, { code: 'X1' })).body.message).toBe("An item's code can't change");
  });

  test('the stock unit changes only while no document names the item: each module says where it is used (SAP: the base unit once used stays)', async () => {
    const ink = (await as(admin).post('/items', { itemType: 'ink', name: 'Process black', hsnCode: '3215', gstRate: 18 })).body.data;
    // Nothing names it yet: its unit may still change
    expect((await as(admin).patch(`/items/${ink.id}`, { stockUom: 'Ltr' })).body.data.stockUom).toBe('Ltr');
    // A reorder level (stock) names it: refused, saying where
    const [{ id: companyId }] = (await owner.query(`insert into companies (tenant_id, code, name) values ($1, 'ACME', 'Acme') returning id`, [tenantId])).rows;
    await owner.query(`insert into material_planning_policies (tenant_id, company_id, item_id, reorder_point, reorder_qty) values ($1, $2, $3, 10, 20)`, [tenantId, companyId, ink.id]);
    const refused = await as(admin).patch(`/items/${ink.id}`, { stockUom: 'Kg' });
    expect([refused.status, refused.body.message]).toEqual([422, "Process black's stock unit stays Ltr: its reorder levels keep quantities in it. Make a new item for Kg"]);
    // Its other details still change
    expect((await as(admin).patch(`/items/${ink.id}`, { stockUom: 'Ltr', description: 'for the CD 102' })).body.data.description).toBe('for the CD 102');
  });

  test('conversion to the stock unit; inactive items leave the list unless asked', async () => {
    const item = (await as(admin).post('/items', { ...artCard, purchaseUoms: [{ uom: 'Ream', factor: 500 }] })).body.data;
    const qty = await app.get(DbService).inContext({ tenantId }, (ctx) => app.get(ItemsService).toStockUnits(ctx, item.id, 5, 'ream'));
    expect(qty).toBe(2500);
    await as(admin).post('/items', { itemType: 'ink', name: 'Process Black' });
    await as(admin).post(`/items/${item.id}/status`, { status: 0, reason: 'mill stopped this quality' });
    const list = (await as(buyer).get('/items?limit=10')).body.data;
    expect(list.data.map((i: { name: string }) => i.name)).toEqual(['Process Black']);
    expect(list.pagination).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false });
    expect((await as(buyer).get('/items?status=all&type=paper&q=art')).body.data.data.map((i: { code: string }) => i.code)).toEqual([item.code]);
  });

  test('rights: the buyer may read items but not make them', async () => {
    const res = await as(buyer).post('/items', artCard);
    expect([res.status, res.body.message]).toEqual([403, 'You do not have the right to do this (item_create)']);
  });

  test('a code given by hand (import) is kept, and the counter skips it later', async () => {
    // Each paper of its own GSM (one active item per name and type)
    const ofGsm = (gsm: number) => ({ ...artCard, attributes: { ...artCard.attributes, gsm } });
    expect((await as(admin).post('/items', { ...ofGsm(250), code: 'pap00002' })).body.data.code).toBe('PAP00002');
    expect((await as(admin).post('/items', ofGsm(300))).body.data.code).toBe('PAP00001');
    expect((await as(admin).post('/items', ofGsm(350))).body.data.code).toBe('PAP00003');
    expect((await as(admin).post('/items', { ...ofGsm(400), code: 'PAP00003' })).body.message).toBe('Item code PAP00003 is already used');
  });
});

describe('suppliers', () => {
  const shree = { name: 'Shree Paper Mart', gstin: '27AAPFU0939F1ZV', email: 'patelaryan2707+sales-shreepaper-example@gmail.com', city: 'Mumbai', pincode: '400001', itemTypes: ['paper', 'packing'] };

  test('GST details: state and PAN from the GSTIN; a typing mistake in it is caught; one active supplier per GSTIN', async () => {
    const res = await as(buyer).post('/suppliers', shree);
    expect(res.body.data).toMatchObject({ code: 'SUP0001', gstRegistrationType: 'registered', stateCode: '27', pan: 'AAPFU0939F', email: 'patelaryan2707+sales-shreepaper-example@gmail.com' });
    expect((await as(buyer).post('/suppliers', { ...shree, name: 'Again' })).body.message).toBe('GSTIN 27AAPFU0939F1ZV is already supplier SUP0001 (Shree Paper Mart): edit that one instead');
    expect((await as(buyer).post('/suppliers', { ...shree, gstin: '27AAPFU0939F1ZW' })).body.message).toMatch(/wrong check character/);
    expect((await as(buyer).post('/suppliers', { name: 'Local Shop' })).body.message).toBe('A registered supplier needs its GSTIN');
    expect((await as(buyer).post('/suppliers', { name: 'Local Shop', gstRegistrationType: 'unregistered', gstin: '27AAPFU0939F1ZV' })).body.message).toMatch(/has no GSTIN/);
    expect((await as(buyer).post('/suppliers', { name: 'Local Shop', gstRegistrationType: 'unregistered', pincode: '12' })).body.message).toBe('Not a valid PIN code: 12');
    expect((await as(buyer).post('/suppliers', { name: 'Local Shop', gstRegistrationType: 'unregistered', itemTypes: ['paper'] })).body.data.code).toBe('SUP0002');
  });

  test('Parth Offset keeps its own supplier codes (PARS0001) through the tenant\'s code pattern', async () => {
    expect((await as(admin).put('/settings/code_pattern.supplier', { value: 'PARS{####}' })).body.data).toEqual({ value: 'PARS{####}', from: 'tenant' });
    expect((await as(buyer).post('/suppliers', shree)).body.data.code).toBe('PARS0001');
    expect((await as(admin).put('/settings/code_pattern.supplier', { value: 'PARS-{YYYY}-{#}' })).status).toBe(422);
  });

  test('list by what they supply; WhatsApp consent needs the number; edits are change documents', async () => {
    const s = (await as(buyer).post('/suppliers', shree)).body.data;
    await as(buyer).post('/suppliers', { name: 'Ink House', gstRegistrationType: 'unregistered', itemTypes: ['ink'] });
    expect((await as(buyer).get('/suppliers?itemType=paper')).body.data.data.map((x: { name: string }) => x.name)).toEqual(['Shree Paper Mart']);
    expect((await as(admin).post(`/suppliers/${s.id}/whatsapp-consent`, { given: true })).body.message).toBe("Add the supplier's WhatsApp number or group first");
    await as(admin).patch(`/suppliers/${s.id}`, { whatsappNumber: '+91 98765 43210', paymentTerms: '30 days' });
    const consent = (await as(admin).post(`/suppliers/${s.id}/whatsapp-consent`, { given: true })).body.data.whatsappConsent;
    expect(consent).toMatchObject({ given: true });
    const changes = (await as(admin).get(`/documents/${s.id}/changes`)).body.data.map((c: { changes: { field: string }[] }) => c.changes.map((x) => x.field));
    expect(changes).toEqual([['code', 'name'], ['paymentTerms', 'whatsappNumber'], ['whatsappConsent']]);
  });
});
