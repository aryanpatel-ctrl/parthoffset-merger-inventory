/**
 * The ArtWork and Job Sheet lists read once per page (2026-11-30): ArtworkService.getMany gives each ArtWork as get()
 * does (but its flow); the old list's whole ArtWorks (the Job Sheet form's filter by ids, a page of the list) come from
 * it; the Job Sheet list's rows are list rows with their ArtWorks, SOBs and orders' names (never a whole sheet per row);
 * the slim rows take the reports' days. The floor's standing units are the units master's.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { STANDING_UNIT, STANDING_UNITS } from '../src/modules/masters/domain/units';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';

const cmyk = { c: true, m: true, y: true, k: true };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: { tenantId: string; ahd: string; mode: string; client: string; product: string; product2: string; paper: string; users: Record<string, { id: string; token: string }> };

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId, userId: t.users.admin.id }, work);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });

/** An order made into its SOB (front CMYK) and its ArtWork */
const order = async (input: Partial<OrderInput> = {}) => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const made = await app.get(OrderFlowService).completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, made.sob.id, { processSide: 'front', front: { colors: cmyk } });
  await app.get(OrderFlowService).completeSob(ctx, made.sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, made.sob.id)).find((f) => f.depth === 1 && f.docType === 'AW');
  return { order: o, sob: made.sob, aw: aw?.id as string };
});
const plan = (rows: JobSheetInput['rows']) => inT((ctx) => app.get(JobSheetService).create(ctx, {
  plantId: t.ahd, paperItemId: t.paper, paperCut: 1, wastage: 0, machineName: null, frontImageUrl: 'https://files.example/front.png', rows,
}));

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    return {
      ahd: ahd.id, mode: mode.id, client: client.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5, ups: 6 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Admin', $2) returning id`, [tenantId, ['*']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'admin', 'admin', $2) returning id`, [tenantId, hash])).rows;
  await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: null }));
  const token = (await http().post('/admin/auth/login').send({ userName: 'admin', password: 'pw', company: 'parth' })).body.accessToken;
  t = { tenantId, ...made, users: { admin: { id, token } } };
});

describe('ArtWorks read for a page at once', () => {
  test('getMany gives each ArtWork as get() does (but its flow), in the order asked, leaving out ids of none', async () => {
    const a = await order();
    const b = await order({ productId: t.product2, quantity: 5000 });
    const many = await inT((ctx) => app.get(ArtworkService).getMany(ctx, [b.aw, '00000000-0000-4000-8000-000000000000', a.aw]));
    expect(many.map((x) => x.id)).toEqual([b.aw, a.aw]);
    for (const x of many) {
      const { flow: _flow, ...one } = await inT((ctx) => app.get(ArtworkService).get(ctx, x.id));
      expect(x).toEqual(one);
    }
  });

  test('the old list by ids (the Job Sheet form) and a page of it are whole ArtWorks, with their SOB and product UPS', async () => {
    const a = await order();
    const b = await order({ productId: t.product2, quantity: 5000 });
    const filter = encodeURIComponent(JSON.stringify({ _id: { $in: [legacyId(b.aw), legacyId(a.aw)] } }));
    const byIds = (await http().get(`/compat/admin/art-work?status=all&filter=${filter}`).set(as('admin')).expect(200)).body.data.data;
    expect(byIds.map((x: { _id: string }) => x._id)).toEqual([legacyId(b.aw), legacyId(a.aw)]);
    expect(byIds[1]).toMatchObject({ artWorkNo: expect.any(String), sobNo: expect.any(String), ups: 6, totalQuantity: 10000 });
    const page = (await http().get('/compat/admin/art-work?limit=10').set(as('admin')).expect(200)).body.data.data;
    expect(page).toHaveLength(2);
    expect(page.find((x: { _id: string }) => x._id === legacyId(a.aw))).toMatchObject({ ups: 6, salesOrderBookingId: expect.any(Object) });
  });
});

describe('the Job Sheet list', () => {
  test('its rows are list rows with their ArtWorks, SOBs, clients, products and orders\' names', async () => {
    const a = await order();
    await owner.query(`update documents set status = 'approved' where id = $1`, [a.aw]);
    await owner.query('update artworks set locked_at = now() where id = $1', [a.aw]);
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const [row] = (await http().get('/compat/admin/job-sheet-preparation?limit=10').set(as('admin')).expect(200)).body.data.data;
    expect(row).toMatchObject({ _id: legacyId(sheet.id), jobCardNo: sheet.number, jobSheetStatus: 'pending', category: { name: 'Box' } });
    expect(row.artWorkDetails).toEqual([
      expect.objectContaining({ artWorkNo: expect.any(String), sobNo: a.sob.number, clientName: 'Sun Pharma Ltd', productName: 'Pantop 40 carton', artWorkStatus: 'approved' }),
    ]);
    expect(row.artWork.map((x: { artWorkStatus: string }) => x.artWorkStatus)).toEqual(['approved']);
    // Never the whole sheet: no process steps, no images
    expect(row.processSteps).toBeUndefined();
    expect(row.frontImage).toBeUndefined();
  });

  test('the slim rows take the reports\' days (the days they were made on)', async () => {
    const a = await order();
    await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const rows = async (path: string, q: string) => (await http().get(`/compat/admin/${path}/rows?${q}`).set(as('admin')).expect(200)).body.data.data;
    expect(await rows('job-sheet-preparation', `status=pending&fromDate=${today}&toDate=${today}`)).toHaveLength(1);
    expect(await rows('job-sheet-preparation', 'status=pending&fromDate=2020-01-01&toDate=2020-01-31')).toHaveLength(0);
    expect(await rows('art-work', `status=pending&fromDate=${today}&toDate=${today}`)).toHaveLength(1);
    expect(await rows('art-work', 'status=pending&fromDate=2020-01-01&toDate=2020-01-31')).toHaveLength(0);
  });
});

describe('the floor\'s units', () => {
  test('a sheet and a piece are standing units of the units master', () => {
    expect(STANDING_UNITS).toEqual(expect.arrayContaining([STANDING_UNIT.sheets, STANDING_UNIT.pcs]));
    expect([STANDING_UNIT.sheets, STANDING_UNIT.pcs]).toEqual(['Sheets', 'Pcs']);
  });
});
