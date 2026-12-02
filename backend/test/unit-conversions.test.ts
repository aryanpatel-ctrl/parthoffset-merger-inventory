/**
 * Units kept by the database and the company's conversions (audit BACKEND-SHARED-07; ERPNext: an item's UOM links and
 * the UOM Conversion Factor master): a company has its units from the day it is made, an item's units are links to
 * them, Master › Unit Conversions (/compat/admin/inventory/unit-conversions, the units' rights) converts for an item
 * without its own, and a unit's decimals are lowered only when nothing held in it is finer.
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DbService } from '../src/db/db.service';
import { users } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { STARTING_UNITS } from '../src/modules/masters/domain/units';
import { ItemsService } from '../src/modules/masters/items.service';
import { MrService } from '../src/modules/stock/mr.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let token: string;
let tenantId: string;
let org: { companyId: string; plantId: string; storeId: string };
const C = '/inventory/unit-conversions';
const U = '/inventory/units';

const admin = {
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (path: string, body: object = {}) => http().delete(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
};
const inTenant = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => {
  const who = await app.get(AuthService).principal(token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, work);
};
const unitId = async (code: string) => (await admin.get(U)).body.data.find((u: { code: string }) => u.code === code)._id;

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
});
afterAll(async () => { await owner.end(); await app.close(); });
beforeEach(async () => {
  const s = (await http().post('/__test/reset')).body;
  token = s.token;
  org = s.org;
  tenantId = (await app.get(AuthService).principal(token)).tenantId;
});

describe('a company\'s units, kept by the database', () => {
  test('a company made anyhow has the starting units and conversions; an item\'s unit must be one of them', async () => {
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('other', 'Other') returning id`)).rows;
    const units = (await owner.query('select code from units where tenant_id = $1', [other])).rows.map((r: { code: string }) => r.code);
    expect(units.sort()).toEqual(STARTING_UNITS.map((u) => u.code).sort());
    expect((await owner.query('select from_code, to_code, factor::float as factor from unit_conversions where tenant_id = $1 order by from_code', [other])).rows)
      .toEqual([{ from_code: 'g', to_code: 'Kg', factor: 0.001 }, { from_code: 'ml', to_code: 'Ltr', factor: 0.001 }]);
    // A unit the company does not have, written past the app: refused by the database itself
    const refused = await owner.query(`insert into items (tenant_id, code, item_type, name, stock_uom) values ($1, 'X1', 'other', 'Bucket thing', 'Bucket')`, [other]).then(() => null, (e: Error) => e.message);
    expect(refused).toMatch(/items_stock_uom_fk/);
    // A unit an item has can't be taken away
    const ink = await inTenant((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Varnish', stockUom: 'Ltr', purchaseUoms: [{ uom: 'Pkt', factor: 5 }] }));
    expect(ink.purchaseUoms).toEqual([{ uom: 'Pkt', factor: 5 }]);
    const gone = await owner.query(`delete from units where tenant_id = $1 and code = 'Pkt'`, [tenantId]).then(() => null, (e: Error) => e.message);
    expect(gone).toMatch(/item_uoms_uom_fk/);
    const stockGone = await owner.query(`delete from units where tenant_id = $1 and code = 'Ltr'`, [tenantId]).then(() => null, (e: Error) => e.message);
    expect(stockGone).toMatch(/_fk/);
  });
});

describe('Master › Unit Conversions', () => {
  test('starts with g to Kg and ml to Ltr; add, refuse a pair twice either way, change the factor, remove', async () => {
    expect((await admin.get(C)).body.data.map((c: { from: string; to: string; factor: number }) => [c.from, c.to, c.factor])).toEqual([['g', 'Kg', 0.001], ['ml', 'Ltr', 0.001]]);
    const box = await admin.post(C, { from: 'boxes', to: 'pcs', factor: 50 });
    expect(box.status).toBe(201);
    expect(box.body.data).toMatchObject({ from: 'Box', to: 'Pcs', factor: 50 });
    expect((await admin.post(C, { from: 'Pcs', to: 'Box', factor: 0.02 })).body.message).toBe('Box to Pcs is already converted (1 Box = 50 Pcs): change that one');
    expect((await admin.post(C, { from: 'Kg', to: 'kgs', factor: 1 })).body.message).toBe('A conversion is between two different units');
    expect((await admin.post(C, { from: 'Roll', to: 'Mtr', factor: 0 })).body.message).toBe('How many Mtr make 1 Roll? (a number above 0)');
    expect((await admin.post(C, { from: 'Roll', to: 'Bucket', factor: 2 })).body.message).toContain('Unknown unit "Bucket"');
    expect((await admin.put(`${C}/${box.body.data._id}`, { from: 'Pkt' })).body.message).toBe('This conversion stays Box to Pcs (add a new one for other units)');
    expect((await admin.put(`${C}/${box.body.data._id}`, { factor: 48, reason: 'new carton size' })).body.data).toMatchObject({ factor: 48 });
    const history = (await admin.get(`${C}/${box.body.data._id}`)).body.data.history;
    expect(history.map((h: { action: string }) => h.action)).toEqual(['create', 'update']);
    expect(history[1]).toMatchObject({ changes: [{ field: 'factor', from: 50, to: 48 }], reason: 'new carton size', by: 'E2E Admin' });
    expect((await admin.del(`${C}/${box.body.data._id}`, { reason: 'entered by mistake' })).body.data).toMatchObject({ removed: true });
    expect((await admin.get(C)).body.data).toHaveLength(2);
  });

  test('an item converts by its own units first, else by the company\'s, either way round', async () => {
    const items = app.get(ItemsService);
    const inKg = await inTenant((ctx) => items.create(ctx, { itemType: 'ink', name: 'Black Ink', stockUom: 'Kg' }));
    const inG = await inTenant((ctx) => items.create(ctx, { itemType: 'ink', name: 'Gold Ink', stockUom: 'g' }));
    const own = await inTenant((ctx) => items.create(ctx, { itemType: 'ink', name: 'Odd Ink', stockUom: 'Kg', purchaseUoms: [{ uom: 'g', factor: 0.002 }] }));
    expect(await inTenant((ctx) => items.toStockUnits(ctx, inKg.id, 500, 'gm'))).toBe(0.5);
    expect(await inTenant((ctx) => items.toStockUnits(ctx, inG.id, 2, 'Kg'))).toBe(2000);
    expect(await inTenant((ctx) => items.toStockUnits(ctx, own.id, 500, 'g'))).toBe(1);
    await expect(inTenant((ctx) => items.toStockUnits(ctx, inKg.id, 1, 'Ltr'))).rejects.toThrow('Black Ink has no conversion from Ltr to Kg (give it one on the item, or in Master › Unit Conversions)');
    // A conversion added on the master is read at once
    await admin.post(C, { from: 'Ltr', to: 'Kg', factor: 0.9 });
    expect(await inTenant((ctx) => items.toStockUnits(ctx, inKg.id, 10, 'Ltr'))).toBe(9);
  });

  test('rights: the units\' own (unit_read to see, unit_create to add, unit_update to change or remove)', async () => {
    const userWith = async (name: string, permissions: string[]) => {
      const made = await inTenant(async (ctx) => {
        const who = await app.get(AuthService).principal(token);
        const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
        return app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+conv-${name.toLowerCase()}@gmail.com`, roles: [{ roleId: role.id }] });
      });
      return app.get(DbService).forTenant(tenantId, async (tx) => {
        const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
        return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
      });
    };
    const as = (t: string) => ({
      get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`),
      post: (path: string, body: object) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
      del: (path: string) => http().delete(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send({}),
    });
    const reader = as(await userWith('Reader', ['unit_read']));
    const list = (await reader.get(C)).body.data;
    expect(list).toHaveLength(2);
    expect((await reader.post(C, { from: 'Box', to: 'Pcs', factor: 50 })).status).toBe(403);
    expect((await reader.del(`${C}/${list[0]._id}`)).status).toBe(403);
    expect((await as(await userWith('Nobody', [])).get(C)).status).toBe(403);
    expect((await as(await userWith('Maker', ['unit_read', 'unit_create'])).post(C, { from: 'Box', to: 'Pcs', factor: 50 })).status).toBe(201);
  });
});

describe('a unit\'s decimals are lowered only when nothing held in it is finer', () => {
  test('stock or an open document finer than the new decimals refuses it, naming one; raising is always fine', async () => {
    const ltr = await unitId('Ltr');
    const varnish = await inTenant((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Varnish', stockUom: 'Ltr' }));
    await owner.query(`insert into stock_balances (tenant_id, storage_location_id, item_id, stock_type, plant_id, company_id, quantity) values ($1, $2, $3, 'unrestricted', $4, $5, 2.5)`,
      [tenantId, org.storeId, varnish.id, org.plantId, org.companyId]);
    const refusal = (await admin.put(`${U}/${ltr}`, { decimals: 0 })).body.message;
    expect(refusal).toBe('Ltr keeps 3 decimals for now: Varnish has 2.5 Ltr in stock. Lower them once no stock or open document holds a finer quantity of Ltr');
    // 2.5 has one decimal: 1 is fine; then back up to 3 (raising is always fine)
    expect((await admin.put(`${U}/${ltr}`, { decimals: 1 })).body.data).toMatchObject({ decimals: 1 });
    expect((await admin.put(`${U}/${ltr}`, { decimals: 3 })).body.data).toMatchObject({ decimals: 3 });
    await owner.query('delete from stock_balances where item_id = $1', [varnish.id]);
    // An open MR's line of 0.75 Ltr
    await inTenant((ctx) => app.get(MrService).create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: org.plantId, lines: [{ itemId: varnish.id, quantity: 0.75 }] }));
    expect((await admin.put(`${U}/${ltr}`, { decimals: 1 })).body.message).toMatch(/^Ltr keeps 3 decimals for now: .+ \(open\) has 0\.75 Ltr of Varnish\./);
    expect((await admin.put(`${U}/${ltr}`, { decimals: 2 })).body.data).toMatchObject({ decimals: 2 });
    // Another unit with nothing in it lowers freely
    expect((await admin.put(`${U}/${await unitId('Mtr')}`, { decimals: 0 })).body.data).toMatchObject({ decimals: 0 });
  });
});
