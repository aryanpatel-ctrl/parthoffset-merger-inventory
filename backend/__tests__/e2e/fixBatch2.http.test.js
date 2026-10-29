/**
 * Fix batch 2 (docs/sidebar-pages-vs-erpnext-2026-10-19.md), through the HTTP API with the live figures checked:
 *   B5  Stock Adjustment: a correction posts each line's own sign; increase / decrease refuse the wrong sign;
 *       the rate of an existing stock row is kept whatever rate is typed
 *   B8  Material Issue in the MR line's unit (Ream) against stock in Sheets: converted for the stock movement,
 *       capped and re-summed on the MR in Ream; return / cancel; a unit without a conversion is still refused
 *   B9  Stock Aging counts a lot's age from its first receipt: a return or a top-up does not reset it; held bins
 *       are kept out of the buckets
 *   B11 Stock Ledger list: column filters (transactionType, item, bin, batch, date) applied safely; locations populated
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');
const Paper = require('../../modules/master/models/paper.model');

const { InventoryStock, InventoryTransaction } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const DAY = 864e5;
const day = (n) => new Date(Date.now() + n * DAY).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
// A calendar day in India time (the ledger filter reads a typed date as that day, IST)
const istDay = (n) => new Date(Date.now() + n * DAY).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
let buyer; let approver; let A; let B; let bin;

/** A movement straight through the stock ledger (what GRN posting does: postingDate = receipt date) */
const move = async ({ itemName, qty, rate, unit = 'Kg', batch, location = bin, type = 'grn', postingDate, item, itemModel, itemType = 'other' }) => {
  const { stock, transaction } = await withTransaction((s) => ledger.postStockMovement({
    itemType, item, itemModel, itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, unit, qty, rate, transactionType: type, referenceType: type === 'opening' ? 'Opening' : 'GRN', referenceNumber: `${type.toUpperCase()}-TEST`,
    idempotencyKey: `${type}:${itemName}:${batch}:${Math.random()}`, userId: buyer._id, postingDate, date: postingDate, remarks: 'test movement',
  }, s));
  return { stock, transaction };
};
const approvedJobCardMr = async (items) => {
  const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await A.ok.post('/inventory/material-requisition', { requestingDepartment: 'production', requiredDate: day(10), origin: 'job_card', jobCard: String(jc._id), items });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};
const issueDraft = (body) => A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, ...body });
const aging = async (query = {}) => A.ok.get('/inventory/reports/stock-aging', { limit: 100, ...query });

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer); B = api(approver);
  bin = await fx.location({ fullName: 'Main Store - B - 2', locationCode: 'MS-B-2' });
});

// ------------------------------------------------------------------------------------------------------------------
describe('B5 stock adjustment signs', () => {
  test('a correction posts every line with its own sign (also after Edit + save); the stock row keeps its rate', async () => {
    const ink = (await move({ itemName: 'Adj ink', qty: 10, rate: 2, batch: 'AI1', type: 'opening' })).stock;
    const paper = (await move({ itemName: 'Adj paper', qty: 100, rate: 1, batch: 'AP1', type: 'opening' })).stock;
    const lines = [
      // Rate 999 typed on an existing row: ignored, the row's own rate is used (the form shows it read-only)
      { itemType: 'other', itemName: 'Adj ink', inventoryStock: String(ink._id), location: String(bin._id), batchNumber: 'AI1', unit: 'Kg', adjustmentQty: -4, rate: 999 },
      { itemType: 'other', itemName: 'Adj paper', inventoryStock: String(paper._id), location: String(bin._id), batchNumber: 'AP1', unit: 'Kg', adjustmentQty: 6, rate: 999 },
    ];
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'correction', reasonCode: 'correction', reasonDescription: 'count', items: lines });
    expect(adj.items.map((l) => [l.adjustmentQty, l.rate, l.newQty])).toEqual([[-4, 2, 6], [6, 1, 106]]);
    // Edit + save with the same lines (what the form sends back for a loaded correction): signs unchanged
    const saved = await A.ok.put(`/inventory/adjustments/${adj._id}`, { adjustmentType: 'correction', items: adj.items.map((l) => ({ itemType: l.itemType, itemName: l.itemName, inventoryStock: String(l.inventoryStock?._id || l.inventoryStock), location: String(bin._id), batchNumber: l.batchNumber, unit: l.unit, adjustmentQty: l.adjustmentQty, rate: l.rate })), __v: adj.__v });
    expect(saved.items.map((l) => l.adjustmentQty)).toEqual([-4, 6]);
    await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    await A.ok.post(`/inventory/adjustments/${adj._id}/post`);

    const rows = await InventoryTransaction.find({ referenceId: adj._id }).sort({ createdAt: 1 }).lean();
    expect(rows.map((r) => [r.itemName, r.quantity, r.rate])).toEqual([['Adj ink', -4, 2], ['Adj paper', 6, 1]]);
    expect((await InventoryStock.findById(ink._id).lean()).quantity).toBe(6);
    expect((await InventoryStock.findById(paper._id).lean()).quantity).toBe(106);
    await expectConsistent('mixed-sign correction posted');
  });

  test('increase / opening only add, decrease / write off only remove', async () => {
    const row = (await move({ itemName: 'Adj glue', qty: 10, rate: 3, batch: 'AG1', type: 'opening' })).stock;
    const line = (qty) => ({ itemType: 'other', itemName: 'Adj glue', inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'AG1', unit: 'Kg', adjustmentQty: qty });
    const inc = await A.post('/inventory/adjustments', { adjustmentType: 'increase', reasonCode: 'found', items: [line(-2)] });
    expect(inc.status).toBe(400);
    expect(inc.body.message).toMatch(/increase adjustment can only add stock/);
    const dec = await A.post('/inventory/adjustments', { adjustmentType: 'write_off', reasonCode: 'damaged', items: [line(2)] });
    expect(dec.status).toBe(400);
    expect(dec.body.message).toMatch(/write off adjustment can only remove stock/);
    // A draft decrease cannot be turned into an increase without its lines changing sign
    const draft = await A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', items: [line(-2)] });
    const flip = await A.put(`/inventory/adjustments/${draft._id}`, { adjustmentType: 'increase', __v: draft.__v });
    expect(flip.status).toBe(400);
    expect((await A.ok.get(`/inventory/adjustments/${draft._id}`)).adjustmentType).toBe('decrease');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('B8 material issue in the MR unit', () => {
  let paper; let lot; let mr;
  beforeAll(async () => {
    paper = await Paper.create({ quality: 'Art 300 B8', gsm: 300, stockUom: 'Sheets', unitPerPacking: 500, purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
    lot = (await move({ itemName: 'Art 300 B8', item: paper._id, itemModel: 'Paper', itemType: 'paper', qty: 2000, rate: 2, unit: 'Sheets', batch: 'ART1', type: 'opening' })).stock;
    mr = await approvedJobCardMr([{ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: 'Art 300 B8', quantity: 3, unit: 'Ream' }]);
  });
  const mrLine = async () => (await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0];
  const sheets = async () => (await InventoryStock.findById(lot._id).lean()).quantity;
  const line = (qty, unit = 'Ream') => ({ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: 'Art 300 B8', issuedQty: qty, unit, mrItemIndex: 0 });

  test('2 Ream issued → 1000 Sheets out, MR issued 2; over-issue refused; return 1 Ream → +500 Sheets, MR issued 1; cancel restores', async () => {
    expect(await mrLine()).toMatchObject({ unit: 'Ream', stockUom: 'Sheets', conversionFactor: 500 });
    const draft = await issueDraft({ materialRequisition: mr._id, items: [line(2)] });
    expect(draft.items[0]).toMatchObject({ unit: 'Ream', issuedQty: 2, stockUom: 'Sheets', conversionFactor: 500, stockQty: 1000 });
    const issued = await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
    expect(issued.items[0].stockAllocations.map((a) => a.quantity)).toEqual([1000]);
    // Amount on the stock quantity at the per-sheet rate
    expect(r2(issued.items[0].amount)).toBe(2000);
    expect(await sheets()).toBe(1000);
    const out = await InventoryTransaction.find({ referenceId: draft._id }).lean();
    expect(out.map((r) => [r.quantity, r.unit])).toEqual([[-1000, 'Sheets']]);
    expect(await mrLine()).toMatchObject({ issuedQty: 2 });
    await expectConsistent('2 Ream issued');

    // 1 Ream left on the MR: 2 more is refused, in Ream
    const over = await A.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr._id, items: [line(2)] });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/only 1 Ream left to issue, 2 requested/);
    // Same cap in Sheets: 501 Sheets > 1 Ream (500 Sheets)
    const overSheets = await A.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr._id, items: [line(501, 'Sheets')] });
    expect(overSheets.status).toBe(400);
    expect(overSheets.body.message).toMatch(/only 1 Ream left to issue, 1.002 requested/);

    // Return 1 Ream: 500 Sheets back to the lot, the MR counts 1 Ream issued
    const back = await A.ok.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 1, reason: 'job ran short' });
    expect(back.items[0]).toMatchObject({ returnedQty: 1, consumedQty: 1 });
    expect(back.items[0].stockAllocations[0]).toMatchObject({ quantity: 1000, returnedQty: 500 });
    expect(await sheets()).toBe(1500);
    expect(await mrLine()).toMatchObject({ issuedQty: 1 });
    const tooMuch = await A.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 1.5, reason: 'more than is out' });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/at most 1 can be returned/);
    await expectConsistent('1 Ream returned');

    // A second issue of 2 Ream (2 left now), then cancelled: stock and MR back
    const second = await issueDraft({ materialRequisition: mr._id, items: [line(2)] });
    await A.ok.post(`/inventory/material-issue/${second._id}/issue`);
    expect(await sheets()).toBe(500);
    expect(await mrLine()).toMatchObject({ issuedQty: 3 });
    await A.ok.post(`/inventory/material-issue/${second._id}/cancel`, { reason: 'wrong job card' });
    expect(await sheets()).toBe(1500);
    expect(await mrLine()).toMatchObject({ issuedQty: 1 });
    await expectConsistent('second issue cancelled');
  });

  test('an issue in Sheets against the Ream MR line counts on the MR in Ream (same unit as the stock: factor 1)', async () => {
    const draft = await issueDraft({ materialRequisition: mr._id, items: [line(250, 'Sheets')] });
    expect(draft.items[0]).toMatchObject({ unit: 'Sheets', conversionFactor: 1, stockQty: 250 });
    await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
    expect(await sheets()).toBe(1250);
    expect(await mrLine()).toMatchObject({ issuedQty: 1.5 });
    await A.ok.post(`/inventory/material-issue/${draft._id}/cancel`, { reason: 'test undo' });
    expect(await mrLine()).toMatchObject({ issuedQty: 1 });
  });

  test('a unit without a conversion to the stock unit is still refused, clearly, and nothing is issued', async () => {
    const draft = await issueDraft({ items: [{ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: 'Art 300 B8', issuedQty: 1, unit: 'Box' }] });
    const refused = await A.post(`/inventory/material-issue/${draft._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/stocked in Sheets; this issue line is in Box and there is no conversion from Box to Sheets/);
    expect((await A.ok.get(`/inventory/material-issue/${draft._id}`)).issueStatus).toBe('draft');
    expect(await sheets()).toBe(1500);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('B9 stock aging from the first receipt', () => {
  const ageOf = async (stockId) => (await aging()).data.find((r) => String(r.stockId) === String(stockId));

  test('a return from production and a top-up into the same lot do not make old stock young', async () => {
    const { stock } = await move({ itemName: 'Aging varnish', qty: 100, rate: 10, batch: 'AV1', postingDate: new Date(Date.now() - 40 * DAY) });
    const row = await InventoryStock.findById(stock._id).lean();
    expect(Math.round((Date.now() - new Date(row.firstInDate)) / DAY)).toBe(40);
    expect(await ageOf(stock._id)).toMatchObject({ ageDays: 40, bucket: '31_60' });

    // Issued to production, part of it comes back today
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Aging varnish', issuedQty: 30, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 10, reason: 'left over' });
    expect(await ageOf(stock._id)).toMatchObject({ ageDays: 40, quantity: 80 });

    // A top-up GRN into the same lot / bin today
    await move({ itemName: 'Aging varnish', qty: 20, rate: 10, batch: 'AV1', postingDate: new Date() });
    const after = await InventoryStock.findById(stock._id).lean();
    expect(new Date(after.firstInDate).getTime()).toBe(new Date(row.firstInDate).getTime());
    expect(Math.round((Date.now() - new Date(after.lastInDate)) / DAY)).toBe(0);
    expect(await ageOf(stock._id)).toMatchObject({ ageDays: 40, quantity: 100 });
    await expectConsistent('aging after return and top-up');
  });

  test('a fresh receipt into an emptied lot starts a new age; older rows without firstInDate age from lastInDate, then createdAt', async () => {
    const { stock } = await move({ itemName: 'Aging gum', qty: 5, rate: 4, batch: 'GM1', postingDate: new Date(Date.now() - 70 * DAY) });
    expect(await ageOf(stock._id)).toMatchObject({ ageDays: 70 });
    await move({ itemName: 'Aging gum', qty: -5, batch: 'GM1', type: 'issue', postingDate: new Date(Date.now() - 10 * DAY) });
    await move({ itemName: 'Aging gum', qty: 5, rate: 4, batch: 'GM1', postingDate: new Date(Date.now() - 2 * DAY) });
    expect(await ageOf(stock._id)).toMatchObject({ ageDays: 2 });

    const legacy = await fx.stock({ itemName: 'Aging legacy', unit: 'Kg', quantity: 3, rate: 1, location: bin._id, lastInDate: new Date(Date.now() - 100 * DAY) });
    expect(await ageOf(legacy._id)).toMatchObject({ ageDays: 100 });
    // Its next inflow keeps the age it had (lastInDate), it does not start at today
    await move({ itemName: 'Aging legacy', qty: 1, rate: 1, postingDate: new Date() });
    expect(await ageOf(legacy._id)).toMatchObject({ ageDays: 100 });
    expect((await InventoryStock.findById(legacy._id).lean()).firstInDate).toBeTruthy();
    // A legacy balance has no ledger rows (reconcile would flag it): the test's own row goes again
    await InventoryStock.deleteOne({ _id: legacy._id });
    await InventoryTransaction.deleteMany({ itemName: 'Aging legacy' });
  });

  test('held bins (quarantine) are listed but kept out of the age buckets and the total', async () => {
    const quarantine = await fx.location({ locationType: 'quarantine', fullName: 'QC hold B9' });
    await move({ itemName: 'Aging held', qty: 7, rate: 3, location: quarantine, postingDate: new Date(Date.now() - 200 * DAY) });
    const report = await aging();
    const held = report.data.find((r) => r.itemName === 'Aging held');
    expect(held).toMatchObject({ held: true, ageDays: 200 });
    expect(report.summary.held).toEqual({ lots: 1, quantity: 7, value: 21 });
    expect(report.summary.buckets.over_180.lots).toBe(0);
    const usable = report.data.filter((r) => !r.held);
    expect(report.summary.totalLots).toBe(usable.length);
    expect(report.summary.totalValue).toBe(r2(usable.reduce((t, r) => t + r.value, 0)));
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('B11 stock ledger column filters', () => {
  const list = async (filter, extra = {}) => A.ok.get('/inventory/transaction', { limit: 100, filter: JSON.stringify(filter), ...extra });

  test('filters by type, item, bin and batch the way the list sends them; operators like $where are dropped; bins populated', async () => {
    // The location model builds fullName from warehouse - zone - rack
    const shelf = await fx.location({ warehouse: 'Ledger shelf', locationCode: 'LS-C' });
    expect(shelf.fullName).toMatch(/^Ledger shelf/);
    await move({ itemName: 'Ledger tape', qty: 9, rate: 1, batch: 'LT1', location: shelf });
    await move({ itemName: 'Ledger tape', qty: -2, batch: 'LT1', location: shelf, type: 'issue' });
    await move({ itemName: 'Ledger wire', qty: 4, rate: 1, batch: 'LW1', location: shelf });

    // ListingLayout: { $and: [preFilters, { $and: [ ...column filters ] }] }
    const byType = await list({ $and: [{}, { $and: [{ transactionType: { $eq: 'issue' } }] }] });
    expect(byType.data.length).toBeGreaterThan(0);
    expect(byType.data.every((r) => r.transactionType === 'issue')).toBe(true);

    const byItem = await list({ $and: [{}, { $and: [{ itemName: { $regex: 'ledger tape', $options: 'i' } }] }] });
    expect(byItem.data.map((r) => r.itemName)).toEqual(['Ledger tape', 'Ledger tape']);
    expect(byItem.pagination.total).toBe(2);
    const startsWith = await list({ $and: [{ itemName: { $regex: '^Ledger w', $options: 'i' } }] });
    expect(startsWith.data.map((r) => r.itemName)).toEqual(['Ledger wire']);

    const byBatch = await list({ batchNumber: { $eq: 'LW1' } });
    expect(byBatch.data.map((r) => r.itemName)).toEqual(['Ledger wire']);
    const byBin = await list({ $and: [{ locationName: { $regex: 'ledger SHELF', $options: 'i' } }, { transactionType: { $eq: 'grn' } }] });
    expect(byBin.data.map((r) => r.itemName).sort()).toEqual(['Ledger tape', 'Ledger wire']);
    const byDate = await list({ transactionDate: { $eq: istDay(0) }, itemName: 'Ledger wire' });
    expect(byDate.data).toHaveLength(1);
    const otherDay = await list({ transactionDate: { $eq: istDay(-3) }, itemName: 'Ledger wire' });
    expect(otherDay.data).toHaveLength(0);

    // Bins come back with their name and code (the location model has no `name`)
    const row = byBatch.data[0];
    expect(row.location).toMatchObject({ fullName: shelf.fullName, locationCode: 'LS-C' });
    expect(row.toLocation).toMatchObject({ fullName: shelf.fullName, locationCode: 'LS-C' });

    // Server-side expressions and unknown fields are dropped (the filter is ignored, not run)
    const all = await A.ok.get('/inventory/transaction', { limit: 1 });
    const where = await list({ $where: 'sleep(1000) || true', itemName: 'Ledger wire' });
    expect(where.data.map((r) => r.itemName)).toEqual(['Ledger wire']);
    const nested = await list({ $and: [{ $where: 'true' }, { itemName: { $where: 'true' } }, { notAField: 'x' }] });
    expect(nested.pagination.total).toBe(all.pagination.total);
    const expr = await list({ quantity: { $expr: { $gt: ['$quantity', 0] } } });
    expect(expr.pagination.total).toBe(all.pagination.total);

    // Query params for one bin / one batch
    const binParam = await A.ok.get('/inventory/transaction', { limit: 100, location: String(shelf._id), batchNumber: 'LT1' });
    expect(binParam.data).toHaveLength(2);
  });

  test('cancelled and reversal rows carry their flag for the list', async () => {
    const { transaction } = await move({ itemName: 'Ledger glue', qty: 3, rate: 2, batch: 'LG1' });
    await withTransaction((s) => ledger.reverseMovement(transaction._id, { reason: 'test reversal', userId: buyer._id }, s));
    const rows = await list({ itemName: 'Ledger glue', isCancelled: true });
    expect(rows.data).toHaveLength(2);
    expect(rows.data.filter((r) => r.reversalOf)).toHaveLength(1);
    await expectConsistent('ledger reversal');
  });
});
