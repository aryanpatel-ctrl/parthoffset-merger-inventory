/**
 * Master › Units (BACKEND-SHARED-07; ERPNext: UOM): the company's units of measure, which every unit box offers (the
 * enums route) and every server check reads (an item's units, a line's quantity and its decimals). Its routes under
 * /compat/admin/inventory/units, its rights (unit_read, unit_create, unit_update) and its change history.
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DbService } from '../src/db/db.service';
import { users } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { unitsOf } from '../src/modules/masters/unit-views';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let token: string;
let tenantId: string;
const U = '/inventory/units';

const as = (t: string) => ({
  get: (path: string, query: Record<string, unknown> = {}) => http().get(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${t}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${t}`).send(body),
});
const admin = () => as(token);
const inTenant = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0], who: Awaited<ReturnType<AuthService['principal']>>) => Promise<T>) => {
  const who = await app.get(AuthService).principal(token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
};
const userWith = async (name: string, permissions: string[]) => {
  const made = await inTenant(async (ctx, who) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    return app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+units-${name.toLowerCase()}@gmail.com`, roles: [{ roleId: role.id }] });
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};
const codes = (list: { code: string }[]) => list.map((u) => u.code);
const STARTING = ['Sheets', 'Ream', 'Kg', 'g', 'Ltr', 'ml', 'Nos', 'Pcs', 'Box', 'Pkt', 'Roll', 'Mtr', 'Sqm', 'Set'];

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  const s = (await http().post('/__test/reset')).body;
  token = s.token;
  tenantId = (await app.get(AuthService).principal(token)).tenantId;
});

describe('Master › Units', () => {
  test('a company has the starting list as its own from the day it is made; a new unit comes after it, in order', async () => {
    const start = (await admin().get(U)).body.data;
    expect(codes(start)).toEqual(STARTING);
    expect(start.find((u: { code: string }) => u.code === 'Kg')).toMatchObject({ _id: expect.stringMatching(/^[0-9a-f]{24}$/), label: 'Kg', decimals: 3, aliases: ['kgs', 'kilogram', 'kilograms'], status: 1, standing: true });
    const can = await admin().post(U, { code: 'Can', label: 'Can', decimals: 0, aliases: ['cans', 'tin'], itemTypes: ['ink'] });
    expect(can.status).toBe(201);
    expect(can.body.data).toMatchObject({ code: 'Can', label: 'Can', decimals: 0, aliases: ['cans', 'tin'], itemTypes: ['ink'], status: 1, standing: false, _id: expect.stringMatching(/^[0-9a-f]{24}$/) });
    const list = (await admin().get(U)).body.data;
    expect(codes(list)).toEqual([...STARTING, 'Can']);
    expect(list.every((u: { _id: string | null }) => u._id)).toBe(true);
    // The Job Sheet style list: its tab and search
    expect((await admin().get(U, { filter: JSON.stringify({ unitStatus: { $in: ['active'] } }), search: 'tin', page: 1 })).body.data).toMatchObject({ data: [{ code: 'Can' }], pagination: { total: 1 } });
  });

  test('refusals: a code twice (any case) or another unit\'s spelling, a bad code, too many decimals, an unknown item type', async () => {
    const refusal = async (body: object) => (await admin().post(U, body)).body.message;
    expect(await refusal({ code: 'kg', label: 'Kilo' })).toBe('The code kg is already a spelling of the unit Kg');
    expect(await refusal({ code: 'Bag', label: 'Bag', aliases: ['kgs'] })).toBe('"kgs" is already a spelling of the unit Kg');
    expect(await refusal({ code: '1x', label: 'X' })).toContain('A unit\'s code is 1 to 16 letters');
    expect(await refusal({ code: 'Bag', label: 'Bag', decimals: 7 })).toBe('A unit keeps 0 to 6 decimals (0: whole numbers only)');
    expect(await refusal({ code: 'Bag', label: 'Bag', itemTypes: ['finished'] })).toContain('Item type finished is not one of');
    expect(await refusal({ code: 'Bag' })).toBe('The unit Bag needs its words for the forms');
  });

  test('a unit\'s code stays; a standing unit keeps its decimals and stays active; others are made inactive and back', async () => {
    const bag = (await admin().post(U, { code: 'Bag', label: 'Bag', decimals: 0 })).body.data;
    const kg = (await admin().get(U)).body.data.find((u: { code: string }) => u.code === 'Kg');
    expect((await admin().put(`${U}/${bag._id}`, { code: 'Sack' })).body.message).toContain('A unit\'s code stays Bag');
    expect((await admin().put(`${U}/${kg._id}`, { decimals: 2 })).body.message).toBe('Kg keeps 3 decimals: the platform\'s own figures are in it');
    expect((await admin().post(`${U}/${kg._id}/status`, { status: 0 })).body.message).toBe('Kg stays active: the platform\'s own figures are in it');
    expect((await admin().put(`${U}/${kg._id}`, { label: 'Kg (kilogram)', aliases: ['kgs', 'kilo'] })).body.data).toMatchObject({ label: 'Kg (kilogram)', aliases: ['kgs', 'kilo'] });
    expect((await admin().put(`${U}/${bag._id}`, { decimals: 2 })).body.data).toMatchObject({ decimals: 2 });
    expect((await admin().post(`${U}/${bag._id}/status`, { status: 0, reason: 'not bought any more' })).body.data.status).toBe(0);
    expect(codes((await admin().get(U, { filter: JSON.stringify({ unitStatus: { $in: ['inactive'] } }), page: 1 })).body.data.data)).toEqual(['Bag']);
    // Its change history: who changed what (the record's own readers)
    const history = (await admin().get(`${U}/${bag._id}`)).body.data.history;
    expect(history.map((h: { action: string }) => h.action)).toEqual(['create', 'update', 'update']);
    expect(history[1]).toMatchObject({ changes: [{ field: 'decimals', from: 0, to: 2 }], by: 'E2E Admin' });
    expect(history[2]).toMatchObject({ changes: [{ field: 'status', from: 1, to: 0 }], reason: 'not bought any more' });
    expect((await admin().post(`${U}/${bag._id}/status`, { status: 1 })).body.data.status).toBe(1);
  });

  test('every unit box and every check reads it: the enums, an item\'s units, a quantity\'s decimals, other spellings', async () => {
    await admin().post(U, { code: 'Can', label: 'Can (tin)', decimals: 0, aliases: ['cans'], itemTypes: ['ink'] });
    const enums = (await admin().get('/inventory/settings/enums')).body.data;
    expect(enums.units.find((o: { value: string }) => o.value === 'Can')).toEqual({ value: 'Can', label: 'Can (tin)' });
    expect(enums.unitsByItemType.ink.map((o: { value: string }) => o.value)).toEqual(['Kg', 'g', 'Ltr', 'ml', 'Pcs', 'Can']);
    expect(enums.unitsByItemType.paper.map((o: { value: string }) => o.value)).toEqual(['Sheets', 'Ream', 'Kg']);
    expect(enums.unitAliases).toMatchObject({ cans: 'Can', can: 'Can', kgs: 'Kg' });
    // An item in the new unit, given by another spelling; bought by the Kg
    const ink = await inTenant((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Varnish', stockUom: 'cans', purchaseUoms: [{ uom: 'kgs', factor: 0.25 }] }));
    expect(ink).toMatchObject({ stockUom: 'Can', purchaseUoms: [{ uom: 'Kg', factor: 0.25 }] });
    expect(await inTenant((ctx) => app.get(ItemsService).toStockUnits(ctx, ink.id, 8, 'KG'))).toBe(2);
    expect(await inTenant(async (ctx) => (await unitsOf(ctx)).round(2.5, 'Can'))).toBe(3);
    await expect(inTenant(async (ctx) => (await unitsOf(ctx)).assertQuantity(2.5, 'Can', 'Line 1'))).rejects.toThrow('Line 1: 2.5 is not a quantity of Can (whole numbers only)');
    // Made inactive: no new item takes it; the item that has it keeps it
    const can = (await admin().get(U)).body.data.find((u: { code: string }) => u.code === 'Can');
    await admin().post(`${U}/${can._id}/status`, { status: 0 });
    expect((await admin().get('/inventory/settings/enums')).body.data.units.map((o: { value: string }) => o.value)).not.toContain('Can');
    await expect(inTenant((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Primer', stockUom: 'Can' }))).rejects.toThrow('The unit Can is inactive in Master › Units');
    expect(await inTenant((ctx) => app.get(ItemsService).update(ctx, ink.id, { name: 'Varnish Gloss' }))).toMatchObject({ name: 'Varnish Gloss', stockUom: 'Can' });
    await expect(inTenant((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Glue', stockUom: 'Bucket' }))).rejects.toThrow('Unknown unit "Bucket"');
  });

  test('rights: unit_read to see, unit_create to add, unit_update to change; the unit boxes for everyone signed in', async () => {
    const reader = await userWith('Reader', ['unit_read']);
    expect((await as(reader).get(U)).status).toBe(200);
    expect((await as(reader).post(U, { code: 'Bag', label: 'Bag' })).status).toBe(403);
    const nobody = await userWith('Nobody', []);
    expect((await as(nobody).get(U)).status).toBe(403);
    expect((await as(nobody).get('/inventory/settings/enums')).body.data.units.length).toBe(STARTING.length);
    const maker = await userWith('Maker', ['unit_read', 'unit_create']);
    const bag = (await as(maker).post(U, { code: 'Bag', label: 'Bag' })).body.data;
    expect((await as(maker).put(`${U}/${bag._id}`, { label: 'Bags' })).status).toBe(403);
    expect((await as(maker).get(`${U}/${bag._id}`)).body.data).toMatchObject({ code: 'Bag' });
  });
});
