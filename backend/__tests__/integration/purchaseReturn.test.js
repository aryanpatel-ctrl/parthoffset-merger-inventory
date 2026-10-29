/**
 * Purchase Return → replacement / debit note → re-order MR, and the two ways a draft return is cancelled
 * (kept / scrapped). Every path keeps the quarantine bin, the PO line and the MRs in agreement, and the
 * debit-note unwind restores all of it (modules/inventory/services/purchaseReturnFlow.service.js,
 * debitNote.service.js).
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const grnService = require('../../modules/inventory/services/grn.service');
const flow = require('../../modules/inventory/services/purchaseReturnFlow.service');
const debitNotes = require('../../modules/inventory/services/debitNote.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const Supplier = require('../../modules/master/models/supplier.model');

const { PurchaseOrder, PurchaseReturn, DebitNote, MaterialRequisition, InventoryStock, InventoryLocation } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();

/** PO 100 kg @ 10, GRN 60 with 10 rejected at QC → posted: 50 in the bin, 10 in quarantine, a draft return */
const rejectedReceipt = async () => {
  const supplier = await Supplier.create({ supplierName: 'Test Supplier', status: 1 });
  const po = await PurchaseOrder.create({
    poNumber: await PurchaseOrder.generatePONumber(), supplier: supplier._id, poDate: new Date(), expectedDeliveryDate: new Date(),
    poStatus: 'sent_to_vendor', docstatus: 1, status: 1, createdBy: user,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 100, unit: 'kg', rate: 10, gstPercent: 18, amount: 1000, taxableAmount: 1000 }],
    subtotal: 1000, totalAmount: 1180,
  });
  const loc = await fx.location();
  const grn = await grnService.create({ purchaseOrder: po._id, receiptDate: new Date(), items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: loc._id, locationName: loc.fullName, batchNumber: 'B1' }] }, user);
  await grnService.submitForQC(grn._id, user);
  await grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' }] }, user);
  const outcome = await grnService.postToInventory(grn._id, user);
  return { po, loc, grn, pr: await PurchaseReturn.findById(outcome.purchaseReturn._id) };
};

const binQty = async (loc) => (await InventoryStock.findOne({ itemName: 'Kraft paper', location: loc._id, batchNumber: 'B1' }).lean()).quantity;
const quarantineQty = async () => {
  const q = await InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
  const row = await InventoryStock.findOne({ itemName: 'Kraft paper', location: q._id }).lean();
  return row ? row.quantity : 0;
};
const poLine = async (po) => (await PurchaseOrder.findById(po._id).lean()).items[0];
const prNow = (pr) => PurchaseReturn.findById(pr._id).lean();
const plus = (days) => new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

describe('cancelling a draft return', () => {
  test('scrapped: quarantine is emptied, the PO line is closed short, the return is cancelled', async () => {
    const { po, loc, pr } = await rejectedReceipt();
    expect(await quarantineQty()).toBe(10);
    const cancelled = await flow.cancel(pr._id, user, 'crushed beyond use', 'scrapped');
    expect(cancelled).toMatchObject({ returnStatus: 'cancelled', docstatus: 2, disposition: 'scrap' });
    expect(await quarantineQty()).toBe(0);
    expect(await binQty(loc)).toBe(50);
    expect(await poLine(po)).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
    expect((await ledger.reconcile()).mismatches).toHaveLength(0);
  });

  test('kept: the goods move from quarantine into the bin and count as received on the PO', async () => {
    const { po, loc, pr } = await rejectedReceipt();
    const cancelled = await flow.cancel(pr._id, user, 'production accepts the shade', 'kept');
    expect(cancelled).toMatchObject({ returnStatus: 'cancelled', disposition: 'hold' });
    expect(await quarantineQty()).toBe(0);
    expect(await binQty(loc)).toBe(60);
    expect(await poLine(po)).toMatchObject({ receivedQty: 60, shortClosedQty: 0, pendingQty: 40 });
  });

  test('needs a reason and a disposition; a cancelled return cannot be cancelled again', async () => {
    const { pr } = await rejectedReceipt();
    await expect(flow.cancel(pr._id, user, 'x', 'kept')).rejects.toThrow(/at least 5 characters/);
    await expect(flow.cancel(pr._id, user, 'long enough reason')).rejects.toThrow(/kept.*scrapped/);
    await flow.cancel(pr._id, user, 'long enough reason', 'scrapped');
    await expect(flow.cancel(pr._id, user, 'long enough reason', 'scrapped')).rejects.toThrow(/cannot be cancelled/);
  });
});

describe('debit note', () => {
  test('with reorder_mr_auto_approve on, the urgent re-order MR is approved at once', async () => {
    const InventorySettings = require('mongoose').model('InventorySettings');
    await InventorySettings.updateOne({ settingKey: 'reorder_mr_auto_approve' }, { $set: { settingKey: 'reorder_mr_auto_approve', settingValue: true, valueType: 'boolean', category: 'approval', status: 1 } }, { upsert: true });
    try {
      const { pr } = await rejectedReceipt();
      const decided = await flow.recordDecision(pr._id, { type: 'debit_note', remarks: 'no stock to replace' }, { via: 'staff', userId: user });
      const mr = await MaterialRequisition.findById(decided.urgentRequisition._id || decided.urgentRequisition).lean();
      expect(mr).toMatchObject({ mrStatus: 'approved', docstatus: 1, isReorder: true });
    } finally {
      await InventorySettings.deleteOne({ settingKey: 'reorder_mr_auto_approve' });
    }
  });

  test('the supplier settles by debit note: DN accepted, PO closed short, urgent re-order MR raised', async () => {
    const { po, pr } = await rejectedReceipt();
    const decided = await flow.recordDecision(pr._id, { type: 'debit_note', remarks: 'no stock to replace' }, { via: 'staff', userId: user });
    expect(decided.returnStatus).toBe('debit_note_raised');
    expect(decided.decision.type).toBe('debit_note');

    const dn = await DebitNote.findById(decided.debitNote._id || decided.debitNote).lean();
    expect(dn).toMatchObject({ debitNoteStatus: 'accepted', docstatus: 1, subtotal: 100, totalAmount: 118, pendingAmount: 118 });
    expect(dn.items[0]).toMatchObject({ quantity: 10, rate: 10, amount: 100 });

    expect(await poLine(po)).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });

    const mr = await MaterialRequisition.findById(decided.urgentRequisition._id || decided.urgentRequisition).lean();
    // It goes to review like any MR (setting reorder_mr_auto_approve off by default)
    expect(mr).toMatchObject({ mrStatus: 'pending_approval', docstatus: 0, isReorder: true, mrType: 'supplementary', urgencyLevel: 'critical' });
    expect(mr.items[0]).toMatchObject({ itemName: 'Kraft paper', quantity: 10, referenceRate: 10 });
    expect(String(mr.sourcePurchaseReturn)).toBe(String(pr._id));

    // Goods go back on a truck: quarantine empties
    await flow.recordGoodsReturned(pr._id, user, { dispatchChallanNo: 'DC-1', vehicleNumber: 'GJ-01-XX-1234' });
    expect(await quarantineQty()).toBe(0);

    // The debit note is settled in full: the return closes
    const settled = await debitNotes.recordSettlement(dn._id, { settledAmount: 118, settledAgainst: 'INV-9' }, user);
    expect(settled).toMatchObject({ debitNoteStatus: 'settled', pendingAmount: 0 });
    expect((await prNow(pr)).returnStatus).toBe('closed');
  });

  test('a disputed debit note that is withdrawn restores the PO line, reopens the return and cancels the unused re-order', async () => {
    const { po, pr } = await rejectedReceipt();
    const decided = await flow.recordDecision(pr._id, { type: 'debit_note' }, { via: 'staff', userId: user });
    const dnId = decided.debitNote._id || decided.debitNote;
    await debitNotes.markDisputed(dnId, 'we delivered to spec', user);
    const cancelled = await debitNotes.cancel(dnId, 'agreed with the supplier, goods were fine', user);
    expect(cancelled).toMatchObject({ debitNoteStatus: 'cancelled', docstatus: 2 });

    expect(await poLine(po)).toMatchObject({ receivedQty: 50, shortClosedQty: 0, pendingQty: 50 });
    const reopened = await prNow(pr);
    expect(reopened.returnStatus).toBe('sent_to_vendor');
    expect(reopened.decision).toBeUndefined();
    expect(reopened.debitNote).toBeUndefined();
    const mr = await MaterialRequisition.findById(decided.urgentRequisition._id || decided.urgentRequisition).lean();
    expect(mr.mrStatus).toBe('cancelled');

    // The supplier can decide again
    const again = await flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(7) }, { via: 'staff', userId: user });
    expect(again.returnStatus).toBe('replacement_pending');
  });

  test('a settled or partly settled debit note cannot be withdrawn; a decision is taken once', async () => {
    const { pr } = await rejectedReceipt();
    const decided = await flow.recordDecision(pr._id, { type: 'debit_note' }, { via: 'staff', userId: user });
    const dnId = decided.debitNote._id || decided.debitNote;
    await expect(flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(3) }, { via: 'staff', userId: user })).rejects.toThrow(/already has a decision|cannot take a decision/);
    await debitNotes.recordSettlement(dnId, { settledAmount: 50 }, user);
    await debitNotes.markDisputed(dnId, 'late dispute', user).catch(() => {});
    await expect(debitNotes.cancel(dnId, 'withdraw it please', user)).rejects.toThrow(/partly settled|Cannot cancel|cannot be cancelled/);
  });
});

describe('replacement', () => {
  test('the supplier replaces: the PO stays open, the replacement GRN completes the return', async () => {
    const { po, loc, pr } = await rejectedReceipt();
    const decided = await flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(10) }, { via: 'staff', userId: user });
    expect(decided).toMatchObject({ returnStatus: 'replacement_pending', resolutionType: 'replacement' });
    expect(decided.replacement.expectedQty).toBe(10);
    expect(await poLine(po)).toMatchObject({ receivedQty: 50, shortClosedQty: 0 });
    await flow.recordGoodsReturned(pr._id, user, {});
    expect(await quarantineQty()).toBe(0);

    // The remaining 50 of the order arrive, 10 of them are the replacement
    const grn = await grnService.create({ purchaseOrder: po._id, receiptDate: new Date(), items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: loc._id, locationName: loc.fullName, batchNumber: 'B1' }] }, user);
    await grnService.submitForQC(grn._id, user);
    await grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: 50 }] }, user);
    const outcome = await grnService.postToInventory(grn._id, user);
    expect(outcome.replaced).toContain(decided.returnNumber);
    const done = await prNow(pr);
    expect(done.returnStatus).toBe('replacement_received');
    expect(done.items[0].replacedQty).toBe(10);
    expect(await binQty(loc)).toBe(100);
    expect(await poLine(po)).toMatchObject({ receivedQty: 100, pendingQty: 0 });
    expect((await PurchaseOrder.findById(po._id).lean()).poStatus).toBe('received');
  });

  test('a late replacement is switched to a debit note for what is still owed', async () => {
    const { po, pr } = await rejectedReceipt();
    await flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(1) }, { via: 'staff', userId: user });
    const switched = await flow.switchToDebitNote(pr._id, user, 'supplier never shipped the replacement');
    expect(switched.returnStatus).toBe('debit_note_raised');
    expect(switched.decisionHistory).toHaveLength(1);
    expect(await poLine(po)).toMatchObject({ shortClosedQty: 10 });
    expect(await DebitNote.countDocuments({ purchaseReturn: pr._id, debitNoteStatus: 'accepted' })).toBe(1);
  });

  test('the promised date must be a real date, not in the past, not too far ahead', async () => {
    const { pr } = await rejectedReceipt();
    await expect(flow.recordDecision(pr._id, { type: 'replacement', promisedDate: 'soon' }, { via: 'staff', userId: user })).rejects.toThrow(/Enter the date/);
    await expect(flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(-3) }, { via: 'staff', userId: user })).rejects.toThrow(/cannot be in the past/);
    await expect(flow.recordDecision(pr._id, { type: 'replacement', promisedDate: plus(400) }, { via: 'staff', userId: user })).rejects.toThrow(/within/);
  });
});

describe('GRN cancel with a return', () => {
  test('a posted GRN cannot be cancelled once its return was decided', async () => {
    const { grn, pr } = await rejectedReceipt();
    await flow.recordDecision(pr._id, { type: 'debit_note' }, { via: 'staff', userId: user });
    await expect(grnService.cancelPosted(grn._id, user, 'booked twice')).rejects.toThrow(/decided by the supplier|Settle the return first/);
  });
});
