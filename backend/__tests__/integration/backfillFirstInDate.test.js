/**
 * scripts/backfill-first-in-date.js: rows from before firstInDate get their first receipt since they were last
 * empty, from the ledger (a return or a top-up does not move it; a row emptied and refilled starts again).
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');
const { firstReceiptOf, run } = require('../../scripts/backfill-first-in-date');

const { InventoryStock } = fx.models;
beforeAll(db.connect);
afterAll(db.disconnect);

const NOW = Date.now();
const day = (n) => new Date(NOW + n * 864e5);

test('first receipt from the ledger rows: top-ups and returns keep it, emptying restarts it', () => {
  const r = (quantity, before, after, d) => ({ quantity, balanceBefore: before, balanceAfter: after, transactionDate: day(d) });
  expect(firstReceiptOf([r(10, 0, 10, -40), r(-4, 10, 6, -30), r(5, 6, 11, -1)]).toISOString()).toBe(day(-40).toISOString());
  expect(firstReceiptOf([r(10, 0, 10, -40), r(-10, 10, 0, -20), r(8, 0, 8, -5)]).toISOString()).toBe(day(-5).toISOString());
  expect(firstReceiptOf([r(10, 0, 10, -40), r(-10, 10, 0, -20)])).toBeNull();
  expect(firstReceiptOf([])).toBeNull();
});

test('the script sets firstInDate only on rows with stock and none set, dry run writes nothing', async () => {
  const userId = await fx.userId();
  const bin = await fx.location();
  const move = (qty, date, key) => postStockMovement({ itemType: 'other', itemName: 'Old glue', location: bin._id, batchNumber: 'OG1', unit: 'Kg', qty, rate: 5, transactionType: qty > 0 ? 'opening' : 'adjustment', referenceType: 'Opening', idempotencyKey: key, userId, date, postingDate: date, allowBackdate: true });
  await move(10, day(-40), 'g1');
  await move(-4, day(-30), 'i1');
  await move(3, day(-1), 'r1');
  const row = await InventoryStock.findOne({ itemName: 'Old glue' });
  // As a row from before the field: no firstInDate, lastInDate moved by the late top-up
  await InventoryStock.collection.updateOne({ _id: row._id }, { $unset: { firstInDate: '' }, $set: { lastInDate: day(-1) } });

  await run({ write: false });
  expect((await InventoryStock.findById(row._id).lean()).firstInDate).toBeUndefined();
  await run({ write: true });
  const after = await InventoryStock.findById(row._id).lean();
  expect(Math.round((Date.now() - new Date(after.firstInDate)) / 864e5)).toBe(40);
  // Running again changes nothing
  await run({ write: true });
  expect((await InventoryStock.findById(row._id).lean()).firstInDate.toISOString()).toBe(new Date(after.firstInDate).toISOString());
});
