/**
 * RFQ fixes (2026-10-24), over HTTP against the in-memory replica set, each checked with the shared invariants:
 *  1. RFQ quantities in another unit than the MR line (Ream for Sheets) are converted wherever they meet the MR
 *  2. a removed quotation frees the supplier's slot (index on live quotations only); duplicates are a 409, never a 500
 *  3. awards follow a revised PO less its plain short close (no inflated awards); awards never exceed the RFQ line
 *  4. a carried quote on an order increase offers the full new quantity, and says why it was carried
 *  5. "release to a new RFQ" of the only award: the quantity is requestable again, the failed supplier is not
 *     selected again, another supplier may still be chosen (for what the MR still needs)
 *  6. a staff edit of a quotation is in the RFQ history, old → new
 *  7. select-quote says why it is refused, per status
 *  8. every line of an RFQ for an MR is a line of that MR
 *  9. an expired quotation is recorded with a warning
 *  plus delete / update / send races on a draft RFQ, and send + carried quotes in one transaction.
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const VendorRFQ = () => mongoose.model('VendorRFQ');
const VendorQuote = () => mongoose.model('VendorQuote');

let A; let B; let bin;
let seq = 0;
const supplier = async (name, itemTypes = ['other']) => {
  seq += 1;
  return Supplier.create({ gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, supplierName: `Fix ${name} ${seq}`, itemTypes });
};
const portal = {
  quote: (token, body) => request(server).post(`/vendor-quote/api/${token}/quote`).set('Accept', 'application/json').send(body),
};

beforeAll(async () => {
  A = api(await makeUser({ name: 'FixBuyer', superAdmin: true }));
  B = api(await makeUser({ name: 'FixApprover', superAdmin: true }));
  bin = await fx.location();
});

/** A 4xx (never 5xx) with the message matching */
const refused = (res, re, label) => {
  expect({ label, status: res.status >= 400 && res.status < 500, message: res.body?.message }).toEqual({ label, status: true, message: expect.stringMatching(re) });
  return res;
};

const mkMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'rfq fix test' }, requestingDepartment: 'production', requiredDate: day(12),
    items: items.map(([itemName, quantity, extra = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos', ...extra })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the fix test' });
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const plan = async (mr) => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items
  .map((p) => [p.itemName, { toRfq: r6(p.toRfq), rfq: r6(p.rfqQty), po: r6(p.onOrder) }]));
const rfqBody = (mr, lines, suppliers, extra = {}) => ({
  materialRequisition: idOf(mr), validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
  items: lines.map(([name, quantity, more = {}]) => ({ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name), ...more })),
  ...extra,
});
const newRfq = (mr, lines, suppliers, extra) => A.ok.post('/inventory/rfq', rfqBody(mr, lines, suppliers, extra));
const getRfq = (rfq) => A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
const send = (rfq) => A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
const quoteBody = (rfq, s, rows, extra = {}) => ({
  supplier: idOf(s), validUntil: day(30),
  items: rows.map(([name, quotedQty, rate, more = {}]) => ({ rfqItemIndex: rfq.items.findIndex((i) => i.itemName === name), itemName: name, quotedQty, unit: rfq.items.find((i) => i.itemName === name)?.unit || 'Nos', rate, ...more })),
  ...extra,
});
const quote = async (rfq, s, rows, extra) => (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, quoteBody(rfq, s, rows, extra))).quote;
const awardsOf = async (rfq) => (await VendorRFQ().findById(idOf(rfq)).lean()).awards.map((a) => ({ q: a.quantity, po: !!a.purchaseOrder, released: !!a.releasedFrom }));
const tokenOf = async (rfq, s) => {
  const entry = (await getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));
  const { url } = await A.ok.get(`/inventory/rfq/${idOf(rfq)}/suppliers/${idOf(entry._id)}/link`);
  return url.split('/').pop();
};
/** Approved RFQ with two quotes (rates 10, 11), the first selected, sent for PO and sent to the supplier */
const sentPo = async (T, qty = 100) => {
  const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
  const mr = await mkMr([[`${T} Board`, qty]]);
  const rfq = await newRfq(mr, [[`${T} Board`, qty]], [s1, s2]);
  await send(rfq);
  const q1 = await quote(rfq, s1, [[`${T} Board`, qty, 10]]);
  const q2 = await quote(rfq, s2, [[`${T} Board`, qty, 11]]);
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
  const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return { s1, s2, mr, rfq, q1, q2, po };
};
const receive = async (po, qty, batch) => {
  const g = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${g._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
};

// =================================================================================== 1. units
describe('1. RFQ quantities in the purchase unit (1 Ream = 100 Sheets) meet the MR in Sheets', () => {
  test('plan, create, edit and Send for PO count Ream as Sheets; the quote takes the RFQ unit and factor', async () => {
    const paper = await Paper.create({ quality: 'Fix Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], hsnCode: '4810', status: 1 });
    const name = 'Fix Art Card - 300 GSM - ITC';
    const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
    const mr = await mkMr([[name, 1750, { ...line, unit: 'Sheets' }]]);
    const mill = await supplier('U-mill', ['paper']);
    const body = (quantity, unit) => ({ materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity, unit, mrItemIndex: 0 }] });
    // 1,750 Ream = 175,000 Sheets: refused, the message names both units
    refused(await A.post('/inventory/rfq', body(1750, 'Ream')), /only 1750 Sheets still needs an RFQ \(requested 175000 Sheets = 1750 Ream\)/, 'U huge');
    // 10 Ream = 1,000 Sheets: 750 Sheets left
    const rfq = await A.ok.post('/inventory/rfq', body(10, 'Ream'));
    expect((await plan(mr))[name]).toMatchObject({ rfq: 1000, toRfq: 750 });
    refused(await A.post('/inventory/rfq', body(7.6, 'Ream')), /only 750 Sheets/, 'U 7.6 Ream');
    // Edit the draft to 17.5 Ream = all 1,750 Sheets; then nothing is left
    const fresh = await getRfq(rfq);
    await A.ok.put(`/inventory/rfq/${rfq._id}`, { items: body(17.5, 'Ream').items, __v: fresh.__v });
    expect((await plan(mr))[name]).toMatchObject({ rfq: 1750, toRfq: 0 });
    refused(await A.post('/inventory/rfq', body(1, 'Sheets')), /only 0 Sheets/, 'U covered');
    await send(rfq);
    const r = await getRfq(rfq);
    // A staff quotation in another unit than the RFQ: refused; in Ream it takes the RFQ line's factor
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(mill), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 1750, unit: 'Sheets', rate: 7 }] }), /asks in Ream; enter the quotation in Ream/, 'U quote in Sheets');
    const q = await quote(r, mill, [[name, 17.5, 700, { gstPercent: 12 }]]);
    expect((await VendorQuote().findById(idOf(q)).lean()).items[0]).toMatchObject({ unit: 'Ream', conversionFactor: 100 });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    expect((await plan(mr))[name]).toMatchObject({ rfq: 1750, toRfq: 0 });
    // Send for PO: the MR check counts 17.5 Ream as 1,750 Sheets (accepted, exactly the MR)
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(po.items[0]).toMatchObject({ unit: 'Ream', quantity: 17.5 });
    expect((await plan(mr))[name]).toMatchObject({ po: 1750, rfq: 0, toRfq: 0 });
    await expectConsistent('U Ream');
  });
});

// =================================================================================== 2. removed quotation, duplicates
describe('2. one LIVE quotation per supplier: a removed one frees the slot; duplicates are a 409', () => {
  test('the index is partial (live only); a soft-deleted quotation does not block staff or the supplier link', async () => {
    const indexes = await VendorQuote().collection.indexes();
    const live = indexes.find((i) => i.name === 'vendorRFQ_1_supplier_1_live');
    expect(live).toMatchObject({ unique: true, partialFilterExpression: { status: { $lt: 2 } } });
    expect(indexes.find((i) => i.name === 'vendorRFQ_1_supplier_1')).toBeUndefined();

    const T = 'Q';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    // A quotation soft-deleted (status 2, as older data / other paths leave it), its supplier waiting again
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 80]]);
    await VendorQuote().updateOne({ _id: idOf(q1) }, { $set: { status: 2 } });
    await VendorRFQ().updateOne({ _id: rfq._id, 'suppliers.supplier': s1._id }, { $set: { 'suppliers.$.quoteReceived': false, 'suppliers.$.responseStatus': 'pending' }, $unset: { 'suppliers.$.quoteId': '' } });
    const again = await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 100, 8]]));
    expect(again.status).toBe(200);
    // The same for the supplier link of s2: soft-deleted, then quoted again through the link
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 90]]);
    await VendorQuote().updateOne({ _id: idOf(q2) }, { $set: { status: 2 } });
    await VendorRFQ().updateOne({ _id: rfq._id, 'suppliers.supplier': s2._id }, { $set: { 'suppliers.$.quoteReceived': false, 'suppliers.$.responseStatus': 'pending' }, $unset: { 'suppliers.$.quoteId': '' } });
    const token = await tokenOf(rfq, s2);
    const link = await portal.quote(token, { validUntil: day(20), items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 100, rate: 9, gstPercent: 18, deliveryDays: 4 }] });
    expect(link.status).toBe(200);
    expect(await VendorQuote().countDocuments({ vendorRFQ: rfq._id, status: { $ne: 2 } })).toBe(2);
    await expectConsistent('Q re-entered');
  });

  test('staff and the supplier link quoting at the same moment: one quotation, the other a clear 4xx (never 500)', async () => {
    const T = 'QR';
    const s1 = await supplier(`${T}-one`);
    for (let i = 0; i < 3; i += 1) {
      /* eslint-disable no-await-in-loop */
      const mr = await mkMr([[`${T} Board ${i}`, 10]]);
      const rfq = await newRfq(mr, [[`${T} Board ${i}`, 10]], [s1]);
      await send(rfq);
      const token = await tokenOf(rfq, s1);
      const [staff, link] = await Promise.all([
        A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board ${i}`, 10, 5]])),
        portal.quote(token, { validUntil: day(20), items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 10, rate: 6, gstPercent: 18, deliveryDays: 4 }] }),
      ]);
      expect({ i, staff: staff.status < 500, link: link.status < 500 }).toEqual({ i, staff: true, link: true });
      expect(await VendorQuote().countDocuments({ vendorRFQ: rfq._id, status: { $ne: 2 } })).toBe(1);
      await expectConsistent(`QR ${i}`);
      /* eslint-enable no-await-in-loop */
    }
  });
});

// =================================================================================== 3. awards after a revision
describe('3. awards follow a revised PO less its plain short close; never above the RFQ line', () => {
  test('short close 30 → revise (rate) → short close 10 more: awards 60 + 30 + 10 = 100; the runner-up takes the 40', async () => {
    const T = 'S';
    const { s2, mr, rfq, q2, po } = await sentPo(T);
    await receive(po, 60, 'S-R1');
    const lineId = idOf((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]._id);
    await A.ok.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: lineId, qty: 30 }], reason: 'supplier short' });
    expect(await awardsOf(rfq)).toEqual([{ q: 70, po: true, released: false }, { q: 30, po: false, released: true }]);
    // A revision (rate only) keeps the award at the line less the short close (was: back to the full 100)
    await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'rate changed by the supplier' });
    const fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    const l = fresh.items[0];
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate + 1, gstPercent: l.gstPercent }], __v: fresh.__v });
    expect(await awardsOf(rfq)).toEqual([{ q: 70, po: true, released: false }, { q: 30, po: false, released: true }]);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    // A second short close of 10 releases exactly 10 (was: 40)
    await A.ok.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: lineId, qty: 10 }], reason: 'supplier short again' });
    const aw = await awardsOf(rfq);
    expect(aw.reduce((t, a) => t + a.q, 0)).toBe(100);
    expect(aw).toEqual([{ q: 60, po: true, released: false }, { q: 40, po: false, released: true }]);
    expect((await plan(mr))[`${T} Board`]).toMatchObject({ po: 60, rfq: 40, toRfq: 0 });
    // The runner-up takes the open 40 and its PO is made (was refused: 70 open for an MR needing 40)
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'runner up takes it' });
    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(idOf(made.purchaseOrder.supplier)).toBe(idOf(s2));
    expect(made.purchaseOrder.items[0].quantity).toBe(40);
    expect((await plan(mr))[`${T} Board`]).toMatchObject({ po: 100, rfq: 0, toRfq: 0 });
    await expectConsistent('S end');
  });

  test('split 60 / 40: raising the 60 PO to its quoted 100 is refused (the awards would add up to 140 on a line of 100)', async () => {
    const T = 'G';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 11]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(q2), quantity: 40 }], selectionReason: 'split' });
    const { purchaseOrders } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const po1 = purchaseOrders.find((p) => idOf(p.supplier) === idOf(s1));
    // Lowered then raised back in the draft: 60 → 50 fine; 50 → 100 refused
    const full = await A.ok.get(`/inventory/purchase-order/${po1._id}`);
    const item = (qty) => [{ _id: idOf(full.items[0]._id), itemType: full.items[0].itemType, itemName: full.items[0].itemName, quantity: qty, unit: full.items[0].unit, rate: full.items[0].rate, gstPercent: full.items[0].gstPercent }];
    await A.ok.put(`/inventory/purchase-order/${po1._id}`, { items: item(50), __v: full.__v });
    const raised = await A.put(`/inventory/purchase-order/${po1._id}`, { items: item(100) });
    expect(raised.status).toBe(400);
    expect((await awardsOf(rfq)).reduce((t, a) => t + a.q, 0)).toBeLessThanOrEqual(100);
    await expectConsistent('G guard');
  });
});

// =================================================================================== 4. carried quote
describe('4. a carried quote on an order increase offers the whole new quantity at the old rate', () => {
  test('150 more at ₹6: carried quote 150, awarded 150, remark says "order increase"', async () => {
    const T = 'O';
    const [s1, s2, s3] = [await supplier(`${T}-one`), await supplier(`${T}-two`), await supplier(`${T}-three`)];
    const main = await mkMr([[`${T} Board`, 100]]);
    const rfq1 = await newRfq(main, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq1);
    const q1 = await quote(rfq1, s1, [[`${T} Board`, 100, 5]]);
    const q2 = await quote(rfq1, s2, [[`${T} Board`, 100, 6]], { freightCharges: 100 });
    await A.ok.post(`/inventory/rfq/${rfq1._id}/select-quote`, { quoteId: idOf(q1) });
    await A.ok.post(`/inventory/rfq/${rfq1._id}/generate-po`);
    const inc = await mkMr([[`${T} Board`, 150]]);
    await mongoose.connection.collection('materialrequisitions').updateOne({ _id: new mongoose.Types.ObjectId(idOf(inc)) }, {
      $set: { mrType: 'supplementary', parentRequisition: new mongoose.Types.ObjectId(idOf(main)), supplementaryReason: { category: 'order_increase', text: 'order grew' } },
    });
    const rfq2 = await A.ok.post('/inventory/rfq', { ...rfqBody(inc, [[`${T} Board`, 150]], [s3]), carriedQuotes: [{ fromQuote: idOf(q2) }] });
    expect((await VendorRFQ().findById(rfq2._id).lean()).carriedQuotes[0].reason).toBe('order_increase');
    // Sent three times at once: sent once, the carried quote recorded once (same transaction as the send)
    const sends = await Promise.all([0, 1, 2].map(() => A.post(`/inventory/rfq/${rfq2._id}/send`, { sendVia: 'manual' })));
    expect(sends.map((r) => r.status).sort()).toEqual([200, 400, 400]);
    expect(await VendorQuote().countDocuments({ vendorRFQ: rfq2._id, status: { $ne: 2 } })).toBe(1);
    const carried = (await getRfq(rfq2)).suppliers.find((e) => idOf(e.supplier) === idOf(s2));
    const cq = await VendorQuote().findById(idOf(carried.quoteId)).lean();
    expect(cq.items[0]).toMatchObject({ quotedQty: 150, rate: 6 });
    expect(cq.remarks).toMatch(/order increase/);
    expect(cq.remarks).not.toMatch(/debit note/);
    expect(cq.freightCharges).toBe(150); // in proportion to the value: 900 of the old 600
    await A.ok.post(`/inventory/rfq/${rfq2._id}/select-quote`, { quoteId: idOf(cq._id) });
    expect(await awardsOf(rfq2)).toEqual([{ q: 150, po: false, released: false }]);
    expect((await plan(inc))[`${T} Board`]).toMatchObject({ rfq: 150, toRfq: 0 });
    await expectConsistent('O carried');
  });
});

// =================================================================================== 5. release the only award
describe('5. release to a new RFQ of the only award (its PO cancelled)', () => {
  test('quantity requestable on a new RFQ; the failed supplier is not selected again; the old RFQ has nothing left', async () => {
    const T = 'R';
    const { s1, mr, rfq, q1, q2, po } = await sentPo(T);
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one failed us' });
    const dropped = await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po), reason: 'buy on a new RFQ' });
    expect({ status: dropped.rfqStatus, awards: dropped.awards.length }).toEqual({ status: 'closed', awards: 0 });
    expect((await plan(mr))[`${T} Board`]).toMatchObject({ rfq: 0, po: 0, toRfq: 100 });
    // The failed supplier: refused, with the reason
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) }), /lost its award on RFQ-\d{4}-\d{4} when its purchase order was cancelled/, 'R failed again');
    // Even after Undo selection (deliberate), the failed supplier stays out
    await A.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'compare again first' });
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) }), /lost its award/, 'R failed after undo');
    // Undo re-opened the RFQ for the MR's 100; choose the runner-up there (not a new RFQ)
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'runner-up' });
    expect((await plan(mr))[`${T} Board`]).toMatchObject({ rfq: 100, toRfq: 0 });
    expect(idOf((await VendorQuote().findById(idOf(q1)).lean()).awardWithdrawn.purchaseOrder)).toBe(idOf(po));
    expect(s1).toBeTruthy();
    await expectConsistent('R end');
  });

  test('released, a new RFQ takes the quantity: choosing another supplier on the old RFQ is refused ("nothing left")', async () => {
    const T = 'R2';
    const { mr, rfq, q2, po } = await sentPo(T);
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one failed us' });
    await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po), reason: 'buy on a new RFQ' });
    const s9 = await supplier(`${T}-nine`);
    // Both at the same moment: never more than the MR's 100 asked
    const [fresh, sel] = await Promise.all([
      A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 100]], [s9])),
      A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }),
    ]);
    expect([fresh.status, sel.status].every((s) => s < 500)).toBe(true);
    const p = (await plan(mr))[`${T} Board`];
    expect(p.rfq + p.toRfq).toBe(100);
    if (fresh.status === 201) {
      refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }), /Nothing is left to buy|already selected/, 'R2 nothing left');
    }
    await expectConsistent('R2 end');
  });

  test('released with nothing bought meanwhile: another supplier is chosen on the old RFQ and its PO made', async () => {
    const T = 'R3';
    const { s2, mr, rfq, q2, po } = await sentPo(T);
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one failed us' });
    await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po), reason: 'choose the other supplier' });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'runner-up' });
    const { purchaseOrder } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(idOf(purchaseOrder.supplier)).toBe(idOf(s2));
    expect((await plan(mr))[`${T} Board`]).toMatchObject({ po: 100, rfq: 0, toRfq: 0 });
    await expectConsistent('R3 end');
  });
});

// =================================================================================== 6, 7, 9. quote edit, select messages, expiry
describe('6/7/9. quotation history, select refusals per status, expired quotation warning', () => {
  test('a staff edit is logged with old → new values; an expired quotation is recorded with a warning', async () => {
    const T = 'H';
    // A GST-registered supplier (an unregistered one charges no GST: its lines stay 0%)
    seq += 1;
    const s1 = await Supplier.create({ gstRegistrationType: 'registered', state: 'Gujarat', status: 1, supplierName: `Fix ${T}-registered ${seq}`, itemTypes: ['other'] });
    const s2 = await supplier(`${T}-two`);
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    await A.ok.put(`/inventory/rfq/quote/${idOf(q)}`, { items: [{ rfqItemIndex: 0, itemName: `${T} Board`, quotedQty: 80, unit: 'Nos', rate: 7, gstPercent: 12 }] });
    const log = (await getRfq(rfq)).communicationLog.find((l) => l.type === 'quote_edited');
    expect(log.detail).toBe(`Quotation ${q.quoteNumber} changed by staff: ${T} Board: rate 10 → 7, qty 100 → 80, GST 18% → 12%`);
    // Saved again unchanged: no new entry
    await A.ok.put(`/inventory/rfq/quote/${idOf(q)}`, { items: [{ rfqItemIndex: 0, itemName: `${T} Board`, quotedQty: 80, unit: 'Nos', rate: 7, gstPercent: 12 }] });
    expect((await getRfq(rfq)).communicationLog.filter((l) => l.type === 'quote_edited')).toHaveLength(1);
    // Expired when entered: 200 with a warning (not a refusal)
    const res = await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s2, [[`${T} Board`, 100, 9]], { validUntil: day(-2) }));
    expect(res.status).toBe(200);
    expect(res.body.data.warning).toMatch(/past its validity .*cannot be awarded until the supplier extends it/);
    expect(res.body.message).toMatch(/past its validity/);
  });

  test('select-quote refusals name the reason for each status', async () => {
    const T = 'M';
    const s1 = await supplier(`${T}-one`);
    const mr = await mkMr([[`${T} Board`, 30], [`${T} Glue`, 30]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 30]], [s1]);
    const any = { quoteId: idOf(new mongoose.Types.ObjectId()) };
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, any), /has not been sent to suppliers yet/, 'M draft');
    await send(rfq);
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, any), /no quotation is in on RFQ-/, 'M sent');
    const q = await quote(rfq, s1, [[`${T} Board`, 30, 5]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) }), new RegExp(`${s1.supplierName} was already selected on RFQ-\\d{4}-\\d{4}.*undo the selection first`), 'M closed');
    await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) }), /purchase order made/, 'M po generated');
    const r2 = await newRfq(mr, [[`${T} Glue`, 30]], [s1]);
    await A.ok.post(`/inventory/rfq/${r2._id}/cancel`, { reason: 'not needed' });
    refused(await A.post(`/inventory/rfq/${r2._id}/select-quote`, any), /is cancelled/, 'M cancelled');
  });
});

// =================================================================================== 8. lines not on the MR
describe('8. every line of an RFQ for an MR is a line of that MR', () => {
  test('an extra line (no link) is refused with the advance purchase hint; nothing saved, no number used', async () => {
    const T = 'X';
    const s1 = await supplier(`${T}-one`);
    const mr = await mkMr([[`${T} Board`, 100]]);
    const body = rfqBody(mr, [[`${T} Board`, 100]], [s1]);
    body.items.push({ itemType: 'other', itemName: `${T} Something else`, quantity: 5000, unit: 'Nos' });
    refused(await A.post('/inventory/rfq', body), /"X Something else" is not on Material Requisition MR-.*raise an advance purchase MR/, 'X extra');
    expect(await VendorRFQ().countDocuments({ materialRequisition: mr._id })).toBe(0);
    // The same on a draft edit
    const rfq = await newRfq(mr, [[`${T} Board`, 50]], [s1]);
    const fresh = await getRfq(rfq);
    refused(await A.put(`/inventory/rfq/${rfq._id}`, { items: body.items, __v: fresh.__v }), /is not on Material Requisition/, 'X extra edit');
    expect((await getRfq(rfq)).items.map((i) => i.quantity)).toEqual([50]);
    await expectConsistent('X');
  });
});

// =================================================================================== races on a draft
describe('draft races: delete / supplier edit vs send', () => {
  test('delete and send at the same moment: never both; a sent RFQ is never deleted', async () => {
    const T = 'D';
    const s1 = await supplier(`${T}-one`);
    for (let i = 0; i < 4; i += 1) {
      /* eslint-disable no-await-in-loop */
      const mr = await mkMr([[`${T} Board ${i}`, 10]]);
      const rfq = await newRfq(mr, [[`${T} Board ${i}`, 10]], [s1]);
      const [del, snd] = await Promise.all([A.delete(`/inventory/rfq/${rfq._id}`), A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' })]);
      expect([del.status, snd.status].every((s) => s < 500)).toBe(true);
      expect(del.status === 200 && snd.status === 200).toBe(false);
      const stored = await VendorRFQ().findById(rfq._id).lean();
      expect(stored.status === 2 && stored.rfqStatus !== 'draft').toBe(false);
      /* eslint-enable no-await-in-loop */
    }
  });

  test('suppliers edited while the RFQ is sent: either the edit is in before the send, or it is refused', async () => {
    const T = 'E';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    for (let i = 0; i < 4; i += 1) {
      /* eslint-disable no-await-in-loop */
      const mr = await mkMr([[`${T} Board ${i}`, 10]]);
      const rfq = await newRfq(mr, [[`${T} Board ${i}`, 10]], [s1]);
      const [edit, snd] = await Promise.all([
        A.put(`/inventory/rfq/${rfq._id}`, { suppliers: [{ supplier: idOf(s2) }] }),
        A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }),
      ]);
      expect([edit.status, snd.status].every((s) => s < 500)).toBe(true);
      const stored = await VendorRFQ().findById(rfq._id).lean();
      if (stored.rfqStatus === 'sent') {
        // Every supplier on the sent RFQ was sent to (no supplier swapped in after the send)
        expect(stored.suppliers.every((s) => s.sentAt)).toBe(true);
      }
      if (edit.status === 200 && snd.status === 200) expect(stored.suppliers.map((s) => idOf(s.supplier))).toEqual([idOf(s2)]);
      if (edit.status >= 400) refused(edit, /was sent \(or deleted\) in the meantime|Only draft|changed/, `E ${i} edit refused`);
      /* eslint-enable no-await-in-loop */
    }
  });
});
