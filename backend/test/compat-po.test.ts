/**
 * The current PO screens on the platform (src/compat/inventory/po): /compat/admin/inventory/purchase-order, the PO's
 * activity, supplier terms (not on the platform: empty reads, refused writes) and the attachments of MRs, RFQs and
 * POs, over HTTP, with POs made through the platform's own chain (MR → RFQ → quote → quotation review → draft PO).
 * Ids in and out are 24-hex legacy ids; answers in the current app's shapes, words and codes.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { PoService } from '../src/modules/purchasing/po.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const DIR = mkdtempSync(path.join(tmpdir(), 'compat-po-files-'));
const HEX = /^[0-9a-f]{24}$/;
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: DIR, MAIL_TRANSPORT: 'memory', PUBLIC_APP_URL: 'https://erp.example.test' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const P = '/compat/admin/inventory/purchase-order';
const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const get = (url: string, who = 'nita') => http().get(url).set(as(who));
const post = (url: string, body: object = {}, who = 'nita') => http().post(url).set(as(who)).send(body);
const put = (url: string, body: object, who = 'nita') => http().put(url).set(as(who)).send(body);
const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); };
const draftPo = async () => { const { po, mr } = await s.sentPo('local', { send: false }); return { id: legacyId(po.id) as string, po, mr }; };

describe('PO document', () => {
  test('a draft from the quotation review in the current shape: no number, its lines, totals, the supplier, MR, RFQ and review populated', async () => {
    const { id, po } = await draftPo();
    const res = await get(`${P}/${id}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    // A draft has no number: left out, as the current app (undefined, not null)
    expect(d.poNumber).toBeUndefined();
    expect(d).toMatchObject({ _id: id, poStatus: 'draft', revision: 0, revisions: [], hold: { active: false }, modeOfTransport: 'road', expectedDeliveryDate: inDays(7), sentToVendorAt: null });
    expect(d.supplier).toMatchObject({ _id: legacyId(s.t.local), supplierName: 'Gujarat Board House' });
    expect(d.supplierSnapshot).toMatchObject({ name: 'Gujarat Board House', state: 'Gujarat' });
    expect(d.linkedRfq.rfqNumber).toMatch(/^RFQ-/);
    expect(d.quotationReview._id).toMatch(HEX);
    expect(d.materialRequisition.requisitionNo).toMatch(/^MR-/);
    expect(d.items).toHaveLength(2);
    expect(d.items[0]).toMatchObject({ itemType: 'paper', quantity: 3000, unit: 'Sheets', rate: 9.2, gstPercent: 12, receivedQty: 0, pendingQty: 0 + 3000, conversionFactor: 1, stockUom: 'Sheets' });
    expect(d.items[0]._id).toMatch(HEX);
    expect(d.items[0].item).toBe(legacyId(s.t.paper));
    // 3000 × 9.20 + 5 × 800 = 31,600 before the quote's 5% discount; the platform's totals as stored
    expect(d.subtotal).toBe(31600);
    expect(d).toMatchObject({ taxableAmount: po.taxableAmount, cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: 0, totalAmount: po.totalAmount, freightCharges: 500 });
    expect(d.discountAmount).toBe(Math.round((31600 - po.taxableAmount) * 100) / 100);
    expect(d.totalGstAmount).toBe(Math.round((po.cgstAmount + po.sgstAmount) * 100) / 100);
    expect(JSON.stringify(d)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect((await get(`${P}/0123456789abcdef01234567`)).body).toMatchObject({ status: false, message: 'Purchase Order not found' });
  });

  test('the list (PO_VIEWS filters), its stats and the POs open for receipt', async () => {
    const { id } = await draftPo();
    const draftView = JSON.stringify({ $and: [{ poStatus: { $in: ['draft', 'pending_approval', 'approved'] }, 'hold.active': { $ne: true } }] });
    const list = await get(`${P}?page=1&limit=10&filter=${encodeURIComponent(draftView)}`);
    expect(list.status).toBe(200);
    expect(list.body.data.pagination.total).toBe(1);
    expect(list.body.data.data[0]).toMatchObject({ _id: id, poNumber: null, poStatus: 'draft', supplierName: 'Gujarat Board House', hold: { active: false } });
    expect(list.body.data.data[0].items).toHaveLength(2);
    const sentView = JSON.stringify({ $and: [{ poStatus: { $in: ['sent_to_vendor', 'acknowledged', 'supplier_rejected'] } }] });
    expect((await get(`${P}?filter=${encodeURIComponent(sentView)}`)).body.data.pagination.total).toBe(0);
    expect((await get(`${P}/stats`)).body.data).toMatchObject({ total: 1, draft: 1, sent: 0, views: { draft: 1, sent: 0, onHold: 0, overdue: 0 } });
    expect((await get(`${P}/dropdown-for-grn`)).body.data).toEqual([]);
    await post(`${P}/${id}/send-to-vendor`, { sendVia: 'manual' });
    const open = (await get(`${P}/dropdown-for-grn`)).body.data;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ _id: id, poNumber: expect.stringMatching(/^PO-\d{4}-\d{4}$/), supplier: { supplierName: 'Gujarat Board House' } });
    expect(open[0].items[0]).toMatchObject({ quantity: 3000, receivedQty: 0 });
    expect((await get(`${P}/stats`)).body.data.views).toMatchObject({ draft: 0, sent: 1 });
  });

  test('PUT edits the draft: a past date and a missing mode of transport refused in the current words; { modeOfTransport } alone; a lowered line', async () => {
    const { id } = await draftPo();
    const past = await put(`${P}/${id}`, { expectedDeliveryDate: inDays(-1) });
    expect(past.status).toBe(400);
    expect(past.body.message).toBe('Expected delivery date cannot be in the past');
    expect((await put(`${P}/${id}`, { modeOfTransport: '' })).status).toBe(200);
    const send = await post(`${P}/${id}/send-to-vendor`, { sendVia: 'manual' });
    expect(send.status).toBe(400);
    expect(send.body.message).toBe('Fill in first: Mode of transport.');
    expect((await put(`${P}/${id}`, { modeOfTransport: 'road' })).body.data.modeOfTransport).toBe('road');
    const d = (await get(`${P}/${id}`)).body.data;
    const items = d.items.map((l: { _id: string; quantity: number; rate: number }, i: number) => ({ ...l, quantity: i === 0 ? 2500 : l.quantity }));
    const lowered = await put(`${P}/${id}`, { ...d, items });
    expect(lowered.status).toBe(200);
    expect(lowered.body.data.items[0].quantity).toBe(2500);
    const dearer = await put(`${P}/${id}`, { items: lowered.body.data.items.map((l: { rate: number }, i: number) => ({ ...l, rate: i === 0 ? 1 : l.rate })) });
    expect(dearer.status).toBe(400);
    expect(dearer.body.message).toMatch(/the rate comes from the quote \(locked\)/);
    // A line taken off the draft (Delete row), as the current app; its award is open on the review again (2026-10-23)
    const cut = await put(`${P}/${id}`, { items: [lowered.body.data.items[0]] });
    expect([cut.status, cut.body.data.items.length]).toEqual([200, 1]);
    expect((await put(`${P}/${id}`, { modeOfTransport: 'rail' }, 'kavya')).body).toMatchObject({ status: false, message: 'You do not have permission for this action' });
  });

  test('send, hold / resume (the current messages), activity, PDF, delivery reminder, cancel', async () => {
    const { id, po } = await draftPo();
    const sent = await post(`${P}/${id}/send-to-vendor`, { sendVia: 'manual' });
    expect(sent.status).toBe(200);
    expect(sent.body.message).toBe('Purchase order marked as sent. Share it with the supplier.');
    expect(sent.body.data).toMatchObject({ poStatus: 'sent_to_vendor', sentVia: 'manual', sending: false });
    const poNo = sent.body.data.poNumber as string;
    const noReason = await post(`${P}/${id}/hold`, { reason: '' });
    expect(noReason.status).toBe(400);
    const held = await post(`${P}/${id}/hold`, { reason: 'Client payment pending' });
    expect(held.body.message).toBe(`${poNo} is on hold; the supplier is told not to dispatch it`);
    expect(held.body.data.hold).toMatchObject({ active: true, reason: 'Client payment pending', by: { name: 'nita' } });
    expect((await post(`${P}/${id}/hold`, { reason: 'Client payment pending' })).body).toMatchObject({ status: false, message: `${poNo} is already on hold.` });
    const resumed = await post(`${P}/${id}/resume`, {});
    expect(resumed.body.message).toBe(`${poNo} is resumed; the supplier is told to go ahead`);
    expect((await post(`${P}/${id}/resume`, {})).body).toMatchObject({ status: false, message: `${poNo} is not on hold.` });

    const activity = (await get(`/compat/admin/inventory/activity/po/${id}`)).body.data;
    expect(activity).toMatchObject({ docType: 'po', docId: id });
    const texts = activity.entries.map((e: { actor: { name: string } | null; text: string }) => `${e.actor?.name}: ${e.text}`);
    expect(texts).toEqual(expect.arrayContaining(['nita: put this on hold', 'nita: resumed this (off hold)', 'nita: sent this to Gujarat Board House', expect.stringMatching(/^kavya: created this from RFQ-/)]));
    expect(activity.entries[0].actor.id).toMatch(HEX);

    const pdf = await get(`${P}/${id}/pdf`).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(`${poNo}.pdf`);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect((await get(`${P}/${id}/pdf?version=2`)).body).toMatchObject({ status: false, message: `${poNo} has no version 2` });

    expect((await post(`${P}/${id}/remind-delivery`, {})).status).toBe(400);
    // Each line is due on its own date (report 2026-12-01 item 18): the PO's date moved with its lines'
    await owner.query(`update purchase_orders set delivery_date = $1 where id = $2`, [inDays(-2), po.id]);
    await owner.query(`update po_lines set delivery_date = $1 where po_id = $2`, [inDays(-2), po.id]);
    expect((await get(`${P}/${id}`)).body.data.overdue).toEqual({ dueDate: inDays(-2), daysLate: 2 });
    const reminded = await post(`${P}/${id}/remind-delivery`, { note: 'please send by Friday' });
    expect(reminded.status).toBe(200);
    expect(reminded.body.message).toBe('Noted in the PO history: remind the supplier by phone (this PO was not sent by email or WhatsApp)');

    const cancelled = await post(`${P}/${id}/cancel`, { reason: 'Client cancelled the job' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.message).toBe('Purchase order cancelled');
    expect(cancelled.body.data).toMatchObject({ poStatus: 'cancelled', cancellationReason: 'Client cancelled the job', cancelledBy: { name: 'nita' } });
    const after = (await get(`/compat/admin/inventory/activity/po/${id}`)).body.data.entries;
    expect(after[0]).toMatchObject({ text: 'Cancelled', comment: 'Client cancelled the job' });
  });

  test('what the platform has no such thing for (and an empty direct PO): 400 with what to do instead; supplier terms read empty', async () => {
    const { id } = await draftPo();
    // nita (buyer) holds no purchaseOrder_create: the PO-making routes are closed to her before anything else
    expect((await post(P, { supplier: legacyId(s.t.local), items: [] })).status).toBe(403);
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const direct = await post(P, { supplier: legacyId(s.t.local), items: [] });
    expect([direct.status, direct.body.message]).toEqual([400, 'At least one item is required']);
    // Submit needs no approval on the platform: the draft answers as it stands
    const submitted = await post(`${P}/${id}/submit`);
    expect([submitted.status, submitted.body.data.poStatus]).toEqual([200, 'draft']);
    for (const action of ['revise', 'discard-revision', 'reopen', 'short-close']) {
      expect((await post(`${P}/${id}/${action}`, { reason: 'a reason long enough' })).status).toBe(400);
    }
    // Approving a PO (an Approval Rule stopped it, owner 2026-11-17) needs Approve POs: Nita has it not
    expect((await post(`${P}/${id}/approve`)).status).toBe(403);
    expect((await post(`${P}/${id}/amend`)).status).toBe(400);
    // A draft is deleted (kept with its deletion flag): gone from the screens
    expect((await http().delete(`${P}/${id}?reason=made twice`).set(as('nita'))).body.message).toBe('Purchase order deleted successfully');
    expect((await get(`${P}/${id}`)).status).toBe(404);
    expect((await post(`${P}/from-old-quote`, {})).body.message).toBe('Choose the re-order MR and the quotation');
    expect((await get('/compat/admin/inventory/supplier-terms/contracts?contractStatus=active')).body.data).toEqual([]);
    expect((await get('/compat/admin/inventory/supplier-terms/items')).body.data).toEqual([]);
    expect((await get(`/compat/admin/inventory/supplier-terms/rating?suppliers=${legacyId(s.t.local)}`)).body.data).toEqual({});
    expect((await post('/compat/admin/inventory/supplier-terms/contracts', {})).status).toBe(400);
  });

  test('a direct PO (POST /): typed lines without an MR (the item master gets the typed item, its name as typed); against an MR by mrItemIndex, refused beyond the RFQ plan in the current words; prefill', async () => {
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const free = await post(P, {
      supplier: legacyId(s.t.local), expectedDeliveryDate: inDays(5), modeOfTransport: 'road',
      items: [{ itemType: 'other', itemName: 'Binding glue', quantity: 25, unit: 'Kg', rate: 120, gstPercent: 18 }],
    });
    expect(free.status).toBe(201);
    expect(free.body.message).toBe('Purchase order created successfully');
    expect(free.body.data).toMatchObject({ poStatus: 'draft', source: { kind: 'manual' }, modeOfTransport: 'road' });
    expect(free.body.data.items[0]).toMatchObject({ itemName: 'Binding glue', quantity: 25, unit: 'Kg', rate: 120 });
    expect(free.body.data._id).toMatch(HEX);

    const mr = await s.approvedMr();
    const over = await post(P, { supplier: legacyId(s.t.local), materialRequisition: legacyId(mr.id), expectedDeliveryDate: inDays(5), items: [{ itemType: 'ink', itemName: mr.lines[1].itemName, quantity: 6, unit: 'Kg', rate: 400, mrItemIndex: 1 }] });
    expect([over.status, over.body.message]).toEqual([400, `${mr.lines[1].itemName}: ${mr.number} still needs only 5 Kg to be bought; this PO orders 6 Kg.`]);
    const prefill = await get(`${P}/prefill/${legacyId(mr.id)}?itemType=ink`);
    expect(prefill.body.data.lines.map((l: { mrItemIndex: number; quantity: number; unit: string }) => [l.mrItemIndex, l.quantity, l.unit])).toEqual([[1, 5, 'Kg']]);
    const ok = await post(P, { supplier: legacyId(s.t.local), materialRequisition: legacyId(mr.id), expectedDeliveryDate: inDays(5), items: prefill.body.data.lines.map((l: object) => ({ ...l, rate: 400 })) });
    expect(ok.status).toBe(201);
    expect(ok.body.data.items[0]).toMatchObject({ mrItemId: legacyId(mr.lines[1].id), quantity: 5 });
  });

  test('from-old-quote { materialRequisition, quoteId }: a draft PO from the earlier quote (the platform\'s from-earlier-quote)', async () => {
    const { mr, rfq } = await s.sentRfq();
    const [paper, ink] = rfq.lines;
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }] });
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: 9.2, gstPercent: 12 }, { rfqLineId: ink.id, rate: 800, gstPercent: 18 }] });
    const reviews = app.get(QuotationReviewService);
    const review = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), review.id, paper.id, [{ supplierId: s.t.mumbai }]), 'kavya');
    const { poIds } = await s.inT(async (ctx) => reviews.sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
    await s.inT((ctx) => app.get(PoService).cancel(ctx, poIds[0], 'supplier cannot deliver in time'));
    const local = (await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).quotes.find((q) => q.supplierId === s.t.local && q.status === 'current') as { id: string };
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const made = await post(`${P}/from-old-quote`, { materialRequisition: legacyId(mr.id), quoteId: legacyId(local.id) });
    expect(made.status).toBe(201);
    expect(made.body.message).toBe('Draft PO created from the earlier quotation. It gets its PO number when submitted.');
    expect(made.body.data).toMatchObject({ poStatus: 'draft', linkedRfq: null, supplier: { supplierName: 'Gujarat Board House' }, source: { kind: 'old_quote' } });
    expect(made.body.data.items.map((l: { itemType: string; rate: number }) => [l.itemType, l.rate])).toEqual([['paper', 9.2], ['ink', 800]]);
    expect(made.body.data.sourceQuote.vendorRFQ.rfqNumber).toMatch(/^RFQ-/);
  });
});

describe('attachments (MR, RFQ, PO)', () => {
  test('attach, list, download and remove a PO file with the document\'s rights; unknown types and ids refused', async () => {
    const { id } = await draftPo();
    const A = `/compat/admin/inventory/attachments/po/${id}`;
    expect((await get(A)).body.data).toEqual([]);
    const up = await http().post(A).set(as('nita')).attach('file', Buffer.from('%PDF-1.4 spec'), { filename: 'Spec.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(200);
    expect(up.body.message).toBe('Spec.pdf attached');
    expect(up.body.data[0]).toMatchObject({ fileName: 'Spec.pdf', size: 13, uploadedBy: { name: 'nita' } });
    const fileId = up.body.data[0]._id as string;
    expect(fileId).toMatch(HEX);
    const dl = await get(`${A}/${fileId}/download`).buffer(true).parse(binary);
    expect((dl.body as Buffer).toString()).toBe('%PDF-1.4 spec');
    // kavya reads POs but may not change their files
    expect((await http().delete(`${A}/${fileId}`).set(as('kavya'))).status).toBe(403);
    expect((await http().delete(`${A}/${fileId}`).set(as('nita'))).body).toMatchObject({ status: true, message: 'File removed', data: [] });
    expect((await get(`/compat/admin/inventory/attachments/grn/${id}`)).body).toMatchObject({ status: false, message: 'Unknown document type' });
    expect((await get(`/compat/admin/inventory/attachments/mr/${id}`)).status).toBe(404);
  });
});
