/**
 * Material review of goods rejected at QC (global practice: use as is / retest / scrap / return to vendor):
 *   - the manager keeps part (use as is, with a deviation note), sends part to retest, scraps part; the rest is returned
 *   - kept goods leave quarantine at their value and count as received on the PO; the MR follows
 *   - scrapped goods are written off and the PO stops waiting for them
 *   - a retest goes back to Quality Check: passed = kept, failed = back to the return
 *   - guards: more than is open, after a supplier decision, retest after sending, send / release / GRN cancel during
 *     review, PO on hold
 * Every step is checked with the shared invariants (stock = ledger, PO received = posted GRNs + kept goods ...).
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock, InventoryLocation } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
let A; let B; let supplier; let bin;
let seq = 0;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Board Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

/** Approved advance MR → PO for it (with freight) sent → GRN of the full quantity with `rejected` rejected at QC */
const rejectedDelivery = async ({ quantity = 100, rejected = 30, rate = 10, freight = 100 } = {}) => {
  seq += 1;
  const itemName = `Review board ${seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: freight,
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: idOf(bin), batchNumber: `RB${seq}` }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, rejectionReasonCode: 'physical_damage' }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  const pr = await A.ok.get(`/inventory/purchase-return/${idOf(posted.purchaseReturn)}`);
  // batch: the supplier lot (usable stock); qBatch: this receipt's own quarantine row ("QC-<GRN no>", agreed 2026-10-26)
  return { itemName, mr, po, grn: posted, pr, batch: `RB${seq}`, qBatch: `QC-${posted.grnNumber}` };
};

const quarantine = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
const rowAt = async (itemName, location, batch) => InventoryStock.findOne({ itemName, location, batchNumber: batch }).lean();
const usable = async (itemName, batch) => r2((await rowAt(itemName, bin._id, batch))?.quantity);
const inQuarantine = async (itemName, batch) => r2((await rowAt(itemName, (await quarantine())._id, batch))?.quantity);
const poLine = async (po) => (await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0];
const prOf = (pr) => A.ok.get(`/inventory/purchase-return/${pr._id}`);
const review = (pr, lines, note = 'Checked with production: usable for the job') => B.post(`/inventory/purchase-return/${pr._id}/review`, { note, lines });
const line = (pr, part) => [{ lineId: idOf(pr.items[0]._id), ...part }];

test('keep 10 (use as is), retest 5, scrap 5 of 30 rejected; retest 3 pass / 2 fail; later keep 2 after sending; no review after the debit note', async () => {
  const { itemName, mr, po, grn, pr, batch, qBatch } = await rejectedDelivery();
  expect(await usable(itemName, batch)).toBe(70);
  expect(await inQuarantine(itemName, qBatch)).toBe(30);
  const qRate = (await rowAt(itemName, (await quarantine())._id, qBatch)).rate;
  expect(pr).toMatchObject({ returnStatus: 'draft' });
  expect(pr.items[0]).toMatchObject({ rejectedQty: 30, returnQty: 30 });

  // Refused: no note, nothing entered, more than is open
  expect((await review(pr, line(pr, { keep: 5 }), 'ok')).status).toBe(400);
  expect((await review(pr, line(pr, {}))).body.message).toMatch(/Enter a quantity/);
  expect((await review(pr, line(pr, { keep: 20, scrap: 11 }))).body.message).toMatch(/31 Kg is more than the 30 Kg still to decide/);

  const done = await review(pr, line(pr, { keep: 10, retest: 5, scrap: 5 }), 'Thickness 2% under spec, accepted by production (deviation)');
  expect(done.status).toBe(200);
  let ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ rejectedQty: 30, returnQty: 10, keptQty: 10, retestQty: 5, scrappedQty: 5 });
  expect(r2(ret.items[0].amount)).toBe(r2(10 * ret.items[0].rate));
  expect(ret.reviewLog.map((l) => [l.action, l.qty])).toEqual([['accepted', 10], ['scrapped', 5], ['retest', 5]]);
  // Stock: 10 into the bin at the value they left quarantine with; 5 scrapped; 15 still in quarantine (retest + return)
  expect(await usable(itemName, batch)).toBe(80);
  expect(await inQuarantine(itemName, qBatch)).toBe(15);
  expect(r2((await rowAt(itemName, bin._id, batch)).rate)).toBe(r2(qRate));
  // PO: 80 received, 5 closed short (scrapped), 15 still expected (to be replaced or debited)
  expect(await poLine(po)).toMatchObject({ receivedQty: 80, shortClosedQty: 5, pendingQty: 15 });
  // MR: what came counts
  const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
  expect(plan.items[0]).toMatchObject({ receivedQty: 80 });
  // Quality Check: the GRN is waiting for a retest
  expect((await A.ok.get(`/inventory/grn/${grn._id}`)).retestPending).toBe(true);
  await expectConsistent('reviewed: kept, scrapped, retest');

  // While the retest is open: not sent, not cancelled, the GRN not cancelled, quarantine not released past the hold
  expect((await A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' })).body.message).toMatch(/re-tested/);
  expect((await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery note' })).body.message).toMatch(/already reviewed/);
  const qRow = await rowAt(itemName, (await quarantine())._id, qBatch);
  const release = await A.post('/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: idOf(qRow.location), toLocation: idOf(bin), items: [{ inventoryStock: idOf(qRow._id), quantity: 1 }] });
  expect(release.status).toBe(400);
  expect(release.body.message).toMatch(/wait for an open purchase return/);

  // Retest result: must cover the 5; 3 pass (kept), 2 fail (back to the return)
  expect((await A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(ret, { passed: 3, failed: 1 }) })).body.message).toMatch(/passed \+ failed must be the 5/);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'Re-measured: 3 within tolerance', lines: line(ret, { passed: 3, failed: 2 }) });
  ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ returnQty: 12, keptQty: 13, retestQty: 0, scrappedQty: 5 });
  expect(await usable(itemName, batch)).toBe(83);
  expect(await inQuarantine(itemName, qBatch)).toBe(12);
  expect(await poLine(po)).toMatchObject({ receivedQty: 83, shortClosedQty: 5, pendingQty: 12 });
  expect((await A.ok.get(`/inventory/grn/${grn._id}`)).retestPending).toBe(false);
  await expectConsistent('retest recorded');

  // Sent to the supplier: still reviewable (keep 2 more), but no retest any more
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  ret = await prOf(pr);
  expect((await review(ret, line(ret, { retest: 1 }))).body.message).toMatch(/a retest is chosen before it is sent/);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Two more checked and usable', lines: line(ret, { keep: 2 }) });
  ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ returnQty: 10, keptQty: 15 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 85, pendingQty: 10 });

  // The supplier settles by debit note: from then on the review is closed
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  ret = await prOf(pr);
  expect(ret.returnStatus).toBe('debit_note_raised');
  expect((await review(ret, line(ret, { keep: 1 }))).body.message).toMatch(/reviewed before the supplier decides/);
  await expectConsistent('debit note after review');
});

test('everything kept on review: the return closes, the PO is fully received; a PO on hold refuses it until resumed', async () => {
  const { itemName, po, pr, batch, qBatch } = await rejectedDelivery({ quantity: 50, rejected: 20, freight: 0 });
  await A.ok.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' });
  expect((await review(pr, line(pr, { keep: 20 }))).body.message).toMatch(/on hold/);
  expect((await prOf(pr)).items[0]).toMatchObject({ returnQty: 20, keptQty: 0 }); // nothing half done
  expect(await inQuarantine(itemName, qBatch)).toBe(20);
  await A.ok.post(`/inventory/purchase-order/${po._id}/resume`, {});
  expect((await review(pr, line(pr, { keep: 20 }), 'Shade difference accepted by the client')).status).toBe(200);
  const ret = await prOf(pr);
  expect(ret).toMatchObject({ returnStatus: 'closed' });
  expect(ret.items[0]).toMatchObject({ returnQty: 0, keptQty: 20 });
  expect(r2(ret.totalAmount)).toBe(0);
  expect(await usable(itemName, batch)).toBe(50);
  expect(await inQuarantine(itemName, qBatch)).toBe(0);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  expect(p.poStatus).toBe('received');
  expect(p.items[0]).toMatchObject({ receivedQty: 50, pendingQty: 0 });
  // Nothing to send any more
  expect((await A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' })).status).toBe(400);
  await expectConsistent('all kept on review');
});

test('a whole return cancelled as kept goes back at its quarantine value (landed, with freight), not the bare PO rate', async () => {
  const { itemName, pr, batch, qBatch } = await rejectedDelivery({ quantity: 40, rejected: 10, rate: 10, freight: 80 });
  const qRate = (await rowAt(itemName, (await quarantine())._id, qBatch)).rate;
  await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
  const row = await rowAt(itemName, bin._id, batch);
  expect(r2(row.quantity)).toBe(40);
  expect(r2(row.rate)).toBe(r2(qRate));
  await expectConsistent('kept at landed value');
});
