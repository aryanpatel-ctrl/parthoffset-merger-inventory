/**
 * POINT-IN-TIME audit of the stock side (SAP / ERPNext / Odoo rule), end to end through the HTTP API:
 *   - a posted document's own figures (issue rate / amount, adjustment system qty / new qty / rate / value, transfer
 *     quantities and bins, count book qty / variance) and every ledger row (qty, rate, value, balanceBefore / After,
 *     posting date, who, item and bin names) are FROZEN at the moment the step happened: renaming masters (bin,
 *     item), later movements and revaluation (a receipt at another rate) never change them
 *   - balances are live, but a report "as of a date" is worked out from the ledger at that date
 * "fixed(snapshot): ..." tests were ERP-standard gaps of the 2026-10-24 audit and pass since the point-in-time
 * fixes; the others are guards.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Paper = require('../../modules/master/models/paper.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { InventoryStock, InventoryTransaction, InventoryLocation } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
/** A moment on a calendar day in the company time zone (IST) */
const istAt = (n, time = '10:00:00') => new Date(`${day(n)}T${time}+05:30`);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
let buyer; let A; let B; let bin;

/** Stock in through the ledger (opening), optionally dated */
const stockIn = async ({ itemName, quantity, rate, batch, location = bin, date, itemType = 'other', item, itemModel, unit = 'Kg' }) => {
  const { stock, transaction } = await withTransaction((s) => ledger.postStockMovement({
    itemType, item, itemModel, itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
    ...(date ? { postingDate: date, allowBackdate: true } : {}),
    idempotencyKey: `opening:${itemName}:${batch}:${location._id}:${Math.random()}`, userId: buyer._id, remarks: 'stock for the snapshot test',
  }, s));
  return { stock, transaction };
};
/** Stock out through the ledger, optionally dated (a consumption booked on that day) */
const stockOut = async ({ stockId, quantity, date }) => {
  const { transaction } = await withTransaction((s) => ledger.postStockMovement({
    stockId, qty: -quantity, transactionType: 'adjustment', referenceType: 'StockAdjustment', referenceNumber: 'TEST-OUT',
    ...(date ? { postingDate: date, allowBackdate: true } : {}),
    idempotencyKey: `out:${stockId}:${Math.random()}`, userId: buyer._id, remarks: 'out for the snapshot test',
  }, s));
  return transaction;
};
const issueDraft = (body) => A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, ...body });
const postAdjustment = async (adj) => {
  const s = await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
  if (s.adjustmentStatus === 'pending_approval') await B.ok.post(`/inventory/adjustments/${adj._id}/approve`);
  return A.ok.post(`/inventory/adjustments/${adj._id}/post`);
};
const ledgerOfDoc = (referenceId) => InventoryTransaction.find({ referenceId }).sort({ createdAt: 1, _id: 1 }).lean();
/** The frozen part of a ledger row */
const frozen = (t) => ({
  transactionId: t.transactionId, quantity: t.quantity, rate: t.rate, valuationRate: t.valuationRate, value: t.value,
  balanceBefore: t.balanceBefore, balanceAfter: t.balanceAfter, postingDate: new Date(t.postingDate).toISOString(),
  transactionDate: new Date(t.transactionDate).toISOString(), transactionBy: String(t.transactionBy), itemName: t.itemName,
  fromLocationName: t.fromLocationName || null, toLocationName: t.toLocationName || null, location: String(t.location || ''),
  docQty: t.docQty, docUom: t.docUom, conversionFactor: t.conversionFactor, stockUom: t.stockUom,
});
/** Rename a bin through the API (its full name follows the warehouse) */
const renameBin = async (loc, warehouse) => {
  const updated = await A.ok.put(`/inventory/locations/${loc._id}`, { warehouse });
  const fresh = await InventoryLocation.findById(loc._id).lean();
  expect(fresh.fullName).not.toBe(loc.fullName);
  return updated && fresh;
};
/** Bin quantity of an item at a moment, worked out from the ledger (each lot's last row posted at or before it) */
const ledgerQtyAt = async (itemName, at) => {
  const rows = await InventoryTransaction.find({ itemName, transactionDate: { $lte: at } }).lean();
  return r2(rows.reduce((t, r) => t + r.quantity, 0));
};
const ledgerValueAt = async (itemName, at) => {
  const rows = await InventoryTransaction.find({ itemName, transactionDate: { $lte: at } }).lean();
  return r2(rows.reduce((t, r) => t + Math.sign(r.quantity) * Math.abs(r.value), 0));
};

beforeAll(async () => {
  buyer = await makeUser({ name: 'Store', superAdmin: true });
  A = api(buyer);
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  bin = await fx.location({ fullName: 'Main Store - SN - 1' });
  await fx.location({ locationType: 'quarantine', fullName: 'Quarantine', locationCode: 'QUAR' });
});

// ------------------------------------------------------------------------------------------------------------------
describe('1. ledger rows are frozen', () => {
  test('guard: an issue\'s ledger row keeps qty / rate / value / balances / date / who / names after a bin rename, an item master rename, a revaluing receipt, a transfer and an adjustment', async () => {
    const shelf = await fx.location({ warehouse: 'Snap Store', zone: 'A', rack: '1', fullName: 'Snap Store - A - 1' });
    const other = await fx.location({ warehouse: 'Snap Store', zone: 'B', rack: '2', fullName: 'Snap Store - B - 2' });
    const paper = await Paper.create({ quality: 'Snap Board', gsm: 250, mill: 'ITC', sizeWidth: '20', sizeLength: '30', stockUom: 'Kg', hsnCode: '4810', status: 1 });
    const NAME = 'Snap Board - 250 GSM - ITC';
    const { stock: lot } = await stockIn({ itemName: NAME, itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 100, rate: 10, batch: 'SB1', location: shelf });
    const issue = await issueDraft({ items: [{ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: NAME, issuedQty: 30, unit: 'Kg', inventoryStock: String(lot._id) }] });
    const done = await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(done.items[0]).toMatchObject({ rate: 10, amount: 300, locationName: 'Snap Store - A - 1' });
    const [row] = await ledgerOfDoc(issue._id);
    expect(row).toMatchObject({ quantity: -30, rate: 10, value: 300, balanceBefore: 100, balanceAfter: 70, fromLocationName: 'Snap Store - A - 1' });
    const before = frozen(row);
    const docBefore = await A.ok.get(`/inventory/material-issue/${issue._id}`);
    const viewBefore = await A.ok.get(`/inventory/transaction/${row._id}/detail`);
    expect(viewBefore).toMatchObject({ binBalanceAfter: 70, binBalanceBefore: 100, itemTotalAfter: 70, signedValue: -300 });

    // Masters change, later movements and a revaluation happen
    await renameBin(shelf, 'Renamed Store');
    await Paper.updateOne({ _id: paper._id }, { $set: { mill: 'JK', quality: 'Snap Board Renamed' } });
    await stockIn({ itemName: NAME, itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 70, rate: 20, batch: 'SB1', location: shelf }); // lot 140 at 15
    const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', toLocation: String(other._id), items: [{ inventoryStock: String(lot._id), quantity: 40 }] });
    await A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'wet', items: [{ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: NAME, inventoryStock: String(lot._id), location: String(shelf._id), batchNumber: 'SB1', unit: 'Kg', adjustmentQty: -5 }] });
    await postAdjustment(adj);
    expect(await InventoryStock.findById(lot._id).lean()).toMatchObject({ quantity: 95, rate: 15 });

    // The issue's ledger row and the issue document are as they were
    expect(frozen(await InventoryTransaction.findById(row._id).lean())).toEqual(before);
    const docAfter = await A.ok.get(`/inventory/material-issue/${issue._id}`);
    const pick = (d) => ({ totalAmount: d.totalAmount, issuedAt: d.issuedAt, items: d.items.map((l) => ({ itemName: l.itemName, issuedQty: l.issuedQty, rate: l.rate, amount: l.amount, locationName: l.locationName, batchNumber: l.batchNumber, conversionFactor: l.conversionFactor, stockUom: l.stockUom })) });
    expect(pick(docAfter)).toEqual(pick(docBefore));
    // The ledger view's balances are worked out from the ledger at the row, not from the balance now
    const viewAfter = await A.ok.get(`/inventory/transaction/${row._id}/detail`);
    expect(viewAfter).toMatchObject({ binBalanceAfter: 70, binBalanceBefore: 100, itemTotalAfter: 70, signedValue: -300, lotBalanceAfter: 70 });
    // ... and the lot's balance now is labelled as now
    expect(viewAfter.lot.quantityNow).toBe(95);
    await expectConsistent('1: after renames, revaluation, transfer, adjustment');
  });

  test('fixed(snapshot): the item page\'s Movements tab shows the bin a movement used under the name it had then (it shows today\'s bin name)', async () => {
    const shelf = await fx.location({ warehouse: 'Label Store', zone: 'A', rack: '7', fullName: 'Label Store - A - 7' });
    const { stock: lot } = await stockIn({ itemName: 'Label stock', quantity: 50, rate: 4, batch: 'LS1', location: shelf });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Label stock', issuedQty: 5, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await renameBin(shelf, 'Moved Store');
    const page = await A.ok.get(`/inventory/stock/items/other/${encodeURIComponent('~Label stock')}`);
    const out = page.movements.find((m) => m.referenceNumber === issue.issueNumber);
    // Frozen figures: guard
    expect(out).toMatchObject({ quantity: -5, rate: 4, value: -20, lotBalanceAfter: 45 });
    // The bin label: stored on the ledger row as fromLocationName = "Label Store - A - 7"; the page reads the bin master
    expect(out.bin).toBe('Label Store - A - 7');
  });

  test('fixed(snapshot): the item page\'s Movements "Date & time" is the posting date of a back-dated movement (it is the moment the row was written)', async () => {
    const { transaction } = await stockIn({ itemName: 'Dated stock', quantity: 20, rate: 3, batch: 'DS1', date: istAt(-6) });
    const page = await A.ok.get(`/inventory/stock/items/other/${encodeURIComponent('~Dated stock')}`);
    const m = page.movements.find((x) => x.transactionId === transaction.transactionId);
    expect(new Date(m.postingDate).toISOString()).toBe(istAt(-6).toISOString());
    // The page's "Date & time" column renders m.at (StockItemPage.jsx: formatDateTime(m.at))
    expect(new Date(m.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })).toBe(istAt(-6).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('2. material issue', () => {
  test('guard: the issue is costed at the ledger rate at confirm (not the draft\'s), and keeps it through later receipts', async () => {
    const { stock: lot } = await stockIn({ itemName: 'Issue ink', quantity: 10, rate: 10, batch: 'II1' });
    const draft = await issueDraft({ items: [{ itemType: 'other', itemName: 'Issue ink', issuedQty: 5, unit: 'Kg', inventoryStock: String(lot._id) }] });
    expect(draft.items[0].rate).toBe(10);
    await stockIn({ itemName: 'Issue ink', quantity: 10, rate: 20, batch: 'II1' }); // 15
    const done = await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
    const [row] = await ledgerOfDoc(draft._id);
    expect(done.items[0]).toMatchObject({ rate: row.rate, amount: row.value });
    expect(done.totalAmount).toBe(row.value);
    expect(row).toMatchObject({ rate: 15, value: 75 });
    await stockIn({ itemName: 'Issue ink', quantity: 15, rate: 40, batch: 'II1' });
    const again = await A.ok.get(`/inventory/material-issue/${draft._id}`);
    expect(again.items[0]).toMatchObject({ rate: 15, amount: 75 });
    expect(again.totalAmount).toBe(75);
  });

  test('fixed(snapshot): an issue dated earlier than its confirm is booked in the ledger on its issue date (the ledger takes the confirm moment, so the movement report and the consumption report put it on different days)', async () => {
    const { stock: lot } = await stockIn({ itemName: 'Dated issue', quantity: 10, rate: 2, batch: 'DI1', date: istAt(-10) });
    const draft = await issueDraft({ issueDate: day(-3), items: [{ itemType: 'other', itemName: 'Dated issue', issuedQty: 4, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${draft._id}/issue`);
    const [row] = await ledgerOfDoc(draft._id);
    const consumption = await A.ok.get('/inventory/reports/consumption', { fromDate: day(-3), toDate: day(-3) });
    expect(consumption.data.find((d) => d.itemName === 'Dated issue')).toMatchObject({ totalIssued: 4 });
    // ERPNext posts the Stock Ledger Entry on the document's posting date
    expect(new Date(row.transactionDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })).toBe(day(-3));
  });
});

describe('2b. back-dated issue (ERPNext negative-stock check, decision A 2026-10-24)', () => {
  test('guard: a back-dated issue that would leave a LATER point negative is refused; one that fits is posted on its date, the later rows\' balances follow and their rates / values stay', async () => {
    const { stock: lot } = await stockIn({ itemName: 'Back ink', quantity: 10, rate: 6, batch: 'BI1', date: istAt(-10) });
    // Three days ago 8 went out (2 left then); today 10 more came in (12 now)
    const issued = await issueDraft({ issueDate: day(-3), items: [{ itemType: 'other', itemName: 'Back ink', issuedQty: 8, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${issued._id}/issue`);
    const [later] = await ledgerOfDoc(issued._id);
    expect(later).toMatchObject({ quantity: -8, rate: 6, value: 48, balanceBefore: 10, balanceAfter: 2 });
    await stockIn({ itemName: 'Back ink', quantity: 10, rate: 6, batch: 'BI1' });
    // 5 dated five days ago: the lot had 10 then and has 12 now, but three days ago it would have gone to −3
    const tooMuch = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Back ink', issuedQty: 5, unit: 'Kg', inventoryStock: String(lot._id) }] });
    const refused = await A.post(`/inventory/material-issue/${tooMuch._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Not enough stock of "Back ink" on/);
    expect(await ledgerOfDoc(tooMuch._id)).toHaveLength(0);
    // The ledger itself refuses it too (a caller that does not pick lots by date)
    await expect(stockOut({ stockId: lot._id, quantity: 5, date: istAt(-5) })).rejects.toThrow(/below zero later/);
    // 2 dated five days ago fit: booked on that day, before the issue of three days ago
    const fits = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Back ink', issuedQty: 2, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${fits._id}/issue`);
    const [back] = await ledgerOfDoc(fits._id);
    expect(back).toMatchObject({ quantity: -2, balanceBefore: 10, balanceAfter: 8 });
    expect(new Date(back.transactionDate).getTime()).toBeLessThan(new Date(later.transactionDate).getTime());
    // The later issue now runs from 8 to 0; its rate and value (charged already) are as posted
    expect(await InventoryTransaction.findById(later._id).lean()).toMatchObject({ quantity: -8, rate: 6, value: 48, balanceBefore: 8, balanceAfter: 0 });
    expect(await InventoryStock.findById(lot._id).lean()).toMatchObject({ quantity: 10 });
    // The ledger view reads the balances in posting order
    const view = await A.ok.get(`/inventory/transaction/${back._id}/detail`);
    expect(view).toMatchObject({ binBalanceAfter: 8, binBalanceBefore: 10 });
    await expectConsistent('2b: back-dated issue');
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('3. stock adjustment', () => {
  test('fixed(snapshot): a posted adjustment shows the system qty, new qty, rate and value of the moment it was POSTED (it keeps the draft\'s)', async () => {
    const { stock: lot } = await stockIn({ itemName: 'Adj board', quantity: 100, rate: 10, batch: 'AB1' });
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'increase', reasonCode: 'found', reasonDescription: 'found on the shelf', items: [{ itemType: 'other', itemName: 'Adj board', inventoryStock: String(lot._id), location: String(bin._id), batchNumber: 'AB1', unit: 'Kg', adjustmentQty: 10 }] });
    expect(adj.items[0]).toMatchObject({ systemQty: 100, newQty: 110, rate: 10, value: 100 });
    // Before it is posted, 100 more arrive at 20 (lot 200 at 15)
    await stockIn({ itemName: 'Adj board', quantity: 100, rate: 20, batch: 'AB1' });
    const posted = await postAdjustment(adj);
    const [row] = await ledgerOfDoc(adj._id);
    expect(row).toMatchObject({ quantity: 10, rate: 15, value: 150, balanceBefore: 200, balanceAfter: 210 });
    const line = posted.items[0];
    // The document's line = the ledger's figures at posting (ERPNext Stock Reconciliation sets current qty / rate on submit)
    expect({ systemQty: line.systemQty, newQty: line.newQty, rate: line.rate, value: line.value, totalValue: posted.totalValue })
      .toEqual({ systemQty: 200, newQty: 210, rate: 15, value: 150, totalValue: 150 });
  });

  test('guard: a posted adjustment\'s figures and bin name do not change with later movements, revaluation or a bin rename', async () => {
    const shelf = await fx.location({ warehouse: 'Adj Store', zone: 'A', rack: '3', fullName: 'Adj Store - A - 3' });
    const { stock: lot } = await stockIn({ itemName: 'Adj card', quantity: 60, rate: 5, batch: 'AC1', location: shelf });
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'torn', items: [{ itemType: 'other', itemName: 'Adj card', inventoryStock: String(lot._id), location: String(shelf._id), batchNumber: 'AC1', unit: 'Kg', adjustmentQty: -6 }] });
    const posted = await postAdjustment(adj);
    const pick = (d) => ({ totalValue: d.totalValue, postedAt: d.postedAt, items: d.items.map((l) => ({ systemQty: l.systemQty, adjustmentQty: l.adjustmentQty, newQty: l.newQty, rate: l.rate, value: l.value, locationName: l.locationName, itemName: l.itemName })) });
    expect(pick(posted).items[0]).toMatchObject({ systemQty: 60, adjustmentQty: -6, newQty: 54, rate: 5, value: 30 });
    const [row] = await ledgerOfDoc(adj._id);
    const rowBefore = frozen(row);
    await stockIn({ itemName: 'Adj card', quantity: 46, rate: 10, batch: 'AC1', location: shelf });
    await renameBin(shelf, 'Adj Renamed');
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Adj card', issuedQty: 20, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect(pick(await A.ok.get(`/inventory/adjustments/${adj._id}`))).toEqual(pick(posted));
    expect(frozen(await InventoryTransaction.findById(row._id).lean())).toEqual(rowBefore);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('4. stock transfer', () => {
  test('guard: a posted transfer keeps its quantities and the bin names it moved between after both bins are renamed and stock moves on', async () => {
    const from = await fx.location({ warehouse: 'Tr Store', zone: 'A', rack: '1', fullName: 'Tr Store - A - 1' });
    const to = await fx.location({ warehouse: 'Tr Store', zone: 'B', rack: '1', fullName: 'Tr Store - B - 1' });
    const { stock: lot } = await stockIn({ itemName: 'Tr roll', quantity: 80, rate: 6, batch: 'TR1', location: from });
    const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(from._id), toLocation: String(to._id), items: [{ inventoryStock: String(lot._id), quantity: 30 }] });
    const posted = await A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
    const pick = (d) => ({ fromLocationName: d.fromLocationName, toLocationName: d.toLocationName, transferDate: d.transferDate, postedAt: d.postedAt, items: d.items.map((l) => ({ itemName: l.itemName, batchNumber: l.batchNumber, quantity: l.quantity, unit: l.unit, rate: l.rate })) });
    expect(pick(posted)).toMatchObject({ fromLocationName: 'Tr Store - A - 1', toLocationName: 'Tr Store - B - 1', items: [{ quantity: 30, rate: 6 }] });
    const rows = await ledgerOfDoc(t._id);
    const rowsBefore = rows.map(frozen);
    expect(rows.map((r) => [r.quantity, r.rate, r.balanceAfter, r.fromLocationName || r.toLocationName])).toEqual([[-30, 6, 50, 'Tr Store - A - 1'], [30, 6, 30, 'Tr Store - B - 1']]);
    await renameBin(from, 'Tr Old');
    await renameBin(to, 'Tr New');
    await stockIn({ itemName: 'Tr roll', quantity: 50, rate: 12, batch: 'TR1', location: from });
    expect(pick(await A.ok.get(`/inventory/stock-transfers/${t._id}`))).toEqual(pick(posted));
    expect((await ledgerOfDoc(t._id)).map(frozen)).toEqual(rowsBefore);
  });

  test('fixed(snapshot): a transfer\'s line rate is the rate it moved at (it keeps the draft\'s when a receipt revalued the lot before the submit)', async () => {
    const to = await fx.location({ fullName: 'Tr rate B' });
    const { stock: lot } = await stockIn({ itemName: 'Tr rate', quantity: 10, rate: 10, batch: 'RT1' });
    const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', toLocation: String(to._id), items: [{ inventoryStock: String(lot._id), quantity: 5 }] });
    expect(t.items[0].rate).toBe(10);
    await stockIn({ itemName: 'Tr rate', quantity: 10, rate: 20, batch: 'RT1' }); // 15
    const posted = await A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
    const [out] = await ledgerOfDoc(t._id);
    expect(out).toMatchObject({ quantity: -5, rate: 15 });
    expect(posted.items[0].rate).toBe(out.rate);
  });

  test('fixed(snapshot): a back-dated transfer is checked against the stock the bin had ON its date (it is checked against today\'s, so the ledger shows the bin negative on that date)', async () => {
    const from = await fx.location({ fullName: 'Back src' });
    const to = await fx.location({ fullName: 'Back dst' });
    // The goods arrived 2 days ago; the transfer is dated 10 days ago, when the bin held nothing
    const { stock: lot } = await stockIn({ itemName: 'Back roll', quantity: 40, rate: 5, batch: 'BR1', location: from, date: istAt(-2) });
    const t = await A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(from._id), toLocation: String(to._id), transferDate: day(-10), items: [{ inventoryStock: String(lot._id), quantity: 30 }] });
    const res = await A.post(`/inventory/stock-transfers/${t._id}/submit`);
    if (res.status === 200) {
      const atThatDay = await InventoryTransaction.find({ inventoryStock: lot._id, transactionDate: { $lte: istAt(-5) } }).lean();
      // eslint-disable-next-line no-console
      console.log('back-dated transfer posted; source lot by the ledger on day -5:', atThatDay.reduce((s, r) => s + r.quantity, 0));
    }
    expect(res.status).toBe(400);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('5. physical count (inventory audit)', () => {
  test('guard: a count keeps its book qty at the count, counted qty and variance after later movements, a revaluation and a bin rename; the current qty is shown apart (outdated flag)', async () => {
    const shelf = await fx.location({ warehouse: 'Count Store', zone: 'A', rack: '9', fullName: 'Count Store - A - 9' });
    const { stock: lot } = await stockIn({ itemName: 'Count sheet', quantity: 50, rate: 4, batch: 'CS1', location: shelf });
    const audit = await A.ok.post('/inventory/audits', { auditTitle: 'Snap count', auditDate: today, auditType: 'spot', locations: [String(shelf._id)] });
    await A.ok.post(`/inventory/audits/${audit._id}/initialize`);
    await A.ok.post(`/inventory/audits/${audit._id}/start`);
    const counted = await A.ok.post(`/inventory/audits/${audit._id}/count/0`, { physicalQty: 47 });
    const pick = (l) => ({ systemQty: l.systemQty, systemQtyAtCount: l.systemQtyAtCount, physicalQty: l.physicalQty, variance: l.variance, rate: l.rate, varianceValue: l.varianceValue, locationName: l.locationName, itemName: l.itemName, countedAt: l.countedAt });
    const at = pick(counted.items[0]);
    expect(at).toMatchObject({ systemQty: 50, systemQtyAtCount: 50, physicalQty: 47, variance: -3, rate: 4, varianceValue: -12, locationName: 'Count Store - A - 9' });
    await stockIn({ itemName: 'Count sheet', quantity: 50, rate: 8, batch: 'CS1', location: shelf }); // 100 at 6
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Count sheet', issuedQty: 10, unit: 'Kg', inventoryStock: String(lot._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await renameBin(shelf, 'Count Renamed');
    const later = await A.ok.get(`/inventory/audits/${audit._id}`);
    expect(pick(later.items[0])).toEqual(at);
    expect(later.items[0]).toMatchObject({ bookQtyAtCount: 50, currentQty: 90, movedSinceCount: 40, outdated: true });
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('6. reports as of a date', () => {
  // One item: 100 in at 10 twenty days ago, 40 out ten days ago, 50 in at 20 two days ago
  const ITEM = 'Asof board';
  let lot;
  beforeAll(async () => {
    ({ stock: lot } = await stockIn({ itemName: ITEM, quantity: 100, rate: 10, batch: 'AO1', date: istAt(-20) }));
    await stockOut({ stockId: lot._id, quantity: 40, date: istAt(-10) });
    await stockIn({ itemName: ITEM, quantity: 50, rate: 20, batch: 'AO1', date: istAt(-2) });
  });

  test('guard: the ledger itself gives the figures at each date', async () => {
    expect(await ledgerQtyAt(ITEM, istAt(-15, '23:59:59'))).toBe(100);
    expect(await ledgerValueAt(ITEM, istAt(-15, '23:59:59'))).toBe(1000);
    expect(await ledgerQtyAt(ITEM, istAt(-5, '23:59:59'))).toBe(60);
    expect(await ledgerQtyAt(ITEM, istAt(0, '23:59:59'))).toBe(110);
    // The live balance (now)
    expect(await InventoryStock.findById(lot._id).lean()).toMatchObject({ quantity: 110 });
  });

  test('fixed(snapshot): Stock Summary (valuation) as of a past date is the ledger at that date (the endpoint has no as-of date: it drops asOf and returns today\'s balances)', async () => {
    const asOf = day(-15);
    const res = await A.get('/inventory/reports/stock-summary', { groupBy: 'item', asOf, limit: 100 });
    expect(res.status).toBe(200);
    const line = res.body.data.data.find((r) => r.itemName === ITEM);
    expect({ asOf: res.body.data.summary?.asOf || null, totalQuantity: line.totalQuantity, totalValue: line.totalValue })
      .toEqual({ asOf, totalQuantity: await ledgerQtyAt(ITEM, istAt(-15, '23:59:59')), totalValue: await ledgerValueAt(ITEM, istAt(-15, '23:59:59')) });
  });

  test('fixed(snapshot): Stock Aging as of a past date ages the lot to that date with the quantity it held then (no as-of date: today\'s quantity and age)', async () => {
    const res = await A.get('/inventory/reports/stock-aging', { asOf: day(-15), limit: 200 });
    expect(res.status).toBe(200);
    const line = res.body.data.data.find((r) => r.itemName === ITEM);
    expect({ quantity: line.quantity, ageDays: line.ageDays }).toEqual({ quantity: 100, ageDays: 5 });
  });

  test('fixed(snapshot): Stock Movement for one day includes the movements posted during that day (toDate is read as midnight UTC: the day\'s movements are left out)', async () => {
    const res = await A.get('/inventory/reports/stock-movement', { fromDate: day(-10), toDate: day(-10), limit: 100 });
    expect(res.status).toBe(200);
    const rows = res.body.data.transactions.data.filter((r) => r.itemName === ITEM);
    expect(rows.map((r) => r.quantity)).toEqual([-40]);
  });

  test('guard: Stock Movement over a range ending tomorrow counts each movement once at its stored value', async () => {
    const res = await A.ok.get('/inventory/reports/stock-movement', { fromDate: day(-30), toDate: day(1), limit: 100 });
    const rows = res.transactions.data.filter((r) => r.itemName === ITEM);
    expect(rows.map((r) => [r.quantity, r2(r.value)]).sort((a, b) => a[0] - b[0])).toEqual([[-40, 400], [50, 1000], [100, 1000]]);
  });

  test('fixed(snapshot): a back-dated receipt\'s running balance (balanceAfter) is the balance at its posting date (it is the balance at the moment it was written)', async () => {
    const { stock: row } = await stockIn({ itemName: 'Late board', quantity: 100, rate: 5, batch: 'LB1', date: istAt(-1) });
    const { transaction: late } = await stockIn({ itemName: 'Late board', quantity: 30, rate: 5, batch: 'LB1', date: istAt(-8) });
    expect(String(late.inventoryStock)).toBe(String(row._id));
    // At day −8 the lot held only these 30 (the 100 came on day −1)
    expect({ balanceBefore: late.balanceBefore, balanceAfter: late.balanceAfter }).toEqual({ balanceBefore: 0, balanceAfter: 30 });
  });
});
