/**
 * The compatibility layer's RFQ area (src/compat/inventory/rfq) over HTTP under /compat/admin: the current screens'
 * Vendor RFQ list (its "Waiting to buy" rows), making and sending an RFQ, quotes, suppliers added / withdrawn and their
 * links, Send for Quotation Review, the quotation review (select one or split, undo with a reason, send for PO, send
 * back, cancel), the activity of both, the WhatsApp switch; in the current app's shapes, codes and words. The MRs are
 * made through the platform's own services (test/fixtures/purchasing.ts).
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DbService } from '../src/db/db.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, gstin, inDays, registerTestJob } from './fixtures/purchasing';
import { MrService } from '../src/modules/stock/mr.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
const L = (uuid: string) => legacyId(uuid) as string;
type Res = { status: number; body: { status: boolean; message: string; data: any } };

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => {
  const token = s.t.users[name]?.token ?? extra[name];
  const auth = { Authorization: `Bearer ${token}` };
  return {
    get: (path: string, query: object = {}) => http().get(`/compat/admin${path}`).query(query).set(auth) as unknown as Promise<Res>,
    post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set(auth).send(body) as unknown as Promise<Res>,
    put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set(auth).send(body) as unknown as Promise<Res>,
    patch: (path: string, body: object = {}) => http().patch(`/compat/admin${path}`).set(auth).send(body) as unknown as Promise<Res>,
  };
};
const extra: Record<string, string> = {};
/** A user of the acme tenant with these rights at Ahmedabad (a head buyer who may also review …) */
const userWith = async (name: string, perms: string[]) => {
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  extra[name] = (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken;
};

/** An approved MR (paper 3000 Sheets, ink 5 Kg) and an RFQ for its paper line through the compat layer, sent to both suppliers */
const sentRfq = async ({ quote = true } = {}) => {
  const mr = await s.approvedMr();
  const paperName = mr.lines[0].itemName;
  const made = await as('nita').post('/inventory/rfq', {
    materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.mumbai) }, { supplier: L(s.t.local) }],
    items: [{ itemType: 'paper', itemName: paperName, quantity: 3000, unit: 'Sheets', mrItemIndex: 0 }],
  });
  expect(made.status, made.body.message).toBe(201);
  const rfqId = made.body.data._id as string;
  expect((await as('nita').post(`/inventory/rfq/${rfqId}/send`, { sendVia: 'manual' })).status).toBe(200);
  const quotes: Record<string, string> = {};
  if (quote) {
    for (const [supplier, rate] of [[s.t.local, 9.2], [s.t.mumbai, 9]] as const) {
      const q = await as('nita').post(`/inventory/rfq/${rfqId}/quote`, { supplier: L(supplier), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: paperName, quotedQty: 3000, unit: 'Sheets', rate, gstPercent: 12 }] });
      expect(q.status, q.body.message).toBe(200);
      quotes[supplier] = q.body.data.quote._id;
    }
  }
  return { mr, paperName, rfqId, rfqNumber: made.body.data.rfqNumber as string, quotes };
};

describe('the RFQ list and making an RFQ', () => {
  test('"Waiting to buy": one row per MR and item type, then none once the RFQ asks it all; ready-for-rfq names the MR', async () => {
    const mr = await s.approvedMr();
    const waiting = async () => ((await as('nita').get('/inventory/rfq', { rfqStatus: 'waiting_for_rfq', limit: 200 })).body.data.data as any[]).filter((r) => String(r.materialRequisition?._id) === L(mr.id));
    const rows = await waiting();
    expect(rows.map((r) => [r.rowType, r.rfqStatus, r.itemType, r.itemTypeLabel, r.itemsToRfq, r.totalItems]).sort()).toEqual([
      ['mr_waiting', 'waiting_for_rfq', 'ink', 'Ink & chemicals', 1, 1], ['mr_waiting', 'waiting_for_rfq', 'paper', 'Paper', 1, 1],
    ]);
    expect(rows[0]).toMatchObject({ _id: expect.stringMatching(/^[0-9a-f]{24}:(ink|paper)$/), materialRequisition: { requisitionNo: expect.stringMatching(/^MR-/) } });
    const kpi = await as('nita').get('/inventory/rfq', { rfqStatus: 'waiting_for_rfq', limit: 1 });
    expect(kpi.body.data.pagination).toMatchObject({ total: 2, waiting: 2 });
    const ready = await as('nita').get('/inventory/rfq/ready-for-rfq', { limit: 200 });
    expect(ready.body.data.data.map((m: any) => [m._id, m.rfqPlanSummary.itemsToRfq])).toEqual([[L(mr.id), 2]]);
    await as('nita').post('/inventory/rfq', {
      materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.local) }],
      items: [{ itemType: 'ink', itemName: mr.lines[1].itemName, quantity: 5, unit: 'Kg', mrItemIndex: 1 }],
    });
    expect((await waiting()).map((r) => r.itemType)).toEqual(['paper']);
  });

  test('made from the MR\'s lines by index (Net 30 days unless chosen); asking more than is left, an item not on the MR or a wrong line: the current app\'s words', async () => {
    const mr = await s.approvedMr();
    const paper = mr.lines[0].itemName;
    const base = { materialRequisition: L(mr.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.mumbai) }] };
    const over = await as('nita').post('/inventory/rfq', { ...base, items: [{ itemType: 'paper', itemName: paper, quantity: 3500, unit: 'Sheets', mrItemIndex: 0 }] });
    expect([over.status, over.body.message]).toEqual([400, `${paper}: only 3000 Sheets still needs an RFQ (requested 3500).`]);
    const ream = await as('nita').post('/inventory/rfq', { ...base, items: [{ itemType: 'paper', itemName: paper, quantity: 7, unit: 'Ream', mrItemIndex: 0 }] });
    expect([ream.status, ream.body.message]).toEqual([400, `${paper}: only 3000 Sheets still needs an RFQ (requested 3500 Sheets = 7 Ream).`]);
    const stranger = await as('nita').post('/inventory/rfq', { ...base, items: [{ itemType: 'other', itemName: 'Screws', quantity: 5, unit: 'Kg' }] });
    expect(stranger.body.message).toBe(`"Screws" is not on Material Requisition ${mr.number}. An RFQ for an MR asks only for that MR's approved lines sent for RFQ; for another item, raise an advance purchase MR and send it for RFQ first.`);
    const wrong = await as('nita').post('/inventory/rfq', { ...base, items: [{ itemType: 'paper', itemName: paper, quantity: 5, unit: 'Sheets', mrItemIndex: 7 }] });
    expect(wrong.body.message).toBe(`"${paper}" is not the item on line 8 of Material Requisition ${mr.number} (or that line does not exist). Load the items from the MR again.`);

    const made = await as('nita').post('/inventory/rfq', { ...base, items: [{ itemType: 'paper', itemName: paper, quantity: 4, unit: 'Ream', mrItemIndex: 0 }] });
    expect(made.status).toBe(201);
    expect(made.body.message).toBe('Vendor RFQ created successfully');
    const rfq = made.body.data;
    expect(rfq).toMatchObject({ _id: expect.stringMatching(/^[0-9a-f]{24}$/), rfqNumber: expect.stringMatching(/^RFQ-\d{4}-\d{4}$/), rfqStatus: 'draft', paymentTerms: 'net_30', materialRequisition: { _id: L(mr.id), requisitionNo: mr.number } });
    expect(rfq.items[0]).toMatchObject({ itemName: paper, quantity: 4, unit: 'Ream', conversionFactor: 500, stockUom: 'Sheets', mrItemIndex: 0, mrItemId: L(mr.lines[0].id), itemType: 'paper', itemModel: 'Paper' });
    expect(rfq.suppliers.map((e: any) => [e._id, e.supplier.supplierName, e.responseStatus, e.addedAfterSend])).toEqual([[L(s.t.mumbai), 'Shree Paper Mart', 'pending', false]]);
    expect(JSON.stringify(rfq)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    // The rest of the paper (1000 Sheets) is still waiting
    const rows = ((await as('nita').get('/inventory/rfq', { limit: 50 })).body.data.data as any[]);
    expect(rows.filter((r) => r.rfqNumber).map((r) => [r.rfqNumber, r.rfqStatus, r.materialRequisition.requisitionNo, r.suppliers.length])).toEqual([[rfq.rfqNumber, 'draft', mr.number, 1]]);
    // A draft edited: the deadline and terms
    const edited = await as('nita').put(`/inventory/rfq/${rfq._id}`, { paymentTerms: 'net_45', validUntil: inDays(6) });
    expect([edited.status, edited.body.data.paymentTerms, edited.body.data.quoteDeadline]).toEqual([200, 'net_45', inDays(6)]);
    expect((await as('kavya').post('/inventory/rfq', { ...base, items: [] })).status).toBe(403);
  });
});

describe('S5c: one RFQ line for several MRs (the form\'s Combine with…)', () => {
  test('asked as one RFQ line per MR line, each with its own quantity; each MR counts its own in RFQ', async () => {
    const a = await s.approvedMr();
    const b = await s.approvedMr();
    const paper = a.lines[0].itemName;
    const made = await as('nita').post('/inventory/rfq', {
      materialRequisition: L(a.id), validUntil: inDays(5), suppliers: [{ supplier: L(s.t.local) }],
      items: [{ itemType: 'paper', itemName: paper, quantity: 5000, unit: 'Sheets', sources: [
        { materialRequisition: L(a.id), mrItemIndex: 0, quantity: 3000 }, { materialRequisition: L(b.id), mrItemIndex: 0, quantity: 2000 },
      ] }],
    });
    expect(made.status).toBe(201);
    expect(made.body.data.items.map((l: { quantity: number; mrItemId: string }) => [l.quantity, l.mrItemId])).toEqual([[3000, L(a.lines[0].id)], [2000, L(b.lines[0].id)]]);
    expect(made.body.data.materialRequisitions.map((m: { requisitionNo: string }) => m.requisitionNo).sort()).toEqual([a.number, b.number].sort());
    const inRfq = async (mrId: string) => (await s.inT((ctx) => app.get(MrService).figures(ctx, mrId)))[0].figures.inRfq;
    expect([await inRfq(a.id), await inRfq(b.id)]).toEqual([3000, 2000]);
    // S5c: a draft deleted is kept with its deletion flag (cancelled "Deleted while a draft"); the screens find it no more
    const rfqId = made.body.data._id;
    const del = await http().delete(`/compat/admin/inventory/rfq/${rfqId}`).set({ Authorization: `Bearer ${s.t.users.nita.token}` });
    expect(del.status).toBe(200);
    expect((await as('nita').get(`/inventory/rfq/${rfqId}`)).status).toBe(404);
    expect((await as('nita').get('/inventory/rfq', { view: 'all' })).body.data.data.some((r: { _id: string }) => r._id === rfqId)).toBe(false);
    const [row] = (await owner.query(`select d.status, r.deleted_at from rfqs r join documents d on d.id = r.id`)).rows;
    expect(row.status).toBe('cancelled');
    expect(row.deleted_at).not.toBeNull();
    expect([await inRfq(a.id), await inRfq(b.id)]).toEqual([0, 0]);
  });
});

describe('sending, suppliers and quotes', () => {
  test('sent, a supplier added later and one withdrawn; quotes recorded (over the asked quantity refused); the statuses follow the answers', async () => {
    const { rfqId, paperName, rfqNumber } = await sentRfq({ quote: false });
    let rfq = (await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data;
    expect(rfq.rfqStatus).toBe('sent');
    expect(rfq.suppliers.map((e: any) => e.sentAt)).toEqual([expect.any(String), expect.any(String)]);
    const third = await s.inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Vapi Paper Co', gstin: gstin('24AABCV1234B1Z'), city: 'Vapi', itemTypes: ['paper'] }));
    const added = await as('nita').post(`/inventory/rfq/${rfqId}/suppliers`, { supplierIds: [L(third.id)], sendVia: 'manual' });
    expect([added.status, added.body.message]).toEqual([200, 'Vapi Paper Co added to the RFQ.']);
    const withdrawn = await as('nita').post(`/inventory/rfq/${rfqId}/suppliers/${L(s.t.mumbai)}/withdraw`, { reason: 'sent to the wrong supplier' });
    expect([withdrawn.status, withdrawn.body.message]).toEqual([200, 'Shree Paper Mart was withdrawn from the RFQ.']);
    rfq = (await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data;
    expect(rfq.suppliers.map((e: any) => [e.supplier.supplierName, e.responseStatus, e.addedAfterSend, e.withdrawReason ?? null])).toEqual([
      ['Gujarat Board House', 'pending', false, null], ['Shree Paper Mart', 'withdrawn', false, 'sent to the wrong supplier'], ['Vapi Paper Co', 'pending', true, null],
    ]);

    const over = await as('nita').post(`/inventory/rfq/${rfqId}/quote`, { supplier: L(s.t.local), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: paperName, quotedQty: 3600, unit: 'Sheets', rate: 9 }] });
    expect([over.status, over.body.message]).toEqual([400, `${paperName}: ${rfqNumber} asks for 3000 Sheets; the quoted quantity cannot be more.`]);
    const q = await as('nita').post(`/inventory/rfq/${rfqId}/quote`, { supplier: L(s.t.local), validUntil: inDays(30), items: [{ rfqItemIndex: 0, itemName: paperName, quotedQty: 3000, unit: 'Sheets', rate: 9.5, gstPercent: 18 }] });
    expect(q.status).toBe(200);
    // 3000 × 9.50 = 28,500 + 18% GST (same state: CGST + SGST) 5,130
    expect(q.body.data.quote).toMatchObject({ quoteNumber: expect.stringMatching(/^QT-/), subtotal: 28500, totalGst: 5130, grandTotal: 33630, revision: 0, submittedVia: 'manual' });
    expect(q.body.data.quote.items[0]).toMatchObject({ rfqItemIndex: 0, quotedQty: 3000, unit: 'Sheets', rate: 9.5, gstPercent: 18 });
    expect(q.body.data.rfq.rfqStatus).toBe('partially_received');
    // The staff correction: a revision, the same quotation (its id and number kept)
    const fixed = await as('nita').put(`/inventory/rfq/quote/${q.body.data.quote._id}`, { items: [{ rfqItemIndex: 0, quotedQty: 3000, unit: 'Sheets', rate: 9, gstPercent: 18 }] });
    expect(fixed.body.data).toMatchObject({ _id: q.body.data.quote._id, quoteNumber: q.body.data.quote.quoteNumber, revision: 1, subtotal: 27000 });
    expect((await as('nita').get(`/inventory/rfq/quote/${q.body.data.quote._id}`)).body.data.grandTotal).toBe(31860);
    // A GST given is never replaced by the default 18: gstRate (the item master's name) is the same field; a figure that
    // is not a number, or two different figures, is refused
    const put = (item: Record<string, unknown>) => as('nita').put(`/inventory/rfq/quote/${q.body.data.quote._id}`, { items: [{ rfqItemIndex: 0, quotedQty: 3000, unit: 'Sheets', rate: 9, ...item }] });
    const notNumber = await put({ gstPercent: 'twelve' });
    expect([notNumber.status, notNumber.body.message]).toEqual([400, `${paperName}: the GST % is to be a number (given gstPercent "twelve")`]);
    const twice = await put({ gstPercent: 18, gstRate: 12 });
    expect([twice.status, twice.body.message]).toEqual([400, `${paperName}: two different GST % given (gstPercent 18, gstRate 12): give one`]);
    expect((await put({ gstRate: 12 })).status).toBe(200);
    const at12 = (await as('nita').get(`/inventory/rfq/quote/${q.body.data.quote._id}`)).body.data;
    expect([at12.items[0].gstPercent, at12.grandTotal]).toEqual([12, 30240]);
    expect((await put({ gstPercent: 18 })).status).toBe(200);
    // S5c: asking the supplier to extend it emails its quote link; email is off on this server: the current app's refusal
    const ask = await as('nita').post(`/inventory/rfq/${rfqId}/quotes/${q.body.data.quote._id}/request-extension`, { reason: 'we order next week' });
    expect([ask.status, ask.body.message]).toEqual([400, 'Could not email Gujarat Board House: Email is turned off on this server (MAIL_TRANSPORT=disabled). Confirm with the supplier another way and record the extension here.']);

    const activity = (await as('nita').get(`/inventory/activity/rfq/${rfqId}`)).body.data.entries.map((e: any) => `${e.actor?.name}: ${e.text}`);
    expect(activity).toEqual(expect.arrayContaining([
      'nita: sent this to 2 suppliers', 'nita: added Vapi Paper Co to the RFQ', 'nita: withdrew the RFQ from Shree Paper Mart', 'nita: recorded a quote from Gujarat Board House · ₹33,630.00',
      expect.stringMatching(/^nita: created this for MR-/),
    ]));
  });

  test('a supplier\'s quote link: shown while it works, replaced (the earlier one stops), resent; the email and WhatsApp switches', async () => {
    const { rfqId } = await sentRfq({ quote: false });
    const first = await as('nita').get(`/inventory/rfq/${rfqId}/suppliers/${L(s.t.local)}/link`);
    expect(first.status).toBe(200);
    expect(first.body.data.url).toMatch(/\/public\/supplier-quote\/acme\/\S+$/);
    const replaced = await as('nita').post(`/inventory/rfq/${rfqId}/suppliers/${L(s.t.local)}/regenerate-link`, { sendEmail: false });
    expect([replaced.status, replaced.body.message]).toEqual([200, 'A new quotation link was created. The previous link no longer works.']);
    expect(replaced.body.data.url).not.toBe(first.body.data.url);
    expect((await as('nita').get(`/inventory/rfq/${rfqId}/suppliers/${L(s.t.local)}/link`)).body.data.url).toBe(replaced.body.data.url);
    expect((await as('nita').get('/inventory/whatsapp/enabled')).body.data).toEqual({ enabled: false });
    expect((await as('kavya').get('/inventory/whatsapp/enabled')).status).toBe(200);
    const status = (await as('nita').get('/inventory/rfq/email-status')).body.data;
    expect(status).toMatchObject({ emailConfigured: false, canEmail: false, canWhatsApp: false });
    const wa = await as('nita').post(`/inventory/rfq/${rfqId}/suppliers/${L(s.t.local)}/whatsapp`);
    expect(wa.status).toBe(400);
    const ownSelect = await as('nita').post(`/inventory/rfq/${rfqId}/select-quote`, { quoteId: L(s.t.local) });
    expect([ownSelect.status, ownSelect.body.message]).toEqual([400, expect.stringMatching(/^On RFQ-\S+ the supplier is selected in Quotation Review: send it for review\.$/)]);
    // S5c: the review decides on open awards (the current app with Quotation Review on)
    for (const path of ['drop-award', 'reaward']) expect((await as('nita').post(`/inventory/rfq/${rfqId}/${path}`, { reason: 'try it' })).body.message).toMatch(/^On RFQ-\S+ the supplier is selected in Quotation Review: send it for review/);
    // Reminders: email and WhatsApp are off on the test server (the platform's refusal, as the current app's 400)
    const remind = await as('nita').post(`/inventory/rfq/${rfqId}/remind`, {});
    expect([remind.status, remind.body.message]).toEqual([400, 'Email is turned off on this server (MAIL_TRANSPORT=disabled)']);
    // The deadline moved (a date and time: the platform keeps its day); the KPI cards
    const moved = await as('nita').patch(`/inventory/rfq/${rfqId}/deadline`, { validUntil: `${inDays(9)}T12:00:00.000Z`, reason: 'supplier asked', notifySuppliers: false });
    expect([moved.status, moved.body.message, moved.body.data.quoteDeadline]).toEqual([200, 'Deadline updated.', inDays(9)]);
    expect((await as('nita').get('/inventory/rfq/stats')).body.data).toMatchObject({ total: 1, awaitingQuotes: 1, draft: 0, sentForReview: 0 });
    // Cancelled with its reason (Delete on the list is a cancel too); the activity says so
    const cancelled = await as('nita').post(`/inventory/rfq/${rfqId}/cancel`, { reason: 'requirement dropped' });
    expect([cancelled.status, cancelled.body.data.rfqStatus, cancelled.body.data.cancelReason, cancelled.body.data.cancelledBy.name]).toEqual([200, 'cancelled', 'requirement dropped', 'nita']);
    const entries = (await as('nita').get(`/inventory/activity/rfq/${rfqId}`)).body.data.entries;
    expect(entries[0]).toMatchObject({ text: 'Cancelled', comment: 'requirement dropped', actor: { name: 'nita' } });
    expect((await as('nita').get('/inventory/rfq', { rfqStatus: 'cancelled' })).body.data.data.map((r: any) => r.rfqStatus)).toEqual(['cancelled']);
  });
});

describe('quotation review', () => {
  test('sent for review → the reviewer selects, undoes (reason), splits, sends for PO: two draft POs; the RFQ, the CS, their lists and histories as the current app', async () => {
    const { rfqId, rfqNumber, quotes } = await sentRfq();
    const sent = await as('nita').post(`/inventory/rfq/${rfqId}/send-for-review`, { remarks: 'Mumbai is cheaper, the local one faster' });
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatch(/^Sent for Quotation Review CS-\d{4}-\d{4}: the reviewer selects the supplier$/);
    const csId = sent.body.data._id;
    let rfq = (await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data;
    expect(rfq.quotationReview).toMatchObject({ _id: csId, status: 'pending_review', csNumber: sent.body.data.csNumber });
    expect(rfq.rfqStatus).toBe('all_received');
    const own = await as('nita').post(`/inventory/rfq/${rfqId}/select-quote`, { quoteId: quotes[s.t.local] });
    expect(own.body.message).toBe(`On ${rfqNumber} the supplier is selected in Quotation Review: send it for review (${sent.body.data.csNumber}).`);
    // Locked while in review: the quote can't change
    const locked = await as('nita').put(`/inventory/rfq/quote/${quotes[s.t.local]}`, { items: [{ rfqItemIndex: 0, quotedQty: 3000, unit: 'Sheets', rate: 8, gstPercent: 12 }] });
    expect(locked.status).toBe(400);
    expect(locked.body.message).toMatch(/review/i);

    const page = (await as('kavya').get(`/inventory/quotation-review/${csId}`)).body.data;
    expect(page.cs).toMatchObject({ csNumber: sent.body.data.csNumber, status: 'pending_review', version: 1, vendorRFQ: { _id: rfqId, rfqNumber }, remarks: 'Mumbai is cheaper, the local one faster' });
    expect(page.cs.snapshot.suppliers.map((x: any) => [x.supplierName, x.grandTotal, x.lowest])).toEqual([['Shree Paper Mart', 30240, true], ['Gujarat Board House', 30912, false]]);
    expect(page.cs.snapshot.lines[0]).toMatchObject({ rfqItemIndex: 0, unit: 'Sheets', quantity: 3000 });
    expect(page.cs.snapshot.lines[0].quotes.map((c: any) => [c.quoteId, c.rate, c.expired])).toEqual([[quotes[s.t.mumbai], 9, false], [quotes[s.t.local], 9.2, false]]);
    expect(page).toMatchObject({ canSelect: true, reasonCannotSelect: null, actions: { select: true, sendForPo: false } });
    expect(page.quotes.map((q: any) => q._id).sort()).toEqual([quotes[s.t.local], quotes[s.t.mumbai]].sort());
    expect((await as('nita').post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[s.t.local] })).status).toBe(403);

    const chosen = await as('kavya').post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[s.t.local], selectionReason: 'local mill, two days' });
    expect([chosen.status, chosen.body.message]).toEqual([200, 'Gujarat Board House selected: send for PO next']);
    expect(chosen.body.data.cs.status).toBe('selected');
    rfq = (await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data;
    expect(rfq.awards.map((a: any) => [a.supplier._id, a.quantity, a.quote._id])).toEqual([[L(s.t.local), 3000, quotes[s.t.local]]]);
    expect([rfq.rfqStatus, rfq.selectedSupplier._id, rfq.selectionReason, rfq.quotationReview.status]).toEqual(['closed', L(s.t.local), 'local mill, two days', 'selected']);

    const undone = await as('kavya').post(`/inventory/quotation-review/${csId}/undo-selection`, { reason: 'split it between both instead' });
    expect(undone.body.data.cs.status).toBe('pending_review');
    expect((await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data.awards).toEqual([]);
    const split = await as('kavya').post(`/inventory/quotation-review/${csId}/select`, {
      awards: [{ rfqItemIndex: 0, quoteId: quotes[s.t.mumbai], quantity: 1000 }, { rfqItemIndex: 0, quoteId: quotes[s.t.local], quantity: 2000 }], selectionReason: 'Mumbai can supply only 1000',
    });
    expect(split.body.message).toBe('Award split over 2 suppliers: send for PO next');
    expect((await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data.awards.map((a: any) => a.quantity).sort()).toEqual([1000, 2000]);
    expect((await as('kavya').get('/inventory/quotation-review/counts')).body.data).toMatchObject({ selected: 1, pending_review: 0 });

    const po = await as('kavya').post(`/inventory/quotation-review/${csId}/send-for-po`);
    expect([po.status, po.body.message]).toEqual([200, 'Sent for PO: 2 draft purchase orders wait in Purchase Orders for the buyer']);
    expect(po.body.data.purchaseOrders.map((p: any) => [p.poNumber, p.poStatus, p.supplier.supplierName]).sort()).toEqual([[null, 'draft', 'Gujarat Board House'], [null, 'draft', 'Shree Paper Mart']]);
    expect(po.body.data.cs.status).toBe('sent_for_po');
    rfq = (await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data;
    expect([rfq.rfqStatus, rfq.purchaseOrders.length, rfq.quotationReview.status]).toEqual(['po_generated', 2, 'sent_for_po']);
    const again = await as('kavya').post(`/inventory/quotation-review/${csId}/send-for-po`);
    expect(again.status).toBe(400);
    const late = await as('kavya').post(`/inventory/quotation-review/${csId}/undo-selection`, { reason: 'try to undo after Send for PO' });
    expect([late.status, late.body.message]).toEqual([400, `${sent.body.data.csNumber} is sent for PO: only a selected supplier can be undone.`]);
    const cancel = await as('nita').post(`/inventory/rfq/${rfqId}/cancel`, { reason: 'try to cancel with a PO' });
    expect([cancel.status, cancel.body.message]).toEqual([400, `${rfqNumber} already has a purchase order. Cancel the purchase order instead.`]);

    const { cs } = (await as('kavya').get(`/inventory/quotation-review/${csId}`)).body.data;
    expect(cs.history.map((h: any) => [h.type, h.by?.name])).toEqual([['sent_for_review', 'nita'], ['selected', 'kavya'], ['selection_undone', 'kavya'], ['selected', 'kavya'], ['sent_for_po', 'kavya']]);
    expect(cs.history[2].comment).toBe('Was: Gujarat Board House. split it between both instead');
    expect(cs.history[3].comment).toBe('Mumbai can supply only 1000');
    const list = (await as('kavya').get('/inventory/quotation-review', { status: 'sent_for_po' })).body.data;
    expect(list.data.map((r: any) => [r.csNumber, r.status, r.vendorRFQ.rfqNumber, r.sentBy.name, r.lowestTotal, r.suppliersCount])).toEqual([[cs.csNumber, 'sent_for_po', rfqNumber, 'nita', 30240, 2]]);
    const inReview = (await as('nita').get('/inventory/rfq', { rfqStatus: 'sent_for_review' })).body.data.data;
    expect(inReview.map((r: any) => [r.rfqNumber, r.rfqStatus, r.quotationReview?.status])).toEqual([[rfqNumber, 'po_generated', 'sent_for_po']]);

    const csActivity = (await as('kavya').get(`/inventory/activity/quotationReview/${csId}`)).body.data.entries.map((e: any) => `${e.actor?.name}: ${e.text}`);
    expect(csActivity).toEqual(['kavya: sent it for PO', 'kavya: split the award: Shree Paper Mart, Gujarat Board House', 'kavya: undid the supplier selection', 'kavya: selected Gujarat Board House', `nita: sent ${rfqNumber} for review (version 1)`]);
    const rfqActivity = (await as('nita').get(`/inventory/activity/rfq/${rfqId}`)).body.data.entries.map((e: any) => `${e.actor?.name}: ${e.text}`);
    expect(rfqActivity).toEqual(expect.arrayContaining([`nita: sent this for Quotation Review ${cs.csNumber}`, `kavya: ${cs.csNumber}: undid the supplier selection`, `kavya: ${cs.csNumber}: sent for PO`]));
  });

  test('sent back (remark) → the buyer revises a quote → sent again as version 2; cancelled → the RFQ is the buyer\'s again; the sender may not review it without the own right', async () => {
    const { rfqId, quotes } = await sentRfq();
    const csId = (await as('nita').post(`/inventory/rfq/${rfqId}/send-for-review`)).body.data._id;
    const short = await as('kavya').post(`/inventory/quotation-review/${csId}/send-back`, { remark: 'no' });
    expect([short.status, short.body.message]).toEqual([400, 'Say why it is sent back (at least 5 characters).']);
    const back = await as('kavya').post(`/inventory/quotation-review/${csId}/send-back`, { remark: 'Ask Mumbai for a better rate' });
    expect([back.status, back.body.data.cs.status, back.body.data.cs.returnRemark]).toEqual([200, 'returned', 'Ask Mumbai for a better rate']);
    expect((await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data.quotationReview.status).toBe('returned');
    const revised = await as('nita').put(`/inventory/rfq/quote/${quotes[s.t.mumbai]}`, { items: [{ rfqItemIndex: 0, quotedQty: 3000, unit: 'Sheets', rate: 8.5, gstPercent: 12 }] });
    expect([revised.status, revised.body.data.revision]).toEqual([200, 1]);
    const v2 = await as('nita').post(`/inventory/rfq/${rfqId}/send-for-review`, {});
    expect(v2.body.message).toMatch(/\(version 2\): the reviewer selects the supplier$/);
    const { cs } = (await as('kavya').get(`/inventory/quotation-review/${csId}`)).body.data;
    expect(cs).toMatchObject({ _id: csId, status: 'pending_review', version: 2 });
    expect(cs.history.map((h: any) => h.type)).toEqual(['sent_for_review', 'sent_back', 'sent_for_review']);
    expect(cs.history[1]).toMatchObject({ comment: 'Ask Mumbai for a better rate', by: { name: 'kavya' } });
    expect(cs.snapshot.lines[0].quotes.find((c: any) => c.quoteId === quotes[s.t.mumbai]).rate).toBe(8.5);
    expect(cs.previousSnapshots[0].lines[0].quotes.find((c: any) => c.quoteId === quotes[s.t.mumbai]).rate).toBe(9);

    const cancelled = await as('kavya').post(`/inventory/quotation-review/${csId}/cancel`, { reason: 'requirement dropped for now' });
    expect([cancelled.body.data.cs.status, cancelled.body.data.cs.cancelReason]).toEqual(['cancelled', 'requirement dropped for now']);
    expect((await as('nita').get(`/inventory/rfq/${rfqId}`)).body.data.quotationReview).toBeNull();
    const fresh = await as('nita').post(`/inventory/rfq/${rfqId}/send-for-review`, {});
    expect(fresh.body.data._id).not.toBe(csId);

    // A head buyer who also reviews: not on the review he sent himself (no own right)
    await userWith('hemant', ['rfq_read', 'rfq_send', 'rfq_quote', 'quotationReview_read', 'quotationReview_approve']);
    await as('kavya').post(`/inventory/quotation-review/${fresh.body.data._id}/cancel`, { reason: 'the head buyer sends it' });
    const his = (await as('hemant').post(`/inventory/rfq/${rfqId}/send-for-review`, {})).body.data;
    const self = await as('hemant').post(`/inventory/quotation-review/${his._id}/select`, { quoteId: quotes[s.t.local], selectionReason: 'my own pick' });
    expect([self.status, self.body.message]).toEqual([403, `You sent ${his.csNumber} for review: only a role with 'Review own quotation' may select the supplier on it. Ask a reviewer, or log in as one.`]);
    expect((await as('hemant').get(`/inventory/quotation-review/${his._id}`)).body.data).toMatchObject({ canSelect: false, reasonCannotSelect: `You sent ${his.csNumber} for review: only a role with 'Review own quotation' may select the supplier on it.` });
  });
});
