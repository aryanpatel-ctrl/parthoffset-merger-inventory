/**
 * Inventory Audit (modules/inventory/services/inventoryAudit.service.js): a physical count ends in a stock
 * adjustment that brings each row to the COUNTED quantity, whatever moved in the meantime (ERPNext Stock
 * Reconciliation semantics), never a stale delta.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const audits = require('../../modules/inventory/services/inventoryAudit.service');
const adjustments = require('../../modules/inventory/services/stockAdjustment.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const counter = fx.userId();
const reviewer = fx.userId();

const startCount = async (locationId) => {
  const audit = await audits.create({ auditTitle: 'Cycle count', auditDate: new Date(), locations: [locationId] }, counter);
  await audits.initializeAudit(audit._id, counter);
  await audits.startAudit(audit._id, counter);
  return audits.getById(audit._id);
};
const finishCount = async (auditId, physicalByIndex) => {
  for (const [index, physicalQty] of Object.entries(physicalByIndex)) {
    // eslint-disable-next-line no-await-in-loop
    await audits.recordCount(auditId, Number(index), { physicalQty }, counter);
  }
  await audits.submitForReview(auditId, counter);
  await audits.completeReview(auditId, { remarks: 'ok' }, reviewer);
};

test('the generated adjustment is the difference between the count and the stock NOW, not at the start of the count', async () => {
  const loc = await fx.location();
  const row = await fx.stock({ quantity: 100, rate: 10, location: loc._id, locationName: loc.fullName });
  const audit = await startCount(loc._id);
  expect(audit.items).toHaveLength(1);
  expect(audit.items[0].systemQty).toBe(100);

  // A receipt lands while the count is going on
  await ledger.postStockMovement({ stockId: row._id, qty: 50, rate: 10, transactionType: 'grn', referenceType: 'GRN', referenceId: fx.userId(), userId: counter });

  // Counted 95 against the 100 seen at the start (the 50 arrived after the shelf was counted)
  await finishCount(audit._id, { 0: 95 });
  const { adjustment } = await audits.generateAdjustments(audit._id, reviewer);

  const line = adjustment.items[0];
  expect(line.systemQty).toBe(150);
  expect(line.adjustmentQty).toBe(-55);
  expect(line.newQty).toBe(95);
  expect(line.remarks).toMatch(/counted 95/);

  await adjustments.submitForApproval(adjustment._id, reviewer);
  const posted = await adjustments.postToInventory(adjustment._id, reviewer);
  expect(posted.adjustmentStatus).toBe('posted');
  expect((await fx.reload(row._id)).quantity).toBe(95);
});

test('a row counted equal to its current quantity gets no adjustment line; a recount wins over the first count', async () => {
  const loc = await fx.location();
  const a = await fx.stock({ itemName: 'A', itemCode: 'A', quantity: 10, rate: 1, location: loc._id, locationName: loc.fullName });
  const b = await fx.stock({ itemName: 'B', itemCode: 'B', quantity: 10, rate: 1, location: loc._id, locationName: loc.fullName });
  const audit = await startCount(loc._id);
  const indexOf = (row) => audit.items.findIndex((i) => String(i.inventoryStock) === String(row._id));

  await audits.recordCount(audit._id, indexOf(a), { physicalQty: 10 }, counter);
  await audits.recordCount(audit._id, indexOf(b), { physicalQty: 7 }, counter);
  await audits.recordRecount(audit._id, indexOf(b), { recountQty: 8 }, counter);
  await audits.submitForReview(audit._id, counter);
  await audits.completeReview(audit._id, { remarks: 'ok' }, reviewer);
  const { adjustment } = await audits.generateAdjustments(audit._id, reviewer);

  expect(adjustment.items).toHaveLength(1);
  expect(adjustment.items[0]).toMatchObject({ itemName: 'B', adjustmentQty: -2, newQty: 8 });
});

test('no difference at all → no adjustment; adjustments are generated once', async () => {
  const loc = await fx.location();
  await fx.stock({ quantity: 10, rate: 1, location: loc._id, locationName: loc.fullName });
  const audit = await startCount(loc._id);
  await finishCount(audit._id, { 0: 10 });
  await expect(audits.generateAdjustments(audit._id, reviewer)).rejects.toThrow(/No variances/);

  const loc2 = await fx.location();
  await fx.stock({ quantity: 10, rate: 1, location: loc2._id, locationName: loc2.fullName });
  const audit2 = await startCount(loc2._id);
  await finishCount(audit2._id, { 0: 9 });
  await audits.generateAdjustments(audit2._id, reviewer);
  await expect(audits.generateAdjustments(audit2._id, reviewer)).rejects.toThrow(/already been generated/);
});
