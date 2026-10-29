/**
 * After QC on the GRN / QC pages (user request 2026-10-25): the QC result stays as recorded, and the GRN detail says
 * what happened to the rejected goods afterwards (afterQc: per line + timeline + one sentence), read from the purchase
 * return each time. The GRN's stock value stays as posted; goods released from quarantine later show in afterQc.releasedValue.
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
let A; let B; let supplier; let bin;
let seq = 0;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Ink House', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

/** Approved advance MR → PO sent → GRN of `quantity` with `rejected` rejected at QC (posted) */
const rejectedDelivery = async ({ quantity, rejected, rate = 10 }) => {
  seq += 1;
  const itemName = `After QC ink ${seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: idOf(bin), batchNumber: `AQ${seq}` }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, rejectionReasonCode: 'physical_damage' }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  const pr = posted.purchaseReturn ? await A.ok.get(`/inventory/purchase-return/${idOf(posted.purchaseReturn)}`) : null;
  return { itemName, grn: posted, pr };
};
const grnOf = (grn) => A.ok.get(`/inventory/grn/${grn._id}`);
const line = (pr, part) => [{ lineId: idOf(pr.items[0]._id), ...part }];

test('5 received, 1 rejected, retest passed: QC stays 4 / 1, after QC 1 passed retest, 5 of 5 in stock, stock value of 5', async () => {
  const { itemName, grn, pr } = await rejectedDelivery({ quantity: 5, rejected: 1, rate: 760 });
  let g = await grnOf(grn);
  expect(g.afterQc.lines[0]).toMatchObject({ rejectedAtQc: 1, acceptedAtQc: 4, inStockQty: 4, open: true });
  // A new return asks for everything back until it is reviewed
  expect(g.afterQc.lines[0].text).toMatch(/^1 Kg to be returned \(PR-\d{4}-\d{4} not sent yet\)$/);
  expect(g.stockValue).toMatchObject({ total: 3040 });

  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Send it back to QC', lines: line(pr, { retest: 1 }) });
  g = await grnOf(grn);
  expect(g.afterQc.lines[0].text).toBe('1 Kg waiting for retest');
  expect(g.afterQc.open).toBe(true);

  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'within tolerance', lines: line(pr, { passed: 1, failed: 0 }) });
  g = await grnOf(grn);
  // The QC result as recorded then
  expect(g.items[0]).toMatchObject({ receivedQty: 5, acceptedQty: 4, rejectedQty: 1, qcStatus: 'partial' });
  // What followed
  expect(g.afterQc.lines[0]).toMatchObject({ index: 0, inStockQty: 5, receivedQty: 5, open: false, text: '1 Kg passed retest (in stock)', returns: [pr.returnNumber] });
  expect(g.afterQc.summary).toBe('1 Kg passed retest (in stock). In stock from this receipt: 5 of 5 Kg.');
  expect(g.afterQc.open).toBe(false);
  expect(g.afterQc.events.map((e) => e.text)).toEqual([
    `QC: 4 Kg accepted, 1 Kg rejected (physical damage) of ${itemName}`,
    `${pr.returnNumber} opened for the rejected goods (1 Kg ${itemName}), held in quarantine`,
    `1 Kg ${itemName} sent for retest: "Send it back to QC"`,
    `Retest passed: 1 Kg ${itemName} moved from quarantine into stock: "within tolerance"`,
    `${pr.returnNumber} closed: nothing left to return`,
  ]);
  expect(g.afterQc.events.every((e, i, all) => !i || new Date(all[i - 1].at) <= new Date(e.at))).toBe(true);
  // The GRN's stock value stays as posted (4 accepted); the 1 released from quarantine is shown with after QC
  expect(g.stockValue.total).toBe(3040);
  expect(g.afterQc.releasedValue).toMatchObject({ total: 760, lines: [{ quantity: 1 }] });
  await expectConsistent('after QC: retest passed');
});

test('30 of 100 rejected: keep 10, retest 5, scrap 5, 10 to return; retest 3 pass / 2 fail; return sent', async () => {
  const { grn, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Checked with production', lines: line(pr, { keep: 10, retest: 5, scrap: 5 }) });
  let g = await grnOf(grn);
  expect(g.afterQc.lines[0].parts.map((p) => [p.kind, p.qty])).toEqual([['kept', 10], ['retest', 5], ['scrapped', 5], ['returned', 10]]);
  expect(g.afterQc.lines[0].text).toMatch(/10 Kg to be returned \(PR-\d{4}-\d{4} not sent yet\)/);
  expect(g.afterQc.lines[0]).toMatchObject({ inStockQty: 80, open: true });

  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(pr, { passed: 3, failed: 2 }) });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  g = await grnOf(grn);
  expect(g.afterQc.lines[0].parts.map((p) => [p.kind, p.qty])).toEqual([['retest_passed', 3], ['kept', 10], ['scrapped', 5], ['returned', 12]]);
  expect(g.afterQc.lines[0].text).toMatch(/12 Kg to be returned \(PR-\d{4}-\d{4} sent, supplier to choose\)/);
  expect(g.afterQc.summary).toMatch(/In stock from this receipt: 83 of 100 Kg\.$/);
  expect(g.stockValue.lines[0]).toMatchObject({ quantity: 70 });
  expect(g.afterQc.releasedValue.lines[0]).toMatchObject({ quantity: 13 });

  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  g = await grnOf(grn);
  expect(g.afterQc.lines[0].text).toMatch(/12 Kg to go back to the supplier, debit note raised$/);
  expect(g.afterQc.events.map((e) => e.text).join('\n')).toMatch(/Retest failed: 2 Kg .* to be returned/);
  await expectConsistent('after QC: mixed');
});

test('nothing rejected: no after-QC block', async () => {
  const { grn } = await rejectedDelivery({ quantity: 4, rejected: 0 });
  expect((await grnOf(grn)).afterQc).toBeNull();
});
