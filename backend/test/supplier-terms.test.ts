/** What a supplier sells an item as (phase 1, owner 2026-11-06): its pack, minimum, unit and lead time, with versions */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { Principal } from '../src/core/authz/authz';
import { SupplierTermsService } from '../src/modules/masters/supplier-terms.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const terms = () => app.get(SupplierTermsService);
const key = () => ({ companyId: s.t.companyId, supplierId: s.t.local, itemId: s.t.ink });
const save = (o: Record<string, unknown>, who?: Principal) => s.inT((ctx) => terms().save(ctx, who, { ...key(), effectiveFrom: inDays(0), ...o }));
const of = (on: string, o: object = {}) => s.inT((ctx) => terms().of(ctx, { ...key(), on, ...o }));
const count = async () => (await owner.query('select count(*)::int n from supplier_material_terms')).rows[0].n;

describe('supplier terms', () => {
  test('none: nothing, so the planning policy and the item decide', async () => {
    expect(await of(inDays(0))).toBeNull();
  });
  test('saved and read, for that supplier and item only', async () => {
    await save({ packSize: 200, moq: 400, purchaseMultiple: 200, purchaseUom: 'Kg', leadTimeDays: 14 });
    expect(await of(inDays(0))).toMatchObject({ packSize: 200, moq: 400, purchaseMultiple: 200, purchaseUom: 'Kg', leadTimeDays: 14 });
    expect(await of(inDays(0), { supplierId: s.t.mumbai })).toBeNull();
    expect(await of(inDays(0), { itemId: s.t.paper })).toBeNull();
  });
  test('a later start is a new version: each counts on its own dates, and the list shows both', async () => {
    await save({ packSize: 20 });
    await save({ packSize: 200, effectiveFrom: inDays(10) });
    expect([(await of(inDays(9)))?.packSize, (await of(inDays(10)))?.packSize]).toEqual([20, 200]);
    expect((await s.inT((ctx) => terms().list(ctx, s.t.companyId, { itemId: s.t.ink }))).map((r) => [r.packSize, r.state])).toEqual([[200, 'waiting'], [20, 'in_force']]);
  });
  test('on its start day a change corrects the row', async () => {
    await save({ packSize: 20 });
    await save({ packSize: 25 });
    expect(await count()).toBe(1);
    expect((await of(inDays(0)))?.packSize).toBe(25);
  });
  test('refused: a past start, a unit the item doesn\'t have, a pack of 0, an unknown supplier', async () => {
    await expect(save({ effectiveFrom: inDays(-1) })).rejects.toThrow(/past/);
    await expect(save({ purchaseUom: 'Ream' })).rejects.toThrow(/not one of this item's units/);
    await expect(save({ packSize: 0 })).rejects.toThrow(/more than 0/);
    await expect(save({ supplierId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow(/Supplier not found/);
  });
  test('a paper\'s purchase unit is accepted', async () => {
    await s.inT((ctx) => terms().save(ctx, undefined, { ...key(), itemId: s.t.paper, purchaseUom: 'Ream', effectiveFrom: inDays(0) }));
    expect(await count()).toBe(1);
  });
  test('removed: no longer read, kept in the history', async () => {
    const made = await save({ packSize: 20 });
    await s.inT((ctx) => terms().remove(ctx, undefined, made.id));
    expect(await of(inDays(0))).toBeNull();
    expect((await s.inT((ctx) => terms().list(ctx, s.t.companyId, { history: true }))).map((r) => r.state)).toEqual(['removed']);
    expect(await s.inT((ctx) => terms().list(ctx, s.t.companyId))).toEqual([]);
  });
  test('needs the supplier right', async () => {
    await expect(save({ packSize: 20 }, { grants: [] } as unknown as Principal)).rejects.toThrow(/right/);
  });
  test('two saves at the same moment leave one row', async () => {
    await Promise.all([save({ packSize: 20 }), save({ packSize: 25 })]);
    expect(await count()).toBe(1);
  });
  test('the database refuses a pack of 0 and two live rows starting the same day', async () => {
    const put = (pack: number) => owner.query(`insert into supplier_material_terms (tenant_id, company_id, supplier_id, item_id, pack_size) values ($1, $2, $3, $4, $5)`, [s.t.tenantId, s.t.companyId, s.t.local, s.t.ink, pack]);
    await expect(put(0)).rejects.toThrow();
    await put(5);
    await expect(put(6)).rejects.toThrow();
  });
});
