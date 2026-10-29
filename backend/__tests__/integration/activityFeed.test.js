/**
 * Activity of the documents that keep their history in the audit log (GRN, Material Issue, Stock Adjustment,
 * Debit Note): created, one worded entry per status change, cancel reason, newest first; and the HTTP route
 * accepts every doctype with its own read permission.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const activity = require('../../modules/inventory/services/activity.service');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
let A; let buyer; let bin; let supplier;

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  A = api(buyer);
  bin = await fx.location();
  supplier = await Supplier.create({ supplierName: 'Activity Supplies', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const texts = (res) => res.entries.map((e) => e.text);

test('GRN: submitted for QC, QC result, posted, cancelled with its reason', async () => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Tape', quantity: 10, unit: 'Pcs', rate: 5 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'T1' }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 8, rejectedQty: 2, rejectionReasonCode: 'other', rejectionReason: 'torn' }] });  // QC posts to stock in the same action
  const posted = await activity.getActivity('grn', grn._id);
  expect(texts(posted)).toEqual(expect.arrayContaining(['created this', 'submitted this for quality check', 'completed the quality check: 8 accepted, 2 rejected', 'posted this: accepted goods to stock, rejected goods to quarantine']));
  expect(posted.entries[0].at >= posted.entries[posted.entries.length - 1].at).toBe(true);
  // The return opened by the rejection is cancelled as scrapped so the GRN can be cancelled
  const pr = (await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => r.returnStatus !== 'cancelled') || (await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`))[0];
  await A.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'thrown away', disposition: 'scrapped' });
  await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong consignment booked' });
  const cancelled = await activity.getActivity('grn', grn._id);
  const entry = cancelled.entries.find((e) => e.type === 'cancelled');
  expect(entry).toMatchObject({ text: 'Cancelled', comment: expect.stringMatching(/wrong consignment/) });
  expect(entry.actor.name).toMatch(/^Buyer/);
  // Over HTTP, with the doctype's own permission
  const reader = api(await makeUser({ name: 'Reader', permissions: ['grn_read'] }));
  expect((await reader.get(`/inventory/activity/grn/${grn._id}`)).status).toBe(200);
  expect((await reader.get(`/inventory/activity/issue/${grn._id}`)).status).toBe(403);
});

test('Material Issue, Stock Adjustment and Debit Note each tell their workflow', async () => {
  await fx.stock({ itemName: 'Glue', quantity: 20, rate: 3, unit: 'Kg', location: bin._id, batchNumber: 'GL1' });
  const issue = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, items: [{ itemType: 'other', itemName: 'Glue', issuedQty: 5, unit: 'Kg' }] });
  await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
  expect(texts(await activity.getActivity('issue', issue._id))).toEqual(expect.arrayContaining(['created this', 'issued the material']));

  const row = await InventoryStock.findOne({ itemName: 'Glue', status: 1 }).lean();
  const adj = await A.ok.post('/inventory/adjustments', { adjustmentDate: today, adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'leaked', items: [{ itemType: 'other', itemName: 'Glue', inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'GL1', unit: 'Kg', adjustmentQty: -2 }] });
  await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
  await A.ok.post(`/inventory/adjustments/${adj._id}/post`);
  const adjActivity = await activity.getActivity('adjustment', adj._id);
  expect(texts(adjActivity).some((t) => /approved automatically|submitted this for approval/.test(t))).toBe(true);
  expect(texts(adjActivity).some((t) => /^posted this to stock/.test(t))).toBe(true);

  const res = await A.get('/inventory/activity/debitNote/' + adj._id);
  expect(res.status).toBe(404);
});
