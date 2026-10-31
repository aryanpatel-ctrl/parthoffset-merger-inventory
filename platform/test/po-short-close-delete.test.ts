/**
 * S5a: a PO closed short by hand (SAP "delivery completed", the current app's Close short) and a draft PO deleted (SAP
 * deletion flag), over the platform's own routes (purchaseOrder_update): only a partly received PO is closed short,
 * never more than is still due less what open GRNs receive, with a reason; the closed quantity is no longer on order
 * (the MR may buy it again). A deleted draft is kept, cancelled "Deleted while a draft", flagged with its change document.
 * The supplier's link copied by the buyer: a new link for a PO sent and not finished.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { GrnService } from '../src/modules/inventory/grn.service';
import { MrService } from '../src/modules/inventory/mr.service';
import { PoService } from '../src/modules/inventory/po.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'http://localhost:3999' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const grns = () => app.get(GrnService);

describe('the supplier link copied by the buyer', () => {
  test('a new working link for a sent PO; refused for a draft', async () => {
    const draft = await s.sentPo('local', { send: false });
    const copy = (id: string) => http().post(`/admin/purchase-orders/${id}/supplier-link`).set(as('nita'));
    expect((await copy(draft.po.id)).body.message).toBe('Send the PO to the supplier first');
    const { po } = await s.sentPo('mumbai');
    const res = await copy(po.id);
    expect(res.status).toBe(200);
    expect(res.body.data.url).toMatch(/^http:\/\/localhost:3999\/public\/purchase-order\/acme\/[A-Za-z0-9_-]+$/);
    const path = new URL(res.body.data.url).pathname.replace('/public/purchase-order/', '/api/public/purchase-order/');
    expect((await http().get(path)).status).toBe(200);
  });
});

describe('PO short close and draft delete', () => {
  test('only a partly received PO is closed short, up to what is still due less open GRNs; the MR may buy it again', async () => {
    const { po, mr } = await s.sentPo('local');
    const paper = po.lines[0];
    const close = (body: object) => http().post(`/admin/purchase-orders/${po.id}/short-close`).set(as('nita')).send(body);
    expect((await close({ lines: [{ lineId: paper.id, quantity: 10 }], reason: 'x' })).body.message).toBe('Give the reason for closing short (at least 5 characters)');
    expect((await close({ lines: [{ lineId: paper.id, quantity: 10 }], reason: 'mill stopped' })).body.message).toMatch(/only a partially received PO can be closed short \(a PO that received nothing is cancelled instead\)/);
    // 1000 of 3000 received and passed
    const grn = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 1000 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 1000 }] }), 'qadir');
    // 500 more in a GRN not done: at most 1500 of the 2000 due can be closed
    const open = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 500 }] }, await s.who('sunil')), 'sunil');
    expect((await close({ lines: [{ lineId: paper.id, quantity: 1600 }], reason: 'mill stopped' })).body.message).toBe(`"${paper.itemName}": only 1500 Sheets can be closed short (2000 Sheets open, 500 Sheets in GRNs not done).`);
    const closed = await close({ lines: [{ lineId: paper.id, quantity: 1500 }], reason: 'mill stopped' });
    expect(closed.status).toBe(201);
    expect(closed.body.data.lines[0]).toMatchObject({ receivedStock: 1000, closedShortStock: 1500 });
    const figures = (await s.inT((ctx) => app.get(MrService).figures(ctx, mr.id)))[0].figures;
    // 3000 ordered − 1000 received − 1500 closed short: 500 still on order (the GRN not done)
    expect(figures.onOrder).toBe(500);
    await s.inT(async (ctx) => grns().cancel(ctx, open.id, 'not coming', await s.who('sunil')), 'sunil');
  });

  test('a draft deleted: kept, cancelled "Deleted while a draft", flagged; a sent PO is cancelled, not deleted', async () => {
    const { po } = await s.sentPo('local', { send: false });
    const sent = await s.sentPo('mumbai');
    const del = (id: string) => http().delete(`/admin/purchase-orders/${id}`).set(as('nita')).send({ reason: 'made twice' });
    expect((await del(sent.po.id)).body.message).toMatch(/only a draft PO is deleted \(cancel it instead\)/);
    const gone = await del(po.id);
    expect(gone.status).toBe(200);
    expect(gone.body.data).toMatchObject({ status: 'cancelled' });
    expect(gone.body.data.deletedAt).not.toBeNull();
    const changes = (await owner.query('select action, reason from change_log where doc_id = $1 order by seq', [po.id])).rows;
    expect(changes.slice(-2).map((c: { action: string; reason: string }) => [c.action, c.reason])).toEqual([['cancel', 'Deleted while a draft'], ['delete', 'made twice']]);
    expect((await s.inT((ctx) => app.get(PoService).get(ctx, po.id))).status).toBe('cancelled');
  });
});
