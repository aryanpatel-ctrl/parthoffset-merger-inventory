/**
 * Report and count fixes from the 2026-10-26 review (each case was wrong before):
 *   D2. a receipt dated in a period and cancelled after it counts in that period (as the "as on" balance says);
 *       a pair inside the period nets out and is left out
 *   D3. dead stock: a lot received today is not dead stock; one never issued since long before the cutoff is
 *   D4. stock summary by item: the rate is value-weighted (10 @ ₹10 + 90 @ ₹20 = ₹19), not the lots' plain average
 *   D5. a count entered after a recount replaces it: the adjustment follows the count shown on the line
 *   D6. the period lock date is refused unless written YYYY-MM-DD (any other text silently meant "no lock")
 *   D7. stock aging: a lot is expired from the day after its expiry date, as Material Issue counts it
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const reports = require('../../modules/inventory/services/inventoryReport.service');
const audits = require('../../modules/inventory/services/inventoryAudit.service');
const settings = require('../../modules/inventory/services/inventorySettings.service');
const ledger = require('../../modules/inventory/services/stockLedger.service');

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const istDay = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

test('D2. a receipt cancelled after the period counts in it; a pair inside the period nets out', async () => {
  const loc = await fx.location();
  const ref = fx.userId();
  await ledger.postStockMovement({
    itemType: 'other', itemName: 'Moved board', location: loc._id, unit: 'Kg', qty: 10, rate: 5, transactionType: 'grn', referenceType: 'GRN', referenceId: ref,
    idempotencyKey: 'd2-in', userId: user, postingDate: istDay(-5), allowBackdate: true,
  });
  await ledger.reverseMovement({ referenceId: ref }, { reason: 'receipt cancelled', userId: user });
  // The 5th day alone: the receipt (the reversal is today, outside it)
  const thatDay = await reports.getStockMovement({ fromDate: istDay(-5), toDate: istDay(-5) });
  expect({ in: thatDay.summary.totalIn, out: thatDay.summary.totalOut }).toEqual({ in: 10, out: 0 });
  // Today alone: the reversal (goods out)
  const today = await reports.getStockMovement({ fromDate: istDay(0), toDate: istDay(0) });
  expect({ in: today.summary.totalIn, out: today.summary.totalOut }).toEqual({ in: 0, out: 10 });
  // Both days: the pair adds up to nothing and is left out
  const both = await reports.getStockMovement({ fromDate: istDay(-5), toDate: istDay(0) });
  expect({ in: both.summary.totalIn, out: both.summary.totalOut }).toEqual({ in: 0, out: 0 });
});

test('D3. dead stock: never issued counts only from its first receipt', async () => {
  const loc = await fx.location();
  await fx.stock({ itemName: 'Fresh lot', quantity: 5, rate: 1, location: loc._id });
  await fx.stock({ itemName: 'Old lot', quantity: 5, rate: 1, location: loc._id, lastInDate: new Date(Date.now() - 200 * 864e5) });
  const { InventoryStock } = fx.models;
  await InventoryStock.updateOne({ itemName: 'Old lot' }, { $set: { firstInDate: new Date(Date.now() - 200 * 864e5) } });
  const res = await reports.getDeadStock({ daysWithoutMovement: 90 });
  const names = (res.data || res.items || res).map((r) => r.itemName);
  expect(names).toContain('Old lot');
  expect(names).not.toContain('Fresh lot');
});

test('D4. stock summary by item: value-weighted rate', async () => {
  const loc = await fx.location();
  const loc2 = await fx.location();
  await fx.stock({ itemName: 'Weighted ink', quantity: 10, rate: 10, location: loc._id });
  await fx.stock({ itemName: 'Weighted ink', quantity: 90, rate: 20, location: loc2._id });
  const res = await reports.getStockSummary({ groupBy: 'item' });
  const row = (res.data || res).find((r) => r.itemName === 'Weighted ink');
  expect(row.avgRate).toBe(19);
});

test('D5. a count after a recount replaces it', async () => {
  const loc = await fx.location();
  await fx.stock({ itemName: 'Recount card', quantity: 100, rate: 1, location: loc._id, locationName: loc.fullName });
  const audit = await audits.create({ auditTitle: 'Cycle count', auditDate: new Date(), locations: [loc._id] }, user);
  await audits.initializeAudit(audit._id, user);
  await audits.startAudit(audit._id, user);
  await audits.recordCount(audit._id, 0, { physicalQty: 90 }, user);
  await audits.recordRecount(audit._id, 0, { recountQty: 95 }, user);
  await audits.recordCount(audit._id, 0, { physicalQty: 80 }, user);
  const line = (await audits.getById(audit._id)).items[0];
  expect({ physicalQty: line.physicalQty, recountQty: line.recountQty ?? null }).toEqual({ physicalQty: 80, recountQty: null });
  await audits.submitForReview(audit._id, user);
  const reviewer = fx.userId();
  await audits.completeReview(audit._id, { remarks: 'ok' }, reviewer);
  const { adjustment } = await audits.generateAdjustments(audit._id, reviewer);
  expect(adjustment.items[0]).toMatchObject({ adjustmentQty: -20, newQty: 80 });
});

test('D6. the period lock date must be YYYY-MM-DD', async () => {
  await fx.setting('stock_posting_locked_before', '', 'stock');
  await expect(settings.setSetting('stock_posting_locked_before', '01-10-2026')).rejects.toThrow(/YYYY-MM-DD/);
  await expect(settings.setSetting('stock_posting_locked_before', '2026-02-30')).rejects.toThrow(/YYYY-MM-DD/);
  expect((await settings.setSetting('stock_posting_locked_before', '2026-04-01')).settingValue).toBe('2026-04-01');
  expect((await settings.setSetting('stock_posting_locked_before', '')).settingValue).toBe('');
});

test('D7. stock aging: expired from the day after the expiry date', async () => {
  const loc = await fx.location();
  await fx.stock({ itemName: 'Expires today', quantity: 3, rate: 1, location: loc._id, expiryDate: new Date(`${istDay(0)}T00:00:00.000Z`) });
  await fx.stock({ itemName: 'Expired yesterday', quantity: 3, rate: 1, location: loc._id, expiryDate: new Date(`${istDay(-1)}T00:00:00.000Z`) });
  const res = await reports.getStockAging({});
  const rows = res.data || res.rows || res;
  const of = (n) => rows.find((r) => r.itemName === n);
  expect(of('Expires today').expired).toBe(false);
  expect(of('Expired yesterday').expired).toBe(true);
});

test('D1. consumption report in the stock unit: 1 Ream issued (500 Sheets at ₹2) is 500 Sheets worth ₹1,000', async () => {
  const mongoose = require('mongoose');
  const MaterialIssue = mongoose.model('MaterialIssue');
  const base = { issueDate: new Date(), issueStatus: 'issued', status: 1, docstatus: 1, issuedTo: user, createdBy: user };
  const line = { itemType: 'paper', itemName: 'Consumed maplitho', unit: 'Ream', conversionFactor: 500, stockUom: 'Sheets', rate: 2 };
  await MaterialIssue.collection.insertMany([
    { ...base, issueNumber: 'ISS-T-1', items: [{ ...line, issuedQty: 1 }] },
    // The same paper issued in Sheets: one row with the Ream issue
    { ...base, issueNumber: 'ISS-T-2', items: [{ ...line, unit: 'Sheets', conversionFactor: 1, issuedQty: 100 }] },
  ]);
  const res = await reports.getConsumptionReport({ fromDate: istDay(0), toDate: istDay(0) });
  const rows = (res.data || res).filter((r) => r.itemName === 'Consumed maplitho');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ unit: 'Sheets', totalIssued: 600, totalConsumed: 600, totalValue: 1200 });
});
