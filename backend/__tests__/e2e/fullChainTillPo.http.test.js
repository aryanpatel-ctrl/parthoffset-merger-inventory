/**
 * The whole procurement chain till the PO, forward and backward, one stage at a time (step 5 of the 2026-10-23 plan).
 * One MR with five items; after every step each item's figures on the MR plan are checked (what is still to buy, in
 * an RFQ, on a PO) together with the system-wide invariants (expectConsistent): nothing lost, nothing counted twice.
 *
 * Forward:  MR → Review (approve / approve less / hold / reject) → Send for RFQ per item (+ undo send) → rejected item
 *           resubmitted and approved, held item released → RFQ (2 suppliers, a 3rd added after sending) → quotes →
 *           split → Undo selection → select again → Send for PO (drafts without number) → a required field missing:
 *           refused → sent: the PO number is given.
 * Backward: sent PO on hold → resumed → cancelled → its award released to a new RFQ; a second RFQ: Send for PO →
 *           draft PO deleted → Undo selection → RFQ cancelled → an item sent back to Review → rejected → the
 *           requester accepts the rejection.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
let A; let B; let RAW; let s1; let s2; let s3;

beforeAll(async () => {
  const buyer = await makeUser({ name: 'Chain buyer', superAdmin: true });
  A = api(buyer);
  RAW = api(buyer, { fillPoTransport: false });
  B = api(await makeUser({ name: 'Chain approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Chain Supplier One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Chain Supplier Two' });
  s3 = await Supplier.create({ ...base, supplierName: 'Chain Supplier Three' });
});

const ITEMS = [['Board', 100], ['Glue', 50], ['Tape', 20], ['Ink', 10], ['Foil', 5]];

test('MR → Review → RFQ → PO and back, one stage at a time, every figure checked', async () => {
  // ------------------------------------------------------------------ helpers on this MR
  const mr0 = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'chain test' }, requestingDepartment: 'production',
    requiredDate: day(12), items: ITEMS.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
  });
  const mrId = idOf(mr0);
  const get = () => A.ok.get(`/inventory/material-requisition/${mrId}`);
  const line = async (name) => (await get()).items.find((l) => l.itemName === name);
  const lineId = async (name) => idOf((await line(name))._id);
  const indexOf = (name) => ITEMS.findIndex(([n]) => n === name);
  // Per item: { toBuy (may be bought now), toRfq (can go to an RFQ / PO now), rfq (in an open RFQ), po (on a PO), send (approved, not sent) }
  const plan = async () => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items
    .map((p) => [p.itemName, { toBuy: p.toBuy ?? 0, toRfq: p.toRfq ?? 0, rfq: p.rfqQty ?? 0, po: p.onOrder ?? 0, send: !!p.sendPending }]));
  const expectPlan = async (expected, label) => {
    const now = await plan();
    Object.entries(expected).forEach(([name, figures]) => {
      try { expect(now[name]).toMatchObject(figures); } catch (e) { e.message = `${label} · ${name}: ${e.message}`; throw e; }
    });
    await expectConsistent(label);
  };
  const decide = async (decisions) => B.post(`/inventory/material-requisition/${mrId}/review-lines`, {
    lines: await Promise.all(Object.entries(decisions).map(async ([name, d]) => ({ lineId: await lineId(name), ...d }))),
  });
  const sendForRfq = async (...names) => B.post(`/inventory/material-requisition/${mrId}/send-for-rfq`, { lineIds: await Promise.all(names.map(lineId)) });
  const newRfq = async (lines, suppliers) => A.ok.post('/inventory/rfq', {
    materialRequisition: mrId, validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
    items: lines.map(([name, quantity]) => ({ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: indexOf(name) })),
  });
  const quote = async (rfq, supplier, rates) => (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
    supplier: idOf(supplier), validUntil: day(30),
    items: rates.map(([name, quantity, rate]) => ({ rfqItemIndex: rfq.items.findIndex((i) => i.itemName === name), itemName: name, quotedQty: quantity, unit: 'Nos', rate })),
  })).quote;
  const getRfq = (rfq) => A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
  const getPo = (id) => A.ok.get(`/inventory/purchase-order/${idOf(id)}`);

  // ================================================================== FORWARD
  // 1. Submitted for approval: nothing can be bought yet (the plan's figures are what the approver decides on)
  expect((await A.post(`/inventory/material-requisition/${mrId}/submit`)).status).toBe(200);
  expect((await A.post('/inventory/rfq', { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Board', quantity: 100, unit: 'Nos', mrItemIndex: 0 }] })).status).toBe(400);
  await expectPlan({ Board: { rfq: 0, po: 0 } }, '1 submitted');

  // 2. Review: every item decided (approve, approve less with a reason, hold, reject)
  expect((await decide({
    Board: { decision: 'approved' },
    Glue: { decision: 'approved', approvedQty: 30, reason: 'only 30 needed this month' },
    Tape: { decision: 'hold', reason: 'check the old stock first' },
    Ink: { decision: 'rejected', reason: 'too much, ask less' },
    Foil: { decision: 'approved' },
  })).status).toBe(200);
  // Approved, not sent for RFQ: still nothing on the RFQ page
  await expectPlan({
    Board: { toRfq: 0, send: true }, Glue: { toRfq: 0, send: true }, Foil: { toRfq: 0, send: true },
    Tape: { toBuy: 0, toRfq: 0, send: false }, Ink: { toBuy: 0, toRfq: 0, send: false },
  }, '2 reviewed');
  expect((await get()).rejectedOpen).toBe(1);

  // 3. Send for RFQ per item; a send taken back (undo) and sent again
  expect((await sendForRfq('Board', 'Glue', 'Foil')).status).toBe(200);
  expect((await B.post(`/inventory/material-requisition/${mrId}/undo-send`, { lineIds: [await lineId('Foil')] })).status).toBe(200);
  await expectPlan({ Board: { toRfq: 100, send: false }, Glue: { toRfq: 30 }, Foil: { toRfq: 0, send: true } }, '3 sent, Foil taken back');
  expect((await sendForRfq('Foil')).status).toBe(200);
  await expectPlan({ Foil: { toRfq: 5, send: false } }, '3 Foil sent again');

  // 4. The rejected item: the requester resubmits it for less; the approver approves it; the held item is released
  expect((await A.post(`/inventory/material-requisition/${mrId}/rejected-lines`, { lines: [{ lineId: await lineId('Ink'), action: 'resubmit', quantity: 8 }] })).status).toBe(200);
  expect((await get()).rejectedOpen).toBe(0);
  expect((await decide({ Ink: { decision: 'approved' }, Tape: { decision: 'approved' } })).status).toBe(200);
  expect((await sendForRfq('Ink', 'Tape')).status).toBe(200);
  await expectPlan({ Ink: { toRfq: 8 }, Tape: { toRfq: 20 } }, '4 Ink resubmitted + approved, Tape released');

  // 5. RFQ-1 for Board + Glue to two suppliers; a third added after sending (no supplier selected yet)
  const rfq1 = await newRfq([['Board', 100], ['Glue', 30]], [s1, s2]);
  await expectPlan({ Board: { toRfq: 0, rfq: 100 }, Glue: { toRfq: 0, rfq: 30 } }, '5 RFQ-1 made');
  // More than the MR still needs: refused
  expect((await A.post('/inventory/rfq', { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Board', quantity: 1, unit: 'Nos', mrItemIndex: indexOf('Board') }] })).status).toBe(400);
  await A.ok.post(`/inventory/rfq/${idOf(rfq1)}/send`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/rfq/${idOf(rfq1)}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' });
  expect((await getRfq(rfq1)).suppliers.filter((s) => s.responseStatus === 'pending')).toHaveLength(3);

  // 6. Quotes from two of three; a split award; undone (no PO yet); selected again
  const q1 = await quote(rfq1, s1, [['Board', 100, 9], ['Glue', 30, 4]]);
  const q2 = await quote(rfq1, s2, [['Board', 100, 8], ['Glue', 30, 5]]);
  const boardIdx = rfq1.items.findIndex((i) => i.itemName === 'Board');
  const glueIdx = rfq1.items.findIndex((i) => i.itemName === 'Glue');
  await A.ok.post(`/inventory/rfq/${idOf(rfq1)}/select-quote`, { awards: [
    { rfqItemIndex: boardIdx, quoteId: idOf(q1), quantity: 60 }, { rfqItemIndex: boardIdx, quoteId: idOf(q2), quantity: 40 },
    { rfqItemIndex: glueIdx, quoteId: idOf(q1), quantity: 30 },
  ], selectionReason: 'split the board' });
  expect((await getRfq(rfq1)).rfqStatus).toBe('closed');
  // A supplier is selected: no more suppliers can be added
  expect((await A.post(`/inventory/rfq/${idOf(rfq1)}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' })).status).toBe(400);
  expect((await A.post(`/inventory/rfq/${idOf(rfq1)}/undo-selection`, { reason: 'supplier two will do all the board' })).status).toBe(200);
  const reopened = await getRfq(rfq1);
  expect(reopened.awards).toEqual([]);
  expect(reopened.rfqStatus).toBe('partially_received'); // the third supplier has not answered
  await A.ok.post(`/inventory/rfq/${idOf(rfq1)}/select-quote`, { awards: [
    { rfqItemIndex: boardIdx, quoteId: idOf(q2), quantity: 100 }, { rfqItemIndex: glueIdx, quoteId: idOf(q1), quantity: 30 },
  ], selectionReason: 'cheapest per item' });
  await expectPlan({ Board: { rfq: 100, po: 0 }, Glue: { rfq: 30, po: 0 } }, '6 selected again');

  // 7. Send for PO: one draft PO per supplier, without a number
  const made = await A.ok.post(`/inventory/rfq/${idOf(rfq1)}/generate-po`);
  expect(made.purchaseOrders).toHaveLength(2);
  expect(made.purchaseOrders.map((p) => p.poNumber)).toEqual([undefined, undefined]);
  expect((await getRfq(rfq1)).rfqStatus).toBe('po_generated');
  await expectPlan({ Board: { rfq: 0, po: 100, toRfq: 0 }, Glue: { rfq: 0, po: 30, toRfq: 0 } }, '7 sent for PO');
  // Undo selection now: refused (POs exist), naming them
  const late = await A.post(`/inventory/rfq/${idOf(rfq1)}/undo-selection`, { reason: 'too late for this' });
  expect(late.status).toBe(400);
  expect(late.body.message).toBe(`2 draft POs were already made from ${rfq1.rfqNumber}: the selection can no longer be undone. Delete or cancel them first.`);
  const boardPo = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(s2));
  const gluePo = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(s1));

  // 8. Send to supplier: a required field empty (mode of transport) → refused, no number used; filled → sent, numbered
  const refused = await RAW.post(`/inventory/purchase-order/${idOf(boardPo)}/send-to-vendor`, { sendVia: 'manual' });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toBe('Fill in first: Mode of transport.');
  expect((await getPo(boardPo)).poNumber).toBeUndefined();
  await A.ok.put(`/inventory/purchase-order/${idOf(boardPo)}`, { modeOfTransport: 'road' });
  await A.ok.post(`/inventory/purchase-order/${idOf(boardPo)}/send-to-vendor`, { sendVia: 'manual' });
  const sentBoardPo = await getPo(boardPo);
  expect(sentBoardPo).toMatchObject({ poStatus: 'sent_to_vendor' });
  expect(sentBoardPo.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  const stats = await A.ok.get('/inventory/purchase-order/stats');
  expect(stats.views.sent).toBeGreaterThanOrEqual(1);
  expect(stats.views.draft).toBeGreaterThanOrEqual(1);
  await expectPlan({ Board: { po: 100 }, Glue: { po: 30 } }, '8 Board PO sent');

  // ================================================================== BACKWARD
  // 9. The sent PO on hold (client payment pending) → resumed → cancelled (supplier backed out): its award is open
  await A.ok.post(`/inventory/purchase-order/${idOf(boardPo)}/hold`, { reason: 'client payment pending' });
  expect((await A.post(`/inventory/purchase-order/${idOf(boardPo)}/cancel`, { reason: 'x' })).status).toBe(400);
  await A.ok.post(`/inventory/purchase-order/${idOf(boardPo)}/resume`, {});
  await A.ok.post(`/inventory/purchase-order/${idOf(boardPo)}/cancel`, { reason: 'supplier two backed out' });
  expect((await getRfq(rfq1)).rfqStatus).toBe('closed');
  await expectPlan({ Board: { po: 0 }, Glue: { po: 30 } }, '9 Board PO cancelled');
  // Undo selection: still refused (Glue's draft PO is open)
  expect((await A.post(`/inventory/rfq/${idOf(rfq1)}/undo-selection`, { reason: 'choose again please' })).body.message).toMatch(/^a draft PO was already made from RFQ-\d{4}-\d{4}/);
  // Released to a new RFQ: Board can be bought again
  expect((await A.post(`/inventory/rfq/${idOf(rfq1)}/drop-award`, { purchaseOrderId: idOf(boardPo), reason: 'buy the board on a new RFQ' })).status).toBe(200);
  await expectPlan({ Board: { po: 0, rfq: 0, toRfq: 100 }, Glue: { po: 30 } }, '9 Board released');

  // 10. RFQ-2 for Tape + Ink + Foil → quote → selected → Send for PO (draft)
  const rfq2 = await newRfq([['Tape', 20], ['Ink', 8], ['Foil', 5]], [s3]);
  await A.ok.post(`/inventory/rfq/${idOf(rfq2)}/send`, { sendVia: 'manual' });
  const q3 = await quote(rfq2, s3, [['Tape', 20, 2], ['Ink', 8, 50], ['Foil', 5, 30]]);
  await A.ok.post(`/inventory/rfq/${idOf(rfq2)}/select-quote`, { quoteId: idOf(q3), selectionReason: 'only quote' });
  const made2 = await A.ok.post(`/inventory/rfq/${idOf(rfq2)}/generate-po`);
  const draft2 = made2.purchaseOrders[0];
  await expectPlan({ Tape: { po: 20, rfq: 0 }, Ink: { po: 8 }, Foil: { po: 5 } }, '10 RFQ-2 sent for PO');

  // 11. Back one stage at a time: delete the draft PO → the award is open → Undo selection → cancel RFQ-2
  expect((await A.post(`/inventory/rfq/${idOf(rfq2)}/cancel`, { reason: 'wrong supplier list' })).status).toBe(400); // a PO exists
  await A.ok.delete(`/inventory/purchase-order/${idOf(draft2)}`);
  await expectPlan({ Tape: { po: 0, rfq: 20 }, Ink: { po: 0, rfq: 8 }, Foil: { po: 0, rfq: 5 } }, '11 draft PO deleted');
  expect((await A.post(`/inventory/rfq/${idOf(rfq2)}/undo-selection`, { reason: 'compare again first' })).status).toBe(200);
  expect((await getRfq(rfq2)).rfqStatus).toBe('all_received');
  // Send back while the item is in an open RFQ: refused, naming it
  const tooEarly = await A.post(`/inventory/material-requisition/${mrId}/send-back`, { lineIds: [await lineId('Foil')], reason: 'foil not needed now' });
  expect(tooEarly.status).toBe(400);
  expect(tooEarly.body.message).toMatch(new RegExp(rfq2.rfqNumber));
  await A.ok.post(`/inventory/rfq/${idOf(rfq2)}/cancel`, { reason: 'wrong supplier list' });
  await expectPlan({ Tape: { rfq: 0, toRfq: 20 }, Ink: { rfq: 0, toRfq: 8 }, Foil: { rfq: 0, toRfq: 5 } }, '11 RFQ-2 cancelled');

  // 12. Foil sent back to Review by the buyer → the approver rejects it → the requester accepts the rejection
  expect((await A.post(`/inventory/material-requisition/${mrId}/send-back`, { lineIds: [await lineId('Foil')], reason: 'foil not needed now' })).status).toBe(200);
  expect((await line('Foil')).review).toMatchObject({ decision: 'pending', sentBack: true });
  await expectPlan({ Foil: { toBuy: 0, toRfq: 0 } }, '12 Foil sent back');
  expect((await decide({ Foil: { decision: 'rejected', reason: 'design changed, no foil' } })).status).toBe(200);
  expect((await get()).rejectedOpen).toBe(1);
  expect((await A.post(`/inventory/material-requisition/${mrId}/rejected-lines`, { lines: [{ lineId: await lineId('Foil'), action: 'accept' }] })).status).toBe(200);
  const foil = await line('Foil');
  expect(foil.review).toMatchObject({ decision: 'rejected', rejectionAccepted: true });
  // The item's log starts at its first send back / rejection (plain approvals are in the MR's review history)
  expect(foil.rejectionLog.map((e) => e.event)).toEqual(['sent_back', 'rejected', 'accepted']);
  expect((await get()).rejectedOpen).toBe(0);

  // Where everything stands at the end: Board and Tape / Ink to buy again, Glue on its draft PO, Foil dropped
  await expectPlan({
    Board: { toRfq: 100, rfq: 0, po: 0 }, Glue: { po: 30, toRfq: 0 }, Tape: { toRfq: 20 }, Ink: { toRfq: 8 }, Foil: { toBuy: 0, toRfq: 0, po: 0 },
  }, '12 end');
  expect((await getPo(gluePo)).poStatus).toBe('draft');
});
