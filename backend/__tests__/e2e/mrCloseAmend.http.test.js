/**
 * Close / Re-open / Amend of an MR (on the MR list, 2026-10-24), forward and backward, with the rules that keep the
 * books straight: Close is refused while an RFQ or a draft PO is open on the MR (a draft sent later would buy for a
 * closed MR); POs already with the supplier stay and can still be received; a draft PO made before the MR closed is
 * refused at Send; Re-open makes what is left buyable again. Amend makes a clean draft copy of a cancelled MR (no
 * review, send or order state), relinks its Job Card, and only once.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const { MaterialRequisition, PurchaseOrder } = fx.models;
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let supplier; let bin;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Close buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Close approver', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Close Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] });
  bin = await fx.location();
});

const approvedMr = async (name, qty = 40) => {
  const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'close test' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Nos' }] });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }] });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [idOf(mr.items[0]._id)] });
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const planOf = async (mr) => (await A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items[0];
const directDraftPo = async (mr, quantity) => {
  const pre = await A.ok.get(`/inventory/purchase-order/prefill/${idOf(mr)}?itemType=other`);
  return A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(6), items: pre.lines.map((l) => ({ ...l, rate: 10, ...(quantity ? { quantity } : {}) })) });
};
const refused = async (res, pattern) => { expect(res.status).toBe(400); if (pattern) expect(JSON.stringify(res.body)).toMatch(pattern); };

test('Close: refused while an RFQ or a draft PO is open; closed → nothing more is bought; Re-open → buyable again', async () => {
  const mr = await approvedMr('Close board');
  // An open RFQ blocks the close
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Close board', quantity: 40, unit: 'Nos', mrItemIndex: 0 }] });
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job needs no more' }), new RegExp(`open RFQs \\(${rfq.rfqNumber}\\)`));
  await A.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'buy it directly' });
  // A draft PO not sent yet blocks it too
  const draft = await directDraftPo(mr);
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job needs no more' }), /a draft PO not sent yet/);
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'x' }), /at least 5 characters/);
  await A.ok.delete(`/inventory/purchase-order/${draft._id}`);
  // Closed: nothing to buy, no RFQ / PO can be made for it
  await A.ok.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job needs no more' });
  expect(await MaterialRequisition.findById(mr._id).lean()).toMatchObject({ mrStatus: 'closed', closeReason: 'job needs no more' });
  expect(await planOf(mr)).toMatchObject({ toBuy: 0, toRfq: 0 });
  await refused(await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Close board', quantity: 40, unit: 'Nos', mrItemIndex: 0 }] }));
  await refused(await A.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(6), items: [{ itemType: 'other', itemName: 'Close board', quantity: 40, unit: 'Nos', rate: 10, mrItemIndex: 0 }] }), /is closed/);
  // Closed twice / cancelled while closed: refused
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'again please' }));
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'cancel the closed one' }));
  await expectConsistent('closed');

  // Re-open: approved again, the 40 can be bought
  await A.ok.post(`/inventory/material-requisition/${mr._id}/reopen`);
  expect((await MaterialRequisition.findById(mr._id).lean())).toMatchObject({ mrStatus: 'approved' });
  expect((await MaterialRequisition.findById(mr._id).lean()).closeReason).toBeUndefined();
  expect(await planOf(mr)).toMatchObject({ toRfq: 40 });
  await refused(await A.post(`/inventory/material-requisition/${mr._id}/reopen`), /is not closed/);
  await expectConsistent('re-opened');
});

test('Close after part was ordered: the sent PO stays and is received; only the rest is dropped', async () => {
  const mr = await approvedMr('Part board', 40);
  const po = await directDraftPo(mr, 25);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  expect(await planOf(mr)).toMatchObject({ onOrder: 25, toRfq: 15 });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'fifteen not needed' });
  expect(await planOf(mr)).toMatchObject({ onOrder: 25, toBuy: 0, toRfq: 0 });
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 25, storageLocation: String(bin._id), batchNumber: 'CL1' }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 25 }] });
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('received');
  await expectConsistent('closed MR, PO received');
});

test('a draft PO made before the MR was closed cannot be sent afterwards', async () => {
  const mr = await approvedMr('Late draft board', 30);
  const draft = await directDraftPo(mr);
  // The MR closed meanwhile (as on older data, or another route): sending the draft is refused, naming it
  await MaterialRequisition.updateOne({ _id: mr._id }, { $set: { mrStatus: 'closed', closedAt: new Date() } });
  await refused(await A.post(`/inventory/purchase-order/${draft._id}/send-to-vendor`, { sendVia: 'manual' }), new RegExp(`${mr.requisitionNo} is closed: nothing more is bought`));
  const after = await PurchaseOrder.findById(draft._id).lean();
  expect(after.poStatus).toBe('draft');
  expect(after.poNumber).toBeUndefined();
});

test('Amend a cancelled MR: a clean draft copy (-1), only once, only of a cancelled MR; a Job Card is relinked to it', async () => {
  // A Job Card MR (the Job Card is linked to it), cancelled after approval
  const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const sheet = await JobSheetPreparation.create({ jobCardNo: 'JC-AMEND-1', status: 1 });
  const jc = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending' });
  const created = await A.ok.post('/inventory/material-requisition', {
    origin: 'job_card', jobCard: idOf(jc), requestingDepartment: 'production', requiredDate: day(10),
    items: [{ itemType: 'other', itemName: 'Amend glue', quantity: 12, unit: 'Nos' }],
  });
  expect((await JobCardGenerate.findById(jc._id).lean())).toMatchObject({ mrCreated: true });
  await refused(await A.post(`/inventory/material-requisition/${created._id}/amend`), /not cancelled/);
  await A.ok.post(`/inventory/material-requisition/${created._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${created._id}/review-lines`, { lines: [{ lineId: idOf(created.items[0]._id), decision: 'approved', approvedQty: 10, reason: 'ten is enough' }] });
  await A.ok.post(`/inventory/material-requisition/${created._id}/cancel`, { reason: 'wrong glue type' });

  const copy = await A.ok.post(`/inventory/material-requisition/${created._id}/amend`);
  expect(copy.requisitionNo).toBe(`${created.requisitionNo}-1`);
  expect(copy).toMatchObject({ mrStatus: 'draft' });
  expect(idOf(copy.amendedFrom)).toBe(idOf(created._id));
  const line = (await MaterialRequisition.findById(copy._id).lean()).items[0];
  expect(line).toMatchObject({ itemName: 'Amend glue', quantity: 12 });
  expect(line.review).toBeUndefined();
  expect(line.rfqSendPending).toBeUndefined();
  expect(line.poQty || 0).toBe(0);
  const copyDoc = await MaterialRequisition.findById(copy._id).lean();
  expect([copyDoc.sentForRfqAt || null, copyDoc.sentForRfqBy || null, copyDoc.closeReason || null, line.stockAtReview || null]).toEqual([null, null, null, null]);
  // The Job Card now points at the amendment
  expect((await JobCardGenerate.findById(jc._id).lean())).toMatchObject({ mrCreated: true });
  expect(idOf((await JobCardGenerate.findById(jc._id).lean()).materialRequisitionId)).toBe(idOf(copy._id));
  // Only once
  await refused(await A.post(`/inventory/material-requisition/${created._id}/amend`), new RegExp(`already amended as ${copy.requisitionNo}`));
  // The copy goes through the normal flow again
  await A.ok.post(`/inventory/material-requisition/${copy._id}/submit`);
  expect((await MaterialRequisition.findById(copy._id).lean()).mrStatus).toBe('pending_approval');
  await expectConsistent('amended');
});
