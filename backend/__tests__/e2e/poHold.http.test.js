/**
 * PO on hold (e.g. the client's payment is pending): at any open step; while held it is not submitted, approved,
 * sent or received against, the supplier's link says it is on hold, and it is left out of the GRN list; the
 * supplier that has it is told (and reminded every few days); resume continues from the same step.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const request = require('supertest');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const outbox = require('../../core/utils/outbox');
const OutboxEvent = require('../../core/models/outboxEvent.model');
const reminders = require('../../modules/inventory/services/poHoldReminders');
const templates = require('../../modules/inventory/services/poEmail.templates');
const waTemplates = require('../../modules/inventory/services/whatsappTemplates');

require('../../modules/inventory/services/outboxHandlers');
const { PurchaseOrder } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let supplier; let bin;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Hold Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

const draftPo = (quantity = 10, rate = 10) => A.ok.post('/inventory/purchase-order', {
  supplier: idOf(supplier), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Hold glue', quantity, unit: 'Kg', rate }],
});
const hold = (po, reason = 'client payment pending') => A.post(`/inventory/purchase-order/${po._id}/hold`, { reason });
const resume = (po) => A.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' });
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${po._id}`);

test('draft: a held PO is not submitted or sent; resume continues; no approval step; Send to supplier from a draft', async () => {
  const po = await draftPo();
  expect((await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'x' })).status).toBe(400); // reason needed
  expect((await hold(po)).status).toBe(200);
  expect((await hold(po)).body.message).toMatch(/already on hold/);
  expect(await getPo(po)).toMatchObject({ poStatus: 'draft', hold: { active: true, reason: 'client payment pending' } });
  const submit = await A.post(`/inventory/purchase-order/${po._id}/submit`);
  expect(submit.status).toBe(400);
  expect(submit.body.message).toMatch(/is on hold \(client payment pending\)\. Resume it before you submit it/);
  expect((await resume(po)).status).toBe(200);
  expect((await resume(po)).body.message).toMatch(/is not on hold/);
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  expect((await getPo(po)).poStatus).toBe('approved');

  // No PO approval (user decision 2026-10-23): above the old limit it is approved at once
  const big = await draftPo(10000, 10);
  await A.ok.post(`/inventory/purchase-order/${big._id}/submit`);
  expect((await getPo(big)).poStatus).toBe('approved');

  // "Send to supplier" on a draft: refused while held (no number used); resumed, it gets its number and is sent
  const direct = await draftPo();
  expect((await hold(direct)).status).toBe(200);
  const held = await A.post(`/inventory/purchase-order/${direct._id}/send-to-vendor`, { sendVia: 'manual' });
  expect(held.status).toBe(400);
  expect(held.body.message).toMatch(/on hold/);
  expect((await getPo(direct)).poNumber).toBeUndefined();
  await A.ok.post(`/inventory/purchase-order/${direct._id}/resume`, {});
  await A.ok.post(`/inventory/purchase-order/${direct._id}/send-to-vendor`, { sendVia: 'manual' });
  const approved = await getPo(direct);
  expect(approved.poStatus).toBe('sent_to_vendor');
  expect(approved.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  expect(approved.holdHistory.map((h) => h.action)).toEqual(['held', 'resumed']);
});

test('sent PO: held = no GRN, no gate entry, not in the GRN list, the supplier page says on hold; told and reminded; resume opens it again', async () => {
  const po = await draftPo();
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const link = await A.ok.get(`/inventory/purchase-order/${po._id}/supplier-link`);
  const token = String(link.url).split('/').pop();

  await hold(po);
  const held = await getPo(po);
  expect(held).toMatchObject({ poStatus: 'sent_to_vendor', hold: { active: true } });
  // The supplier is to be told (outbox), only because it has the order
  const events = await OutboxEvent.find({ type: 'po.holdNotice' }).lean();
  expect(events.filter((e) => String(e.payload?.poId) === idOf(po)).map((e) => e.payload.kind)).toEqual(['held']);
  await outbox.processPending();

  const grn = await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'H1' }] });
  expect(grn.status).toBe(400);
  expect(grn.body.message).toMatch(/on hold \(client payment pending\); goods cannot be received/);
  const gate = await A.post('/inventory/gate-entries', { purchaseOrder: po._id, supplier: idOf(supplier), vehicleNumber: 'GJ01AB1234', items: [{ itemName: 'Hold glue', challanQty: 5, unit: 'Kg' }] });
  expect(gate.status).toBe(400);
  expect(gate.body.message).toMatch(/on hold/);
  const forGrn = await A.ok.get('/inventory/purchase-order/dropdown-for-grn');
  expect((Array.isArray(forGrn) ? forGrn : forGrn.data || []).some((p) => idOf(p) === idOf(po))).toBe(false);
  // Sending again is refused while held
  expect((await A.post(`/inventory/purchase-order/${po._id}/resend-email`)).body.message).toMatch(/on hold/);

  // The supplier's page: on hold (the reason is not shown)
  const page = (await request(server).get(`/vendor-po/api/${token}`)).body.data;
  expect(page).toMatchObject({ state: 'on_hold' });
  expect(page.stateMessage).toMatch(/on hold/);
  expect(JSON.stringify(page)).not.toMatch(/client payment/);

  // Reminders: none before the interval, one once it has passed, not twice
  expect((await reminders.runDue(new Date())).due).toBe(0);
  const later = new Date(Date.now() + (reminders.DEFAULT_DAYS + 0.5) * 864e5);
  expect((await reminders.runDue(later)).due).toBe(1);
  expect((await PurchaseOrder.findById(po._id).lean()).hold).toMatchObject({ reminders: 1 });
  expect((await reminders.runDue(later)).due).toBe(0);

  // Resume: receiving works again; the supplier is told to go ahead
  await resume(po);
  const evs = await OutboxEvent.find({ type: 'po.holdNotice' }).lean();
  expect(evs.filter((e) => String(e.payload?.poId) === idOf(po)).map((e) => e.payload.kind)).toEqual(['held', 'resumed']);
  await outbox.processPending();
  const ok = await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'H1' }] });
  expect(ok.status).toBe(201);
  // Nothing to hold once it is cancelled
  const other = await draftPo();
  await A.ok.post(`/inventory/purchase-order/${other._id}/cancel`, { reason: 'not needed any more' });
  expect((await hold(other)).body.message).toMatch(/nothing left to hold/);
  await expectConsistent('po hold');
});

test('supplier messages say on hold / still on hold / resumed, never the internal reason', () => {
  const po = { poNumber: 'PO-2026-0099' };
  const held = templates.poHoldNotice({ po, supplierName: 'Shree', kind: 'held' });
  expect(held.subject).toMatch(/^On hold: Purchase Order PO-2026-0099/);
  expect(held.text).toMatch(/is on hold for now\. Please do not dispatch/);
  const reminder = templates.poHoldNotice({ po, supplierName: 'Shree', kind: 'reminder', since: '2026-10-20T10:00:00Z' });
  expect(reminder.text).toMatch(/still on hold/);
  expect(reminder.text).toMatch(/On hold since: 20 Oct 2026/);
  const resumed = templates.poHoldNotice({ po, supplierName: 'Shree', kind: 'resumed' });
  expect(resumed.text).toMatch(/no longer on hold\. Please go ahead/);
  expect(waTemplates.poHoldNotice({ po, supplierName: 'Shree', kind: 'held' })).toMatchObject({ template: 'po_on_hold' });
  expect(waTemplates.poHoldNotice({ po, supplierName: 'Shree', kind: 'reminder', since: new Date() }).template).toBe('po_hold_reminder');
  expect(waTemplates.poHoldNotice({ po, supplierName: 'Shree', kind: 'resumed' }).template).toBe('po_resumed');
  // The three new WhatsApp templates are submitted to Meta with the others
  expect(waTemplates.definitions().map((d) => d.name)).toEqual(expect.arrayContaining(['po_on_hold', 'po_hold_reminder', 'po_resumed']));
});
