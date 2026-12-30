/**
 * Certificate of Analysis (the old team's screen, 2026-12-21) over the compat routes its page uses: the dispatched
 * product lines, the read-only details from the dispatch, the order and the SOB, saved once per dispatch, SOB, product and batch
 * (saved again: changed), changed, cancelled with a reason (never deleted; a new one may follow), the rights
 * (coa_read / coa_create / coa_update / coa_delete, at the plant), and nothing made by a dispatch on its own.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { CertificateOfAnalysisService } from '../src/modules/dispatch/certificate-of-analysis.service';
import { DispatchService } from '../src/modules/dispatch/dispatch.service';
import { ShippingLabelService } from '../src/modules/dispatch/shipping-label.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: { tenantId: string; ahd: string; vapi: string; mode: string; client: string; product: string; paper: string; users: Record<string, { id: string; token: string }> };

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId, userId: t.users.admin.id }, work);
// An ArtWork set approved here is locked too, as the prepress lead would (Rev3 §01 step 05; artwork.lock_required is on)
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status])
  .then((r) => (status === 'approved' ? owner.query('update artworks set locked_at = coalesce(locked_at, now()) where id = $1', [id]).then(() => r) : r));
const as = (name: string) => ({
  get: (p: string) => http().get(`/compat/admin${p}`).set('Authorization', `Bearer ${t.users[name].token}`),
  post: (p: string, body: object = {}) => http().post(`/compat/admin${p}`).set('Authorization', `Bearer ${t.users[name].token}`).send(body),
  put: (p: string, body: object = {}) => http().put(`/compat/admin${p}`).set('Authorization', `Bearer ${t.users[name].token}`).send(body),
  delete: (p: string, body: object = {}) => http().delete(`/compat/admin${p}`).set('Authorization', `Bearer ${t.users[name].token}`).send(body),
});
const ok = async (p: PromiseLike<{ status: number; body: { message: string; data: any } }>, code = 200) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = await p;
  if (res.status !== code) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
};

/** An order to its SOB (front CMYK + a coating, die cut), its Job Sheet completed, its pieces in finished goods, and dispatched */
const dispatched = async (challanNo: string, poNo = 'PO-COA-1') => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 5000, poNo, poDate: '2026-12-01' });
  const { sob } = await app.get(OrderFlowService).completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', sizeInMm: '120x80x40', front: { colors: { c: true, m: true, y: true, k: true } }, dieCut: true });
  await app.get(OrderFlowService).completeSob(ctx, sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id as string;
  return { o, sob, aw };
}).then(async ({ o, sob, aw }) => {
  await setStatus(aw, 'approved');
  return inT(async (ctx) => {
  const sheet = await app.get(JobSheetService).create(ctx, { plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: aw, ups: 4, productionQty: 5200 }] });
  await app.get(JobSheetService).complete(ctx, sheet.id, { withoutPdfReason: 'No PDF in this test: inks estimated' });
  return { orderId: o.id, sobId: sob.id, sheetNo: sheet.number as string };
  });
}).then(async (x) => {
  await inT(async (ctx) => {
    const fg = (await app.get(OrgService).manufacturingPlaces(ctx, t.ahd)).fg;
    const [p] = (await owner.query('select p.id, p.name, p.status from products p where p.id = $1', [t.product])).rows;
    const item = await app.get(ItemsService).finishedFor(ctx, p);
    await app.get(StockLedgerService).post(ctx, { idempotencyKey: `TEST-FG:${x.orderId}`, lines: [{ movementType: 'production_receipt', itemId: item.id, storageLocationId: fg.id, stockType: 'unrestricted' as const, specialStock: 'order' as const, specialRef: x.orderId, batch: x.sheetNo, quantity: 5200, rate: 1 }] }, { fromDocument: true });
  });
  const d = await inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo, lines: [{ orderId: x.orderId, dispatchQty: 3000 }], dispatchNow: true }));
  const sob = await inT((ctx) => app.get(SobService).get(ctx, x.sobId));
  return { ...x, dispatch: d, sobNo: sob.number };
});

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', legalName: 'Parth Offset Pvt Ltd', gstin: gstin('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad', address: 'Plot 12, Example Estate, Sampleville' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi', address: 'GIDC, Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Acme Pharma Ltd', gstin: gstin('27AAACA1234A1Z'), addresses: [{ kind: 'office', address: '17 B Example Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    return {
      ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id,
      product: (await app.get(ProductsService).create(ctx, { name: 'Demo 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'Demo Mill', widthIn: 20, lengthIn: 30 } })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['reader', await role('CoA reader', ['coa_read']), made.ahd],
    ['maker', await role('CoA maker', ['coa_read', 'coa_create']), made.ahd],
    ['vapi', await role('Vapi CoA', ['coa_read', 'coa_create', 'coa_update', 'coa_delete']), made.vapi],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
  await inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', {}));
});
afterAll(async () => { await app.close(); await owner.end(); });

describe('Certificate of Analysis', () => {
  test('dispatched products, details, saved once per SOB / product / batch, changed, cancelled; rights by plant', async () => {
    const x = await dispatched('DC/COA/1');
    // Nothing is made by the dispatch on its own
    expect((await owner.query('select count(*)::int as n from certificates_of_analysis')).rows[0].n).toBe(0);

    const list = await ok(as('reader').get('/certificate-of-analysis/dispatched-products?page=1&limit=10'));
    expect(list.clients).toEqual(['Acme Pharma Ltd']);
    expect(list.pagination.total).toBe(1);
    expect(list.data[0]).toMatchObject({ challanNo: 'DC/COA/1', client: 'Acme Pharma Ltd', poNo: 'PO-COA-1', sobNo: x.sobNo, productName: 'Demo 40 carton', dispatchQty: 3000, uom: 'PCS', dispatchId: legacyId(x.dispatch.id) });
    expect((await ok(as('reader').get('/certificate-of-analysis/dispatched-products?search=nothing-like-this'))).data).toEqual([]);

    const details = await ok(as('reader').get(`/certificate-of-analysis/details?dispatchId=${legacyId(x.dispatch.id)}&sobNo=${x.sobNo}&productName=Demo%2040%20carton`));
    expect(details).toMatchObject({
      clientName: 'Acme Pharma Ltd', poNo: 'PO-COA-1', poDate: '2026-12-01', invoiceNo: 'DC/COA/1', productName: 'Demo 40 carton', quantity: '3000 PCS', packing: '-', totalShipper: '-',
      specs: { dimension: '120x80x40 mm', paper: '300 GSM', printingMethod: 'Offset Printing', colour: 'Front: C, M, Y, K', dieCut: 'Yes', dieCutEmboss: '-', cutting: '-', folding: '-', coating: 'NO', foils: 'NO', emboss: 'NO', pesting: 'NO', pantone: '-' },
    });
    // Another plant's reader sees nothing of it
    expect((await as('vapi').get(`/certificate-of-analysis/details?dispatchId=${legacyId(x.dispatch.id)}&sobNo=${x.sobNo}`)).status).toBe(403);
    expect((await ok(as('vapi').get('/certificate-of-analysis/dispatched-products'))).data).toEqual([]);

    // Saved (a reader may not; the maker may)
    const body = { sobNo: x.sobNo, client: 'Acme Pharma Ltd', productName: 'Demo 40 carton', batchNo: '-', dispatchQty: '3000 PCS', challanNo: 'DC/COA/1', date: '2026-12-21', coaData: { ...details, findings: { dimension: 'OK' } } };
    expect((await as('reader').post('/certificate-of-analysis', body)).status).toBe(403);
    const saved = await ok(as('maker').post('/certificate-of-analysis', body), 201);
    expect(saved).toMatchObject({ sobNo: x.sobNo, client: 'Acme Pharma Ltd', productName: 'Demo 40 carton', batchNo: '-', dispatchQty: '3000 PCS', challanNo: 'DC/COA/1', date: '2026-12-21', status: 'Completed', dispatchId: legacyId(x.dispatch.id) });
    expect(saved.number).toMatch(/^COA-\d{4}-0001$/);
    expect(saved.coaData.findings).toEqual({ dimension: 'OK' });
    // Saved, it leaves the dispatched products and is in the list
    expect((await ok(as('reader').get('/certificate-of-analysis/dispatched-products'))).data).toEqual([]);
    expect((await ok(as('reader').get('/certificate-of-analysis?limit=500&sort=-createdAt'))).data.map((r: { _id: string }) => r._id)).toEqual([saved._id]);
    expect((await ok(as('reader').get('/certificate-of-analysis?search=DC/COA'))).pagination.total).toBe(1);
    // Saved again: the same one changed, which needs coa_update (the maker has none)
    expect((await as('maker').post('/certificate-of-analysis', { ...body, dispatchQty: '2990 PCS' })).status).toBe(403);
    const again = await ok(as('admin').post('/certificate-of-analysis', { ...body, dispatchQty: '2990 PCS' }), 201);
    expect([again._id, again.dispatchQty]).toEqual([saved._id, '2990 PCS']);
    expect((await owner.query('select count(*)::int as n from certificates_of_analysis')).rows[0].n).toBe(1);
    // Another product than the SOB's is refused
    expect((await as('admin').post('/certificate-of-analysis', { ...body, productName: 'Something else' })).status).toBe(400);

    const changed = await ok(as('admin').put(`/certificate-of-analysis/${saved._id}`, { challanNo: 'INV/77', date: '2026-12-22' }));
    expect([changed.challanNo, changed.date, changed.dispatchQty]).toEqual(['INV/77', '2026-12-22', '2990 PCS']);
    expect((await as('vapi').put(`/certificate-of-analysis/${saved._id}`, { challanNo: 'X' })).status).toBe(403);

    // Cancelled with a reason, never deleted; a new one of it may follow
    expect((await as('admin').delete(`/certificate-of-analysis/${saved._id}`)).status).toBe(400);
    const cancelled = await ok(as('admin').post(`/certificate-of-analysis/${saved._id}/cancel`, { reason: 'typed on the wrong batch' }));
    expect(cancelled.status).toBe('Cancelled');
    expect((await as('admin').put(`/certificate-of-analysis/${saved._id}`, { challanNo: 'Y' })).status).toBe(409);
    expect((await ok(as('reader').get('/certificate-of-analysis'))).data).toEqual([]);
    expect((await ok(as('reader').get('/certificate-of-analysis?status=cancelled'))).data).toHaveLength(1);
    const next = await ok(as('maker').post('/certificate-of-analysis', body), 201);
    expect(next._id).not.toBe(saved._id);
    expect((await owner.query('select count(*)::int as n from certificates_of_analysis')).rows[0].n).toBe(2);
  });

  test('sent in two challans: a certificate each; the order is Partial until all of it went', async () => {
    const x = await dispatched('DC/COA/2A', 'PO-COA-2');
    const row = async () => (await ok(http().get('/admin/reports/product-progress?all=true').set('Authorization', `Bearer ${t.users.admin.token}`))).find((r: { orderId: string }) => r.orderId === x.orderId);
    expect(await row()).toMatchObject({
      currentStage: 'Work Order', stageProgress: { isDone: false }, challanNo: 'DC/COA/2A', dispatchStatus: 'partial', dispatchStatusDisplay: 'Partial', pendingQty: 2000, totalBatches: 0, pendingBatches: 0,
      pendingDispatchItems: [{ productName: 'Demo 40 carton', sobNo: x.sobNo, batchNo: '', qty: 2000 }],
    });
    const base = { sobNo: x.sobNo, client: 'Acme Pharma Ltd', productName: 'Demo 40 carton', batchNo: '-', date: '2026-12-21', coaData: {} };
    const first = await ok(as('maker').post('/certificate-of-analysis', { ...base, dispatchId: legacyId(x.dispatch.id), dispatchQty: '3000 PCS', challanNo: 'DC/COA/2A' }), 201);

    // The rest goes on a second challan: it waits for its own certificate, the first one is left alone
    const second = await inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo: 'DC/COA/2B', lines: [{ orderId: x.orderId, dispatchQty: 2000 }], dispatchNow: true }));
    const waiting = async () => (await ok(as('reader').get('/certificate-of-analysis/dispatched-products?limit=100'))).data.filter((r: { sobNo: string }) => r.sobNo === x.sobNo).map((r: { challanNo: string; dispatchQty: number }) => [r.challanNo, r.dispatchQty]);
    expect(await waiting()).toEqual([['DC/COA/2B', 2000]]);
    // Its shipping label says the packing: full shippers and the partial one
    await inT((ctx) => app.get(ShippingLabelService).create(ctx, { dispatchLineId: second.lines[0].id, shippingAddress: '17 B Example Estate', nos: 50, bundle: 15, partialShipperHandling: 'separate' }));
    expect(await ok(as('reader').get(`/certificate-of-analysis/details?dispatchId=${legacyId(second.id)}&sobNo=${x.sobNo}`))).toMatchObject({ packing: '2 full Shipper(s) (750 pcs each) + 1 partial Shipper (500 pcs)' });
    const other = await ok(as('maker').post('/certificate-of-analysis', { ...base, dispatchId: legacyId(second.id), dispatchQty: '2000 PCS', challanNo: 'DC/COA/2B' }), 201);
    expect(other._id).not.toBe(first._id);
    expect(await waiting()).toEqual([]);
    expect(await row()).toMatchObject({ stageProgress: { isDone: true }, challanNo: expect.stringContaining('DC/COA/2B'), dispatchStatus: 'completed', pendingQty: 0, pendingDispatchItems: [] });

    // The dispatch list says the order's own PO number on each line
    const list = await ok(as('admin').get('/dispatch?limit=100'));
    const mine = (Array.isArray(list) ? list : list.data ?? list.dispatches).find((d: { challanNo: string }) => d.challanNo === 'DC/COA/2B');
    expect(JSON.stringify(mine)).toContain('"orderPoNo":"PO-COA-2"');
    // Its SOB's product with it (the list read every SOB to find it), and many read together are as each read alone
    expect(mine.lines[0].sobProductName).toBe(mine.lines[0].productName);
    const both = [x.dispatch.id, second.id];
    expect(await inT((ctx) => app.get(DispatchService).getMany(ctx, both))).toEqual(await inT(async (ctx) => [await app.get(DispatchService).get(ctx, both[0]), await app.get(DispatchService).get(ctx, both[1])]));
  });

  test('shipping labels: made for a challan from the Dispatch list, or on their own and matched when it is certain', async () => {
    const x = await dispatched('DC/COA/3A', 'PO-COA-3');
    const second = await inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo: 'DC/COA/3B', lines: [{ orderId: x.orderId, dispatchQty: 2000 }], dispatchNow: true }));
    const line = legacyId(second.lines[0].id);
    const coa = async (id: string) => { const d = await ok(as('reader').get(`/certificate-of-analysis/details?dispatchId=${legacyId(id)}&sobNo=${x.sobNo}`)); return [d.quantity, d.packing, d.totalShipper]; };
    const typed = { companyName: 'Acme Pharma Ltd', shippingAddress: '17 B Example Estate', billingAddress: 'Plot 12', productName: 'Demo 40 carton', contact: '' };

    // What the form opens with; its right
    const filled = await ok(as('admin').get(`/shipping-label/from-dispatch?line=${line}`));
    expect(filled).toMatchObject({ companyName: 'Acme Pharma Ltd', productName: 'Demo 40 carton', quantity: 2000, challanNo: 'DC/COA/3B', dispatchLineId: line, product: legacyId(t.product), labelIds: [] });
    expect((await as('reader').get(`/shipping-label/from-dispatch?line=${line}`)).status).toBe(403);

    // Two challans, one label of its own of neither's pieces: not told
    const odd = await ok(as('admin').post('/shipping-label', { ...typed, quantity: '700', nos: 70, bundle: 10, totalBoxes: 1 }), 201);
    expect(await coa(second.id)).toEqual(['2000 PCS', '-', '-']);
    // One of exactly the first challan's pieces: its, and not the second's
    await ok(as('admin').post('/shipping-label', { ...typed, quantity: '3000', nos: 100, bundle: 10, totalBoxes: 3 }), 201);
    expect(await coa(x.dispatch.id)).toEqual(['3000 PCS', '3 full Shipper(s) (1000 pcs each)', '3']);
    expect(await coa(second.id)).toEqual(['2000 PCS', '-', '-']);

    // Made for the second challan, in two; its product stays the challan's; never more pieces than went
    const label = (quantity: number) => as('admin').post('/shipping-label', { ...typed, productName: 'Something else', dispatchLineId: line, quantity: String(quantity), nos: 50, bundle: 10, totalBoxes: Math.ceil(quantity / 500) });
    const first = await ok(label(1500), 201);
    expect(first).toMatchObject({ productName: 'Demo 40 carton', dispatchLineId: line });
    expect((await ok(as('admin').get(`/shipping-label/from-dispatch?line=${line}`))).quantity).toBe(500);
    const more = await label(1000);
    expect([more.status, more.body.message]).toEqual([400, 'Only 500 pieces of challan DC/COA/3B are without a label']);
    await ok(label(500), 201);
    expect(await coa(second.id)).toEqual(['2000 PCS', '4 full Shipper(s) (500 pcs each)', '4']);
    expect((await label(500)).body.message).toBe('Shipping labels are made already for all of challan DC/COA/3B');
    expect((await as('admin').put(`/shipping-label/${first._id}`, { quantity: '2000' })).body.message).toBe('Only 1500 pieces of challan DC/COA/3B are without a label');
    // The first challan's stays its own
    expect((await coa(x.dispatch.id))[2]).toBe('3');
    // The second challan cancelled: its certificate and labels go with it, the first challan's certificate stays
    const certify = (dispatchId: string) => inT((ctx) => app.get(CertificateOfAnalysisService).save(ctx, { sobId: second.lines[0].sobId as string, dispatchId, coaDate: '2026-12-26', coaData: {} }, () => undefined));
    const [kept, goes] = [await certify(x.dispatch.id), await certify(second.id)];
    await inT((ctx) => app.get(DispatchService).cancel(ctx, second.id, 'the truck did not come'));
    const after = await inT((ctx) => app.get(CertificateOfAnalysisService).get(ctx, goes.id));
    expect([after.status, after.cancelReason]).toEqual(['cancelled', `${second.number} cancelled: the truck did not come`]);
    expect((await inT((ctx) => app.get(CertificateOfAnalysisService).get(ctx, kept.id))).status).toBe('completed');
    expect((await owner.query('select status, count(*)::int as n from shipping_labels where dispatch_id = $1 group by status', [second.id])).rows).toEqual([{ status: 2, n: 2 }]);
    expect(odd._id).toBeTruthy();
    await owner.query('update shipping_labels set status = 2 where dispatch_line_id is null');
  });

  test('made from an SOB with a completed Job Sheet, before it goes', async () => {
    const options = await ok(as('reader').get('/certificate-of-analysis/sob-options'));
    expect(options.length).toBeGreaterThan(0);
    const o = options[0];
    expect(o).toMatchObject({ clientName: 'Acme Pharma Ltd', productName: 'Demo 40 carton', poNo: expect.stringMatching(/^PO-COA-[123]$/), qty: 5200 });
    const details = await ok(as('reader').get(`/certificate-of-analysis/details?sobNo=${o.sobNo}`));
    expect(details).toMatchObject({ invoiceNo: '-', dispatchId: null, quantity: '-', productName: 'Demo 40 carton' });
  });
});
