/**
 * The GRN page's "Sent to QC" step says who sent the receipt to Quality Check and when (point-in-time: recorded
 * when it is sent, not read back from the audit). A reset of QC keeps them; the amendment of a cancelled GRN is a
 * fresh draft that was not sent yet, so it carries neither.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let bin; let supplier; let user;

beforeAll(async () => {
  user = await makeUser({ name: 'Store Keeper', superAdmin: true });
  A = api(user);
  bin = await fx.location();
  supplier = await Supplier.create({ supplierName: 'Step view supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

test('sending a GRN to QC records who and when; its amendment carries neither', async () => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Step board', quantity: 10, unit: 'Kg', rate: 10 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const draft = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), receivingWarehouse: idOf(bin), items: [{ poItemIndex: 0, receivedQty: 10 }] });
  // A draft was not sent yet
  expect(draft.qcSubmittedAt).toBeFalsy();
  expect(draft.qcSubmittedBy).toBeFalsy();

  const before = Date.now();
  await A.ok.post(`/inventory/grn/${draft._id}/submit-qc`);
  const sent = await A.ok.get(`/inventory/grn/${draft._id}`);
  expect(sent.grnStatus).toBe('pending_qc');
  expect(new Date(sent.qcSubmittedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
  // Populated for the page: the sender's name
  expect(idOf(sent.qcSubmittedBy)).toBe(idOf(user));
  expect(sent.qcSubmittedBy.name).toMatch(/^Store Keeper/);

  // Cancelled before posting, then amended: the copy is a draft that was never sent to QC
  await A.ok.post(`/inventory/grn/${draft._id}/cancel`, { reason: 'wrong challan entered' });
  const amended = await A.ok.post(`/inventory/grn/${draft._id}/amend`);
  expect(amended.grnStatus).toBe('draft');
  expect(amended.qcSubmittedAt).toBeFalsy();
  expect(amended.qcSubmittedBy).toBeFalsy();
  // The cancelled original keeps its record
  const original = await A.ok.get(`/inventory/grn/${draft._id}`);
  expect(original.qcSubmittedAt).toBe(sent.qcSubmittedAt);
});
