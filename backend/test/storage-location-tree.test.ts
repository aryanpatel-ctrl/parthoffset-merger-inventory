/**
 * Racks and bins (report 2026-12-01, item 14; ERPNext: the Warehouse tree, is_group, posting only to the lowest level):
 * a location sits under a group of its plant and kind, never under itself or one of its own racks and bins (the service
 * and the database); stock is posted only to a location that is not a group (the ledger and a trigger on
 * stock_movements), and documents and storage policies never name a group; a location with stock movements stays a
 * place stock is kept in; the stock screens' pickers offer only the lowest level, named by path; a report or a balance
 * asked for a group rolls up its racks and bins.
 */
import type { INestApplication } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { OrgService } from '../src/core/org/org.service';
import { Ctx, DbService } from '../src/db/db.service';
import { StockReportsService } from '../src/modules/reports/stock-reports.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StoragePolicyService } from '../src/modules/stock/storage-policy.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const org = () => app.get(OrgService);
const ledger = () => app.get(StockLedgerService);
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => s.inT(work);
const add = (code: string, name: string, extra: { parentId?: string; isGroup?: boolean; kind?: string; plantId?: string } = {}) =>
  inT((ctx) => org().createStorageLocation(ctx, { plantId: extra.plantId ?? s.t.ahd, code, name, ...extra }));
const move = (id: string, input: { parentId?: string | null; isGroup?: boolean; name?: string }) => inT((ctx) => org().updateStorageLocation(ctx, id, input));
const opening = (at: string, quantity: number) => inT((ctx) => ledger().post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: at, quantity, rate: 100 }] }));
/** A statement as the app's database user (row level security on), its error message or null */
const asApp = async (q: SQL) => {
  try {
    await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => ctx.tx.execute(q));
    return null;
  } catch (e) {
    const err = e as { cause?: { message?: string }; message: string };
    return err.cause?.message ?? err.message;
  }
};

/** Main store › Rack A › Bin 1, Bin 2; Rack B › Bin 3 */
const tree = async () => {
  const main = await add('MAIN', 'Main store', { isGroup: true });
  const rackA = await add('RA', 'Rack A', { parentId: main.id, isGroup: true });
  const rackB = await add('RB', 'Rack B', { parentId: main.id, isGroup: true });
  const bin1 = await add('B1', 'Bin 1', { parentId: rackA.id });
  const bin2 = await add('B2', 'Bin 2', { parentId: rackA.id });
  const bin3 = await add('B3', 'Bin 3', { parentId: rackB.id });
  return { main, rackA, rackB, bin1, bin2, bin3 };
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

describe('the tree', () => {
  test('racks and bins take their group\'s kind; the path names every level; the change is in the audit log', async () => {
    const { main, bin1 } = await tree();
    expect(bin1).toMatchObject({ kind: 'store', isGroup: false });
    const plant = (await inT((ctx) => org().structure(ctx))).flatMap((c) => c.plants).find((p) => p.id === s.t.ahd);
    expect(plant?.storageLocations.find((l) => l.id === bin1.id)?.path).toBe('Main store - AHD › Rack A › Bin 1');
    // Under a quarantine group only quarantine places; a group of the platform's one-of-a-kind places is refused
    await expect(add('QB', 'Quarantine bin', { parentId: main.id, kind: 'quarantine' })).rejects.toThrow('The child warehouses of Main store are of Warehouse Type store, not quarantine');
    await expect(add('WG', 'WIP group', { kind: 'wip', isGroup: true })).rejects.toThrow(/never a group/);
    const logged = (await owner.query(`select changes from change_log where doc_type = 'STORAGE_LOCATION' and doc_id = $1`, [bin1.id])).rows[0].changes;
    expect(logged).toContainEqual({ field: 'parent', from: null, to: 'Rack A' });
  });

  test('a location goes only under a group of its plant, never under itself or its own racks and bins (service and database)', async () => {
    const { main, rackA, bin1, bin2 } = await tree();
    await expect(add('B9', 'Bin 9', { parentId: bin1.id })).rejects.toThrow('Parent Warehouse Bin 1 is not a group: only a group warehouse has child warehouses');
    const vapi = await add('VG', 'Vapi racks', { plantId: s.t.vapi, isGroup: true });
    await expect(add('B8', 'Bin 8', { parentId: vapi.id })).rejects.toThrow('Parent Warehouse Vapi racks is at another plant: a child warehouse stays in its parent\'s plant');
    await expect(move(main.id, { parentId: rackA.id })).rejects.toThrow('Main store can\'t be its own parent, or a child of one of its own child warehouses');
    await expect(move(main.id, { parentId: main.id })).rejects.toThrow(/its own parent/);
    // The database refuses the same, whoever writes
    expect(await asApp(sql`update storage_locations set parent_id = ${rackA.id} where id = ${main.id}`)).toBe('Main store can\'t be its own parent, or a child of one of its own child warehouses');
    expect(await asApp(sql`update storage_locations set parent_id = ${bin1.id} where id = ${bin2.id}`)).toBe('Parent Warehouse Bin 1 is not a group: only a group warehouse has child warehouses');
    expect(await asApp(sql`update storage_locations set parent_id = ${vapi.id} where id = ${bin2.id}`)).toMatch(/storage_locations_parent_fk/);
    // A move inside the plant works: Bin 2 to the top level, then back under Main store
    expect(await move(bin2.id, { parentId: null })).toMatchObject({ parentId: null });
    expect(await move(bin2.id, { parentId: main.id })).toMatchObject({ parentId: main.id });
  });

  test('a group with racks or bins stays a group and goes inactive after them; one under an inactive group stays inactive', async () => {
    const { rackA, bin1, bin2 } = await tree();
    await expect(move(rackA.id, { isGroup: false })).rejects.toThrow(/has child warehouses/);
    await expect(inT((ctx) => org().setStorageLocationStatus(ctx, rackA.id, 0, 'Taken down'))).rejects.toThrow(/has active child warehouses/);
    for (const b of [bin1, bin2]) await inT((ctx) => org().setStorageLocationStatus(ctx, b.id, 0, 'Taken down'));
    await inT((ctx) => org().setStorageLocationStatus(ctx, rackA.id, 0, 'Taken down'));
    await expect(inT((ctx) => org().setStorageLocationStatus(ctx, bin1.id, 1))).rejects.toThrow('Parent Warehouse Rack A is disabled: enable it first, or move Bin 1 out of it');
    expect(await asApp(sql`update storage_locations set status = 1 where id = ${bin1.id}`)).toBe('Parent Warehouse Rack A is disabled: an active warehouse can\'t be under it');
  });
});

describe('stock only in the lowest level', () => {
  test('a posting to a group is refused by the ledger and by the database', async () => {
    const { rackA, bin1 } = await tree();
    await expect(opening(rackA.id, 5)).rejects.toThrow('Line 1: Rack A is a group warehouse: group warehouses can\'t be used in transactions. Choose one of its child warehouses');
    await opening(bin1.id, 5);
    // The database: the ledger table checks every row written, whoever writes it
    const fired = (await owner.query(`select pg_get_triggerdef(oid) as def from pg_trigger where tgrelid = 'stock_movements'::regclass and tgname = 'stock_movements_location_leaf'`)).rows;
    expect(fired[0]?.def).toMatch(/BEFORE INSERT ON public\.stock_movements FOR EACH ROW EXECUTE FUNCTION storage_location_leaf\('storage_location_id'\)/);
    // The same function on a table of the test's own: a group refused, a bin taken, a list checked
    const c = await owner.connect();
    try {
      await c.query('begin');
      await c.query(`create temp table leaf_t (id serial, tenant_id uuid not null, loc uuid, locs uuid[]) on commit drop`);
      await c.query(`create trigger leaf_t_leaf before insert or update on leaf_t for each row execute function public.storage_location_leaf('loc', 'locs')`);
      const said = async (q: string, params: unknown[]) => {
        await c.query('savepoint x');
        try { await c.query(q, params); await c.query('release savepoint x'); return null; } catch (e) { await c.query('rollback to savepoint x'); return (e as Error).message; }
      };
      expect(await said(`insert into leaf_t (tenant_id, loc) values ($1, $2)`, [s.t.tenantId, rackA.id])).toBe('leaf_t.loc: Rack A is a group warehouse: group warehouses can\'t be used in transactions');
      expect(await said(`insert into leaf_t (tenant_id, loc, locs) values ($1, $2, array[$2::uuid])`, [s.t.tenantId, bin1.id])).toBeNull();
      expect(await said(`update leaf_t set locs = locs || $1::uuid`, [rackA.id])).toBe('leaf_t.locs: Rack A is a group warehouse: group warehouses can\'t be used in transactions');
      await c.query('rollback');
    } finally { c.release(); }
  });

  test('a location with stock movements stays a place stock is kept in; an empty one may become a group', async () => {
    const shelf = await add('SH', 'Shelf');
    await opening(shelf.id, 3);
    await expect(move(shelf.id, { isGroup: true })).rejects.toThrow('Shelf has stock transactions: a warehouse with existing transactions can\'t be converted to a group. Add a group warehouse and move Shelf under it instead');
    expect(await asApp(sql`update storage_locations set is_group = true where id = ${shelf.id}`)).toMatch(/Shelf has stock transactions/);
    // Racked: a group made, the shelf moved under it, its stock where it was
    const racks = await add('RK', 'Racks', { isGroup: true });
    await move(shelf.id, { parentId: racks.id });
    const empty = await add('EM', 'Empty corner');
    expect(await move(empty.id, { isGroup: true })).toMatchObject({ isGroup: true });
  });

  test('documents and storage policies never name a group', async () => {
    const { rackA, bin1 } = await tree();
    const policies = app.get(StoragePolicyService);
    await expect(inT((ctx) => policies.save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, receivingLocationId: rackA.id }))).rejects.toThrow(/Rack A is a group warehouse/);
    await expect(inT((ctx) => policies.save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, allowedLocationIds: [bin1.id, rackA.id] }))).rejects.toThrow(/Rack A is a group warehouse/);
    expect(await inT((ctx) => policies.save(ctx, { plantId: s.t.ahd, itemId: s.t.ink, receivingLocationId: bin1.id }))).toMatchObject({ receivingLocationId: bin1.id });
    expect(await asApp(sql`update material_storage_policies set allowed_location_ids = array[${rackA.id}::uuid] where receiving_location_id = ${bin1.id}`))
      .toBe('material_storage_policies.allowed_location_ids: Rack A is a group warehouse: group warehouses can\'t be used in transactions');
    await opening(bin1.id, 10);
    await expect(inT((ctx) => app.get(StockTransferService).create(ctx, { purpose: 'putaway', fromLocationId: bin1.id, toLocationId: rackA.id, lines: [{ itemId: s.t.ink, quantity: 1 }] } as never)))
      .rejects.toThrow(/Rack A is a group warehouse/);
  });

  test('the plant\'s own picks (its store, its quarantine) skip a group', async () => {
    // A quarantine group whose code comes first: the plant's quarantine is still the QC area, a place stock is kept in
    await add('AQ', 'Quarantine racks', { kind: 'quarantine', isGroup: true });
    expect((await inT((ctx) => org().quarantineOf(ctx, s.t.ahd)))?.id).toBe(s.t.qc);
  });
});

describe('pickers and reports', () => {
  test('the stock screens\' location boxes offer the lowest level only, each by its path', async () => {
    await tree();
    const res = await http().get('/compat/admin/inventory/locations/dropdown').set('Authorization', `Bearer ${s.t.users.ravi.token}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const names = res.body.data.map((l: { fullName: string }) => l.fullName);
    expect(names).toEqual(expect.arrayContaining(['Main store - AHD', 'Main store - AHD › Rack A › Bin 1', 'Main store - AHD › Rack A › Bin 2', 'Main store - AHD › Rack B › Bin 3']));
    expect(names.some((n: string) => n.endsWith('Rack A'))).toBe(false);
    const list = await http().get('/compat/admin/inventory/locations').set('Authorization', `Bearer ${s.t.users.ravi.token}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.data.find((l: { locationCode: string }) => l.locationCode === 'B3')?.fullName).toBe('Main store - AHD › Rack B › Bin 3');
    expect(list.body.data.some((l: { locationCode: string }) => ['MAIN', 'RA', 'RB'].includes(l.locationCode))).toBe(false);
  });

  test('a balance or a report asked for a group rolls up its racks and bins', async () => {
    const { main, rackA, bin1, bin2, bin3 } = await tree();
    await opening(bin1.id, 5);
    await opening(bin2.id, 7);
    await opening(bin3.id, 11);
    await opening(s.t.store, 100);
    const qty = async (storageLocationId: string) => (await inT((ctx) => ledger().balances(ctx, { itemId: s.t.ink, storageLocationId }))).reduce((t, r) => t + r.quantity, 0);
    expect(await qty(rackA.id)).toBe(12);
    expect(await qty(main.id)).toBe(23);
    expect(await qty(bin1.id)).toBe(5);
    const report = (storageLocationId: string) => inT((ctx) => app.get(StockReportsService).balance(ctx, { storageLocationId, itemId: s.t.ink }, 'all'));
    expect((await report(rackA.id)).summary.totalQuantity).toBe(12);
    expect((await report(main.id)).summary.totalQuantity).toBe(23);
  });

  test('the Organisation screen adds a rack under a group and moves it', async () => {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Org role', $2) returning id`, [s.t.tenantId, ['org_manage']])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'orga', 'orga', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
    await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: null }));
    const token = (await http().post('/admin/auth/login').send({ userName: 'orga', password: 'pw' })).body.accessToken as string;
    const call = (method: 'post' | 'put', path: string, body: object) => http()[method](`/compat/admin/inventory/organisation${path}`).set('Authorization', `Bearer ${token}`).send(body);
    const tree0 = (await http().get('/compat/admin/inventory/organisation').set('Authorization', `Bearer ${token}`)).body.data;
    const plant = tree0.flatMap((c: { plants: unknown[] }) => c.plants).find((p: { code: string }) => p.code === 'AHD');
    const group = await call('post', '/locations', { plantId: plant._id, code: 'MAIN', name: 'Main racks', isGroup: true });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const rack = await call('post', '/locations', { plantId: plant._id, code: 'R1', name: 'Rack 1', parentId: group.body.data._id });
    expect(rack.status, JSON.stringify(rack.body)).toBe(201);
    expect(rack.body.data).toMatchObject({ parentId: group.body.data._id, kind: 'store' });
    const moved = await call('put', `/locations/${rack.body.data._id}`, { parentId: '' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.data.parentId).toBeNull();
    const wrong = await call('put', `/locations/${group.body.data._id}`, { parentId: rack.body.data._id });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toBe('Parent Warehouse Rack 1 is not a group: only a group warehouse has child warehouses');
  });
});
