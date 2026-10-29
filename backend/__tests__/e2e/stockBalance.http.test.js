/**
 * Stock Balance list (found in the live test): rows that hold nothing are hidden on ?zero=hide, each row carries
 * the item's total in every bin and batch, and the summary counts items (an item in two bins is one item).
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const withTransaction = require('../../core/utils/withTransaction');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');

beforeAll(db.connect);
afterAll(db.disconnect);

let A; let user;
const move = (itemName, location, qty, batchNumber, transactionType = 'opening') => withTransaction((session) => postStockMovement({
  itemType: 'other', itemName, location, batchNumber, unit: 'Kg', qty, rate: 10, transactionType,
  referenceType: 'Opening', referenceNumber: 'Test', idempotencyKey: `sb:${itemName}:${batchNumber}:${qty}:${transactionType}`, userId: user._id,
}, session));

beforeAll(async () => {
  user = await makeUser({ name: 'Store', superAdmin: true });
  A = api(user);
  const binA = (await fx.location({ locationCode: 'SB-A' }))._id;
  const binB = (await fx.location({ locationCode: 'SB-B' }))._id;
  // Board: 2,000 in batch B1 (bin A) + 122 with no batch (bin B) = 2,122
  await move('Balance board', binA, 2000, 'B1');
  await move('Balance board', binB, 122, undefined);
  // Glue: received then all of it adjusted out, so its one row holds 0
  await move('Balance glue', binA, 5, 'G1');
  await move('Balance glue', binA, -5, 'G1', 'adjustment');
});

test('rows: zero rows hidden on request, every row shows the item total', async () => {
  const all = await A.ok.get('/inventory/stock?limit=50');
  const rows = all.data || all;
  expect(rows.filter((r) => r.itemName === 'Balance glue')).toHaveLength(1);
  rows.filter((r) => r.itemName === 'Balance board').forEach((r) => expect(r.itemTotal).toBe(2122));
  expect(rows.find((r) => r.itemName === 'Balance glue').itemTotal).toBe(0);

  const held = await A.ok.get('/inventory/stock?limit=50&zero=hide');
  const heldRows = held.data || held;
  expect(heldRows.some((r) => r.itemName === 'Balance glue')).toBe(false);
  expect(heldRows.filter((r) => r.itemName === 'Balance board')).toHaveLength(2);

  // Zero filter together with the type filter
  const typed = await A.ok.get('/inventory/stock?limit=50&zero=hide&itemType=other');
  expect((typed.data || typed).map((r) => r.itemName).sort()).toEqual(['Balance board', 'Balance board']);
});

test('summary counts items, not rows', async () => {
  const s = await A.ok.get('/inventory/stock/summary');
  expect(s.totalItems).toBe(1); // the board, in two bins
  expect(s.outOfStockCount).toBe(1); // the glue
  expect(s.lowStockCount).toBe(0); // no minimum set anywhere
  expect(s.totalValue).toBe(21220);
});
