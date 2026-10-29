/**
 * The procurement chain on the current flow, MR → Review → RFQ → Send for PO → Send to supplier → GRN, and all the way
 * back to the MR, one stage at a time. QC is passed in one step (accept all) — it is not what this test is about.
 * After every step the MR plan's figures per item and the system-wide invariants (expectConsistent: stock rows = ledger,
 * PO received = posted GRNs, MR ordered = live POs) are checked; at the end nothing is left in stock or on order.
 *
 * Forward:  MR (Board 100, Glue 50) → Review → Send for RFQ → RFQ (2 suppliers) → quotes → selected → Send for PO
 *           (draft, no number) → Send to supplier (numbered) → GRN-1 part (Board 60, Glue 50) → over-receipt refused →
 *           a draft GRN deleted → hold blocks receiving, resume → GRN-2 the rest → PO received.
 * Backward: every step that would skip a stage is refused (cancel MR / RFQ / PO while the next stage holds it) →
 *           GRN-2 cancelled → GRN-1 cancelled → received again and cancelled again → PO cancelled → its award released
 *           (the RFQ opens again) → the other supplier selected → Send for PO → draft deleted → Send for PO again →
 *           draft deleted → Undo selection → RFQ
 *           cancelled → an item sent back to Review and rejected, the rejection accepted → the MR cancelled.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let B; let s1; let s2; let bin;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Grn chain buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Grn chain approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Grn Chain Supplier One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Grn Chain Supplier Two' });
  bin = await fx.location();
});

const ITEMS = [['Chain Board', 100], ['Chain Glue', 50]];

test('MR → Review → RFQ → PO → GRN and back to the MR, one stage at a time, every figure checked', async () => {
  const mr0 = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'grn chain test' }, requestingDepartment: 'production',
    requiredDate: day(12), items: ITEMS.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
  });
  const mrId = idOf(mr0);
  const getMr = () => A.ok.get(`/inventory/material-requisition/${mrId}`);
  const lineId = async (name) => idOf((await getMr()).items.find((l) => l.itemName === name)._id);
  const plan = async () => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items
    .map((p) => [p.itemName, { toRfq: p.toRfq ?? 0, rfq: p.rfqQty ?? 0, po: p.onOrder ?? 0 }]));
  const expectPlan = async (expected, label) => {
    const now = await plan();
    Object.entries(expected).forEach(([name, figures]) => {
      try { expect(now[name]).toMatchObject(figures); } catch (e) { e.message = `${label} · ${name}: ${e.message}`; throw e; }
    });
    await expectConsistent(label);
  };
  const inStock = async (name) => (await InventoryStock.find({ itemName: name, location: bin._id, status: 1 }).lean()).reduce((t, r) => t + (r.quantity || 0), 0);
  const expectStock = async (board, glue, label) => {
    expect([label, await inStock('Chain Board'), await inStock('Chain Glue')]).toEqual([label, board, glue]);
  };
  const getPo = (id) => A.ok.get(`/inventory/purchase-order/${idOf(id)}`);
  const poFigures = async (id) => {
    const po = await getPo(id);
    return { status: po.poStatus, ...Object.fromEntries(po.items.map((l) => [l.itemName, [l.receivedQty || 0, l.pendingQty]])) };
  };
  const refused = async (res, pattern) => {
    expect(res.status).toBe(400);
    if (pattern) expect(res.body.message).toMatch(pattern);
  };

  // ================================================================== FORWARD
  // 1. MR submitted → Review approves both → Send for RFQ
  await A.ok.post(`/inventory/material-requisition/${mrId}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mrId}/review-lines`, {
    lines: await Promise.all(ITEMS.map(async ([name]) => ({ lineId: await lineId(name), decision: 'approved' }))),
  });
  await B.ok.post(`/inventory/material-requisition/${mrId}/send-for-rfq`, { lineIds: await Promise.all(ITEMS.map(([n]) => lineId(n))) });
  await expectPlan({ 'Chain Board': { toRfq: 100 }, 'Chain Glue': { toRfq: 50 } }, '1 sent for RFQ');

  // 2. RFQ to two suppliers → quotes → Supplier One selected → Send for PO: a draft without a number
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }],
    items: ITEMS.map(([itemName, quantity], i) => ({ itemType: 'other', itemName, quantity, unit: 'Nos', mrItemIndex: i })),
  });
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
  const quote = async (s, rates) => (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
    supplier: idOf(s), validUntil: day(30),
    items: ITEMS.map(([itemName, quantity], i) => ({ rfqItemIndex: rfq.items.findIndex((l) => l.itemName === itemName), itemName, quotedQty: quantity, unit: 'Nos', rate: rates[i] })),
  })).quote;
  const q1 = await quote(s1, [9, 4]);
  const q2 = await quote(s2, [10, 5]);
  await expectPlan({ 'Chain Board': { toRfq: 0, rfq: 100 }, 'Chain Glue': { rfq: 50 } }, '2 RFQ quoted');
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest' });
  const made = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
  expect(made.purchaseOrders).toHaveLength(1);
  const poId = idOf(made.purchaseOrders[0]);
  expect((await getPo(poId)).poNumber).toBeUndefined();
  await expectPlan({ 'Chain Board': { rfq: 0, po: 100 }, 'Chain Glue': { po: 50 } }, '2 sent for PO');
  // A draft PO cannot be received against
  const idx = Object.fromEntries((await getPo(poId)).items.map((l, i) => [l.itemName, i]));
  const grnBody = (board, glue, batch) => ({
    purchaseOrder: poId, receiptDate: day(0),
    items: [
      ...(board ? [{ poItemIndex: idx['Chain Board'], receivedQty: board, storageLocation: String(bin._id), batchNumber: `${batch}B` }] : []),
      ...(glue ? [{ poItemIndex: idx['Chain Glue'], receivedQty: glue, storageLocation: String(bin._id), batchNumber: `${batch}G` }] : []),
    ],
  });
  await refused(await A.post('/inventory/grn', grnBody(10, 0, 'D')));

  // 3. Send to supplier: numbered, sent
  await A.ok.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
  const sent = await getPo(poId);
  expect(sent.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  expect(await poFigures(poId)).toEqual({ status: 'sent_to_vendor', 'Chain Board': [0, 100], 'Chain Glue': [0, 50] });

  // 4. GRN-1: Board 60 + Glue 50 → QC accepts all → posted; the PO is partly received
  const receive = async (board, glue, batch) => {
    const grn = await A.ok.post('/inventory/grn', grnBody(board, glue, batch));
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    const items = grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty }));
    expect(await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items })).toMatchObject({ posted: true });
    return grn;
  };
  const grn1 = await receive(60, 50, 'G1');
  expect(await poFigures(poId)).toEqual({ status: 'partially_received', 'Chain Board': [60, 40], 'Chain Glue': [50, 0] });
  await expectStock(60, 50, '4 GRN-1 posted');
  await expectPlan({ 'Chain Board': { po: 100 }, 'Chain Glue': { po: 50 } }, '4 GRN-1 posted');

  // 5. Over-receipt refused; a draft GRN for the rest deleted (nothing changes); hold blocks receiving, resume opens it
  await refused(await A.post('/inventory/grn', grnBody(41, 0, 'X')), /40/);
  await refused(await A.post('/inventory/grn', grnBody(0, 1, 'X')));
  const draftGrn = await A.ok.post('/inventory/grn', grnBody(40, 0, 'DR'));
  await A.ok.delete(`/inventory/grn/${draftGrn._id}`, { reason: 'made by mistake' });
  expect(await poFigures(poId)).toEqual({ status: 'partially_received', 'Chain Board': [60, 40], 'Chain Glue': [50, 0] });
  await A.ok.post(`/inventory/purchase-order/${poId}/hold`, { reason: 'client payment pending' });
  await refused(await A.post('/inventory/grn', grnBody(40, 0, 'H')), /on hold/);
  await A.ok.post(`/inventory/purchase-order/${poId}/resume`, { note: 'payment received' });
  await expectConsistent('5 hold + resume');

  // 6. GRN-2: the other 40 Board → the PO is received
  const grn2 = await receive(40, 0, 'G2');
  expect(await poFigures(poId)).toEqual({ status: 'received', 'Chain Board': [100, 0], 'Chain Glue': [50, 0] });
  await expectStock(100, 50, '6 GRN-2 posted');

  // ================================================================== BACKWARD
  // 7. Skipping a stage is refused: the MR (PO open), the RFQ (PO made), the PO (goods received), Undo selection (PO made)
  await refused(await A.post(`/inventory/material-requisition/${mrId}/cancel`, { reason: 'not needed any more' }));
  await refused(await A.post(`/inventory/rfq/${idOf(rfq)}/cancel`, { reason: 'not needed any more' }));
  await refused(await A.post(`/inventory/purchase-order/${poId}/cancel`, { reason: 'not needed any more' }));
  await refused(await A.post(`/inventory/rfq/${idOf(rfq)}/undo-selection`, { reason: 'not needed any more' }));
  await refused(await A.post(`/inventory/material-requisition/${mrId}/send-back`, { lineIds: [await lineId('Chain Glue')], reason: 'glue not needed now' }));
  await expectStock(100, 50, '7 nothing changed');

  // 8. GRN-2 cancelled: the 40 Board leave stock, the PO is partly received again
  await A.ok.post(`/inventory/grn/${grn2._id}/cancel`, { reason: 'wrong lot booked' });
  expect(await poFigures(poId)).toEqual({ status: 'partially_received', 'Chain Board': [60, 40], 'Chain Glue': [50, 0] });
  await expectStock(60, 50, '8 GRN-2 cancelled');
  await refused(await A.post(`/inventory/purchase-order/${poId}/cancel`, { reason: 'not needed any more' }), /Partially Received and cannot be cancelled/);

  // 9. GRN-1 cancelled: nothing received, nothing in stock, the PO is back to sent
  await A.ok.post(`/inventory/grn/${grn1._id}/cancel`, { reason: 'wrong lot booked' });
  expect(await poFigures(poId)).toEqual({ status: 'sent_to_vendor', 'Chain Board': [0, 100], 'Chain Glue': [0, 50] });
  await expectStock(0, 0, '9 GRN-1 cancelled');
  await expectPlan({ 'Chain Board': { po: 100 }, 'Chain Glue': { po: 50 } }, '9 GRN-1 cancelled');

  // 10. Forward again from here (robust both ways): receive all in one GRN, then take it back once more
  const grn3 = await receive(100, 50, 'G3');
  expect(await poFigures(poId)).toEqual({ status: 'received', 'Chain Board': [100, 0], 'Chain Glue': [50, 0] });
  await A.ok.post(`/inventory/grn/${grn3._id}/cancel`, { reason: 'received on the wrong date' });
  expect(await poFigures(poId)).toEqual({ status: 'sent_to_vendor', 'Chain Board': [0, 100], 'Chain Glue': [0, 50] });
  await expectStock(0, 0, '10 GRN-3 cancelled');

  // 11. The PO cancelled: nothing on order; its award open on the RFQ (Undo selection refused, release it instead)
  await A.ok.post(`/inventory/purchase-order/${poId}/cancel`, { reason: 'supplier backed out' });
  await expectPlan({ 'Chain Board': { po: 0 }, 'Chain Glue': { po: 0 } }, '11 PO cancelled');
  await refused(await A.post(`/inventory/rfq/${idOf(rfq)}/undo-selection`, { reason: 'choose again please' }), /was cancelled/);
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/drop-award`, { purchaseOrderId: poId, reason: 'choose the other supplier' });
  // The last award released (fix 2026-10-24, like a split award): the RFQ stays closed with nothing awarded, the
  // quantity can go on a new RFQ; another supplier can still be chosen on it (never the one whose PO was cancelled)
  const released = await A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
  expect({ status: released.rfqStatus, awards: released.awards.length }).toEqual({ status: 'closed', awards: 0 });
  await expectPlan({ 'Chain Board': { po: 0, rfq: 0, toRfq: 100 }, 'Chain Glue': { po: 0, rfq: 0, toRfq: 50 } }, '11 award released to a new RFQ');

  // 12. Forward again on the same RFQ: Supplier Two selected → Send for PO (draft); then back: draft deleted → Undo
  // selection → RFQ cancelled: the items can go to a new RFQ
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(q2), selectionReason: 'supplier one backed out' });
  const made2 = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
  const po2 = made2.purchaseOrders[0];
  expect(idOf(po2.supplier)).toBe(idOf(s2));
  await expectPlan({ 'Chain Board': { po: 100, rfq: 0 }, 'Chain Glue': { po: 50 } }, '12 Supplier Two sent for PO');
  await refused(await A.post(`/inventory/rfq/${idOf(rfq)}/undo-selection`, { reason: 'compare again first' }), /draft PO/);
  // A deleted draft gives the selection back as it was: Send for PO works again (same supplier, never sent to it)
  await A.ok.delete(`/inventory/purchase-order/${idOf(po2)}`);
  expect((await A.ok.get(`/inventory/rfq/${idOf(rfq)}`)).awards.map((x) => [idOf(x.supplier), x.quantity, !!x.releasedFrom])).toEqual([[idOf(s2), 100, false], [idOf(s2), 50, false]]);
  await expectPlan({ 'Chain Board': { po: 0, rfq: 100 }, 'Chain Glue': { po: 0, rfq: 50 } }, '12 draft deleted');
  const again = (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`)).purchaseOrders[0];
  expect(idOf(again.supplier)).toBe(idOf(s2));
  await expectPlan({ 'Chain Board': { po: 100 }, 'Chain Glue': { po: 50 } }, '12 sent for PO again');
  // Deleted again → Undo selection → RFQ cancelled
  await A.ok.delete(`/inventory/purchase-order/${idOf(again)}`);
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/undo-selection`, { reason: 'compare again first' });
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/cancel`, { reason: 'the job is on hold' });
  await expectPlan({ 'Chain Board': { po: 0, rfq: 0, toRfq: 100 }, 'Chain Glue': { po: 0, rfq: 0, toRfq: 50 } }, '12 RFQ cancelled');

  // 13. Glue sent back to Review → rejected → the requester accepts the rejection
  await A.ok.post(`/inventory/material-requisition/${mrId}/send-back`, { lineIds: [await lineId('Chain Glue')], reason: 'glue not needed now' });
  await B.ok.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [{ lineId: await lineId('Chain Glue'), decision: 'rejected', reason: 'design changed, no glue' }] });
  await A.ok.post(`/inventory/material-requisition/${mrId}/rejected-lines`, { lines: [{ lineId: await lineId('Chain Glue'), action: 'accept' }] });
  await expectPlan({ 'Chain Board': { toRfq: 100 }, 'Chain Glue': { toRfq: 0, po: 0 } }, '13 Glue dropped');

  // 14. The MR cancelled: nothing open against it any more
  await A.ok.post(`/inventory/material-requisition/${mrId}/cancel`, { reason: 'job dropped by the client' });
  expect((await getMr()).mrStatus).toBe('cancelled');
  await expectStock(0, 0, '14 MR cancelled');
  await expectConsistent('14 end');
});
