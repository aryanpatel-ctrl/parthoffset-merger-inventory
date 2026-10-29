/**
 * Stock ledger (modules/inventory/services/stockLedger.service.js): the only way stock quantities change.
 * Every rule the rest of the module relies on is pinned here: free-stock guard, reservations, idempotency,
 * moving average, reversal rows, concurrency, units, period lock, rebuild.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const ledger = require('../../modules/inventory/services/stockLedger.service');

const { InventoryTransaction } = fx.models;

beforeAll(db.connect);
afterEach(async () => { ledger.clearLockCache(); await db.clear(); });
afterAll(db.disconnect);

const by = fx.userId();
const inflow = (row, qty, extra = {}) => ledger.postStockMovement({
  stockId: row._id, qty, rate: 10, transactionType: 'grn', referenceType: 'GRN', referenceId: new mongoose.Types.ObjectId(), userId: by, ...extra,
});
const outflow = (row, qty, extra = {}) => ledger.postStockMovement({
  stockId: row._id, qty: -qty, transactionType: 'issue', referenceType: 'MaterialIssue', referenceId: new mongoose.Types.ObjectId(), userId: by, ...extra,
});

describe('posting', () => {
  test('an inflow creates the balance and one ledger row with running balances', async () => {
    const row = await fx.stock();
    const { stock, transaction, duplicate } = await inflow(row, 10);
    expect(duplicate).toBe(false);
    expect(stock.quantity).toBe(10);
    expect(stock.availableQty).toBe(10);
    expect(stock.rate).toBe(10);
    expect(stock.value).toBe(100);
    expect(transaction).toMatchObject({ quantity: 10, balanceBefore: 0, balanceAfter: 10, movementType: 'receipt', unit: 'kg' });
    expect(await fx.ledgerOf(row._id)).toHaveLength(1);
  });

  test('an inflow for an item with no row yet creates the row (same identity as GRN posting)', async () => {
    const loc = await fx.location();
    const { stock } = await ledger.postStockMovement({
      itemType: 'ink', itemName: 'Black ink', location: loc._id, unit: 'Kg', qty: 5, rate: 200,
      transactionType: 'grn', referenceType: 'GRN', referenceId: new mongoose.Types.ObjectId(), userId: by,
    });
    expect(stock).toMatchObject({ itemName: 'Black ink', quantity: 5, locationName: loc.fullName, unit: 'Kg' });
  });

  test('an outflow above free stock is refused and changes nothing', async () => {
    const row = await fx.stock({ quantity: 10 });
    await expect(outflow(row, 11)).rejects.toThrow(/Not enough stock of Test item: 10 kg available/);
    expect((await fx.reload(row._id)).quantity).toBe(10);
    expect(await fx.ledgerOf(row._id)).toHaveLength(0);
  });

  test('reserved stock is not free: 10 on hand with 4 reserved allows 6, refuses 7', async () => {
    const row = await fx.stock({ quantity: 10, reservedQty: 4 });
    await expect(outflow(row, 7)).rejects.toThrow(/Not enough stock/);
    const { stock } = await outflow(row, 6);
    expect(stock.quantity).toBe(4);
    expect(stock.availableQty).toBe(0);
  });

  test('consumeReserved releases the reservation with the outflow', async () => {
    const row = await fx.stock({ quantity: 10, reservedQty: 4 });
    const { stock } = await outflow(row, 7, { consumeReserved: 4 });
    expect(stock).toMatchObject({ quantity: 3, reservedQty: 0, availableQty: 3 });
  });

  test('zero quantity and a missing user are refused', async () => {
    const row = await fx.stock({ quantity: 10 });
    await expect(inflow(row, 0)).rejects.toThrow(/must not be zero/);
    await expect(inflow(row, 1, { userId: null })).rejects.toThrow(/needs the user/);
  });
});

describe('idempotency', () => {
  test('the same idempotencyKey posts once; the second call returns the first row', async () => {
    const row = await fx.stock();
    const first = await inflow(row, 10, { idempotencyKey: 'GRN:x:line-0' });
    const second = await inflow(row, 10, { idempotencyKey: 'GRN:x:line-0' });
    expect(second.duplicate).toBe(true);
    expect(String(second.transaction._id)).toBe(String(first.transaction._id));
    expect((await fx.reload(row._id)).quantity).toBe(10);
  });

  test('referenceType + referenceId + lineKey make the key when none is given', async () => {
    const row = await fx.stock();
    const referenceId = new mongoose.Types.ObjectId();
    await inflow(row, 10, { referenceId, lineKey: 'line-0' });
    const again = await inflow(row, 10, { referenceId, lineKey: 'line-0' });
    expect(again.duplicate).toBe(true);
    expect((await fx.reload(row._id)).quantity).toBe(10);
  });
});

describe('valuation', () => {
  test('inflows move the average rate; outflows keep it', async () => {
    const row = await fx.stock();
    await inflow(row, 10, { rate: 10 });
    const { stock } = await inflow(row, 10, { rate: 20 });
    expect(stock.rate).toBe(15);
    expect(stock.value).toBe(300);
    const after = await outflow(row, 5);
    expect(after.stock.rate).toBe(15);
    expect(after.stock.value).toBe(225);
  });

  test('revalue: false records the rate without averaging it in', async () => {
    const row = await fx.stock();
    await inflow(row, 10, { rate: 10 });
    const { stock, transaction } = await inflow(row, 10, { rate: 20, revalue: false });
    expect(stock.rate).toBe(10);
    expect(transaction.rate).toBe(10);
  });
});

describe('reversal', () => {
  test('reversing an issue adds a negated row at the original rate and marks both cancelled', async () => {
    const row = await fx.stock();
    await inflow(row, 10, { rate: 10 });
    const issue = await outflow(row, 4);
    const { reversed } = await ledger.reverseMovement(issue.transaction._id, { reason: 'wrong item', userId: by });
    expect(reversed).toBe(1);
    const rows = await fx.ledgerOf(row._id);
    expect(rows).toHaveLength(3);
    const original = rows.find((r) => String(r._id) === String(issue.transaction._id));
    const reversal = rows.find((r) => r.reversalOf && String(r.reversalOf) === String(issue.transaction._id));
    expect(original.isCancelled).toBe(true);
    expect(reversal).toMatchObject({ quantity: 4, isCancelled: true, rate: 10 });
    expect((await fx.reload(row._id)).quantity).toBe(10);
  });

  test('reversing a receipt whose goods were already issued is refused (never negative)', async () => {
    const row = await fx.stock();
    const grn = await inflow(row, 10);
    await outflow(row, 4);
    await expect(ledger.reverseMovement(grn.transaction._id, { reason: 'cancel GRN', userId: by })).rejects.toThrow(/Not enough stock/);
    expect((await fx.reload(row._id)).quantity).toBe(6);
    expect((await fx.ledgerOf(row._id)).filter((r) => r.isCancelled)).toHaveLength(0);
  });

  test('reversal by reference reverses every row of the document, inflows before outflows, once', async () => {
    const row = await fx.stock({ quantity: 20 });
    const referenceId = new mongoose.Types.ObjectId();
    await outflow(row, 5, { referenceType: 'StockAdjustment', referenceId, lineKey: 'a' });
    await outflow(row, 5, { referenceType: 'StockAdjustment', referenceId, lineKey: 'b' });
    const first = await ledger.reverseMovement({ referenceType: 'StockAdjustment', referenceId }, { reason: 'x', userId: by });
    const second = await ledger.reverseMovement({ referenceType: 'StockAdjustment', referenceId }, { reason: 'x', userId: by });
    expect(first.reversed).toBe(2);
    expect(second.reversed).toBe(0);
    expect((await fx.reload(row._id)).quantity).toBe(20);
  });
});

describe('ledger integrity', () => {
  test('balance equals the ledger sum after a mix of movements and reversals', async () => {
    const row = await fx.stock();
    await inflow(row, 10);
    const issue = await outflow(row, 3);
    await inflow(row, 2);
    await ledger.reverseMovement(issue.transaction._id, { reason: 'r', userId: by });
    const totals = await ledger.ledgerTotals([row._id]);
    expect(totals.get(String(row._id)).qty).toBe((await fx.reload(row._id)).quantity);
    const report = await ledger.reconcile();
    expect(report.mismatches).toHaveLength(0);
  });

  test('two users taking 8 from 10 at the same time: exactly one succeeds', async () => {
    const row = await fx.stock({ quantity: 10 });
    const results = await Promise.allSettled([outflow(row, 8), outflow(row, 8)]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason.message).toMatch(/Not enough stock/);
    expect((await fx.reload(row._id)).quantity).toBe(2);
    expect(await fx.ledgerOf(row._id)).toHaveLength(1);
  });
});

describe('units', () => {
  test('a movement in another unit is converted with its factor; the ledger keeps both', async () => {
    const row = await fx.stock({ unit: 'Kg' });
    const { stock, transaction } = await inflow(row, 2500, { uom: 'g', conversionFactor: 0.001, rate: 0.02 });
    expect(stock.quantity).toBe(2.5);
    expect(stock.rate).toBe(20);
    expect(transaction).toMatchObject({ docQty: 2500, docUom: 'g', conversionFactor: 0.001, quantity: 2.5, stockUom: 'Kg' });
  });

  test('another unit without a factor is refused', async () => {
    const row = await fx.stock({ unit: 'Kg' });
    await expect(inflow(row, 1, { uom: 'Ton' })).rejects.toThrow(/stocked in Kg; this movement is in Ton/);
  });
});

describe('period lock', () => {
  test('a posting dated before the lock is refused unless allowed to back-date', async () => {
    // Two days ahead (IST midnight of "tomorrow" can already be in the past late in the UTC day)
    const lockDate = new Date(Date.now() + 2 * 24 * 3600 * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    await fx.setting('stock_posting_locked_before', lockDate);
    ledger.clearLockCache();
    const row = await fx.stock();
    await expect(inflow(row, 1)).rejects.toThrow(/are locked/);
    const { stock } = await inflow(row, 1, { allowBackdate: true });
    expect(stock.quantity).toBe(1);
  });
});

describe('rebuildBalance', () => {
  test('a row the ledger created is repaired from its ledger rows', async () => {
    const row = await fx.stock();
    await inflow(row, 10);
    await fx.models.InventoryStock.updateOne({ _id: row._id }, { $set: { quantity: 999 } });
    const result = await ledger.rebuildBalance(row._id, { userId: by });
    expect(result).toMatchObject({ before: 999, after: 10, changed: true });
    expect((await fx.reload(row._id)).quantity).toBe(10);
  });

  test('a legacy row (balance from before the ledger, no opening row) is NOT wiped', async () => {
    const row = await fx.stock({ quantity: 100 });
    await expect(ledger.rebuildBalance(row._id, { userId: by })).rejects.toThrow(/opening/i);
    expect((await fx.reload(row._id)).quantity).toBe(100);
  });

  test('a legacy row with later ledger rows but no opening row is NOT wiped either', async () => {
    const row = await fx.stock({ quantity: 100 });
    // The row was created a while before its first ledger row (a real legacy balance); createdAt is immutable
    // through mongoose, so it is set on the collection directly
    await fx.models.InventoryStock.collection.updateOne({ _id: row._id }, { $set: { createdAt: new Date(Date.now() - 3600 * 1000) } });
    await outflow(row, 10);
    await expect(ledger.rebuildBalance(row._id, { userId: by })).rejects.toThrow(/opening/i);
    expect((await fx.reload(row._id)).quantity).toBe(90);
  });

  test('a legacy row with an opening row is repaired from the opening onwards', async () => {
    const row = await fx.stock({ quantity: 100 });
    await InventoryTransaction.create({
      transactionId: await InventoryTransaction.generateTransactionId(),
      transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
      inventoryStock: row._id, itemType: row.itemType, itemName: row.itemName, quantity: 100, unit: 'kg',
      balanceBefore: 0, balanceAfter: 100, rate: 0, value: 0, transactionDate: new Date(), transactionBy: by,
      idempotencyKey: `OPENING:${row._id}`, isOpening: true,
    });
    await outflow(row, 10);
    await fx.models.InventoryStock.updateOne({ _id: row._id }, { $set: { quantity: 5 } });
    const result = await ledger.rebuildBalance(row._id, { userId: by });
    expect(result).toMatchObject({ before: 5, after: 90, changed: true });
  });
});
