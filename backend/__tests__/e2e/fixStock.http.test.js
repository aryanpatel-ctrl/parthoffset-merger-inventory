/**
 * Stock fixes of 2026-10-24, end to end through the HTTP API (figures and expectConsistent after every step):
 *   1. a physical count is adjusted against the books AT THE COUNT (recount, a row the books had empty, an old count)
 *   2. reserved stock is protected on every outflow (adjustment cancel, release cancel, transfer into a held bin)
 *   3. two issues taking DIFFERENT lots of one item at the same moment cannot both eat a reservation (per-item lock)
 *   4. a return from the floor can be cancelled while its goods are in stock; then the issue can be cancelled
 *   5. bins: no delete / type change while they hold stock; the quarantine bin is made once under a race
 *   6. a closed MR keeps the goods its own PO delivered (and still issues them)
 *   7. issue cost from the ledger; a return comes back at the rate it was issued
 *   8. a transfer carries the lot's age into an empty row
 *   9. quarantine held by a return in a purchase unit (Ream) against stock in Sheets
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { InventoryStock, InventoryLocation, InventoryTransaction, InventoryAudit } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let buyer; let A; let B; let supplier; let bin;

const rowOf = (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, batchNumber: batch || null, status: 1 }).lean();
const figures = async (name, locationId, batch) => {
  const r = await rowOf(name, locationId, batch);
  return r ? { quantity: r2(r.quantity), rate: r2(r.rate), value: r2(r.value) } : { quantity: 0, rate: 0, value: 0 };
};
const ledgerOfDoc = (referenceId) => InventoryTransaction.find({ referenceId }).sort({ createdAt: 1, _id: 1 }).lean();
const opening = async ({ itemName, quantity, rate, unit = 'Kg', batch, location = bin, date }) => {
  const { stock } = await withTransaction((s) => ledger.postStockMovement({
    itemType: 'other', itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING', postingDate: date, allowBackdate: true,
    idempotencyKey: `opening:${itemName}:${batch}:${location._id}:${Math.random()}`, userId: buyer._id, remarks: 'opening stock for the test',
  }, s));
  return stock;
};
const jcMr = async (itemName, quantity) => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await A.ok.post('/inventory/material-requisition', {
    requestingDepartment: 'production', requiredDate: day(10), origin: 'job_card', jobCard: String(jc._id),
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return mr;
};
const freeStock = async (itemName) => {
  const f = await A.ok.get('/inventory/material-requisition/free-stock', { itemType: 'other', itemName });
  return { onHand: r2(f.onHand), reserved: r2(f.reserved), free: r2(f.free), holders: Object.fromEntries((f.reservedFor || []).map((h) => [h.requisitionNo, r2(h.qty)])) };
};
const issueDraft = (body) => A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, ...body });
const issueFor = (mr, itemName, qty) => issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName, issuedQty: qty, unit: 'Kg', mrItemIndex: 0 }] });
const transfer = async (body) => {
  const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', ...body });
  return A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
};
const postAdjustment = async (body) => {
  const adj = await A.ok.post('/inventory/adjustments', body);
  const s = await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
  if (s.adjustmentStatus === 'pending_approval') await B.ok.post(`/inventory/adjustments/${adj._id}/approve`);
  return { adj, res: await A.post(`/inventory/adjustments/${adj._id}/post`) };
};
const sentPo = async ({ mr, itemName, quantity, rate = 10, unit = 'Kg', extra = {} }) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), ...(mr ? { materialRequisition: mr._id } : {}), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity, unit, rate, ...(mr ? { mrItemIndex: 0 } : {}), ...extra }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const receive = async (po, { quantity, rejected = 0, batch, location = bin }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(location._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};
const auditOf = async (shelf, title = 'Count') => {
  const audit = await A.ok.post('/inventory/audits', { auditTitle: title, auditDate: today, auditType: 'spot', locations: [String(shelf._id)] });
  const init = await A.ok.post(`/inventory/audits/${audit._id}/initialize`);
  await A.ok.post(`/inventory/audits/${audit._id}/start`);
  return { id: audit._id, items: init.items };
};
const finishAudit = async (id) => {
  await A.ok.post(`/inventory/audits/${id}/submit`);
  await B.ok.post(`/inventory/audits/${id}/complete`, { remarks: 'reviewed' });
  return B.post(`/inventory/audits/${id}/generate-adjustments`);
};

beforeAll(async () => {
  buyer = await makeUser({ name: 'Store', superAdmin: true });
  A = api(buyer);
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Fix Stock Mills', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location({ fullName: 'Main Store - FX - 1' });
});

// ------------------------------------------------------------------------------------------------------------------
describe('1. count basis = the books at the count', () => {
  test('recount after a receipt: the recount is measured against the books at the recount; a later issue stays', async () => {
    const shelf = await fx.location({ fullName: 'FX count shelf 1' });
    const row = await opening({ itemName: 'Count card', quantity: 50, rate: 4, batch: 'CC1', location: shelf });
    const { id } = await auditOf(shelf);
    // Counted 48 (books 50): −2
    const c = await A.ok.post(`/inventory/audits/${id}/count/0`, { physicalQty: 48 });
    expect(c.items[0]).toMatchObject({ systemQtyAtCount: 50, variance: -2, bookQtyAtCount: 50, currentQty: 50, outdated: false });
    // 10 more arrive, then the recount finds 59 (books 60 at the recount): −1
    await opening({ itemName: 'Count card', quantity: 10, rate: 4, batch: 'CC1', location: shelf });
    const rc = await A.ok.post(`/inventory/audits/${id}/recount/0`, { recountQty: 59 });
    expect(rc.items[0]).toMatchObject({ systemQtyAtCount: 50, systemQtyAtRecount: 60, recountQty: 59, variance: -1, bookQtyAtCount: 60, outdated: false });
    // 3 issued after the recount: they stay issued
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Count card', issuedQty: 3, unit: 'Kg', inventoryStock: String(row._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect((await A.ok.get(`/inventory/audits/${id}`)).items[0]).toMatchObject({ currentQty: 57, movedSinceCount: -3, outdated: true });
    const gen = await finishAudit(id);
    expect(gen.status).toBe(200);
    const { adjustment, outdatedLines } = gen.body.data;
    expect(adjustment.items[0]).toMatchObject({ systemQty: 57, adjustmentQty: -1, newQty: 56 });
    expect(adjustment.items[0].remarks).toMatch(/counted 59 Kg against 60 in the books at the count; -3 moved since the count, 57 now/);
    expect(outdatedLines).toEqual([expect.objectContaining({ itemName: 'Count card', bookQtyAtCount: 60, currentQty: 57 })]);
    await A.ok.post(`/inventory/adjustments/${adjustment._id}/submit`);
    await B.ok.post(`/inventory/adjustments/${adjustment._id}/post`);
    expect(await figures('Count card', shelf._id, 'CC1')).toEqual({ quantity: 56, rate: 4, value: 224 });
    await expectConsistent('1: recount basis');
  });

  test('a row empty in the books found with goods; movements cancel out; a count from before the snapshot uses the stock now', async () => {
    const shelf = await fx.location({ fullName: 'FX count shelf 2' });
    const empty = await opening({ itemName: 'Count empty', quantity: 2, rate: 7, batch: 'CE1', location: shelf });
    const used = await issueDraft({ items: [{ itemType: 'other', itemName: 'Count empty', issuedQty: 2, unit: 'Kg', inventoryStock: String(empty._id) }] });
    await A.ok.post(`/inventory/material-issue/${used._id}/issue`);
    await opening({ itemName: 'Count old', quantity: 30, rate: 2, batch: 'CO1', location: shelf });
    const { id, items } = await auditOf(shelf);
    const e = items.findIndex((i) => i.itemName === 'Count empty');
    const o = items.findIndex((i) => i.itemName === 'Count old');
    await A.ok.post(`/inventory/audits/${id}/bulk-count`, { counts: [{ itemIndex: e, physicalQty: 1 }, { itemIndex: o, physicalQty: 28 }] });
    // A count entered before the count-time snapshot existed (as on the live data): no book quantity at the count
    await InventoryAudit.updateOne({ _id: id }, { $set: { [`items.${o}.systemQtyAtCount`]: null } });
    const oldRow = await rowOf('Count old', shelf._id, 'CO1');
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Count old', issuedQty: 4, unit: 'Kg', inventoryStock: String(oldRow._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    const gen = await finishAudit(id);
    const line = (name) => gen.body.data.adjustment.items.find((i) => i.itemName === name);
    expect(line('Count empty')).toMatchObject({ systemQty: 0, adjustmentQty: 1, newQty: 1, rate: 7 });
    // The old count is absolute against the stock now (the rule it was entered under): 26 → 28
    expect(line('Count old')).toMatchObject({ systemQty: 26, adjustmentQty: 2, newQty: 28 });
    expect(line('Count old').remarks).toMatch(/before count-time snapshots/);
    expect(gen.body.data.outdatedLines).toEqual([]);
    await expectConsistent('1: empty row and old count');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('2. reserved stock on the other outflows', () => {
  test('cancelling a posted increase that MRs now hold is refused; a transfer into a scrap bin is refused outright', async () => {
    const item = 'Guard ink';
    const row = await opening({ itemName: item, quantity: 60, rate: 10, batch: 'GI1' });
    const { res: plus } = await postAdjustment({ adjustmentType: 'increase', reasonCode: 'found', reasonDescription: 'drums found', items: [{ itemType: 'other', itemName: item, inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'GI1', unit: 'Kg', adjustmentQty: 40 }] });
    expect(plus.status).toBe(200);
    const mr = await jcMr(item, 80);
    expect(await freeStock(item)).toEqual({ onHand: 100, reserved: 80, free: 20, holders: { [mr.requisitionNo]: 80 } });
    const cancel = await A.post(`/inventory/adjustments/${plus.body.data._id}/cancel`, { reason: 'counted twice' });
    expect(cancel.status).toBe(400);
    expect(cancel.body.message).toMatch(new RegExp(`only 20 Kg of "${item}" can be taken out by the cancel, 40 Kg asked: 80 Kg is reserved for ${mr.requisitionNo}`));
    expect((await A.ok.get(`/inventory/adjustments/${plus.body.data._id}`)).adjustmentStatus).toBe('posted');
    expect(await figures(item, bin._id, 'GI1')).toEqual({ quantity: 100, rate: 10, value: 1000 });

    const scrapYard = await fx.location({ fullName: 'FX scrap yard', locationType: 'scrap' });
    const into = await A.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(bin._id), toLocation: String(scrapYard._id), items: [{ inventoryStock: String(row._id), quantity: 5 }] });
    expect(into.status).toBe(400);
    expect(into.body.message).toMatch(/cannot be moved into a scrap bin/);
    // A decrease of the free 20 is fine; one more is not
    const { res: minus } = await postAdjustment({ adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'spilt', items: [{ itemType: 'other', itemName: item, inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'GI1', unit: 'Kg', adjustmentQty: -20 }] });
    expect(minus.status).toBe(200);
    const { res: more } = await postAdjustment({ adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'spilt', items: [{ itemType: 'other', itemName: item, inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'GI1', unit: 'Kg', adjustmentQty: -1 }] });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/reserved for/);
    expect(await freeStock(item)).toEqual({ onHand: 80, reserved: 80, free: 0, holders: { [mr.requisitionNo]: 80 } });
    await expectConsistent('2: adjustments around a reservation');
  });

  test('a transfer draft saved before the per-row checks (no source bin, quarantine row) is refused at submit', async () => {
    const q = await require('../../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
    const qRow = await opening({ itemName: 'Guard reject', quantity: 5, rate: 3, batch: 'GR1', location: q });
    const doc = await fx.models.StockTransfer.create({
      transferNumber: `ST-OLD-${Date.now()}`, purpose: 'transfer', toLocation: bin._id, toLocationName: bin.fullName, transferStatus: 'draft', docstatus: 0, status: 1,
      items: [{ inventoryStock: qRow._id, itemType: 'other', itemName: 'Guard reject', batchNumber: 'GR1', unit: 'Kg', quantity: 5, rate: 3 }], createdBy: buyer._id,
    });
    const res = await A.post(`/inventory/stock-transfers/${doc._id}/submit`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Goods in a quarantine bin cannot be moved/);
    expect(await figures('Guard reject', q._id, 'GR1')).toEqual({ quantity: 5, rate: 3, value: 15 });
    expect(await ledgerOfDoc(doc._id)).toHaveLength(0);
    await expectConsistent('2: old draft refused');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('3. write skew between two lots', () => {
  test('two direct issues of 50, from different lots, at the same moment, with 50 of the 100 reserved: one wins', async () => {
    const item = 'Skew board';
    const l1 = await opening({ itemName: item, quantity: 50, rate: 10, batch: 'SK1' });
    const l2 = await opening({ itemName: item, quantity: 50, rate: 10, batch: 'SK2' });
    const mr = await jcMr(item, 50);
    expect(await freeStock(item)).toEqual({ onHand: 100, reserved: 50, free: 50, holders: { [mr.requisitionNo]: 50 } });
    const d1 = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 50, unit: 'Kg', inventoryStock: String(l1._id) }] });
    const d2 = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 50, unit: 'Kg', inventoryStock: String(l2._id) }] });
    const res = await Promise.all([A.post(`/inventory/material-issue/${d1._id}/issue`), B.post(`/inventory/material-issue/${d2._id}/issue`)]);
    res.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(res.filter((r) => r.status < 400)).toHaveLength(1);
    expect(res.find((r) => r.status >= 400).body.message).toMatch(/Only 0 Kg of "Skew board" can be issued/);
    expect(await freeStock(item)).toEqual({ onHand: 50, reserved: 50, free: 0, holders: { [mr.requisitionNo]: 50 } });
    await expectConsistent('3: one issue won');
  });

  test('a scrap and an issue of the same item at the same moment cannot both take the free stock', async () => {
    const item = 'Skew film';
    const l1 = await opening({ itemName: item, quantity: 30, rate: 5, batch: 'SF1' });
    const l2 = await opening({ itemName: item, quantity: 30, rate: 5, batch: 'SF2' });
    await jcMr(item, 30);
    const scrap = await A.ok.post('/inventory/stock-transfers', { purpose: 'scrap', reason: 'torn rolls', items: [{ inventoryStock: String(l1._id), quantity: 30 }] });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 30, unit: 'Kg', inventoryStock: String(l2._id) }] });
    const res = await Promise.all([A.post(`/inventory/stock-transfers/${scrap._id}/submit`), B.post(`/inventory/material-issue/${issue._id}/issue`)]);
    res.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(res.filter((r) => r.status < 400)).toHaveLength(1);
    expect((await freeStock(item)).reserved).toBe(30);
    await expectConsistent('3: scrap vs issue');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('4. cancel a return from the floor', () => {
  test('return 150 → cancel it → cancel twice refused → issue cancel works; a used return cannot be cancelled', async () => {
    const item = 'Undo board';
    const lot = await opening({ itemName: item, quantity: 1000, rate: 10, batch: 'UB1' });
    const mr = await jcMr(item, 400);
    const issue = await issueFor(mr, item, 400);
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 150, reason: 'job ran short' });
    expect(await figures(item, bin._id, 'UB1')).toEqual({ quantity: 750, rate: 10, value: 7500 });

    expect((await A.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'no' })).status).toBe(400);
    expect((await A.post(`/inventory/material-issue/${issue._id}/returns/3/cancel`, { reason: 'wrong return' })).status).toBe(400);
    const undone = await A.ok.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'keyed against the wrong issue' });
    expect(undone).toMatchObject({ issueStatus: 'issued', items: [expect.objectContaining({ issuedQty: 400, returnedQty: 0 })] });
    expect(undone.returns[0]).toMatchObject({ returnedQty: 150, cancelled: true, cancelReason: expect.stringMatching(/keyed against the wrong issue/) });
    expect(undone.remarks).toMatch(/Return 1 cancelled \(150 Kg of Undo board\)/);
    expect(await figures(item, bin._id, 'UB1')).toEqual({ quantity: 600, rate: 10, value: 6000 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].issuedQty).toBe(400);
    expect((await fx.ledgerOf(lot._id)).map((r) => [r.quantity, !!r.isCancelled, !!r.reversalOf])).toEqual([[1000, false, false], [-400, false, false], [150, true, false], [-150, true, true]]);
    expect((await A.ok.get(`/inventory/material-issue/${issue._id}`)).returns[0].cancelled).toBe(true);
    const twice = await A.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'keyed against the wrong issue' });
    expect(twice.status).toBe(400);
    expect(twice.body.message).toMatch(/already cancelled/);
    await expectConsistent('4: return cancelled');

    // A new return after the cancel gets its own rows (no key collision with the cancelled one)
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 50, reason: 'really came back' });
    expect(await figures(item, bin._id, 'UB1')).toEqual({ quantity: 650, rate: 10, value: 6500 });
    expect((await A.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'wrong job' })).body.message).toMatch(/Cancel those returns first/);
    await A.ok.post(`/inventory/material-issue/${issue._id}/returns/1/cancel`, { reason: 'that one too' });
    const cancelled = await A.ok.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'issued to the wrong job' });
    expect(cancelled.issueStatus).toBe('cancelled');
    expect(await figures(item, bin._id, 'UB1')).toEqual({ quantity: 1000, rate: 10, value: 10000 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].issuedQty).toBe(0);
    await expectConsistent('4: issue cancelled after its returns');
  });

  test('a return whose goods were issued again, or are now kept for another MR, cannot be cancelled', async () => {
    const item = 'Undo film';
    await opening({ itemName: item, quantity: 100, rate: 6, batch: 'UF1' });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 100, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 40, reason: 'left over' });
    // The 40 are now reserved for a Job Card MR: they do not go back to the floor
    const mr = await jcMr(item, 40);
    const kept = await A.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'return booked twice' });
    expect(kept.status).toBe(400);
    expect(kept.body.message).toMatch(new RegExp(`reserved for ${mr.requisitionNo}`));
    // Issued to that MR: gone from stock, so the return cannot be undone either
    const own = await issueFor(mr, item, 40);
    await A.ok.post(`/inventory/material-issue/${own._id}/issue`);
    const used = await A.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'return booked twice' });
    expect(used.status).toBe(400);
    expect(used.body.message).toMatch(/already used/);
    expect((await A.ok.get(`/inventory/material-issue/${issue._id}`)).returns[0].cancelled).toBe(false);
    await expectConsistent('4: used return kept');
  });

  test('a return to quarantine can be cancelled; the goods leave quarantine', async () => {
    const item = 'Undo varnish';
    await opening({ itemName: item, quantity: 20, rate: 40, batch: 'UV1' });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 10, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 4, returnTo: 'quarantine', reason: 'skin at the press' });
    const q = await InventoryLocation.findOne({ locationType: 'quarantine' }).sort({ createdAt: 1 }).lean();
    expect(await figures(item, q._id, 'UV1')).toEqual({ quantity: 4, rate: 40, value: 160 });
    const undone = await A.ok.post(`/inventory/material-issue/${issue._id}/returns/0/cancel`, { reason: 'was not rejected' });
    expect(undone).toMatchObject({ issueStatus: 'issued', items: [expect.objectContaining({ returnedQty: 0 })] });
    expect(undone.items[0].stockAllocations[0].returnedQty).toBe(0);
    expect(await figures(item, q._id, 'UV1')).toEqual({ quantity: 0, rate: 40, value: 0 });
    await A.ok.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'issued in error' });
    expect(await figures(item, bin._id, 'UV1')).toEqual({ quantity: 20, rate: 40, value: 800 });
    await expectConsistent('4: quarantine return cancelled');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('5. bins', () => {
  test('a bin with stock cannot be deleted or change type; an empty one can', async () => {
    const full = await fx.location({ fullName: 'FX full bin' });
    await opening({ itemName: 'Bin paper', quantity: 3, rate: 1, location: full });
    const del = await A.delete(`/inventory/locations/${full._id}`);
    expect(del.status).toBe(400);
    expect(del.body.message).toMatch(/holds stock \(1 row: Bin paper 3 Kg\); it cannot be deleted/);
    const retype = await A.put(`/inventory/locations/${full._id}`, { locationType: 'scrap' });
    expect(retype.status).toBe(400);
    expect(retype.body.message).toMatch(/cannot be changed from warehouse to scrap/);
    expect((await A.put(`/inventory/locations/${full._id}`, { status: 2 })).status).toBe(400);
    expect(await InventoryLocation.findById(full._id).lean()).toMatchObject({ status: 1, locationType: 'warehouse' });
    // Same type again and other fields: fine
    expect((await A.put(`/inventory/locations/${full._id}`, { locationType: 'warehouse', capacity: 10 })).status).toBe(200);
    const empty = await fx.location({ fullName: 'FX empty bin' });
    expect((await A.put(`/inventory/locations/${empty._id}`, { locationType: 'production' })).status).toBe(200);
    expect((await A.delete(`/inventory/locations/${empty._id}`)).status).toBe(200);
  });

  test('the quarantine bin is created once when two requests need it at the same moment', async () => {
    await InventoryLocation.deleteMany({ locationType: 'quarantine' });
    await InventoryLocation.deleteMany({ locationCode: 'QUAR' });
    const svc = require('../../modules/inventory/services/inventoryLocation.service');
    const bins = await Promise.all([1, 2, 3].map(() => withTransaction((s) => svc.ensureQuarantine(s))));
    expect(new Set(bins.map((b) => String(b._id))).size).toBe(1);
    expect(await InventoryLocation.countDocuments({ locationType: 'quarantine' })).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('6. a closed MR', () => {
  test('keeps what its own PO delivered (reserved, issuable), takes no share of other stock', async () => {
    const item = 'Closed board';
    await opening({ itemName: item, quantity: 10, rate: 10, batch: 'CL0' });
    const mr = await jcMr(item, 40);
    const po = await sentPo({ mr, itemName: item, quantity: 30, rate: 12 });
    await receive(po, { quantity: 30, batch: 'CL1' });
    expect(await freeStock(item)).toEqual({ onHand: 40, reserved: 40, free: 0, holders: { [mr.requisitionNo]: 40 } });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job reduced by the customer' });
    // The 30 its PO delivered stay with it; the 10 from stock are free again
    expect(await freeStock(item)).toEqual({ onHand: 40, reserved: 30, free: 10, holders: { [mr.requisitionNo]: 30 } });
    const direct = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 11, unit: 'Kg' }] });
    expect((await A.post(`/inventory/material-issue/${direct._id}/issue`)).body.message).toMatch(new RegExp(`Only 10 Kg of "${item}" can be issued\\. 30 Kg is reserved for ${mr.requisitionNo}`));
    const own = await issueFor(mr, item, 30);
    await A.ok.post(`/inventory/material-issue/${own._id}/issue`);
    expect(await freeStock(item)).toEqual({ onHand: 10, reserved: 0, free: 10, holders: {} });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('closed');
    await expectConsistent('6: closed MR issued its own goods');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('7. issue cost', () => {
  test('a lot chosen on the draft is costed at its rate at confirm; a return comes back at the issued rate', async () => {
    const item = 'Cost ink';
    const lot = await opening({ itemName: item, quantity: 10, rate: 10, batch: 'CI1' });
    const draft = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 5, unit: 'Kg', inventoryStock: String(lot._id) }] });
    expect(draft.items[0].rate).toBe(10);
    // 10 more at 20 into the same lot before the confirm: moving average 15
    await opening({ itemName: item, quantity: 10, rate: 20, batch: 'CI1' });
    const done = await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
    expect(done.items[0]).toMatchObject({ rate: 15, amount: 75 });
    expect((await ledgerOfDoc(draft._id))[0]).toMatchObject({ quantity: -5, rate: 15 });
    // 15 more at 30: lot 30 Kg at 22.5; 2 come back at the 15 they left with
    await opening({ itemName: item, quantity: 15, rate: 30, batch: 'CI1' });
    expect(await figures(item, bin._id, 'CI1')).toEqual({ quantity: 30, rate: 22.5, value: 675 });
    await A.ok.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 2, reason: 'left over' });
    const back = (await ledgerOfDoc(draft._id)).find((r) => r.quantity === 2);
    expect(back).toMatchObject({ rate: 15, value: 30 });
    expect(await figures(item, bin._id, 'CI1')).toEqual({ quantity: 32, rate: 22.03, value: 705 });
    await expectConsistent('7: costs');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('8. stock age', () => {
  test('a transfer into an empty row (one that held older goods) carries the source lot\'s first receipt', async () => {
    const item = 'Aged paper';
    const storeA = await fx.location({ fullName: 'FX age A' });
    const storeB = await fx.location({ fullName: 'FX age B' });
    const old = await opening({ itemName: item, quantity: 20, rate: 5, batch: 'AP1', location: storeA, date: new Date(Date.now() - 90 * 864e5) });
    const firstIn = (await InventoryStock.findById(old._id).lean()).firstInDate;
    expect(Date.now() - new Date(firstIn).getTime()).toBeGreaterThan(80 * 864e5);
    // Store B had the batch 200 days ago, now empty: its stale date must not stick either
    const stale = await opening({ itemName: item, quantity: 1, rate: 5, batch: 'AP1', location: storeB, date: new Date(Date.now() - 200 * 864e5) });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: item, issuedQty: 1, unit: 'Kg', inventoryStock: String(stale._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(old._id), quantity: 8 }] });
    const moved = await InventoryStock.findById(stale._id).lean();
    expect(moved.quantity).toBe(8);
    expect(new Date(moved.firstInDate).getTime()).toBe(new Date(firstIn).getTime());
    await expectConsistent('8: age carried');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('9. quarantine held in a purchase unit', () => {
  test('a return of 2 Ream holds 1000 Sheets of the quarantine row (not 2)', async () => {
    const { returnsHolding } = require('../../modules/inventory/services/stockTransfer.service');
    const q = await require('../../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
    const grn = await fx.models.GRN.collection.insertOne({ items: [{ batchNumber: 'RM1', unit: 'Ream', stockUom: 'Sheets', conversionFactor: 500 }] });
    await fx.models.PurchaseReturn.collection.insertOne({
      returnNumber: 'PR-UNIT-1', grn: grn.insertedId, status: 1, returnStatus: 'draft', dispatchDate: null,
      items: [{ itemType: 'other', itemName: 'Ream paper', unit: 'Ream', returnQty: 2, retestQty: 0, grnItemIndex: 0 }],
    });
    const row = { itemType: 'other', itemName: 'Ream paper', batchNumber: 'RM1', unit: 'Sheets', location: q._id, quantity: 1200 };
    expect(await returnsHolding(row)).toEqual([expect.objectContaining({ returnNumber: 'PR-UNIT-1', qty: 1000 })]);
    // A row kept in the return's own unit counts as is
    expect(await returnsHolding({ ...row, unit: 'Ream' })).toEqual([expect.objectContaining({ qty: 2 })]);
  });
});
