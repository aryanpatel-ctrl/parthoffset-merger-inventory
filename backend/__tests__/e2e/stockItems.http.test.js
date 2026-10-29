/**
 * Stock per item (Stock Balance list) and the item page (GET /inventory/stock/items, /items/:type/:ref):
 *   - one row per item over all its lots and bins: usable quantity, quarantine, item total, value, last movement
 *   - reserved / free from the open Job Card MRs, with the Job Card number
 *   - coming in: open PO lines, GRNs not posted (goods at the store are not "to arrive" twice), open RFQs
 *   - movements: the item's ledger, newest first, values signed (a cancelled receipt is negative)
 *   - search, type, low stock, sort; the figures agree with the per-lot rows
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let bin; let supplier; let paper;

const PAPER = 'Art Card - 300 GSM - ITC';
const paperLine = (quantity, extra = {}) => ({ itemType: 'paper', itemModel: 'Paper', item: idOf(paper), itemName: PAPER, quantity, unit: 'Sheets', rate: 8, ...extra });
const sentPo = async (lines) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(4), items: lines });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (fresh.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok for the test' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const grnFor = async (po, qty, { rejected = 0, post = true, batch = 'B' } = {}) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  if (!post) return grn;
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });  // QC posts to stock in the same action
  return grn;
};
const listOf = async (query = '') => (await A.ok.get(`/inventory/stock/items?limit=100${query}`)).data;
const itemOf = async (name) => (await listOf()).find((r) => r.itemName === name);

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  bin = await fx.location();
  await fx.location({ locationType: 'quarantine', fullName: 'Quarantine', locationCode: 'QUAR' });
  supplier = await Supplier.create({ supplierName: 'Shree Paper Mart', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  paper = await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
});

test('one row per item: usable, quarantine, total, value and last movement add up over its lots', async () => {
  const po1 = await sentPo([paperLine(60)]);
  await grnFor(po1, 60, { rejected: 10, batch: 'L1' });
  const po2 = await sentPo([paperLine(40, { rate: 9 })]);
  await grnFor(po2, 40, { batch: 'L2' });

  const row = await itemOf(PAPER);
  expect(row).toMatchObject({ itemType: 'paper', quantity: 90, quarantine: 10, itemTotal: 100, reserved: 0, free: 90, lots: 3, status: 'in_stock', unit: 'Sheets' });
  // Value: 50 + 10 at 8, 40 at 9 = 840; average rate over the 100
  expect(row.value).toBeCloseTo(840, 2);
  expect(row.rate).toBeCloseTo(8.4, 2);
  expect(new Date(row.lastMovementAt).getTime()).toBeGreaterThan(Date.now() - 60e3);
  expect(row._id).toBe(`paper/${idOf(paper)}`);
  // The same figures as the per-lot rows
  const lots = (await A.ok.get('/inventory/stock?limit=100')).data.filter((r) => r.itemName === PAPER);
  expect(lots.reduce((t, r) => t + r.quantity, 0)).toBe(100);
  await expectConsistent('two receipts, one rejection');
});

test('reserved for a Job Card: the holder is named; free is what is left', async () => {
  const sheet = await JobSheetPreparation.create({ jobCardNo: 'JC-2001', status: 1 });
  const jobCard = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm: 300, mill: 'ITC', sheetSize: '23x36', totalSheet: 70 });
  const mr = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${jobCard._id}`, {});
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ

  const row = await itemOf(PAPER);
  expect(row).toMatchObject({ quantity: 90, reserved: 70, free: 20 });
  expect(row.reservedFor).toEqual([expect.objectContaining({ jobCardNo: 'JC-2001', requisitionNo: mr.requisitionNo, reserved: 70 })]);

  const page = await A.ok.get(`/inventory/stock/items/paper/${idOf(paper)}`);
  expect(page.item).toMatchObject({ quantity: 90, reserved: 70, free: 20, quarantine: 10 });
  expect(page.reservedFor).toEqual([expect.objectContaining({ jobCardNo: 'JC-2001', lineQty: 70, issuedQty: 0, reserved: 70 })]);
  // Lots in issue order (oldest first); the quarantine lot is not usable and holds no reservation
  const usable = page.lots.filter((l) => l.state === 'usable');
  expect(usable.map((l) => [l.batchNumber, l.quantity, l.reserved, l.free])).toEqual([['L1', 50, 50, 0], ['L2', 40, 20, 20]]);
  expect(page.lots.find((l) => l.state === 'quarantine')).toMatchObject({ quantity: 10, reserved: 0, free: 0 });
});

test('coming in: an open PO line, the goods already at the store on a GRN are not "to arrive" twice', async () => {
  const po = await sentPo([paperLine(100)]);
  await grnFor(po, 30, { post: false, batch: 'L3' });
  const page = await A.ok.get(`/inventory/stock/items/paper/${idOf(paper)}`);
  expect(page.comingIn.purchaseOrders.find((p) => p.number === po.poNumber)).toMatchObject({ ordered: 100, received: 0, inGrn: 30, pending: 70 });
  // The first PO's 10 rejected sheets are still owed by the supplier until its return is settled
  expect(page.comingIn.purchaseOrders.find((p) => p.number !== po.poNumber)).toMatchObject({ ordered: 60, received: 50, inGrn: 0, pending: 10 });
  expect(page.comingIn.grns).toEqual([expect.objectContaining({ status: 'pending_qc', received: 30 })]);
});

test('movements: newest first, each with its document; a cancelled receipt shows as a negative value', async () => {
  const po = await sentPo([paperLine(12, { rate: 10 })]);
  const grn = await grnFor(po, 12, { batch: 'L4' });
  await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lot booked' });
  const { movements } = await A.ok.get(`/inventory/stock/items/paper/${idOf(paper)}`);
  const ofGrn = movements.filter((m) => m.referenceNumber === grn.grnNumber);
  expect(ofGrn.map((m) => [m.quantity, m.value, m.isCancelled, !!m.reversalOf])).toEqual([[-12, -120, true, true], [12, 120, true, false]]);
  expect(ofGrn[0].referenceType).toMatch(/GRN|GoodsReceiptNote/);
  expect(ofGrn[0].referenceId).toBe(idOf(grn._id));
  const times = movements.map((m) => new Date(m.at).getTime());
  expect(times).toEqual([...times].sort((a, b) => b - a));
  await expectConsistent('receipt cancelled');
});

test('search, type, sort and an item without a master (by name)', async () => {
  const po = await sentPo([{ itemType: 'other', itemName: 'Binding wire', quantity: 5, unit: 'Kg', rate: 100 }]);
  await grnFor(po, 5, { batch: 'W1' });
  expect((await listOf('&search=binding')).map((r) => r.itemName)).toEqual(['Binding wire']);
  expect((await listOf('&itemType=paper')).map((r) => r.itemName)).toEqual([PAPER]);
  expect((await listOf('&sort=-value')).map((r) => r.itemName)).toEqual([PAPER, 'Binding wire']);
  const wire = await itemOf('Binding wire');
  expect(wire._id).toBe(`other/${encodeURIComponent('~Binding wire')}`);
  const page = await A.ok.get(`/inventory/stock/items/${wire._id}`);
  expect(page.item).toMatchObject({ itemName: 'Binding wire', quantity: 5, value: 500 });
  expect((await A.get('/inventory/stock/items/other/~Nothing%20here')).status).toBe(404);
});
