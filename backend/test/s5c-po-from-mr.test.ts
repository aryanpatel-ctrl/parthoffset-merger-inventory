/**
 * S5c, Create PO from the RFQ list (owner decision 2026-10-25, create-po-preview): POST /admin/purchase-orders/from-mr
 * /preview shows the draft PO as it would be made now (supplier proposed and why, lines, rates) and saves nothing;
 * POST /from-mr with the preview's fingerprint makes it, refused 409 when the draft would now be different. And the
 * compat routes the RFQ list's Create PO calls (/compat/admin/inventory/purchase-order/from-mr[/preview]).
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DbService } from '../src/db/db.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let pooja: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'pooja role', $2) returning id`,
    [s.t.tenantId, ['purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send', 'materialRequisition_read']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'pooja', 'pooja', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  pooja = (await http().post('/admin/auth/login').send({ userName: 'pooja', password: 'pw' })).body.accessToken;
});

const post = (url: string, body: object, token = pooja) => http().post(url).set({ Authorization: `Bearer ${token}` }).send(body);
const counts = async () => (await owner.query(`select (select count(*)::int from purchase_orders) as pos, (select count(*)::int from change_log) as changes, (select count(*)::int from documents) as docs`)).rows[0];

describe('Create PO from the RFQ list (platform)', () => {
  test('the preview: the supplier set up for the type (by name, none ordered yet), the line left to buy, nothing saved', async () => {
    const mr = await s.approvedMr();
    const before = await counts();
    const res = await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id, itemType: 'paper' });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Draft PO for Gujarat Board House (set up for paper in the supplier master), not saved yet');
    const { po, fingerprint } = res.body.data;
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(po).toMatchObject({ status: 'draft', supplierId: s.t.local, source: 'supplier_master', paymentTerms: 'net_30', termsLocked: false });
    expect(po.lines).toHaveLength(1);
    // No earlier purchase and no master rate: 0; GST from the item master (12%). Paper never bought before: by the Kg, as the
    // RFQ screen asks it (owner 2026-11-26), the MR's 3,000 sheets kept
    expect(po.lines[0]).toMatchObject({ itemId: s.t.paper, mrLineId: mr.lines[0].id, quantity: 480.773, uom: 'Kg', quantityStock: 3000, rate: 0, gstPercent: 12, rateLocked: false });
    expect(await counts()).toEqual(before);
    // The same draft twice: the same fingerprint
    expect((await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id, itemType: 'paper' })).body.data.fingerprint).toBe(fingerprint);
  });

  test('Confirm: refused without the preview and when the draft changed (409); made once; a second confirm finds nothing left to buy', async () => {
    const mr = await s.approvedMr();
    const { fingerprint } = (await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id })).body.data;
    expect((await post('/admin/purchase-orders/from-mr', { mrId: mr.id })).body.message).toMatch(/^Open the draft for MR-.+ first \(Create PO shows it unsaved\), then confirm it\.$/);
    // The supplier's terms change after the preview: the draft is different now
    await owner.query(`update suppliers set payment_terms = 'net_45' where id = $1`, [s.t.local]);
    const changed = await post('/admin/purchase-orders/from-mr', { mrId: mr.id, expected: fingerprint });
    expect(changed.status).toBe(409);
    expect(changed.body.message).toMatch(/has changed since you opened it/);
    expect((await counts()).pos).toBe(0);
    const again = (await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id })).body.data;
    expect(again.po.paymentTerms).toBe('net_45');
    const made = await post('/admin/purchase-orders/from-mr', { mrId: mr.id, expected: again.fingerprint });
    expect(made.status).toBe(201);
    expect(made.body.data.po).toMatchObject({ status: 'draft', number: null, source: 'supplier_master', remarks: expect.stringContaining('(Create PO on the RFQ list). Supplier: set up for paper, ink in the supplier master.') });
    expect(made.body.data.po.lines.map((l: { quantity: number; uom: string }) => [l.quantity, l.uom])).toEqual([[480.773, 'Kg'], [5, 'Kg']]);
    const second = await post('/admin/purchase-orders/from-mr', { mrId: mr.id, expected: again.fingerprint });
    expect(second.status).toBe(422);
    expect(second.body.message).toMatch(/has nothing left to buy: it is in stock, in an RFQ or already ordered\.$/);
    expect((await counts()).pos).toBe(1);
  });

  test('the last purchase decides the supplier and the rates; a newer rate after the preview is a changed draft', async () => {
    await s.sentPo('local');
    const mr = await s.approvedMr();
    const first = (await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id })).body;
    expect(first.message).toMatch(/^Draft PO for Gujarat Board House \(last bought from them \(PO-.+\)\), not saved yet$/);
    expect(first.data.po.source).toBe('last_purchase');
    expect(first.data.po.lines.map((l: { rate: number; gstPercent: number }) => [l.rate, l.gstPercent])).toEqual([[9.2, 12], [800, 18]]);
    // Another PO bought the paper dearer since: the draft would differ
    await owner.query(`update po_lines set rate = 9.5 where item_id = $1`, [s.t.paper]);
    expect((await post('/admin/purchase-orders/from-mr', { mrId: mr.id, expected: first.data.fingerprint })).status).toBe(409);
  });

  test('refusals: an MR not approved; no supplier for the type; the right at the MR\'s plant', async () => {
    const mr = await s.approvedMr();
    await owner.query(`update suppliers set item_types = '{}'`);
    expect((await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id, itemType: 'ink' })).body.message)
      .toBe('No supplier found for ink: no rate contract, no earlier purchase and no supplier set up for it in the supplier master. Add the item type to a supplier, or use Create RFQ.');
    expect((await post('/admin/purchase-orders/from-mr/preview', { mrId: mr.id, itemType: 'paper' }, s.t.users.ravi.token)).status).toBe(403);
  });
});

describe('Create PO from the RFQ list (compat, the current screens)', () => {
  const C = '/compat/admin/inventory/purchase-order';
  test('preview in the current shape (unsaved, no number), Confirm 201 with the PO; 409 kept for a changed draft', async () => {
    const mr = await s.approvedMr();
    const mrId = legacyId(mr.id);
    const pre = await post(`${C}/from-mr/preview`, { materialRequisition: mrId, itemType: 'paper' });
    expect(pre.status).toBe(200);
    expect(pre.body).toMatchObject({ status: true, message: 'Draft PO for Gujarat Board House (set up for paper in the supplier master), not saved yet' });
    expect(pre.body.data).toMatchObject({ supplierName: 'Gujarat Board House', supplierReason: 'set up for paper in the supplier master', fingerprint: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(pre.body.data.po).toMatchObject({ poStatus: 'draft', expectedDeliveryDate: expect.any(String), supplier: { supplierName: 'Gujarat Board House' }, source: { kind: 'supplier_master' } });
    expect(pre.body.data.po.items).toHaveLength(1);
    expect(pre.body.data.po.items[0]).toMatchObject({ quantity: 480.773, unit: 'Kg' });
    expect((await counts()).pos).toBe(0);
    expect((await post(`${C}/from-mr`, { materialRequisition: mrId, itemType: 'paper' })).status).toBe(400);
    expect((await post(`${C}/from-mr`, { materialRequisition: mrId, itemType: 'paper', expected: '0000000000000000' })).status).toBe(409);
    const made = await post(`${C}/from-mr`, { materialRequisition: mrId, itemType: 'paper', expected: pre.body.data.fingerprint });
    expect(made.status).toBe(201);
    expect(made.body.message).toBe('Draft PO created for Gujarat Board House (set up for paper in the supplier master). It gets its PO number when submitted.');
    expect(made.body.data).toMatchObject({ _id: expect.stringMatching(/^[0-9a-f]{24}$/), poStatus: 'draft' });
    expect(made.body.data.expectedDeliveryDate).toBe(inDays(7));
    expect((await post(`${C}/from-mr`, { materialRequisition: mrId, itemType: 'paper', expected: pre.body.data.fingerprint })).status).toBe(400);
  });
});
