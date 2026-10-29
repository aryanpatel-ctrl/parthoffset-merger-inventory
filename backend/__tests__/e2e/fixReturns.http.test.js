/**
 * Purchase returns: fixes of the 2026-10-24 check (units at quarantine, PO line by id, debit note while a receipt is in
 * QC, goods beyond the order, reasons on the PO, kept / dispute / debit-note cancel in one transaction).
 *
 * After every step: the shared invariants (stock = ledger, PO received = posted GRNs + kept goods, MR poQty).
 */
const request = require('supertest');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { InventoryStock, InventoryLocation, InventoryTransaction, PurchaseReturn, MaterialRequisition, DebitNote, PurchaseOrder } = fx.models;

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
  supplier = await Supplier.create({ supplierName: 'Fix Returns Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});
afterEach(() => fx.setting('over_receipt_tolerance_percent', 0));

const step = (label) => expectConsistent(label);
const refusedWith = (res, pattern) => {
  expect({ status: res.status, message: res.body?.message }).toEqual({ status: expect.any(Number), message: expect.stringMatching(pattern) });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
};

const quarantineBin = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
const totals = async (itemName) => {
  const q = await quarantineBin();
  const rows = await InventoryStock.find({ itemName, status: 1 }).lean();
  const sum = (filter) => r2(rows.filter(filter).reduce((t, r) => t + (r.quantity || 0), 0));
  return {
    usable: sum((r) => String(r.location) === String(bin._id)),
    quarantine: sum((r) => q && String(r.location) === String(q._id)),
    value: r2(rows.reduce((t, r) => t + (r.value || 0), 0)),
  };
};
const poOf = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const poLine = async (po) => (await poOf(po)).items[0];
const prOf = (pr) => A.ok.get(`/inventory/purchase-return/${idOf(pr)}`);
const grnOf = (grn) => A.ok.get(`/inventory/grn/${idOf(grn)}`);
const line = (pr, part) => [{ lineId: idOf(pr.items[0]._id), ...part }];
const tokenOf = async (pr) => String((await A.ok.get(`/inventory/purchase-return/${idOf(pr)}/supplier-link`)).url).split('/').filter(Boolean).pop();

/** Approved advance MR → PO for it, sent to the supplier */
const sentPo = async ({ quantity = 100, rate = 10 } = {}) => {
  seq += 1;
  const name = `FR board ${seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName: name, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await poOf(po)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return { mr, po, itemName: name };
};
const grnInQc = async (po, qty, batch) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  return grn;
};
const qcBody = (accepted, rejected) => ({ items: [{ itemIndex: 0, acceptedQty: accepted, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
const receive = async (po, qty, rejected, batch) => {
  const grn = await grnInQc(po, qty, batch);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(qty - rejected, rejected));
  const posted = await grnOf(grn);
  expect(posted.grnStatus).toBe('posted');
  return { grn: posted, pr: posted.purchaseReturn ? await prOf(posted.purchaseReturn) : null };
};

/** 10 Ream (500 Sheets each, 2000 per Ream) received, 2 Ream rejected: 4000 Sheets usable, 1000 in quarantine */
const reamDelivery = async (tag) => {
  seq += 1;
  const paper = await Paper.create({ quality: `FR ${tag} ${seq}`, gsm: 300, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  const itemName = `FR ${tag} ${seq} - 300 GSM`;
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), expectedDeliveryDate: day(5),
    items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName, quantity: 10, unit: 'Ream', rate: 2000 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const { grn, pr } = await receive(po, 10, 2, `FRR${seq}`);
  expect(await totals(itemName)).toEqual({ usable: 4000, quarantine: 1000, value: 20000 });
  return { po, grn, pr, itemName };
};

// ------------------------------------------------------------------ units (Ream bought, Sheets stocked)

test('Ream / Sheets: retest 2 Ream → 1 passes (500 Sheets into stock at 4), 1 fails; the failed one is dispatched', async () => {
  const { po, pr, itemName } = await reamDelivery('retest');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Re-measure the thickness', lines: line(pr, { retest: 2 }) });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'One ream fine', lines: line(pr, { passed: 1, failed: 1 }) });
  expect(await totals(itemName)).toEqual({ usable: 4500, quarantine: 500, value: 20000 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 9, pendingQty: 1 });
  await step('retest recorded');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-R1' });
  expect(await totals(itemName)).toEqual({ usable: 4500, quarantine: 0, value: 18000 });
  await step('failed ream dispatched');
});

test('Ream / Sheets: supplier dispute accepted → 1000 Sheets kept at 4, resolution written with the cancel', async () => {
  const { po, pr, itemName } = await reamDelivery('dispute');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const res = await request(server).post(`/vendor-return/api/${await tokenOf(pr)}/decision`).send({ type: 'dispute', disputeReason: 'The sheets are within the agreed tolerance' });
  expect(res.status).toBe(200);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept: true, reason: 'Re-checked, the mill is right' });
  expect(await totals(itemName)).toEqual({ usable: 5000, quarantine: 0, value: 20000 });
  const after = await PurchaseReturn.findById(pr._id).lean();
  expect({ status: after.returnStatus, resolution: after.supplierDispute.resolution, note: after.supplierDispute.resolutionNote })
    .toEqual({ status: 'cancelled', resolution: 'accepted', note: 'Re-checked, the mill is right' });
  expect(after.communicationLog.map((e) => e.type)).toEqual(expect.arrayContaining(['dispute_resolved', 'cancelled']));
  expect(await poLine(po)).toMatchObject({ receivedQty: 10, pendingQty: 0 });
  await step('dispute accepted');
});

test('Ream / Sheets: cancelled as scrapped → 1000 Sheets written off; the PO says why it was closed short', async () => {
  const { po, pr, itemName } = await reamDelivery('scrap');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Soaked in the rain', disposition: 'scrapped' });
  expect(await totals(itemName)).toEqual({ usable: 4000, quarantine: 0, value: 16000 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 8, shortClosedQty: 2, pendingQty: 0 });
  expect((await poOf(po)).remarks).toMatch(new RegExp(`Closed short: 2 Ream .*${pr.returnNumber} scrapped`));
  // The ledger rows of the quarantine move are in Sheets, at the quarantine rate
  const out = await InventoryTransaction.findOne({ idempotencyKey: `PurchaseReturn:${pr._id}:scrapped:line-0` }).lean();
  expect({ qty: out.quantity, unit: out.unit, rate: r2(out.rate) }).toEqual({ qty: -1000, unit: 'Sheets', rate: 4 });
  await step('cancelled as scrapped');
});

test('Ream / Sheets: keep more than is still in quarantine is refused with the quantity in Ream', async () => {
  const { pr, itemName } = await reamDelivery('short');
  // 600 Sheets leave quarantine some other way (stock adjustment / correction)
  const q = await quarantineBin();
  const row = await InventoryStock.findOne({ itemName, location: q._id }).lean();
  await require('../../modules/inventory/services/stockLedger.service').postStockMovement({ stockId: row._id, qty: -600, transactionType: 'adjustment', userId: fx.userId(), referenceType: 'StockAdjustment', idempotencyKey: `test:${pr._id}:take` });
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'All usable after all', lines: line(pr, { keep: 2 }) }), /Only 0\.8 Ream .* in quarantine; 2 cannot be kept/);
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' }), /Only 0\.8 Ream .* in quarantine; 2 cannot be kept/);
  expect(await totals(itemName)).toMatchObject({ usable: 4000, quarantine: 400 });
  expect((await prOf(pr)).returnStatus).toBe('draft');
});

// ------------------------------------------------------------------ debit note: reasons, receipts in progress

test('debit note writes the reason on the PO; the supplier choosing a debit note while a delivery is in QC is refused', async () => {
  const { po } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 100, 20, 'FRDN1');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  // The supplier re-sends 20 before answering; they are at the gate / in QC
  const repl = await grnInQc(po, 20, 'FRDN2');
  const token = await tokenOf(pr);
  const viaPage = await request(server).post(`/vendor-return/api/${token}/decision`).send({ type: 'debit_note', acceptAmount: true });
  expect(viaPage.status).toBe(400);
  expect(viaPage.body.message).toMatch(/still being checked/);
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }), new RegExp(`${repl.grnNumber} .*still being received / in Quality Check`));
  expect(await DebitNote.countDocuments({ purchaseOrder: po._id })).toBe(0);
  expect((await prOf(pr)).returnStatus).toBe('sent_to_vendor');
  await step('debit note refused while in QC');

  // 10 of them pass: they count as replaced; the debit note is for the 10 still missing
  await A.ok.post(`/inventory/grn/${repl._id}/complete-qc`, qcBody(10, 10));
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await DebitNote.findById(idOf(decided.debitNote)).lean();
  expect({ qty: dn.items[0].quantity, subtotal: r2(dn.subtotal) }).toEqual({ qty: 10, subtotal: 100 });
  const p = await poOf(po);
  expect(p.items[0]).toMatchObject({ receivedQty: 90, shortClosedQty: 10, pendingQty: 0 });
  expect(p.remarks).toMatch(new RegExp(`Closed short: 10 Kg .*\\(debit note ${dn.debitNoteNumber} on ${pr.returnNumber}: rejected at QC, re-ordered on MR`));
  const urgent = await MaterialRequisition.findById(idOf(decided.urgentRequisition)).lean();
  expect(urgent.items[0].quantity).toBe(10);
  await step('debit note for the rest');
});

// ------------------------------------------------------------------ goods beyond the order (over-receipt tolerance)

test('tolerance 10%: 110 received, the 10 rejected are beyond the order → only taken back (no replacement, no debit note, no MR)', async () => {
  await fx.setting('over_receipt_tolerance_percent', 10);
  const { po, itemName } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 110, 10, 'FREX1');
  expect(pr).toMatchObject({ returnType: 'excess' });
  expect(pr.items[0]).toMatchObject({ returnQty: 10, excessQty: 10 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 100, pendingQty: 0 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  // Supplier page: nothing to choose
  const page = (await request(server).get(`/vendor-return/api/${await tokenOf(pr)}`)).body.data;
  expect({ state: page.state, canDecide: page.canDecide }).toEqual({ state: 'excess', canDecide: false });
  const mrsBefore = await MaterialRequisition.countDocuments({ isReorder: true });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-EX1' });
  const after = await prOf(pr);
  expect(after.returnStatus).toBe('closed');
  expect(await totals(itemName)).toMatchObject({ usable: 100, quarantine: 0 });
  expect(await DebitNote.countDocuments({ purchaseOrder: po._id })).toBe(0);
  expect(await MaterialRequisition.countDocuments({ isReorder: true })).toBe(mrsBefore);
  expect(await poLine(po)).toMatchObject({ receivedQty: 100, shortClosedQty: 0 });
  await step('excess return closed on dispatch');
});

test('tolerance 10%: 110 received, 15 rejected → 5 needed (debit note + MR for 5), 10 beyond the order not debited', async () => {
  await fx.setting('over_receipt_tolerance_percent', 10);
  const { po } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 110, 15, 'FREX2');
  expect(pr).toMatchObject({ returnType: 'rejection' });
  expect(pr.items[0]).toMatchObject({ returnQty: 15, excessQty: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-EX2' });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await DebitNote.findById(idOf(decided.debitNote)).lean();
  expect({ qty: dn.items[0].quantity, subtotal: r2(dn.subtotal) }).toEqual({ qty: 5, subtotal: 50 });
  expect((await MaterialRequisition.findById(idOf(decided.urgentRequisition)).lean()).items[0].quantity).toBe(5);
  expect(await poLine(po)).toMatchObject({ receivedQty: 95, shortClosedQty: 5, pendingQty: 0 });
  await step('part beyond the order');
});

test('tolerance 10%: an excess-only return decided by staff (replacement) closes, nothing waits on the PO', async () => {
  await fx.setting('over_receipt_tolerance_percent', 10);
  const { po } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 105, 5, 'FREX3');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const after = await prOf(pr);
  expect({ status: after.returnStatus, type: after.returnType, dn: after.debitNote || null }).toEqual({ status: 'closed', type: 'excess', dn: null });
  // Its goods still go back (dispatch allowed on the closed return once)
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-EX3' });
  expect((await prOf(pr)).dispatchDate).toBeTruthy();
  await step('excess return decided');
});

// ------------------------------------------------------------------ kept: the same rules as a keep on review

test('cancel as kept on a PO that is already received (tolerance) works like a keep on review; on hold it is refused', async () => {
  await fx.setting('over_receipt_tolerance_percent', 10);
  const { po, itemName } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 105, 5, 'FRK1');
  expect((await poOf(po)).poStatus).toBe('received');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
  expect(await totals(itemName)).toMatchObject({ usable: 105, quarantine: 0 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 105 });
  await step('kept on a received PO');

  const two = await sentPo({ quantity: 100 });
  const { pr: pr2 } = await receive(two.po, 50, 10, 'FRK2');
  await A.ok.post(`/inventory/purchase-order/${two.po._id}/hold`, { reason: 'client payment pending' });
  refusedWith(await B.post(`/inventory/purchase-return/${pr2._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' }), /on hold/);
  expect(await totals(two.itemName)).toMatchObject({ usable: 40, quarantine: 10 });
  expect((await prOf(pr2)).returnStatus).toBe('draft');
});

// ------------------------------------------------------------------ debit note draft cancel: one transaction

test('a draft debit note cancelled: note and return link change together; a second cancel is refused', async () => {
  const { po } = await sentPo({ quantity: 50 });
  const { pr } = await receive(po, 50, 5, 'FRD1');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  // An old draft debit note (made before notes were submitted at once)
  await DebitNote.updateOne({ _id: idOf(decided.debitNote) }, { $set: { debitNoteStatus: 'draft', docstatus: 0 } });
  const both = await Promise.all([1, 2].map(() => A.post(`/inventory/debit-note/${idOf(decided.debitNote)}/cancel`, { reason: 'raised by mistake' })));
  expect(both.filter((r) => r.status === 200)).toHaveLength(1);
  expect(both.filter((r) => r.status >= 400 && r.status < 500)).toHaveLength(1);
  expect((await DebitNote.findById(idOf(decided.debitNote)).lean()).debitNoteStatus).toBe('cancelled');
  expect((await PurchaseReturn.findById(pr._id).lean()).debitNote).toBeUndefined();
  expect(await PurchaseOrder.countDocuments({ _id: po._id })).toBe(1);
});

// ------------------------------------------------------------------ data repair report (read-only)

test('check-quarantine-units: fixed flows report nothing; a dispatch posted the old way (2 Sheets for 2 Ream) is listed', async () => {
  const { checkQuarantineUnits } = require('../../scripts/check-quarantine-units');
  const mongoose = require('mongoose');
  const clean = await checkQuarantineUnits(mongoose.connection.db);
  expect(clean.checked).toBeGreaterThan(0);
  // Only the lot the shortfall test took 600 Sheets from (correctly listed: the return holds more than is there)
  expect(clean.findings.flatMap((f) => f.problems)).toEqual([expect.stringMatching(/FR short .*return holds 1000 Sheets but only 400 Sheets are in quarantine/)]);

  // The old bug, reproduced by hand: 2 (Sheets) leave quarantine for a return of 2 Ream, the return says dispatched
  const { pr, itemName } = await reamDelivery('legacy');
  const q = await quarantineBin();
  const row = await InventoryStock.findOne({ itemName, location: q._id }).lean();
  await require('../../modules/inventory/services/stockLedger.service').postStockMovement({ stockId: row._id, qty: -2, transactionType: 'return', userId: fx.userId(), referenceType: 'GRN', idempotencyKey: `PurchaseReturn:${pr._id}:dispatch:line-0` });
  await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { returnStatus: 'sent_to_vendor', dispatchDate: new Date() } });
  const before = await InventoryTransaction.countDocuments({});
  const { findings } = await checkQuarantineUnits(mongoose.connection.db);
  expect(await InventoryTransaction.countDocuments({})).toBe(before);
  const mine = findings.filter((f) => f.returnNumber === pr.returnNumber);
  expect(findings).toHaveLength(2);
  expect(mine).toHaveLength(1);
  expect(mine[0].problems.join('\n')).toMatch(/moved -2 Sheets, expected -1000 Sheets \(2 Ream\)/);
  expect(mine[0].problems.join('\n')).toMatch(/998 Sheets are still in quarantine/);
});
