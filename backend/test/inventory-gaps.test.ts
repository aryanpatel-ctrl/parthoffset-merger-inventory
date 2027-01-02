/**
 * The inventory gaps of the architecture PDFs (owner 2027-01-01; 0374), by the screens' own calls: one save done once;
 * a transfer to another plant; racks with a limit, the floor map, scan to move and the records of scans and labels;
 * another paper signed for before it is issued; an approval that waits too long
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { RIGHTS } from '../src/modules/users/domain/permission-catalogue';
import { MrService } from '../src/modules/stock/mr.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let token: string;
let boss: string;
type Res = { status: number; body: { status: boolean; message: string; data: any } };

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  // One person with every right, as the owner of a small factory
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'boss', $2) returning id`, [s.t.tenantId, RIGHTS.map((r) => r.key)])).rows;
  boss = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'boss', 'Boss', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows[0].id;
  await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: boss, roleId, plantId: s.t.ahd }));
  token = (await http().post('/admin/auth/login').send({ userName: 'boss', password: 'pw' })).body.accessToken;
});

const L = (uuid: string) => legacyId(uuid) as string;
const auth = () => ({ Authorization: `Bearer ${token}` });
const call = (method: 'get' | 'post' | 'put', path: string, body: object = {}) => {
  const r = http()[method](`/compat/admin${path}`).set(auth());
  return (method === 'get' ? r : r.send(body)) as unknown as Promise<Res>;
};
const ok = async (method: 'get' | 'post' | 'put', path: string, body: object = {}) => {
  const r = await call(method, path, body);
  expect([path, r.status < 300, r.status < 300 ? '' : r.body.message]).toEqual([path, true, '']);
  return r.body;
};
const get = async (path: string) => (await ok('get', path)).data;
const post = (path: string, body: object = {}) => ok('post', path, body);
const no = async (path: string, body: object = {}) => { const r = await call('post', path, body); expect([path, r.status >= 400]).toEqual([path, true]); return r.body.message; };
const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await owner.query(text, params)).rows as T[];

const user = async (name: string, rights: string[], plantId: string) => {
  const [{ id: roleId }] = await q<{ id: string }>(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, name, rights]);
  const [{ id }] = await q<{ id: string }>(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, await bcrypt.hash('pw', 4)]);
  await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
  const t = (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken;
  const as = (method: 'get' | 'post' | 'put', path: string, body: object = {}) => {
    const r = http()[method](`/compat/admin${path}`).set({ Authorization: `Bearer ${t}` });
    return (method === 'get' ? r : r.send(body)) as unknown as Promise<Res>;
  };
  return { id, as };
};
const stock = (batch: string, quantity: number, itemId = s.t.paper, storageLocationId = s.t.store) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId, batch, quantity, rate: 1 }] }));
const store = (code: string, name: string, plantId = s.t.ahd) => s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId, code, name }));
const places = () => q<{ place: string; q: number }>(`select l.name as place, b.quantity::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.quantity > 0 order by 1, 2`);

describe('one save is done once', () => {
  const send = (key: string | null, body: object, who = token) => {
    const r = http().post('/compat/admin/inventory-desk/racks').set({ Authorization: `Bearer ${who}`, ...(key ? { 'Idempotency-Key': key } : {}) });
    return r.send(body) as unknown as Promise<Res>;
  };
  test('the same save sent again gives the first answer and makes nothing; another key or other figures are another save', async () => {
    const body = { storageLocationId: s.t.store, name: 'A1' };
    const first = await send('key-00000001', body);
    expect(first.status).toBe(200);
    const again = await send('key-00000001', body);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await q('select count(*)::int as n from store_racks')).toEqual([{ n: 1 }]);
    expect((await send('key-00000001', { ...body, name: 'A2' })).status).toBe(409);
    expect((await send('key-00000002', body)).status).toBe(409);
    expect((await send(null, { ...body, name: 'A3' })).status).toBe(200);
    // Another person's same key is their own
    const other = await user('sunil2', ['stock_read', 'stock_post'], s.t.ahd);
    expect((await other.as('post', '/inventory-desk/racks', { ...body, name: 'A4' })).status).toBe(200);
  });
  test('two at the same moment: one is made, both get its answer', async () => {
    const body = { purpose: 'transfer', fromLocation: L(s.t.store), toLocation: L((await store('G2', 'Second godown')).id), items: [] as object[] };
    await stock('P1', 100);
    const [lot] = await get('/inventory-desk/store/find?code=P1');
    body.items = [{ inventoryStock: lot.stockId, quantity: 40 }];
    const one = () => http().post('/compat/admin/inventory/stock-transfers').set({ ...auth(), 'Idempotency-Key': 'twice-at-once' }).send(body) as unknown as Promise<Res>;
    const both = await Promise.all([one(), one(), one()]);
    expect(both.map((r) => [r.status, r.body.data?.transferNumber])).toEqual(Array(3).fill([both[0].status, both[0].body.data.transferNumber]));
    expect(both[0].status).toBeLessThan(300);
    expect(await q('select count(*)::int as n from stock_transfers')).toEqual([{ n: 1 }]);
  });
  test('a refused save leaves no key: corrected, it goes', async () => {
    expect((await send('key-refused1', { storageLocationId: s.t.store, name: '' })).status).toBeGreaterThanOrEqual(400);
    expect(await q('select count(*)::int as n from request_keys')).toEqual([{ n: 0 }]);
    expect((await send('key-refused1', { storageLocationId: s.t.store, name: 'B1' })).status).toBe(200);
  });
});

describe('a transfer to another plant', () => {
  test('never posted at once; sent here, confirmed there by that plant only; in transit meanwhile, what is short too', async () => {
    const far = await store('VS', 'Vapi store', s.t.vapi);
    const vapi = await user('vapi', ['stock_read', 'stock_post'], s.t.vapi);
    await stock('P1', 100);
    const [lot] = await get('/inventory-desk/store/find?code=P1');
    const body = { purpose: 'transfer', fromLocation: L(s.t.store), toLocation: L(far.id), items: [{ inventoryStock: lot.stockId, quantity: 60 }] };
    const t = (await post('/inventory/stock-transfers', body)).data;
    expect(t).toMatchObject({ otherPlant: true, toLocationName: 'Vapi store, Vapi', mayBeSent: true });
    expect(await no(`/inventory/stock-transfers/${t._id}/submit`)).toContain('at another plant: send it');
    await post(`/inventory/stock-transfers/${t._id}/send`);
    expect(await places()).toEqual([{ place: 'In transit', q: 60 }, { place: 'Main store', q: 40 }]);
    // Who sent it has no right at the other plant; that plant sees it and confirms
    expect((await call('post', `/inventory/stock-transfers/${t._id}/receive`, { items: [] })).status).toBe(403);
    expect((await vapi.as('get', '/inventory/stock-transfers?limit=10')).body.data.data.map((r: any) => r.transferNumber)).toEqual([t.transferNumber]);
    expect((await vapi.as('get', `/inventory/stock-transfers/${t._id}`)).status).toBe(200);
    const done = await vapi.as('post', `/inventory/stock-transfers/${t._id}/receive`, { items: [{ itemIndex: 0, quantity: 55 }] });
    expect([done.status, done.body.message]).toEqual([200, 'Stock transfer received']);
    expect(await places()).toEqual([{ place: 'In transit', q: 5 }, { place: 'Main store', q: 40 }, { place: 'Vapi store', q: 55 }]);
    // Lost is written off only by who may approve a stock correction; the sender settles it, not the other plant
    const ahd = await user('keeper', ['stock_read', 'stock_post'], s.t.ahd);
    expect((await ahd.as('post', `/inventory/stock-transfers/${t._id}/settle`, { as: 'lost', reason: 'Never came' })).status).toBe(403);
    expect((await vapi.as('post', `/inventory/stock-transfers/${t._id}/settle`, { as: 'found', reason: 'Never came' })).status).toBe(403);
    expect((await ahd.as('post', `/inventory/stock-transfers/${t._id}/settle`, { as: 'found', reason: 'Never loaded' })).status).toBe(200);
    // A part of P1 went as P1-A: what was found is of P1 again
    expect(await q(`select l.name as place, b.batch, b.quantity::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.quantity > 0 order by 1`)).toEqual([{ place: 'Main store', batch: 'P1', q: 45 }, { place: 'Vapi store', batch: 'P1-A', q: 55 }]);
    // Within one plant it is posted at once as before
    const near = await store('G2', 'Second godown');
    const own = (await post('/inventory/stock-transfers', { ...body, toLocation: L(near.id), items: [{ inventoryStock: lot.stockId, quantity: 5 }] })).data;
    await post(`/inventory/stock-transfers/${own._id}/submit`);
    expect((await vapi.as('get', `/inventory/stock-transfers/${own._id}`)).status).toBe(403);
  });
});

describe('racks: how many pallets each holds, the floor map, scanning', () => {
  test('a full rack takes no more; the map shows it and keeps every version', async () => {
    await stock('P1', 10); await stock('P2', 20);
    expect(await no('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'A1', maxPallets: 0 })).toContain('whole number');
    const rack = (await post('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'A1', maxPallets: 1 })).data.id;
    const lot = (batch: string) => ({ itemId: s.t.paper, storageLocationId: s.t.store, batch, rackId: rack });
    await post('/inventory-desk/lots/rack', { lots: [lot('P1')] });
    expect(await no('/inventory-desk/lots/rack', { lots: [lot('P2')] })).toBe('A1 is full: it holds 1 pallet. Choose another rack.');
    await post('/inventory-desk/lots/rack', { lots: [lot('P1')] }); // there already: still fine
    await post(`/inventory-desk/racks/${rack}`, { maxPallets: 2 });
    await post('/inventory-desk/lots/rack', { lots: [lot('P2')] });
    expect(await no(`/inventory-desk/racks/${rack}`, { maxPallets: 1 })).toBe('2 pallets stand in A1: it can\'t hold only 1');

    const empty = await get('/inventory-desk/floor-map');
    expect(empty).toMatchObject({ version: 0, shapes: [], racks: [{ name: 'A1', pallets: 2, maxPallets: 2 }] });
    const shape = { kind: 'rack', refId: rack, x: 1, y: 1, w: 4, h: 2 };
    expect(await no('/inventory-desk/floor-map', { version: 0, shapes: [{ ...shape, x: 47 }] })).toBe('Box 1 is not inside the map');
    expect(await no('/inventory-desk/floor-map', { version: 0, shapes: [shape, { ...shape, y: 8 }] })).toBe('A1 is on the map twice');
    // Saved: it waits, nothing is shown yet; not by who drew it, nor by someone without the right; then it is the map
    const saved = (await post('/inventory-desk/floor-map', { version: 0, shapes: [shape, { kind: 'label', label: 'Gate', x: 0, y: 20, w: 5, h: 2 }] })).data;
    expect(saved).toMatchObject({ version: 0, latest: 1, shapes: [], waiting: { version: 1, mine: true, shapes: [{ refId: rack }, { label: 'Gate' }] } });
    expect(await no('/inventory-desk/floor-map/decide', { version: 1, approve: true })).toBe('You drew it: another person approves it');
    const keeper = await user('mapkeeper', ['stock_read', 'stock_post'], s.t.ahd);
    const head = await user('maphead', ['stock_read', 'stock_post', 'stockAdjustment_approve'], s.t.ahd);
    expect((await keeper.as('post', '/inventory-desk/floor-map/decide', { version: 1, approve: true })).status).toBe(403);
    expect((await head.as('post', '/inventory-desk/floor-map/decide', { version: 1, approve: false })).body.message).toBe('Say why it is refused');
    expect((await head.as('post', '/inventory-desk/floor-map/decide', { version: 1, approve: true })).body.data).toMatchObject({ version: 1, latest: 1, waiting: null, shapes: [{ refId: rack }, { label: 'Gate' }] });
    // The next one refused: the approved one stays; drawn again over the refused one
    await post('/inventory-desk/floor-map', { version: 1, shapes: [] });
    expect((await head.as('post', '/inventory-desk/floor-map/decide', { version: 2, approve: false, note: 'the racks are gone' })).body.data).toMatchObject({ version: 1, latest: 2, waiting: null, shapes: [{ refId: rack }, { label: 'Gate' }] });
    expect((await head.as('post', '/inventory-desk/floor-map/decide', { version: 2, approve: true })).status).toBe(409);
    expect(await no('/inventory-desk/floor-map', { version: 0, shapes: [] })).toContain('saved the map since you opened it');
    expect((await get(`/inventory-desk/racks/${rack}/lots`)).map((l: any) => [l.batch, l.quantity])).toEqual([['P1', 10], ['P2', 20]]);
  });

  test('scanners: registered by its own key, named in the records; turned off it may not scan; only registered ones when the factory says so', async () => {
    await stock('P1', 10);
    await post('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'A1' });
    const scan = (key?: string) => http().post('/compat/admin/inventory-desk/store/scan-move').set({ ...auth(), ...(key ? { 'X-Scanner': key } : {}) }).send({ code: 'P1', to: 'NOWHERE' }) as unknown as Promise<Res>;
    const keeper = await user('gunkeeper', ['stock_read', 'stock_post'], s.t.ahd);
    expect((await keeper.as('post', '/inventory-desk/scanners', { name: 'Mine' })).status).toBe(403);
    expect(await no('/inventory-desk/scanners', { name: ' ' })).toContain('Give the scanner a name');
    const gun = (await post('/inventory-desk/scanners', { name: 'Store gun' })).data;
    expect(await no('/inventory-desk/scanners', { name: 'store GUN' })).toBe('A scanner is called store GUN already');
    // The key itself is nowhere in the database
    expect(await q(`select count(*)::int as n from scanners where key_hash = '${gun.key}'`)).toEqual([{ n: 0 }]);
    const list = async (key: string) => (await http().get('/compat/admin/inventory-desk/scanners').set({ ...auth(), 'X-Scanner': key }) as unknown as Res).body.data;
    expect(await list(gun.key)).toMatchObject({ registeredOnly: false, scanners: [{ name: 'Store gun', status: 1, thisOne: true, lastUsedAt: null }] });
    await scan(gun.key);
    expect((await list('other')).scanners[0]).toMatchObject({ thisOne: false, lastUsedAt: expect.any(String) });
    expect((await get('/inventory-desk/scan-records?kind=refused')).data[0]).toMatchObject({ code: 'P1 to NOWHERE', scanner: 'Store gun' });
    // Any computer may scan, until only the registered ones may
    expect((await scan()).body.message).not.toContain('not registered');
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'scan.registered_only', true));
    expect([(await scan()).status, (await scan()).body.message]).toEqual([403, 'This scanner is not registered: Stock Transfer, Scan records, Scanners']);
    expect((await call('get', '/scan?code=P1')).status).toBe(403);
    expect((await scan(gun.key)).body.message).not.toContain('not registered');
    await post(`/inventory-desk/scanners/${gun.id}`, { on: false });
    expect([(await scan(gun.key)).status, (await scan(gun.key)).body.message]).toEqual([403, 'Store gun is turned off: it may not scan']);
  });

  test('scan to move: into a rack, to another store by a transfer, a part of it; what is refused is kept with why', async () => {
    const g2 = await store('G2', 'Second godown');
    await stock('P1', 100);
    await post('/inventory-desk/racks', { storageLocationId: s.t.store, name: 'A1' });
    await post('/inventory-desk/racks', { storageLocationId: g2.id, name: 'B1' });
    const move = (b: object) => post('/inventory-desk/store/scan-move', b);
    expect((await move({ code: 'p1', to: 'a1' })).message).toBe('P1 is in A1');
    expect(await no('/inventory-desk/store/scan-move', { code: 'P1', to: 'A1', scannedAt: '2027-01-01T04:00:00.000Z' })).toBe('P1 is in A1 already');
    expect((await move({ code: 'P1', to: 'B1', quantity: 30 })).message).toMatch(/^30 of P1 is now P1-A, in B1, Second godown \(TRF-/);
    expect(await places()).toEqual([{ place: 'Main store', q: 70 }, { place: 'Second godown', q: 30 }]);
    // The part has its own number: P1 is still one pallet, and back in the main store it keeps P1-A
    expect((await move({ code: 'P1-A', to: 'STORE' })).data.done).toBe(true);
    expect(await q(`select b.batch, b.quantity::float as q from stock_balances b where b.quantity > 0 order by 1`)).toEqual([{ batch: 'P1', q: 70 }, { batch: 'P1-A', q: 30 }]);
    // One number in two places (an opening count): asked which, nothing moved
    await stock('P1', 30, s.t.paper, g2.id);
    const two = (await move({ code: 'P1', to: 'STORE' })).data;
    expect([two.done, two.choose.length]).toEqual([false, 2]);
    expect((await move({ code: 'P1', to: 'STORE', from: g2.id })).data.done).toBe(true);
    expect(await places()).toEqual([{ place: 'Main store', q: 30 }, { place: 'Main store', q: 100 }]);
    expect(await no('/inventory-desk/store/scan-move', { code: 'NOPE', to: 'A1' })).toBe('Pallet NOPE is not in stock here');
    expect(await get('/inventory-desk/store/find?code=ZZZ')).toEqual([]);
    expect((await call('get', '/scan?code=UNKNOWN-9')).status).toBe(404);
    const refused = await get('/inventory-desk/scan-records?kind=refused');
    expect(refused.data.map((r: any) => [r.code, r.place, r.reason])).toEqual([
      ['UNKNOWN-9', 'Scan box', 'Nothing found for UNKNOWN-9'], ['ZZZ', 'Pallet', 'Not in stock'], ['NOPE to A1', 'Scan to move', 'Pallet NOPE is not in stock here'], ['P1 to A1', 'Scan to move', 'P1 is in A1 already']]);
    expect(refused.data[3]).toMatchObject({ scannedAt: '2027-01-01T04:00:00.000Z', by: 'Boss' });
    // Labels: each print of a code is counted, the second says so
    expect((await post('/scan/pictures', { codes: ['P1'], print: 'Pallets' })).data.prints).toEqual({ P1: 1 });
    expect((await post('/scan/pictures', { codes: ['P1', 'P2'], print: 'Pallets' })).data.prints).toEqual({ P1: 2, P2: 1 });
    expect(Object.keys((await post('/scan/pictures', { codes: ['P1'] })).data)).toEqual(['P1']);
    expect((await get('/inventory-desk/scan-records?kind=label')).data).toHaveLength(3);
    expect((await get('/inventory-desk/scan-records?kind=again&q=p1')).data).toMatchObject([{ code: 'P1', printNo: 2, place: 'Pallets' }]);
  });
});

describe('another paper used instead', () => {
  test('is issued only once it is signed, by someone other than who chose it', async () => {
    const [{ id: type }] = await q<{ id: string }>(`insert into paper_types (tenant_id, name) values ($1, 'Art Card') returning id`, [s.t.tenantId]);
    const other = (await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', hsnCode: '4810', gstRate: 12, attributes: { quality: 'Art Card', gsm: 310, mill: 'ITC', widthIn: 23, lengthIn: 36 } }))).id as string;
    await q('update items set paper_type_id = $1 where id = any($2)', [type, [s.t.paper, other]]);
    await q(`insert into reasons (tenant_id, kind, code, label) values ($1, 'paper_alternative', 'near', 'Nearest in stock') on conflict do nothing`, [s.t.tenantId]);
    await stock('N1', 5000, other);
    const jobId = randomUUID();
    await s.inT((ctx) => app.get(DocumentService).register(ctx, { id: jobId, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }));
    const mr = await s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 1000 }] }), 'ravi');
    await s.inT((ctx) => app.get(MrService).submit(ctx, mr.id), 'ravi');
    const line = `/inventory/material-requisition/${L(mr.id)}/lines/${L(mr.lines[0].id)}`;
    // Chosen by a reviewer who may not sign for their own choice
    const meena = await user('meena2', ['materialRequisition_read', 'materialRequisition_approve', 'materialRequisition_substitute', 'stock_read'], s.t.ahd);
    const chosen = await meena.as('put', `${line}/stock-choice`, { approvedQty: 1000, fromStock: 0, buy: 0, alternatives: [{ itemId: L(other), quantity: 1000 }], altReasonId: 'near' });
    expect([chosen.status, chosen.body.message]).toEqual([200, expect.any(String)]);
    // Before it is approved the page says what will be bought: nothing, the other paper covers the line
    expect((await get(`/inventory/material-requisition/${L(mr.id)}/rfq-plan`)).items.map((i: any) => [i.need, i.required])).toEqual([[0, 0], [0, 0]]);
    await post(`/inventory-desk/needs/${L(mr.id)}/approve`);
    const view = await get(`/inventory/material-requisition/${L(mr.id)}`);
    const alt = view.items.find((i: any) => i.alternativeOf);
    expect(alt.substitute).toMatchObject({ ok: false, by: { name: 'meena2' } });
    const at = (await q<{ id: string; decision: string }>('select id, decision from mr_lines where alternative_of is not null'))[0];
    expect(at.decision).toBe('approved');
    const issue = () => s.inT((ctx) => app.get(MaterialIssueService).create(ctx, { mrId: mr.id, issuedTo: boss, lines: [{ mrLineId: at.id, quantity: 1000 }] } as never), 'ravi');
    await expect(issue()).rejects.toThrow('it is issued once that is signed');
    const sign = `/inventory/material-requisition/${L(mr.id)}/lines/${alt._id}/sign-substitute`;
    expect((await meena.as('post', sign, { note: 'the customer agreed' })).body.message).toContain('someone else signs for it');
    expect(await no(sign, { note: 'ok' })).toContain('how it was agreed');
    await post(sign, { note: 'Agreed with the customer on the phone' });
    expect(await no(sign, { note: 'Agreed again' })).toContain('signed already');
    expect((await get(`/inventory/material-requisition/${L(mr.id)}`)).items.find((i: any) => i.alternativeOf).substitute).toMatchObject({ ok: true, okBy: { name: 'Boss' }, note: 'Agreed with the customer on the phone' });
    expect((await issue()).status).toBe('draft');
  });
});

describe('an approval that waits too long', () => {
  test('its approver is reminded once a day, then who sets the approval rules is told, once; decided: no more', async () => {
    const approver = await user('approver', ['materialRequisition_approve', 'materialRequisition_read'], s.t.ahd);
    const head = await user('head2', ['workflow_manage'], s.t.ahd);
    const jobId = randomUUID();
    await s.inT((ctx) => app.get(DocumentService).register(ctx, { id: jobId, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }));
    const mr = await s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 10 }] }), 'ravi');
    await s.inT((ctx) => app.get(MrService).submit(ctx, mr.id), 'ravi');
    const scheduler = app.get(SchedulerService);
    const inHours = (h: number) => new Date(Date.now() + h * 3600_000);
    const told = async () => {
      await app.get(EventDispatcher).drain();
      return q<{ user_id: string; message: string }>(`select user_id, message from notifications where event_type = 'APPROVAL.waiting' and user_id = any($1) order by created_at`, [[approver.id, head.id]]);
    };
    expect((await scheduler.runDue(inHours(23))).approvalReminders).toBe(0);
    expect((await scheduler.runDue(inHours(25))).approvalReminders).toBe(1);
    expect((await scheduler.runDue(inHours(26))).approvalReminders).toBe(0);
    expect(await told()).toEqual([{ user_id: approver.id, message: expect.stringContaining('waits for your approval (Review) for 2') }]);
    expect((await scheduler.runDue(inHours(49))).approvalReminders).toBe(1);
    expect((await told()).map((n) => n.user_id).sort()).toEqual([approver.id, approver.id, head.id].sort());
    await post(`/inventory-desk/needs/${L(mr.id)}/approve`);
    expect((await scheduler.runDue(inHours(80))).approvalReminders).toBe(0);
  });
});
