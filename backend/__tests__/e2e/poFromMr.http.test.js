/**
 * "Create PO" on a waiting row of the RFQ list: one click makes a DRAFT PO for what that MR (one item type) still
 * has to buy; the server picks the supplier (rate contract → last bought from → set up for the type), the rates
 * and the delivery date. A double click makes one PO; nothing to buy / no supplier is refused with a clear reason.
 * The button shows the draft first (preview) and Confirm sends the preview's fingerprint (helpers/poFromMr).
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { fromMrConfirmed, CONFIRM } = require('../helpers/poFromMr');
const Supplier = require('../../modules/master/models/supplier.model');
const RateContract = require('../../modules/inventory/models/rateContract.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let sOther; let sPacking; let sLast; let sContract;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 };
  sOther = await Supplier.create({ ...base, supplierName: 'Typed Other Supplier', itemTypes: ['other'] });
  sPacking = await Supplier.create({ ...base, supplierName: 'Typed Packing Supplier', itemTypes: ['packing'] });
  // GST registered (an unregistered supplier's PO carries no GST)
  const registered = { gstRegistrationType: 'registered', gstNo: '24AAAAA0000A1Z5', state: 'Gujarat', status: 1 };
  sLast = await Supplier.create({ ...registered, supplierName: 'Last Time Supplier' });
  sContract = await Supplier.create({ ...registered, supplierName: 'Contract Supplier', gstNo: '24BBBBB0000B1Z5' });
});

const approvedMr = async (items, requiredDate = day(10)) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate, items,
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};
const bodyOf = (mr, itemType) => ({ materialRequisition: idOf(mr), ...(itemType ? { itemType } : {}) });
// Create PO as the buyer does it: the preview, then Confirm with its fingerprint (a refused preview is returned as is)
const fromMr = (mr, itemType) => fromMrConfirmed(A, bodyOf(mr, itemType));
// Confirm posted with no preview: refusals that come before the fingerprint check answer with their own reason
const confirmUnseen = (mr, itemType) => A.post(CONFIRM, bodyOf(mr, itemType));

test('no history: the supplier set up for the type; a draft with the MR quantity and date; double click makes one PO', async () => {
  const mr = await approvedMr([{ itemType: 'other', itemName: 'Typed glue', quantity: 12, unit: 'Kg' }], day(9));
  // One preview, Confirm clicked twice at once (both with the preview's fingerprint)
  const shown = await preview(mr, 'other');
  expect(shown.status).toBe(200);
  const [a, b] = await Promise.all([confirm(mr, 'other', shown.body.data.fingerprint), confirm(mr, 'other', shown.body.data.fingerprint)]);
  const ok = [a, b].filter((r) => r.status === 201);
  const refused = [a, b].filter((r) => r.status !== 201);
  expect(ok).toHaveLength(1);
  expect(refused).toHaveLength(1);
  expect(refused[0].body.message).toMatch(/nothing left to buy|more than|already/i);
  expect(ok[0].body.message).toMatch(/Draft PO created for Typed Other Supplier \(set up for other in the supplier master\)/);

  const po = await A.ok.get(`/inventory/purchase-order/${ok[0].body.data._id}`);
  expect(po).toMatchObject({ poStatus: 'draft', supplier: { supplierName: 'Typed Other Supplier' } });
  expect(idOf(po.materialRequisition)).toBe(idOf(mr));
  expect(String(po.expectedDeliveryDate).slice(0, 10)).toBe(day(9));
  expect(po.items).toHaveLength(1);
  expect(po.items[0]).toMatchObject({ itemName: 'Typed glue', quantity: 12, unit: 'Kg', mrItemIndex: 0 });
  expect(po.remarks).toMatch(/Create PO on the RFQ list/);
  const { PurchaseOrder } = require('../../modules/inventory/models');
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id })).toBe(1);

  // Nothing left: a third click is refused (the preview, and a Confirm sent anyway)
  expect((await fromMr(mr, 'other')).body.message).toMatch(/nothing left to buy/);
  expect((await confirm(mr, 'other', shown.body.data.fingerprint)).body.message).toMatch(/nothing left to buy/);
  await expectConsistent();
});

test('only that item type\'s lines; a past required date becomes a week from today', async () => {
  const mr = await approvedMr([
    { itemType: 'other', itemName: 'Mixed glue', quantity: 5, unit: 'Kg' },
    { itemType: 'packing', itemName: 'Mixed tape', quantity: 30, unit: 'Roll' },
  ], day(3));
  // Make the MR's required date pass
  await require('../../modules/inventory/models').MaterialRequisition.updateOne({ _id: mr._id }, { $set: { requiredDate: new Date(Date.now() - 2 * 864e5) } });
  const res = await fromMr(mr, 'packing');
  expect(res.status).toBe(201);
  const po = await A.ok.get(`/inventory/purchase-order/${res.body.data._id}`);
  expect(po.supplier.supplierName).toBe('Typed Packing Supplier');
  expect(po.items.map((i) => i.itemName)).toEqual(['Mixed tape']);
  expect(String(po.expectedDeliveryDate).slice(0, 10)).toBe(day(7));
});

test('last bought from: that supplier, its rate and GST', async () => {
  const old = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(sLast), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'History glue', quantity: 4, unit: 'Kg', rate: 7.5, gstPercent: 12 }],
  });
  await A.ok.post(`/inventory/purchase-order/${old._id}/submit`);
  const mr = await approvedMr([{ itemType: 'other', itemName: 'History glue', quantity: 20, unit: 'Kg' }]);
  const res = await fromMr(mr, 'other');
  expect(res.status).toBe(201);
  expect(res.body.message).toMatch(/Last Time Supplier \(last bought from them \(PO-/);
  const po = await A.ok.get(`/inventory/purchase-order/${res.body.data._id}`);
  expect(po.items[0]).toMatchObject({ quantity: 20, rate: 7.5, gstPercent: 12 });
});

test('an active rate contract wins: its supplier, rate and GST', async () => {
  await RateContract.create({
    contractNumber: 'RC-T-1', supplier: sContract._id, validFrom: new Date(Date.now() - 864e5), validTo: new Date(Date.now() + 30 * 864e5),
    contractStatus: 'active', docstatus: 1, items: [{ itemType: 'other', itemName: 'Contract glue', unit: 'Kg', rate: 9.25, gstPercent: 5 }],
  });
  const mr = await approvedMr([{ itemType: 'other', itemName: 'Contract glue', quantity: 8, unit: 'Kg' }]);
  const res = await fromMr(mr, 'other');
  expect(res.status).toBe(201);
  expect(res.body.message).toMatch(/Contract Supplier \(rate contract RC-T-1\)/);
  const po = await A.ok.get(`/inventory/purchase-order/${res.body.data._id}`);
  expect(po.items[0]).toMatchObject({ rate: 9.25, gstPercent: 5 });
  expect(idOf(po.items[0].rateContract)).toBeTruthy();
});

test('refused: no supplier for the type, MR not approved, held line left out', async () => {
  // Refused by the preview (Confirm is never offered); a Confirm posted anyway gets the same reason (these checks come
  // before the fingerprint check)
  const films = await approvedMr([{ itemType: 'films', itemName: 'Nobody film', quantity: 2, unit: 'Roll' }]);
  expect((await fromMr(films, 'films')).body.message).toMatch(/No supplier found for films/);
  expect((await confirmUnseen(films, 'films')).body.message).toMatch(/No supplier found for films/);

  const draft = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Draft MR glue', quantity: 1, unit: 'Kg' }],
  });
  expect((await fromMr(draft, 'other')).body.message).toMatch(/only an approved MR can be ordered/);
  expect((await confirmUnseen(draft, 'other')).body.message).toMatch(/only an approved MR can be ordered/);
  expect((await A.post('/inventory/purchase-order/from-mr', { materialRequisition: 'nope' })).status).toBe(400);
  const { PurchaseOrder } = require('../../modules/inventory/models');
  expect(await PurchaseOrder.countDocuments({ materialRequisition: { $in: [films._id, draft._id] } })).toBe(0);
});

// Preview first (user decision 2026-10-25): Create PO shows the draft unsaved; Confirm creates it
const preview = (mr, itemType) => A.post('/inventory/purchase-order/from-mr/preview', { materialRequisition: idOf(mr), ...(itemType ? { itemType } : {}) });
const confirm = (mr, itemType, expected) => A.post('/inventory/purchase-order/from-mr', { materialRequisition: idOf(mr), ...(itemType ? { itemType } : {}), expected });

test('preview saves nothing (no PO, no history, MR unchanged); Confirm saves exactly what was shown', async () => {
  const { PurchaseOrder, MaterialRequisition } = require('../../modules/inventory/models');
  const AuditLog = require('mongoose').model('AuditLog');
  const mr = await approvedMr([{ itemType: 'other', itemName: 'Preview glue', quantity: 6, unit: 'Kg' }], day(8));
  const [mrBefore, posBefore, auditBefore] = await Promise.all([
    MaterialRequisition.findById(mr._id).lean(), PurchaseOrder.countDocuments({}), AuditLog.countDocuments({}),
  ]);

  const shown = await preview(mr, 'other');
  expect(shown.status).toBe(200);
  const { po, fingerprint } = shown.body.data;
  expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
  expect(po).toMatchObject({ poStatus: 'draft', supplier: { supplierName: 'Typed Other Supplier' } });
  expect(po.poNumber).toBeFalsy();
  expect(po.items).toHaveLength(1);
  expect(po.items[0]).toMatchObject({ itemName: 'Preview glue', quantity: 6, unit: 'Kg' });
  expect(String(po.expectedDeliveryDate).slice(0, 10)).toBe(day(8));
  // Twice, and nothing is written
  expect((await preview(mr, 'other')).body.data.fingerprint).toBe(fingerprint);
  const mrAfter = await MaterialRequisition.findById(mr._id).lean();
  expect(await PurchaseOrder.countDocuments({})).toBe(posBefore);
  expect(await AuditLog.countDocuments({})).toBe(auditBefore);
  expect(mrAfter.updatedAt).toEqual(mrBefore.updatedAt);
  expect(mrAfter.items.map((l) => l.poQty || 0)).toEqual(mrBefore.items.map((l) => l.poQty || 0));
  // The MR's lines are not held: it can still be sent back to Review
  expect((await A.ok.get(`/inventory/purchase-order?materialRequisition=${idOf(mr)}`))).toBeTruthy();

  const made = await confirm(mr, 'other', fingerprint);
  expect(made.status).toBe(201);
  const saved = await A.ok.get(`/inventory/purchase-order/${made.body.data._id}`);
  expect(idOf(saved.supplier)).toBe(idOf(po.supplier));
  expect(saved.items.map((l) => [l.itemName, l.quantity, l.unit, l.rate, l.gstPercent])).toEqual(po.items.map((l) => [l.itemName, l.quantity, l.unit, l.rate, l.gstPercent]));
  expect(saved.grandTotal).toBe(po.grandTotal);
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id })).toBe(1);
  // A second Confirm of the same preview: nothing left to buy
  expect((await confirm(mr, 'other', fingerprint)).body.message).toMatch(/nothing left to buy/);
  await expectConsistent();
});

test('Confirm is refused when the draft changed after the preview (a new last purchase rate)', async () => {
  const buy = async (rate) => {
    const old = await A.ok.post('/inventory/purchase-order', {
      supplier: idOf(sLast), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Moving glue', quantity: 2, unit: 'Kg', rate, gstPercent: 12 }],
    });
    await A.ok.post(`/inventory/purchase-order/${old._id}/submit`);
  };
  await buy(10);
  const mr = await approvedMr([{ itemType: 'other', itemName: 'Moving glue', quantity: 9, unit: 'Kg' }]);
  const shown = await preview(mr, 'other');
  expect(shown.body.data.po.items[0].rate).toBe(10);
  await buy(11);
  const refused = await confirm(mr, 'other', shown.body.data.fingerprint);
  expect(refused.status).toBe(409);
  expect(refused.body.message).toMatch(/has changed since you opened it/);
  const { PurchaseOrder } = require('../../modules/inventory/models');
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id })).toBe(0);
  // Looked at again: the new rate, and Confirm works
  const again = await preview(mr, 'other');
  expect(again.body.data.po.items[0].rate).toBe(11);
  expect((await confirm(mr, 'other', again.body.data.fingerprint)).status).toBe(201);
});

test('preview is refused like Create PO: nothing to buy, MR not approved', async () => {
  const draft = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Draft preview glue', quantity: 1, unit: 'Kg' }],
  });
  expect((await preview(draft, 'other')).status).toBe(400);
  expect((await A.post('/inventory/purchase-order/from-mr/preview', { materialRequisition: 'nope' })).status).toBe(400);
});
