/**
 * Money / procurement flows through the HTTP API, forward and backward, each scenario on its own documents.
 * After every state change the invariants are checked (expectConsistent) and the figures the step should have
 * moved are asserted explicitly (MR plan, PO lines, money totals, document statuses):
 *   1. RFQ split award over two suppliers; PO cancel → fallback re-award / drop award; quotation expiry;
 *      a split award with one expired quotation; a debit note: a new re-order MR, the old MR and RFQ left unedited (#16)
 *   2. one PO line serving several MRs (sources): shares of ordered / received / closed short / debited, undone
 *   3. supplier terms: rate contract sets the rate, MOQ / pack size, expired contract
 *   4. debit note full life: partial + final settlement, over-settlement, dispute, settlement race
 *   5. concurrency on procurement documents
 *   6. supplier portals: RFQ quotation link and purchase-return link
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { VendorQuote, VendorRFQ, PurchaseOrder, MaterialRequisition } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
const idOf = (v) => String(v?._id || v);
let buyer; let approver; let A; let B; let bin;
let seq = 0;

const makeSupplier = async (name, extra = {}) => {
  seq += 1;
  return Supplier.create({ supplierName: `${name} ${seq}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, ...extra });
};
const approvedMr = async (itemName, quantity, unit = 'Kg') => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return mr;
};
const planOf = async (mrId) => (await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items[0];
const mrLine = async (mrId) => (await A.ok.get(`/inventory/material-requisition/${mrId}`)).items[0];
const getPo = (id) => A.ok.get(`/inventory/purchase-order/${id}`);
const getRfq = (id) => A.ok.get(`/inventory/rfq/${id}`);
const sendRfq = (id) => A.ok.post(`/inventory/rfq/${id}/send`, { sendVia: 'manual' });
const quote = async (rfqId, supplier, items, extra = {}) => {
  const made = await A.ok.post(`/inventory/rfq/${rfqId}/quote`, { supplier: idOf(supplier), validUntil: day(30), items, ...extra });
  return made.quote;
};
const submitAndSend = async (poId) => {
  await A.ok.post(`/inventory/purchase-order/${poId}/submit`);
  await A.ok.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
};
/** Direct PO for one line, submitted and sent (auto-approved under the limit) */
const sentPo = async ({ supplier, mr, itemName, quantity, rate = 10, unit = 'Kg', extraLine = {}, extra = {} }) => {
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), ...(mr ? { materialRequisition: mr._id } : {}), expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName, quantity, unit, rate, ...(mr ? { mrItemIndex: 0 } : {}), ...extraLine }], ...extra,
  });
  await submitAndSend(po._id);
  return po;
};
const receive = async (po, { quantity, batch, qc = {}, line = 0 }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: line, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity, ...qc }] });  // QC posts to stock in the same action
  return grn;
};
const openReturnOf = async (grnId) => listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grnId}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
const entryOf = (rfq, supplier) => rfq.suppliers.find((s) => idOf(s.supplier) === idOf(supplier));
const tokenOf = (url) => String(url).split('/').pop();

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer); B = api(approver);
  bin = await fx.location();
});

// ---------------------------------------------------------------------------------------------------------------
describe('1. RFQ split award across two suppliers', () => {
  test('60 / 40 split, over-awards refused; cancel B → open 40 → re-award to A → cancel → drop award → new RFQ', async () => {
    const sA = await makeSupplier('Award A');
    const sB = await makeSupplier('Award B');
    const mr = await approvedMr('Duplex board 300', 100);
    const rfq = await A.ok.post('/inventory/rfq', {
      materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sA) }, { supplier: idOf(sB) }],
      items: [{ itemType: 'other', itemName: 'Duplex board 300', quantity: 100, unit: 'Kg', mrItemIndex: 0 }],
    });
    await sendRfq(rfq._id);
    const qA = await quote(rfq._id, sA, [{ rfqItemIndex: 0, itemName: 'Duplex board 300', quotedQty: 100, unit: 'Kg', rate: 10 }]);
    expect((await getRfq(rfq._id)).rfqStatus).toBe('partially_received');
    const qB = await quote(rfq._id, sB, [{ rfqItemIndex: 0, itemName: 'Duplex board 300', quotedQty: 50, unit: 'Kg', rate: 9 }]);
    expect((await getRfq(rfq._id)).rfqStatus).toBe('all_received');
    // A second quote from the same supplier through the staff route is refused (it is revised, not duplicated)
    expect((await A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(sB), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Duplex board 300', quotedQty: 50, unit: 'Kg', rate: 8 }] })).status).toBe(400);
    expect(await planOf(mr._id)).toMatchObject({ need: 100, rfqQty: 100, toRfq: 0, onOrder: 0 });

    // Over-awards: more than the RFQ line, more than a quotation offered, the same quotation twice
    const over = await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(qA), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(qB), quantity: 50 }] });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/add up to 110/);
    const beyondQuote = await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(qB), quantity: 60 }] });
    expect(beyondQuote.status).toBe(400);
    expect(beyondQuote.body.message).toMatch(/quoted 50/);
    const twice = await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(qA), quantity: 30 }, { rfqItemIndex: 0, quoteId: idOf(qA), quantity: 30 }] });
    expect(twice.status).toBe(400);
    expect((await getRfq(rfq._id)).rfqStatus).toBe('all_received');

    const awarded = await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(qA), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(qB), quantity: 40 }], selectionReason: 'B cheaper but only 50 in stock' });
    expect(awarded.rfqStatus).toBe('closed');
    expect(awarded.awards.map((a) => a.quantity).sort()).toEqual([40, 60]);
    expect((await VendorQuote.findById(qA._id).lean()).quoteStatus).toBe('selected');
    expect((await VendorQuote.findById(qB._id).lean()).quoteStatus).toBe('selected');
    expect(await planOf(mr._id)).toMatchObject({ rfqQty: 100, toRfq: 0, onOrder: 0 });
    // Selecting again on a closed RFQ is refused
    expect((await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) })).status).toBe(400);
    await expectConsistent('split awarded');
    // Activity names each supplier's share, not only the first one
    const feed = await require('../../modules/inventory/services/activity.service').buildRFQ(rfq._id);
    const chose = feed.find((e) => e.type === 'selected');
    expect(chose.text).toBe(`split the order: ${sA.supplierName} 60 Kg, ${sB.supplierName} 40 Kg`);
    expect(chose.comment).toBe('B cheaper but only 50 in stock');

    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(made.purchaseOrders).toHaveLength(2);
    const poA = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(sA));
    const poB = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(sB));
    // The MR's Activity names both orders; the line counters they moved are not shown as an "Items" edit
    const mrFeed = await require('../../modules/inventory/services/activity.service').buildMR(mr._id);
    // Drafts have no PO number yet (it is given on submit)
    expect([poA.poNumber, poB.poNumber]).toEqual([undefined, undefined]);
    expect(mrFeed.filter((e) => e.type === 'po').map((e) => e.text)).toEqual(['made a draft PO (not ordered yet)', 'made a draft PO (not ordered yet)']);
    expect(mrFeed.some((e) => e.type === 'field_change' && e.change?.field === 'items')).toBe(false);
    expect(poA.items[0]).toMatchObject({ quantity: 60, rate: 10 });
    expect(poA).toMatchObject({ subtotal: 600, totalAmount: 600, poStatus: 'draft' });
    expect(poB.items[0]).toMatchObject({ quantity: 40, rate: 9 });
    expect(poB).toMatchObject({ subtotal: 360, totalAmount: 360 });
    expect((await getRfq(rfq._id)).rfqStatus).toBe('po_generated');
    expect((await mrLine(mr._id)).poQty).toBe(100);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 100, rfqQty: 0, toRfq: 0 });
    // A PO from an RFQ cannot order more than the award, nor take another rate
    const poAFull = await getPo(poA._id);
    expect((await A.put(`/inventory/purchase-order/${poA._id}`, { items: [{ ...lineOf(poAFull.items[0]), quantity: 61 }], __v: poAFull.__v })).status).toBe(400);
    expect((await A.put(`/inventory/purchase-order/${poA._id}`, { items: [{ ...lineOf(poAFull.items[0]), rate: 11 }], __v: poAFull.__v })).status).toBe(400);
    await expectConsistent('two POs generated');
    await submitAndSend(poA._id);
    await submitAndSend(poB._id);

    // B cannot deliver: its PO is cancelled → the 40 is open on the RFQ again (not lost, not double counted)
    await A.ok.post(`/inventory/purchase-order/${poB._id}/cancel`, { reason: 'supplier B out of stock' });
    expect((await mrLine(mr._id)).poQty).toBe(60);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 40, toRfq: 0 });
    let fresh = await getRfq(rfq._id);
    expect(fresh.rfqStatus).toBe('closed');
    expect(fresh.awards.find((a) => !a.purchaseOrder)).toMatchObject({ quantity: 40 });
    // The RFQ still has A's live PO: it cannot be cancelled
    expect((await A.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'x' })).status).toBe(400);
    await expectConsistent('PO B cancelled');

    const options = await A.ok.get(`/inventory/rfq/${rfq._id}/fallback-options`, { purchaseOrderId: idOf(poB) });
    expect(options.open).toEqual([expect.objectContaining({ rfqItemIndex: 0, quantity: 40 })]);
    expect(options.options).toHaveLength(1);
    expect(options.options[0]).toMatchObject({ quoteId: idOf(qA), complete: true, enough: true, total: 400 });
    expect(options.options[0].lines[0]).toMatchObject({ held: 60, quotedQty: 100 });
    // Re-award to the same (cancelled) supplier is refused
    const same = await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poB), quoteId: idOf(qB), reason: 'try B again' });
    expect(same.status).toBe(400);
    const reawarded = await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poB), quoteId: idOf(qA), reason: 'A can supply the rest' });
    expect(reawarded.rfqStatus).toBe('closed');
    // The quotation that lost its only award is no longer "selected"; A holds both awards
    expect((await VendorQuote.findById(qB._id).lean()).quoteStatus).toBe('rejected');
    expect((await VendorQuote.findById(qA._id).lean()).quoteStatus).toBe('selected');
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 40, toRfq: 0 });
    // A second re-award of the same quantity finds nothing open
    expect((await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poB), quoteId: idOf(qA), reason: 'twice by mistake' })).status).toBe(400);

    const second = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(second.purchaseOrders).toHaveLength(1);
    const poA2 = second.purchaseOrders[0];
    expect(idOf(poA2.supplier)).toBe(idOf(sA));
    expect(poA2.items[0]).toMatchObject({ quantity: 40, rate: 10 });
    expect(poA2.totalAmount).toBe(400);
    expect((await getRfq(rfq._id)).rfqStatus).toBe('po_generated');
    expect((await mrLine(mr._id)).poQty).toBe(100);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 100, rfqQty: 0, toRfq: 0 });
    await expectConsistent('re-awarded PO made');

    // The second PO is cancelled too; nobody on this RFQ takes the 40 → released to a new RFQ
    await submitAndSend(poA2._id);
    await A.ok.post(`/inventory/purchase-order/${poA2._id}/cancel`, { reason: 'A cannot do the second lot' });
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 40, toRfq: 0 });
    // Back to A (the supplier whose PO was just cancelled) is refused
    expect((await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poA2), quoteId: idOf(qA), reason: 'A again please' })).status).toBe(400);
    const dropped = await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(poA2), reason: 'new tender for the rest' });
    expect(dropped.rfqStatus).toBe('po_generated');
    expect(dropped.awards).toHaveLength(1);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 0, toRfq: 40 });
    expect((await A.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(poA2), reason: 'nothing left to drop' })).status).toBe(400);
    await expectConsistent('award dropped');

    // The released 40 can go to a new RFQ; 41 cannot
    const tooMuch = await A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sB) }], items: [{ itemType: 'other', itemName: 'Duplex board 300', quantity: 41, unit: 'Kg', mrItemIndex: 0 }] });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/only 40 Kg still needs an RFQ/);
    await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sB) }], items: [{ itemType: 'other', itemName: 'Duplex board 300', quantity: 40, unit: 'Kg', mrItemIndex: 0 }] });
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 40, toRfq: 0 });
    await expectConsistent('new RFQ for the rest');
  });

  test('quotation expiry: an expired quotation is not awarded nor converted; extend, or re-award to the runner-up', async () => {
    const sC = await makeSupplier('Expiry C');
    const sD = await makeSupplier('Expiry D');
    const mr = await approvedMr('Kraft liner 150', 50);
    const rfq = await A.ok.post('/inventory/rfq', {
      materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sC) }, { supplier: idOf(sD) }],
      items: [{ itemType: 'other', itemName: 'Kraft liner 150', quantity: 50, unit: 'Kg', mrItemIndex: 0 }],
    });
    await sendRfq(rfq._id);
    const qC = await quote(rfq._id, sC, [{ rfqItemIndex: 0, itemName: 'Kraft liner 150', quotedQty: 50, unit: 'Kg', rate: 20 }]);
    const qD = await quote(rfq._id, sD, [{ rfqItemIndex: 0, itemName: 'Kraft liner 150', quotedQty: 50, unit: 'Kg', rate: 22 }]);
    const expire = (q) => VendorQuote.updateOne({ _id: q._id }, { $set: { validUntil: new Date(Date.now() - 3 * 864e5) } });

    await expire(qC);
    const expiredAward = await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qC) });
    expect(expiredAward.status).toBe(400);
    expect(expiredAward.body.message).toMatch(/expired/);
    // Extension recorded by the buyer: needs a note; a date before the current validity is refused
    expect((await A.post(`/inventory/rfq/${rfq._id}/quotes/${qC._id}/extend`, { validUntil: day(10), note: 'ok' })).status).toBe(400);
    const extended = await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${qC._id}/extend`, { validUntil: day(10), note: 'confirmed by phone with Mehul' });
    expect(new Date(extended.validUntil) > new Date()).toBe(true);
    expect(extended.validityHistory).toHaveLength(1);
    expect((await A.post(`/inventory/rfq/${rfq._id}/quotes/${qC._id}/extend`, { validUntil: day(9), note: 'shorter by mistake' })).status).toBe(400);
    // Asking the supplier by email needs SMTP: refused with a clear message, nothing changes
    const ask = await A.post(`/inventory/rfq/${rfq._id}/quotes/${qC._id}/request-extension`, { reason: 'please hold the price' });
    expect(ask.status).toBe(400);

    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qC), selectionReason: 'cheapest' });
    expect((await VendorQuote.findById(qD._id).lean()).quoteStatus).toBe('rejected');
    // It expires between the award and Create PO: no PO, nothing on order
    await expire(qC);
    const blocked = await A.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/expired/);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id })).toBe(0);
    expect((await mrLine(mr._id)).poQty).toBe(0);
    expect(await planOf(mr._id)).toMatchObject({ rfqQty: 50, onOrder: 0, toRfq: 0 });

    const options = await A.ok.get(`/inventory/rfq/${rfq._id}/fallback-options`, { fromQuoteId: idOf(qC) });
    expect(options.options).toEqual([expect.objectContaining({ quoteId: idOf(qD), enough: true, expired: false, total: 1100 })]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { fromQuoteId: idOf(qC), quoteId: idOf(qD), reason: 'C expired, D holds its price' });
    expect((await VendorQuote.findById(qC._id).lean()).quoteStatus).toBe('rejected');
    expect((await VendorQuote.findById(qD._id).lean()).quoteStatus).toBe('selected');
    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(made.purchaseOrders).toHaveLength(1);
    expect(idOf(made.purchaseOrder.supplier)).toBe(idOf(sD));
    expect(made.purchaseOrder.items[0]).toMatchObject({ quantity: 50, rate: 22 });
    expect(made.purchaseOrder.totalAmount).toBe(1100);
    expect((await mrLine(mr._id)).poQty).toBe(50);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 50, rfqQty: 0, toRfq: 0 });
    await expectConsistent('runner-up ordered after expiry');
  });
});

describe('1b. split award edge cases', () => {
  test('one supplier of a split award expired: only the other PO is made; extended later, the second PO follows; re-award beyond a quotation refused', async () => {
    const sA = await makeSupplier('Partial A');
    const sB = await makeSupplier('Partial B');
    const mr = await approvedMr('Grey board 400', 100);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sA) }, { supplier: idOf(sB) }], items: [{ itemType: 'other', itemName: 'Grey board 400', quantity: 100, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    const qA = await quote(rfq._id, sA, [{ rfqItemIndex: 0, itemName: 'Grey board 400', quotedQty: 60, unit: 'Kg', rate: 10 }], { freightCharges: 120 });
    const qB = await quote(rfq._id, sB, [{ rfqItemIndex: 0, itemName: 'Grey board 400', quotedQty: 50, unit: 'Kg', rate: 12 }], { freightCharges: 100 });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(qA), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(qB), quantity: 40 }] });
    await VendorQuote.updateOne({ _id: qB._id }, { $set: { validUntil: new Date(Date.now() - 2 * 864e5) } });
    const first = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(first.purchaseOrders).toHaveLength(1);
    expect(first.skipped).toEqual([expect.objectContaining({ quoteId: idOf(qB) })]);
    // A's whole quotation is ordered, so all its freight is on its PO: 600 + 120
    expect(first.purchaseOrder).toMatchObject({ subtotal: 600, freightCharges: 120, totalAmount: 720 });
    let fresh = await getRfq(rfq._id);
    expect(fresh).toMatchObject({ rfqStatus: 'closed', purchaseOrderGenerated: false });
    expect((await mrLine(mr._id)).poQty).toBe(60);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 60, rfqQty: 40, toRfq: 0 });
    await expectConsistent('partial generate');
    // Converting again while B is still expired makes nothing and changes nothing
    expect((await A.post(`/inventory/rfq/${rfq._id}/generate-po`)).status).toBe(400);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1 })).toBe(1);
    // A re-award of B's open 40 to A is refused: A quoted only 60 and holds 60
    const beyond = await A.post(`/inventory/rfq/${rfq._id}/reaward`, { fromQuoteId: idOf(qB), quoteId: idOf(qA), reason: 'A to take it all' });
    expect(beyond.status).toBe(400);
    expect(beyond.body.message).toMatch(/cannot take 100/);
    await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${qB._id}/extend`, { validUntil: day(10), note: 'B confirmed by email today' });
    const second = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(second.purchaseOrders).toHaveLength(1);
    expect(second.purchaseOrder.items[0]).toMatchObject({ quantity: 40, rate: 12 });
    // B's quotation (50 × 12 = 600, freight 100) is ordered for 480 of it: 80% of the freight comes on the PO
    expect(second.purchaseOrder).toMatchObject({ subtotal: 480, freightCharges: 80, totalAmount: 560 });
    fresh = await getRfq(rfq._id);
    expect(fresh).toMatchObject({ rfqStatus: 'po_generated', purchaseOrderGenerated: true });
    expect(fresh.purchaseOrders).toHaveLength(2);
    expect((await mrLine(mr._id)).poQty).toBe(100);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 100, rfqQty: 0, toRfq: 0 });
    await expectConsistent('second PO after extension');
  });

  test('an advance purchase completes when its goods are received and opens again when the receipt is cancelled', async () => {
    const s1 = await makeSupplier('Receipt status');
    const mr = await approvedMr('Liner board 200', 20);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Liner board 200', quantity: 20, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    // 15 days' lead time: the PO arrives 5 days after the MR's "Required by" (day 10)
    const q = await quote(rfq._id, s1, [{ rfqItemIndex: 0, itemName: 'Liner board 200', quotedQty: 20, unit: 'Kg', rate: 9, deliveryDays: 15 }]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await submitAndSend(po._id);
    const late = (await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`)).summary.latePos;
    // Days late in India time, from the PO's date and the MR's "Required by" (whatever the hour the test runs)
    const istDay = (d) => Math.floor((new Date(d).getTime() + 5.5 * 36e5) / 864e5);
    const sent = await getPo(po._id);
    const mrDoc = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    const expectedLate = istDay(sent.expectedDeliveryDate) - istDay(mrDoc.requiredDate);
    expect(expectedLate).toBeGreaterThan(0);
    expect(sent.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
    expect(late).toEqual([expect.objectContaining({ poNumber: sent.poNumber, daysLate: expectedLate })]);
    const status = async () => (await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus;
    // Refused receipts (more than ordered) do not use up GRN numbers: the next GRN takes the next number
    const tryOver = () => A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: String(bin._id) }] });
    expect((await tryOver()).status).toBe(400);
    const part = await receive(po, { quantity: 12, batch: 'LB1' });
    expect(await status()).toBe('approved');
    expect((await tryOver()).status).toBe(400);
    expect((await tryOver()).status).toBe(400);
    // The GRN shows what its goods are worth in stock (no freight on this PO: the rate itself)
    expect((await A.ok.get(`/inventory/grn/${part._id}`)).stockValue).toEqual({ lines: [expect.objectContaining({ quantity: 12, rate: 9, value: 108 })], total: 108 });
    const rest = await receive(po, { quantity: 8, batch: 'LB2' });
    expect(await status()).toBe('fulfilled');
    const seq = (n) => Number(String(n).split('-').pop());
    expect(seq(rest.grnNumber)).toBe(seq(part.grnNumber) + 1);
    // Nothing is late any more once everything arrived
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`)).summary.latePos).toEqual([]);
    // Cancelling a receipt takes the goods back: the MR is open again, and complete again when they come
    await A.ok.post(`/inventory/grn/${rest._id}/cancel`, { reason: 'wrong lot booked, test' });
    expect(await status()).toBe('approved');
    await receive(po, { quantity: 8, batch: 'LB3' });
    expect(await status()).toBe('fulfilled');
    expect(part).toBeTruthy();
    await expectConsistent('advance purchase received, cancelled, received again');
  });

  test('debit note: the re-order MR goes to review, then a new RFQ carries the old runner-up quote and invites a new vendor; the debit note can then no longer be withdrawn', async () => {
    const sA = await makeSupplier('Handover A');
    const sB = await makeSupplier('Handover B');
    const sC = await makeSupplier('Handover C new');
    const mr = await approvedMr('White board 350', 100);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sA) }, { supplier: idOf(sB) }], items: [{ itemType: 'other', itemName: 'White board 350', quantity: 100, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    const qA = await quote(rfq._id, sA, [{ rfqItemIndex: 0, itemName: 'White board 350', quotedQty: 100, unit: 'Kg', rate: 10 }]);
    const qB = await quote(rfq._id, sB, [{ rfqItemIndex: 0, itemName: 'White board 350', quotedQty: 100, unit: 'Kg', rate: 11 }]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) });
    const { purchaseOrder: poA } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await submitAndSend(poA._id);
    const grn = await receive(poA, { quantity: 100, batch: 'WB1', qc: { acceptedQty: 90, rejectedQty: 10, rejectionReasonCode: 'physical_damage' } });
    const pr = await openReturnOf(grn._id);
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const urgentId = idOf(decided.urgentRequisition);
    const dnId = idOf(decided.debitNote);
    expect((await A.ok.get(`/inventory/debit-note/${dnId}`)).totalAmount).toBe(100);
    expect((await getPo(poA._id)).items[0]).toMatchObject({ receivedQty: 90, shortClosedQty: 10, pendingQty: 0 });
    // The original MR is not edited (global-ERP rule): nothing stored on it; the new MR covers the 10 (worked out)
    const original = await mrLine(mr._id);
    expect(original).toMatchObject({ quantity: 100, poQty: 90, replacedQty: 10 });
    expect(original.reorderedQty || 0).toBe(0);
    // The original advance purchase got all it still buys (90 received, the new MR covers 10): complete ("Received")
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('fulfilled');
    // The re-order MR goes to review like any MR (setting reorder_mr_auto_approve off by default)
    expect((await A.ok.get(`/inventory/material-requisition/${urgentId}`)).mrStatus).toBe('pending_approval');
    await B.ok.post(`/inventory/material-requisition/${urgentId}/approve`, { comment: 'buy the 10 again' });
    // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
    await B.post(`/inventory/material-requisition/${urgentId}/send-for-rfq`);
    // The old RFQ is not edited: still "PO generated", its award still the full 100 on the PO, its line still the
    // original MR's (the new MR finds it through the debit note's PO); the 10 are To RFQ on the new MR
    let fresh = await getRfq(rfq._id);
    expect(fresh.rfqStatus).toBe('po_generated');
    expect(fresh.awards.map((a) => [idOf(a.purchaseOrder), a.quantity])).toEqual([[idOf(poA), 100]]);
    expect((fresh.items[0].sources || []).filter((x) => String(x.materialRequisition) === urgentId)).toEqual([]);
    expect(await planOf(mr._id)).toMatchObject({ rfqQty: 0, toRfq: 0 });
    expect(await planOf(urgentId)).toMatchObject({ need: 10, rfqQty: 0, toRfq: 10, onOrder: 0 });
    const rfqNo = fresh.rfqNumber;
    // The screens can say where the quantity went: the re-order MR knows its origin, the original line its re-order
    const urgentPlan = await A.ok.get(`/inventory/material-requisition/${urgentId}/rfq-plan`);
    expect(urgentPlan.reorderOf).toMatchObject({ mr: { requisitionNo: mr.requisitionNo }, purchaseOrder: { poNumber: (await getPo(poA._id)).poNumber }, rfq: { rfqNumber: rfqNo } });
    expect(urgentPlan.reorderOf.debitNote.debitNoteNumber).toMatch(/^DN-/);
    const originalPlan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    expect(originalPlan.reorderOf).toBeUndefined();
    expect(originalPlan.items[0].reorders).toEqual([expect.objectContaining({ _id: urgentId, quantity: 10 })]);
    const waitingRow = (await A.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=50')).data.find((r) => String(r.materialRequisition?._id) === urgentId);
    expect(waitingRow.reorderOf.rfq.rfqNumber).toBe(rfqNo);
    await expectConsistent('debit note handover');

    // The old RFQ's quotes from the other suppliers, for what the re-order needs (the failed supplier left out)
    const sourcing = await A.ok.get(`/inventory/material-requisition/${urgentId}/shortfall-sourcing`);
    expect(sourcing).toMatchObject({ applies: true, failedPo: { poNumber: (await getPo(poA._id)).poNumber }, rfq: { rfqNumber: rfqNo } });
    expect(sourcing.options.map((o) => idOf(o.quoteId))).toEqual([idOf(qB)]);
    expect(sourcing.options[0]).toMatchObject({ enough: true, total: 110 });
    expect(await A.ok.get(`/inventory/material-requisition/${mr._id}/shortfall-sourcing`)).toEqual({ applies: false });
    // The failed supplier's quote cannot be carried over
    const carryA = await A.post('/inventory/rfq', { materialRequisition: urgentId, validUntil: day(5), suppliers: [{ supplier: idOf(sC) }], carriedQuotes: [{ fromQuote: idOf(qA) }], items: [{ itemType: 'other', itemName: 'White board 350', quantity: 10, unit: 'Kg', mrItemIndex: 0 }] });
    expect(carryA.status).toBe(400);
    // New RFQ for the re-order: B's old quote carried over, C invited as a new vendor
    const rfq2 = await A.ok.post('/inventory/rfq', { materialRequisition: urgentId, validUntil: day(5), suppliers: [{ supplier: idOf(sC) }], carriedQuotes: [{ fromQuote: idOf(qB) }], items: [{ itemType: 'other', itemName: 'White board 350', quantity: 10, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq2._id);
    let r2 = await getRfq(rfq2._id);
    expect(r2.rfqStatus).toBe('partially_received');
    expect(r2.suppliers.map((e) => [idOf(e.supplier), e.responseStatus]).sort()).toEqual([[idOf(sB), 'quoted'], [idOf(sC), 'pending']].sort());
    const carried = (await VendorQuote.find({ vendorRFQ: rfq2._id, supplier: sB._id }).lean())[0];
    expect(carried.items[0]).toMatchObject({ quotedQty: 10, rate: 11 });
    const qC = await quote(rfq2._id, sC, [{ rfqItemIndex: 0, itemName: 'White board 350', quotedQty: 10, unit: 'Kg', rate: 10.5 }]);
    r2 = await getRfq(rfq2._id);
    expect(r2.rfqStatus).toBe('all_received');
    // Compared and selected like any RFQ: the new vendor is cheaper
    await A.ok.post(`/inventory/rfq/${rfq2._id}/select-quote`, { quoteId: idOf(qC) });
    const { purchaseOrder: poC } = await A.ok.post(`/inventory/rfq/${rfq2._id}/generate-po`);
    expect(poC.items[0]).toMatchObject({ quantity: 10, rate: 10.5 });
    expect((await mrLine(urgentId)).poQty).toBe(10);
    expect(await planOf(urgentId)).toMatchObject({ onOrder: 10, rfqQty: 0, toRfq: 0 });
    expect((await getRfq(rfq._id)).rfqStatus).toBe('po_generated');
    // The debit note stays on the original PO (a claim on supplier A for that supply) and shows what replaced it
    const dnNow = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect(idOf(dnNow.purchaseOrder)).toBe(idOf(poA));
    expect(dnNow.replacement.requisition._id).toBe(urgentId);
    expect(dnNow.replacement.rfqs.map((r) => r.rfqNumber)).toEqual([r2.rfqNumber]);
    expect(dnNow.replacement.purchaseOrders).toEqual([expect.objectContaining({ _id: idOf(poC), poNumber: 'Draft PO', ordered: 10, received: 0 })]); // a draft: no number yet
    await expectConsistent('re-order bought through a new RFQ');

    // Withdrawing the debit note now would owe the 10 twice: refused, nothing changes
    await A.ok.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier disputes' });
    const refused = await A.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'cancel', reason: 'try to withdraw it' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/ordered again/);
    expect((await A.ok.get(`/inventory/debit-note/${dnId}`)).debitNoteStatus).toBe('disputed');
    expect((await getPo(poA._id)).items[0]).toMatchObject({ shortClosedQty: 10 });
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('debit_note_raised');
    await expectConsistent('withdrawal refused after the re-order was bought');
  });
});

/** A PO line as the edit form sends it back */
function lineOf(l) {
  return { _id: l._id, itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent };
}

// ---------------------------------------------------------------------------------------------------------------
describe('2. one PO line serving several MRs (sources)', () => {
  test('150 = MR1 100 + MR2 50 on one line: ordered and received shares; GRN + PO cancel give both MRs their need back', async () => {
    const supplier = await makeSupplier('Combined');
    const mr1 = await approvedMr('Art paper 130', 100);
    const mr2 = await approvedMr('Art paper 130', 50);
    const l1 = (await mrLine(mr1._id))._id;
    const l2 = (await mrLine(mr2._id))._id;
    // Sources that do not add up to the line are refused; a source asking more than its MR needs too
    const wrongSum = await A.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Art paper 130', quantity: 140, unit: 'Kg', sources: [{ materialRequisition: mr1._id, mrItemIndex: 0, quantity: 100 }, { materialRequisition: mr2._id, mrItemIndex: 0, quantity: 50 }] }] });
    expect(wrongSum.status).toBe(400);
    expect(wrongSum.body.message).toMatch(/add up to 150/);
    const tooMuch = await A.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Art paper 130', quantity: 160, unit: 'Kg', sources: [{ materialRequisition: mr1._id, mrItemIndex: 0, quantity: 100 }, { materialRequisition: mr2._id, mrItemIndex: 0, quantity: 60 }] }] });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/only 50 Kg still needs an RFQ/);

    const rfq = await A.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Art paper 130', quantity: 150, unit: 'Kg', sources: [{ materialRequisition: mr1._id, mrItemIndex: 0, quantity: 100 }, { materialRequisition: mr2._id, mrItemIndex: 0, quantity: 50 }] }] });
    const stored = await VendorRFQ.findById(rfq._id).lean();
    expect(stored.materialRequisitions.map(String).sort()).toEqual([idOf(mr1), idOf(mr2)].sort());
    expect(stored.items[0].sources.map((s) => String(s.mrItemId))).toEqual([String(l1), String(l2)]);
    expect(await planOf(mr1._id)).toMatchObject({ rfqQty: 100, toRfq: 0 });
    expect(await planOf(mr2._id)).toMatchObject({ rfqQty: 50, toRfq: 0 });
    await sendRfq(rfq._id);
    const q = await quote(rfq._id, supplier, [{ rfqItemIndex: 0, itemName: 'Art paper 130', quotedQty: 150, unit: 'Kg', rate: 80 }]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const po = made.purchaseOrder;
    expect(po.items).toHaveLength(1);
    expect(po.items[0]).toMatchObject({ quantity: 150, rate: 80 });
    expect(po.totalAmount).toBe(12000);
    expect(po.items[0].sources.map((s) => [String(s.materialRequisition), s.quantity])).toEqual([[idOf(mr1), 100], [idOf(mr2), 50]]);
    expect((await mrLine(mr1._id)).poQty).toBe(100);
    expect((await mrLine(mr2._id)).poQty).toBe(50);
    expect(await planOf(mr1._id)).toMatchObject({ onOrder: 100, rfqQty: 0, toRfq: 0 });
    expect(await planOf(mr2._id)).toMatchObject({ onOrder: 50, rfqQty: 0, toRfq: 0 });
    await expectConsistent('combined PO generated');
    await submitAndSend(po._id);

    // 120 arrive: the line fills the oldest MR first → MR1 received 100, MR2 20
    const grn = await receive(po, { quantity: 120, batch: 'AP1' });
    let fresh = await getPo(po._id);
    expect(fresh.items[0]).toMatchObject({ receivedQty: 120, pendingQty: 30 });
    expect(fresh.poStatus).toBe('partially_received');
    expect(await planOf(mr1._id)).toMatchObject({ receivedQty: 100, onOrder: 100, toRfq: 0 });
    expect(await planOf(mr2._id)).toMatchObject({ receivedQty: 20, onOrder: 50, toRfq: 0 });
    await expectConsistent('combined line partly received');

    // The receipt is cancelled, then the PO: both MRs need their whole quantity again
    await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lorry booked' });
    fresh = await getPo(po._id);
    expect(fresh.items[0]).toMatchObject({ receivedQty: 0, pendingQty: 150 });
    expect(await planOf(mr1._id)).toMatchObject({ receivedQty: 0, onOrder: 100 });
    expect(await planOf(mr2._id)).toMatchObject({ receivedQty: 0, onOrder: 50 });
    await expectConsistent('combined GRN cancelled');
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier lost the order' });
    expect((await mrLine(mr1._id)).poQty).toBe(0);
    expect((await mrLine(mr2._id)).poQty).toBe(0);
    // The award is open on the RFQ again (both MRs see it as "in RFQ"); cancelling the RFQ hands it back
    expect(await planOf(mr1._id)).toMatchObject({ onOrder: 0, rfqQty: 100, toRfq: 0 });
    expect(await planOf(mr2._id)).toMatchObject({ onOrder: 0, rfqQty: 50, toRfq: 0 });
    await A.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'retender' });
    expect(await planOf(mr1._id)).toMatchObject({ need: 100, onOrder: 0, rfqQty: 0, toRfq: 100 });
    expect(await planOf(mr2._id)).toMatchObject({ need: 50, onOrder: 0, rfqQty: 0, toRfq: 50 });
    await expectConsistent('combined PO and RFQ cancelled');
  });

  test('a debit note on a combined line is taken from the newest MR, and given back when withdrawn', async () => {
    const supplier = await makeSupplier('Combined DN');
    const mr1 = await approvedMr('Chromo 90', 100);
    const mr2 = await approvedMr('Chromo 90', 50);
    const rfq = await A.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Chromo 90', quantity: 150, unit: 'Kg', sources: [{ materialRequisition: mr1._id, mrItemIndex: 0, quantity: 100 }, { materialRequisition: mr2._id, mrItemIndex: 0, quantity: 50 }] }] });
    await sendRfq(rfq._id);
    const q = await quote(rfq._id, supplier, [{ rfqItemIndex: 0, itemName: 'Chromo 90', quotedQty: 150, unit: 'Kg', rate: 40 }]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await submitAndSend(po._id);
    const grn = await receive(po, { quantity: 150, batch: 'CH1', qc: { acceptedQty: 138, rejectedQty: 12, rejectionReasonCode: 'physical_damage' } });
    expect(await planOf(mr1._id)).toMatchObject({ receivedQty: 100 });
    expect(await planOf(mr2._id)).toMatchObject({ receivedQty: 38 });
    const pr = await openReturnOf(grn._id);
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const urgent = await A.ok.get(`/inventory/material-requisition/${idOf(decided.urgentRequisition)}`);
    // The re-order belongs to MR2 (the cut comes off the newest MR on the line)
    expect(idOf(urgent.parentRequisition)).toBe(idOf(mr2));
    expect(urgent.items[0].quantity).toBe(12);
    expect(await mrLine(mr1._id)).toMatchObject({ poQty: 100, replacedQty: 0 });
    expect(await mrLine(mr2._id)).toMatchObject({ poQty: 38, replacedQty: 12 });
    expect(await planOf(mr2._id)).toMatchObject({ need: 38, toRfq: 0 });
    expect((await A.ok.get(`/inventory/debit-note/${idOf(decided.debitNote)}`)).totalAmount).toBe(480);
    await expectConsistent('debit note on a combined line');

    await A.ok.post(`/inventory/debit-note/${idOf(decided.debitNote)}/dispute`, { reason: 'supplier disputes' });
    await A.ok.post(`/inventory/debit-note/${idOf(decided.debitNote)}/resolve-dispute`, { action: 'cancel', reason: 'joint inspection passed them' });
    expect(await mrLine(mr1._id)).toMatchObject({ poQty: 100, replacedQty: 0 });
    expect(await mrLine(mr2._id)).toMatchObject({ poQty: 50, replacedQty: 0 });
    expect((await A.ok.get(`/inventory/material-requisition/${urgent._id}`)).mrStatus).toBe('cancelled');
    expect((await getPo(po._id)).items[0]).toMatchObject({ receivedQty: 138, shortClosedQty: 0, pendingQty: 12 });
    // The RFQ line serves the two MRs as before
    const fresh = await getRfq(rfq._id);
    expect(fresh.items[0].sources.map((x) => [String(x.materialRequisition), x.quantity])).toEqual([[idOf(mr1), 100], [idOf(mr2), 50]]);
    await expectConsistent('combined debit note withdrawn');
  });

  test('the stricter invariant catches a corrupted share; a short close comes off the newest MR', async () => {
    const supplier = await makeSupplier('Invariant');
    const mr1 = await approvedMr('Maplitho 70', 30);
    const mr2 = await approvedMr('Maplitho 70', 20);
    const rfq = await A.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Maplitho 70', quantity: 50, unit: 'Kg', sources: [{ materialRequisition: mr1._id, mrItemIndex: 0, quantity: 30 }, { materialRequisition: mr2._id, mrItemIndex: 0, quantity: 20 }] }] });
    await sendRfq(rfq._id);
    const q = await quote(rfq._id, supplier, [{ rfqItemIndex: 0, itemName: 'Maplitho 70', quotedQty: 50, unit: 'Kg', rate: 60 }]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await expectConsistent('maplitho ordered');
    await MaterialRequisition.updateOne({ _id: mr2._id }, { $set: { 'items.0.poQty': 25 } });
    await expect(expectConsistent('corrupted')).rejects.toThrow();
    await MaterialRequisition.updateOne({ _id: mr2._id }, { $set: { 'items.0.poQty': 20 } });
    await expectConsistent('maplitho restored');
    // 35 arrive, the supplier closes the rest: the cut comes off the newest MR (MR2 keeps 5, needs 15 again)
    await submitAndSend(po._id);
    await receive(po, { quantity: 35, batch: 'ML1' });
    const closed = await A.ok.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(po.items[0]), qty: 15 }], reason: 'mill stopped the grade' });
    expect(closed.items[0]).toMatchObject({ receivedQty: 35, shortClosedQty: 15, pendingQty: 0 });
    expect((await mrLine(mr1._id)).poQty).toBe(30);
    expect((await mrLine(mr2._id)).poQty).toBe(5);
    expect(await planOf(mr1._id)).toMatchObject({ receivedQty: 30, toRfq: 0 });
    // The 15 is open on the RFQ again (for MR2, the MR it was cut from): "in RFQ" until dropped to a new tender
    expect(await planOf(mr2._id)).toMatchObject({ receivedQty: 5, onOrder: 5, rfqQty: 15, toRfq: 0 });
    expect(await planOf(mr1._id)).toMatchObject({ rfqQty: 0 });
    await expectConsistent('combined line closed short');
    await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'grade discontinued at this mill' });
    expect(await planOf(mr2._id)).toMatchObject({ onOrder: 5, rfqQty: 0, toRfq: 15 });
    expect(await planOf(mr1._id)).toMatchObject({ rfqQty: 0, toRfq: 0 });
    await expectConsistent('short-closed award dropped');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('3. supplier terms: rate contract, MOQ / pack size', () => {
  const contractBody = (supplier, extra = {}) => ({
    supplier: idOf(supplier), validFrom: day(-10), validTo: day(30),
    items: [{ itemType: 'ink', itemName: 'Offset ink cyan', unit: 'Kg', rate: 450, gstPercent: 12, maxQty: 100 }], ...extra,
  });
  const inkPo = (supplier, quantity, line = {}) => A.post('/inventory/purchase-order', {
    supplier: idOf(supplier), expectedDeliveryDate: day(5), items: [{ itemType: 'ink', itemName: 'Offset ink cyan', quantity, unit: 'Kg', rate: 999, gstPercent: 18, ...line }],
  });

  test('an active contract sets rate and GST on a direct PO and caps the quantity; draft / other supplier / other item refused', async () => {
    const s = await makeSupplier('Contract ink', { gstRegistrationType: 'registered', gstNo: '24ABCDE1234F1Z5' });
    const other = await makeSupplier('Other ink', { gstRegistrationType: 'registered', gstNo: '24ABCDE1234F1Z5' });
    const contract = await A.ok.post('/inventory/supplier-terms/contracts', contractBody(s));
    expect(contract.contractStatus).toBe('draft');
    const line = contract.items[0];
    const asDraft = await inkPo(s, 20, { rateContract: idOf(contract), rateContractLineId: idOf(line) });
    expect(asDraft.status).toBe(400);
    expect(asDraft.body.message).toMatch(/only an active contract/);
    await A.ok.post(`/inventory/supplier-terms/contracts/${contract._id}/activate`);
    // An active contract cannot be edited
    expect((await A.put(`/inventory/supplier-terms/contracts/${contract._id}`, contractBody(s))).status).toBe(400);

    const created = await A.ok.post('/inventory/purchase-order', { supplier: idOf(s), expectedDeliveryDate: day(5), items: [{ itemType: 'ink', itemName: 'Offset ink cyan', quantity: 20, unit: 'Kg', rate: 999, gstPercent: 18, rateContract: idOf(contract), rateContractLineId: idOf(line) }] });
    expect(created.items[0]).toMatchObject({ rate: 450, gstPercent: 12, quantity: 20 });
    // 20 × 450 = 9000, 12% GST = 1080 split CGST / SGST (same state)
    expect(created).toMatchObject({ subtotal: 9000, taxableAmount: 9000, cgstAmount: 540, sgstAmount: 540, igstAmount: 0, totalAmount: 10080 });
    let read = await A.ok.get(`/inventory/supplier-terms/contracts/${contract._id}`);
    expect(read.items[0]).toMatchObject({ releasedQty: 20, balanceQty: 80 });
    // Editing the draft PO does not get around the contract rate
    const draft = await getPo(created._id);
    const edited = await A.ok.put(`/inventory/purchase-order/${created._id}`, { items: [{ ...lineOf(draft.items[0]), rate: 300, rateContract: idOf(contract), rateContractLineId: idOf(line) }], __v: draft.__v });
    expect(edited.items[0].rate).toBe(450);
    expect(edited.totalAmount).toBe(10080);

    const over = await inkPo(s, 81, { rateContract: idOf(contract), rateContractLineId: idOf(line) });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/has 80 Kg left of 100/);
    expect((await inkPo(other, 5, { rateContract: idOf(contract), rateContractLineId: idOf(line) })).body.message).toMatch(/another supplier/);
    expect((await A.post('/inventory/purchase-order', { supplier: idOf(s), expectedDeliveryDate: day(5), items: [{ itemType: 'ink', itemName: 'Offset ink magenta', quantity: 5, unit: 'Kg', rate: 1, rateContract: idOf(contract) }] })).body.message).toMatch(/not on/);
    // The 20 on the first PO comes back to the contract when that PO is cancelled
    await submitAndSend(created._id);
    await A.ok.post(`/inventory/purchase-order/${created._id}/cancel`, { reason: 'ordered against the wrong job' });
    read = await A.ok.get(`/inventory/supplier-terms/contracts/${contract._id}`);
    expect(read.items[0]).toMatchObject({ releasedQty: 0, balanceQty: 100 });
    const full = await A.ok.post('/inventory/purchase-order', { supplier: idOf(s), expectedDeliveryDate: day(5), items: [{ itemType: 'ink', itemName: 'Offset ink cyan', quantity: 100, unit: 'Kg', rate: 1, rateContract: idOf(contract), rateContractLineId: idOf(line) }] });
    expect(full.items[0].rate).toBe(450);
    // Closed contract: no more POs on it
    await A.ok.post(`/inventory/supplier-terms/contracts/${contract._id}/close`, { reason: 'price revision due' });
    expect((await inkPo(s, 1, { rateContract: idOf(contract), rateContractLineId: idOf(line) })).body.message).toMatch(/is closed/);
    await expectConsistent('contract POs');
  });

  test('an expired contract is not applied: the line naming it is refused (no silent old rate)', async () => {
    const s = await makeSupplier('Expired contract');
    const contract = await A.ok.post('/inventory/supplier-terms/contracts', contractBody(s, { validFrom: day(-60), validTo: day(-1) }));
    await A.ok.post(`/inventory/supplier-terms/contracts/${contract._id}/activate`);
    const res = await inkPo(s, 10, { rateContract: idOf(contract), rateContractLineId: idOf(contract.items[0]) });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cannot be used today/);
    // Not started yet: refused as well
    const future = await A.ok.post('/inventory/supplier-terms/contracts', contractBody(s, { validFrom: day(5), validTo: day(40) }));
    await A.ok.post(`/inventory/supplier-terms/contracts/${future._id}/activate`);
    expect((await inkPo(s, 10, { rateContract: idOf(future), rateContractLineId: idOf(future.items[0]) })).status).toBe(400);
    // The same PO without the contract keeps the typed rate (unregistered supplier: no GST)
    const plain = await A.ok.post('/inventory/purchase-order', { supplier: idOf(s), expectedDeliveryDate: day(5), items: [{ itemType: 'ink', itemName: 'Offset ink cyan', quantity: 10, unit: 'Kg', rate: 480, gstPercent: 18 }] });
    expect(plain.items[0]).toMatchObject({ rate: 480, gstPercent: 0 });
    expect(plain.totalAmount).toBe(4800);
  });

  test('MOQ and pack size are enforced on create and edit; the terms themselves must be consistent', async () => {
    const s = await makeSupplier('Pack ink');
    const bad = await A.post('/inventory/supplier-terms/items', { supplier: idOf(s), itemType: 'ink', itemName: 'Offset ink cyan', uom: 'Kg', moq: 12, packSize: 5 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/whole number of packs/);
    await A.ok.post('/inventory/supplier-terms/items', { supplier: idOf(s), itemType: 'ink', itemName: 'Offset ink cyan', uom: 'Kg', moq: 10, packSize: 5 });
    const small = await inkPo(s, 8);
    expect(small.status).toBe(400);
    expect(small.body.message).toMatch(/minimum order is 10 Kg/);
    const odd = await inkPo(s, 12);
    expect(odd.status).toBe(400);
    expect(odd.body.message).toMatch(/packs of 5 Kg; order 10 or 15/);
    const ok = await inkPo(s, 15);
    expect(ok.status).toBeLessThan(400);
    const po = ok.body.data;
    const draft = await getPo(po._id);
    const cut = await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ ...lineOf(draft.items[0]), quantity: 13 }], __v: draft.__v });
    expect(cut.status).toBe(400);
    expect((await getPo(po._id)).items[0].quantity).toBe(15);
    // Another supplier's terms do not apply
    const free = await makeSupplier('No terms');
    expect((await inkPo(free, 3)).status).toBeLessThan(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('4. debit note full life', () => {
  /** PO 100 Kg @ 50 (18% GST, registered same-state supplier) for an MR; 60 arrive, QC rejects 10 */
  const rejectedLot = async (name) => {
    const supplier = await makeSupplier(name, { gstRegistrationType: 'registered', gstNo: '24ABCDE1234F1Z5' });
    const mr = await approvedMr(`${name} board`, 100);
    const po = await sentPo({ supplier, mr, itemName: `${name} board`, quantity: 100, rate: 50, extraLine: { gstPercent: 18 } });
    expect((await getPo(po._id)).totalAmount).toBe(5900);
    const grn = await receive(po, { quantity: 60, batch: `${name}-1`, qc: { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' } });
    const pr = await openReturnOf(grn._id);
    expect(pr).toMatchObject({ returnStatus: 'draft' });
    expect(pr.items[0].returnQty).toBe(10);
    return { supplier, mr, po, grn, pr };
  };

  test('decision → DN 590 → over-settlement refused → 200 + 390 → settled → return closed; PO line stays closed short by 10', async () => {
    const { mr, po, pr } = await rejectedLot('DN life');
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note', remarks: 'supplier agreed on the phone' });
    expect(decided.returnStatus).toBe('debit_note_raised');
    const dnId = idOf(decided.debitNote);
    let dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    // 10 × 50 = 500 taxable, 18% = 90 (CGST 45 + SGST 45)
    expect(dn).toMatchObject({ debitNoteStatus: 'accepted', subtotal: 500, cgstAmount: 45, sgstAmount: 45, igstAmount: 0, totalAmount: 590, settledAmount: 0 });
    let poLine = (await getPo(po._id)).items[0];
    expect(poLine).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
    expect(await mrLine(mr._id)).toMatchObject({ poQty: 90, replacedQty: 10 });
    // The re-order goes to review like any MR
    const urgent = await A.ok.get(`/inventory/material-requisition/${idOf(decided.urgentRequisition)}`);
    expect(urgent).toMatchObject({ mrStatus: 'pending_approval', isReorder: true });
    expect(urgent.items[0].quantity).toBe(10);
    // A second decision on the same return is refused
    expect((await A.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' })).status).toBe(409);
    await expectConsistent('debit note raised');

    const tooMuch = await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 590.01 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/exceeds pending amount \(590\)/);
    expect((await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 0 })).status).toBe(400);
    await A.ok.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 200, settledAgainst: 'Bill 77' });
    dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect(dn).toMatchObject({ debitNoteStatus: 'partially_settled', settledAmount: 200, pendingAmount: 390 });
    expect(dn.settlementHistory).toHaveLength(1);
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('debit_note_raised');
    // A partly settled debit note can no longer be disputed
    expect((await A.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'late claim' })).status).toBe(400);
    expect((await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 391 })).status).toBe(400);
    await A.ok.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 390, settledAgainst: 'Bill 78' });
    dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect(dn).toMatchObject({ debitNoteStatus: 'settled', settledAmount: 590, pendingAmount: 0 });
    expect(dn.settlementHistory.map((h) => h.amount)).toEqual([200, 390]);
    // Settled in full, goods still here: the return closes only once they are dispatched (B2)
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('debit_note_raised');
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today });
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('closed');
    expect((await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 1 })).status).toBe(400);
    poLine = (await getPo(po._id)).items[0];
    expect(poLine).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
    expect(await mrLine(mr._id)).toMatchObject({ poQty: 90, replacedQty: 10 });
    await expectConsistent('debit note settled');
  });

  test('dispute → accept → dispute → cancel: the return reopens, the PO owes the 10 again, the urgent MR is cancelled', async () => {
    const { mr, po, pr } = await rejectedLot('DN dispute');
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const dnId = idOf(decided.debitNote);
    const urgentId = idOf(decided.urgentRequisition);
    await A.ok.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier says within tolerance' });
    expect((await A.ok.get(`/inventory/debit-note/${dnId}`)).debitNoteStatus).toBe('disputed');
    // A disputed note is not settled
    expect((await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 100 })).status).toBe(400);
    expect((await A.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'cancel', reason: 'no' })).status).toBe(400);
    const accepted = await A.ok.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'accept', reason: 'photos convinced them' });
    expect(accepted.debitNoteStatus).toBe('accepted');
    expect((await getPo(po._id)).items[0]).toMatchObject({ shortClosedQty: 10, pendingQty: 40 });
    await expectConsistent('dispute accepted');

    await A.ok.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier disputes again' });
    const withdrawn = await A.ok.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'cancel', reason: 'joint inspection: goods fine' });
    expect(withdrawn.debitNoteStatus).toBe('cancelled');
    const reopened = await A.ok.get(`/inventory/purchase-return/${pr._id}`);
    expect(reopened.returnStatus).toBe('sent_to_vendor');
    expect(reopened.decision?.type).toBeFalsy();
    expect((await getPo(po._id)).items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 0, pendingQty: 50 });
    expect((await A.ok.get(`/inventory/material-requisition/${urgentId}`)).mrStatus).toBe('cancelled');
    // The urgent MR is cancelled, so it covers nothing: the original MR needs its 100 again by itself
    expect(await mrLine(mr._id)).toMatchObject({ poQty: 100, replacedQty: 0 });
    // A cancelled note is final
    expect((await A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 10 })).status).toBe(400);
    await expectConsistent('debit note withdrawn');
    // The supplier now decides replacement: the 10 stay open on the PO
    const replaced = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(7) });
    expect(replaced.returnStatus).toBe('replacement_pending');
    expect((await getPo(po._id)).items[0]).toMatchObject({ shortClosedQty: 0, pendingQty: 50 });
    await expectConsistent('replacement after the withdrawn note');
  });

  test('staff may recover freight / unloading on the debit note; an accepted note cannot be cancelled directly', async () => {
    const { pr } = await rejectedLot('DN charges');
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note', recoveredCharges: { freight: 50, unloading: 20 } });
    const dn = await A.ok.get(`/inventory/debit-note/${idOf(decided.debitNote)}`);
    // Goods 500 + 18% = 590; charges 70 at the recovered-charges GST setting (0 by default)
    expect(dn).toMatchObject({ totalAmount: 660 });
    expect(dn.items.map((l) => l.amount)).toEqual([500, 50, 20]);
    expect((await A.post(`/inventory/debit-note/${dn._id}/cancel`, { reason: 'no longer needed' })).status).toBe(400);
    await A.ok.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: 660 });
    // Settled in full, goods still here: the return closes only once they are dispatched (B2)
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('debit_note_raised');
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today });
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('closed');
    await expectConsistent('debit note with charges settled');
  });

  test('two settlements at the same moment never settle more than once', async () => {
    const { pr } = await rejectedLot('DN race');
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const dnId = idOf(decided.debitNote);
    const [r1, r2] = await Promise.all([
      A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 400 }),
      B.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 400 }),
    ]);
    expect([r1.status, r2.status].filter((s) => s < 400)).toHaveLength(1);
    let dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect(dn).toMatchObject({ settledAmount: 400, pendingAmount: 190, debitNoteStatus: 'partially_settled' });
    expect(dn.settlementHistory).toHaveLength(1);
    // Both try to settle the remaining 190: exactly one, the return closes once
    const [f1, f2] = await Promise.all([
      A.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 190 }),
      B.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 190 }),
    ]);
    expect([f1.status, f2.status].filter((s) => s < 400)).toHaveLength(1);
    dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect(dn).toMatchObject({ settledAmount: 590, pendingAmount: 0, debitNoteStatus: 'settled' });
    expect(dn.settledAmount <= dn.totalAmount).toBe(true);
    expect(dn.settlementHistory).toHaveLength(2);
    // Settled in full, goods still here: the return closes only once they are dispatched (B2)
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('debit_note_raised');
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today });
    expect((await A.ok.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe('closed');
    await expectConsistent('settlement race');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('5. concurrency on procurement documents', () => {
  const winners = (results) => results.filter((r) => r.status < 400);
  const awardedRfq = async (name, qty, suppliers) => {
    const mr = await approvedMr(name, qty);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })), items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    const quotes = [];
    for (const [i, s] of suppliers.entries()) {
      // eslint-disable-next-line no-await-in-loop
      quotes.push(await quote(rfq._id, s, [{ rfqItemIndex: 0, itemName: name, quotedQty: qty, unit: 'Kg', rate: 10 + i }]));
    }
    return { mr, rfq, quotes };
  };

  test('two Create PO on the same award: one PO, the MR ordered once', async () => {
    const s = await makeSupplier('Race PO');
    const { mr, rfq, quotes } = await awardedRfq('Race board', 30, [s]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]) });
    const results = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/generate-po`), B.post(`/inventory/rfq/${rfq._id}/generate-po`)]);
    expect(winners(results)).toHaveLength(1);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1 })).toBe(1);
    expect((await mrLine(mr._id)).poQty).toBe(30);
    expect((await getRfq(rfq._id)).purchaseOrders).toHaveLength(1);
    await expectConsistent('generate-po race');
  });

  test('two select-quote on one RFQ: one award wins, the quotations agree with it', async () => {
    const s1 = await makeSupplier('Race Sel 1');
    const s2 = await makeSupplier('Race Sel 2');
    const { mr, rfq, quotes } = await awardedRfq('Race sheet', 40, [s1, s2]);
    const results = await Promise.all([
      A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]) }),
      B.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[1]) }),
    ]);
    expect(winners(results)).toHaveLength(1);
    const fresh = await getRfq(rfq._id);
    expect(fresh.awards).toHaveLength(1);
    const winner = idOf(fresh.awards[0].quote);
    const statuses = await VendorQuote.find({ vendorRFQ: rfq._id }).lean();
    statuses.forEach((q) => expect(q.quoteStatus).toBe(idOf(q._id) === winner ? 'selected' : 'rejected'));
    expect(await planOf(mr._id)).toMatchObject({ rfqQty: 40, toRfq: 0 });
  });

  test('send-to-vendor racing an edit of the approved PO: exactly one applies, the MR follows it', async () => {
    const s = await makeSupplier('Race send');
    const mr = await approvedMr('Race ink', 50);
    const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(s), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Race ink', quantity: 50, unit: 'Kg', rate: 10, mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    const approved = await getPo(po._id);
    expect(approved.poStatus).toBe('approved');
    const results = await Promise.all([
      A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' }),
      B.put(`/inventory/purchase-order/${po._id}`, { items: [{ ...lineOf(approved.items[0]), quantity: 40, mrItemIndex: 0 }], __v: approved.__v }),
    ]);
    expect(winners(results)).toHaveLength(1);
    const fresh = await getPo(po._id);
    if (results[0].status < 400) {
      expect(fresh).toMatchObject({ poStatus: 'sent_to_vendor', docstatus: 1 });
      expect(fresh.items[0].quantity).toBe(50);
    } else {
      expect(fresh).toMatchObject({ poStatus: 'draft', docstatus: 0 });
      expect(fresh.items[0].quantity).toBe(40);
    }
    expect((await mrLine(mr._id)).poQty).toBe(fresh.items[0].quantity);
    await expectConsistent('send vs edit');
  });

  test('two direct POs for the last 20 of an MR at the same moment: only one is accepted', async () => {
    const s = await makeSupplier('Race direct');
    const mr = await approvedMr('Race glue', 20);
    const body = { supplier: idOf(s), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Race glue', quantity: 20, unit: 'Kg', rate: 5, mrItemIndex: 0 }] };
    const results = await Promise.all([A.post('/inventory/purchase-order', body), B.post('/inventory/purchase-order', body)]);
    expect(winners(results)).toHaveLength(1);
    expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id, status: 1 })).toBe(1);
    expect((await mrLine(mr._id)).poQty).toBe(20);
    await expectConsistent('direct PO race');
  });

  test('MR approve racing MR cancel: the cancel always holds, the MR never ends approved-and-cancelled', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'race' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Race tape', quantity: 5, unit: 'Pcs' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    const [approve, cancel] = await Promise.all([
      B.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approve in the race' }),
      A.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'not needed after all' }),
    ]);
    expect(cancel.status).toBeLessThan(400);
    const fresh = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    expect(fresh).toMatchObject({ mrStatus: 'cancelled', docstatus: 2 });
    // Whoever lost was told so; nothing can be bought on it
    if (approve.status >= 400) expect(fresh.approvedAt).toBeFalsy();
    const s = await makeSupplier('After race');
    expect((await A.post('/inventory/purchase-order', { supplier: idOf(s), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Race tape', quantity: 5, unit: 'Pcs', rate: 1, mrItemIndex: 0 }] })).status).toBe(400);
  });

  test('two staff entries of the same supplier quotation at once: one quotation, the other told to reload (never a 500)', async () => {
    const s1 = await makeSupplier('Race quote 1');
    const s2 = await makeSupplier('Race quote 2');
    const mr = await approvedMr('Race liner', 25);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [s1, s2].map((x) => ({ supplier: idOf(x) })), items: [{ itemType: 'other', itemName: 'Race liner', quantity: 25, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    const body = { supplier: idOf(s1), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Race liner', quotedQty: 25, unit: 'Kg', rate: 7 }] };
    const results = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/quote`, body), B.post(`/inventory/rfq/${rfq._id}/quote`, body)]);
    expect(winners(results)).toHaveLength(1);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id, supplier: s1._id, status: { $ne: 2 } })).toBe(1);
    const fresh = await getRfq(rfq._id);
    expect(fresh.rfqStatus).toBe('partially_received');
    expect(entryOf(fresh, s1)).toMatchObject({ quoteReceived: true, responseStatus: 'quoted' });
  });

  test('the same supplier link submitted twice at once: one quotation (the second is its revision)', async () => {
    const s1 = await makeSupplier('Race link');
    const mr = await approvedMr('Race kraft', 40);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Race kraft', quantity: 40, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    const fresh = await getRfq(rfq._id);
    const token = tokenOf((await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, s1)._id}/link`)).url);
    const send = (rate) => request(server).post(`/vendor-quote/api/${token}/quote`).send({ validUntil: day(20), items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 40, rate, gstPercent: 0, deliveryDays: 2 }] });
    const results = await Promise.all([send(9), send(8)]);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(winners(results).length).toBeGreaterThanOrEqual(1);
    const quotes = await VendorQuote.find({ vendorRFQ: rfq._id, supplier: s1._id, status: { $ne: 2 } }).lean();
    expect(quotes).toHaveLength(1);
    expect(quotes[0].revision).toBe(winners(results).length - 1);
    expect(idOf((await getRfq(rfq._id)).suppliers[0].quoteId)).toBe(String(quotes[0]._id));
  });

  test('two re-awards of the same open quantity to different runner-ups: one gets it', async () => {
    const [s1, s2, s3] = [await makeSupplier('Race RA 1'), await makeSupplier('Race RA 2'), await makeSupplier('Race RA 3')];
    const { mr, rfq, quotes } = await awardedRfq('Race duplex', 30, [s1, s2, s3]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier 1 cannot supply' });
    const results = await Promise.all([
      A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(quotes[1]), reason: 'second cheapest' }),
      B.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(quotes[2]), reason: 'third cheapest' }),
    ]);
    expect(winners(results)).toHaveLength(1);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    const fresh = await getRfq(rfq._id);
    expect(fresh.awards).toHaveLength(1);
    expect(fresh.awards[0]).toMatchObject({ quantity: 30 });
    const selected = (await VendorQuote.find({ vendorRFQ: rfq._id, quoteStatus: 'selected' }).lean()).map((q) => String(q._id));
    expect(selected).toEqual([idOf(fresh.awards[0].quote)]);
    expect(await planOf(mr._id)).toMatchObject({ rfqQty: 30, onOrder: 0, toRfq: 0 });
    await expectConsistent('re-award race');
  });

  test('two decisions on one purchase return at the same moment: one decision, at most one debit note', async () => {
    const s = await makeSupplier('Race return');
    const po = await sentPo({ supplier: s, itemName: 'Race foil', quantity: 30, rate: 20 });
    const grn = await receive(po, { quantity: 30, batch: 'RF1', qc: { acceptedQty: 24, rejectedQty: 6, rejectionReasonCode: 'physical_damage' } });
    const pr = await openReturnOf(grn._id);
    const results = await Promise.all([
      A.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }),
      B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(6) }),
    ]);
    expect(winners(results)).toHaveLength(1);
    const fresh = await A.ok.get(`/inventory/purchase-return/${pr._id}`);
    const dns = await fx.models.DebitNote.find({ purchaseReturn: pr._id }).lean();
    const line = (await getPo(po._id)).items[0];
    if (fresh.decision.type === 'debit_note') {
      expect(fresh.returnStatus).toBe('debit_note_raised');
      expect(dns).toHaveLength(1);
      expect(line).toMatchObject({ receivedQty: 24, shortClosedQty: 6, pendingQty: 0 });
    } else {
      expect(fresh.returnStatus).toBe('replacement_pending');
      expect(dns).toHaveLength(0);
      expect(line).toMatchObject({ receivedQty: 24, shortClosedQty: 0, pendingQty: 6 });
    }
    expect(await MaterialRequisition.countDocuments({ sourcePurchaseReturn: pr._id })).toBe(dns.length);
    await expectConsistent('decision race');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('6. supplier portals', () => {
  const portalItem = (quotedQty, rate) => ({ rfqItemIndex: 0, isAvailable: true, quotedQty, rate, gstPercent: 0, deliveryDays: 4 });
  const submit = (token, items, extra = {}) => request(server).post(`/vendor-quote/api/${token}/quote`).send({ validUntil: day(20), contactName: 'Ramesh', items, ...extra });

  test('RFQ link: over-quantity refused, submit, revise (same quotation), withdrawn / replaced / expired / ordered links refused', async () => {
    const p = await makeSupplier('Portal P');
    const q = await makeSupplier('Portal Q');
    const r = await makeSupplier('Portal R');
    const mr = await approvedMr('Portal board', 100);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [p, q, r].map((s) => ({ supplier: idOf(s) })), items: [{ itemType: 'other', itemName: 'Portal board', quantity: 100, unit: 'Kg', mrItemIndex: 0 }] });
    // No link before the RFQ is sent
    const draftRfq = await getRfq(rfq._id);
    expect((await A.get(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(draftRfq, p)._id}/link`)).status).toBe(400);
    await sendRfq(rfq._id);
    let fresh = await getRfq(rfq._id);
    const linkOf = async (s) => tokenOf((await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, s)._id}/link`)).url);
    const tP = await linkOf(p);
    const tQ = await linkOf(q);
    const tR = await linkOf(r);
    expect(tP).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const page = await request(server).get(`/vendor-quote/api/${tP}`);
    expect(page.status).toBe(200);
    expect(page.body.data.rfq.items[0]).toMatchObject({ itemName: 'Portal board', quantity: 100 });

    const over = await submit(tP, [portalItem(120, 15)]);
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/we need 100/);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(0);
    // GST must be an allowed rate (setting gst_rates): 7% is refused on the supplier's page and from staff
    const oddGst = await submit(tP, [{ ...portalItem(100, 15), gstPercent: 7 }]);
    expect(oddGst.status).toBe(400);
    expect(oddGst.body.message).toMatch(/GST 7% is not an allowed rate/);
    const staffOdd = await A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(q), validUntil: day(20), items: [{ rfqItemIndex: 0, itemName: 'Portal board', quotedQty: 100, unit: 'Kg', rate: 15, gstPercent: 7 }] });
    expect(staffOdd.status).toBe(400);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(0);
    expect((await A.ok.get('/inventory/settings/enums')).gstRates.map((r) => r.value)).toEqual([0, 0.25, 3, 5, 12, 18, 28, 40]);
    expect((await request(server).get(`/vendor-quote/api/${tP}`)).body.data.gstRates).toEqual([0, 0.25, 3, 5, 12, 18, 28, 40]);
    const first = await submit(tP, [portalItem(100, 15)], { freightCharges: 200 });
    expect(first.status).toBe(200);
    let pq = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: p._id }).lean();
    expect(pq).toMatchObject({ submittedVia: 'vendor_link', revision: 0, quoteStatus: 'received', freightCharges: 200 });
    expect(pq.items[0]).toMatchObject({ quotedQty: 100, rate: 15 });
    // The buyer's Activity line: money with two decimals; the network address kept apart (audit), not in the text
    const logged = (await getRfq(rfq._id)).communicationLog.find((l) => l.type === 'quote_submitted');
    expect(logged.detail).toBe(`Submitted quotation ${pq.quoteNumber} · total ₹1,700.00`);
    expect(logged.detail).not.toMatch(/from/);
    expect(logged.ip).toBeTruthy();
    fresh = await getRfq(rfq._id);
    expect(fresh.rfqStatus).toBe('partially_received');
    expect(entryOf(fresh, p)).toMatchObject({ responseStatus: 'quoted', quoteReceived: true, respondedVia: 'vendor_link' });
    // A revised offer replaces the first one: same quotation, next revision, new rate
    const revised = await submit(tP, [portalItem(80, 14)]);
    expect(revised.status).toBe(200);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id, supplier: p._id })).toBe(1);
    pq = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: p._id }).lean();
    expect(pq).toMatchObject({ revision: 1, quoteNumber: pq.quoteNumber, freightCharges: 0 });
    expect(pq.items[0]).toMatchObject({ quotedQty: 80, rate: 14 });
    // The buyer's RFQ page (its Quotes tab reads the populated quotation) sees the revised rate
    expect(entryOf(await getRfq(rfq._id), p).quoteId.items[0]).toMatchObject({ quotedQty: 80, rate: 14 });

    // Q is withdrawn by the buyer: its link answers "no longer needed"
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, q)._id}/withdraw`, { reason: 'enough quotes', notifySupplier: false });
    const withdrawn = await submit(tQ, [portalItem(50, 9)]);
    expect(withdrawn.status).toBe(400);
    expect(withdrawn.body.message).toMatch(/no longer needs a quotation/);
    // R's link is replaced: the old one is not found; the new one expires
    const regenerated = await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, r)._id}/regenerate-link`, { sendEmail: false });
    expect((await submit(tR, [portalItem(100, 12)])).status).toBe(404);
    const tR2 = tokenOf(regenerated.url);
    await mongoose.model('RfqVendorLink').updateMany({ vendorRFQ: rfq._id, supplier: r._id, active: true }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await submit(tR2, [portalItem(100, 12)])).status).toBe(404);
    expect((await request(server).get(`/vendor-quote/api/${tR2}`)).status).toBe(404);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(1);

    // The buyer awards P's revised 80 and makes the PO: P's link stops working; the MR still needs 20
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(pq._id) });
    const { purchaseOrder } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(purchaseOrder.items[0]).toMatchObject({ quantity: 80, rate: 14 });
    expect(purchaseOrder.totalAmount).toBe(1120);
    expect((await submit(tP, [portalItem(80, 13)])).status).toBe(404);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 80, rfqQty: 0, toRfq: 20 });
    await expectConsistent('portal quotes ordered');
  });

  test('RFQ link after the deadline is closed; reopened for revision the supplier may revise, never below its award', async () => {
    const p = await makeSupplier('Reopen P');
    const q = await makeSupplier('Reopen Q');
    const mr = await approvedMr('Reopen board', 60);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [p, q].map((s) => ({ supplier: idOf(s) })), items: [{ itemType: 'other', itemName: 'Reopen board', quantity: 60, unit: 'Kg', mrItemIndex: 0 }] });
    await sendRfq(rfq._id);
    let fresh = await getRfq(rfq._id);
    const tP = tokenOf((await A.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, p)._id}/link`)).url);
    expect((await submit(tP, [portalItem(60, 30)])).status).toBe(200);
    await quote(rfq._id, q, [{ rfqItemIndex: 0, itemName: 'Reopen board', quotedQty: 60, unit: 'Kg', rate: 32 }]);
    const pq = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: p._id }).lean();
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(pq._id), quantity: 50 }] });
    // Awarded: the page is closed for P
    const closed = await submit(tP, [portalItem(60, 29)]);
    expect(closed.status).toBe(400);
    expect(closed.body.message).toMatch(/closed/);
    fresh = await getRfq(rfq._id);
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${entryOf(fresh, p)._id}/reopen`, { until: new Date(Date.now() + 2 * 864e5).toISOString(), reason: 'supplier offered a better rate' });
    const below = await submit(tP, [portalItem(40, 28)]);
    expect(below.status).toBe(400);
    expect(below.body.message).toMatch(/awarded 50/);
    const better = await submit(tP, [portalItem(50, 28)]);
    expect(better.status).toBe(200);
    expect((await getRfq(rfq._id)).rfqStatus).toBe('closed');
    const { purchaseOrder } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    // The PO takes the revised rate
    expect(purchaseOrder.items[0]).toMatchObject({ quantity: 50, rate: 28 });
    expect(purchaseOrder.totalAmount).toBe(1400);
    expect(await planOf(mr._id)).toMatchObject({ onOrder: 50, toRfq: 10 });
    await expectConsistent('reopened quote ordered');
  });

  test('return link: replacement chosen; another return disputed → upheld → debit note; a third disputed → accepted (kept)', async () => {
    const s = await makeSupplier('Portal return');
    const quarantineQty = async (name) => listOf(await A.ok.get('/inventory/stock/quarantine')).filter((x) => x.itemName === name).reduce((t, x) => t + (x.quantity || 0), 0);
    const rejected = async (batch, name) => {
      const po = await sentPo({ supplier: s, itemName: name, quantity: 20, rate: 25 });
      const grn = await receive(po, { quantity: 20, batch, qc: { acceptedQty: 15, rejectedQty: 5, rejectionReasonCode: 'physical_damage' } });
      const pr = await openReturnOf(grn._id);
      // No link while it is a draft
      expect((await A.get(`/inventory/purchase-return/${pr._id}/supplier-link`)).status).toBe(400);
      await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
      const token = tokenOf((await A.ok.get(`/inventory/purchase-return/${pr._id}/supplier-link`)).url);
      return { po, pr, token };
    };
    const decide = (token, body) => request(server).post(`/vendor-return/api/${token}/decision`).send(body);

    // 1. Replacement by a date
    const one = await rejected('PR1', 'Return sheet A');
    const view = await request(server).get(`/vendor-return/api/${one.token}`);
    expect(view.body.data).toMatchObject({ state: 'awaiting', canDecide: true, canDispute: true });
    expect(view.body.data.pr.items[0]).toMatchObject({ returnQty: 5 });
    expect((await decide(one.token, { type: 'replacement' })).status).toBe(400);
    const chose = await decide(one.token, { type: 'replacement', promisedDate: day(7), contactName: 'Suresh' });
    expect(chose.status).toBe(200);
    expect(chose.body.data.state).toBe('replacement');
    let pr = await A.ok.get(`/inventory/purchase-return/${one.pr._id}`);
    expect(pr).toMatchObject({ returnStatus: 'replacement_pending' });
    expect(pr.decision).toMatchObject({ type: 'replacement', via: 'supplier_link', byName: 'Suresh' });
    expect((await getPo(one.po._id)).items[0]).toMatchObject({ receivedQty: 15, shortClosedQty: 0, pendingQty: 5 });
    expect((await decide(one.token, { type: 'debit_note', acceptAmount: true })).status).toBe(400);
    expect(await fx.models.DebitNote.countDocuments({ purchaseReturn: one.pr._id })).toBe(0);
    await expectConsistent('supplier chose replacement');

    // 2. Dispute → buyer upholds → supplier accepts a debit note (5 × 25 = 125)
    const two = await rejected('PR2', 'Return sheet B');
    expect((await decide(two.token, { type: 'dispute', disputeReason: 'short' })).status).toBe(400);
    const disputed = await decide(two.token, { type: 'dispute', disputeReason: 'the sheets are within the agreed tolerance', contactName: 'Suresh' });
    expect(disputed.status).toBe(200);
    expect(disputed.body.data.state).toBe('disputed');
    expect((await A.ok.get(`/inventory/purchase-return/${two.pr._id}`)).returnStatus).toBe('disputed');
    // While disputed the supplier cannot decide, the buyer cannot record a decision either
    expect((await decide(two.token, { type: 'debit_note', acceptAmount: true })).status).toBe(400);
    expect((await A.post(`/inventory/purchase-return/${two.pr._id}/decision`, { type: 'debit_note' })).status).toBeGreaterThanOrEqual(400);
    await A.ok.post(`/inventory/purchase-return/${two.pr._id}/resolve-supplier-dispute`, { accept: false, reason: 'photos show the damage clearly' });
    expect((await A.ok.get(`/inventory/purchase-return/${two.pr._id}`)).returnStatus).toBe('sent_to_vendor');
    // Only one dispute per return
    expect((await decide(two.token, { type: 'dispute', disputeReason: 'we still think the goods are fine' })).status).toBe(400);
    expect((await decide(two.token, { type: 'debit_note' })).status).toBe(400);
    const dn = await decide(two.token, { type: 'debit_note', acceptAmount: true });
    expect(dn.status).toBe(200);
    expect(dn.body.data).toMatchObject({ state: 'debit_note', debitNote: expect.objectContaining({ amount: 125 }) });
    pr = await A.ok.get(`/inventory/purchase-return/${two.pr._id}`);
    expect(pr.returnStatus).toBe('debit_note_raised');
    expect(pr.supplierDispute).toMatchObject({ resolution: 'upheld' });
    expect((await getPo(two.po._id)).items[0]).toMatchObject({ receivedQty: 15, shortClosedQty: 5, pendingQty: 0 });
    // The supplier recovers nothing extra: no freight / unloading lines from the supplier page
    const note = await fx.models.DebitNote.findOne({ purchaseReturn: two.pr._id }).lean();
    expect(note).toMatchObject({ totalAmount: 125, debitNoteStatus: 'accepted' });
    expect(note.items).toHaveLength(1);
    await expectConsistent('supplier accepted a debit note');

    // 3. Dispute accepted by the buyer: the goods are kept, leave quarantine and count as received
    const three = await rejected('PR3', 'Return sheet C');
    expect(await quarantineQty('Return sheet C')).toBe(5);
    await decide(three.token, { type: 'dispute', disputeReason: 'the sheets are within the agreed tolerance' });
    await A.ok.post(`/inventory/purchase-return/${three.pr._id}/resolve-supplier-dispute`, { accept: true, reason: 'second inspection agrees' });
    pr = await A.ok.get(`/inventory/purchase-return/${three.pr._id}`);
    expect(pr).toMatchObject({ returnStatus: 'cancelled' });
    expect(pr.supplierDispute).toMatchObject({ resolution: 'accepted' });
    expect(await quarantineQty('Return sheet C')).toBe(0);
    expect((await getPo(three.po._id)).items[0]).toMatchObject({ receivedQty: 20, pendingQty: 0 });
    const page = await request(server).get(`/vendor-return/api/${three.token}`);
    expect(page.body.data).toMatchObject({ state: 'cancelled', canDecide: false });
    expect((await decide(three.token, { type: 'debit_note', acceptAmount: true })).status).toBe(400);
    await expectConsistent('dispute accepted, goods kept');
  });
});
