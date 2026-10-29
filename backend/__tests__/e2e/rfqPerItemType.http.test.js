/**
 * One RFQ per item type (user decision 2026-10-20): an MR with paper and ink becomes two RFQs, each sent only to
 * suppliers of that type. A mixed RFQ is refused; a supplier who does not sell the type is refused (at create, on
 * edit and when added after sending; a supplier with no item types recorded is not restricted). The MR's plan shows
 * per type what is still to request and the RFQ already asking for it; a direct PO can be prefilled per type.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let seq = 0;

const makeSupplier = async (name, itemTypes) => {
  seq += 1;
  return Supplier.create({ supplierName: `${name} ${seq}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, ...(itemTypes ? { itemTypes } : {}) });
};

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
});

test('an MR with paper and ink: one RFQ per type, each to suppliers of that type only', async () => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production', requiredDate: day(10),
    items: [
      { itemType: 'paper', itemName: 'Kraft liner 150', quantity: 500, unit: 'Kg' },
      { itemType: 'ink', itemName: 'Varnish OPV', quantity: 20, unit: 'Kg' },
      { itemType: 'ink', itemName: 'Blanket wash', quantity: 10, unit: 'Kg' },
    ],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const paperMill = await makeSupplier('Paper mill', ['paper']);
  const inkHouse = await makeSupplier('Ink house', ['ink']);
  const anyone = await makeSupplier('General trader'); // no item types recorded: not restricted

  // The plan per type
  let plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
  expect(plan.summary.byType.map((t) => [t.itemType, t.items, t.toRfq, t.rfqs.length])).toEqual([['paper', 1, 1, 0], ['ink', 2, 2, 0]]);

  // Mixed lines are refused
  const mixed = await A.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }],
    items: [
      { itemType: 'paper', itemName: 'Kraft liner 150', quantity: 500, unit: 'Kg', mrItemIndex: 0 },
      { itemType: 'ink', itemName: 'Varnish OPV', quantity: 20, unit: 'Kg', mrItemIndex: 1 },
    ],
  });
  expect(mixed.status).toBe(400);
  expect(mixed.body.message).toMatch(/An RFQ is for one item type, but these lines are Paper and Ink & chemicals/);

  // A supplier who does not sell the type is refused
  const wrongSupplier = await A.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(inkHouse) }],
    items: [{ itemType: 'paper', itemName: 'Kraft liner 150', quantity: 500, unit: 'Kg', mrItemIndex: 0 }],
  });
  expect(wrongSupplier.status).toBe(400);
  expect(wrongSupplier.body.message).toMatch(/does not supply Paper/);

  // The paper RFQ: paper mill + the unrestricted trader
  const paperRfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(paperMill) }, { supplier: idOf(anyone) }],
    items: [{ itemType: 'paper', itemName: 'Kraft liner 150', quantity: 500, unit: 'Kg', mrItemIndex: 0 }],
  });
  // Editing in an ink supplier is refused too
  const editWrong = await A.put(`/inventory/rfq/${paperRfq._id}`, { suppliers: [{ supplier: idOf(paperMill) }, { supplier: idOf(inkHouse) }], __v: paperRfq.__v });
  expect(editWrong.status).toBe(400);
  expect(editWrong.body.message).toMatch(/does not supply Paper/);
  await A.ok.post(`/inventory/rfq/${paperRfq._id}/send`, { sendVia: 'manual' });
  // ...and so is adding one after sending
  const addWrong = await A.post(`/inventory/rfq/${paperRfq._id}/suppliers`, { supplierIds: [idOf(inkHouse)], sendVia: 'manual' });
  expect(addWrong.status).toBe(400);
  expect(addWrong.body.message).toMatch(/does not supply Paper/);

  // The ink RFQ: both ink lines together
  const inkRfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(inkHouse) }],
    items: [
      { itemType: 'ink', itemName: 'Varnish OPV', quantity: 20, unit: 'Kg', mrItemIndex: 1 },
      { itemType: 'ink', itemName: 'Blanket wash', quantity: 10, unit: 'Kg', mrItemIndex: 2 },
    ],
  });
  plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
  expect(plan.summary.byType.map((t) => [t.itemType, t.toRfq, t.rfqs.map((r) => r.rfqNumber)])).toEqual([['paper', 0, [paperRfq.rfqNumber]], ['ink', 0, [inkRfq.rfqNumber]]]);
  await expectConsistent('two RFQs, one per item type');
});

test('the Vendor RFQ list shows per type what is still to request; a direct PO is prefilled per type', async () => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production', requiredDate: day(10),
    items: [
      { itemType: 'paper', itemName: 'Grey back 400', quantity: 300, unit: 'Kg' },
      { itemType: 'films', itemName: 'BOPP film 18 mic', quantity: 40, unit: 'Kg' },
    ],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  // One row per item type still to request, each with its own count
  const list = await A.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=50');
  const rows = (list.data || list).filter((r) => idOf(r.materialRequisition?._id) === idOf(mr._id));
  expect(rows.map((r) => [r._id, r.itemType, r.itemTypeLabel, r.itemsToRfq])).toEqual([
    [`${idOf(mr._id)}:paper`, 'paper', 'Paper', 1],
    [`${idOf(mr._id)}:films`, 'films', 'Films & plates', 1],
  ]);

  const films = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}?itemType=films`);
  expect(films.lines.map((l) => l.itemName)).toEqual(['BOPP film 18 mic']);
  const all = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}`);
  expect(all.lines).toHaveLength(2);
});
