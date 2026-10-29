/**
 * GRN → QC → stock → PO received → return (modules/inventory/services/grn.service.js and what it drives).
 * The receive side of the module end to end: partial receipts, over-receipt, QC split into stock / quarantine,
 * PO re-summing, cancel with full reversal, and two receipts racing for the same PO line.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const grnService = require('../../modules/inventory/services/grn.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const Supplier = require('../../modules/master/models/supplier.model');

const { PurchaseOrder, GRN, PurchaseReturn, InventoryStock, InventoryLocation } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();

const makePo = async ({ quantity = 100, rate = 10 } = {}) => {
  const supplier = await Supplier.create({ supplierName: 'Test Supplier', status: 1 });
  return PurchaseOrder.create({
    poNumber: await PurchaseOrder.generatePONumber(),
    supplier: supplier._id,
    poDate: new Date(),
    expectedDeliveryDate: new Date(),
    poStatus: 'sent_to_vendor',
    docstatus: 1,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP-230', quantity, unit: 'kg', rate, gstPercent: 18, amount: quantity * rate, taxableAmount: quantity * rate }],
    subtotal: quantity * rate,
    totalAmount: quantity * rate * 1.18,
    status: 1,
    createdBy: user,
  });
};

const receive = async (po, loc, receivedQty, extra = {}) => grnService.create({
  purchaseOrder: po._id,
  receiptDate: new Date(),
  items: [{ poItemIndex: 0, receivedQty, storageLocation: loc._id, locationName: loc.fullName, batchNumber: 'B1', ...extra }],
}, user);

/** Receive → QC with the given split → post. Returns the posting outcome. */
const receiveAndPost = async (po, loc, receivedQty, qc = {}) => {
  const grn = await receive(po, loc, receivedQty);
  await grnService.submitForQC(grn._id, user);
  await grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: receivedQty, ...qc }] }, user);
  return grnService.postToInventory(grn._id, user);
};

const stockAt = (loc) => InventoryStock.findOne({ itemName: 'Kraft paper', location: loc._id, batchNumber: 'B1', status: 1 }).lean();
const poNow = (po) => PurchaseOrder.findById(po._id).lean();

describe('receiving against a PO', () => {
  test('a GRN carries the PO line (rate, unit) and claims the line until posted', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const grn = await receive(po, loc, 60);
    expect(grn).toMatchObject({ grnStatus: 'draft', docstatus: 0, subtotal: 600 });
    expect(grn.items[0]).toMatchObject({ orderedQty: 100, receivedQty: 60, acceptedQty: 60, rate: 10, unit: 'kg', qcStatus: 'pending' });
    // The open draft already claims 60 of the 100
    await expect(receive(po, loc, 50)).rejects.toThrow(/only 40 kg can still be received/);
  });

  test('a GRN needs a PO that was sent to the supplier', async () => {
    const po = await makePo();
    await PurchaseOrder.updateOne({ _id: po._id }, { $set: { poStatus: 'approved', docstatus: 1 } });
    const loc = await fx.location();
    await expect(receive(po, loc, 10)).rejects.toThrow(/send it to the supplier first/);
  });

  test('over-receipt is refused beyond the tolerance setting', async () => {
    const po = await makePo();
    const loc = await fx.location();
    await expect(receive(po, loc, 101)).rejects.toThrow(/only 100 kg can still be received/);
    await fx.setting('over_receipt_tolerance_percent', 5);
    const grn = await receive(po, loc, 105);
    expect(grn.items[0].receivedQty).toBe(105);
    await expect(receive(po, loc, 1)).rejects.toThrow(/can still be received/);
  });

  test('two receipts for the same line at the same time cannot together exceed the order', async () => {
    const po = await makePo({ quantity: 10 });
    const loc = await fx.location();
    const results = await Promise.allSettled([receive(po, loc, 8), receive(po, loc, 8)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')[0].reason.message).toMatch(/can still be received/);
  });
});

describe('QC and posting', () => {
  test('everything accepted: stock in, PO partially received, no return', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const outcome = await receiveAndPost(po, loc, 60);
    expect(outcome.purchaseReturn).toBeNull();
    expect(outcome.grn).toMatchObject({ grnStatus: 'posted', docstatus: 1, postedToInventory: true });
    const stock = await stockAt(loc);
    // Stock is kept in the canonical spelling of the unit ("kg" → "Kg")
    expect(stock).toMatchObject({ quantity: 60, rate: 10, unit: 'Kg' });
    const after = await poNow(po);
    expect(after.poStatus).toBe('partially_received');
    expect(after.items[0]).toMatchObject({ receivedQty: 60, pendingQty: 40 });
  });

  test('a second receipt completes the PO', async () => {
    const po = await makePo();
    const loc = await fx.location();
    await receiveAndPost(po, loc, 60);
    await receiveAndPost(po, loc, 40);
    expect((await stockAt(loc)).quantity).toBe(100);
    const after = await poNow(po);
    expect(after.poStatus).toBe('received');
    expect(after.items[0]).toMatchObject({ receivedQty: 100, pendingQty: 0 });
    await expect(receive(po, loc, 1)).rejects.toThrow(/is fully received; nothing is left to receive|can still be received/);
  });

  test('QC split: accepted goes to the bin, rejected to the quarantine bin, a draft return is opened', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const outcome = await receiveAndPost(po, loc, 60, { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' });
    expect((await stockAt(loc)).quantity).toBe(50);
    const quarantine = await InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
    const held = await InventoryStock.findOne({ itemName: 'Kraft paper', location: quarantine._id, status: 1 }).lean();
    expect(held.quantity).toBe(10);
    // Rejected goods are never "received" on the PO
    const after = await poNow(po);
    expect(after.items[0].receivedQty).toBe(50);
    expect(after.poStatus).toBe('partially_received');
    const pr = await PurchaseReturn.findById(outcome.purchaseReturn._id).lean();
    expect(pr).toMatchObject({ returnStatus: 'draft', disposition: 'return_to_vendor' });
    expect(pr.items[0]).toMatchObject({ rejectedQty: 10, returnQty: 10 });
  });

  test('QC quantities must add up to what was received; a rejection needs a reason', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const grn = await receive(po, loc, 60);
    await grnService.submitForQC(grn._id, user);
    await expect(grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 5 }] }, user)).rejects.toThrow(/must equal received/);
    await expect(grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10 }] }, user)).rejects.toThrow(/choose the rejection reason/);
    await expect(grnService.postToInventory(grn._id, user)).rejects.toThrow(/Finish the quality check/);
  });

  test('QC is accepted + rejected only: a sample quantity is not taken, the two must add up to what was received', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const grn = await receive(po, loc, 60);
    await grnService.submitForQC(grn._id, user);
    // A sample quantity from an older client is ignored: 59 accepted + 0 rejected is not the 60 received
    await expect(grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 59, rejectedQty: 0, sampleDestroyedQty: 1 }] }, user)).rejects.toThrow(/accepted \(59\) \+ rejected \(0\) must equal received \(60\)/);
    await grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 60 }] }, user);
    await grnService.postToInventory(grn._id, user);
    expect((await stockAt(loc)).quantity).toBe(60);
    const rows = await fx.ledgerOf((await stockAt(loc))._id);
    expect(rows.map((r) => r.quantity)).toEqual([60]);
    expect((await poNow(po)).items[0].receivedQty).toBe(60);
  });

  test('posting is idempotent: a second post is refused and stock is not doubled', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const { grn } = await receiveAndPost(po, loc, 60);
    await expect(grnService.postToInventory(grn._id, user)).rejects.toThrow(/already completed/);
    expect((await stockAt(loc)).quantity).toBe(60);
  });
});

describe('cancelling a posted GRN', () => {
  test('reverses the stock, re-sums the PO and cancels the draft return', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const outcome = await receiveAndPost(po, loc, 60, { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' });
    const cancelled = await grnService.cancelPosted(outcome.grn._id, user, 'wrong lot booked');
    expect(cancelled).toMatchObject({ grnStatus: 'cancelled', docstatus: 2, postedToInventory: false });
    expect(cancelled.cancellation.reversed).toBe(2);
    expect((await stockAt(loc)).quantity).toBe(0);
    const quarantine = await InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
    expect((await InventoryStock.findOne({ itemName: 'Kraft paper', location: quarantine._id }).lean()).quantity).toBe(0);
    const after = await poNow(po);
    expect(after.items[0].receivedQty).toBe(0);
    expect(after.poStatus).toBe('sent_to_vendor');
    expect((await PurchaseReturn.findById(outcome.purchaseReturn._id).lean()).returnStatus).toBe('cancelled');
    // The ledger still balances
    expect((await ledger.reconcile()).mismatches).toHaveLength(0);
  });

  test('is refused once part of the goods was issued', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const { grn } = await receiveAndPost(po, loc, 60);
    const stock = await stockAt(loc);
    await ledger.postStockMovement({ stockId: stock._id, qty: -30, transactionType: 'issue', referenceType: 'MaterialIssue', referenceId: fx.userId(), userId: user });
    await expect(grnService.cancelPosted(grn._id, user, 'undo receipt')).rejects.toThrow(/already issued, used or reserved/);
    expect((await GRN.findById(grn._id).lean()).grnStatus).toBe('posted');
    expect((await stockAt(loc)).quantity).toBe(30);
    expect((await poNow(po)).items[0].receivedQty).toBe(60);
  });

  test('needs a reason and a posted GRN', async () => {
    const po = await makePo();
    const loc = await fx.location();
    const grn = await receive(po, loc, 60);
    await expect(grnService.cancelPosted(grn._id, user, 'x')).rejects.toThrow(/Cannot cancel GRN in 'draft' status/);
  });
});
