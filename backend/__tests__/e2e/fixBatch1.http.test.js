/**
 * Fix batch 1 (docs/sidebar-pages-vs-erpnext-2026-10-19.md B1-B4), through the HTTP API, invariants after every
 * state change:
 *   B1 a partly received PO under revision keeps receiving (draft and approved revision), the revision floor counts
 *      open GRNs, discarding a revision keeps the receipts made during it
 *   B2 a debit-note return closes only when the money is settled AND the goods were dispatched (either order)
 *   B3 once the goods are dispatched a dispute is refused, accepting one is refused, cancel "kept" is refused
 *   B4 scrap out of the quarantine bin works for goods no open return holds, and is refused for goods it holds
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { legacyDecline } = require('../helpers/legacyPoAnswer');
const Supplier = require('../../modules/master/models/supplier.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { InventoryStock, InventoryLocation, PurchaseReturn, InventoryTransaction, GRN } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
const tokenOf = (url) => String(url).split('/').pop();
const idOf = (v) => String(v?._id || v);
const ok2xx = (r) => r.status >= 200 && r.status < 300;
let buyer; let approver; let A; let B; let supplier; let bin;

const getPo = (id) => A.ok.get(`/inventory/purchase-order/${id}`);
const rowOf = async (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, ...(batch ? { batchNumber: batch } : {}), status: 1 }).lean();
const qtyAt = async (name, locationId, batch) => (await rowOf(name, locationId, batch))?.quantity || 0;
const quarantineBin = async () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();

/** Direct PO for one line, submitted (auto-approved under the limit) and sent */
const sentPo = async ({ itemName, quantity, rate = 10, unit = 'Kg' }) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity, unit, rate }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return getPo(po._id);
};
const grnDraft = (po, { quantity, batch }) => A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
const qcAndPost = async (grnId, quantity, qc = {}) => {
  await A.ok.post(`/inventory/grn/${grnId}/submit-qc`);
  // QC posts in the same action (grn.service postAfterQc): 200 once the goods are in stock, else the reason it was not
  const done = await A.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity, ...qc }] });
  if (done.status >= 400 || done.body?.data?.posted) return done;
  return { status: 400, body: { ...done.body, message: done.body?.data?.postError } };
};
const receive = async (po, { quantity, batch, qc = {} }) => {
  const created = await grnDraft(po, { quantity, batch });
  expect({ grn: ok2xx(created), message: created.body.message }).toEqual({ grn: true, message: created.body.message });
  const grn = created.body.data;
  const posted = await qcAndPost(grn._id, quantity, qc);
  expect({ post: posted.status, message: posted.body.message }).toEqual({ post: 200, message: posted.body.message });
  return grn;
};
/** The PO line as one object for comparisons */
const lineOf = async (poId) => {
  const po = await getPo(poId);
  const l = po.items[0];
  return { poStatus: po.poStatus, revision: po.revision, quantity: l.quantity, receivedQty: l.receivedQty, pendingQty: l.pendingQty };
};
const reviseLine = async (po, { quantity, rate }) => {
  const fresh = await getPo(po._id);
  const line = fresh.items[0];
  return A.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: line._id, itemType: 'other', itemName: line.itemName, quantity, unit: line.unit, rate }], __v: fresh.__v });
};
const openReturnOf = async (grnId) => listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grnId}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
const getReturn = (id) => A.ok.get(`/inventory/purchase-return/${id}`);
/** A PO whose GRN rejected part of the delivery at QC: the rejected goods sit in quarantine on a draft return */
const rejectedLot = async (name, { quantity = 30, rejected = 6, rate = 20, batch }) => {
  const po = await sentPo({ itemName: name, quantity, rate });
  const grn = await receive(po, { quantity, batch, qc: { acceptedQty: quantity - rejected, rejectedQty: rejected, rejectionReasonCode: 'physical_damage' } });
  const pr = await openReturnOf(grn._id);
  expect(pr).toMatchObject({ returnStatus: 'draft' });
  // qb: the receipt's own quarantine row "QC-<GRN no>" (agreed 2026-10-26); the lot (batch) is the usable row
  return { po, grn, pr, qb: `QC-${grn.grnNumber}` };
};
const transferOut = (purpose, row, quantity, extra = {}) => A.post('/inventory/stock-transfers', {
  purpose, fromLocation: String(row.location), reason: 'test move', items: [{ inventoryStock: String(row._id), quantity }], ...extra,
});
/**
 * A receipt as GRNs posted before 2026-10-29 stored it: rejected goods under the SUPPLIER lot in quarantine (since
 * then each receipt has its own row "QC-<GRN no>"). Real data still has such rows, where machine rejects of the lot
 * join the goods a return holds. Made by renaming the receipt's quarantine row, its ledger rows and the GRN line.
 */
const asOlderReceipt = async (grn, itemName, batch) => {
  const quarantine = await quarantineBin();
  const row = await InventoryStock.findOne({ itemName, location: quarantine._id, batchNumber: `QC-${grn.grnNumber}` }).lean();
  await InventoryStock.updateOne({ _id: row._id }, { $set: { batchNumber: batch } });
  await InventoryTransaction.updateMany({ inventoryStock: row._id }, { $set: { batchNumber: batch } });
  await GRN.updateOne({ _id: grn._id }, { $set: { 'items.0.quarantineBatch': batch } });
};

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer); B = api(approver);
  supplier = await Supplier.create({ supplierName: 'Fix Batch Boards', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

// ---------------------------------------------------------------------------------------------------------------
describe('B1. receiving stays open while a partly received PO is revised', () => {
  test('PO 100, 60 received, revision: 10 received in draft, 10 after approval, cut below the floor refused, sent → partly received 80', async () => {
    const po = await sentPo({ itemName: 'Duplex board B1', quantity: 100, rate: 10 });
    await receive(po, { quantity: 60, batch: 'DB1' });
    expect(await lineOf(po._id)).toMatchObject({ poStatus: 'partially_received', receivedQty: 60 });
    await expectConsistent('60 received');

    const revised = await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier asks 11 per kg for the rest' });
    expect(revised).toMatchObject({ poStatus: 'draft', revision: 1 });
    // The page decides "receiving open" from the version the supplier has (last snapshot)
    expect(revised.revisions[revised.revisions.length - 1].snapshot.poStatus).toBe('partially_received');

    // The failing scenario: a truck arrives while the revision is a draft. It used to be refused ("PO must be sent")
    const pickers = listOf(await A.ok.get('/inventory/purchase-order/dropdown-for-grn')).map((p) => String(p._id));
    expect(pickers).toContain(String(po._id));
    const pending = listOf(await A.ok.get('/inventory/purchase-order/pending-receipt')).map((p) => String(p._id));
    expect(pending).toContain(String(po._id));
    const gate = await A.post('/inventory/gate-entries', { purchaseOrder: po._id, vehicleNumber: 'GJ-01-B1-1', challanNumber: 'CH-B1', items: [{ poItemId: revised.items[0]._id, challanQty: 10 }] });
    expect({ ok: ok2xx(gate), message: gate.body.message }).toEqual({ ok: true, message: gate.body.message });
    await receive(po, { quantity: 10, batch: 'DB2' });
    // The revision keeps its own status; the receipt is on the PO line
    expect(await lineOf(po._id)).toMatchObject({ poStatus: 'draft', revision: 1, quantity: 100, receivedQty: 70, pendingQty: 30 });
    await expectConsistent('10 received during the draft revision');

    // The revision is edited (rate 11) and approved
    const edited = await reviseLine(po, { quantity: 100, rate: 11 });
    expect(edited.status).toBe(200);
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    expect((await getPo(po._id)).poStatus).toBe('approved');

    // A GRN of 10 is entered while the revision is approved: a cut under received + open GRNs is refused
    const open = await grnDraft(po, { quantity: 10, batch: 'DB3' });
    expect(ok2xx(open)).toBe(true);
    const underOpen = await reviseLine(po, { quantity: 75, rate: 11 });
    expect(underOpen.status).toBe(400);
    expect(underOpen.body.message).toMatch(/70 Kg already received and 10 in open goods receipts \(GRN-[\w-]+\); the quantity cannot go below 80/);
    expect((await getPo(po._id)).poStatus).toBe('approved');
    const posted = await qcAndPost(open.body.data._id, 10);
    expect(posted.status).toBe(200);
    expect(await lineOf(po._id)).toMatchObject({ poStatus: 'approved', receivedQty: 80, pendingQty: 20 });
    await expectConsistent('10 received after the revision was approved');

    // Below the 80 received: refused
    const cut = await reviseLine(po, { quantity: 79, rate: 11 });
    expect(cut.status).toBe(400);
    expect(cut.body.message).toMatch(/80 Kg already received; the quantity cannot go below 80/);
    expect((await getPo(po._id)).poStatus).toBe('approved');

    // Sent: partly received with all 80 received, the rest at the new rate
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const sent = await getPo(po._id);
    expect(sent).toMatchObject({ poStatus: 'partially_received', revision: 1 });
    expect(sent.items[0]).toMatchObject({ quantity: 100, rate: 11, receivedQty: 80, pendingQty: 20 });
    expect(sent.supplierResponse.status).toBe('pending');
    // Each lot keeps its own rate: the price of the order the supplier HAD when the goods came (user decision
    // 2026-10-26). DB3 came while revision 1 (rate 11) was approved but not sent, so the supplier's order was still
    // at 10; goods received after the revision is sent come in at 11 (DB4 below)
    expect(await rowOf('Duplex board B1', bin._id, 'DB1')).toMatchObject({ quantity: 60, rate: 10 });
    expect(await rowOf('Duplex board B1', bin._id, 'DB3')).toMatchObject({ quantity: 10, rate: 10 });
    await expectConsistent('revision sent: partly received 80');

    // The rest arrives: received
    await receive(po, { quantity: 20, batch: 'DB4' });
    expect(await lineOf(po._id)).toMatchObject({ poStatus: 'received', receivedQty: 100, pendingQty: 0 });
    expect(await rowOf('Duplex board B1', bin._id, 'DB4')).toMatchObject({ quantity: 20, rate: 11 });
    await expectConsistent('rest received');
  });

  test('discarding a revision keeps the receipts made during it; a discard that would not hold them is refused', async () => {
    // a) partly received → revision → 10 more arrive → discard: back to the original order, 30 received
    const a = await sentPo({ itemName: 'Kraft B1a', quantity: 50, rate: 8 });
    await receive(a, { quantity: 20, batch: 'KA1' });
    await A.ok.post(`/inventory/purchase-order/${a._id}/revise`, { reason: 'thinking of a price change' });
    await receive(a, { quantity: 10, batch: 'KA2' });
    expect(await lineOf(a._id)).toMatchObject({ poStatus: 'draft', receivedQty: 30 });
    await expectConsistent('a: received during the revision');
    await A.ok.post(`/inventory/purchase-order/${a._id}/discard-revision`);
    expect(await lineOf(a._id)).toMatchObject({ poStatus: 'partially_received', revision: 0, quantity: 50, receivedQty: 30, pendingQty: 20 });
    expect((await getPo(a._id)).revisions).toHaveLength(0);
    await expectConsistent('a: revision discarded, receipts kept');

    // b) sent, nothing received → revision → 15 arrive → discard: the order is now partly received
    const b = await sentPo({ itemName: 'Kraft B1b', quantity: 40, rate: 8 });
    await A.ok.post(`/inventory/purchase-order/${b._id}/revise`, { reason: 'supplier may change the date' });
    await receive(b, { quantity: 15, batch: 'KB1' });
    expect(await lineOf(b._id)).toMatchObject({ poStatus: 'draft', receivedQty: 15 });
    await A.ok.post(`/inventory/purchase-order/${b._id}/discard-revision`);
    expect(await lineOf(b._id)).toMatchObject({ poStatus: 'partially_received', revision: 0, quantity: 40, receivedQty: 15, pendingQty: 25 });
    await expectConsistent('b: discarded after a receipt, now partly received');

    // c) the revision raises 40 → 60 and 45 arrive: the original 40 cannot hold them, so the discard is refused
    const c = await sentPo({ itemName: 'Kraft B1c', quantity: 40, rate: 8 });
    await A.ok.post(`/inventory/purchase-order/${c._id}/revise`, { reason: 'we need 20 more of the same' });
    expect((await reviseLine(c, { quantity: 60, rate: 8 })).status).toBe(200);
    await receive(c, { quantity: 45, batch: 'KC1' });
    const refused = await A.post(`/inventory/purchase-order/${c._id}/discard-revision`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/45 Kg already received, more than the 40 Kg of the original order; the revision cannot be discarded/);
    expect(await lineOf(c._id)).toMatchObject({ poStatus: 'draft', revision: 1, quantity: 60, receivedQty: 45 });
    await expectConsistent('c: discard refused');
    await A.ok.post(`/inventory/purchase-order/${c._id}/submit`);
    await A.ok.post(`/inventory/purchase-order/${c._id}/send-to-vendor`, { sendVia: 'manual' });
    expect(await lineOf(c._id)).toMatchObject({ poStatus: 'partially_received', revision: 1, quantity: 60, receivedQty: 45, pendingQty: 15 });
    await expectConsistent('c: revision sent instead');
  });

  test('a revision of an order the supplier declined does not open receiving', async () => {
    const po = await sentPo({ itemName: 'Kraft B1d', quantity: 20, rate: 8 });
    // Declined on its link before 2026-10-28 (no supplier answer is taken since)
    await legacyDecline(po._id, { reason: 'cannot supply this month at all', byName: 'Ramesh' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'offer a later delivery date' });
    const refused = await grnDraft(po, { quantity: 5, batch: 'KD1' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/being revised/);
    expect(listOf(await A.ok.get('/inventory/purchase-order/dropdown-for-grn')).map((p) => String(p._id))).not.toContain(String(po._id));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('B2. a debit-note return closes only when the money is settled and the goods have left', () => {
  test('settled in full before dispatch: not closed, goods stay in quarantine and cannot be released; dispatch closes it', async () => {
    const name = 'Art paper B2';
    const { pr, qb } = await rejectedLot(name, { batch: 'AP1' });
    const quarantine = await quarantineBin();
    expect(await qtyAt(name, quarantine._id, qb)).toBe(6);
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    expect(decided.returnStatus).toBe('debit_note_raised');
    const dnId = idOf(decided.debitNote);
    const dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    await expectConsistent('debit note raised');

    // The failing scenario: settled in full while the goods are still here. It used to close the return
    await A.ok.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: dn.totalAmount, settledAgainst: 'Bill B2' });
    expect((await A.ok.get(`/inventory/debit-note/${dnId}`)).debitNoteStatus).toBe('settled');
    let after = await getReturn(pr._id);
    expect(after.returnStatus).toBe('debit_note_raised');
    expect(after.closedAt).toBeFalsy();
    expect(await qtyAt(name, quarantine._id, qb)).toBe(6);
    const held = await rowOf(name, quarantine._id, qb);
    const release = await transferOut('release_from_quarantine', held, 6, { toLocation: String(bin._id) });
    expect(release.status).toBe(400);
    expect(release.body.message).toMatch(/wait for an open purchase return/);
    const scrap = await transferOut('scrap', held, 6);
    expect(scrap.status).toBe(400);
    expect(scrap.body.message).toMatch(/only 0 can be scrapped/);
    expect(await qtyAt(name, quarantine._id, qb)).toBe(6);
    await expectConsistent('settled before dispatch');

    // The goods leave: the return closes (dispatch came last), quarantine is empty
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today, dispatchChallanNo: 'DC-B2' });
    after = await getReturn(pr._id);
    expect(after.returnStatus).toBe('closed');
    expect(after.closedAt).toBeTruthy();
    expect(await qtyAt(name, quarantine._id, qb)).toBe(0);
    const full = await A.ok.get(`/inventory/purchase-return/${pr._id}/full`);
    expect((full.communicationLog || []).map((e) => e.detail).join(' | ')).toMatch(/Return closed: the goods were dispatched after the debit note was settled/);
    // Closed and dispatched: the dispatch details are final (R10)
    expect((await A.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today })).status).toBe(400);
    await expectConsistent('dispatched after settlement: closed');
  });

  test('dispatched first, then settled: the settlement closes it', async () => {
    const name = 'Art paper B2r';
    const { pr, qb } = await rejectedLot(name, { batch: 'AR1', rejected: 4 });
    const quarantine = await quarantineBin();
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const dnId = idOf(decided.debitNote);
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today, dispatchChallanNo: 'DC-B2R' });
    expect((await getReturn(pr._id)).returnStatus).toBe('debit_note_raised');
    expect(await qtyAt(name, quarantine._id, qb)).toBe(0);
    await expectConsistent('dispatched, not settled');

    const dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    await A.ok.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: dn.totalAmount });
    const after = await getReturn(pr._id);
    expect(after.returnStatus).toBe('closed');
    expect(after.closedAt).toBeTruthy();
    const full = await A.ok.get(`/inventory/purchase-return/${pr._id}/full`);
    expect((full.communicationLog || []).map((e) => e.detail).join(' | ')).toMatch(/Return closed: the debit note was settled after the goods were dispatched/);
    await expectConsistent('settled after dispatch: closed');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('B3. once the goods are dispatched they cannot come back into stock through a dispute or "kept"', () => {
  test('dispatched while awaiting the decision: the portal dispute is refused; a dispute raised before dispatch cannot be accepted after it', async () => {
    const quarantine = await quarantineBin();
    const decide = (token, body) => request(server).post(`/vendor-return/api/${token}/decision`).send(body);

    // 1. Sent, goods dispatched while the supplier has not answered, then the supplier tries to dispute
    const one = await rejectedLot('Sheet B3a', { batch: 'S3A', quantity: 20, rejected: 5 });
    await A.ok.post(`/inventory/purchase-return/${one.pr._id}/send-to-vendor`, { sendVia: 'manual' });
    const token1 = tokenOf((await A.ok.get(`/inventory/purchase-return/${one.pr._id}/supplier-link`)).url);
    await A.ok.post(`/inventory/purchase-return/${one.pr._id}/goods-returned`, { dispatchDate: today });
    expect(await qtyAt('Sheet B3a', quarantine._id, one.qb)).toBe(0);
    const stockBefore = await qtyAt('Sheet B3a', bin._id, 'S3A');
    await expectConsistent('dispatched while awaiting the decision');
    const disputed = await decide(token1, { type: 'dispute', disputeReason: 'the sheets are within the agreed tolerance', contactName: 'Suresh' });
    expect(disputed.status).toBe(400);
    expect(disputed.body.message).toMatch(/already sent back to you.*can no longer be disputed/);
    expect((await getReturn(one.pr._id)).returnStatus).toBe('sent_to_vendor');
    // The supplier can still choose replacement or debit note
    expect((await decide(token1, { type: 'debit_note', acceptAmount: true, contactName: 'Suresh' })).status).toBe(200);
    expect((await getReturn(one.pr._id)).returnStatus).toBe('debit_note_raised');
    expect(await qtyAt('Sheet B3a', bin._id, 'S3A')).toBe(stockBefore);
    await expectConsistent('dispute refused, debit note chosen');

    // 2. Disputed before dispatch, goods then dispatched: the buyer cannot accept (kept), only uphold
    const two = await rejectedLot('Sheet B3b', { batch: 'S3B', quantity: 20, rejected: 5 });
    await A.ok.post(`/inventory/purchase-return/${two.pr._id}/send-to-vendor`, { sendVia: 'manual' });
    const token2 = tokenOf((await A.ok.get(`/inventory/purchase-return/${two.pr._id}/supplier-link`)).url);
    expect((await decide(token2, { type: 'dispute', disputeReason: 'the sheets are within the agreed tolerance', contactName: 'Suresh' })).status).toBe(200);
    expect((await getReturn(two.pr._id)).returnStatus).toBe('disputed');
    await A.ok.post(`/inventory/purchase-return/${two.pr._id}/goods-returned`, { dispatchDate: today });
    const binBefore = await qtyAt('Sheet B3b', bin._id, 'S3B');
    const poBefore = (await getPo(two.po._id)).items[0].receivedQty;
    await expectConsistent('disputed, then dispatched');
    const accept = await B.post(`/inventory/purchase-return/${two.pr._id}/resolve-supplier-dispute`, { accept: true, reason: 'joint inspection says fine' });
    expect(accept.status).toBe(400);
    expect(accept.body.message).toMatch(/already sent back to the supplier.*cannot be accepted/);
    expect((await getReturn(two.pr._id)).returnStatus).toBe('disputed');
    expect(await qtyAt('Sheet B3b', bin._id, 'S3B')).toBe(binBefore);
    expect(await qtyAt('Sheet B3b', quarantine._id, two.qb)).toBe(0);
    expect((await getPo(two.po._id)).items[0].receivedQty).toBe(poBefore);
    await expectConsistent('accept refused: stock unchanged');
    await B.ok.post(`/inventory/purchase-return/${two.pr._id}/resolve-supplier-dispute`, { accept: false, reason: 're-test confirms the defect' });
    expect((await getReturn(two.pr._id)).returnStatus).toBe('sent_to_vendor');
    await expectConsistent('rejection upheld');
  });

  test('cancel "kept" of a return whose goods were dispatched is refused (stock unchanged)', async () => {
    const quarantine = await quarantineBin();
    const { po, pr, qb } = await rejectedLot('Sheet B3c', { batch: 'S3C', quantity: 20, rejected: 5 });
    // "submitted" (still docstatus 0) is the one state from which a return both takes a dispatch and can be
    // cancelled; older screens left returns there (no API step leads to it any more)
    await PurchaseReturn.updateOne({ _id: pr._id }, { $set: { returnStatus: 'submitted' } });
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today });
    expect(await qtyAt('Sheet B3c', quarantine._id, qb)).toBe(0);
    const binBefore = await qtyAt('Sheet B3c', bin._id, 'S3C');
    await expectConsistent('submitted return dispatched');
    const kept = await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'we will use them after all', disposition: 'kept' });
    expect(kept.status).toBe(400);
    expect(kept.body.message).toMatch(/already sent back to the supplier.*cannot be kept/);
    expect((await getReturn(pr._id)).returnStatus).toBe('submitted');
    expect(await qtyAt('Sheet B3c', bin._id, 'S3C')).toBe(binBefore);
    expect((await getPo(po._id)).items[0].receivedQty).toBe(15);
    await expectConsistent('kept refused: stock unchanged');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('B4. scrap straight out of the quarantine bin', () => {
  test('machine rejects and goods of a return cancelled as scrapped can be scrapped; goods an open return holds cannot', async () => {
    const name = 'Varnish B4';
    const quarantine = await quarantineBin();
    // 6 rejected at QC wait on an open (draft) return in the receipt's own row (QC-<GRN no>); 2 more come back from the
    // machine into the lot's row (VB4): the held goods and the free ones are in two rows
    const { pr, qb } = await rejectedLot(name, { batch: 'VB4', quantity: 20, rejected: 6 });
    const issue = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, items: [{ itemType: 'other', itemName: name, issuedQty: 5, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 2, returnTo: 'quarantine', reason: 'skin formed in the tin at the press' });
    const held = await rowOf(name, quarantine._id, qb);
    let machine = await rowOf(name, quarantine._id, 'VB4');
    expect([held.quantity, machine.quantity]).toEqual([6, 2]);
    await expectConsistent('6 held by the return + 2 machine rejects');

    // The Quarantine page's "Scrap" (purpose scrap from the quarantine bin): nothing of the return's row, the machine
    // rejects in full
    const heldScrap = await transferOut('scrap', held, 1);
    expect(heldScrap.status).toBe(400);
    expect(heldScrap.body.message).toMatch(new RegExp(`6 Kg in quarantine \\(batch ${qb}\\) wait for an open purchase return.*only 0 can be scrapped`));
    const scrap = await transferOut('scrap', machine, 2, { reason: 'beyond use' });
    expect({ ok: ok2xx(scrap), message: scrap.body.message }).toEqual({ ok: true, message: scrap.body.message });
    const submitted = await A.post(`/inventory/stock-transfers/${scrap.body.data._id}/submit`);
    expect(submitted.status).toBe(200);
    expect([await qtyAt(name, quarantine._id, qb), await qtyAt(name, quarantine._id, 'VB4')]).toEqual([6, 0]);
    await expectConsistent('machine rejects scrapped');

    // The scrap cancelled: the 2 are back in their row, and a new draft scrap of them is made
    await A.ok.post(`/inventory/stock-transfers/${scrap.body.data._id}/cancel`, { reason: 'scrapped the wrong tin' });
    expect(await qtyAt(name, quarantine._id, 'VB4')).toBe(2);
    machine = await rowOf(name, quarantine._id, 'VB4');
    const draft = await transferOut('scrap', machine, 2);
    expect(ok2xx(draft)).toBe(true);
    await expectConsistent('scrap cancelled, 2 back in quarantine');

    // The return is cancelled as scrapped (its 6 leave quarantine); the draft of the machine rejects still posts
    await A.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'not worth sending back', disposition: 'scrapped' });
    expect([await qtyAt(name, quarantine._id, qb), await qtyAt(name, quarantine._id, 'VB4')]).toEqual([0, 2]);
    await expectConsistent('return cancelled as scrapped');
    expect((await A.post(`/inventory/stock-transfers/${draft.body.data._id}/submit`)).status).toBe(200);
    expect(await qtyAt(name, quarantine._id, 'VB4')).toBe(0);
    await expectConsistent('quarantine rows scrapped to 0');
  });

  test('scrap at submit is refused when a return holds the goods; scrap out of a scrap bin stays refused', async () => {
    const name = 'Varnish B4b';
    const quarantine = await quarantineBin();
    // On an older receipt (one quarantine row per lot, asOlderReceipt): 4 rejected at QC (open return) + 2 machine
    // rejects in the same row: 2 are free, two scrap drafts of 2 are made. (A receipt made today keeps its rejected
    // goods in their own row, so a draft can only cut into a return's goods on such older rows)
    const { grn } = await rejectedLot(name, { batch: 'VB4B', quantity: 10, rejected: 4, rate: 30 });
    await asOlderReceipt(grn, name, 'VB4B');
    const issue = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, items: [{ itemType: 'other', itemName: name, issuedQty: 3, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 2, returnTo: 'quarantine', reason: 'skin formed in the tin at the press' });
    const row = await rowOf(name, quarantine._id, 'VB4B');
    expect(row.quantity).toBe(6);
    const first = await transferOut('scrap', row, 2);
    const second = await transferOut('scrap', row, 2);
    expect([ok2xx(first), ok2xx(second)]).toEqual([true, true]);
    expect((await A.post(`/inventory/stock-transfers/${first.body.data._id}/submit`)).status).toBe(200);
    // The second draft would now take goods the return holds: refused when it is posted
    const refused = await A.post(`/inventory/stock-transfers/${second.body.data._id}/submit`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/4 Kg in quarantine \(batch VB4B\) wait for an open purchase return.*only 0 can be scrapped/);
    expect(await qtyAt(name, quarantine._id, 'VB4B')).toBe(4);
    expect((await A.ok.get(`/inventory/stock-transfers/${second.body.data._id}`)).transferStatus).toBe('draft');
    await expectConsistent('second scrap refused at submit');

    // Out of a scrap bin: never (only through its own document)
    const scrapBin = await fx.location({ locationType: 'scrap', fullName: 'Scrap yard B4' });
    const { stock } = await withTransaction((s) => ledger.postStockMovement({
      itemType: 'other', itemName: 'Offcuts B4', itemCode: 'OFF-B4', location: scrapBin._id, locationName: scrapBin.fullName, unit: 'Kg', qty: 5, rate: 2,
      transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING', idempotencyKey: `opening:offcuts-b4:${new mongoose.Types.ObjectId()}`, userId: buyer._id, remarks: 'opening stock for the test',
    }, s));
    const fromScrap = await transferOut('scrap', stock, 5);
    expect(fromScrap.status).toBe(400);
    expect(fromScrap.body.message).toMatch(/Goods in a scrap bin cannot be moved with a scrap/);
    await expectConsistent('scrap bin untouched');
  });
});
