/**
 * Overdue PO follow-up (user decision 2026-10-24): a PO with the supplier whose due date has passed (a line's next
 * schedule date, else the PO's delivery date; India date) with goods still due is overdue. The PO list's Overdue
 * button lists exactly those (and counts them); the PO says how many days late; "Remind supplier" reminds the way
 * the PO reached the supplier (email here; handed over by hand: a note in the history). Not on hold, not when done.
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const mockSend = jest.fn(async () => ({ messageId: 'test-message' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

beforeAll(db.connect);
afterAll(db.disconnect);

const { PurchaseOrder } = fx.models;
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let supplier; let bin;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Overdue buyer', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Late Supplier', email: 'orders@latesupplier.com', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

// A sent PO; its delivery date then moved into the past (as time passing would)
const sentPo = async (name, { via = 'email', dueInDays = -3, qty = 10 } = {}) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), modeOfTransport: 'road', items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Nos', rate: 10 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: via });
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { expectedDeliveryDate: new Date(Date.now() + dueInDays * 864e5) } });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const overdueList = async () => {
  const r = await A.ok.get('/inventory/purchase-order', { overdue: 'true', limit: 100 });
  return (Array.isArray(r) ? r : r.data || r.rows || []).map((p) => p.poNumber);
};

test('overdue: listed and counted, days late on the PO; not before the due date, not on hold, not once received', async () => {
  const late = await sentPo('Late board', { dueInDays: -3 });
  const notYet = await sentPo('On time board', { dueInDays: 2 });
  expect(late.overdue).toMatchObject({ daysLate: 3 });
  expect(notYet.overdue).toBeNull();
  expect(await overdueList()).toEqual(expect.arrayContaining([late.poNumber]));
  expect(await overdueList()).not.toContain(notYet.poNumber);
  const stats = await A.ok.get('/inventory/purchase-order/stats');
  expect(stats.views.overdue).toBeGreaterThanOrEqual(1);

  // On hold: not overdue (we asked the supplier to wait); resumed: overdue again
  await A.ok.post(`/inventory/purchase-order/${late._id}/hold`, { reason: 'client payment pending' });
  expect(await overdueList()).not.toContain(late.poNumber);
  expect((await A.post(`/inventory/purchase-order/${late._id}/remind-delivery`, {})).status).toBe(400);
  await A.ok.post(`/inventory/purchase-order/${late._id}/resume`, { note: 'paid' });
  expect(await overdueList()).toContain(late.poNumber);

  // Part received: still overdue for the rest; all received: not overdue any more
  const receive = async (qty, batch) => {
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: late._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: String(bin._id), batchNumber: batch }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
  };
  await receive(4, 'OD1');
  expect((await A.ok.get(`/inventory/purchase-order/${late._id}`)).overdue).toMatchObject({ daysLate: 3 });
  await receive(6, 'OD2');
  expect((await A.ok.get(`/inventory/purchase-order/${late._id}`)).overdue).toBeNull();
  expect(await overdueList()).not.toContain(late.poNumber);
  await expectConsistent('overdue');
});

test('a line delivery schedule: due on the first part not in yet', async () => {
  const po = await sentPo('Scheduled board', { dueInDays: 10, qty: 10 });
  // 4 due 2 days ago, 6 due in 8 days: overdue by 2 days though the PO date is later
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { 'items.0.deliverySchedule': [{ date: new Date(Date.now() - 2 * 864e5), quantity: 4 }, { date: new Date(Date.now() + 8 * 864e5), quantity: 6 }] } });
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).overdue).toMatchObject({ daysLate: 2 });
  expect(await overdueList()).toContain(po.poNumber);
});

test('Remind supplier: emailed to the supplier (with the PO CC), logged; a PO handed over by hand gets a note', async () => {
  const po = await sentPo('Remind board', { dueInDays: -5 });
  mockSend.mockClear();
  const res = await A.post(`/inventory/purchase-order/${po._id}/remind-delivery`, { note: 'Please send by Friday' });
  expect(res.status).toBe(200);
  expect(res.body.message).toBe('Supplier reminded');
  expect(mockSend).toHaveBeenCalledTimes(1);
  const mail = mockSend.mock.calls[0][0];
  expect(mail.to).toBe('orders@latesupplier.com');
  expect(mail.subject).toBe(`Delivery reminder: Purchase Order ${po.poNumber} from ${mail.subject.split(' from ')[1]}`);
  expect(mail.text).toMatch(/5 days ago/);
  expect(mail.text).toMatch(/Remind board: 10 Pcs/);
  expect(mail.text).toMatch(/Please send by Friday/);
  const log = (await PurchaseOrder.findById(po._id).lean()).communicationLog.filter((e) => e.type.startsWith('delivery_reminder'));
  expect(log.map((e) => e.type)).toEqual(['delivery_reminder_sent']);

  const byHand = await sentPo('Hand board', { via: 'manual', dueInDays: -1 });
  mockSend.mockClear();
  const noted = await A.post(`/inventory/purchase-order/${byHand._id}/remind-delivery`, {});
  expect(noted.status).toBe(200);
  expect(noted.body.message).toMatch(/^Noted in the PO history/);
  expect(mockSend).not.toHaveBeenCalled();
  expect((await PurchaseOrder.findById(byHand._id).lean()).communicationLog.map((e) => e.type)).toContain('delivery_reminder_noted');
});
