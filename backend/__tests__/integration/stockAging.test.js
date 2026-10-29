/**
 * Stock Aging report (inventoryReport.service.getStockAging): per-lot age from the last receipt, the standard
 * buckets with locked value, and the expiry / re-test / held flags.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const reports = require('../../modules/inventory/services/inventoryReport.service');

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const daysAgo = (n) => new Date(Date.now() - n * 864e5);

test('lots fall into age buckets by their last receipt, with quantity × rate as the locked value', async () => {
  const bin = await fx.location();
  const quarantine = await fx.location({ locationType: 'quarantine' });
  const mk = (name, quantity, rate, lastInDate, extra = {}) => fx.stock({ itemName: name, itemCode: name, unit: 'Kg', quantity, rate, location: bin._id, lastInDate, ...extra });
  await mk('Fresh', 10, 5, daysAgo(3));
  await mk('Month', 10, 5, daysAgo(45));
  await mk('Quarter', 10, 5, daysAgo(75));
  await mk('Half', 10, 5, daysAgo(120), { expiryDate: daysAgo(1) });
  await mk('Dead', 4, 100, daysAgo(400), { retestDate: daysAgo(10) });
  await fx.stock({ itemName: 'Held', unit: 'Kg', quantity: 1, rate: 1, location: quarantine._id, lastInDate: daysAgo(200) });
  await fx.stock({ itemName: 'Empty', unit: 'Kg', quantity: 0, rate: 1, location: bin._id, lastInDate: daysAgo(500) });

  const report = await reports.getStockAging({ page: 1, limit: 50 });
  const { buckets, totalLots, totalValue, flagged } = report.summary;
  // The held (quarantine) lot is listed but kept out of the buckets and the totals (B9): it is not usable stock
  expect(totalLots).toBe(5);
  expect(buckets['0_30']).toEqual({ lots: 1, quantity: 10, value: 50 });
  expect(buckets['31_60']).toEqual({ lots: 1, quantity: 10, value: 50 });
  expect(buckets['61_90']).toEqual({ lots: 1, quantity: 10, value: 50 });
  expect(buckets['91_180']).toEqual({ lots: 1, quantity: 10, value: 50 });
  expect(buckets.over_180).toEqual({ lots: 1, quantity: 4, value: 400 });
  expect(totalValue).toBe(600);
  expect(report.summary.held).toEqual({ lots: 1, quantity: 1, value: 1 });
  expect(flagged).toMatchObject({ expired: 1, retestDue: 1, held: 1 });

  // Oldest first, flags on the rows
  expect(report.data[0]).toMatchObject({ itemName: 'Dead', bucket: 'over_180', retestDue: true, value: 400 });
  expect(report.data.find((r) => r.itemName === 'Half')).toMatchObject({ expired: true, bucket: '91_180' });
  expect(report.data.find((r) => r.itemName === 'Held')).toMatchObject({ held: true });
  expect(report.data.find((r) => r.itemName === 'Empty')).toBeUndefined();

  const old = await reports.getStockAging({ bucket: 'over_180', page: 1, limit: 50 });
  expect(old.data.map((r) => r.itemName).sort()).toEqual(['Dead', 'Held']);
  expect(old.pagination.total).toBe(2);
});

test('the re-test suggestion follows the stock_aging_retest_days setting (lots without an expiry date)', async () => {
  const bin = await fx.location();
  await fx.stock({ itemName: 'Ink', unit: 'Kg', quantity: 2, rate: 1, location: bin._id, lastInDate: daysAgo(100) });
  await fx.stock({ itemName: 'Dated ink', unit: 'Kg', quantity: 2, rate: 1, location: bin._id, lastInDate: daysAgo(100), expiryDate: daysAgo(-30) });
  expect((await reports.getStockAging({})).summary.flagged.retestSuggested).toBe(0);
  await fx.setting('stock_aging_retest_days', 90);
  const report = await reports.getStockAging({});
  expect(report.summary.flagged.retestSuggested).toBe(1);
  expect(report.data.find((r) => r.itemName === 'Ink').retestSuggested).toBe(true);
  expect(report.data.find((r) => r.itemName === 'Dated ink').retestSuggested).toBe(false);
});
