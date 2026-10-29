/**
 * Material Issue (modules/inventory/services/materialIssue.service.js): draft → issued (stock out, FEFO over lots)
 * → returns (back to the lots, or to quarantine) → cancel (reversal). MR issued quantities are re-summed.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const issues = require('../../modules/inventory/services/materialIssue.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');

const { MaterialRequisition, InventoryStock, InventoryLocation } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const worker = fx.userId();

const line = (qty, extra = {}) => ({ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', issuedQty: qty, unit: 'Kg', ...extra });
const draft = (qty, extra = {}, header = {}) => issues.create({ issueDate: new Date(), issuedTo: worker, issueType: 'full', items: [line(qty, extra)], ...header }, user);
const lot = (overrides) => fx.stock({ itemName: 'Kraft paper', itemCode: 'KP', unit: 'Kg', rate: 10, ...overrides });
const qtyOf = async (row) => (await fx.reload(row._id)).quantity;

describe('confirm', () => {
  test('takes the quantity out of stock, oldest lot first, and records the lots on the line', async () => {
    const loc = await fx.location();
    const old = await lot({ quantity: 30, location: loc._id, locationName: loc.fullName, batchNumber: 'OLD' });
    const fresh = await lot({ quantity: 30, location: loc._id, locationName: loc.fullName, batchNumber: 'NEW' });
    const issue = await draft(40);
    expect(issue).toMatchObject({ issueStatus: 'draft' });
    const confirmed = await issues.confirmIssue(issue._id, user);
    expect(confirmed).toMatchObject({ issueStatus: 'issued', docstatus: 1 });
    expect(await qtyOf(old)).toBe(0);
    expect(await qtyOf(fresh)).toBe(20);
    const allocations = confirmed.items[0].stockAllocations.map((a) => [String(a.inventoryStock), a.quantity]);
    expect(allocations).toEqual([[String(old._id), 30], [String(fresh._id), 10]]);
    expect(confirmed.items[0].rate).toBe(10);
  });

  test('the lot expiring first goes first (FEFO) even when it arrived later', async () => {
    const loc = await fx.location();
    const later = await lot({ quantity: 10, location: loc._id, batchNumber: 'A', expiryDate: new Date('2030-01-01') });
    const soon = await lot({ quantity: 10, location: loc._id, batchNumber: 'B', expiryDate: new Date('2027-01-01') });
    await issues.confirmIssue((await draft(5))._id, user);
    expect(await qtyOf(soon)).toBe(5);
    expect(await qtyOf(later)).toBe(10);
  });

  test('refuses when the stock is short, and nothing is issued at all', async () => {
    const loc = await fx.location();
    const row = await lot({ quantity: 30, location: loc._id });
    const issue = await draft(40);
    await expect(issues.confirmIssue(issue._id, user)).rejects.toThrow(/Only 30 Kg of "Kraft paper" can be issued. Nothing was issued/);
    expect(await qtyOf(row)).toBe(30);
    expect((await issues.getById(issue._id)).issueStatus).toBe('draft');
  });

  test('never issues from quarantine, and a chosen lot is the only candidate', async () => {
    const quarantine = await fx.location({ locationType: 'quarantine' });
    await lot({ quantity: 50, location: quarantine._id });
    await expect(issues.confirmIssue((await draft(5))._id, user)).rejects.toThrow(/Only 0 Kg of "Kraft paper" can be issued/);

    const loc = await fx.location();
    const a = await lot({ quantity: 10, location: loc._id, batchNumber: 'A' });
    const b = await lot({ quantity: 10, location: loc._id, batchNumber: 'B' });
    await issues.confirmIssue((await draft(5, { inventoryStock: b._id }))._id, user);
    expect(await qtyOf(a)).toBe(10);
    expect(await qtyOf(b)).toBe(5);
  });

  test('a confirmed issue cannot be confirmed again; two confirms on the last stock cannot both win', async () => {
    const loc = await fx.location();
    await lot({ quantity: 10, location: loc._id });
    const one = await draft(8);
    const two = await draft(8);
    const results = await Promise.allSettled([issues.confirmIssue(one._id, user), issues.confirmIssue(two._id, user)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const winner = results.find((r) => r.status === 'fulfilled').value;
    await expect(issues.confirmIssue(winner._id, user)).rejects.toThrow(/only a draft issue can be confirmed/);
  });
});

describe('returns', () => {
  test('a partial return goes back to the lots it came from, newest allocation first', async () => {
    const loc = await fx.location();
    const old = await lot({ quantity: 30, location: loc._id, batchNumber: 'OLD' });
    const fresh = await lot({ quantity: 30, location: loc._id, batchNumber: 'NEW' });
    const issue = await issues.confirmIssue((await draft(40))._id, user);
    const returned = await issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 15, reason: 'left over' }, user);
    expect(returned.issueStatus).toBe('partially_returned');
    expect(returned.items[0]).toMatchObject({ returnedQty: 15, consumedQty: 25 });
    expect(await qtyOf(fresh)).toBe(30); // 10 of the 15 fill NEW again
    expect(await qtyOf(old)).toBe(5); // the other 5 go back to OLD
    await expect(issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 26, reason: 'x' }, user)).rejects.toThrow(/at most 25 can be returned/);
    const all = await issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 25, reason: 'job cancelled' }, user);
    expect(all.issueStatus).toBe('returned');
    expect(await qtyOf(old)).toBe(30);
  });

  test('rejected at the machine: the return goes to quarantine, not back to the usable lot', async () => {
    const loc = await fx.location();
    const row = await lot({ quantity: 30, location: loc._id, batchNumber: 'L1' });
    const issue = await issues.confirmIssue((await draft(10))._id, user);
    await expect(issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 4, returnTo: 'quarantine', reason: 'bad' }, user)).rejects.toThrow(/at least 5 characters/);
    await issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 4, returnTo: 'quarantine', reason: 'wrong shade on press' }, user);
    expect(await qtyOf(row)).toBe(20);
    const quarantine = await InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
    const held = await InventoryStock.findOne({ itemName: 'Kraft paper', location: quarantine._id }).lean();
    expect(held).toMatchObject({ quantity: 4, batchNumber: 'L1' });
  });
});

describe('cancel', () => {
  test('cancelling an issued document puts the stock back by reversal', async () => {
    const loc = await fx.location();
    const row = await lot({ quantity: 30, location: loc._id });
    const issue = await issues.confirmIssue((await draft(12))._id, user);
    const cancelled = await issues.cancel(issue._id, user, 'issued to the wrong job');
    expect(cancelled).toMatchObject({ issueStatus: 'cancelled', docstatus: 2 });
    expect(cancelled.cancellation.reversed).toBe(1);
    expect(await qtyOf(row)).toBe(30);
    // The issue row and its reversal add up to zero (the 30 itself is a legacy balance without ledger rows)
    expect((await ledger.ledgerTotals([row._id])).get(String(row._id)).qty).toBe(0);
  });

  test('is refused after a return, and a draft cancel touches no stock', async () => {
    const loc = await fx.location();
    const row = await lot({ quantity: 30, location: loc._id });
    const issue = await issues.confirmIssue((await draft(12))._id, user);
    await issues.recordReturn(issue._id, { itemIndex: 0, returnedQty: 2, reason: 'left' }, user);
    await expect(issues.cancel(issue._id, user, 'undo please')).rejects.toThrow(/already returned/);
    const d = await draft(5);
    await issues.cancel(d._id, user);
    expect((await issues.getById(d._id)).issueStatus).toBe('cancelled');
    expect(await qtyOf(row)).toBe(20);
  });
});

describe('against a material requisition', () => {
  const approvedMr = async (quantity) => MaterialRequisition.create({
    requisitionNo: await MaterialRequisition.generateRequisitionNo(),
    requestedBy: user,
    requiredDate: new Date(),
    origin: 'job_card',
    jobCard: new mongoose.Types.ObjectId(),
    mrStatus: 'approved',
    docstatus: 1,
    approvedAt: new Date(),
    approvedBy: user,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity, unit: 'Kg' }],
    status: 1,
    createdBy: user,
  });

  test('issued quantities are re-summed on the MR and capped at what is left', async () => {
    const loc = await fx.location();
    await lot({ quantity: 100, location: loc._id });
    const mr = await approvedMr(50);
    const first = await draft(30, { mrItemIndex: 0 }, { materialRequisition: mr._id });
    await issues.confirmIssue(first._id, user);
    let fresh = await MaterialRequisition.findById(mr._id).lean();
    expect(fresh.items[0].issuedQty).toBe(30);
    expect(fresh.mrStatus).toBe('partially_fulfilled');

    await expect(draft(25, { mrItemIndex: 0 }, { materialRequisition: mr._id })).rejects.toThrow(/only 20 Kg left to issue, 25 requested/);
    const second = await draft(20, { mrItemIndex: 0 }, { materialRequisition: mr._id });
    await issues.confirmIssue(second._id, user);
    fresh = await MaterialRequisition.findById(mr._id).lean();
    expect(fresh.items[0].issuedQty).toBe(50);
    expect(fresh.mrStatus).toBe('fulfilled');

    // A return frees the MR again; cancelling the first issue frees it further
    await issues.recordReturn(second._id, { itemIndex: 0, returnedQty: 5, reason: 'left over' }, user);
    fresh = await MaterialRequisition.findById(mr._id).lean();
    expect(fresh.items[0].issuedQty).toBe(45);
    expect(fresh.mrStatus).toBe('partially_fulfilled');
    await issues.cancel(first._id, user, 'wrong job card');
    fresh = await MaterialRequisition.findById(mr._id).lean();
    expect(fresh.items[0].issuedQty).toBe(15);
  });

  test('an MR that is not approved, or has no Job Card, cannot be issued against', async () => {
    const mr = await approvedMr(10);
    await MaterialRequisition.updateOne({ _id: mr._id }, { $set: { mrStatus: 'pending_approval', docstatus: 0 }, $unset: { approvedAt: 1 } });
    await expect(draft(5, { mrItemIndex: 0 }, { materialRequisition: mr._id })).rejects.toThrow(/material can only be issued against an approved MR/);
    const advance = await approvedMr(10);
    await MaterialRequisition.updateOne({ _id: advance._id }, { $set: { origin: 'advance_purchase' }, $unset: { jobCard: 1 } });
    await expect(draft(5, { mrItemIndex: 0 }, { materialRequisition: advance._id })).rejects.toThrow(/advance purchase/);
  });
});
