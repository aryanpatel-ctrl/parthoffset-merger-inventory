/**
 * Inbound flow under real-factory back-and-forth (check 2026-10-24): QC changed its mind, a posted GRN cancelled and
 * amended, partial receipts with one cancelled, replacement that is itself partly rejected, material review (keep /
 * scrap / return / retest), a return kept after all, unit conversion (Ream bought, Sheets stocked), a debit note while
 * the replacement is still in QC, and the same GRN posted twice at once.
 *
 * After every step: the shared invariants (stock = ledger, PO received = posted GRNs + kept goods, MR poQty) and a
 * ledger guard (rows only added; a posted row is never changed, only marked cancelled when a reversal row points at it).
 * Tests named "fixed: ..." expose a product bug and are left failing on purpose.
 */
const request = require('supertest');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { InventoryStock, InventoryLocation, InventoryTransaction, PurchaseReturn, GRN, MaterialRequisition, DebitNote } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);

let A; let B; let Q; let supplier; let bin;
let seq = 0;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  // Quality inspector: may do QC but not post to stock, so QC can be done, reset and re-done before posting
  Q = api(await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_create', 'grn_update'] }));
  supplier = await Supplier.create({ supplierName: 'Back and Forth Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

// ------------------------------------------------------------------ ledger guard

/** Fields of a ledger row that never change once posted (only isCancelled / cancelledAt / cancelReason may) */
const FROZEN = ['transactionId', 'inventoryStock', 'quantity', 'rate', 'value', 'balanceBefore', 'balanceAfter', 'referenceType', 'referenceId', 'idempotencyKey', 'movementType', 'transactionType', 'reversalOf'];
let snapshot = new Map();
const frozenOf = (row) => JSON.stringify(FROZEN.map((f) => (row[f] === undefined || row[f] === null ? null : String(row[f]))));

const checkLedger = async (label) => {
  const rows = await InventoryTransaction.find({}).lean();
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  const reversed = new Set(rows.filter((r) => r.reversalOf).map((r) => String(r.reversalOf)));
  const problems = [];
  snapshot.forEach((old, id) => {
    const now = byId.get(id);
    if (!now) { problems.push(`${old.transactionId} deleted`); return; }
    if (frozenOf(now) !== old.frozen) problems.push(`${old.transactionId} edited`);
    if (now.isCancelled && !old.isCancelled && !now.reversalOf && !reversed.has(id)) problems.push(`${old.transactionId} cancelled without a reversal row`);
    if (!now.isCancelled && old.isCancelled) problems.push(`${old.transactionId} un-cancelled`);
  });
  // Every reversal row points at a row that is cancelled, and each row is reversed at most once
  const counts = {};
  rows.filter((r) => r.reversalOf).forEach((r) => { counts[String(r.reversalOf)] = (counts[String(r.reversalOf)] || 0) + 1; });
  Object.entries(counts).forEach(([id, n]) => {
    if (n > 1) problems.push(`${byId.get(id)?.transactionId || id} reversed ${n} times`);
    if (byId.get(id) && !byId.get(id).isCancelled) problems.push(`${byId.get(id).transactionId} reversed but not marked cancelled`);
  });
  expect({ step: label, ledger: problems }).toEqual({ step: label, ledger: [] });
  snapshot = new Map(rows.map((r) => [String(r._id), { transactionId: r.transactionId, frozen: frozenOf(r), isCancelled: !!r.isCancelled }]));
  return rows.length;
};

/** Invariants + ledger guard after a step; returns the number of ledger rows */
const step = async (label) => {
  await expectConsistent(label);
  return checkLedger(label);
};

// ------------------------------------------------------------------ builders

const quarantineBin = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
const rowAt = async (itemName, location, batch) => InventoryStock.findOne({ itemName, location, ...(batch ? { batchNumber: batch } : {}) }).lean();
const usable = async (itemName, batch) => r2((await rowAt(itemName, bin._id, batch))?.quantity);
/** In quarantine under `batch`: a receipt's rejected goods are in their own row "QC-<GRN no>" (qcOf), never the supplier lot */
const inQuarantine = async (itemName, batch) => {
  const q = await quarantineBin();
  return q ? r2((await rowAt(itemName, q._id, batch))?.quantity) : 0;
};
const qcOf = (grn) => `QC-${grn.grnNumber}`;
/** All stock of an item: { usable, quarantine, value } over every batch */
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
const ledgerOfGrn = (grnId) => InventoryTransaction.find({ referenceType: 'GRN', referenceId: grnId }).sort({ createdAt: 1 }).lean();
const poOf = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const poLine = async (po) => (await poOf(po)).items[0];
const prOf = (pr) => A.ok.get(`/inventory/purchase-return/${idOf(pr)}`);
const grnOf = (grn) => A.ok.get(`/inventory/grn/${idOf(grn)}`);
const line = (pr, part) => [{ lineId: idOf(pr.items[0]._id), ...part }];
const returnsOfPo = (po) => PurchaseReturn.find({ purchaseOrder: idOf(po), status: { $ne: 2 } }).sort({ createdAt: 1 }).lean();

/** Approved advance MR → PO for it, sent to the supplier */
const sentPo = async ({ quantity = 100, rate = 10, freight = 0, itemName } = {}) => {
  seq += 1;
  const name = itemName || `BF board ${seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: freight,
    items: [{ itemType: 'other', itemName: name, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await poOf(po);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return { mr, po, itemName: name };
};

/** A GRN (draft) on the PO line for qty, then sent to QC */
const grnInQc = async (po, qty, batch) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  return grn;
};
const qcBody = (accepted, rejected) => ({ items: [{ itemIndex: 0, acceptedQty: accepted, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });

/** GRN received, QC by A (who may post: QC posts in the same action); returns the posted GRN and its return */
const receive = async (po, qty, rejected, batch) => {
  const grn = await grnInQc(po, qty, batch);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(qty - rejected, rejected));
  const posted = await grnOf(grn);
  expect(posted.grnStatus).toBe('posted');
  const pr = posted.purchaseReturn ? await prOf(posted.purchaseReturn) : null;
  return { grn: posted, pr };
};

const refusedWith = (res, pattern) => {
  expect({ status: res.status, message: res.body?.message }).toEqual({ status: expect.any(Number), message: expect.stringMatching(pattern) });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
};

// ------------------------------------------------------------------ 1. QC flip-flop

test('1. QC flip-flop: reject 30 → reset → accept all → reset → reject 10 → post: stock reflects only the last QC', async () => {
  const { po, itemName } = await sentPo({ quantity: 100 });
  const batch = 'FLIP1';
  const grn = await grnInQc(po, 100, batch);
  const base = await step('1 GRN in QC');

  const qc1 = await Q.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(70, 30));
  expect(qc1.status).toBe(200);
  expect(qc1.body.data.posted).toBe(false); // the inspector may not post
  expect(await grnOf(grn)).toMatchObject({ grnStatus: 'qc_passed', postedToInventory: false });
  expect(await totals(itemName)).toEqual({ usable: 0, quarantine: 0, value: 0 });
  expect(await step('1 QC reject 30 (not posted)')).toBe(base);

  await Q.ok.post(`/inventory/grn/${grn._id}/reset-qc`);
  let g = await grnOf(grn);
  expect({ status: g.grnStatus, accepted: g.items[0].acceptedQty, rejected: g.items[0].rejectedQty, qc: g.items[0].qcStatus }).toEqual({ status: 'pending_qc', accepted: 100, rejected: 0, qc: 'pending' });
  expect(await step('1 reset')).toBe(base);

  await Q.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(100, 0));
  expect((await grnOf(grn)).items[0]).toMatchObject({ acceptedQty: 100, rejectedQty: 0, qcStatus: 'passed' });
  await Q.ok.post(`/inventory/grn/${grn._id}/reset-qc`);
  await Q.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(90, 10));
  expect(await step('1 accept all, reset, reject 10')).toBe(base);
  expect(await totals(itemName)).toEqual({ usable: 0, quarantine: 0, value: 0 });
  expect(await PurchaseReturn.countDocuments({ grn: grn._id })).toBe(0);

  // Posting by the store (grn_post)
  await A.ok.post(`/inventory/grn/${grn._id}/post`);
  g = await grnOf(grn);
  expect(g).toMatchObject({ grnStatus: 'posted', postedToInventory: true });
  expect(g.items[0]).toMatchObject({ acceptedQty: 90, rejectedQty: 10, batchNumber: batch, quarantineBatch: qcOf(g) });
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(g)) }).toEqual({ usable: 90, quarantine: 10 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 90, pendingQty: 10 });
  const returns = await PurchaseReturn.find({ grn: grn._id }).lean();
  expect(returns).toHaveLength(1);
  expect({ status: returns[0].returnStatus, rejected: returns[0].items[0].rejectedQty, returnQty: returns[0].items[0].returnQty }).toEqual({ status: 'draft', rejected: 10, returnQty: 10 });
  // Ledger: one receipt (90) + one to quarantine (10), nothing from the earlier QCs
  const rows = await ledgerOfGrn(grn._id);
  expect(rows.map((r) => [r.movementType, r.quantity]).sort()).toEqual([['receipt', 90], ['to_quarantine', 10]]);
  expect(await step('1 posted')).toBe(base + 2);

  // Once posted, QC cannot be reset
  refusedWith(await Q.post(`/inventory/grn/${grn._id}/reset-qc`), /already posted/);
  expect(await step('1 reset after post refused')).toBe(base + 2);
});

// ------------------------------------------------------------------ 2. cancel posted GRN, amend, re-post

test('2. post (reject 30) → cancel the posted GRN → amend → re-post with 90 / 10: stock, quarantine, PO, returns right', async () => {
  const { po, mr, itemName } = await sentPo({ quantity: 100 });
  const batch = 'AMD1';
  const { grn, pr: pr1 } = await receive(po, 100, 30, batch);
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(grn)) }).toEqual({ usable: 70, quarantine: 30 });
  expect(pr1).toMatchObject({ returnStatus: 'draft' });
  const base = await step('2 posted 70 / 30');

  const cancelled = await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong challan, re-checking the lot' });
  expect(cancelled.status).toBe(200);
  expect(await grnOf(grn)).toMatchObject({ grnStatus: 'cancelled', postedToInventory: false });
  expect(await totals(itemName)).toMatchObject({ usable: 0, quarantine: 0 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 0, pendingQty: 100 });
  expect((await poOf(po)).poStatus).toBe('sent_to_vendor');
  expect(await prOf(pr1)).toMatchObject({ returnStatus: 'cancelled' });
  const rows = await ledgerOfGrn(grn._id);
  expect({ originals: rows.filter((r) => !r.reversalOf).every((r) => r.isCancelled), reversals: rows.filter((r) => r.reversalOf).length }).toEqual({ originals: true, reversals: 2 });
  expect(await step('2 cancelled')).toBe(base + 2);

  // A cancelled GRN is not posted / reset / cancelled again
  refusedWith(await A.post(`/inventory/grn/${grn._id}/post`), /quality check|already/);
  refusedWith(await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'second cancel attempt' }), /cannot cancel|cancelled/i);

  const amended = await A.ok.post(`/inventory/grn/${grn._id}/amend`);
  expect(amended).toMatchObject({ grnStatus: 'draft', grnNumber: `${grn.grnNumber}-1` });
  expect(amended.items[0]).toMatchObject({ receivedQty: 100, batchNumber: batch });
  await A.ok.post(`/inventory/grn/${amended._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${amended._id}/complete-qc`, qcBody(90, 10));
  const reposted = await grnOf(amended);
  expect(reposted.grnStatus).toBe('posted');
  // The amendment's rejected goods are in its own row (QC-<number>-1); the cancelled receipt's row is empty
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(reposted)), old: await inQuarantine(itemName, qcOf(grn)) }).toEqual({ usable: 90, quarantine: 10, old: 0 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 90, pendingQty: 10 });
  const all = await returnsOfPo(po);
  expect(all.map((r) => [r.returnStatus, r.items[0].rejectedQty, r.items[0].returnQty])).toEqual([['cancelled', 30, 30], ['draft', 10, 10]]);
  expect(idOf(all[1].grn)).toBe(idOf(amended));
  expect((await MaterialRequisition.findById(mr._id).lean()).items[0].poQty).toBe(100);
  expect(await step('2 amended and re-posted')).toBe(base + 2 + 2);
});

// ------------------------------------------------------------------ 3. partial receipts

test('3. PO 100: GRN 40 → GRN 70 refused → GRN 60 → received; cancel the first GRN → partially received, pending 40', async () => {
  const { po, itemName } = await sentPo({ quantity: 100 });
  const { grn: g40 } = await receive(po, 40, 0, 'PART1');
  expect(await poLine(po)).toMatchObject({ receivedQty: 40, pendingQty: 60 });
  expect((await poOf(po)).poStatus).toBe('partially_received');
  const base = await step('3 GRN 40');

  const grnCount = await GRN.countDocuments({ purchaseOrder: po._id });
  const over = await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 70, storageLocation: idOf(bin), batchNumber: 'PART2' }] });
  refusedWith(over, /only 60 Kg can still be received/);
  expect(await GRN.countDocuments({ purchaseOrder: po._id })).toBe(grnCount);
  expect(await step('3 GRN 70 refused')).toBe(base);

  await receive(po, 60, 0, 'PART2');
  const full = await poOf(po);
  expect({ status: full.poStatus, received: full.items[0].receivedQty, pending: full.items[0].pendingQty }).toEqual({ status: 'received', received: 100, pending: 0 });
  expect((await totals(itemName)).usable).toBe(100);
  expect(await step('3 GRN 60')).toBe(base + 1);

  await A.ok.post(`/inventory/grn/${g40._id}/cancel`, { reason: 'first delivery counted twice' });
  const back = await poOf(po);
  expect({ status: back.poStatus, received: back.items[0].receivedQty, pending: back.items[0].pendingQty }).toEqual({ status: 'partially_received', received: 60, pending: 40 });
  expect({ lot1: await usable(itemName, 'PART1'), lot2: await usable(itemName, 'PART2') }).toEqual({ lot1: 0, lot2: 60 });
  expect(await step('3 first GRN cancelled')).toBe(base + 2);

  // The 40 can be received again; 41 cannot
  refusedWith(await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 41, storageLocation: idOf(bin) }] }), /only 40 Kg can still be received/);
  await receive(po, 40, 0, 'PART3');
  expect(await poLine(po)).toMatchObject({ receivedQty: 100, pendingQty: 0 });
  await step('3 received again');
});

// ------------------------------------------------------------------ 4. replacement partly rejected, then debit note

test('4. reject 30 → return → replacement → replacement GRN 30 with 10 rejected → second return → debit note', async () => {
  const { po, mr, itemName } = await sentPo({ quantity: 100 });
  const { grn: g1, pr: r1 } = await receive(po, 100, 30, 'REP1');
  await A.ok.post(`/inventory/purchase-return/${r1._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${r1._id}/goods-returned`, { dispatchChallanNo: 'DC-1' });
  expect(await inQuarantine(itemName, qcOf(g1))).toBe(0);
  await B.ok.post(`/inventory/purchase-return/${r1._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  expect(await prOf(r1)).toMatchObject({ returnStatus: 'replacement_pending' });
  expect(await poLine(po)).toMatchObject({ receivedQty: 70, pendingQty: 30, shortClosedQty: 0 });
  await step('4 replacement chosen');

  // Replacement arrives: 30, of which 10 rejected again
  const { grn: g2, pr: ret2 } = await receive(po, 30, 10, 'REP2');
  expect(ret2.items[0]).toMatchObject({ rejectedQty: 10, returnQty: 10 });
  const r1After = await prOf(r1);
  expect({ status: r1After.returnStatus, replaced: r1After.items[0].replacedQty }).toEqual({ status: 'replacement_pending', replaced: 20 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 90, pendingQty: 10 });
  expect({ usable: (await totals(itemName)).usable, quarantine: await inQuarantine(itemName, qcOf(g2)) }).toEqual({ usable: 90, quarantine: 10 });
  await step('4 replacement partly rejected');

  await A.ok.post(`/inventory/purchase-return/${ret2._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${ret2._id}/goods-returned`, { dispatchChallanNo: 'DC-2' });
  const decided = await B.ok.post(`/inventory/purchase-return/${ret2._id}/decision`, { type: 'debit_note' });
  const r2After = await prOf(ret2);
  expect(r2After.returnStatus).toBe('debit_note_raised');
  expect(r2After.items[0]).toMatchObject({ shortClosedQty: 10 });
  const dn = await DebitNote.findById(idOf(decided.debitNote || r2After.debitNote)).lean();
  expect({ qty: dn.items[0].quantity, amount: r2(dn.subtotal) }).toEqual({ qty: 10, amount: 100 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 90, shortClosedQty: 10, pendingQty: 0 });
  expect(['received', 'closed']).toContain((await poOf(po)).poStatus);
  const urgent = await MaterialRequisition.findById(idOf(decided.urgentRequisition || r2After.urgentRequisition)).lean();
  expect({ qty: urgent.items[0].quantity, unit: urgent.items[0].unit, reorder: urgent.isReorder, parent: idOf(urgent.parentRequisition) }).toEqual({ qty: 10, unit: 'Kg', reorder: true, parent: idOf(mr._id) });
  expect(await totals(itemName)).toMatchObject({ usable: 90, quarantine: 0 });
  await step('4 debit note on the second return');

  // The first return owes nothing any more: no second debit note for the same 10
  const dnCount = await DebitNote.countDocuments({ purchaseOrder: po._id });
  refusedWith(await B.post(`/inventory/purchase-return/${r1._id}/switch-to-debit-note`, { reason: 'replacement incomplete' }), /already replaced/);
  expect(await DebitNote.countDocuments({ purchaseOrder: po._id })).toBe(dnCount);
  await step('4 no double debit');
});

test('fixed: 4b. after the second return is debited, the first return still says "replacement pending" (nothing is owed on it)', async () => {
  const { po } = await sentPo({ quantity: 100 });
  const { pr: r1 } = await receive(po, 100, 30, 'REPB1');
  await A.ok.post(`/inventory/purchase-return/${r1._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${r1._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const { pr: ret2 } = await receive(po, 30, 10, 'REPB2');
  await A.ok.post(`/inventory/purchase-return/${ret2._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${ret2._id}/decision`, { type: 'debit_note' });
  await step('4b debit note on the second return');
  const line0 = await poLine(po);
  const first = await prOf(r1);
  // PO line complete (90 received + 10 closed short = 100 ordered); the first return got all it can ever get
  expect({ po: [line0.receivedQty, line0.shortClosedQty, line0.pendingQty], r1: first.returnStatus, r1Replaced: first.items[0].replacedQty })
    .toEqual({ po: [90, 10, 0], r1: 'replacement_received', r1Replaced: 30 });
});

// ------------------------------------------------------------------ 5. material review

test('5a. review: keep 10, scrap 5, return 15 → sent and dispatched: quarantine empty, PO right', async () => {
  const { po, itemName } = await sentPo({ quantity: 100 });
  const batch = 'MRV1';
  const { grn, pr } = await receive(po, 100, 30, batch);
  const valueBefore = (await totals(itemName)).value;
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Ten usable as is, five torn', lines: line(pr, { keep: 10, scrap: 5 }) });
  const ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ rejectedQty: 30, keptQty: 10, scrappedQty: 5, returnQty: 15 });
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(grn)) }).toEqual({ usable: 80, quarantine: 15 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 80, shortClosedQty: 5, pendingQty: 15 });
  // Only the scrapped 5 left the books (at their quarantine rate)
  expect(r2((await totals(itemName)).value)).toBe(r2(valueBefore - 5 * 10));
  await step('5a reviewed');

  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-5A' });
  expect(await inQuarantine(itemName, qcOf(grn))).toBe(0);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  expect(await poLine(po)).toMatchObject({ receivedQty: 80, shortClosedQty: 20, pendingQty: 0 });
  expect(await totals(itemName)).toMatchObject({ usable: 80, quarantine: 0 });
  await step('5a returned and debited');
});

test('5b. review: retest 10 (6 pass, 4 fail) + keep 5; the rest returned; review after the decision refused', async () => {
  const { po, itemName } = await sentPo({ quantity: 100 });
  const batch = 'MRV2';
  const { grn, pr } = await receive(po, 100, 20, batch);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Thickness to be re-measured', lines: line(pr, { retest: 10, keep: 5 }) });
  let ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ retestQty: 10, keptQty: 5, returnQty: 5 });
  expect((await grnOf(grn)).retestPending).toBe(true);
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(grn)) }).toEqual({ usable: 85, quarantine: 15 });
  await step('5b retest open');

  // While the retest is open: no send, no decision, no GRN cancel
  refusedWith(await A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' }), /re-tested/);
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }), /re-tested/);
  refusedWith(await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery note' }), /already reviewed/);
  await step('5b refusals during retest');

  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'Six within tolerance', lines: line(ret, { passed: 6, failed: 4 }) });
  ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ retestQty: 0, keptQty: 11, returnQty: 9 });
  expect({ usable: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qcOf(grn)) }).toEqual({ usable: 91, quarantine: 9 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 91, pendingQty: 9 });
  expect((await grnOf(grn)).retestPending).toBe(false);
  await step('5b retest recorded');

  // A second retest result is refused (nothing waiting)
  refusedWith(await A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(ret, { passed: 1, failed: 0 }) }), /waiting for a retest/);

  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-5B' });
  expect(await inQuarantine(itemName, qcOf(grn))).toBe(0);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(4) });
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'late change of mind', lines: line(ret, { keep: 1 }) }), /reviewed before the supplier decides|sent back/);
  await receive(po, 9, 0, 'MRV2-R');
  expect(await prOf(pr)).toMatchObject({ returnStatus: 'replacement_received' });
  expect(await poLine(po)).toMatchObject({ receivedQty: 100, pendingQty: 0 });
  await step('5b replaced');
});

// ------------------------------------------------------------------ 6. return kept after all

test('6. kept after all: cancel after sending refused; supplier dispute accepted → kept at the quarantine value; cancel-as-kept before sending', async () => {
  // a) sent: a plain cancel as kept is refused, nothing changes
  const one = await sentPo({ quantity: 40, rate: 10, freight: 80 });
  const { grn: keep1, pr } = await receive(one.po, 40, 10, 'KEEP1');
  const qRate = (await rowAt(one.itemName, (await quarantineBin())._id, qcOf(keep1))).rate;
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const before = await totals(one.itemName);
  refusedWith(await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' }), /already sent to the supplier/);
  expect(await totals(one.itemName)).toEqual(before);
  expect(await prOf(pr)).toMatchObject({ returnStatus: 'sent_to_vendor' });
  await step('6a cancel after send refused');

  // b) the supplier disputes the rejection on its page; the buyer accepts: goods kept at their quarantine value
  const { url } = await A.ok.get(`/inventory/purchase-return/${pr._id}/supplier-link`);
  const token = String(url).split('/').filter(Boolean).pop();
  const disputed = await request(server).post(`/vendor-return/api/${token}/decision`).send({ type: 'dispute', disputeReason: 'The sheets are within the agreed tolerance', contactName: 'Mill rep' });
  expect(disputed.status).toBe(200);
  expect(await prOf(pr)).toMatchObject({ returnStatus: 'disputed' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept: true, reason: 'Re-checked, the mill is right' });
  const kept = await totals(one.itemName);
  expect(kept).toEqual({ usable: 40, quarantine: 0, value: before.value });
  expect(r2((await rowAt(one.itemName, bin._id, 'KEEP1')).rate)).toBe(r2(qRate));
  expect(await poLine(one.po)).toMatchObject({ receivedQty: 40, pendingQty: 0 });
  expect(await prOf(pr)).toMatchObject({ returnStatus: 'cancelled' });
  await step('6b dispute accepted: kept');

  // c) a draft return cancelled as kept: same result
  const two = await sentPo({ quantity: 40, rate: 10, freight: 80 });
  const { pr: pr2 } = await receive(two.po, 40, 10, 'KEEP2');
  const before2 = await totals(two.itemName);
  await B.ok.post(`/inventory/purchase-return/${pr2._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
  expect(await totals(two.itemName)).toEqual({ usable: 40, quarantine: 0, value: before2.value });
  expect(await poLine(two.po)).toMatchObject({ receivedQty: 40, pendingQty: 0 });
  await step('6c cancelled as kept');

  // d) dispatched goods can no longer be kept (dispute refused on the supplier page)
  const three = await sentPo({ quantity: 40, rate: 10 });
  const { pr: pr3 } = await receive(three.po, 40, 10, 'KEEP3');
  await A.ok.post(`/inventory/purchase-return/${pr3._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr3._id}/goods-returned`, { dispatchChallanNo: 'DC-6D' });
  const { url: url3 } = await A.ok.get(`/inventory/purchase-return/${pr3._id}/supplier-link`);
  const late = await request(server).post(`/vendor-return/api/${String(url3).split('/').filter(Boolean).pop()}/decision`).send({ type: 'dispute', disputeReason: 'The sheets are within the agreed tolerance' });
  expect(late.status).toBeGreaterThanOrEqual(400);
  expect(late.status).toBeLessThan(500);
  expect(await totals(three.itemName)).toMatchObject({ usable: 30, quarantine: 0 });
  await step('6d dispute after dispatch refused');
});

// ------------------------------------------------------------------ 7. unit conversion: bought in Ream, stocked in Sheets

/** PO for 10 Ream of a paper stocked in Sheets (1 Ream = 500 Sheets), 2000 per Ream; GRN 10 Ream, 2 rejected */
const reamDelivery = async (tag) => {
  seq += 1;
  const paper = await Paper.create({ quality: `Art ${tag} ${seq}`, gsm: 300, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  const itemName = `Art ${tag} ${seq} - 300 GSM`;
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), expectedDeliveryDate: day(5),
    items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName, quantity: 10, unit: 'Ream', rate: 2000 }],
  });
  expect(po.items[0]).toMatchObject({ unit: 'Ream', conversionFactor: 500 });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const batch = `RM${seq}`;
  const { grn, pr } = await receive(po, 10, 2, batch);
  const t = await totals(itemName);
  // 8 Ream = 4000 Sheets usable, 2 Ream = 1000 Sheets in quarantine, 4 per Sheet
  expect(t).toEqual({ usable: 4000, quarantine: 1000, value: 20000 });
  expect((await rowAt(itemName, bin._id, batch)).unit).toBe('Sheets');
  expect(pr.items[0]).toMatchObject({ unit: 'Ream', returnQty: 2 });
  await step(`7 ${tag} received`);
  return { po, grn, pr, itemName, batch };
};

/** Quantity / rate / value of the usable row of a lot and the quarantine row of its receipt (QC-<GRN no>) */
const lotRows = async (itemName, batch, grn) => {
  const u = await rowAt(itemName, bin._id, batch);
  const q = await rowAt(itemName, (await quarantineBin())._id, qcOf(grn));
  const f = (r) => ({ quantity: r2(r?.quantity), rate: r2(r?.rate), value: r2(r?.value) });
  return { usable: f(u), quarantine: f(q) };
};

test('fixed: 7a. Ream / Sheets: return dispatched → quarantine must be 0 (1000 Sheets leave)', async () => {
  const { pr, itemName } = await reamDelivery('7a');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-7A' });
  await step('7a dispatched');
  expect(await totals(itemName)).toEqual({ usable: 4000, quarantine: 0, value: 16000 });
});

test('fixed: 7b. Ream / Sheets: rejected 2 Ream kept on review → usable 5000, quarantine 0, value unchanged', async () => {
  const { pr, po, itemName, batch, grn } = await reamDelivery('7b');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Usable for the inner pages', lines: line(pr, { keep: 2 }) });
  await step('7b kept on review');
  expect(await poLine(po)).toMatchObject({ receivedQty: 10, pendingQty: 0 });
  // Per lot: 5000 Sheets usable at 4 = 20000; nothing left in quarantine
  expect(await lotRows(itemName, batch, grn)).toEqual({ usable: { quantity: 5000, rate: 4, value: 20000 }, quarantine: { quantity: 0, rate: 4, value: 0 } });
});

test('fixed: 7c. Ream / Sheets: return cancelled as kept → usable 5000, quarantine 0, value unchanged', async () => {
  const { pr, itemName, batch, grn } = await reamDelivery('7c');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
  await step('7c cancelled as kept');
  expect(await lotRows(itemName, batch, grn)).toEqual({ usable: { quantity: 5000, rate: 4, value: 20000 }, quarantine: { quantity: 0, rate: 4, value: 0 } });
});

test('fixed: 7d. Ream / Sheets: 1 Ream scrapped on review → 500 Sheets leave quarantine (value 2000 written off)', async () => {
  const { pr, itemName } = await reamDelivery('7d');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'One ream soaked, thrown away', lines: line(pr, { scrap: 1 }) });
  await step('7d scrapped on review');
  expect(await totals(itemName)).toEqual({ usable: 4000, quarantine: 500, value: 18000 });
});

// ------------------------------------------------------------------ 8. debit note while the replacement is in QC

test('fixed: 8. switch to debit note while the replacement GRN is still in QC, then post that GRN: never debited AND received', async () => {
  const { po, itemName } = await sentPo({ quantity: 100 });
  const { pr } = await receive(po, 100, 30, 'DNQ1');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-8' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  // The replacement arrives and is waiting for QC
  const repl = await grnInQc(po, 30, 'DNQ2');
  await step('8 replacement in QC');

  // Meanwhile the buyer (not knowing) switches the late replacement to a debit note
  const sw = await B.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'replacement is late' });
  expect(sw.status).toBeLessThan(500);
  const afterSwitch = await poLine(po);
  await step('8 after the switch');

  // QC passes the replacement; the store posts it
  const qc = await A.post(`/inventory/grn/${repl._id}/complete-qc`, qcBody(30, 0));
  expect(qc.status).toBeLessThan(500);
  const g = await grnOf(repl);
  if (g.grnStatus !== 'posted') {
    const post = await A.post(`/inventory/grn/${repl._id}/post`);
    expect(post.status).toBeLessThan(500);
  }
  await step('8 after posting the replacement');
  const final = await poLine(po);
  const dnCount = await DebitNote.countDocuments({ purchaseOrder: po._id, debitNoteStatus: { $ne: 'cancelled' } });
  const posted = (await grnOf(repl)).grnStatus === 'posted';
  // Observed figures (reported): the switch, the PO line after it, the GRN's fate
  // The only way out for a delivery the PO no longer takes: cancel the GRN (goods sent back at the gate)
  const way = posted ? null : await A.post(`/inventory/grn/${repl._id}/cancel`, { reason: 'PO closed by the debit note' });
  const observed = { wayOutCancel: way && way.status, switch: sw.status, afterSwitch: { received: afterSwitch.receivedQty, shortClosed: afterSwitch.shortClosedQty }, qcPosted: qc.body?.data?.posted, postError: qc.body?.data?.postError, grn: (await grnOf(repl)).grnStatus, final: { received: final.receivedQty, shortClosed: final.shortClosedQty, pending: final.pendingQty }, debitNotes: dnCount, usable: (await totals(itemName)).usable };
  // The 30 must not be both debited (closed short, money back) and received into stock; and the delivery at the gate
  // is not left in limbo: either the debit note is refused while the replacement is in QC, or the replacement posts
  // and the debit note does not stand for the same goods.
  expect({ observed, debitedAndReceived: dnCount > 0 && posted && final.receivedQty + final.shortClosedQty > 100, stuck: !posted && dnCount > 0 })
    .toEqual({ observed, debitedAndReceived: false, stuck: false });
});

// ------------------------------------------------------------------ 9. the same GRN posted twice at once

test('9. two posts of the same GRN at once (and two QC completions at once): posted once, ledger not doubled', async () => {
  const { po, itemName } = await sentPo({ quantity: 50 });
  const grn = await grnInQc(po, 50, 'RACE1');
  await Q.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(40, 10));
  const base = await step('9 QC done');
  const posts = await Promise.all([A.post(`/inventory/grn/${grn._id}/post`), B.post(`/inventory/grn/${grn._id}/post`)]);
  expect(posts.map((r) => r.status < 400).filter(Boolean)).toHaveLength(1);
  posts.forEach((r) => expect(r.status).toBeLessThan(500));
  expect((await ledgerOfGrn(grn._id)).map((r) => [r.movementType, r.quantity]).sort()).toEqual([['receipt', 40], ['to_quarantine', 10]]);
  expect(await PurchaseReturn.countDocuments({ grn: grn._id })).toBe(1);
  expect(await totals(itemName)).toMatchObject({ usable: 40, quarantine: 10 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 40, pendingQty: 10 });
  expect(await step('9 posted once')).toBe(base + 2);

  // Two QC completions (each posts) at the same moment
  const two = await sentPo({ quantity: 20 });
  const g2 = await grnInQc(two.po, 20, 'RACE2');
  const qcs = await Promise.all([A.post(`/inventory/grn/${g2._id}/complete-qc`, qcBody(15, 5)), B.post(`/inventory/grn/${g2._id}/complete-qc`, qcBody(20, 0))]);
  qcs.forEach((r) => expect(r.status).toBeLessThan(500));
  expect(qcs.filter((r) => r.status < 400)).toHaveLength(1);
  const won = await grnOf(g2);
  expect(won.grnStatus).toBe('posted');
  const t = await totals(two.itemName);
  expect({ usable: t.usable, quarantine: t.quarantine }).toEqual({ usable: won.items[0].acceptedQty, quarantine: won.items[0].rejectedQty });
  expect(await PurchaseReturn.countDocuments({ grn: g2._id })).toBe(won.items[0].rejectedQty > 0 ? 1 : 0);
  await step('9 QC raced');
});
