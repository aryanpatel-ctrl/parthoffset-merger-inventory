/**
 * The order flow's masters through the API, on the database: paper types, categories and their paper types, order
 * modes (the standard list a tenant starts with), clients (codes by the tenant's pattern, GSTIN checks, one active
 * client per GSTIN and email, addresses), products (codes with the category, links to the tenant's own clients and
 * categories, rate and GSM changes with their reasons), change documents, rights and lists.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { DbService } from '../src/db/db.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { localToday } from '../src/modules/masters/domain/products';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let otherTenantId: string;
let admin: string;
let sales: string;

const as = (token: string) => ({
  get: (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object) => http().put(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const SUN_GSTIN = '27AAPFU0939F1ZV';
const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093', contactName: 'Asha Rao', contactPhone: '+91 98200 11111' };
const factory = { kind: 'factory', name: 'Halol unit', address: 'Plot 25, GIDC', state: 'Gujarat', city: 'Halol', district: 'Panchmahal', pincode: '389350' };
const sun = { name: 'Sun Pharma Ltd', gstin: SUN_GSTIN, email: 'HetnPatel2004+Purchase-SunPharma-Example@gmail.com', phone: '+91 22 4324 4324', addresses: [office] };
const today = () => localToday('Asia/Kolkata');
const inTenant = <T>(id: string, work: Parameters<DbService['inContext']>[1]) => app.get(DbService).inContext({ tenantId: id }, work) as Promise<T>;
const changesOf = async (id: string) => (await as(admin).get(`/documents/${id}/changes`)).body.data
  .map((c: { action: string; changes: { field: string }[]; reason: string | null }) => [c.action, c.changes.map((x) => x.field), c.reason]);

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
  [{ id: tenantId }, { id: otherTenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme'), ('bravo', 'Bravo') returning id`)).rows;
  const hash = await bcrypt.hash('pw', 4);
  const r = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'),
    ($1, 'Sales', '{client_read,client_create,product_read,category_read,paperType_read,orderMode_read}') returning id`, [tenantId])).rows;
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'admin', 'Admin', $2), ($1, 'sales', 'Sales', $2) returning id`, [tenantId, hash])).rows;
  await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)', [tenantId, u[0].id, r[0].id, u[1].id, r[1].id]);
  const login = async (userName: string) => (await http().post('/admin/auth/login').send({ userName, password: 'pw' })).body.accessToken;
  [admin, sales] = [await login('admin'), await login('sales')];
});

/** Paper types, the Box (L x B x H) and Label (L x B) categories and one client */
const setUp = async () => {
  const paper = async (name: string) => (await as(admin).post('/paper-types', { name })).body.data;
  const types = { art: await paper('Art Paper'), fbb: await paper('FBB'), map: await paper('Maplitho') };
  const box = (await as(admin).post('/categories', { name: 'Box', paperTypeIds: [types.fbb.id] })).body.data;
  const label = (await as(admin).post('/categories', { name: 'Label', paperTypeIds: [types.art.id, types.map.id] })).body.data;
  const client = (await as(admin).post('/clients', sun)).body.data;
  return { types, box, label, client };
};

describe('paper types and categories', () => {
  test('paper type codes from the name, one paper type per name; a category needs a paper type, its code from the name, unique, never changed', async () => {
    const created = await as(admin).post('/paper-types', { name: 'Art Paper' });
    expect([created.status, created.body.message]).toEqual([201, 'Paper type created']);
    expect(created.body.data).toMatchObject({ code: 'AP', name: 'Art Paper', status: 1 });
    expect((await as(admin).post('/paper-types', { name: ' art   paper ' })).body).toEqual({ status: false, message: 'Paper type Art Paper already exists' });
    const fbb = (await as(admin).post('/paper-types', { name: 'FBB' })).body.data;
    const map = (await as(admin).post('/paper-types', { name: 'Maplitho', code: 'map' })).body.data;
    expect([fbb.code, map.code]).toEqual(['FB', 'MAP']);

    const box = (await as(admin).post('/categories', { name: 'Box', paperTypeIds: [fbb.id] })).body.data;
    expect(box).toMatchObject({ code: 'BO', name: 'Box', sizeDimensions: 3, paperTypes: [{ id: fbb.id, name: 'FBB', code: 'FB', status: 1 }] });
    const bad = async (body: object) => (await as(admin).post('/categories', body)).body.message;
    expect(await bad({ name: 'Label' })).toBe('A category needs at least one paper type');
    expect(await bad({ name: 'Label', paperTypeIds: ['nonsense'] })).toBe('Not a valid paper type id: nonsense');
    const label = (await as(admin).post('/categories', { name: 'Label', paperTypeIds: [map.id, created.body.data.id, map.id] })).body.data;
    expect([label.code, label.sizeDimensions, label.paperTypes.map((p: { name: string }) => p.name)]).toEqual(['LB', 2, ['Art Paper', 'Maplitho']]);
    expect(await bad({ name: 'Boxes', code: 'bo', paperTypeIds: [fbb.id] })).toBe('Category code BO is already used by Box: give this category a code of its own');
    expect(await bad({ name: 'BOX', paperTypeIds: [fbb.id] })).toBe('Category Box already exists');
    expect(await bad({ name: '3D Box', paperTypeIds: [fbb.id] })).toBe('Give category 3D Box a code (1 to 6 capital letters or digits, starting with a letter)');
    expect((await as(admin).post('/categories', { name: '3D Box', code: 'td', paperTypeIds: [fbb.id], sizeDimensions: 3 })).body.data.code).toBe('TD');
    expect((await as(admin).post('/categories', { name: 'Bottle Label', paperTypeIds: [map.id] })).body.data.code).toBe('BL');
    // Odd input is refused in words, never a server error
    expect(await bad({ name: 'Tray', code: 12, paperTypeIds: [fbb.id] })).toBe('A category code is 1 to 6 capital letters or digits, starting with a letter ("12")');
    expect(await bad({ name: ['Tray'], paperTypeIds: [fbb.id] })).toBe('A category needs a name');
    expect((await as(admin).post(`/paper-types/${fbb.id}/status`, { status: 0, reason: { why: 'x' } })).body.message).toBe('Reason must be text');
    expect((await as(admin).get('/paper-types?q=a&q=b')).status).toBe(200);
    expect((await as(admin).patch(`/categories/${box.id}`, { code: 'BX' })).body.message).toBe("A category's code can't change: its products' codes carry it (BO)");
    // A renamed paper type gets the code of its new name
    expect((await as(admin).patch(`/paper-types/${fbb.id}`, { name: 'Folding Box Board' })).body.data.code).toBe('FB');
    expect((await as(admin).patch(`/paper-types/${map.id}`, { name: 'Maplitho Bond' })).body.data.code).toBe('MB');
  });

  test('an inactive paper type can\'t be added to a category but stays on those that have it; the order flow\'s check; lists and change documents', async () => {
    const { types, box, label } = await setUp();
    const off = await as(admin).post(`/paper-types/${types.fbb.id}/status`, { status: 0, reason: 'mill stopped FBB' });
    expect([off.body.message, off.body.data.status]).toEqual(['Paper type status changed', 0]);
    expect((await as(admin).post('/categories', { name: 'Mono Carton', paperTypeIds: [types.fbb.id] })).body.message).toBe('FBB is inactive');
    expect((await as(admin).patch(`/categories/${box.id}`, { name: 'Rigid Box', reason: 'renamed by sales' })).body.data).toMatchObject({ name: 'Rigid Box', code: 'BO', paperTypeIds: [types.fbb.id] });
    await as(admin).patch(`/categories/${label.id}`, { paperTypeIds: [types.art.id] });

    const categories = app.get(CategoriesService);
    const check = (categoryId: string, paperTypeId: string) => inTenant(tenantId, (ctx) => categories.assertPaperTypeAllowed(ctx, categoryId, paperTypeId))
      .then((r) => (r as { paperType: { name: string } }).paperType.name, (e: Error) => e.message);
    expect(await check(label.id, types.art.id)).toBe('Art Paper');
    expect(await check(label.id, types.map.id)).toBe('Maplitho is not a paper type of Label (it has: Art Paper)');
    expect(await check(box.id, types.fbb.id)).toBe('Paper type FBB is inactive');

    expect((await as(sales).get(`/categories?paperTypeId=${types.art.id}`)).body.data.data.map((c: { name: string }) => c.name)).toEqual(['Label']);
    const list = (await as(sales).get('/categories')).body.data;
    expect(list.data.map((c: { name: string; paperTypes: { name: string }[] }) => [c.name, c.paperTypes.map((p) => p.name)])).toEqual([['Label', ['Art Paper']], ['Rigid Box', ['FBB']]]);
    expect(list.pagination).toEqual({ total: 2, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false });
    expect((await as(sales).get('/paper-types')).body.data.data.map((p: { name: string }) => p.name)).toEqual(['Art Paper', 'Maplitho']);
    expect((await as(sales).get('/paper-types?status=all&q=fb')).body.data.data.map((p: { name: string }) => p.name)).toEqual(['FBB']);
    expect(await changesOf(box.id)).toEqual([['create', ['code', 'name', 'paperTypeIds'], null], ['update', ['name'], 'renamed by sales']]);
    expect(await changesOf(label.id)).toEqual([['create', ['code', 'name', 'paperTypeIds'], null], ['update', ['paperTypeIds'], null]]);
    expect(await changesOf(types.fbb.id)).toEqual([['create', ['code', 'name'], null], ['update', ['status'], 'mill stopped FBB']]);
    // Rights: sales reads, never makes masters of the factory
    expect((await as(sales).post('/paper-types', { name: 'Kraft' })).status).toBe(403);
  });
});

describe('order modes', () => {
  test('a tenant starts with the standard list (test mode adds it on reset); modes can be added, renamed, deactivated', async () => {
    const names = (res: { body: { data: { data: { name: string }[] } } }) => res.body.data.data.map((m) => m.name);
    const added = await as(admin).post('/order-modes/standard');
    expect([added.body.message, names(added)]).toEqual(['Standard order modes added', ['Courier', 'EMail', 'Physical', 'Whatsapp']]);
    expect(names(await as(admin).post('/order-modes/standard'))).toEqual(['Courier', 'EMail', 'Physical', 'Whatsapp']);
    expect((await as(admin).post('/order-modes', { name: 'whatsapp' })).body.message).toBe('Order mode Whatsapp already exists');
    const phone = (await as(admin).post('/order-modes', { name: 'Phone call' })).body.data;
    expect((await as(admin).patch(`/order-modes/${phone.id}`, { name: 'Telephone' })).body.data.name).toBe('Telephone');
    const courier = (await as(sales).get('/order-modes?q=cour')).body.data.data[0];
    await as(admin).post(`/order-modes/${courier.id}/status`, { status: 0, reason: 'no courier orders any more' });
    expect(names(await as(sales).get('/order-modes'))).toEqual(['EMail', 'Physical', 'Telephone', 'Whatsapp']);
    // Adding the standard list again leaves a deactivated one as it is
    await as(admin).post('/order-modes/standard');
    expect((await as(admin).get(`/order-modes/${courier.id}`)).body.data.status).toBe(0);
    expect((await as(admin).post('/order-modes', { name: 'courier' })).body.message).toBe('Order mode Courier already exists (inactive: make it active again instead)');
    expect((await as(sales).post('/order-modes', { name: 'Fax' })).body.message).toBe('You do not have the right to do this (orderMode_create)');

    const session = (await http().post('/__test/reset')).body;
    const seeded = await http().get('/admin/order-modes').set('Authorization', `Bearer ${session.token}`);
    expect(names(seeded)).toEqual(['Courier', 'EMail', 'Physical', 'Whatsapp']);
  });
});

describe('clients', () => {
  test('codes: the neutral default, previewed without being taken; a code given by hand is kept and skipped', async () => {
    expect((await as(sales).get('/clients/next-code')).body).toEqual({ status: true, message: 'Next client code', data: { code: 'CLI0001' } });
    expect((await as(sales).get('/clients/next-code')).body.data.code).toBe('CLI0001');
    // The place of supply must be known: no GSTIN, so an address with its state
    expect((await as(sales).post('/clients', { name: 'Local Print Buyer' })).body.message).toBe("Give the client's GSTIN or its address with the state: GST needs the place of supply");
    const first = (await as(sales).post('/clients', { name: 'Local Print Buyer', addresses: [factory] })).body.data;
    expect(first).toMatchObject({ code: 'CLI0001', gstRegistrationType: 'unregistered', gstin: null, stateCode: '24', addresses: [{ state: 'Gujarat' }], status: 1, warnings: [] });
    expect((await as(admin).patch(`/clients/${first.id}`, { addresses: [] })).body.message).toBe("Give the client's GSTIN or its address with the state: GST needs the place of supply");
    expect((await as(sales).post('/clients', { name: 'Imported', code: 'cli0002', addresses: [factory] })).body.data.code).toBe('CLI0002');
    expect((await as(sales).get('/clients/next-code')).body.data.code).toBe('CLI0003');
    expect((await as(sales).post('/clients', { name: 'Third', addresses: [factory] })).body.data.code).toBe('CLI0003');
    expect((await as(sales).post('/clients', { name: 'Again', code: 'CLI0003', addresses: [factory] })).body.message).toBe('Client code CLI0003 is already used');
    expect((await as(admin).patch(`/clients/${first.id}`, { code: 'CLI0009' })).body.message).toBe("A client's code can't change");
  });

  test('Parth Offset keeps its client codes (PARC0001) through the tenant\'s code pattern', async () => {
    expect((await as(admin).put('/settings/code_pattern.client', { value: 'PARC{####}' })).body.data).toEqual({ value: 'PARC{####}', from: 'tenant' });
    expect((await as(sales).post('/clients', sun)).body.data.code).toBe('PARC0001');
    expect((await as(admin).put('/settings/code_pattern.client', { value: 'PARC{####}{CAT}' })).status).toBe(422);
  });

  test('GST details from the GSTIN, a typing mistake caught; a GSTIN or email another active client has is saved with a warning naming it (SAP duplicate check)', async () => {
    const c = (await as(sales).post('/clients', sun)).body.data;
    expect(c).toMatchObject({ code: 'CLI0001', gstRegistrationType: 'registered', gstin: SUN_GSTIN, pan: 'AAPFU0939F', stateCode: '27', email: 'hetnpatel2004+purchase-sunpharma-example@gmail.com' });
    const refused = async (body: object) => { const r = await as(sales).post('/clients', body); return [r.status, r.body.message]; };
    expect(await refused({ name: 'Other', gstin: '27AAPFU0939F1ZW' })).toEqual([422, 'GSTIN 27AAPFU0939F1ZW has a wrong check character: check it for a typing mistake']);
    // The form asks while typing
    expect((await as(sales).get(`/clients/duplicates?email=${encodeURIComponent('HETNPATEL2004+purchase-sunpharma-example@gmail.com')}`)).body.data).toEqual({ warnings: ['Email hetnpatel2004+purchase-sunpharma-example@gmail.com is also client CLI0001 (Sun Pharma Ltd)'] });
    expect((await as(sales).get(`/clients/duplicates?email=${encodeURIComponent('hetnpatel2004+purchase-sunpharma-example@gmail.com')}&exceptId=${c.id}`)).body.data).toEqual({ warnings: [] });
    expect(await refused({ name: 'Other', email: 'not-an-email' })).toEqual([422, 'Not a valid email: not-an-email']);
    expect(await refused({ name: 'Other', phone: 'call me' })).toEqual([422, 'Not a valid phone: call me']);
    expect(await refused({ name: 'Other', gstRegistrationType: 'sez' })).toEqual([422, 'A sez client needs its GSTIN']);
    expect(await refused({ name: 'Other', gstin: SUN_GSTIN, pan: 'ABCDE1234F' })).toEqual([422, `The PAN ABCDE1234F is not the one in GSTIN ${SUN_GSTIN} (AAPFU0939F)`]);
    expect((await as(sales).post('/clients', { name: 'Berlin Pharma GmbH', gstRegistrationType: 'overseas', taxId: 'DE811569869', addresses: [{ kind: 'office', address: 'Unter den Linden 1', country: 'Germany', pincode: '10117' }] })).body.data)
      .toMatchObject({ code: 'CLI0002', gstRegistrationType: 'overseas', taxId: 'DE811569869', addresses: [{ country: 'Germany', state: null }] });

    // A second client with the same GSTIN (another division of the company): allowed, and found by its GSTIN
    const division = (await as(sales).post('/clients', { ...sun, name: 'Sun Pharma Ltd (OTC division)', email: 'hetnpatel2004+otc-sunpharma-example@gmail.com' })).body.data;
    expect([division.code, division.gstin, division.warnings]).toEqual(['CLI0003', SUN_GSTIN, [`GSTIN ${SUN_GSTIN} is also client CLI0001 (Sun Pharma Ltd)`]]);
    expect((await as(sales).get(`/clients?q=${SUN_GSTIN}`)).body.data.data.map((x: { code: string }) => x.code)).toEqual(['CLI0001', 'CLI0003']);

    // An inactive client is no duplicate; made active again, it is warned about the clients that have its details now
    await as(admin).post(`/clients/${c.id}/status`, { status: 0, reason: 'company merged into Sun Pharma Industries' });
    const next = (await as(sales).post('/clients', { ...sun, name: 'Sun Pharma Industries' })).body.data;
    expect([next.code, next.email, next.warnings]).toEqual(['CLI0004', 'hetnpatel2004+purchase-sunpharma-example@gmail.com', [`GSTIN ${SUN_GSTIN} is also client CLI0003 (Sun Pharma Ltd (OTC division))`]]);
    const back = await as(admin).post(`/clients/${c.id}/status`, { status: 1 });
    expect([back.status, back.body.data.status, back.body.data.warnings]).toEqual([201, 1, [
      `GSTIN ${SUN_GSTIN} is also clients CLI0003 (Sun Pharma Ltd (OTC division)), CLI0004 (Sun Pharma Industries)`,
      'Email hetnpatel2004+purchase-sunpharma-example@gmail.com is also client CLI0004 (Sun Pharma Industries)',
    ]]);
    const other = gstin('24AAACA1234A1Z');
    expect((await as(admin).patch(`/clients/${next.id}`, { gstin: other, email: 'hetnpatel2004+buy-sunpharma-example@gmail.com' })).body.data).toMatchObject({ gstin: other, stateCode: '24', pan: 'AAACA1234A' });
    // With no registration type sent, removing the GSTIN makes the client unregistered (its GST state now from its
    // office in Maharashtra), adding one registered
    expect((await as(admin).patch(`/clients/${next.id}`, { gstin: null })).body.data).toMatchObject({ gstRegistrationType: 'unregistered', gstin: null, pan: null, stateCode: '27' });
    expect((await as(admin).patch(`/clients/${next.id}`, { gstin: other })).body.data).toMatchObject({ gstRegistrationType: 'registered', pan: 'AAACA1234A' });
    expect((await as(admin).patch(`/clients/${next.id}`, { gstRegistrationType: 'registered', gstin: null })).body.message).toBe('A registered client needs its GSTIN');
    expect((await as(admin).patch(`/clients/${next.id}`, { gstRegistrationType: 'sez' })).body.data.gstRegistrationType).toBe('sez');
    expect((await as(admin).patch(`/clients/${next.id}`, { gstin: null })).body.message).toBe('A sez client needs its GSTIN');
    expect((await as(admin).post(`/clients/${c.id}/status`, { status: 1 })).body.data.status).toBe(1);
    expect((await changesOf(next.id)).map((x: unknown[]) => x[1])).toEqual([['code', 'name'], ['gstin', 'pan', 'stateCode', 'email'], ['gstRegistrationType', 'gstin', 'pan', 'stateCode'],
      ['gstRegistrationType', 'gstin', 'pan', 'stateCode'], ['gstRegistrationType']]);
  });

  test('an unregistered client\'s GST state is its billing address\'s (the office, else the first address), on the GST state list; overseas has none (export)', async () => {
    const local = (await as(sales).post('/clients', { name: 'Local Print Buyer', addresses: [factory] })).body.data;
    expect([local.gstRegistrationType, local.stateCode]).toEqual(['unregistered', '24']);
    // The office is the billing address, wherever it is in the list; the list shows the state too
    const both = (await as(admin).patch(`/clients/${local.id}`, { addresses: [factory, office], reason: 'billing office in Mumbai' })).body.data;
    expect(both.stateCode).toBe('27');
    expect((await as(sales).get(`/clients?q=${encodeURIComponent('Local Print')}`)).body.data.data.map((c: { stateCode: string }) => c.stateCode)).toEqual(['27']);
    // Back to the factory alone; each change of the state in the change documents
    expect((await as(admin).patch(`/clients/${local.id}`, { addresses: [both.addresses[0]] })).body.data.stateCode).toBe('24');
    expect((await changesOf(local.id)).map((x: unknown[]) => x[1])).toEqual([['code', 'name'], ['stateCode', 'addresses'], ['stateCode', 'addresses']]);
    // A state that is not on the list, or an address abroad without the client being overseas, is refused
    const refused = async (addresses: object[]) => { const r = await as(sales).post('/clients', { name: 'Typo Traders', addresses }); return [r.status, r.body.message]; };
    expect(await refused([{ ...factory, state: 'Gujrat' }])).toEqual([422, 'Factory address 1: "Gujrat" is not a state or union territory of India (GST state list): check its spelling']);
    expect(await refused([{ kind: 'office', address: 'Unter den Linden 1', country: 'Germany', pincode: '10117' }]))
      .toEqual([422, 'Office address 1 is in Germany: a client without a GSTIN takes its GST state from its address in India; make it overseas (export) or give its GSTIN']);
    // A registered client's state stays its GSTIN's whatever its addresses say; an overseas client has none
    expect((await as(sales).post('/clients', { ...sun, addresses: [factory] })).body.data.stateCode).toBe('27');
    expect((await as(sales).post('/clients', { name: 'Berlin Pharma GmbH', gstRegistrationType: 'overseas', addresses: [{ kind: 'office', address: 'Unter den Linden 1', country: 'Germany', pincode: '10117' }] })).body.data)
      .toMatchObject({ gstRegistrationType: 'overseas', stateCode: null });
  });

  test('addresses: one office and up to three factories, Indian ones complete; edits keep their ids; change documents', async () => {
    const c = (await as(sales).post('/clients', { ...sun, addresses: [office, factory] })).body.data;
    const [o, f] = c.addresses;
    expect([o.kind, f.kind, f.name, typeof f.id]).toEqual(['office', 'factory', 'Halol unit', 'string']);
    // Sent back unchanged: nothing changes
    expect((await as(admin).patch(`/clients/${c.id}`, { addresses: c.addresses, reason: 'checked' })).body.data.addresses).toEqual(c.addresses);
    // The factory's city changes, a unit is added: the two kept addresses keep their ids
    const edited = (await as(admin).patch(`/clients/${c.id}`, {
      addresses: [o, { ...f, city: 'Halol GIDC' }, { kind: 'factory', name: 'Sanand unit', address: 'Survey 11', state: 'Gujarat', city: 'Sanand', district: 'Ahmedabad', pincode: '382110' }],
      reason: 'new unit at Sanand',
    })).body.data;
    expect(edited.addresses.map((a: { id: string; city: string }) => [a.id === o.id ? 'o' : a.id === f.id ? 'f' : 'new', a.city])).toEqual([['o', 'Mumbai'], ['f', 'Halol GIDC'], ['new', 'Sanand']]);
    // Left out: removed
    expect((await as(admin).patch(`/clients/${c.id}`, { addresses: edited.addresses.slice(1) })).body.data.addresses.map((a: { kind: string }) => a.kind)).toEqual(['factory', 'factory']);

    const refused = async (addresses: object[]) => (await as(admin).patch(`/clients/${c.id}`, { addresses })).body.message;
    const otherClient = (await as(sales).post('/clients', { name: 'Other', addresses: [factory] })).body.data;
    expect(await refused([{ ...otherClient.addresses[0] }])).toBe(`Address ${otherClient.addresses[0].id} is not one of this client's: send a new address without an id`);
    expect(await refused([factory, factory, factory, factory])).toBe('A client has at most 3 factory addresses');
    expect(await refused([office, office])).toBe('A client has one office address');
    expect(await refused([{ ...office, pincode: '' }])).toBe('Office address 1 in India needs its PIN code');
    expect(await refused([{ ...factory, state: '', district: '' }])).toBe('Factory address 1 in India needs its state, district');
    expect(await changesOf(c.id)).toEqual([['create', ['code', 'name'], null], ['update', ['addresses'], 'new unit at Sanand'], ['update', ['addresses'], null]]);
  });

  test('rights: sales may read and make clients but not edit them; lists search code, name, GSTIN and email', async () => {
    const c = (await as(sales).post('/clients', { ...sun, addresses: [office] })).body.data;
    await as(sales).post('/clients', { name: 'Zydus Lifesciences', email: 'hetnpatel2004+buy-zydus-example@gmail.com', addresses: [factory] });
    await as(sales).post('/clients', { name: 'Alembic Ltd', addresses: [factory] });
    const edit = await as(sales).patch(`/clients/${c.id}`, { name: 'Sun' });
    expect([edit.status, edit.body.message]).toEqual([403, 'You do not have the right to do this (client_update)']);
    const page = (await as(sales).get('/clients?limit=2')).body.data;
    expect(page.data.map((x: { name: string }) => x.name)).toEqual(['Alembic Ltd', 'Sun Pharma Ltd']);
    expect(page.pagination).toEqual({ total: 3, page: 1, limit: 2, totalPages: 2, hasNextPage: true, hasPrevPage: false });
    expect((await as(sales).get('/clients?q=0939')).body.data.data.map((x: { code: string; city: string | null }) => [x.code, x.city])).toEqual([['CLI0001', 'Mumbai']]);
    expect((await as(sales).get('/clients?q=zydus-example')).body.data.data.map((x: { name: string }) => x.name)).toEqual(['Zydus Lifesciences']);
    expect((await as(sales).get(`/clients/${c.id}`)).body.data.addresses).toHaveLength(1);
  });
});

describe('products', () => {
  test('codes carry the category with the tenant\'s pattern (Parth Offset: P00001BO); one running number for every category', async () => {
    const { box, label, client } = await setUp();
    const make = async (body: object) => (await as(admin).post('/products', { clientId: client.id, gsm: 300, ...body })).body.data;
    expect((await make({ name: 'Carton 10s', categoryId: box.id })).code).toBe('PRD00001');
    await as(admin).put('/settings/code_pattern.product', { value: 'P{#####}{CAT}' });
    expect((await make({ name: 'Carton 20s', categoryId: box.id })).code).toBe('P00002BO');
    expect((await make({ name: 'Front label', categoryId: label.id })).code).toBe('P00003LB');
    // An imported code keeps its number from every category: the next Box skips 5
    expect((await make({ name: 'Back label', categoryId: label.id, code: 'p00005lb' })).code).toBe('P00005LB');
    expect((await make({ name: 'Carton 30s', categoryId: box.id })).code).toBe('P00004BO');
    expect((await as(admin).get(`/products/next-code?categoryId=${box.id}`)).body.data.code).toBe('P00006BO');
    expect((await as(admin).get(`/products/next-code?categoryId=${label.id}`)).body.data.code).toBe('P00006LB');
    expect((await make({ name: 'Carton 40s', categoryId: box.id })).code).toBe('P00006BO');
    expect((await as(admin).post('/products', { clientId: client.id, gsm: 300, name: 'Copy', categoryId: box.id, code: 'P00006BO' })).body.message).toBe('Product code P00006BO is already used');
    expect((await as(admin).put('/settings/code_pattern.product', { value: 'P{#####}{CLIENT}' })).body.message).toMatch(/may have \{CAT\}/);
  });

  test('a product needs an active category and client of this tenant; its size follows the category; one per name, category and client', async () => {
    const { box, label, client } = await setUp();
    const refused = async (body: object) => { const r = await as(admin).post('/products', { name: 'Carton 10s', categoryId: box.id, clientId: client.id, gsm: 300, ...body }); return [r.status, r.body.message]; };
    expect(await refused({ categoryId: undefined })).toEqual([422, 'Choose the category']);
    expect(await refused({ gsm: undefined })).toEqual([422, 'A product needs its GSM']);
    // Another tenant's category and client are not found (row-level security), and the database refuses the link too
    const theirs = await inTenant<{ clientId: string; categoryId: string; paperTypeId: string }>(otherTenantId, async (ctx) => {
      const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Paper' });
      const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
      const cl = await app.get(ClientsService).create(ctx, { name: 'Bravo Client', addresses: [factory] });
      return { clientId: cl.id, categoryId: cat.id, paperTypeId: pt.id };
    });
    expect((await as(admin).post('/categories', { name: 'Sleeve', paperTypeIds: [theirs.paperTypeId] })).body.message).toBe(`Paper type not found: ${theirs.paperTypeId}`);
    expect((await as(admin).patch(`/categories/${box.id}`, { paperTypeIds: [theirs.paperTypeId] })).status).toBe(404);
    expect((await as(admin).get(`/clients/${theirs.clientId}`)).status).toBe(404);
    expect(await refused({ categoryId: theirs.categoryId })).toEqual([404, 'Category not found']);
    expect(await refused({ clientId: theirs.clientId })).toEqual([404, 'Client not found']);
    const fk = await owner.query(`insert into products (tenant_id, code, name, category_id, client_id, gsm) values ($1, 'X1', 'X', $2, $3, 300)`, [tenantId, box.id, theirs.clientId])
      .then(() => 'inserted', (e: Error) => e.message);
    expect(fk).toMatch(/violates foreign key constraint "products_client_fk"/);
    expect(await refused({ size: '100 x 50' })).toEqual([422, 'This category\'s sizes are L x B x H ("100 x 50")']);

    const p = (await as(admin).post('/products', { name: 'Carton 10s', categoryId: box.id, clientId: client.id, gsm: '300', size: '100X50x30', artwork: 'AW-101', rate: 12.5 })).body.data;
    expect(p).toMatchObject({ code: 'PRD00001', gsm: 300, size: '100 x 50 x 30', artwork: 'AW-101', rate: 12.5, rateChangeReason: null, category: { code: 'BO', name: 'Box' }, client: { name: 'Sun Pharma Ltd' } });
    expect(await refused({ name: 'carton  10S' })).toEqual([409, 'Sun Pharma Ltd already has Carton 10s in Box (PRD00001): use that product, or another name']);
    const zydus = (await as(admin).post('/clients', { name: 'Zydus', addresses: [factory] })).body.data;
    expect((await as(admin).post('/products', { name: 'Carton 10s', categoryId: box.id, clientId: zydus.id, gsm: 300 })).body.data.code).toBe('PRD00002');
    expect((await as(admin).post('/products', { name: 'Carton 10s', categoryId: label.id, clientId: client.id, gsm: 300, size: '50 x 20' })).body.data.code).toBe('PRD00003');
    expect((await as(admin).patch(`/products/${p.id}`, { categoryId: label.id })).body.message).toBe("A product's category can't change: its code PRD00001 carries it. Make a new product in the other category");
    expect((await as(admin).patch(`/products/${p.id}`, { clientId: zydus.id })).body.message).toBe('Zydus already has Carton 10s in Box (PRD00002): use that product, or another name');
    await as(admin).post(`/clients/${zydus.id}/status`, { status: 0 });
    expect(await refused({ name: 'Carton 50s', clientId: zydus.id })).toEqual([422, 'Client Zydus is inactive']);
    await as(admin).post(`/categories/${label.id}/status`, { status: 0 });
    expect(await refused({ name: 'Sticker', categoryId: label.id, size: '10 x 10' })).toEqual([422, 'Category Label is inactive']);
  });

  test('a rate or GSM change needs a reason and takes effect today; kept with the change documents and the history; the order flow is told', async () => {
    const { box, client } = await setUp();
    const p = (await as(admin).post('/products', { name: 'Carton 10s', categoryId: box.id, clientId: client.id, gsm: 300, rate: 12.5 })).body.data;
    const edit = async (body: object) => as(admin).patch(`/products/${p.id}`, body);
    expect((await edit({ rate: 13 })).body.message).toBe('Give the reason for the rate change (Price Hike, GSM Change, Paper Change, Process Change, Other)');
    expect((await edit({ rate: 13, rateChangeReason: 'Price Hike', rateEffectiveDate: '2026-01-01' })).body.message).toBe(`A rate change made in the product master takes effect today (${today()}), not 2026-01-01`);
    const raised = (await edit({ rate: 13, rateChangeReason: 'Price Hike, Other: board rates up' })).body.data;
    expect(raised).toMatchObject({ rate: 13, rateChangeReason: 'Price Hike, Other: board rates up', rateEffectiveDate: today(), rateChangeSource: 'product_master', rateChangeRef: null });
    expect((await edit({ gsm: 350 })).body.message).toMatch(/^Give the reason for the GSM change/);
    expect((await edit({ gsm: 350, gsmChangeReason: 'Client Request' })).body.data).toMatchObject({ gsm: 350, gsmChangeReason: 'Client Request', gsmEffectiveDate: today(), rate: 13 });
    // The same words again are still kept with the new change
    await edit({ rate: 14, rateChangeReason: 'Price Hike, Other: board rates up' });
    // Agreed on an order document: the order's date and number (the order flow calls the service)
    const yesterday = new Date(Date.parse(`${today()}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    await inTenant(tenantId, (ctx) => app.get(ProductsService).update(ctx, p.id, { rate: 15, rateChangeReason: 'Paper Change', rateEffectiveDate: yesterday }, { source: 'order_received', ref: 'ORD-2026-0001' }));
    // Removing the rate or giving a first one needs no reason (as the current app)
    expect((await edit({ artwork: 'AW-7' })).body.data).toMatchObject({ artwork: 'AW-7', rate: 15, rateChangeSource: 'order_received', rateChangeRef: 'ORD-2026-0001', rateEffectiveDate: yesterday });

    expect(await changesOf(p.id)).toEqual([
      ['create', ['code', 'name', 'categoryId', 'clientId'], null],
      ['update', ['rate', 'rateChangeReason', 'rateEffectiveDate', 'rateChangeSource', 'rateChangeRef'], null],
      ['update', ['gsm', 'gsmChangeReason', 'gsmEffectiveDate', 'gsmChangeSource', 'gsmChangeRef'], null],
      ['update', ['rate', 'rateChangeReason', 'rateEffectiveDate', 'rateChangeSource', 'rateChangeRef'], null],
      ['update', ['rate', 'rateChangeReason', 'rateEffectiveDate', 'rateChangeSource', 'rateChangeRef'], null],
      ['update', ['artwork'], null],
    ]);
    const events = (await owner.query(`select type, payload from outbox_events where doc_id = $1 order by seq`, [p.id])).rows;
    expect(events.map((e) => [e.type, e.payload.from, e.payload.to, e.payload.source])).toEqual([
      ['PRODUCT.rate_change', 12.5, 13, 'product_master'], ['PRODUCT.gsm_change', 300, 350, 'product_master'],
      ['PRODUCT.rate_change', 13, 14, 'product_master'], ['PRODUCT.rate_change', 14, 15, 'order_received'],
    ]);
    expect(events[3].payload).toMatchObject({ code: 'PRD00001', reason: 'Paper Change', effectiveDate: yesterday, ref: 'ORD-2026-0001' });

    const history = (await as(admin).get(`/products/rate-gsm-history?productId=${p.id}`)).body.data;
    expect(history.pagination.total).toBe(4);
    expect(history.data.map((h: { rate: { from: number; to: number; reason: string } | null; gsm: { to: number; reason: string } | null }) => [h.rate && [h.rate.from, h.rate.to, h.rate.reason], h.gsm && [h.gsm.to, h.gsm.reason]])).toEqual([
      [[14, 15, 'Paper Change'], null],
      [[13, 14, 'Price Hike, Other: board rates up'], null],
      [null, [350, 'Client Request']],
      [[12.5, 13, 'Price Hike, Other: board rates up'], null],
    ]);
    expect(history.data[0]).toMatchObject({ code: 'PRD00001', name: 'Carton 10s', rate: { effectiveDate: yesterday, source: 'order_received', ref: 'ORD-2026-0001' } });
    expect((await edit({ rate: null })).body.data.rate).toBeNull();
    expect((await edit({ rate: 16 })).body.data.rate).toBe(16);
  });

  test('lists by client and category; an inactive product leaves the list and comes back only without a duplicate; rights', async () => {
    const { box, label, client } = await setUp();
    const zydus = (await as(admin).post('/clients', { name: 'Zydus', addresses: [factory] })).body.data;
    const make = async (body: object) => (await as(admin).post('/products', { gsm: 300, clientId: client.id, categoryId: box.id, ...body })).body.data;
    const old = await make({ name: 'Carton 10s', artwork: 'AW-OLD' });
    await make({ name: 'Front label', categoryId: label.id });
    await make({ name: 'Carton 20s', clientId: zydus.id });
    const names = async (q: string) => (await as(sales).get(`/products${q}`)).body.data.data.map((p: { name: string }) => p.name);
    expect(await names('')).toEqual(['Carton 10s', 'Carton 20s', 'Front label']);
    expect(await names(`?clientId=${client.id}`)).toEqual(['Carton 10s', 'Front label']);
    expect(await names(`?categoryId=${box.id}&clientId=${zydus.id}`)).toEqual(['Carton 20s']);
    expect(await names('?q=aw-old')).toEqual(['Carton 10s']);
    const row = (await as(sales).get(`/products?categoryId=${label.id}`)).body.data.data[0];
    expect(row).toMatchObject({ name: 'Front label', categoryName: 'Label', clientName: 'Sun Pharma Ltd', gsm: 300, rate: null, status: 1 });

    await as(admin).post(`/products/${old.id}/status`, { status: 0, reason: 'artwork replaced' });
    expect(await names('')).toEqual(['Carton 20s', 'Front label']);
    expect(await names('?status=0')).toEqual(['Carton 10s']);
    await make({ name: 'Carton 10s', artwork: 'AW-NEW' });
    const back = await as(admin).post(`/products/${old.id}/status`, { status: 1 });
    expect([back.status, back.body.message]).toEqual([409, 'Sun Pharma Ltd already has Carton 10s in Box (PRD00004): use that product, or another name']);
    expect((await as(sales).patch(`/products/${old.id}`, { artwork: 'x' })).body.message).toBe('You do not have the right to do this (product_update)');
    expect((await as(sales).post('/products', { name: 'New', gsm: 300, clientId: client.id, categoryId: box.id })).status).toBe(403);
    expect((await as(sales).get(`/products/${old.id}`)).body.data).toMatchObject({ status: 0, code: 'PRD00001' });
    expect((await as(sales).get('/products/rate-gsm-history')).body.data.data).toEqual([]);
    expect((await as(sales).get('/products?clientId=nope')).body.message).toBe('Not a valid client id: nope');
  });
});
