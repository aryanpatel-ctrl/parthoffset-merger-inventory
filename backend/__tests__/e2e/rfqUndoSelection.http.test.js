/**
 * Undo the supplier selection on an RFQ (user request 2026-10-23): before any PO is made from it, the buyer can take
 * the selection back (with a reason) and choose again; the quotes are all selectable again. Once a PO exists it is
 * refused (delete / cancel the PO first); a cancelled PO's quantity goes through the fallback on Compare instead.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let s1; let s2;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Undo Supplier One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Undo Supplier Two' });
});

/** An RFQ with two quotes in, the first selected */
const selectedRfq = async (itemName) => {
  const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity: 20, unit: 'Nos' }] });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }], items: [{ itemType: 'other', itemName, quantity: 20, unit: 'Nos', mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const quote = async (s, rate) => (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: 20, unit: 'Nos', rate }] })).quote;
  const q1 = await quote(s1, 4);
  const q2 = await quote(s2, 5);
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
  return { mr, rfq, q1, q2 };
};
const getRfq = (id) => A.ok.get(`/inventory/rfq/${id}`);

test('selected, no PO yet: undone with a reason, the quotes are selectable again, another supplier is chosen', async () => {
  const { rfq, q1, q2 } = await selectedRfq('Undo tape');
  expect((await getRfq(rfq._id)).rfqStatus).toBe('closed');

  const noReason = await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'no' });
  expect(noReason.status).toBe(400);
  expect(noReason.body.message).toMatch(/reason/);

  const undone = await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'Supplier one raised the price by phone' });
  expect(undone.status).toBe(200);
  const back = await getRfq(rfq._id);
  expect(back).toMatchObject({ rfqStatus: 'all_received', awards: [] });
  expect(back.selectedSupplier).toBeFalsy();
  expect(back.selectedQuote).toBeFalsy();
  const quotes = (await A.ok.get(`/inventory/rfq/${rfq._id}`)).suppliers.map((s) => s.quoteId?.quoteStatus).filter(Boolean);
  expect(quotes.sort()).toEqual(['received', 'received']);
  // The history says who undid it, the supplier it was and why
  const feed = await A.ok.get(`/inventory/activity/rfq/${rfq._id}`);
  expect(JSON.stringify(feed)).toMatch(/undid the supplier selection/);
  expect(JSON.stringify(feed)).toMatch(/Was: Undo Supplier One\. Supplier one raised the price by phone/);

  // Nothing to undo now
  expect((await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'twice in a row' })).status).toBe(400);

  // Chosen again: the other supplier
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'holds the old price' });
  const again = await getRfq(rfq._id);
  expect(again.rfqStatus).toBe('closed');
  expect(again.awards.map((a) => idOf(a.quote))).toEqual([idOf(q2)]);
  expect(idOf(q1)).not.toBe(idOf(q2));
  await expectConsistent('undo selection');
});

test('after Send for PO: refused while the draft PO exists; allowed again once the draft is deleted; refused after a cancelled PO', async () => {
  const { rfq } = await selectedRfq('Undo glue');
  const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  const refused = await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'changed my mind' });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toMatch(/a draft PO was already made from RFQ-\d{4}-\d{4}: the selection can no longer be undone. Delete or cancel it first/);

  // The draft deleted: the award is open again and the selection can be undone
  await A.ok.delete(`/inventory/purchase-order/${po._id}`);
  expect((await getRfq(rfq._id)).rfqStatus).toBe('closed');
  const undone = await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'draft deleted, choose again' });
  expect(undone.status).toBe(200);
  expect((await getRfq(rfq._id)).rfqStatus).toBe('all_received');

  // A cancelled PO: its quantity goes through the fallback (re-award / release), not an undo
  const second = await selectedRfq('Undo board');
  const { purchaseOrder: po2 } = await A.ok.post(`/inventory/rfq/${second.rfq._id}/generate-po`);
  await A.ok.post(`/inventory/purchase-order/${po2._id}/cancel`, { reason: 'supplier backed out' });
  const afterCancel = await A.post(`/inventory/rfq/${second.rfq._id}/undo-selection`, { reason: 'try another one' });
  expect(afterCancel.status).toBe(400);
  expect(afterCancel.body.message).toMatch(/was cancelled: give its quantity to another supplier or release it/);
  await expectConsistent('undo selection refused');
});
