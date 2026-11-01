/**
 * S5a: a PO closed short by hand (SAP "delivery completed", the current app's Close short) and a draft PO deleted (SAP
 * deletion flag), over the platform's own routes (purchaseOrder_update): only a partly received PO is closed short,
 * never more than is still due less what open GRNs receive, with a reason; the closed quantity is no longer on order
 * (the MR may buy it again). A deleted draft is kept, cancelled "Deleted while a draft", flagged with its change document.
 * The supplier's link copied by the buyer: a new link for a PO sent and not finished.
 */
import { inflateSync } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); };
/** The text drawn on a PDF's pages (pdf-lib: hex strings in deflated content streams), as mailer.test.ts reads it */
const pdfText = (pdf: Buffer): string => {
  const out: string[] = [];
  const raw = pdf.toString('latin1');
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    let body: string;
    try { body = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { body = m[1]; }
    for (const t of body.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out.push(Buffer.from(t[1], 'hex').toString('latin1'));
  }
  return out.join('\n');
};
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

describe('PO revisions (point in time)', () => {
  test('revise a sent PO with a reason, change it, send it: the supplier gets revision 1, version 0 stays as sent; a revision discarded goes back', async () => {
    const { po } = await s.sentPo('local');
    const pos = app.get(PoService);
    const paper = po.lines[0];
    const call = (path: string, body: object = {}) => http().post(`/admin/purchase-orders/${po.id}/${path}`).set(as('nita')).send(body);
    expect((await call('revise', { reason: 'x' })).body.message).toBe('Give the reason for the revision (at least 5 characters)');
    const opened = await call('revise', { reason: 'mill asks fewer sheets' });
    expect(opened.body.data).toMatchObject({ status: 'sent', revision: 1, revisionOpen: true });
    expect((await call('revise', { reason: 'again please' })).body.message).toMatch(/has revision 1 being prepared/);
    await s.inT((ctx) => pos.update(ctx, po.id, { lines: [{ lineId: paper.id, quantity: 2500 }] }), 'nita');
    await s.inT(async (ctx) => pos.send(ctx, po.id, 'manual', await s.who('nita')), 'nita');
    const after = await s.inT((ctx) => pos.get(ctx, po.id));
    expect(after).toMatchObject({ status: 'sent', revision: 1, revisionOpen: false, number: po.number ?? after.number });
    const versions = (await http().get(`/admin/purchase-orders/${po.id}/versions`).set(as('nita'))).body.data;
    expect(versions.map((v: { revision: number; lines: { quantity: number }[] }) => [v.revision, v.lines[0].quantity])).toEqual([[0, 3000], [1, 2500]]);
    // S5c: the PDF of the version first sent, as it was (3,000 Sheets), and of the current one (2,500); a version never sent 404
    const pdf = (q: string) => http().get(`/admin/purchase-orders/${po.id}/pdf${q}`).set(as('nita')).buffer(true).parse(binary);
    const v0 = await pdf('?revision=0');
    const v1 = await pdf('');
    expect([v0.status, v1.status]).toEqual([200, 200]);
    expect(v0.headers['content-disposition']).toContain(`${po.number}.pdf`);
    expect(v1.headers['content-disposition']).toContain(`${po.number}-R1.pdf`);
    const [t0, t1] = [pdfText(v0.body as Buffer), pdfText(v1.body as Buffer)];
    expect(t0).toMatch(/3,000/);
    expect(t0).not.toMatch(/2,500/);
    expect(t1).toMatch(/2,500/);
    expect((await http().get(`/admin/purchase-orders/${po.id}/pdf?revision=4`).set(as('nita'))).body.message).toBe(`${po.number} has no version 4`);
    // The current screens' download (compat ?version=)
    const old0 = await http().get(`/compat/admin/inventory/purchase-order/${legacyId(po.id)}/pdf?version=0`).set(as('nita')).buffer(true).parse(binary);
    expect(pdfText(old0.body as Buffer)).toMatch(/3,000/);
    expect(old0.headers['content-disposition']).toContain(`${po.number}.pdf`);
    // Another revision, discarded: back to revision 1 as sent
    await call('revise', { reason: 'rate check again' });
    await s.inT((ctx) => pos.update(ctx, po.id, { lines: [{ lineId: paper.id, quantity: 2000 }] }), 'nita');
    const back = await call('discard-revision');
    expect(back.body.data).toMatchObject({ revision: 1, revisionOpen: false });
    expect(back.body.data.lines[0].quantity).toBe(2500);
    // A draft is edited, not revised
    const draft = await s.sentPo('mumbai', { send: false });
    expect((await http().post(`/admin/purchase-orders/${draft.po.id}/revise`).set(as('nita')).send({ reason: 'not yet sent' })).body.message).toMatch(/edit the draft instead/);
  });
});

describe('PO amend', () => {
  test('a cancelled PO amended into a new draft linked from it, within the RFQ plan; a draft or a deleted one is not amended', async () => {
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const { po, mr } = await s.sentPo('local');
    const pos = app.get(PoService);
    const amend = (id: string) => http().post(`/admin/purchase-orders/${id}/amend`).set(as('nita'));
    expect((await amend(po.id)).body.message).toMatch(/only a cancelled PO is amended/);
    await s.inT((ctx) => pos.cancel(ctx, po.id, 'supplier asked to re-issue'), 'nita');
    const made = await amend(po.id);
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ status: 'draft', source: 'rfq', supplierId: po.supplierId, termsLocked: true });
    expect(made.body.data.lines.map((l: { quantity: number; rate: number }) => [l.quantity, l.rate])).toEqual(po.lines.map((l) => [l.quantity, l.rate]));
    const links = (await owner.query('select relation from document_links where from_id = $1 and to_id = $2', [po.id, made.body.data.id])).rows;
    expect(links).toEqual([{ relation: 'amended_as' }]);
    // Amended once (the current app's assertAmendable); and its quantity is on order again on the MR
    expect((await amend(po.id)).body.message).toMatch(/was already amended as/);
    expect((await s.inT((ctx) => app.get(MrService).figures(ctx, mr.id))).find((f) => f.figures.onOrder > 0)?.figures.toRfq).toBe(0);
  });
});
