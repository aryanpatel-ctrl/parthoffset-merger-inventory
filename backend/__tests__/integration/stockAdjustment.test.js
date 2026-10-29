/**
 * Stock Adjustment (modules/inventory/services/stockAdjustment.service.js): draft → (approval) → posted → cancelled,
 * every stock change through the ledger, never negative, reversed on cancel.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const adjustments = require('../../modules/inventory/services/stockAdjustment.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const creator = fx.userId();
const approver = fx.userId();

const lineFor = (row, adjustmentQty, extra = {}) => ({
  itemType: row.itemType,
  itemName: row.itemName,
  itemCode: row.itemCode,
  inventoryStock: row._id,
  location: row.location,
  locationName: row.locationName,
  batchNumber: row.batchNumber,
  unit: row.unit,
  adjustmentQty,
  ...extra,
});
const draft = (row, qty, extra = {}) => adjustments.create({
  adjustmentType: qty > 0 ? 'increase' : 'decrease',
  adjustmentDate: new Date(),
  reasonCode: qty > 0 ? 'found' : 'damaged',
  reasonDescription: 'test',
  items: [lineFor(row, qty, extra)],
}, creator);

describe('lifecycle', () => {
  test('create → submit (under the threshold: approved) → post adds stock through the ledger', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 5);
    expect(adj).toMatchObject({ adjustmentStatus: 'draft', docstatus: 0, requiresApproval: false, totalValue: 50 });
    expect(adj.items[0]).toMatchObject({ systemQty: 10, newQty: 15, rate: 10 });

    const submitted = await adjustments.submitForApproval(adj._id, creator);
    expect(submitted.adjustmentStatus).toBe('approved');

    const posted = await adjustments.postToInventory(adj._id, creator);
    expect(posted).toMatchObject({ adjustmentStatus: 'posted', docstatus: 1, postedToInventory: true });
    expect((await fx.reload(row._id)).quantity).toBe(15);
    const rows = await fx.ledgerOf(row._id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ referenceType: 'StockAdjustment', transactionType: 'adjustment', quantity: 5 });
  });

  test('the rate comes from the stock row, not from the request (ADJ-04)', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 5, { rate: 999 });
    expect(adj.items[0].rate).toBe(10);
    expect(adj.totalValue).toBe(50);
  });

  test('above the threshold the adjustment waits for approval, and the creator cannot approve it', async () => {
    await fx.setting('adjustment_approval_threshold', 100, 'approval');
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 20);
    expect(adj.requiresApproval).toBe(true);
    const submitted = await adjustments.submitForApproval(adj._id, creator);
    expect(submitted.adjustmentStatus).toBe('pending_approval');
    await expect(adjustments.approve(adj._id, creator)).rejects.toThrow(/You created .*: only a role with 'Approve own adjustment' may approve it/);
    const approved = await adjustments.approve(adj._id, approver);
    expect(approved.adjustmentStatus).toBe('approved');
    await expect(adjustments.postToInventory(adj._id, approver)).resolves.toMatchObject({ adjustmentStatus: 'posted' });
  });

  test('a draft cannot be posted; a posted one cannot be posted twice', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 5);
    await expect(adjustments.postToInventory(adj._id, creator)).rejects.toThrow(/Cannot post .*: it is Draft/);
    await adjustments.submitForApproval(adj._id, creator);
    await adjustments.postToInventory(adj._id, creator);
    await expect(adjustments.postToInventory(adj._id, creator)).rejects.toThrow(/it is Posted/);
    expect((await fx.reload(row._id)).quantity).toBe(15);
  });
});

describe('stock rules', () => {
  test('a decrease below the stock on hand is refused at posting and the adjustment stays approved', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, -11);
    await adjustments.submitForApproval(adj._id, creator);
    await expect(adjustments.postToInventory(adj._id, creator)).rejects.toThrow(/Not enough stock/);
    expect((await adjustments.getById(adj._id)).adjustmentStatus).toBe('approved');
    expect((await fx.reload(row._id)).quantity).toBe(10);
    expect(await fx.ledgerOf(row._id)).toHaveLength(0);
  });

  test('a decrease on reserved stock only takes free stock', async () => {
    const row = await fx.stock({ quantity: 10, reservedQty: 8, rate: 10 });
    const adj = await draft(row, -3);
    await adjustments.submitForApproval(adj._id, creator);
    await expect(adjustments.postToInventory(adj._id, creator)).rejects.toThrow(/Not enough stock/);
  });
});

describe('cancel', () => {
  test('cancelling a posted adjustment reverses its ledger rows', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 5);
    await adjustments.submitForApproval(adj._id, creator);
    await adjustments.postToInventory(adj._id, creator);
    const result = await adjustments.cancel(adj._id, creator, 'counted wrongly');
    expect(result).toMatchObject({ adjustmentStatus: 'cancelled', docstatus: 2 });
    expect(result.cancellation.reversed).toBe(1);
    expect((await fx.reload(row._id)).quantity).toBe(10);
    const rows = await fx.ledgerOf(row._id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.isCancelled)).toBe(true);
    // The row's 10 is a legacy balance (no ledger row); the adjustment and its reversal add up to zero
    const totals = await ledger.ledgerTotals([row._id]);
    expect(totals.get(String(row._id)).qty).toBe(0);
  });

  test('cancelling is refused when the stock it added was issued since', async () => {
    const row = await fx.stock({ quantity: 0, rate: 10 });
    const adj = await draft(row, 5);
    await adjustments.submitForApproval(adj._id, creator);
    await adjustments.postToInventory(adj._id, creator);
    await ledger.postStockMovement({ stockId: row._id, qty: -4, transactionType: 'issue', referenceType: 'MaterialIssue', referenceId: fx.userId(), userId: creator });
    await expect(adjustments.cancel(adj._id, creator, 'undo it')).rejects.toThrow(/already issued or used/);
    expect((await adjustments.getById(adj._id)).adjustmentStatus).toBe('posted');
    expect((await fx.reload(row._id)).quantity).toBe(1);
  });

  test('cancelling a draft needs no reason and touches no stock; a cancelled adjustment cannot be posted', async () => {
    const row = await fx.stock({ quantity: 10, rate: 10 });
    const adj = await draft(row, 5);
    const cancelled = await adjustments.cancel(adj._id, creator);
    expect(cancelled).toMatchObject({ adjustmentStatus: 'cancelled', docstatus: 2 });
    await expect(adjustments.postToInventory(adj._id, creator)).rejects.toThrow(/it is Cancelled/);
    expect((await fx.reload(row._id)).quantity).toBe(10);
  });
});
