/**
 * The Stock Ledger as people read it (GET /inventory/transaction, /transaction/:id/detail):
 *   - binBalanceAfter: the item in that bin after each entry, over all its lots there (ERPNext qty after transaction)
 *   - signed value, item page address, the reversal pair (reverses / cancelled by) with their numbers
 *   - filters on the server: one item, movement, document kind, hide cancelled, dates
 *   - one entry's page: bin balance before → after, the item's total after it in all bins, its lot
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let binA; let binB; let supplier;
const ITEM = 'Lamination film 20 mic';

const sentPo = async (quantity, rate) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(4), items: [{ itemType: 'films', itemName: ITEM, quantity, unit: 'Kg', rate }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return po;
};
const receive = async (po, qty, bin, batch) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });  // QC posts to stock in the same action
  return grn;
};
const ledger = async (query = '') => (await A.ok.get(`/inventory/transaction?limit=100${query}`)).data;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  binA = await fx.location({ fullName: 'Main Store - A - 1' });
  binB = await fx.location({ fullName: 'Press Side - P - 1' });
  supplier = await Supplier.create({ supplierName: 'Film House', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

test('bin balance after each entry adds up the lots in that bin; another bin counts on its own', async () => {
  const po = await sentPo(100, 50);
  const g1 = await receive(po, 30, binA, 'F1');
  const g2 = await receive(po, 20, binA, 'F2');
  const g3 = await receive(po, 10, binB, 'F3');
  const rows = await ledger(`&search=${encodeURIComponent(ITEM)}`);
  // Newest first: F3 in bin B (10), F2 in bin A (30 + 20), F1 in bin A (30)
  expect(rows.map((r) => [r.referenceNumber, r.quantity, r.lotBalanceAfter, r.binBalanceAfter])).toEqual([
    [g3.grnNumber, 10, 10, 10], [g2.grnNumber, 20, 20, 50], [g1.grnNumber, 30, 30, 30],
  ]);
  expect(rows.every((r) => r.signedValue === r.quantity * 50)).toBe(true);
  expect(rows[0].itemRef).toBe(`films/${encodeURIComponent(`~${ITEM}`)}`);
  // The same through the item filter the item page uses
  expect((await ledger(`&itemRef=${encodeURIComponent(rows[0].itemRef)}`)).length).toBe(3);
});

test('a cancelled receipt: the pair points at each other, values are signed, hide-cancelled leaves both out', async () => {
  const po = await sentPo(12, 40);
  const grn = await receive(po, 12, binA, 'F4');
  await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lot booked' });
  const pair = (await ledger(`&search=${grn.grnNumber}`));
  const [reversal, original] = pair;
  expect(reversal).toMatchObject({ quantity: -12, signedValue: -480, reversalOfNumber: original.transactionId, isCancelled: true });
  expect(original).toMatchObject({ quantity: 12, signedValue: 480, reversedBy: expect.objectContaining({ transactionId: reversal.transactionId }) });
  // Bin A after the reversal: the F1 + F2 lots (50) only
  expect(reversal.binBalanceAfter).toBe(50);
  expect((await ledger(`&search=${grn.grnNumber}&cancelled=hide`))).toEqual([]);
  await expectConsistent('receipt cancelled');
});

test('filters on the server: movement, document kind, dates', async () => {
  const receipts = await ledger(`&search=${encodeURIComponent(ITEM)}&movementType=receipt&cancelled=hide`);
  expect(receipts.length).toBe(3);
  expect(receipts.every((r) => (r.movementType || r.transactionType) === 'receipt')).toBe(true);
  expect((await ledger(`&search=${encodeURIComponent(ITEM)}&referenceType=GRN`)).length).toBe(5);
  expect((await ledger(`&search=${encodeURIComponent(ITEM)}&referenceType=MaterialIssue`)).length).toBe(0);
  const tomorrow = new Date(Date.now() + 864e5).toISOString();
  expect((await ledger(`&search=${encodeURIComponent(ITEM)}&fromDate=${tomorrow}`)).length).toBe(0);
});

test("one entry's page: bin balance before → after, the item's total after it in all bins, its lot", async () => {
  const [newestReceipt] = await ledger(`&search=${encodeURIComponent(ITEM)}&movementType=receipt&cancelled=hide`);
  const e = await A.ok.get(`/inventory/transaction/${newestReceipt._id}/detail`);
  // F3 in bin B: 0 → 10; the item then had F1 30 + F2 20 (bin A) + F3 10 = 60
  expect(e).toMatchObject({ binBalanceBefore: 0, binBalanceAfter: 10, itemTotalAfter: 60, lot: expect.objectContaining({ batchNumber: 'F3', bin: binB.fullName }) });
  expect(e.item).toMatchObject({ itemName: ITEM, itemType: 'films' });
  expect((await A.get('/inventory/transaction/000000000000000000000000/detail')).status).toBe(404);
});
