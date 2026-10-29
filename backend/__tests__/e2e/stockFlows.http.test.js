/**
 * Stock side, end to end through the HTTP API, forward and backward, with the live figures checked after every
 * step (stock rows per bin and batch, quarantine, ledger, reservations, document statuses):
 *   1. gate entry → GRN (one GRN per gate entry, released again when the GRN goes)
 *   2. stock transfers: putaway, bin-to-bin split of a batch, quarantine release, scrap, cancel, races
 *   3. physical audit: several bins, bulk count, recount, zero count, variance figures, cancel, adjustments
 *   4. material issue: FEFO over lots, expired lot skipped, returns to stock / quarantine, MR figures, amend
 *   5. Job Card side effects through the outbox (retry, run twice, out-of-order)
 *   6. reservations for competing Job Card MRs
 *   7. period lock / back-dating
 *   8. concurrency on stock documents
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { InventoryStock, InventoryLocation, InventoryTransaction, GateEntry, StockAdjustment } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
const idOf = (r) => r?.body?.data?._id || r?.body?.data?.data?._id;
let buyer; let approver; let A; let B; let supplier; let bin;

const rowOf = async (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, batchNumber: batch || null, status: 1 }).lean();
/** quantity / rate / value of one row (zeros when the row does not exist) */
const figures = async (name, locationId, batch) => {
  const r = await rowOf(name, locationId, batch);
  return r ? { quantity: r2(r.quantity), rate: r2(r.rate), value: r2(r.value) } : { quantity: 0, rate: 0, value: 0 };
};
const totalOf = async (name) => r2((await InventoryStock.find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + (r.quantity || 0), 0));
/** Opening stock through the ledger (reconcile holds) */
const opening = async ({ itemName, quantity, rate, unit = 'Kg', batch, location = bin, itemType = 'other', expiryDate }) => {
  const { stock } = await withTransaction((s) => ledger.postStockMovement({
    itemType, itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, expiryDate, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
    idempotencyKey: `opening:${itemName}:${batch}:${location._id}:${Math.random()}`, userId: buyer._id, remarks: 'opening stock for the test',
  }, s));
  return stock;
};
const approvedMr = async (body) => {
  const mr = await A.ok.post('/inventory/material-requisition', { requestingDepartment: 'production', requiredDate: day(10), ...body });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};
const sentPo = async ({ mr, itemName, quantity, rate = 10, unit = 'Kg', itemType = 'other' }) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), ...(mr ? { materialRequisition: mr._id } : {}), expectedDeliveryDate: day(5), items: [{ itemType, itemName, quantity, unit, rate, ...(mr ? { mrItemIndex: 0 } : {}) }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const qcAndPost = async (grnId, qc = {}, who = A) => {
  const grn = await who.ok.get(`/inventory/grn/${grnId}`);
  await who.ok.post(`/inventory/grn/${grnId}/submit-qc`);
  // QC posts in the same action (grn.service postAfterQc): 200 once the goods are in stock, else the reason it was not
  const done = await who.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: grn.items[0].receivedQty, ...qc }] });
  if (done.status >= 400 || done.body?.data?.posted) return done;
  return { status: 400, body: { ...done.body, message: done.body?.data?.postError } };
};
const receive = async (po, { quantity, batch, location = bin, qc = {}, receiptDate = today }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(location._id), batchNumber: batch }] });
  const posted = await qcAndPost(grn._id, qc);
  expect(posted.status).toBe(200);
  return grn;
};
const issueDraft = (body, who = A) => who.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, ...body });
const stockList = async (name) => listOf(await A.ok.get('/inventory/stock', { limit: 500 })).filter((r) => r.itemName === name);
const quarantineBin = async () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
const ledgerRows = (referenceId) => InventoryTransaction.find({ referenceId }).sort({ createdAt: 1 }).lean();

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer); B = api(approver);
  supplier = await Supplier.create({ supplierName: 'Shree Stock Supplies', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location({ fullName: 'Main Store - A - 1' });
});

// ------------------------------------------------------------------------------------------------------------------
describe('1. gate entry → GRN', () => {
  test('the GRN takes the gate entry; a second GRN cannot; cancel / delete of the GRN opens the entry again', async () => {
    const po = await sentPo({ itemName: 'Gate board', quantity: 50, unit: 'Pcs', rate: 20 });
    const line = po.items[0];
    const ge = await A.ok.post('/inventory/gate-entries', { purchaseOrder: po._id, vehicleNumber: 'GJ-01-XY-1', challanNumber: 'CH-77', driverName: 'Mohan', items: [{ poItemId: line._id, challanQty: 50 }] });
    expect(ge).toMatchObject({ entryStatus: 'open', unordered: false });
    expect(ge.items[0]).toMatchObject({ itemName: 'Gate board', challanQty: 50, unit: 'Pcs' });

    // Counted 48 against a challan of 50: the difference needs its reason
    const noReason = await A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 48, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect(noReason.status).toBe(400);
    expect(noReason.body.message).toMatch(/challan says 50, 48 were counted/);
    // The failed GRN did not keep the gate entry
    expect((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).entryStatus).toBe('open');

    const grn1 = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 48, storageLocation: String(bin._id), batchNumber: 'GB1', varianceReason: { code: 'transit_shortage', text: 'two short on the truck' } }] });
    expect(grn1).toMatchObject({ vehicleNumber: 'GJ-01-XY-1', challanNumber: 'CH-77' });
    expect(grn1.items[0]).toMatchObject({ challanQty: 50, receivedQty: 48 });
    let entry = await A.ok.get(`/inventory/gate-entries/${ge._id}`);
    expect(entry.entryStatus).toBe('received');
    expect(String(entry.grn._id)).toBe(String(grn1._id));

    // While GRN 1 is live: no second GRN, no edit, no cancel, no send-back of the entry
    const second = await A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 2, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect(second.status).toBe(400);
    expect(second.body.message).toMatch(/is received; a GRN cannot be made from it/);
    expect((await A.put(`/inventory/gate-entries/${ge._id}`, { vehicleNumber: 'GJ-02' })).status).toBe(400);
    expect((await A.post(`/inventory/gate-entries/${ge._id}/cancel`, { reason: 'wrong truck' })).status).toBe(400);
    expect((await A.post(`/inventory/gate-entries/${ge._id}/return`, { reason: 'wrong truck' })).status).toBe(400);
    await expectConsistent('GRN 1 made from the gate entry');

    // GRN 1 cancelled before posting → the entry is open again, without its GRN
    await A.ok.post(`/inventory/grn/${grn1._id}/cancel`, { reason: 'booked against the wrong lot' });
    entry = await A.ok.get(`/inventory/gate-entries/${ge._id}`);
    expect(entry.entryStatus).toBe('open');
    expect(entry.grn).toBeFalsy();

    // GRN 2 from the same entry, a draft deleted → open again
    const grn2 = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).entryStatus).toBe('received');
    await A.ok.delete(`/inventory/grn/${grn2._id}`, { reason: 'made twice by mistake' });
    expect((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).entryStatus).toBe('open');

    // GRN 3 posted: stock in, entry stays received; cancelling the posted GRN takes the stock out and opens the entry (S15)
    const grn3 = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect((await qcAndPost(grn3._id)).status).toBe(200);
    expect(await figures('Gate board', bin._id, 'GB1')).toEqual({ quantity: 50, rate: 20, value: 1000 });
    expect((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).entryStatus).toBe('received');
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]).toMatchObject({ receivedQty: 50, pendingQty: 0 });
    await expectConsistent('GRN 3 posted');
    await A.ok.post(`/inventory/grn/${grn3._id}/cancel`, { reason: 'supplier took the truck back' });
    expect(await figures('Gate board', bin._id, 'GB1')).toEqual({ quantity: 0, rate: 20, value: 0 });
    entry = await A.ok.get(`/inventory/gate-entries/${ge._id}`);
    expect(entry.entryStatus).toBe('open');
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]).toMatchObject({ receivedQty: 0, pendingQty: 50 });
    await expectConsistent('posted GRN 3 cancelled');

    // The amendment of GRN 3 is the receipt of the same delivery: it takes the gate entry again, so no other GRN can
    const amended = await A.ok.post(`/inventory/grn/${grn3._id}/amend`);
    entry = await A.ok.get(`/inventory/gate-entries/${ge._id}`);
    expect(entry.entryStatus).toBe('received');
    expect(String(entry.grn?._id)).toBe(String(amended._id));
    const sneaky = await A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 1, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect(sneaky.status).toBe(400);
    await A.ok.post(`/inventory/grn/${amended._id}/cancel`, { reason: 'not this one either' });
    expect((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).entryStatus).toBe('open');

    // The entry is cancelled while open: a GRN cannot be made from it any more
    expect((await A.post(`/inventory/gate-entries/${ge._id}/cancel`, { reason: 'x' })).status).toBe(400);
    expect((await A.ok.post(`/inventory/gate-entries/${ge._id}/cancel`, { reason: 'delivery refused by stores' })).entryStatus).toBe('cancelled');
    expect((await A.post(`/inventory/gate-entries/${ge._id}/cancel`, { reason: 'cancel it twice' })).status).toBe(400);
    const fromCancelled = await A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: ge._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 1, storageLocation: String(bin._id), batchNumber: 'GB1' }] });
    expect(fromCancelled.status).toBe(400);
    expect(fromCancelled.body.message).toMatch(/is cancelled/);
    // ...nor an amendment of an earlier GRN of that delivery
    const lateAmend = await A.post(`/inventory/grn/${grn1._id}/amend`);
    expect(lateAmend.status).toBe(400);
    expect(lateAmend.body.message).toMatch(/is cancelled; a GRN cannot be made from it/);
    await expectConsistent('gate entry cancelled');
  });

  test('unordered delivery, entry for another PO, send back at the gate, gate entry required, two GRNs racing for one entry', async () => {
    const po = await sentPo({ itemName: 'Gate ink', quantity: 10, unit: 'Kg', rate: 300 });
    const other = await sentPo({ itemName: 'Gate glue', quantity: 5, unit: 'Kg', rate: 50 });
    // A delivery nobody ordered: unordered, no GRN until it is linked to a PO
    const walkIn = await A.ok.post('/inventory/gate-entries', { supplierName: 'Unknown transporter', items: [{ itemName: 'Gate ink', unit: 'Kg', challanQty: 10 }] });
    expect(walkIn.unordered).toBe(true);
    const fromUnordered = await A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: walkIn._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'GI1' }] });
    expect(fromUnordered.status).toBe(400);
    expect(fromUnordered.body.message).toMatch(/unordered delivery/);
    const linked = await A.ok.post(`/inventory/gate-entries/${walkIn._id}/link-po`, { purchaseOrder: po._id, items: [{ poItemId: po.items[0]._id, challanQty: 10 }] });
    expect(linked).toMatchObject({ unordered: false, entryStatus: 'open' });
    // An entry for one PO does not receive another PO
    const wrongPo = await A.post('/inventory/grn', { purchaseOrder: other._id, gateEntry: walkIn._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'GG1' }] });
    expect(wrongPo.status).toBe(400);
    expect(wrongPo.body.message).toMatch(/another purchase order/);
    expect((await A.ok.get(`/inventory/gate-entries/${walkIn._id}`)).entryStatus).toBe('open');

    // Sent back at the gate: nothing in stock, no GRN from it
    const refused = await A.ok.post('/inventory/gate-entries', { purchaseOrder: other._id, items: [{ poItemId: other.items[0]._id, challanQty: 5 }] });
    const back = await A.ok.post(`/inventory/gate-entries/${refused._id}/return`, { reason: 'drums leaking at the gate' });
    expect(back).toMatchObject({ entryStatus: 'returned', returnReason: 'drums leaking at the gate' });
    expect((await A.post('/inventory/grn', { purchaseOrder: other._id, gateEntry: refused._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'GG1' }] })).status).toBe(400);
    expect(await rowOf('Gate glue', bin._id, 'GG1')).toBeNull();

    // Setting gate_entry_required: a GRN without a gate entry is refused
    await fx.setting('gate_entry_required', true, 'grn');
    const bare = await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'GI1' }] });
    expect(bare.status).toBe(400);
    expect(bare.body.message).toMatch(/at the gate first/);

    // Two GRNs from one gate entry at the same moment: exactly one gets it
    const mk = () => A.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: walkIn._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'GI1' }] });
    const [g1, g2] = await Promise.all([mk(), mk()]);
    const wins = [g1, g2].filter((r) => r.status < 400);
    expect(wins).toHaveLength(1);
    const entry = await A.ok.get(`/inventory/gate-entries/${walkIn._id}`);
    expect(entry.entryStatus).toBe('received');
    expect(String(entry.grn._id)).toBe(String(idOf(wins[0])));
    expect((await qcAndPost(idOf(wins[0]))).status).toBe(200);
    expect(await figures('Gate ink', bin._id, 'GI1')).toEqual({ quantity: 10, rate: 300, value: 3000 });
    await fx.setting('gate_entry_required', false, 'grn');
    await expectConsistent('gate entry race');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('2. stock transfers', () => {
  let recv; let storeA; let storeB;
  const transfer = async (body) => {
    const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', ...body });
    return A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
  };
  beforeAll(async () => {
    recv = await fx.location({ locationType: 'receiving', fullName: 'Receiving dock' });
    storeA = await fx.location({ fullName: 'Paper store - A' });
    storeB = await fx.location({ fullName: 'Paper store - B' });
  });

  test('putaway, bin-to-bin split of a batch at its rate (moving average at the destination), cancel restores both bins', async () => {
    const po = await sentPo({ itemName: 'Art paper', quantity: 100, unit: 'Kg', rate: 30 });
    await receive(po, { quantity: 100, batch: 'AP1', location: recv });
    expect(await figures('Art paper', recv._id, 'AP1')).toEqual({ quantity: 100, rate: 30, value: 3000 });
    const recvRow = await rowOf('Art paper', recv._id, 'AP1');

    const intoQuarantine = await A.post('/inventory/stock-transfers', { purpose: 'putaway', fromLocation: String(recv._id), toLocation: String((await quarantineBin())?._id || (await fx.location({ locationType: 'quarantine', fullName: 'Quarantine' }))._id), items: [{ inventoryStock: String(recvRow._id), quantity: 1 }] });
    expect(intoQuarantine.status).toBe(400);
    expect(intoQuarantine.body.message).toMatch(/cannot be put away into a quarantine bin/);
    const sameBin = await A.post('/inventory/stock-transfers', { fromLocation: String(recv._id), toLocation: String(recv._id), items: [{ inventoryStock: String(recvRow._id), quantity: 1 }] });
    expect(sameBin.status).toBe(400);
    const scrapWithDestination = await A.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(recv._id), toLocation: String(storeA._id), items: [{ inventoryStock: String(recvRow._id), quantity: 1 }] });
    expect(scrapWithDestination.status).toBe(400);
    const notFromQuarantine = await A.post('/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: String(recv._id), toLocation: String(storeA._id), items: [{ inventoryStock: String(recvRow._id), quantity: 1 }] });
    expect(notFromQuarantine.status).toBe(400);
    expect(notFromQuarantine.body.message).toMatch(/starts in the quarantine bin/);

    // Putaway: the whole receipt from the dock to the store
    const putaway = await transfer({ purpose: 'putaway', fromLocation: String(recv._id), toLocation: String(storeA._id), items: [{ inventoryStock: String(recvRow._id), quantity: 100 }] });
    expect(putaway).toMatchObject({ transferStatus: 'submitted', docstatus: 1 });
    expect(await figures('Art paper', recv._id, 'AP1')).toEqual({ quantity: 0, rate: 30, value: 0 });
    expect(await figures('Art paper', storeA._id, 'AP1')).toEqual({ quantity: 100, rate: 30, value: 3000 });
    const putawayRows = await ledgerRows(putaway._id);
    expect(putawayRows.map((r) => [r.quantity, r.movementType, r.rate])).toEqual([[-100, 'putaway', 30], [100, 'putaway', 30]]);
    await expectConsistent('putaway');

    // The same batch already lies in store B at 36: 40 more at 30 average to 31.2 there; store A keeps 60 at 30
    await opening({ itemName: 'Art paper', quantity: 10, rate: 36, batch: 'AP1', location: storeB });
    const rowA = await rowOf('Art paper', storeA._id, 'AP1');
    const tooMuch = await A.post('/inventory/stock-transfers', { fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 100.5 }] });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/only 100 Kg are in .* \(batch AP1\)/);
    const wrongSource = await A.post('/inventory/stock-transfers', { fromLocation: String(storeB._id), toLocation: String(recv._id), items: [{ inventoryStock: String(rowA._id), quantity: 1 }] });
    expect(wrongSource.status).toBe(400);
    expect(wrongSource.body.message).toMatch(/not in the source bin/);

    const split = await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 40 }] });
    expect(await figures('Art paper', storeA._id, 'AP1')).toEqual({ quantity: 60, rate: 30, value: 1800 });
    expect(await figures('Art paper', storeB._id, 'AP1')).toEqual({ quantity: 50, rate: 31.2, value: 1560 });
    expect(await totalOf('Art paper')).toBe(110);
    await expectConsistent('bin-to-bin split');
    // Nothing is edited after submit; a second submit is refused
    expect((await A.put(`/inventory/stock-transfers/${split._id}`, { reason: 'changed my mind' })).status).toBe(400);
    expect((await A.post(`/inventory/stock-transfers/${split._id}/submit`)).status).toBe(400);
    expect(await figures('Art paper', storeB._id, 'AP1')).toEqual({ quantity: 50, rate: 31.2, value: 1560 });

    // Cancel: both bins back exactly (store B to 10 at 36, store A to 100 at 30)
    expect((await A.post(`/inventory/stock-transfers/${split._id}/cancel`, { reason: 'x' })).status).toBe(400);
    const undone = await A.ok.post(`/inventory/stock-transfers/${split._id}/cancel`, { reason: 'moved to the wrong rack' });
    expect(undone).toMatchObject({ transferStatus: 'cancelled', docstatus: 2 });
    expect(await figures('Art paper', storeA._id, 'AP1')).toEqual({ quantity: 100, rate: 30, value: 3000 });
    expect(await figures('Art paper', storeB._id, 'AP1')).toEqual({ quantity: 10, rate: 36, value: 360 });
    expect((await A.post(`/inventory/stock-transfers/${split._id}/cancel`, { reason: 'cancel it twice' })).status).toBe(400);
    await expectConsistent('split cancelled');

    // Cancel of the putaway is refused while its goods are spread (only 100 of 100 are back in A: it is fine), then done
    const again = await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 40 }] });
    const blocked = await A.post(`/inventory/stock-transfers/${putaway._id}/cancel`, { reason: 'putaway booked twice' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/Not enough stock of Art paper: 60 Kg available/);
    expect(await figures('Art paper', storeA._id, 'AP1')).toEqual({ quantity: 60, rate: 30, value: 1800 });
    expect((await A.ok.get(`/inventory/stock-transfers/${putaway._id}`)).transferStatus).toBe('submitted');
    await A.ok.post(`/inventory/stock-transfers/${again._id}/cancel`, { reason: 'put it back first' });
    await A.ok.post(`/inventory/stock-transfers/${putaway._id}/cancel`, { reason: 'putaway booked twice' });
    expect(await figures('Art paper', recv._id, 'AP1')).toEqual({ quantity: 100, rate: 30, value: 3000 });
    expect(await figures('Art paper', storeA._id, 'AP1')).toEqual({ quantity: 0, rate: 30, value: 0 });
    expect(await figures('Art paper', storeB._id, 'AP1')).toEqual({ quantity: 10, rate: 36, value: 360 });
    await expectConsistent('putaway cancelled');
  });

  test('a draft checked against stock at create is checked again at submit; scrap and its cancel', async () => {
    await opening({ itemName: 'Kraft roll', quantity: 30, rate: 12, batch: 'KR1', location: storeA });
    const row = await rowOf('Kraft roll', storeA._id, 'KR1');
    const draft = await A.ok.post('/inventory/stock-transfers', { fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(row._id), quantity: 30 }] });
    // 20 are issued meanwhile
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Kraft roll', issuedQty: 20, unit: 'Kg', inventoryStock: String(row._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    const stale = await A.post(`/inventory/stock-transfers/${draft._id}/submit`);
    expect(stale.status).toBe(400);
    expect(stale.body.message).toMatch(/Not enough stock of Kraft roll: 10 Kg available/);
    expect((await A.ok.get(`/inventory/stock-transfers/${draft._id}`)).transferStatus).toBe('draft');
    expect(await ledgerRows(draft._id)).toHaveLength(0);
    expect(await figures('Kraft roll', storeA._id, 'KR1')).toEqual({ quantity: 10, rate: 12, value: 120 });
    // The draft is corrected to 10 and goes through; a draft cancel moves nothing
    const fixed = await A.ok.put(`/inventory/stock-transfers/${draft._id}`, { items: [{ inventoryStock: String(row._id), quantity: 10 }] });
    expect(fixed.items[0].quantity).toBe(10);
    await A.ok.post(`/inventory/stock-transfers/${draft._id}/submit`);
    expect(await figures('Kraft roll', storeA._id, 'KR1')).toEqual({ quantity: 0, rate: 12, value: 0 });
    expect(await figures('Kraft roll', storeB._id, 'KR1')).toEqual({ quantity: 10, rate: 12, value: 120 });
    const idle = await A.ok.post('/inventory/stock-transfers', { fromLocation: String(storeB._id), toLocation: String(storeA._id), items: [{ inventoryStock: String((await rowOf('Kraft roll', storeB._id, 'KR1'))._id), quantity: 4 }] });
    expect((await A.ok.post(`/inventory/stock-transfers/${idle._id}/cancel`, { reason: 'not needed after all' })).transferStatus).toBe('cancelled');
    expect(await ledgerRows(idle._id)).toHaveLength(0);

    // Scrap 3 from store B: no destination, the row loses quantity and value at its rate; cancel brings them back
    const rowB = await rowOf('Kraft roll', storeB._id, 'KR1');
    const scrap = await transfer({ purpose: 'scrap', fromLocation: String(storeB._id), reason: 'torn edges', items: [{ inventoryStock: String(rowB._id), quantity: 3 }] });
    expect(await figures('Kraft roll', storeB._id, 'KR1')).toEqual({ quantity: 7, rate: 12, value: 84 });
    expect((await ledgerRows(scrap._id)).map((r) => [r.quantity, r.movementType, r.transactionType])).toEqual([[-3, 'scrap', 'adjustment']]);
    await expectConsistent('scrapped');
    await A.ok.post(`/inventory/stock-transfers/${scrap._id}/cancel`, { reason: 'the roll was usable' });
    expect(await figures('Kraft roll', storeB._id, 'KR1')).toEqual({ quantity: 10, rate: 12, value: 120 });
    expect(await totalOf('Kraft roll')).toBe(10);
    await expectConsistent('scrap cancelled');
  });

  test('stock reserved for a Job Card MR moves between bins with its reservation intact', async () => {
    const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
    await opening({ itemName: 'Coated board', quantity: 40, rate: 50, batch: 'CB1', location: storeA });
    await opening({ itemName: 'Coated board', quantity: 50, rate: 50, batch: 'CB1', location: storeB });
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await approvedMr({ origin: 'job_card', jobCard: String(jc._id), items: [{ itemType: 'other', itemName: 'Coated board', quantity: 30, unit: 'Kg' }] });
    let rows = await stockList('Coated board');
    expect(rows.reduce((t, r) => t + r.reservedQty, 0)).toBe(30);
    const a = rows.find((r) => String(r.location?._id || r.location) === String(storeA._id));
    expect(a).toMatchObject({ quantity: 40, reservedQty: 30, availableQty: 10 });
    expect(a.reservedFor[0]).toMatchObject({ requisitionNo: mr.requisitionNo, qty: 30 });

    // All 40 of store A to store B: the reservation is for the item, not the bin, so it follows the goods
    const rowA = await rowOf('Coated board', storeA._id, 'CB1');
    await transfer({ fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(rowA._id), quantity: 40 }] });
    rows = await stockList('Coated board');
    const b = rows.find((r) => String(r.location?._id || r.location) === String(storeB._id));
    expect(b).toMatchObject({ quantity: 90, reservedQty: 30, availableQty: 60 });
    expect(rows.reduce((t, r) => t + r.reservedQty, 0)).toBe(30);
    const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 0, toRfq: 0 });
    await expectConsistent('reserved stock moved');
  });

  // Decided 2026-10-24: reserved stock is protected on every outflow, the Material Issue rule. 90 in store B, 30 kept
  // for the MR: a scrap of 70 is refused at submit (the draft is allowed) naming the MR; 60 (the free stock) goes
  test('a scrap cannot take stock reserved for a Job Card MR beyond free stock', async () => {
    const rowB = await rowOf('Coated board', storeB._id, 'CB1');
    const mrNo = (await stockList('Coated board'))[0].reservedFor[0].requisitionNo;
    const scrap = await A.ok.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(storeB._id), reason: 'water damage', items: [{ inventoryStock: String(rowB._id), quantity: 70 }] });
    const res = await A.post(`/inventory/stock-transfers/${scrap._id}/submit`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reserved/);
    expect(res.body.message).toMatch(new RegExp(`only 60 Kg of "Coated board" can be scrapped, 70 Kg asked: 30 Kg is reserved for ${mrNo}`));
    expect((await A.ok.get(`/inventory/stock-transfers/${scrap._id}`)).transferStatus).toBe('draft');
    expect(await ledgerRows(scrap._id)).toHaveLength(0);
    expect(await figures('Coated board', storeB._id, 'CB1')).toEqual({ quantity: 90, rate: 50, value: 4500 });
    const fits = await transfer({ purpose: 'scrap', fromLocation: String(storeB._id), reason: 'water damage', items: [{ inventoryStock: String(rowB._id), quantity: 60 }] });
    expect(fits.transferStatus).toBe('submitted');
    const rows = await stockList('Coated board');
    expect(rows.reduce((t, r) => t + r.reservedQty, 0)).toBe(30);
    await expectConsistent('scrap of free stock only');
  });

  test('quarantine: release only what no open purchase return holds; machine rejects can be released; cancel of each', async () => {
    const po = await sentPo({ itemName: 'Varnish Q', quantity: 20, unit: 'Ltr', rate: 40 });
    const grn = await receive(po, { quantity: 20, batch: 'VQ1', qc: { acceptedQty: 12, rejectedQty: 8, rejectionReasonCode: 'poor_surface' } });
    const quarantine = await quarantineBin();
    // The receipt's rejected goods sit in a quarantine row of their own, "QC-<GRN no>" (agreed 2026-10-26); the
    // supplier lot VQ1 is the usable row
    const qb = `QC-${grn.grnNumber}`;
    expect(await figures('Varnish Q', quarantine._id, qb)).toEqual({ quantity: 8, rate: 40, value: 320 });
    expect(await figures('Varnish Q', bin._id, 'VQ1')).toEqual({ quantity: 12, rate: 40, value: 480 });
    const held = await rowOf('Varnish Q', quarantine._id, qb);
    const listed = listOf(await A.ok.get('/inventory/stock/quarantine')).find((r) => r.itemName === 'Varnish Q');
    expect(listed).toMatchObject({ quantity: 8, value: 320, batchNumber: qb });
    // In the stock list the quarantined row is never available
    expect((await stockList('Varnish Q')).find((r) => String(r._id) === String(held._id))).toMatchObject({ quantity: 8, availableQty: 0, held: true });

    // The 8 belong to the open purchase return (still a draft): they cannot be released into usable stock
    const early = await A.post('/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: String(quarantine._id), toLocation: String(bin._id), reason: 'looks fine', items: [{ inventoryStock: String(held._id), quantity: 8 }] });
    expect(early.status).toBe(400);
    expect(early.body.message).toMatch(/purchase return/);
    expect(await figures('Varnish Q', quarantine._id, qb)).toEqual({ quantity: 8, rate: 40, value: 320 });

    // 3 litres come back from the machine as rejected: they go to quarantine under their own lot (VQ1), apart from the
    // receipt's row the return holds, and those 3 are free to release
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Varnish Q', issuedQty: 5, unit: 'Ltr' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 3, returnTo: 'quarantine', reason: 'film on the surface at the press' });
    expect(await figures('Varnish Q', quarantine._id, qb)).toEqual({ quantity: 8, rate: 40, value: 320 });
    expect(await figures('Varnish Q', quarantine._id, 'VQ1')).toEqual({ quantity: 3, rate: 40, value: 120 });
    expect(await figures('Varnish Q', bin._id, 'VQ1')).toEqual({ quantity: 7, rate: 40, value: 280 });
    const machine = await rowOf('Varnish Q', quarantine._id, 'VQ1');
    // Still nothing of the receipt's row can be released (all 8 are the return's)
    const four = await A.post('/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: String(quarantine._id), toLocation: String(bin._id), reason: 'filtered, usable', items: [{ inventoryStock: String(held._id), quantity: 4 }] });
    expect(four.status).toBe(400);
    expect(four.body.message).toMatch(/purchase return/);
    const plain = await A.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(quarantine._id), toLocation: String(bin._id), items: [{ inventoryStock: String(machine._id), quantity: 3 }] });
    expect(plain.status).toBe(400);
    expect(plain.body.message).toMatch(/cannot be moved/);
    const release = await transfer({ purpose: 'release_from_quarantine', fromLocation: String(quarantine._id), toLocation: String(bin._id), reason: 'filtered, usable', items: [{ inventoryStock: String(machine._id), quantity: 3 }] });
    expect(await figures('Varnish Q', quarantine._id, qb)).toEqual({ quantity: 8, rate: 40, value: 320 });
    expect(await figures('Varnish Q', quarantine._id, 'VQ1')).toEqual({ quantity: 0, rate: 40, value: 0 });
    expect(await figures('Varnish Q', bin._id, 'VQ1')).toEqual({ quantity: 10, rate: 40, value: 400 });
    expect((await ledgerRows(release._id)).map((r) => [r.quantity, r.movementType])).toEqual([[-3, 'from_quarantine'], [3, 'from_quarantine']]);
    await expectConsistent('machine rejects released');

    // The return is cancelled as kept: its 8 leave quarantine into the bin (no transfer needed) and count as received
    const pr = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
    await A.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'press accepted the surface', disposition: 'kept' });
    expect(await figures('Varnish Q', quarantine._id, qb)).toEqual({ quantity: 0, rate: 40, value: 0 });
    expect(await figures('Varnish Q', bin._id, 'VQ1')).toEqual({ quantity: 18, rate: 40, value: 720 });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(20);
    await expectConsistent('return kept');

    // Cancelling the release puts the 3 back into their quarantine row exactly
    await A.ok.post(`/inventory/stock-transfers/${release._id}/cancel`, { reason: 'released too early' });
    expect(await figures('Varnish Q', quarantine._id, 'VQ1')).toEqual({ quantity: 3, rate: 40, value: 120 });
    expect(await figures('Varnish Q', bin._id, 'VQ1')).toEqual({ quantity: 15, rate: 40, value: 600 });
    await expectConsistent('release cancelled');
  });

  test('two transfers of the last 10 at once: one moves them, the other stays a draft with no ledger rows', async () => {
    await opening({ itemName: 'Last roll', quantity: 10, rate: 75, batch: 'LR1', location: storeA });
    const row = await rowOf('Last roll', storeA._id, 'LR1');
    const mk = () => A.ok.post('/inventory/stock-transfers', { fromLocation: String(storeA._id), toLocation: String(storeB._id), items: [{ inventoryStock: String(row._id), quantity: 10 }] });
    const [t1, t2] = await Promise.all([mk(), mk()]);
    const [s1, s2] = await Promise.all([A.post(`/inventory/stock-transfers/${t1._id}/submit`), A.post(`/inventory/stock-transfers/${t2._id}/submit`)]);
    expect([s1.status, s2.status].filter((s) => s < 400)).toHaveLength(1);
    const loser = s1.status < 400 ? t2 : t1;
    const winner = s1.status < 400 ? t1 : t2;
    expect((await A.ok.get(`/inventory/stock-transfers/${loser._id}`)).transferStatus).toBe('draft');
    expect(await ledgerRows(loser._id)).toHaveLength(0);
    expect(await ledgerRows(winner._id)).toHaveLength(2);
    expect(await figures('Last roll', storeA._id, 'LR1')).toEqual({ quantity: 0, rate: 75, value: 0 });
    expect(await figures('Last roll', storeB._id, 'LR1')).toEqual({ quantity: 10, rate: 75, value: 750 });
    await expectConsistent('transfer race');

    // The moved goods are partly used: the transfer cannot be cancelled until they are back
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Last roll', issuedQty: 4, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    const blocked = await A.post(`/inventory/stock-transfers/${winner._id}/cancel`, { reason: 'moved by mistake' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/Not enough stock of Last roll: 6 Kg available/);
    await A.ok.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'issued from the wrong bin' });
    await A.ok.post(`/inventory/stock-transfers/${winner._id}/cancel`, { reason: 'moved by mistake' });
    expect(await figures('Last roll', storeA._id, 'LR1')).toEqual({ quantity: 10, rate: 75, value: 750 });
    expect(await figures('Last roll', storeB._id, 'LR1')).toEqual({ quantity: 0, rate: 75, value: 0 });
    await expectConsistent('transfer cancelled after the issue went back');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('3. physical audit', () => {
  let binA; let binB;
  const auditOf = (id) => A.ok.get(`/inventory/audits/${id}`);
  const indexOf = (audit, name) => audit.items.findIndex((i) => i.itemName === name);
  beforeAll(async () => {
    binA = await fx.location({ fullName: 'Audit rack A' });
    binB = await fx.location({ fullName: 'Audit rack B' });
  });

  test('two bins, bulk count, recount, a zero count, goods found on an empty row, an issue during the count, variance figures, adjustments', async () => {
    await opening({ itemName: 'Audit ink', quantity: 50, rate: 10, batch: 'AI1', location: binA });
    await opening({ itemName: 'Audit board', quantity: 20, rate: 5, batch: 'AB1', location: binB });
    await opening({ itemName: 'Audit film', quantity: 8, rate: 25, location: binB });
    // A row that is empty in the books (4 in, 4 issued) at 15
    const glue = await opening({ itemName: 'Audit glue', quantity: 4, rate: 15, batch: 'AG1', location: binA });
    const used = await issueDraft({ items: [{ itemType: 'other', itemName: 'Audit glue', issuedQty: 4, unit: 'Kg', inventoryStock: String(glue._id) }] });
    await A.ok.post(`/inventory/material-issue/${used._id}/issue`);

    const created = await A.ok.post('/inventory/audits', { auditTitle: 'Quarter count', auditDate: today, auditType: 'partial', locations: [String(binA._id), String(binB._id)] });
    expect(created.auditStatus).toBe('draft');
    // Counting before start is refused
    expect((await A.post(`/inventory/audits/${created._id}/count/0`, { physicalQty: 1 })).status).toBe(400);
    let audit = await A.ok.post(`/inventory/audits/${created._id}/initialize`);
    expect(audit.items).toHaveLength(4);
    const ink = indexOf(audit, 'Audit ink'); const board = indexOf(audit, 'Audit board'); const film = indexOf(audit, 'Audit film'); const gl = indexOf(audit, 'Audit glue');
    expect(audit.items[ink]).toMatchObject({ systemQty: 50, rate: 10, systemValue: 500, countStatus: 'pending' });
    expect(audit.items[gl]).toMatchObject({ systemQty: 0, rate: 15 });
    // Initialize again while still a draft: a fresh snapshot of the same rows; once started, no more
    expect((await A.ok.post(`/inventory/audits/${created._id}/initialize`)).items).toHaveLength(4);
    await A.ok.post(`/inventory/audits/${created._id}/start`);
    expect((await A.post(`/inventory/audits/${created._id}/initialize`)).status).toBe(400);

    audit = await A.ok.post(`/inventory/audits/${created._id}/bulk-count`, { counts: [{ itemIndex: ink, physicalQty: 47 }, { itemIndex: board, physicalQty: 20 }, { itemIndex: gl, physicalQty: 3, remarks: 'found behind the rack' }] });
    expect(audit.items[ink]).toMatchObject({ physicalQty: 47, variance: -3, countStatus: 'counted' });
    expect(audit.items[board]).toMatchObject({ physicalQty: 20, variance: 0 });
    expect(audit.items[gl]).toMatchObject({ physicalQty: 3, variance: 3, varianceValue: 45, remarks: 'found behind the rack' });
    // Recount of an uncounted line, a line that does not exist, and submit with a line uncounted: all refused
    expect((await A.post(`/inventory/audits/${created._id}/recount/${film}`, { recountQty: 1 })).status).toBe(400);
    expect((await A.post(`/inventory/audits/${created._id}/count/99`, { physicalQty: 1 })).status).toBe(400);
    expect((await A.post(`/inventory/audits/${created._id}/count/${film}`, { physicalQty: -1 })).status).toBe(400);
    const early = await A.post(`/inventory/audits/${created._id}/submit`);
    expect(early.status).toBe(400);
    expect(early.body.message).toMatch(/1 items are not yet counted/);
    // The film rack is empty: counted zero
    audit = await A.ok.post(`/inventory/audits/${created._id}/count/${film}`, { physicalQty: 0 });
    expect(audit.items[film]).toMatchObject({ physicalQty: 0, variance: -8, varianceValue: -200 });
    // Ink recounted at 44: the recount is what counts
    audit = await A.ok.post(`/inventory/audits/${created._id}/recount/${ink}`, { recountQty: 44 });
    expect(audit.items[ink]).toMatchObject({ physicalQty: 47, recountQty: 44, variance: -6, varianceValue: -60, countStatus: 'recounted' });
    expect(audit.summary).toEqual({ totalItems: 4, itemsCounted: 4, itemsWithVariance: 3, totalSystemValue: 800, totalPhysicalValue: 585, totalVarianceValue: -215, positiveVarianceValue: 45, negativeVarianceValue: -260 });

    // 5 kg of ink are issued while the sheets are on the supervisor's desk
    const ink1 = await rowOf('Audit ink', binA._id, 'AI1');
    const during = await issueDraft({ items: [{ itemType: 'other', itemName: 'Audit ink', issuedQty: 5, unit: 'Kg', inventoryStock: String(ink1._id) }] });
    await A.ok.post(`/inventory/material-issue/${during._id}/issue`);
    expect(await figures('Audit ink', binA._id, 'AI1')).toEqual({ quantity: 45, rate: 10, value: 450 });

    await A.ok.post(`/inventory/audits/${created._id}/submit`);
    expect((await A.post(`/inventory/audits/${created._id}/count/${ink}`, { physicalQty: 1 })).status).toBe(400);
    expect((await A.post(`/inventory/audits/${created._id}/generate-adjustments`)).status).toBe(400);
    expect((await A.post(`/inventory/audits/${created._id}/cancel`, { reason: 'too late to cancel' })).status).toBe(400);
    const summary = await A.ok.get(`/inventory/audits/${created._id}/variance-summary`);
    expect(summary.summary).toMatchObject({ itemsWithVariance: 3, totalVarianceValue: -215 });
    expect(summary.significantVariances.map((v) => [v.itemName, v.varianceValue])).toEqual([['Audit film', -200], ['Audit ink', -60], ['Audit glue', 45]]);
    await B.ok.post(`/inventory/audits/${created._id}/complete`, { remarks: 'reviewed with the store keeper' });
    expect((await A.post(`/inventory/audits/${created._id}/cancel`, { reason: 'too late to cancel' })).status).toBe(400);

    const generated = await B.ok.post(`/inventory/audits/${created._id}/generate-adjustments`);
    const adj = generated.adjustment;
    const lineOf = (name) => adj.items.find((i) => i.itemName === name);
    expect(adj.items).toHaveLength(3);
    // Count-time basis (decision 2026-10-24, SAP freeze book / Odoo): ink was recounted at 44 while the books held 50,
    // so it posts −6; the 5 issued after the count stay issued: 45 now → 39 (not "set to 44")
    expect(lineOf('Audit ink')).toMatchObject({ systemQty: 45, adjustmentQty: -6, newQty: 39, rate: 10 });
    expect(lineOf('Audit film')).toMatchObject({ systemQty: 8, adjustmentQty: -8, newQty: 0, rate: 25 });
    expect(lineOf('Audit glue')).toMatchObject({ systemQty: 0, adjustmentQty: 3, newQty: 3, rate: 15 });
    expect(adj.totalValue).toBe(60 + 200 + 45);
    expect(generated.audit.adjustmentsGenerated).toBe(true);
    // The ink line moved since its count: flagged (Odoo is_outdated), on the audit and in the response
    expect(generated.outdatedLines).toEqual([expect.objectContaining({ itemName: 'Audit ink', countedQty: 44, bookQtyAtCount: 50, currentQty: 45, movedSinceCount: -5, adjustmentQty: -6 })]);
    expect(generated.audit.items[ink]).toMatchObject({ bookQtyAtCount: 50, currentQty: 45, movedSinceCount: -5, outdated: true });
    expect(generated.audit.items[board]).toMatchObject({ outdated: false });
    const twice = await B.post(`/inventory/audits/${created._id}/generate-adjustments`);
    expect(twice.status).toBe(400);
    expect(twice.body.message).toMatch(/already been generated/);
    expect(await StockAdjustment.countDocuments({ inventoryAudit: created._id })).toBe(1);
    await expectConsistent('audit adjustments generated (nothing posted yet)');

    await B.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    const posted = await B.ok.post(`/inventory/adjustments/${adj._id}/post`);
    expect(posted.adjustmentStatus).toBe('posted');
    expect(await figures('Audit ink', binA._id, 'AI1')).toEqual({ quantity: 39, rate: 10, value: 390 });
    expect(await figures('Audit film', binB._id)).toEqual({ quantity: 0, rate: 25, value: 0 });
    expect(await figures('Audit glue', binA._id, 'AG1')).toEqual({ quantity: 3, rate: 15, value: 45 });
    expect(await figures('Audit board', binB._id, 'AB1')).toEqual({ quantity: 20, rate: 5, value: 100 });
    expect((await B.post(`/inventory/adjustments/${adj._id}/post`)).status).toBe(400);
    expect(await figures('Audit ink', binA._id, 'AI1')).toEqual({ quantity: 39, rate: 10, value: 390 });
    await expectConsistent('audit adjustments posted');

    // The adjustment is cancelled: every row back to what it held before posting
    await B.ok.post(`/inventory/adjustments/${adj._id}/cancel`, { reason: 'count to be repeated' });
    expect(await figures('Audit ink', binA._id, 'AI1')).toEqual({ quantity: 45, rate: 10, value: 450 });
    expect(await figures('Audit film', binB._id)).toEqual({ quantity: 8, rate: 25, value: 200 });
    expect(await figures('Audit glue', binA._id, 'AG1')).toEqual({ quantity: 0, rate: 15, value: 0 });
    await expectConsistent('audit adjustment cancelled');
  });

  test('cancel at each stage: draft and in progress yes, after submit no; nothing counted after cancel', async () => {
    await opening({ itemName: 'Audit tape', quantity: 6, rate: 3, location: binA });
    const mk = async () => (await A.ok.post('/inventory/audits', { auditTitle: 'Spot check', auditDate: today, auditType: 'spot', locations: [String(binA._id)] }))._id;
    const draft = await mk();
    expect((await A.ok.post(`/inventory/audits/${draft}/cancel`, { reason: 'not needed' })).auditStatus).toBe('cancelled');
    expect((await A.post(`/inventory/audits/${draft}/initialize`)).status).toBe(400);
    const running = await mk();
    await A.ok.post(`/inventory/audits/${running}/initialize`);
    await A.ok.post(`/inventory/audits/${running}/start`);
    await A.ok.post(`/inventory/audits/${running}/count/0`, { physicalQty: 1 });
    expect((await A.ok.post(`/inventory/audits/${running}/cancel`, { reason: 'power cut, start again' })).auditStatus).toBe('cancelled');
    expect((await A.post(`/inventory/audits/${running}/count/0`, { physicalQty: 2 })).status).toBe(400);
    expect((await A.post(`/inventory/audits/${running}/submit`)).status).toBe(400);
    expect((await A.post(`/inventory/audits/${running}/generate-adjustments`)).status).toBe(400);
    // A count that matches the books everywhere: no adjustment to generate
    const clean = await mk();
    const init = await A.ok.post(`/inventory/audits/${clean}/initialize`);
    await A.ok.post(`/inventory/audits/${clean}/start`);
    await A.ok.post(`/inventory/audits/${clean}/bulk-count`, { counts: init.items.map((it, i) => ({ itemIndex: i, physicalQty: it.systemQty })) });
    await A.ok.post(`/inventory/audits/${clean}/submit`);
    await B.ok.post(`/inventory/audits/${clean}/complete`, { remarks: 'all matched' });
    const none = await B.post(`/inventory/audits/${clean}/generate-adjustments`);
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/No variances/);
    expect(await StockAdjustment.countDocuments({ inventoryAudit: clean })).toBe(0);
    expect(await figures('Audit tape', binA._id)).toEqual({ quantity: 6, rate: 3, value: 18 });
    await expectConsistent('audit cancels');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('4. material issue', () => {
  let inkRoom; let lots;
  const lot = async (batch) => figures('Ink cyan', inkRoom._id, batch);
  beforeAll(async () => {
    inkRoom = await fx.location({ fullName: 'Ink room' });
    lots = {};
    // Created in this order (oldest receipt first); C0 is expired, C3 expires soonest
    lots.C1 = await opening({ itemName: 'Ink cyan', quantity: 20, rate: 100, batch: 'C1', location: inkRoom });
    lots.C2 = await opening({ itemName: 'Ink cyan', quantity: 30, rate: 110, batch: 'C2', location: inkRoom });
    lots.C0 = await opening({ itemName: 'Ink cyan', quantity: 10, rate: 90, batch: 'C0', location: inkRoom, expiryDate: day(-1) });
    lots.C3 = await opening({ itemName: 'Ink cyan', quantity: 5, rate: 120, batch: 'C3', location: inkRoom, expiryDate: day(30) });
  });

  test('FEFO over lots (expired lot skipped), returns to stock and to quarantine, over-return and cancel after return refused', async () => {
    const tooMuch = await issueDraft({ items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: 56, unit: 'Kg' }] });
    const refused = await A.post(`/inventory/material-issue/${tooMuch._id}/issue`);
    expect(refused.status).toBe(400);
    // The expired 10 do not count
    expect(refused.body.message).toMatch(/Only 55 Kg of "Ink cyan" can be issued/);
    expect((await A.ok.get(`/inventory/material-issue/${tooMuch._id}`)).issueStatus).toBe('draft');
    const wrongUnit = await issueDraft({ items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: 1, unit: 'Ltr' }] });
    const unitRefused = await A.post(`/inventory/material-issue/${wrongUnit._id}/issue`);
    expect(unitRefused.status).toBe(400);
    expect(unitRefused.body.message).toMatch(/stocked in Kg; this issue line is in Ltr/);

    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: 40, unit: 'Kg' }] });
    const done = await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(done.issueStatus).toBe('issued');
    // C3 first (expires soonest), then the oldest receipt C1, then C2; C0 (expired) untouched
    expect(done.items[0].stockAllocations.map((a) => [String(a.inventoryStock), a.quantity])).toEqual([[String(lots.C3._id), 5], [String(lots.C1._id), 20], [String(lots.C2._id), 15]]);
    expect(done.items[0]).toMatchObject({ rate: 106.25, amount: 4250 });
    expect(done.totalAmount).toBe(4250);
    expect((await ledgerRows(issue._id)).map((r) => [r.batchNumber, r.quantity, r.rate])).toEqual([['C3', -5, 120], ['C1', -20, 100], ['C2', -15, 110]]);
    expect(await lot('C3')).toEqual({ quantity: 0, rate: 120, value: 0 });
    expect(await lot('C1')).toEqual({ quantity: 0, rate: 100, value: 0 });
    expect(await lot('C2')).toEqual({ quantity: 15, rate: 110, value: 1650 });
    expect(await lot('C0')).toEqual({ quantity: 10, rate: 90, value: 900 });
    await expectConsistent('issued over three lots');

    // 10 back to stock: into the newest lot taken (C2), at its rate
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 10, reason: 'job finished early' });
    expect(await lot('C2')).toEqual({ quantity: 25, rate: 110, value: 2750 });
    // 5 rejected at the machine: to quarantine (needs a reason), at the lot's rate, the lot itself does not grow
    const noReason = await A.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 5, returnTo: 'quarantine', reason: 'bad' });
    expect(noReason.status).toBe(400);
    const q = await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 5, returnTo: 'quarantine', reason: 'skin formed in the tin' });
    expect(q.issueStatus).toBe('partially_returned');
    expect(q.returns.map((r) => [r.returnedQty, r.returnTo])).toEqual([[10, 'stock'], [5, 'quarantine']]);
    const quarantine = await quarantineBin();
    expect(await figures('Ink cyan', quarantine._id, 'C2')).toEqual({ quantity: 5, rate: 110, value: 550 });
    expect(await lot('C2')).toEqual({ quantity: 25, rate: 110, value: 2750 });
    expect(q.items[0]).toMatchObject({ issuedQty: 40, returnedQty: 15, consumedQty: 25 });
    await expectConsistent('returned to stock and quarantine');

    const over = await A.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 26, reason: 'more than was taken' });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/at most 25 can be returned/);
    const cancel = await A.post(`/inventory/material-issue/${issue._id}/cancel`, { reason: 'undo the whole issue' });
    expect(cancel.status).toBe(400);
    expect(cancel.body.message).toMatch(/already returned/);

    // The other 25 come back: C2 is full again (15 taken, 15 accounted), so C1 gets 20 and C3 5
    const all = await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 25, reason: 'job cancelled' });
    expect(all.issueStatus).toBe('returned');
    expect(all.items[0].stockAllocations.map((a) => a.returnedQty)).toEqual([5, 20, 15]);
    expect(await lot('C1')).toEqual({ quantity: 20, rate: 100, value: 2000 });
    expect(await lot('C3')).toEqual({ quantity: 5, rate: 120, value: 600 });
    expect(await lot('C2')).toEqual({ quantity: 25, rate: 110, value: 2750 });
    expect((await A.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 1, reason: 'nothing left' })).status).toBe(400);
    expect(await totalOf('Ink cyan')).toBe(65);
    await expectConsistent('everything returned');
  });

  test('issues against a Job Card MR: issued quantity and status follow, go back on cancel, and again on amend and return', async () => {
    const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await approvedMr({ origin: 'job_card', jobCard: String(jc._id), items: [{ itemType: 'other', itemName: 'Ink cyan', quantity: 30, unit: 'Kg' }] });
    const mrOf = () => A.ok.get(`/inventory/material-requisition/${mr._id}`);
    const forMr = (qty) => issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: qty, unit: 'Kg', mrItemIndex: 0 }] });

    const i1 = await forMr(10);
    expect(String(i1.jobCard)).toBe(String(jc._id));
    await A.ok.post(`/inventory/material-issue/${i1._id}/issue`);
    expect(await mrOf()).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 10 })] });
    expect(await lot('C3')).toEqual({ quantity: 0, rate: 120, value: 0 });
    expect(await lot('C1')).toEqual({ quantity: 15, rate: 100, value: 1500 });
    const over = await A.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr._id, items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: 21, unit: 'Kg', mrItemIndex: 0 }] });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/only 20 Kg left to issue, 21 requested/);

    const i2 = await forMr(20);
    await A.ok.post(`/inventory/material-issue/${i2._id}/issue`);
    expect(await mrOf()).toMatchObject({ mrStatus: 'fulfilled', items: [expect.objectContaining({ issuedQty: 30 })] });
    expect(await lot('C1')).toEqual({ quantity: 0, rate: 100, value: 0 });
    expect(await lot('C2')).toEqual({ quantity: 20, rate: 110, value: 2200 });
    const more = await A.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr._id, items: [{ itemType: 'other', itemName: 'Ink cyan', issuedQty: 1, unit: 'Kg', mrItemIndex: 0 }] });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/already fully issued/);
    await expectConsistent('MR fulfilled');

    // Cancel I2: stock back into its own lots, the MR back to 10 issued
    const cancelled = await A.ok.post(`/inventory/material-issue/${i2._id}/cancel`, { reason: 'issued for the wrong shift' });
    expect(cancelled.issueStatus).toBe('cancelled');
    expect(await mrOf()).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 10 })] });
    expect(await lot('C1')).toEqual({ quantity: 15, rate: 100, value: 1500 });
    expect(await lot('C2')).toEqual({ quantity: 25, rate: 110, value: 2750 });
    expect((await A.post(`/inventory/material-issue/${i2._id}/cancel`, { reason: 'cancel it twice' })).status).toBe(400);
    await expectConsistent('I2 cancelled');

    // Amend I2: a new draft, nothing moved until it is confirmed
    const amended = await A.ok.post(`/inventory/material-issue/${i2._id}/amend`);
    expect(amended).toMatchObject({ issueStatus: 'draft', docstatus: 0 });
    expect(amended.issueNumber).toMatch(/-1$/);
    expect(amended.items[0].stockAllocations).toEqual([]);
    expect((await A.post(`/inventory/material-issue/${i2._id}/amend`)).status).toBe(400);
    expect(await lot('C1')).toEqual({ quantity: 15, rate: 100, value: 1500 });
    await A.ok.post(`/inventory/material-issue/${amended._id}/issue`);
    expect(await mrOf()).toMatchObject({ mrStatus: 'fulfilled', items: [expect.objectContaining({ issuedQty: 30 })] });
    expect(await lot('C1')).toEqual({ quantity: 0, rate: 100, value: 0 });
    expect(await lot('C2')).toEqual({ quantity: 20, rate: 110, value: 2200 });
    await expectConsistent('amended issue confirmed');

    // 4 come back from I1 (into C1, the newest lot it took): the MR counts 26 issued, partly fulfilled again
    await A.ok.post(`/inventory/material-issue/${i1._id}/return`, { itemIndex: 0, returnedQty: 4, reason: 'left over after the run' });
    expect(await mrOf()).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 26 })] });
    expect(await lot('C1')).toEqual({ quantity: 4, rate: 100, value: 400 });
    expect((await A.post(`/inventory/material-issue/${i1._id}/cancel`, { reason: 'undo the first issue' })).status).toBe(400);
    await expectConsistent('returned against the MR');
  });

  test('an expired lot is never issued, so it does not cover a Job Card MR either (no reservation, the MR buys the rest)', async () => {
    const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
    const OutboxEvent = require('../../core/models/outboxEvent.model');
    const old = await opening({ itemName: 'Ink magenta', quantity: 10, rate: 80, batch: 'M0', location: inkRoom, expiryDate: day(-1) });
    const good = await opening({ itemName: 'Ink magenta', quantity: 4, rate: 85, batch: 'M1', location: inkRoom });
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await approvedMr({ origin: 'job_card', jobCard: String(jc._id), items: [{ itemType: 'other', itemName: 'Ink magenta', quantity: 10, unit: 'Kg' }] });
    // Only the 4 good kg cover it: 6 still to buy, and the Job Card is not told that its stock is there
    const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 6, toRfq: 6 });
    expect(await OutboxEvent.countDocuments({ type: 'jobCard.mrApproved', 'payload.mrId': { $in: [String(mr._id), new (require('mongoose').Types.ObjectId)(String(mr._id))] } })).toBe(0);
    await require('../../core/utils/outbox').processPending();
    expect((await JobCardGenerate.findById(jc._id).lean()).jobCardStatus).toBe('pending');
    const rows = await stockList('Ink magenta');
    expect(rows.find((r) => String(r._id) === String(old._id))).toMatchObject({ quantity: 10, reservedQty: 0, availableQty: 0 });
    expect(rows.find((r) => String(r._id) === String(good._id))).toMatchObject({ quantity: 4, reservedQty: 4, availableQty: 0 });
    const ten = await issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName: 'Ink magenta', issuedQty: 10, unit: 'Kg', mrItemIndex: 0 }] });
    expect((await A.post(`/inventory/material-issue/${ten._id}/issue`)).status).toBe(400);
    const four = await issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName: 'Ink magenta', issuedQty: 4, unit: 'Kg', mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/material-issue/${four._id}/issue`);
    expect(await figures('Ink magenta', inkRoom._id, 'M0')).toEqual({ quantity: 10, rate: 80, value: 800 });
    expect(await figures('Ink magenta', inkRoom._id, 'M1')).toEqual({ quantity: 0, rate: 85, value: 0 });
    await expectConsistent('expired lot left alone');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('5. Job Card side effects through the outbox', () => {
  const outbox = require('../../modules/inventory/services/outboxHandlers');
  const OutboxEvent = require('../../core/models/outboxEvent.model');
  const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
  const jcOf = (id) => JobCardGenerate.findById(id).lean();
  // The payload keeps the ids as ObjectIds (Mixed): match either form
  const eventOf = (type, mrId) => OutboxEvent.findOne({ type, 'payload.mrId': { $in: [String(mrId), new (require('mongoose').Types.ObjectId)(String(mrId))] } }).lean();
  const due = (id) => OutboxEvent.updateOne({ _id: id }, { $set: { runAfter: new Date(Date.now() - 1000) } });
  const realApproved = outbox.handlers.get('jobCard.mrApproved');
  const failApprovedOnce = () => outbox.handlers.set('jobCard.mrApproved', async () => { throw new Error('job card database not reachable'); });
  const restore = () => outbox.handlers.set('jobCard.mrApproved', realApproved);
  const jobCardMr = async (jc, qty = 5, who = A) => {
    const mr = await who.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Outbox plate', quantity: qty, unit: 'Pcs' }] });
    await who.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    return mr;
  };
  beforeAll(async () => {
    await opening({ itemName: 'Outbox plate', quantity: 20, rate: 150, unit: 'Pcs', batch: 'OP1' });
    // Earlier scenarios left their own events: run them now so the counts below are this scenario's
    await outbox.processPending();
  });
  afterAll(restore);

  test('approval enqueues the Job Card update in the same commit; the worker applies it once; a replay changes nothing', async () => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    // Raised by a planner who may approve other people's MRs, not his own (no "Approve own MR")
    const planner = api(await makeUser({ name: 'Planner', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] }));
    const mr = await jobCardMr(jc, 5, planner);
    expect(await jcOf(jc._id)).toMatchObject({ mrCreated: true, jobCardStatus: 'pending' });
    expect(String((await jcOf(jc._id)).materialRequisitionId)).toBe(String(mr._id));
    // A refused approval (self-approval) leaves no event
    expect((await planner.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'my own' })).status).toBe(403);
    expect(await eventOf('jobCard.mrApproved', mr._id)).toBeNull();
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'all in stock' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    const event = await eventOf('jobCard.mrApproved', mr._id);
    expect(event).toMatchObject({ status: 'pending', attempts: 0, payload: expect.objectContaining({ requisitionNo: mr.requisitionNo }) });
    expect(String(event.payload.jobCardId)).toBe(String(jc._id));
    // Nothing happens to the Job Card until the worker runs
    expect((await jcOf(jc._id)).jobCardStatus).toBe('pending');
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect(await jcOf(jc._id)).toMatchObject({ jobCardStatus: 'stock_available', stockRemarks: `Stock approved via MR ${mr.requisitionNo}` });
    expect(await eventOf('jobCard.mrApproved', mr._id)).toMatchObject({ status: 'done', attempts: 1 });
    expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 0 });

    // The same event delivered again (a worker that died after the handler, before marking it done): no second effect,
    // and a Job Card that has moved on (complete) is not pulled back
    await JobCardGenerate.updateOne({ _id: jc._id }, { $set: { jobCardStatus: 'complete' } });
    await OutboxEvent.updateOne({ _id: event._id }, { $set: { status: 'processing', lockedAt: new Date(Date.now() - 11 * 60 * 1000) } });
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect(await jcOf(jc._id)).toMatchObject({ jobCardStatus: 'complete', mrCreated: true });
    expect(await eventOf('jobCard.mrApproved', mr._id)).toMatchObject({ status: 'done', attempts: 2 });

    // An MR approved with a shortfall does not tell the Job Card that its stock is there
    const short = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const big = await jobCardMr(short, 50);
    await B.ok.post(`/inventory/material-requisition/${big._id}/approve`, { comment: 'buy the rest' });
    await B.post(`/inventory/material-requisition/${big._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    expect(await eventOf('jobCard.mrApproved', big._id)).toBeNull();
    await outbox.processPending();
    expect((await jcOf(short._id)).jobCardStatus).toBe('pending');
    // It holds the rest of the plates; cancelled so the next tests find them free
    await A.ok.post(`/inventory/material-requisition/${big._id}/cancel`, { reason: 'job reduced, raise again later' });
    await outbox.processPending();
    expect(await jcOf(short._id)).toMatchObject({ mrCreated: false, jobCardStatus: 'pending' });
  });

  test('a failing handler is retried with backoff and the event is not lost', async () => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await jobCardMr(jc, 2);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'in stock' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    failApprovedOnce();
    const before = Date.now();
    expect(await outbox.processPending()).toEqual({ done: 0, retry: 1, failed: 0 });
    let event = await eventOf('jobCard.mrApproved', mr._id);
    expect(event).toMatchObject({ status: 'pending', attempts: 1, lastError: 'job card database not reachable' });
    expect(new Date(event.runAfter).getTime()).toBeGreaterThanOrEqual(before + 59 * 1000);
    expect((await jcOf(jc._id)).jobCardStatus).toBe('pending');
    // Not due yet: the worker leaves it alone
    expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 0 });
    // Second failure: the wait doubles (2 minutes)
    await due(event._id);
    const again = Date.now();
    expect(await outbox.processPending()).toEqual({ done: 0, retry: 1, failed: 0 });
    event = await eventOf('jobCard.mrApproved', mr._id);
    expect(event.attempts).toBe(2);
    expect(new Date(event.runAfter).getTime()).toBeGreaterThanOrEqual(again + 119 * 1000);
    restore();
    await due(event._id);
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect(await eventOf('jobCard.mrApproved', mr._id)).toMatchObject({ status: 'done', attempts: 3 });
    expect((await jcOf(jc._id)).jobCardStatus).toBe('stock_available');
  });

  test('out of order: an approval retried after the MR was cancelled does not mark the Job Card ready; a stale cancel does not unlink the new MR', async () => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await jobCardMr(jc, 3);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'in stock' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    failApprovedOnce();
    expect(await outbox.processPending()).toEqual({ done: 0, retry: 1, failed: 0 });
    restore();
    // The MR is cancelled before the approval event gets through
    await A.ok.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'job postponed by the customer' });
    const cancelEvent = await eventOf('jobCard.mrCancelled', mr._id);
    expect(cancelEvent).toMatchObject({ status: 'pending' });
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect(await jcOf(jc._id)).toMatchObject({ mrCreated: false, jobCardStatus: 'pending' });
    // Now the delayed approval runs: the MR is cancelled, so the Job Card must stay pending
    await due((await eventOf('jobCard.mrApproved', mr._id))._id);
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect((await jcOf(jc._id)).jobCardStatus).toBe('pending');

    // A new MR for the Job Card; the old cancel event replayed must not unlink it
    const next = await jobCardMr(jc, 3);
    expect(await jcOf(jc._id)).toMatchObject({ mrCreated: true });
    expect(String((await jcOf(jc._id)).materialRequisitionId)).toBe(String(next._id));
    await OutboxEvent.updateOne({ _id: cancelEvent._id }, { $set: { status: 'pending', runAfter: new Date(Date.now() - 1000) } });
    expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
    expect(await jcOf(jc._id)).toMatchObject({ mrCreated: true });
    expect(String((await jcOf(jc._id)).materialRequisitionId)).toBe(String(next._id));
  });

  // Needs a decision: after its MR is cancelled the Job Card keeps jobCardStatus 'stock_available' (the cancel handler
  // only clears mrCreated), although no material is approved for it any more. Should the cancel put it back to
  // 'pending' (when it is still 'stock_available')?
  test.skip('cancelling the MR of a ready Job Card puts it back to pending (DECISION NEEDED)', async () => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await jobCardMr(jc, 1);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'in stock' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    await outbox.processPending();
    expect((await jcOf(jc._id)).jobCardStatus).toBe('stock_available');
    await A.ok.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'job postponed by the customer' });
    await outbox.processPending();
    expect((await jcOf(jc._id)).jobCardStatus).toBe('pending');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('6. reservations under pressure', () => {
  const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
  const jcMr = async (itemName, quantity) => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    return approvedMr({ origin: 'job_card', jobCard: String(jc._id), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }] });
  };
  const forMr = (mr, itemName, qty) => issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName, issuedQty: qty, unit: 'Kg', mrItemIndex: 0 }] });
  const view = async (name) => {
    const rows = await stockList(name);
    return { reserved: r2(rows.reduce((t, r) => t + r.reservedQty, 0)), available: r2(rows.reduce((t, r) => t + r.availableQty, 0)), holders: (rows[0]?.reservedFor || []).map((h) => [h.requisitionNo, h.qty]), rows };
  };

  test('goods bought for MR1 stay with MR1 although MR2 is older; MR2 cannot take them; fulfilled → nothing reserved', async () => {
    await opening({ itemName: 'Board R', quantity: 20, rate: 10, batch: 'R1' });
    const mr2 = await jcMr('Board R', 30);
    let v = await view('Board R');
    expect(v).toMatchObject({ reserved: 20, available: 0, holders: [[mr2.requisitionNo, 20]] });
    const mr1 = await jcMr('Board R', 25);
    expect((await A.ok.get(`/inventory/material-requisition/${mr1._id}/rfq-plan`)).items[0]).toMatchObject({ need: 25, toRfq: 25 });
    const po = await sentPo({ mr: mr1, itemName: 'Board R', quantity: 25, rate: 12 });
    await receive(po, { quantity: 25, batch: 'R2' });
    v = await view('Board R');
    expect(v).toMatchObject({ reserved: 45, available: 0, holders: [[mr2.requisitionNo, 20], [mr1.requisitionNo, 25]] });
    const byBatch = Object.fromEntries(v.rows.map((r) => [r.batchNumber, [r.quantity, r.reservedQty, r.availableQty]]));
    expect(byBatch).toEqual({ R1: [20, 20, 0], R2: [25, 25, 0] });
    // MR2 is older but still needs 10: MR1's delivery is not its
    expect((await A.ok.get(`/inventory/material-requisition/${mr2._id}/rfq-plan`)).items[0]).toMatchObject({ need: 10, toRfq: 10 });
    await expectConsistent('MR1 goods arrived');

    const direct = await issueDraft({ items: [{ itemType: 'other', itemName: 'Board R', issuedQty: 1, unit: 'Kg' }] });
    const refusedDirect = await A.post(`/inventory/material-issue/${direct._id}/issue`);
    expect(refusedDirect.status).toBe(400);
    expect(refusedDirect.body.message).toMatch(/Only 0 Kg of "Board R" can be issued/);
    const greedy = await forMr(mr2, 'Board R', 21);
    const refused = await A.post(`/inventory/material-issue/${greedy._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(new RegExp(`Only 20 Kg of "Board R" can be issued for ${mr2.requisitionNo}\\. 25 Kg is reserved for ${mr1.requisitionNo}`));
    expect(await totalOf('Board R')).toBe(45);

    const fair = await forMr(mr2, 'Board R', 20);
    await A.ok.post(`/inventory/material-issue/${fair._id}/issue`);
    expect((await A.ok.get(`/inventory/material-requisition/${mr2._id}`))).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 20 })] });
    expect(await figures('Board R', bin._id, 'R1')).toEqual({ quantity: 0, rate: 10, value: 0 });
    expect(await figures('Board R', bin._id, 'R2')).toEqual({ quantity: 25, rate: 12, value: 300 });
    v = await view('Board R');
    expect(v).toMatchObject({ reserved: 25, available: 0, holders: [[mr1.requisitionNo, 25]] });
    const oneMore = await forMr(mr2, 'Board R', 1);
    expect((await A.post(`/inventory/material-issue/${oneMore._id}/issue`)).status).toBe(400);
    await expectConsistent('MR2 issued its share');

    const own = await forMr(mr1, 'Board R', 25);
    await A.ok.post(`/inventory/material-issue/${own._id}/issue`);
    expect((await A.ok.get(`/inventory/material-requisition/${mr1._id}`)).mrStatus).toBe('fulfilled');
    v = await view('Board R');
    expect(v).toMatchObject({ reserved: 0, available: 0, holders: [] });
    await expectConsistent('MR1 fulfilled');
  });

  test('MR-A cancelled frees its reservation for MR-B; a return to store is reserved again for the MR it came from', async () => {
    await opening({ itemName: 'Board Q', quantity: 10, rate: 20, batch: 'Q1' });
    const a = await jcMr('Board Q', 10);
    const b = await jcMr('Board Q', 10);
    let v = await view('Board Q');
    expect(v).toMatchObject({ reserved: 10, available: 0, holders: [[a.requisitionNo, 10]] });
    const early = await forMr(b, 'Board Q', 5);
    const refused = await A.post(`/inventory/material-issue/${early._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(new RegExp(`10 Kg is reserved for ${a.requisitionNo}`));

    await A.ok.post(`/inventory/material-requisition/${a._id}/cancel`, { reason: 'job merged into another' });
    v = await view('Board Q');
    expect(v).toMatchObject({ reserved: 10, available: 0, holders: [[b.requisitionNo, 10]] });
    const issue = await A.post(`/inventory/material-issue/${early._id}/issue`);
    expect(issue.status).toBe(200);
    v = await view('Board Q');
    expect(v).toMatchObject({ reserved: 5, available: 0, holders: [[b.requisitionNo, 5]] });
    const rest = await forMr(b, 'Board Q', 5);
    await A.ok.post(`/inventory/material-issue/${rest._id}/issue`);
    expect((await A.ok.get(`/inventory/material-requisition/${b._id}`)).mrStatus).toBe('fulfilled');
    expect(await view('Board Q')).toMatchObject({ reserved: 0, available: 0 });

    // 3 come back to the store: MR-B is open again for 3, and those 3 are kept for it
    await A.ok.post(`/inventory/material-issue/${rest._id}/return`, { itemIndex: 0, returnedQty: 3, reason: 'not used' });
    expect((await A.ok.get(`/inventory/material-requisition/${b._id}`))).toMatchObject({ mrStatus: 'partially_fulfilled', items: [expect.objectContaining({ issuedQty: 7 })] });
    v = await view('Board Q');
    expect(v).toMatchObject({ reserved: 3, available: 0, holders: [[b.requisitionNo, 3]] });
    expect(await figures('Board Q', bin._id, 'Q1')).toEqual({ quantity: 3, rate: 20, value: 60 });
    await expectConsistent('returned and reserved again');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('7. period lock and back-dating', () => {
  // The clerk receives and inspects his own GRNs here (a one-person store): allowed only with the own right "QC own
  // receipt" (grn_qcOwn) on his role (2026-10-25; before: the setting qc_allow_receiver)
  const perms = ['grn_read', 'grn_create', 'grn_update', 'grn_qcOwn', 'grn_post', 'purchaseOrder_read', 'inventoryStock_read', 'stockTransfer_read', 'stockTransfer_create',
    'stockTransfer_update', 'stockTransfer_post', 'materialIssue_read', 'materialIssue_create', 'materialIssue_update', 'materialIssue_issue', 'materialIssue_cancel'];
  let C; let D; let clerk; let lockBin;
  const lock = (value) => A.ok.put('/inventory/settings/stock_posting_locked_before', { value });
  beforeAll(async () => {
    clerk = await makeUser({ name: 'Clerk', permissions: perms });
    const backdater = await makeUser({ name: 'Backdater', permissions: [...perms, 'stock_backdate'] });
    C = api(clerk); D = api(backdater);
    lockBin = await fx.location({ fullName: 'Lock rack' });
    await fx.setting('stock_posting_locked_before', '', 'stock');
  });
  afterAll(async () => { await lock(''); ledger.clearLockCache(); });

  test('postings dated before the lock are refused for a normal user, allowed with the back-date right; reversals of old documents are dated today', async () => {
    // Before the lock: a receipt and a transfer dated two days ago
    const po = await sentPo({ itemName: 'Locked paper', quantity: 100, unit: 'Kg', rate: 10 });
    const old = await receive(po, { quantity: 30, batch: 'LP0', receiptDate: day(-2) });
    const oldRow = await rowOf('Locked paper', bin._id, 'LP0');
    const oldMove = await A.ok.post('/inventory/stock-transfers', { fromLocation: String(bin._id), toLocation: String(lockBin._id), transferDate: day(-2), items: [{ inventoryStock: String(oldRow._id), quantity: 5 }] });
    await A.ok.post(`/inventory/stock-transfers/${oldMove._id}/submit`);
    expect(await figures('Locked paper', bin._id, 'LP0')).toEqual({ quantity: 25, rate: 10, value: 250 });
    expect(await figures('Locked paper', lockBin._id, 'LP0')).toEqual({ quantity: 5, rate: 10, value: 50 });

    // The period is closed up to today (the lock takes effect at once: the setting clears the cache)
    expect((await lock(today)).settingValue).toBe(today);

    // A receipt dated yesterday: the clerk cannot post it, nothing moves; the user with the right can
    const late = await C.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(-1), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'LP1' }] });
    const refused = await qcAndPost(late._id, {}, C);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/are locked/);
    expect((await C.ok.get(`/inventory/grn/${late._id}`)).grnStatus).toBe('qc_passed');
    expect(await ledgerRows(late._id)).toHaveLength(0);
    expect(await rowOf('Locked paper', bin._id, 'LP1')).toBeNull();
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(30);
    const allowed = await D.post(`/inventory/grn/${late._id}/post`);
    expect(allowed.status).toBe(200);
    expect(await figures('Locked paper', bin._id, 'LP1')).toEqual({ quantity: 10, rate: 10, value: 100 });
    // A receipt dated today goes through for anyone
    const fresh = await C.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'LP2' }] });
    expect((await qcAndPost(fresh._id, {}, C)).status).toBe(200);
    await expectConsistent('lock: receipts');

    // A transfer dated yesterday: same rule
    const row1 = await rowOf('Locked paper', bin._id, 'LP1');
    const t = await C.ok.post('/inventory/stock-transfers', { fromLocation: String(bin._id), toLocation: String(lockBin._id), transferDate: day(-1), items: [{ inventoryStock: String(row1._id), quantity: 4 }] });
    const tRefused = await C.post(`/inventory/stock-transfers/${t._id}/submit`);
    expect(tRefused.status).toBe(400);
    expect(tRefused.body.message).toMatch(/are locked/);
    expect((await C.ok.get(`/inventory/stock-transfers/${t._id}`)).transferStatus).toBe('draft');
    await D.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
    expect(await figures('Locked paper', lockBin._id, 'LP1')).toEqual({ quantity: 4, rate: 10, value: 40 });

    // Old documents can still be undone after the lock: the reversal is dated today, not on the old date
    await C.ok.post(`/inventory/stock-transfers/${oldMove._id}/cancel`, { reason: 'moved in error last week' });
    expect(await figures('Locked paper', bin._id, 'LP0')).toEqual({ quantity: 30, rate: 10, value: 300 });
    expect(await figures('Locked paper', lockBin._id, 'LP0')).toEqual({ quantity: 0, rate: 10, value: 0 });
    await C.ok.post(`/inventory/grn/${old._id}/cancel`, { reason: 'supplier invoice was for another lot' });
    expect(await figures('Locked paper', bin._id, 'LP0')).toEqual({ quantity: 0, rate: 10, value: 0 });
    const reversals = (await ledgerRows(old._id)).filter((r) => r.reversalOf);
    expect(reversals).toHaveLength(1);
    expect(new Date(reversals[0].postingDate).getTime()).toBeGreaterThanOrEqual(new Date(`${today}T00:00:00.000+05:30`).getTime());
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(15);
    await expectConsistent('lock: old documents reversed');

    // Lock lifted: the clerk may post yesterday's date again
    await lock('');
    const unlocked = await C.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(-1), items: [{ poItemIndex: 0, receivedQty: 1, storageLocation: String(bin._id), batchNumber: 'LP3' }] });
    expect((await qcAndPost(unlocked._id, {}, C)).status).toBe(200);
    await expectConsistent('lock lifted');
  });

  // Decided 2026-10-24 (B, the ERPNext way): a material issue posts on its issueDate, not the confirm day, and so obeys
  // the lock like GRNs, transfers and adjustments
  test('an issue dated before the lock is refused for a normal user', async () => {
    await lock(today);
    await opening({ itemName: 'Locked ink', quantity: 5, rate: 10, batch: 'LI1' });
    const issue = await C.ok.post('/inventory/material-issue', { issueDate: day(-1), issuedTo: clerk.id, items: [{ itemType: 'other', itemName: 'Locked ink', issuedQty: 1, unit: 'Kg' }] });
    const res = await C.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/are locked/);
    await lock('');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('8. concurrency on stock documents', () => {
  const ok = (r) => r.status < 400;
  const oneWins = (results) => expect(results.filter(ok)).toHaveLength(1);

  test('two posts of one GRN; two cancels of the posted GRN; post vs cancel of another', async () => {
    const po = await sentPo({ itemName: 'Race sheet', quantity: 20, unit: 'Kg', rate: 5 });
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 20, storageLocation: String(bin._id), batchNumber: 'RS1' }] });
    // QC by an inspector without the right to post (it waits), so the two posts race
    const Q = api(await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_create', 'grn_update'] }));
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await Q.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20 }] });
    const posts = await Promise.all([A.post(`/inventory/grn/${grn._id}/post`), B.post(`/inventory/grn/${grn._id}/post`)]);
    oneWins(posts);
    expect(posts.filter((r) => !ok(r))[0].status).toBeLessThan(500);
    expect(await figures('Race sheet', bin._id, 'RS1')).toEqual({ quantity: 20, rate: 5, value: 100 });
    expect(await ledgerRows(grn._id)).toHaveLength(1);
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(20);
    await expectConsistent('GRN posted once');

    const cancels = await Promise.all([A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong supplier' }), B.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong supplier' })]);
    oneWins(cancels);
    expect(await figures('Race sheet', bin._id, 'RS1')).toEqual({ quantity: 0, rate: 5, value: 0 });
    expect((await ledgerRows(grn._id)).filter((r) => r.reversalOf)).toHaveLength(1);
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(0);
    await expectConsistent('GRN cancelled once');

    // Post and cancel at the same moment: whichever order they land in, the stock matches the GRN's final status
    const other = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'RS2' }] });
    await A.ok.post(`/inventory/grn/${other._id}/submit-qc`);
    await Q.ok.post(`/inventory/grn/${other._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] });
    const both = await Promise.all([A.post(`/inventory/grn/${other._id}/post`), B.post(`/inventory/grn/${other._id}/cancel`, { reason: 'duplicate delivery' })]);
    expect(both.filter(ok).length).toBeGreaterThanOrEqual(1);
    both.forEach((r) => expect(r.status).toBeLessThan(500));
    const final = await A.ok.get(`/inventory/grn/${other._id}`);
    const stock = (await figures('Race sheet', bin._id, 'RS2')).quantity;
    const received = (await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty;
    if (final.grnStatus === 'posted') expect([stock, received]).toEqual([10, 10]);
    else expect([final.grnStatus, stock, received]).toEqual(['cancelled', 0, 0]);
    await expectConsistent('GRN post vs cancel');
  });

  test('two confirms of one issue; confirm vs cancel of another', async () => {
    await opening({ itemName: 'Race ink', quantity: 10, rate: 40, batch: 'RI1' });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Race ink', issuedQty: 6, unit: 'Kg' }] });
    const confirms = await Promise.all([A.post(`/inventory/material-issue/${issue._id}/issue`), B.post(`/inventory/material-issue/${issue._id}/issue`)]);
    oneWins(confirms);
    expect(confirms.filter((r) => !ok(r))[0].status).toBeLessThan(500);
    expect(await figures('Race ink', bin._id, 'RI1')).toEqual({ quantity: 4, rate: 40, value: 160 });
    expect(await ledgerRows(issue._id)).toHaveLength(1);
    await expectConsistent('issue confirmed once');

    const other = await issueDraft({ items: [{ itemType: 'other', itemName: 'Race ink', issuedQty: 3, unit: 'Kg' }] });
    const both = await Promise.all([A.post(`/inventory/material-issue/${other._id}/issue`), B.post(`/inventory/material-issue/${other._id}/cancel`, { reason: 'job stopped at the press' })]);
    both.forEach((r) => expect(r.status).toBeLessThan(500));
    const final = (await A.ok.get(`/inventory/material-issue/${other._id}`)).issueStatus;
    const qty = (await figures('Race ink', bin._id, 'RI1')).quantity;
    if (final === 'issued') expect(qty).toBe(1);
    else expect([final, qty]).toEqual(['cancelled', 4]);
    await expectConsistent('issue confirm vs cancel');
  });

  test('two posts of one adjustment; two cancels of a submitted transfer', async () => {
    const glue = await opening({ itemName: 'Race glue', quantity: 10, rate: 7, batch: 'RG1' });
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'tins dented', items: [{ itemType: 'other', itemName: 'Race glue', inventoryStock: String(glue._id), location: String(bin._id), batchNumber: 'RG1', unit: 'Kg', adjustmentQty: -2 }] });
    await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    const posts = await Promise.all([A.post(`/inventory/adjustments/${adj._id}/post`), B.post(`/inventory/adjustments/${adj._id}/post`)]);
    oneWins(posts);
    expect(posts.filter((r) => !ok(r))[0].status).toBeLessThan(500);
    expect(await figures('Race glue', bin._id, 'RG1')).toEqual({ quantity: 8, rate: 7, value: 56 });
    expect(await ledgerRows(adj._id)).toHaveLength(1);
    await expectConsistent('adjustment posted once');

    const shelf = await fx.location({ fullName: 'Race shelf' });
    const t = await A.ok.post('/inventory/stock-transfers', { fromLocation: String(bin._id), toLocation: String(shelf._id), items: [{ inventoryStock: String(glue._id), quantity: 8 }] });
    await A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
    const cancels = await Promise.all([A.post(`/inventory/stock-transfers/${t._id}/cancel`, { reason: 'wrong shelf' }), B.post(`/inventory/stock-transfers/${t._id}/cancel`, { reason: 'wrong shelf' })]);
    oneWins(cancels);
    expect(await figures('Race glue', bin._id, 'RG1')).toEqual({ quantity: 8, rate: 7, value: 56 });
    expect(await figures('Race glue', shelf._id, 'RG1')).toEqual({ quantity: 0, rate: 7, value: 0 });
    expect((await ledgerRows(t._id)).filter((r) => r.reversalOf)).toHaveLength(2);
    await expectConsistent('transfer cancelled once');
  });

  test('two generate-adjustments of one audit: one adjustment, the other request refused cleanly', async () => {
    const shelf = await fx.location({ fullName: 'Race count shelf' });
    await opening({ itemName: 'Race tape', quantity: 10, rate: 2, location: shelf });
    const audit = await A.ok.post('/inventory/audits', { auditTitle: 'Race count', auditDate: today, locations: [String(shelf._id)] });
    await A.ok.post(`/inventory/audits/${audit._id}/initialize`);
    await A.ok.post(`/inventory/audits/${audit._id}/start`);
    await A.ok.post(`/inventory/audits/${audit._id}/count/0`, { physicalQty: 7 });
    await A.ok.post(`/inventory/audits/${audit._id}/submit`);
    await B.ok.post(`/inventory/audits/${audit._id}/complete`, { remarks: 'ok' });
    const runs = await Promise.all([A.post(`/inventory/audits/${audit._id}/generate-adjustments`), B.post(`/inventory/audits/${audit._id}/generate-adjustments`)]);
    oneWins(runs);
    const loser = runs.find((r) => !ok(r));
    expect([400, 409]).toContain(loser.status);
    expect(await StockAdjustment.countDocuments({ inventoryAudit: audit._id })).toBe(1);
    expect((await A.ok.get(`/inventory/audits/${audit._id}`)).adjustmentIds).toHaveLength(1);
    expect(await figures('Race tape', shelf._id)).toEqual({ quantity: 10, rate: 2, value: 20 });
    await expectConsistent('audit adjustments generated once');
  });
});
