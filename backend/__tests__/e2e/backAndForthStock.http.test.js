/**
 * Stock / store side under real-factory back-and-forth, end to end through the HTTP API. After every step:
 * expectConsistent (ledger = stock rows, value = qty × rate, no negatives, PO / MR figures) plus explicit bin
 * quantities, value, ledger row counts and the DERIVED reservations of the MRs (GET material-requisition/free-stock,
 * worked out by stockReservation.allocate).
 *   1. issue ping-pong against a Job Card MR (issue → return → cancel → re-issue); reversals are new ledger rows
 *   2. a return from the floor of damaged goods → quarantine → release / scrap (and their cancels)
 *   3. transfer A→B → cancel → again; cancel after B issued part
 *   4. adjustment +50 → cancel → −2000 (more than stock)
 *   5. physical count while stock moves (count, then an issue, then the adjustment)
 *   6. quarantine goods held by an open purchase return moved by a transfer that names no source bin
 *   7. stock reserved for Job Card MRs drained by scrap / transfer into a scrap bin / adjustment
 *   8. concurrent issues for different MRs / from free stock
 *   9. issue in Ream of paper stocked in Sheets, over two lots at different rates
 * Tests named "fixed: ..." assert the expected (ERP-standard) behaviour and fail while the product does otherwise.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { InventoryStock, InventoryLocation, InventoryTransaction } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let buyer; let A; let B; let supplier; let bin;

const rowOf = (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, batchNumber: batch || null, status: 1 }).lean();
/** quantity / rate / value of one row (zeros when the row does not exist) */
const figures = async (name, locationId, batch) => {
  const r = await rowOf(name, locationId, batch);
  return r ? { quantity: r2(r.quantity), rate: r2(r.rate), value: r2(r.value) } : { quantity: 0, rate: 0, value: 0 };
};
const totalOf = async (name) => r2((await InventoryStock.find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + (r.quantity || 0), 0));
const ledgerOfDoc = (referenceId) => InventoryTransaction.find({ referenceId }).sort({ createdAt: 1, _id: 1 }).lean();
const ledgerOfItem = (itemName) => InventoryTransaction.find({ itemName }).sort({ createdAt: 1, _id: 1 }).lean();
const quarantineBin = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();

/** Opening stock through the ledger */
const opening = async ({ itemName, quantity, rate, unit = 'Kg', batch, location = bin, itemType = 'other', item, itemModel }) => {
  const { stock } = await withTransaction((s) => ledger.postStockMovement({
    itemType, item, itemModel, itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
    idempotencyKey: `opening:${itemName}:${batch}:${location._id}:${Math.random()}`, userId: buyer._id, remarks: 'opening stock for the test',
  }, s));
  return stock;
};
/** An approved Job Card MR (submitted by A, approved by B, sent on like the UI does) */
const jcMr = async (itemName, quantity, { unit = 'Kg', itemType = 'other', item, itemModel } = {}) => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await A.ok.post('/inventory/material-requisition', {
    requestingDepartment: 'production', requiredDate: day(10), origin: 'job_card', jobCard: String(jc._id),
    items: [{ itemType, ...(item ? { item: String(item), itemModel } : {}), itemName, quantity, unit }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return { mr, jc };
};
const mrOf = (mr) => A.ok.get(`/inventory/material-requisition/${mr._id}`);
const issueDraft = (body) => A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, ...body });
const issueFor = (mr, itemName, qty, extra = {}) => issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName, issuedQty: qty, unit: 'Kg', mrItemIndex: 0, ...extra }] });
/** Derived reservations of an item: { onHand, reserved, free, holders: { MR-no: qty } } */
const freeStock = async (itemName, itemType = 'other', item) => {
  const f = await A.ok.get('/inventory/material-requisition/free-stock', { itemType, ...(item ? { item: String(item) } : { itemName }) });
  return { onHand: r2(f.onHand), reserved: r2(f.reserved), free: r2(f.free), holders: Object.fromEntries((f.reservedFor || []).map((h) => [h.requisitionNo, r2(h.qty)])) };
};
const sentPo = async ({ itemName, quantity, rate = 10, unit = 'Kg' }) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity, unit, rate }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
/** GRN with `rejected` rejected at QC (posted in the same action) */
const receive = async (po, { quantity, rejected = 0, batch }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};
const transfer = async (body) => {
  const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', ...body });
  return A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
};

beforeAll(async () => {
  buyer = await makeUser({ name: 'Store', superAdmin: true });
  A = api(buyer);
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Back And Forth Mills', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location({ fullName: 'Main Store - BF - 1' });
});

// ------------------------------------------------------------------------------------------------------------------
describe('1. issue ping-pong against a Job Card MR', () => {
  test('1a. 1000 in → issue 400 → return 150 → (a return cannot be undone) → issue cancel refused → rest returned → re-issue 300', async () => {
    const item = 'PP board';
    const lot = await opening({ itemName: item, quantity: 1000, rate: 10, batch: 'PP1' });
    const { mr, jc } = await jcMr(item, 400);
    expect(await freeStock(item)).toEqual({ onHand: 1000, reserved: 400, free: 600, holders: { [mr.requisitionNo]: 400 } });
    await expectConsistent('1a: opening, MR approved');

    const i1 = await issueFor(mr, item, 400);
    expect(String(i1.jobCard)).toBe(String(jc._id));
    await A.ok.post(`/inventory/material-issue/${i1._id}/issue`);
    expect(await figures(item, bin._id, 'PP1')).toEqual({ quantity: 600, rate: 10, value: 6000 });
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'fulfilled', items: [expect.objectContaining({ issuedQty: 400 })] });
    expect(await freeStock(item)).toEqual({ onHand: 600, reserved: 0, free: 600, holders: {} });
    expect((await fx.ledgerOf(lot._id)).map((r) => r.quantity)).toEqual([1000, -400]);
    const byJob = listOf(await A.ok.get(`/inventory/material-issue/by-job-card/${jc._id}`));
    expect(byJob.map((i) => [i.issueNumber, i.issueStatus])).toEqual([[i1.issueNumber, 'issued']]);
    await expectConsistent('1a: 400 issued');

    // 150 come back from the floor: into the same lot at its rate; the MR is open for 150 again and they are kept for it
    const back = await A.ok.post(`/inventory/material-issue/${i1._id}/return`, { itemIndex: 0, returnedQty: 150, reason: 'job ran short' });
    expect(back).toMatchObject({ issueStatus: 'partially_returned', items: [expect.objectContaining({ issuedQty: 400, returnedQty: 150, consumedQty: 250 })] });
    expect(await figures(item, bin._id, 'PP1')).toEqual({ quantity: 750, rate: 10, value: 7500 });
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 250 })] });
    expect(await freeStock(item)).toEqual({ onHand: 750, reserved: 150, free: 600, holders: { [mr.requisitionNo]: 150 } });
    expect((await fx.ledgerOf(lot._id)).map((r) => r.quantity)).toEqual([1000, -400, 150]);
    await expectConsistent('1a: 150 returned');

    // "Cancel the return": there is no such action on a Material Issue (routes: issue, return, cancel, amend)
    const undo = await A.post(`/inventory/material-issue/${i1._id}/cancel-return`, { returnIndex: 0, reason: 'returned by mistake' });
    expect(undo.status).toBe(404);
    // Cancel of the issue once something came back: refused, nothing moves
    const cancel = await A.post(`/inventory/material-issue/${i1._id}/cancel`, { reason: 'issued to the wrong job' });
    expect(cancel.status).toBe(400);
    expect(cancel.body.message).toMatch(/already returned/);
    expect(await figures(item, bin._id, 'PP1')).toEqual({ quantity: 750, rate: 10, value: 7500 });
    expect(await fx.ledgerOf(lot._id)).toHaveLength(3);
    await expectConsistent('1a: cancel refused');

    // The other 250 come back too; then 300 are issued again on the same MR
    expect((await A.ok.post(`/inventory/material-issue/${i1._id}/return`, { itemIndex: 0, returnedQty: 250, reason: 'job postponed' })).issueStatus).toBe('returned');
    expect(await figures(item, bin._id, 'PP1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    expect((await mrOf(mr)).items[0].issuedQty).toBe(0);
    expect(await freeStock(item)).toEqual({ onHand: 1000, reserved: 400, free: 600, holders: { [mr.requisitionNo]: 400 } });
    await expectConsistent('1a: all returned');

    const i2 = await issueFor(mr, item, 300);
    await A.ok.post(`/inventory/material-issue/${i2._id}/issue`);
    expect(await figures(item, bin._id, 'PP1')).toEqual({ quantity: 700, rate: 10, value: 7000 });
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 300 })] });
    expect(await freeStock(item)).toEqual({ onHand: 700, reserved: 100, free: 600, holders: { [mr.requisitionNo]: 100 } });
    // Every movement is its own row; nothing was edited
    expect((await fx.ledgerOf(lot._id)).map((r) => [r.quantity, r.rate])).toEqual([[1000, 10], [-400, 10], [150, 10], [250, 10], [-300, 10]]);
    expect(listOf(await A.ok.get(`/inventory/material-issue/by-job-card/${jc._id}`)).map((i) => i.issueStatus).sort()).toEqual(['issued', 'returned']);
    await expectConsistent('1a: 300 issued again');
  });

  test('1b. issue 400 → cancel → re-issue 300: the cancel is a new reversal row, the original row is not edited', async () => {
    const item = 'PP card';
    const lot = await opening({ itemName: item, quantity: 1000, rate: 12, batch: 'PC1' });
    const { mr } = await jcMr(item, 400);
    const i1 = await issueFor(mr, item, 400);
    await A.ok.post(`/inventory/material-issue/${i1._id}/issue`);
    const [original] = await ledgerOfDoc(i1._id);
    expect(original).toMatchObject({ quantity: -400, rate: 12 });
    expect(await figures(item, bin._id, 'PC1')).toEqual({ quantity: 600, rate: 12, value: 7200 });
    await expectConsistent('1b: 400 issued');

    await A.ok.post(`/inventory/material-issue/${i1._id}/cancel`, { reason: 'issued to the wrong shift' });
    expect(await figures(item, bin._id, 'PC1')).toEqual({ quantity: 1000, rate: 12, value: 12000 });
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'approved', items: [expect.objectContaining({ issuedQty: 0 })] });
    expect(await freeStock(item)).toEqual({ onHand: 1000, reserved: 400, free: 600, holders: { [mr.requisitionNo]: 400 } });
    const rows = await ledgerOfDoc(i1._id);
    expect(rows).toHaveLength(2);
    const reversal = rows.find((r) => r.reversalOf);
    expect(reversal).toMatchObject({ quantity: 400, rate: 12 });
    expect(String(reversal.reversalOf)).toBe(String(original._id));
    // The original keeps its quantity and rate (only flagged cancelled, as ERPNext's is_cancelled)
    const after = rows.find((r) => String(r._id) === String(original._id));
    expect(after).toMatchObject({ quantity: -400, rate: 12, isCancelled: true });
    expect((await A.post(`/inventory/material-issue/${i1._id}/cancel`, { reason: 'cancel it twice' })).status).toBe(400);
    await expectConsistent('1b: issue cancelled');

    const i2 = await issueFor(mr, item, 300);
    await A.ok.post(`/inventory/material-issue/${i2._id}/issue`);
    expect(await figures(item, bin._id, 'PC1')).toEqual({ quantity: 700, rate: 12, value: 8400 });
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 300 })] });
    expect(await freeStock(item)).toEqual({ onHand: 700, reserved: 100, free: 600, holders: { [mr.requisitionNo]: 100 } });
    expect((await fx.ledgerOf(lot._id)).map((r) => r.quantity)).toEqual([1000, -400, 400, -300]);
    await expectConsistent('1b: 300 issued again');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('2. damaged goods back from the floor → quarantine → release / scrap', () => {
  test('return 10 to quarantine; release 4, scrap 6; cancel the scrap; issue cancel refused', async () => {
    const item = 'Damaged varnish';
    const lot = await opening({ itemName: item, quantity: 100, rate: 40, batch: 'DV1' });
    const { mr } = await jcMr(item, 40);
    const issue = await issueFor(mr, item, 40);
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(await figures(item, bin._id, 'DV1')).toEqual({ quantity: 60, rate: 40, value: 2400 });
    await expectConsistent('2: 40 issued');

    // 10 come back damaged: into quarantine at the lot's rate, the usable lot does not grow
    expect((await A.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 10, returnTo: 'quarantine', reason: 'x' })).status).toBe(400);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 10, returnTo: 'quarantine', reason: 'skin formed at the press' });
    const q = await quarantineBin();
    expect(await figures(item, q._id, 'DV1')).toEqual({ quantity: 10, rate: 40, value: 400 });
    expect(await figures(item, bin._id, 'DV1')).toEqual({ quantity: 60, rate: 40, value: 2400 });
    // The MR counts 30 issued and wants 10 more; quarantined goods never cover it (reserved from the usable 60)
    expect((await mrOf(mr)).items[0].issuedQty).toBe(30);
    expect(await freeStock(item)).toEqual({ onHand: 60, reserved: 10, free: 50, holders: { [mr.requisitionNo]: 10 } });
    expect((await ledgerOfDoc(issue._id)).map((r) => [r.quantity, r.movementType || r.transactionType])).toEqual([[-40, 'issue'], [10, 'to_quarantine']]);
    expect((await A.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'wrong job' })).status).toBe(400);
    await expectConsistent('2: 10 to quarantine');

    // Release 4 (machine rejects: no purchase return holds them) and scrap 6 straight out of quarantine
    const qRow = await rowOf(item, q._id, 'DV1');
    const release = await transfer({ purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(bin._id), reason: 'filtered, usable', items: [{ inventoryStock: String(qRow._id), quantity: 4 }] });
    expect(await figures(item, q._id, 'DV1')).toEqual({ quantity: 6, rate: 40, value: 240 });
    expect(await figures(item, bin._id, 'DV1')).toEqual({ quantity: 64, rate: 40, value: 2560 });
    expect(await freeStock(item)).toEqual({ onHand: 64, reserved: 10, free: 54, holders: { [mr.requisitionNo]: 10 } });
    await expectConsistent('2: 4 released');
    const tooMuch = await A.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(q._id), reason: 'dried out', items: [{ inventoryStock: String(qRow._id), quantity: 7 }] });
    expect(tooMuch.status).toBe(400);
    const scrap = await transfer({ purpose: 'scrap', fromLocation: String(q._id), reason: 'dried out', items: [{ inventoryStock: String(qRow._id), quantity: 6 }] });
    expect(await figures(item, q._id, 'DV1')).toEqual({ quantity: 0, rate: 40, value: 0 });
    expect((await ledgerOfDoc(scrap._id)).map((r) => [r.quantity, r.movementType])).toEqual([[-6, 'scrap']]);
    expect(await totalOf(item)).toBe(64);
    await expectConsistent('2: 6 scrapped');

    // The scrap cancelled: the 6 are back in quarantine (not in usable stock); then the release cancelled
    await A.ok.post(`/inventory/stock-transfers/${scrap._id}/cancel`, { reason: 'one tin was fine after all' });
    expect(await figures(item, q._id, 'DV1')).toEqual({ quantity: 6, rate: 40, value: 240 });
    expect(await figures(item, bin._id, 'DV1')).toEqual({ quantity: 64, rate: 40, value: 2560 });
    await A.ok.post(`/inventory/stock-transfers/${release._id}/cancel`, { reason: 'released too early' });
    expect(await figures(item, q._id, 'DV1')).toEqual({ quantity: 10, rate: 40, value: 400 });
    expect(await figures(item, bin._id, 'DV1')).toEqual({ quantity: 60, rate: 40, value: 2400 });
    expect(await freeStock(item)).toEqual({ onHand: 60, reserved: 10, free: 50, holders: { [mr.requisitionNo]: 10 } });
    expect((await fx.ledgerOf(lot._id)).map((r) => r.quantity)).toEqual([100, -40, 4, -4]);
    await expectConsistent('2: scrap and release cancelled');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('3. transfer A → B back and forth', () => {
  test('200 to B → cancel → 200 again → 150 issued from B → cancel refused → issue cancelled → transfer cancelled', async () => {
    const item = 'Transfer kraft';
    const storeA = await fx.location({ fullName: 'BF store A' });
    const storeB = await fx.location({ fullName: 'BF store B' });
    const rowA = await opening({ itemName: item, quantity: 1000, rate: 10, batch: 'TK1', location: storeA });

    const t1 = await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 200 }] });
    expect(await figures(item, storeA._id, 'TK1')).toEqual({ quantity: 800, rate: 10, value: 8000 });
    expect(await figures(item, storeB._id, 'TK1')).toEqual({ quantity: 200, rate: 10, value: 2000 });
    expect(await ledgerOfDoc(t1._id)).toHaveLength(2);
    await expectConsistent('3: t1');
    await A.ok.post(`/inventory/stock-transfers/${t1._id}/cancel`, { reason: 'wrong rack chosen' });
    expect(await figures(item, storeA._id, 'TK1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    expect(await figures(item, storeB._id, 'TK1')).toEqual({ quantity: 0, rate: 10, value: 0 });
    const t1Rows = await ledgerOfDoc(t1._id);
    expect(t1Rows).toHaveLength(4);
    expect(t1Rows.filter((r) => r.reversalOf)).toHaveLength(2);
    await expectConsistent('3: t1 cancelled');

    const t2 = await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 200 }] });
    const rowB = await rowOf(item, storeB._id, 'TK1');
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 150, unit: 'Kg', inventoryStock: String(rowB._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(await figures(item, storeB._id, 'TK1')).toEqual({ quantity: 50, rate: 10, value: 500 });
    await expectConsistent('3: t2 + 150 issued from B');

    const blocked = await A.post(`/inventory/stock-transfers/${t2._id}/cancel`, { reason: 'moved by mistake' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/Not enough stock of Transfer kraft: 50 Kg available/);
    expect((await A.ok.get(`/inventory/stock-transfers/${t2._id}`)).transferStatus).toBe('submitted');
    expect(await ledgerOfDoc(t2._id)).toHaveLength(2);
    expect(await figures(item, storeA._id, 'TK1')).toEqual({ quantity: 800, rate: 10, value: 8000 });
    expect(await figures(item, storeB._id, 'TK1')).toEqual({ quantity: 50, rate: 10, value: 500 });
    await expectConsistent('3: cancel refused');

    await A.ok.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'issued from the wrong bin' });
    await A.ok.post(`/inventory/stock-transfers/${t2._id}/cancel`, { reason: 'moved by mistake' });
    expect(await figures(item, storeA._id, 'TK1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    expect(await figures(item, storeB._id, 'TK1')).toEqual({ quantity: 0, rate: 10, value: 0 });
    // opening + t1 (2 + 2 reversals) + t2 (2 + 2) + issue (1 + 1) = 11 rows for the item
    expect(await ledgerOfItem(item)).toHaveLength(11);
    await expectConsistent('3: all undone');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('4. adjustments back and forth', () => {
  test('+50 posted → cancelled → −2000 (more than stock) refused at post, nothing moves', async () => {
    const item = 'Adjust glue';
    const row = await opening({ itemName: item, quantity: 1000, rate: 10, batch: 'AG1' });
    const line = (qty) => ({ itemType: 'other', itemName: item, inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'AG1', unit: 'Kg', adjustmentQty: qty });

    const plus = await A.ok.post('/inventory/adjustments', { adjustmentType: 'increase', reasonCode: 'found', reasonDescription: 'drums found behind the rack', items: [line(50)] });
    expect(plus.items[0]).toMatchObject({ systemQty: 1000, newQty: 1050, rate: 10 });
    expect((await A.ok.post(`/inventory/adjustments/${plus._id}/submit`)).adjustmentStatus).toBe('approved'); // 500 is under the approval threshold
    await A.ok.post(`/inventory/adjustments/${plus._id}/post`);
    expect(await figures(item, bin._id, 'AG1')).toEqual({ quantity: 1050, rate: 10, value: 10500 });
    expect(await ledgerOfDoc(plus._id)).toHaveLength(1);
    await expectConsistent('4: +50 posted');

    await A.ok.post(`/inventory/adjustments/${plus._id}/cancel`, { reason: 'counted twice' });
    expect(await figures(item, bin._id, 'AG1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    const plusRows = await ledgerOfDoc(plus._id);
    expect(plusRows.map((r) => [r.quantity, !!r.reversalOf])).toEqual([[50, false], [-50, true]]);
    await expectConsistent('4: +50 cancelled');

    const minus = await A.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'whole lot spoiled', items: [line(-2000)] });
    // Refused at create, or at post: either way nothing moves
    if (minus.status < 400) {
      const adj = minus.body.data;
      const submitted = await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
      if (submitted.adjustmentStatus === 'pending_approval') await B.ok.post(`/inventory/adjustments/${adj._id}/approve`);
      const post = await B.post(`/inventory/adjustments/${adj._id}/post`);
      expect(post.status).toBe(400);
      expect(post.body.message).toMatch(/Not enough stock of Adjust glue: 1000 Kg available/);
      expect((await A.ok.get(`/inventory/adjustments/${adj._id}`)).adjustmentStatus).toBe('approved');
      expect(await ledgerOfDoc(adj._id)).toHaveLength(0);
    } else {
      expect(minus.status).toBe(400);
    }
    expect(await figures(item, bin._id, 'AG1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    expect(await ledgerOfItem(item)).toHaveLength(3);
    await expectConsistent('4: −2000 refused');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('5. physical count while stock moves', () => {
  test('fixed: count 100 (system 90), then 5 issued, then the adjustment is generated → stock should end at 95 (count-time basis), not 100', async () => {
    const item = 'Count paper';
    const shelf = await fx.location({ fullName: 'BF count shelf' });
    const row = await opening({ itemName: item, quantity: 90, rate: 10, batch: 'CP1', location: shelf });
    const audit = await A.ok.post('/inventory/audits', { auditTitle: 'Count during movement', auditDate: today, auditType: 'spot', locations: [String(shelf._id)] });
    const init = await A.ok.post(`/inventory/audits/${audit._id}/initialize`);
    expect(init.items).toHaveLength(1);
    expect(init.items[0]).toMatchObject({ systemQty: 90 });
    await A.ok.post(`/inventory/audits/${audit._id}/start`);
    const counted = await A.ok.post(`/inventory/audits/${audit._id}/count/0`, { physicalQty: 100, remarks: '10 more on the shelf' });
    expect(counted.items[0]).toMatchObject({ physicalQty: 100, variance: 10 });
    await expectConsistent('5: counted');

    // After the count, before the review: 5 are issued to the press
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 5, unit: 'Kg', inventoryStock: String(row._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(await figures(item, shelf._id, 'CP1')).toEqual({ quantity: 85, rate: 10, value: 850 });
    await expectConsistent('5: 5 issued after the count');

    await A.ok.post(`/inventory/audits/${audit._id}/submit`);
    await B.ok.post(`/inventory/audits/${audit._id}/complete`, { remarks: 'reviewed' });
    const generated = await B.ok.post(`/inventory/audits/${audit._id}/generate-adjustments`);
    const adj = generated.adjustment;
    const observedLine = { systemQty: adj.items[0].systemQty, adjustmentQty: adj.items[0].adjustmentQty, newQty: adj.items[0].newQty };
    const submitted = await B.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    if (submitted.adjustmentStatus === 'pending_approval') await A.ok.post(`/inventory/adjustments/${adj._id}/approve`);
    await B.ok.post(`/inventory/adjustments/${adj._id}/post`);
    await expectConsistent('5: adjustment posted');
    // Expected (SAP freeze-book / ERPNext posting-time basis): the variance is measured against the book at the
    // count (90 → +10), so the shelf ends at 100 − 5 = 95
    expect({ line: observedLine, stock: await figures(item, shelf._id, 'CP1') })
      .toEqual({ line: { systemQty: 85, adjustmentQty: 10, newQty: 95 }, stock: { quantity: 95, rate: 10, value: 950 } });
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('6. quarantine goods held by an open purchase return', () => {
  // qb: the receipt's own quarantine row "QC-<GRN no>" (the supplier lot HB1 is the usable row)
  let item; let held; let q; let pr; let qb;
  beforeAll(async () => {
    item = 'Held board';
    const po = await sentPo({ itemName: item, quantity: 20, rate: 30 });
    const grn = await receive(po, { quantity: 20, rejected: 8, batch: 'HB1' });
    qb = `QC-${grn.grnNumber}`;
    q = await quarantineBin();
    held = await rowOf(item, q._id, qb);
    pr = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
  });

  test('setup: 8 in quarantine for an open return; a transfer that names the quarantine bin is refused', async () => {
    expect(pr).toBeTruthy();
    expect(await figures(item, q._id, qb)).toEqual({ quantity: 8, rate: 30, value: 240 });
    expect(await figures(item, bin._id, 'HB1')).toEqual({ quantity: 12, rate: 30, value: 360 });
    const named = await A.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(q._id), toLocation: String(bin._id), items: [{ inventoryStock: String(held._id), quantity: 8 }] });
    expect(named.status).toBe(400);
    expect(named.body.message).toMatch(/cannot be moved/);
    await expectConsistent('6: setup');
  });

  test('fixed: a plain transfer with NO source bin moves the quarantined goods of an open return into usable stock', async () => {
    const res = await A.post('/inventory/stock-transfers', { purpose: 'transfer', toLocation: String(bin._id), items: [{ inventoryStock: String(held._id), quantity: 8 }] });
    let submitStatus = null;
    if (res.status < 400) submitStatus = (await A.post(`/inventory/stock-transfers/${res.body.data._id}/submit`)).status;
    await expectConsistent('6: transfer without a source bin');
    const observed = {
      createStatus: res.status, submitStatus,
      quarantine: (await figures(item, q._id, qb)).quantity, usable: (await figures(item, bin._id, 'HB1')).quantity,
      returnStatus: (await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus,
    };
    expect(observed).toEqual({ createStatus: 400, submitStatus: null, quarantine: 8, usable: 12, returnStatus: pr.returnStatus });
  });

  test('fixed: a scrap with NO source bin scraps quarantined goods an open return still holds', async () => {
    // (Runs on whatever the previous test left: the held row is read again)
    const row = await rowOf(item, q._id, qb);
    const before = r2(row?.quantity);
    if (!(before > 0)) {
      // The previous bypass emptied quarantine: put the 8 back to try the scrap path on its own
      const back = await A.ok.get('/inventory/stock-transfers', { search: item });
      const moved = listOf(back).find((t) => t.transferStatus === 'submitted' && !t.fromLocation);
      if (moved) await A.ok.post(`/inventory/stock-transfers/${moved._id}/cancel`, { reason: 'undo the bypass for the next check' });
    }
    expect(await figures(item, q._id, qb)).toEqual({ quantity: 8, rate: 30, value: 240 });
    const res = await A.post('/inventory/stock-transfers', { purpose: 'scrap', reason: 'torn', items: [{ inventoryStock: String(held._id), quantity: 8 }] });
    let submitStatus = null;
    if (res.status < 400) submitStatus = (await A.post(`/inventory/stock-transfers/${res.body.data._id}/submit`)).status;
    await expectConsistent('6: scrap without a source bin');
    const observed = { createStatus: res.status, submitStatus, quarantine: (await figures(item, q._id, qb)).quantity };
    expect(observed).toEqual({ createStatus: 400, submitStatus: null, quarantine: 8 });
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('7. stock reserved for Job Card MRs drained by other documents', () => {
  /**
   * 100 in stock; MR1 (older) needs 80, MR2 needs 20: all 100 reserved, nothing free. Then `drain` takes 50.
   * Expected (a material issue already obeys it): refused, both reservations intact, MR2 can still issue its 20.
   */
  const run = async (tag, drain) => {
    const item = `Reserved ${tag}`;
    const row = await opening({ itemName: item, quantity: 100, rate: 10, batch: 'R1' });
    const { mr: mr1 } = await jcMr(item, 80);
    const { mr: mr2 } = await jcMr(item, 20);
    expect(await freeStock(item)).toEqual({ onHand: 100, reserved: 100, free: 0, holders: { [mr1.requisitionNo]: 80, [mr2.requisitionNo]: 20 } });
    // A direct issue of the same 50 is refused (the rule the other documents should follow)
    const direct = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 50, unit: 'Kg' }] });
    const refused = await A.post(`/inventory/material-issue/${direct._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Only 0 Kg of "Reserved .*" can be issued/);
    await expectConsistent(`7 ${tag}: reserved`);

    const drainStatus = await drain(item, row);
    await expectConsistent(`7 ${tag}: after the drain`);
    const fs = await freeStock(item);
    const plan1 = (await A.ok.get(`/inventory/material-requisition/${mr1._id}/rfq-plan`)).items[0];
    const mr2Issue = await issueFor(mr2, item, 20);
    const mr2Res = await A.post(`/inventory/material-issue/${mr2Issue._id}/issue`);
    await expectConsistent(`7 ${tag}: MR2 issue tried`);
    return {
      drainStatus, onHand: fs.onHand, reserved: fs.holders, mr1StillToBuy: plan1.need, mr2IssueStatus: mr2Res.status,
      mr2IssueMessage: mr2Res.status >= 400 ? mr2Res.body.message : null,
    };
  };
  const expected = (item, mr1No, mr2No) => ({ drainStatus: 400, onHand: 100, reserved: { [mr1No]: 80, [mr2No]: 20 }, mr1StillToBuy: 0, mr2IssueStatus: 200, mr2IssueMessage: null });
  const numbers = async (item) => {
    const mrs = await fx.models.MaterialRequisition.find({ 'items.itemName': item }).sort({ approvedAt: 1 }).lean();
    return mrs.map((m) => m.requisitionNo);
  };

  test('fixed: a scrap transfer takes 50 of fully reserved stock', async () => {
    const observed = await run('scrap', async (item, row) => {
      const t = await A.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(bin._id), reason: 'water damage', items: [{ inventoryStock: String(row._id), quantity: 50 }] });
      if (t.status >= 400) return t.status;
      return (await A.post(`/inventory/stock-transfers/${t.body.data._id}/submit`)).status;
    });
    const [n1, n2] = await numbers('Reserved scrap');
    expect(observed).toEqual(expected('Reserved scrap', n1, n2));
  });

  test('fixed: a plain transfer into a scrap-type bin takes 50 of fully reserved stock', async () => {
    const scrapBin = await fx.location({ fullName: 'BF scrap yard', locationType: 'scrap' });
    const observed = await run('to scrap bin', async (item, row) => {
      const t = await A.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(bin._id), toLocation: String(scrapBin._id), items: [{ inventoryStock: String(row._id), quantity: 50 }] });
      if (t.status >= 400) return t.status;
      return (await A.post(`/inventory/stock-transfers/${t.body.data._id}/submit`)).status;
    });
    const [n1, n2] = await numbers('Reserved to scrap bin');
    expect(observed).toEqual(expected('Reserved to scrap bin', n1, n2));
  });

  test('fixed: a stock adjustment −50 takes 50 of fully reserved stock', async () => {
    const observed = await run('adjustment', async (item, row) => {
      const adj = await A.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'rats', items: [{ itemType: 'other', itemName: item, inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'R1', unit: 'Kg', adjustmentQty: -50 }] });
      if (adj.status >= 400) return adj.status;
      const s = await A.ok.post(`/inventory/adjustments/${adj.body.data._id}/submit`);
      if (s.adjustmentStatus === 'pending_approval') await B.ok.post(`/inventory/adjustments/${adj.body.data._id}/approve`);
      return (await A.post(`/inventory/adjustments/${adj.body.data._id}/post`)).status;
    });
    const [n1, n2] = await numbers('Reserved adjustment');
    expect(observed).toEqual(expected('Reserved adjustment', n1, n2));
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('8. concurrent issues', () => {
  const ok = (r) => r.status < 400;

  test('MR-A and MR-B (100 each) confirmed at the same moment against 100 in stock: MR-A (older) gets it, MR-B is refused, no negative stock', async () => {
    const item = 'Race board';
    await opening({ itemName: item, quantity: 100, rate: 20, batch: 'RB1' });
    const { mr: a } = await jcMr(item, 100);
    const { mr: b } = await jcMr(item, 100);
    expect(await freeStock(item)).toEqual({ onHand: 100, reserved: 100, free: 0, holders: { [a.requisitionNo]: 100 } });
    const ia = await issueFor(a, item, 100);
    const ib = await issueFor(b, item, 100);
    const [ra, rb] = await Promise.all([A.post(`/inventory/material-issue/${ia._id}/issue`), B.post(`/inventory/material-issue/${ib._id}/issue`)]);
    [ra, rb].forEach((r) => expect(r.status).toBeLessThan(500));
    expect([ok(ra), ok(rb)]).toEqual([true, false]);
    expect(rb.body.message).toMatch(new RegExp(`Only 0 Kg of "Race board" can be issued for ${b.requisitionNo}`));
    expect(await figures(item, bin._id, 'RB1')).toEqual({ quantity: 0, rate: 20, value: 0 });
    expect((await A.ok.get(`/inventory/material-issue/${ib._id}`)).issueStatus).toBe('draft');
    expect(await ledgerOfDoc(ib._id)).toHaveLength(0);
    expect((await mrOf(a)).items[0].issuedQty).toBe(100);
    expect((await mrOf(b)).items[0].issuedQty).toBe(0);
    await expectConsistent('8: MR-A vs MR-B');
  });

  test('two direct issues of the 50 free (another 50 reserved for an MR) at the same moment: one wins, the reservation stays whole', async () => {
    const item = 'Race film';
    await opening({ itemName: item, quantity: 100, rate: 5, batch: 'RF1' });
    const { mr } = await jcMr(item, 50);
    expect(await freeStock(item)).toEqual({ onHand: 100, reserved: 50, free: 50, holders: { [mr.requisitionNo]: 50 } });
    const d1 = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 50, unit: 'Kg' }] });
    const d2 = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 50, unit: 'Kg' }] });
    const res = await Promise.all([A.post(`/inventory/material-issue/${d1._id}/issue`), B.post(`/inventory/material-issue/${d2._id}/issue`)]);
    res.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(res.filter(ok)).toHaveLength(1);
    expect(await figures(item, bin._id, 'RF1')).toEqual({ quantity: 50, rate: 5, value: 250 });
    expect(await freeStock(item)).toEqual({ onHand: 50, reserved: 50, free: 0, holders: { [mr.requisitionNo]: 50 } });
    await expectConsistent('8: two direct issues');
    // The MR still issues its 50
    const own = await issueFor(mr, item, 50);
    await A.ok.post(`/inventory/material-issue/${own._id}/issue`);
    expect(await figures(item, bin._id, 'RF1')).toEqual({ quantity: 0, rate: 5, value: 0 });
    await expectConsistent('8: MR issued its reservation');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('9. issue in Ream of paper stocked in Sheets', () => {
  test('3 Ream = 1500 Sheets over two lots (FIFO, value per lot rate); return in Ream to the newest lot; cancel refused after a return', async () => {
    const paper = await Paper.create({ quality: 'BF Maplitho', gsm: 70, stockUom: 'Sheets', unitPerPacking: 500, purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
    const name = 'BF Maplitho';
    const p1 = await opening({ itemName: name, item: paper._id, itemModel: 'Paper', itemType: 'paper', quantity: 1000, rate: 2, unit: 'Sheets', batch: 'P1' });
    const p2 = await opening({ itemName: name, item: paper._id, itemModel: 'Paper', itemType: 'paper', quantity: 1000, rate: 3, unit: 'Sheets', batch: 'P2' });
    const { mr } = await jcMr(name, 4, { unit: 'Ream', itemType: 'paper', item: paper._id, itemModel: 'Paper' });
    expect((await mrOf(mr)).items[0]).toMatchObject({ unit: 'Ream', stockUom: 'Sheets', conversionFactor: 500 });
    // Reservation in the stock unit: 4 Ream = 2000 Sheets
    expect(await freeStock(name, 'paper', paper._id)).toMatchObject({ onHand: 2000, reserved: 2000, free: 0 });
    await expectConsistent('9: lots and MR');

    const line = (qty, unit = 'Ream') => ({ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: name, issuedQty: qty, unit, mrItemIndex: 0 });
    const issue = await issueDraft({ materialRequisition: mr._id, items: [line(3)] });
    expect(issue.items[0]).toMatchObject({ conversionFactor: 500, stockQty: 1500, stockUom: 'Sheets' });
    const done = await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(done.items[0].stockAllocations.map((a) => [String(a.inventoryStock), a.quantity])).toEqual([[String(p1._id), 1000], [String(p2._id), 500]]);
    expect(r2(done.items[0].amount)).toBe(3500);
    expect(await figures(name, bin._id, 'P1')).toEqual({ quantity: 0, rate: 2, value: 0 });
    expect(await figures(name, bin._id, 'P2')).toEqual({ quantity: 500, rate: 3, value: 1500 });
    expect((await ledgerOfDoc(issue._id)).map((r) => [r.batchNumber, r.quantity, r.unit])).toEqual([['P1', -1000, 'Sheets'], ['P2', -500, 'Sheets']]);
    expect((await mrOf(mr)).items[0].issuedQty).toBe(3);
    expect(await freeStock(name, 'paper', paper._id)).toMatchObject({ onHand: 500, reserved: 500, free: 0 });
    await expectConsistent('9: 3 Ream issued');

    // 1 Ream back: 500 Sheets into P2 (the newest lot taken) at its rate
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 1, reason: 'job ran short' });
    expect(await figures(name, bin._id, 'P2')).toEqual({ quantity: 1000, rate: 3, value: 3000 });
    expect(await figures(name, bin._id, 'P1')).toEqual({ quantity: 0, rate: 2, value: 0 });
    expect((await mrOf(mr)).items[0].issuedQty).toBe(2);
    expect((await A.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'wrong paper' })).status).toBe(400);
    await expectConsistent('9: 1 Ream returned');

    // 0.5 Ream more (250 Sheets) back: P2 is full again (500 out, 500 back), so it goes to P1
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 0.5, reason: 'half ream unused' });
    expect(await figures(name, bin._id, 'P1')).toEqual({ quantity: 250, rate: 2, value: 500 });
    expect((await mrOf(mr)).items[0].issuedQty).toBe(1.5);
    // 2.5 Ream left on the MR: 3 refused in Ream; 1250 Sheets fit exactly
    const over = await A.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr._id, items: [line(3)] });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/only 2.5 Ream left to issue, 3 requested/);
    const sheets = await issueDraft({ materialRequisition: mr._id, items: [line(1250, 'Sheets')] });
    await A.ok.post(`/inventory/material-issue/${sheets._id}/issue`);
    expect(await totalOf(name)).toBe(0);
    expect(await mrOf(mr)).toMatchObject({ mrStatus: 'fulfilled', items: [expect.objectContaining({ issuedQty: 4 })] });
    await expectConsistent('9: rest issued in Sheets');
  });
});
