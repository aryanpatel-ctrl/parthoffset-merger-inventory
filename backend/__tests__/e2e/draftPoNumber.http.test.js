/**
 * A draft PO has no number (user decision 2026-10-23): "Send for PO" on the RFQ, Create PO from an MR and the PO form
 * make drafts without one; the PO number is given when the draft is submitted, so a deleted draft never uses a
 * number (the series has no gaps). A PO sent back to draft keeps its number; a draft cancelled before it had a
 * number cannot be amended.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const PO_NO = /^PO-\d{4}-\d{4}$/;
let A; let B; let supplier;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Draft Number Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] });
});

const draftPo = (name = 'Kraft paper') => A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(7), items: [{ itemType: 'other', itemName: name, quantity: 5, unit: 'Kg', rate: 10 }] });
const getPo = (id) => A.ok.get(`/inventory/purchase-order/${id}`);
const seq = (poNumber) => Number(poNumber.split('-').pop());

test('drafts have no number; submit gives the next one; a deleted draft leaves no gap; back to draft keeps it', async () => {
  const first = await draftPo('Draft one');
  const second = await draftPo('Draft two');
  const third = await draftPo('Draft three');
  // Several drafts without a number side by side (the unique index skips them)
  expect([first.poNumber, second.poNumber, third.poNumber]).toEqual([undefined, undefined, undefined]);
  const list = await A.ok.get('/inventory/purchase-order', { limit: 50 });
  expect((list.data || list).filter((p) => !p.poNumber).length).toBeGreaterThanOrEqual(3);

  // The second draft is deleted: it never used a number
  await A.ok.delete(`/inventory/purchase-order/${second._id}`);
  await A.ok.post(`/inventory/purchase-order/${first._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${third._id}/submit`);
  const [n1, n3] = [(await getPo(first._id)).poNumber, (await getPo(third._id)).poNumber];
  expect(n1).toMatch(PO_NO);
  expect(n3).toMatch(PO_NO);
  expect(seq(n3)).toBe(seq(n1) + 1);

  // An approved PO changed before sending goes back to draft and keeps its number; submitted again, it is unchanged
  const edited = await A.ok.put(`/inventory/purchase-order/${first._id}`, { remarks: 'call before dispatch' });
  expect(edited).toMatchObject({ poStatus: 'draft', poNumber: n1 });
  await A.ok.post(`/inventory/purchase-order/${first._id}/submit`);
  expect((await getPo(first._id)).poNumber).toBe(n1);
  await expectConsistent('draft numbers');
});

test('a submit that is refused uses no number', async () => {
  const late = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(7), items: [{ itemType: 'other', itemName: 'Refused', quantity: 5, unit: 'Kg', rate: 10 }] });
  const ok = await draftPo('After refused');
  // Made impossible to submit: the rate is cleared (₹0 total)
  await A.ok.put(`/inventory/purchase-order/${late._id}`, { items: [{ itemType: 'other', itemName: 'Refused', quantity: 5, unit: 'Kg', rate: 0 }] });
  const before = (await A.ok.get('/inventory/purchase-order', { limit: 100 }));
  const highest = Math.max(...(before.data || before).filter((p) => p.poNumber).map((p) => seq(p.poNumber)));
  const refused = await A.post(`/inventory/purchase-order/${late._id}/submit`);
  expect(refused.status).toBe(400);
  expect((await getPo(late._id)).poNumber).toBeUndefined();
  await A.ok.post(`/inventory/purchase-order/${ok._id}/submit`);
  expect(seq((await getPo(ok._id)).poNumber)).toBe(highest + 1);
});

test('RFQ "Send for PO" makes a draft without a number; a draft cancelled before submit cannot be amended', async () => {
  const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Brown tape', quantity: 20, unit: 'Nos' }] });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Brown tape', quantity: 20, unit: 'Nos', mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const { quote } = await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(supplier), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Brown tape', quotedQty: 20, unit: 'Nos', rate: 4 }] });
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quote) });

  const sent = await A.post(`/inventory/rfq/${rfq._id}/generate-po`);
  expect(sent.status).toBe(200);
  expect(sent.body.message).toMatch(/^Sent for PO: the draft purchase order waits in Purchase Orders/);
  const po = sent.body.data.purchaseOrder;
  expect(po).toMatchObject({ poStatus: 'draft' });
  expect(po.poNumber).toBeUndefined();
  // The MR's history says a draft was made, not that it was ordered
  const feed = await A.ok.get(`/inventory/activity/mr/${mr._id}`);
  expect(JSON.stringify(feed)).toMatch(/made a draft PO \(not ordered yet\)/);

  // Cancelled as a draft (the supplier backed out): the award is open again; there is no number to amend
  await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
  const amend = await A.post(`/inventory/purchase-order/${po._id}/amend`);
  expect(amend.status).toBe(400);
  expect(amend.body.message).toMatch(/cancelled as a draft, before it had a number/);
  await expectConsistent('send for PO');
});

test('a draft with an empty required field is never sent: the server names what is missing and uses no number', async () => {
  const raw = api(await makeUser({ name: 'Strict buyer', superAdmin: true }), { fillPoTransport: false });
  const po = await raw.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(7), items: [{ itemType: 'other', itemName: 'No transport', quantity: 5, unit: 'Kg', rate: 10 }] });
  const refused = await raw.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toBe('Fill in first: Mode of transport.');
  expect((await getPo(po._id))).toMatchObject({ poStatus: 'draft' });
  expect((await getPo(po._id)).poNumber).toBeUndefined();
  // A line without its unit: the row is named
  await raw.ok.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: 'road' });
  const PurchaseOrder = require('mongoose').model('PurchaseOrder');
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { 'items.0.unit': '' } });
  const noUnit = await raw.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect(noUnit.status).toBe(400);
  expect(noUnit.body.message).toBe('Row 1 (No transport): fill in the unit.');
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { 'items.0.unit': 'Kg' } });
  await raw.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect((await getPo(po._id))).toMatchObject({ poStatus: 'sent_to_vendor', modeOfTransport: 'road' });
});

test('a draft saves with Mode of transport empty (user rule: checked when sending); Send refuses until it is filled', async () => {
  const raw = api(await makeUser({ name: 'Raw buyer', superAdmin: true }), { fillPoTransport: false });
  const po = await raw.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), modeOfTransport: 'road', items: [{ itemType: 'other', itemName: 'Transport board', quantity: 5, unit: 'Kg', rate: 10 }] });
  // Cleared on the form ("") and saved: fine, the PO has no mode now
  await raw.ok.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: '', contactPerson: 'Mehul' });
  const saved = await raw.ok.get(`/inventory/purchase-order/${po._id}`);
  expect(saved.modeOfTransport).toBeUndefined();
  expect(saved.contactPerson).toBe('Mehul');
  const send = await raw.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect(send.status).toBe(400);
  expect(send.body.message).toBe('Fill in first: Mode of transport.');
  expect((await raw.ok.get(`/inventory/purchase-order/${po._id}`)).poNumber).toBeUndefined();
  await raw.ok.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: 'courier' });
  await raw.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect((await raw.ok.get(`/inventory/purchase-order/${po._id}`)).poNumber).toMatch(PO_NO);
});
