/**
 * Phase 1 correctness rules (docs/inventory-audit-2026-10-18.md §6): units on adjustment and issue lines (S4),
 * no plain transfer out of a held bin (S5), expired lots never issued (S10), gate entry released when a posted GRN
 * is cancelled (S15), PO "closed" when part of it was closed short (P-05), an award re-checked against the MR's
 * need when the PO is made (P-04), and no MR self-approval (P-11).
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const adjustments = require('../../modules/inventory/services/stockAdjustment.service');
const issues = require('../../modules/inventory/services/materialIssue.service');
const transfers = require('../../modules/inventory/services/stockTransfer.service');
const gateEntries = require('../../modules/inventory/services/gateEntry.service');
const grnService = require('../../modules/inventory/services/grn.service');
const poService = require('../../modules/inventory/services/purchaseOrder.service');
const rfqService = require('../../modules/inventory/services/vendorRFQ.service');
const mrService = require('../../modules/inventory/services/materialRequisition.service');
const flow = require('../../modules/inventory/services/purchaseReturnFlow.service');
const Supplier = require('../../modules/master/models/supplier.model');

const { PurchaseOrder, MaterialRequisition, GateEntry } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const other = fx.userId();
const plus = (days) => new Date(Date.now() + days * 864e5);

const sentPo = async (quantity = 100) => {
  const supplier = await Supplier.create({ supplierName: 'S', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  return PurchaseOrder.create({
    poNumber: await PurchaseOrder.generatePONumber(), supplier: supplier._id, poDate: new Date(), expectedDeliveryDate: plus(5),
    poStatus: 'sent_to_vendor', docstatus: 1, status: 1, createdBy: user,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'kg', rate: 10, gstPercent: 0, amount: quantity * 10, taxableAmount: quantity * 10 }],
    subtotal: quantity * 10, totalAmount: quantity * 10,
  });
};
const receiveAndPost = async (po, loc, receivedQty, qc = {}, extra = {}) => {
  const grn = await grnService.create({ purchaseOrder: po._id, receiptDate: new Date(), items: [{ poItemIndex: 0, receivedQty, storageLocation: loc._id, locationName: loc.fullName, batchNumber: 'B1' }], ...extra }, user);
  await grnService.submitForQC(grn._id, user);
  await grnService.completeQualityCheck(grn._id, { items: [{ itemIndex: 0, acceptedQty: receivedQty, ...qc }] }, user);
  return grnService.postToInventory(grn._id, user);
};
const poStatus = async (po) => (await PurchaseOrder.findById(po._id).lean()).poStatus;

describe('S4 units', () => {
  test('an adjustment line in another unit than the stock row is refused at posting', async () => {
    const row = await fx.stock({ itemName: 'Art paper', unit: 'Sheets', quantity: 500, rate: 2 });
    const adj = await adjustments.create({
      adjustmentType: 'increase', adjustmentDate: new Date(), reasonCode: 'found',
      items: [{ itemType: 'other', itemName: 'Art paper', inventoryStock: row._id, location: row.location, unit: 'Ream', adjustmentQty: 2 }],
    }, user);
    await adjustments.submitForApproval(adj._id, user);
    await expect(adjustments.postToInventory(adj._id, user)).rejects.toThrow(/stocked in Sheets; this movement is in Ream/);
    expect((await fx.reload(row._id)).quantity).toBe(500);
  });

  test('an issue line in another unit than the lot is refused', async () => {
    const loc = await fx.location();
    await fx.stock({ itemName: 'Art paper', unit: 'Sheets', quantity: 500, rate: 2, location: loc._id });
    const issue = await issues.create({ issueDate: new Date(), issuedTo: other, items: [{ itemType: 'other', itemName: 'Art paper', issuedQty: 5, unit: 'Kg' }] }, user);
    await expect(issues.confirmIssue(issue._id, user)).rejects.toThrow(/stocked in Sheets; this issue line is in Kg/);
  });
});

describe('S5 held bins', () => {
  test('a plain transfer out of quarantine is refused; a release from quarantine is the only way out', async () => {
    const quarantine = await fx.location({ locationType: 'quarantine' });
    const bin = await fx.location();
    const held = await fx.stock({ itemName: 'Kraft paper', quantity: 10, location: quarantine._id });
    const good = await fx.stock({ itemName: 'Kraft paper', quantity: 10, location: bin._id });
    await expect(transfers.create({ purpose: 'transfer', fromLocation: quarantine._id, toLocation: bin._id, items: [{ inventoryStock: held._id, quantity: 5 }] }, user))
      .rejects.toThrow(/Goods in a quarantine bin cannot be moved with a transfer/);
    await expect(transfers.create({ purpose: 'putaway', fromLocation: quarantine._id, toLocation: bin._id, items: [{ inventoryStock: held._id, quantity: 5 }] }, user))
      .rejects.toThrow(/cannot be moved/);
    await expect(transfers.create({ purpose: 'release_from_quarantine', fromLocation: bin._id, toLocation: bin._id, items: [{ inventoryStock: good._id, quantity: 5 }] }, user))
      .rejects.toThrow(/starts in the quarantine bin|same bin/);
    const release = await transfers.create({ purpose: 'release_from_quarantine', fromLocation: quarantine._id, toLocation: bin._id, items: [{ inventoryStock: held._id, quantity: 5 }] }, user);
    expect(release.transferStatus).toBe('draft');
  });
});

describe('S10 expired lots', () => {
  test('an expired lot is skipped; when only expired lots remain nothing is issued', async () => {
    const loc = await fx.location();
    const expired = await fx.stock({ itemName: 'Varnish', unit: 'Ltr', quantity: 10, location: loc._id, batchNumber: 'OLD', expiryDate: plus(-1) });
    const fresh = await fx.stock({ itemName: 'Varnish', unit: 'Ltr', quantity: 10, location: loc._id, batchNumber: 'NEW', expiryDate: plus(90) });
    const draft = (qty) => issues.create({ issueDate: new Date(), issuedTo: other, items: [{ itemType: 'other', itemName: 'Varnish', issuedQty: qty, unit: 'Ltr' }] }, user);
    await issues.confirmIssue((await draft(10))._id, user);
    expect((await fx.reload(fresh._id)).quantity).toBe(0);
    expect((await fx.reload(expired._id)).quantity).toBe(10);
    await expect(issues.confirmIssue((await draft(1))._id, user)).rejects.toThrow(/No stock of "Varnish" is available|Only 0 Ltr of "Varnish"/);
  });
});

describe('S15 gate entry', () => {
  test('cancelling a posted GRN opens its gate entry again', async () => {
    const po = await sentPo();
    const loc = await fx.location();
    const entry = await gateEntries.create({ purchaseOrder: po._id, vehicleNumber: 'GJ-01-AA-1111', items: [{ poItemId: po.items[0]._id, challanQty: 60 }] }, user);
    expect(entry.entryStatus).toBe('open');
    const { grn } = await receiveAndPost(po, loc, 60, {}, { gateEntry: entry._id });
    expect((await GateEntry.findById(entry._id).lean())).toMatchObject({ entryStatus: 'received' });
    await grnService.cancelPosted(grn._id, user, 'wrong vehicle booked');
    const after = await GateEntry.findById(entry._id).lean();
    expect(after.entryStatus).toBe('open');
    expect(after.grn).toBeUndefined();
  });
});

describe('P-05 PO closed', () => {
  test('a buyer short close that leaves nothing open makes the PO Closed, not Received', async () => {
    const po = await sentPo();
    const loc = await fx.location();
    await receiveAndPost(po, loc, 60);
    expect(await poStatus(po)).toBe('partially_received');
    const closed = await poService.shortClose(po._id, user, { lines: [{ poItemId: po.items[0]._id, qty: 40 }], reason: 'supplier out of stock' });
    expect(closed.poStatus).toBe('closed');
    expect(closed.items[0]).toMatchObject({ receivedQty: 60, shortClosedQty: 40, pendingQty: 0 });
  });

  test('a scrapped rejection that closes the last open quantity makes the PO Closed; a full receipt stays Received', async () => {
    const po = await sentPo(60);
    const loc = await fx.location();
    const outcome = await receiveAndPost(po, loc, 60, { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' });
    await flow.cancel(outcome.purchaseReturn._id, user, 'crushed beyond use', 'scrapped');
    expect(await poStatus(po)).toBe('closed');

    const full = await sentPo(60);
    await receiveAndPost(full, loc, 60);
    expect(await poStatus(full)).toBe('received');
  });

  test('a debit note closes the PO; withdrawing it reopens the PO', async () => {
    const po = await sentPo(60);
    const loc = await fx.location();
    const outcome = await receiveAndPost(po, loc, 60, { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' });
    const decided = await flow.recordDecision(outcome.purchaseReturn._id, { type: 'debit_note' }, { via: 'staff', userId: user });
    expect(await poStatus(po)).toBe('closed');
    const debitNotes = require('../../modules/inventory/services/debitNote.service');
    const dnId = decided.debitNote._id || decided.debitNote;
    await debitNotes.markDisputed(dnId, 'goods were fine', user);
    await debitNotes.cancel(dnId, 'agreed with the supplier after all', user);
    expect(await poStatus(po)).toBe('partially_received');
  });
});

describe('P-04 award re-checked against the MR', () => {
  test('stock that arrived for the MR after the RFQ went out shrinks what the award may order', async () => {
    const mr = await MaterialRequisition.create({
      requisitionNo: await MaterialRequisition.generateRequisitionNo(), requestedBy: other, requiredDate: plus(10), origin: 'job_card',
      jobCard: new mongoose.Types.ObjectId(), mrStatus: 'approved', docstatus: 1, approvedAt: new Date(), approvedBy: user,
      items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 100, unit: 'Kg' }], status: 1, createdBy: user,
    });
    const a = await Supplier.create({ supplierName: 'A', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
    const rfq = await rfqService.create({
      materialRequisition: mr._id, rfqDate: new Date(), validUntil: plus(5), suppliers: [{ supplier: a._id }],
      items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 100, unit: 'Kg', mrItemIndex: 0 }],
    }, user);
    await rfqService.sendToSuppliers(rfq._id, user, 'manual');
    const { quote } = await rfqService.recordQuote(rfq._id, { supplier: a._id, quoteDate: new Date(), validUntil: plus(30), items: [{ rfqItemIndex: 0, itemName: 'Kraft paper', quotedQty: 100, unit: 'Kg', rate: 9 }] }, user);
    await rfqService.selectQuote(rfq._id, quote._id, user, 'only one');

    // Meanwhile 70 Kg of the same paper is in free stock (the Job Card MR's need falls to 30)
    const loc = await fx.location();
    await fx.stock({ itemName: 'Kraft paper', itemCode: 'KP', unit: 'Kg', quantity: 70, location: loc._id });

    await expect(rfqService.generatePurchaseOrder(rfq._id, user)).rejects.toThrow(/still needs only 30 Kg to be bought/);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id })).toBe(0);
    expect((await rfqService.getById(rfq._id)).rfqStatus).toBe('closed');
  });
});

describe('P-11 MR self-approval', () => {
  const pendingMr = async (requestedBy) => MaterialRequisition.create({
    requisitionNo: await MaterialRequisition.generateRequisitionNo(), requestedBy, requiredDate: plus(10), origin: 'job_card',
    jobCard: new mongoose.Types.ObjectId(), mrStatus: 'pending_approval', docstatus: 0,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 10, unit: 'Kg' }], status: 1, createdBy: requestedBy,
  });

  test('the requester cannot approve their own MR unless his role holds "Approve own MR"', async () => {
    const mr = await pendingMr(user);
    await expect(mrService.approve(mr._id, user, 'approving my own request')).rejects.toThrow(/only a role with 'Approve own MR' may approve it/);
    await mrService.approve(mr._id, other, 'looks right');
    expect((await MaterialRequisition.findById(mr._id).lean()).mrStatus).toBe('approved');

    // A one-person store: the role holds the own right (the setting mr_allow_self_approval is no longer read)
    await fx.setting('mr_allow_self_approval', true, 'approval');
    const stillRefused = await pendingMr(user);
    await expect(mrService.approve(stillRefused._id, user, 'the setting no longer allows it')).rejects.toThrow(/Approve own MR/);
    const owner = await fx.userWith(['materialRequisition_approve', 'materialRequisition_approveOwn']);
    const own = await pendingMr(owner);
    await mrService.approve(own._id, owner, 'one-person store');
    expect((await MaterialRequisition.findById(own._id).lean()).mrStatus).toBe('approved');
  });
});
