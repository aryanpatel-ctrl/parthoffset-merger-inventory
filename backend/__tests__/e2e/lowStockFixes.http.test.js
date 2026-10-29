/**
 * Fixes from the 2026-10-26 review of Low stock / projected stock / one line per item (each test failed before):
 *   1. create-mr: two at the same moment make ONE MR (the other is refused, naming it); an item no longer low refused
 *   2. a CLOSED Job Card MR still wants what its own POs bring (closing it does not make the item look stocked)
 *   3. units: a line of an item without a master counts only in the rule's unit (2 Drum never adds to Kg)
 *   4. paper size: a paper line without a master counts only for the master of its size (sizes share one name)
 *   5. a substitute named like another line, or an old MR's duplicates, never lock the rejected lines
 *   6. create-mr refuses an item whose master was deleted
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { MaterialRequisition } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let supplier;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Owner', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Fix Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const projected = (query) => A.ok.get('/inventory/reorder/projected', query);
const rule = (body) => A.ok.post('/inventory/reorder/rules', { reorderLevel: 100, reorderQty: 50, leadTimeDays: 2, ...body });
const advanceMr = (items) => A.ok.post('/inventory/material-requisition', {
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items,
});

test('1. create-mr: two at the same moment make one MR; an item no longer low is refused', async () => {
  const r = await rule({ itemType: 'other', itemName: 'Guard glue', unit: 'Kg' });
  const body = { lines: [{ ruleId: idOf(r), quantity: 150 }] };
  const [one, two] = await Promise.all([A.post('/inventory/reorder/create-mr', body), B.post('/inventory/reorder/create-mr', body)]);
  const statuses = [one.status, two.status].sort();
  expect(statuses).toEqual([201, 400]);
  const made = (one.status === 201 ? one : two).body.data;
  const refused = (one.status === 201 ? two : one).body.message;
  expect(refused).toBe(`"Guard glue" is no longer at or below its reorder level (projected 150 Kg, level 100 Kg; already asked on ${made.requisitionNo}). Reload the page.`);
  expect(await MaterialRequisition.countDocuments({ 'purpose.category': 'reorder_level', 'items.itemName': 'Guard glue' })).toBe(1);
  // Later (one tab left open): refused the same way
  const again = await A.post('/inventory/reorder/create-mr', body);
  expect(again.status).toBe(400);
  expect(again.body.message).toMatch(/is no longer at or below its reorder level/);
});

test('2. a closed Job Card MR still wants what its own sent PO brings', async () => {
  const item = { itemType: 'other', itemName: 'Closed card', unit: 'Kg' };
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const made = await A.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ ...item, quantity: 100 }] });
  await A.ok.post(`/inventory/material-requisition/${made._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${made._id}/approve`, { comment: 'approved in the test' });
  await B.ok.post(`/inventory/material-requisition/${made._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: made._id, expectedDeliveryDate: day(5), items: [{ ...item, quantity: 100, rate: 2, mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const sent = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (sent.poStatus === 'approved') await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });

  const before = await projected(item);
  expect(before).toMatchObject({ onOrder: 100, wantedByApproved: 100, projected: 0 });
  await A.ok.post(`/inventory/material-requisition/${made._id}/close`, { reason: 'job needs no more paper' });
  expect((await A.ok.get(`/inventory/material-requisition/${made._id}`)).mrStatus).toBe('closed');
  // The 100 Kg on the PO still come for this job (they will be kept for it until issued): nothing looks free
  const after = await projected(item);
  expect(after).toMatchObject({ onOrder: 100, wantedByApproved: 100, projected: 0 });
  expect(after.docs.wanted).toEqual([expect.objectContaining({ number: made.requisitionNo, qty: 100 })]);
});

test('3. a line in another unit (no master) never adds to the rule\'s unit', async () => {
  await rule({ itemType: 'other', itemName: 'Unit glue', unit: 'Kg' });
  await advanceMr([{ itemType: 'other', itemName: 'Unit glue', quantity: 2, unit: 'Drum' }]);
  expect(await projected({ itemType: 'other', itemName: 'Unit glue', unit: 'Kg' })).toMatchObject({ requested: 0, projected: 0 });
  await advanceMr([{ itemType: 'other', itemName: 'Unit glue', quantity: 5, unit: 'Kg' }]);
  expect(await projected({ itemType: 'other', itemName: 'Unit glue', unit: 'Kg' })).toMatchObject({ requested: 5, projected: 5 });
  // The Low stock list: the rule is still low (5 Kg against 100 Kg), the 2 Drum are not counted
  const low = await A.ok.get('/inventory/reorder/low');
  expect(low.data.find((r) => r.itemName === 'Unit glue').projected.requested).toBe(5);
});

test('4. a paper line without a master counts only for the master of its GSM and size', async () => {
  const big = await Paper.create({ quality: 'Size Twin Art', gsm: 100, sizeLength: '23', sizeWidth: '36', stockUom: 'Sheets', status: 1 });
  const small = await Paper.create({ quality: 'Size Twin Art', gsm: 100, sizeLength: '20', sizeWidth: '30', stockUom: 'Sheets', status: 1 });
  const bigRule = await rule({ itemType: 'paper', item: idOf(big), reorderLevel: 2000 });
  const smallRule = await rule({ itemType: 'paper', item: idOf(small), reorderLevel: 2000 });
  expect(bigRule.itemName).toBe(smallRule.itemName);
  await advanceMr([{ itemType: 'paper', itemName: bigRule.itemName, gsm: 100, length: '36', width: '23', quantity: 1000, unit: 'Sheets' }]);
  const of = (paper) => projected({ itemType: 'paper', item: idOf(paper) });
  expect((await of(big)).requested).toBe(1000);
  expect((await of(small)).requested).toBe(0);
});

test('5. a substitute named like another line, or an old MR\'s duplicates, never lock the rejected lines', async () => {
  const line = (name) => ({ itemType: 'other', itemName: name, quantity: 10, unit: 'Kg' });
  const decide = async (mr) => {
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [
      { lineId: idOf(mr.items[0]._id), decision: 'approved' },
      { lineId: idOf(mr.items[1]._id), decision: 'approved' },
      { lineId: idOf(mr.items[2]._id), decision: 'rejected', reason: 'not needed now' },
    ] });
  };
  // A substitute for line 1 that is line 2's item
  const mr = await advanceMr([line('Sub tape A'), line('Sub tape B'), line('Sub tape C')]);
  await decide(mr);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/substitute`, { lineId: idOf(mr.items[0]._id), quantity: 4, reason: 'mill out of stock', substitute: { itemName: 'Sub tape B' } });
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items.some((l) => l.substituteOf && l.itemName === 'Sub tape B')).toBe(true);
  const resub = await A.post(`/inventory/material-requisition/${mr._id}/rejected-lines`, { lines: [{ lineId: idOf(mr.items[2]._id), action: 'resubmit', quantity: 6 }] });
  expect(resub.status).toBe(200);
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[2].review.decision).toBe('pending');

  // An MR saved with the same item twice before the rule: its rejected line can still be resubmitted (quantity only)
  const old = await advanceMr([line('Old tape A'), line('Old tape B'), line('Old tape C')]);
  await decide(old);
  await MaterialRequisition.updateOne({ _id: old._id }, { $set: { 'items.1.itemName': 'Old tape A' } });
  const oldResub = await A.post(`/inventory/material-requisition/${old._id}/rejected-lines`, { lines: [{ lineId: idOf(old.items[2]._id), action: 'resubmit', quantity: 3 }] });
  expect(oldResub.status).toBe(200);
  // ...but a changed specification that makes it another line's item is still refused
  const old2 = await advanceMr([line('Spec tape'), { ...line('Spec tape'), specification: 'wide' }, { ...line('Spec tape'), specification: 'narrow' }]);
  await decide(old2);
  const same = await A.post(`/inventory/material-requisition/${old2._id}/rejected-lines`, { lines: [{ lineId: idOf(old2.items[2]._id), action: 'resubmit', quantity: 3, specification: 'Wide' }] });
  expect(same.status).toBe(400);
  expect(same.body.message).toBe(`${old2.requisitionNo}: Spec tape is already on line 2. Change its quantity instead.`);
});

test('6. create-mr refuses an item whose master was deleted', async () => {
  const gone = await Paper.create({ quality: 'Gone Board', gsm: 300, sizeLength: '20', sizeWidth: '30', stockUom: 'Sheets', status: 1 });
  const r = await rule({ itemType: 'paper', item: idOf(gone), reorderLevel: 500 });
  await Paper.updateOne({ _id: gone._id }, { $set: { status: 2 } });
  const res = await A.post('/inventory/reorder/create-mr', { lines: [{ ruleId: idOf(r), quantity: 500 }] });
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/no longer exists in the item master/);
});
