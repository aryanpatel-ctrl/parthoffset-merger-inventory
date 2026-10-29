/**
 * AGGRESSIVE QA: the Purchase Order stage up to Gate Entry and GRN creation, forward and backward, many times.
 *
 *   draft PO (RFQ award / direct from MR / Create PO from MR) → edit → submit (number) → send → hold / resume →
 *   revise / discard → short close → cancel / amend → gate entry → GRN create (and the PO actions possible while
 *   GRNs exist). QC / posting / returns are covered by backAndForthInbound; here QC is only passed (accept all) to
 *   put received quantities on a PO, except one test that checks a return still maps to its PO line after the
 *   lines were reordered in a revision.
 *
 * After every step: expectConsistent (stock = ledger, PO received = posted GRNs by line id, MR poQty = live POs).
 * Real bugs stay failing and are named "fixed: ...". A 4xx with nothing changed is REFUSED-OK (counted).
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api: rawApi, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { fromMrConfirmed, previewFromMr, confirmFromMr } = require('../helpers/poFromMr');
const Supplier = require('../../modules/master/models/supplier.model');

const { PurchaseOrder, MaterialRequisition, GRN, GateEntry, VendorRFQ, DebitNote, InventoryStock } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

// ------------------------------------------------------------------ counters (reported at the end)
const stats = { http: 0, refused: 0 };
afterAll(() => {
  // eslint-disable-next-line no-console
  console.log(`aggrPoToGrn: ~${stats.http} HTTP calls, ${stats.refused} REFUSED-OK checks`);
});
const api = (who, opts) => {
  const c = rawApi(who, opts);
  const out = { ok: {} };
  ['get', 'post', 'put', 'patch', 'delete'].forEach((m) => {
    out[m] = (...a) => { stats.http += 1; return c[m](...a); };
    out.ok[m] = (...a) => { stats.http += 1; return c.ok[m](...a); };
  });
  return out;
};

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const PO_NO = /^PO-\d{4}-\d{4}$/;
const seqOf = (n) => Number(String(n).split('-')[2]);
const step = (label) => expectConsistent(label);

/** A 4xx answer (never 5xx, never 2xx), with the message matching */
const refused = (res, pattern, status) => {
  if (!(res.status >= 400 && res.status < 500)) {
    throw new Error(`expected a refusal (4xx)${pattern ? ` matching ${pattern}` : ''}, got ${res.status}: ${res.body?.message || res.text?.slice(0, 200)}`);
  }
  if (status) expect(res.status).toBe(status);
  // A validation refusal says "Validation failed" and lists the field messages in errors
  if (pattern) expect(res.body?.errors ? `${res.body.message} ${JSON.stringify(res.body.errors)}` : res.body?.message).toMatch(pattern);
  stats.refused += 1;
  return res;
};
const okStatus = (res) => {
  if (res.status >= 400 || res.body?.status === false) throw new Error(`expected success, got ${res.status}: ${res.body?.message}`);
  return res.body.data;
};

let A; let B; let raw; let sLocal; let sTwo; let sInter; let sUnreg; let bin;

const { clearGstSettingsCache } = require('../../modules/inventory/services/gstSettings');
/** A setting saved as the settings page saves it (the GST settings cache is cleared on save) */
const saveSetting = async (key, value) => { await fx.setting(key, value); clearGstSettingsCache(); };

beforeEach(async () => {
  await db.clear();
  clearGstSettingsCache();
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  raw = api(await makeUser({ name: 'Strict', superAdmin: true }), { fillPoTransport: false });
  const types = { status: 1, itemTypes: ['other'] };
  sLocal = await Supplier.create({ ...types, supplierName: 'Aggr Local Mill', gstRegistrationType: 'registered', gstNo: '24AAAAA0000A1Z5', state: 'Gujarat' });
  sTwo = await Supplier.create({ ...types, supplierName: 'Aggr Second Mill', gstRegistrationType: 'registered', gstNo: '24BBBBB0000B1Z5', state: 'Gujarat' });
  sInter = await Supplier.create({ ...types, supplierName: 'Aggr Mumbai Mill', gstRegistrationType: 'registered', gstNo: '27CCCCC0000C1Z5', state: 'Maharashtra' });
  sUnreg = await Supplier.create({ ...types, supplierName: 'Aggr Small Trader', gstRegistrationType: 'unregistered', state: 'Gujarat' });
  bin = await fx.location();
});

// ------------------------------------------------------------------ builders
const counter = async () => (await mongoose.connection.collection('counters').findOne({ name: `purchase_order_${new Date().getFullYear()}` }))?.seq || 0;

const approvedMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'aggr po qa' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Kg' })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const getMr = (mr) => A.ok.get(`/inventory/material-requisition/${idOf(mr)}`);
const poQtyOf = async (mr) => Object.fromEntries((await getMr(mr)).items.map((l) => [l.itemName, l.poQty || 0]));
const plan = async (mr) => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items
  .map((p) => [p.itemName, { toRfq: p.toRfq ?? 0, rfq: p.rfqQty ?? 0, po: p.onOrder ?? 0 }]));

/** lines: [itemName, quantity, rate, mrItemIndex?, extra?] */
const poBody = ({ supplier = sLocal, mr, lines, ...extra }) => ({
  supplier: idOf(supplier), ...(mr ? { materialRequisition: idOf(mr) } : {}), expectedDeliveryDate: day(7),
  items: lines.map(([itemName, quantity, rate, mrItemIndex, more]) => ({
    itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent: 18,
    ...(mrItemIndex !== undefined && mrItemIndex !== null ? { mrItemIndex } : {}), ...(more || {}),
  })),
  ...extra,
});
const newPo = (who, body) => who.ok.post('/inventory/purchase-order', body);
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const lineOf = (po, name) => po.items.find((l) => l.itemName === name);
/** A PO line as the edit form sends it back (its _id keeps the line) */
const lineBody = (l, over = {}) => ({
  _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent,
  ...(l.discountPercent ? { discountPercent: l.discountPercent } : {}),
  ...(Number.isInteger(l.mrItemIndex) ? { mrItemIndex: l.mrItemIndex } : {}), ...(l.mrItemId ? { mrItemId: idOf(l.mrItemId) } : {}),
  ...over,
});
const putLines = (who, po, items, extra = {}) => who.put(`/inventory/purchase-order/${idOf(po)}`, { items, ...extra });
const submit = (who, po) => who.post(`/inventory/purchase-order/${idOf(po)}/submit`);
const send = (who, po) => who.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
const sentPo = async (body) => {
  const po = await newPo(A, body);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return getPo(po);
};
const figures = async (po) => {
  const p = await getPo(po);
  return { status: p.poStatus, ...Object.fromEntries(p.items.map((l) => [l.itemName, [l.quantity, l.receivedQty || 0, l.shortClosedQty || 0, l.pendingQty]])) };
};
const activityText = async (po) => JSON.stringify((await A.ok.get(`/inventory/activity/po/${idOf(po)}`)).entries.map((e) => `${e.text} ${e.comment || ''}`));

/** MR → RFQ to the given suppliers → quotes (rates per supplier, per MR line) → first supplier selected → Send for PO */
const rfqPo = async (mr, { suppliers = [sLocal, sTwo], rates = [[10, 4], [11, 5]], gst = 18 } = {}) => {
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: idOf(mr), validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
    items: mr.items.map((l, i) => ({ itemType: 'other', itemName: l.itemName, quantity: l.quantity, unit: 'Kg', mrItemIndex: i })),
  });
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
  const quotes = [];
  for (let s = 0; s < suppliers.length; s += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { quote } = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
      supplier: idOf(suppliers[s]), validUntil: day(30),
      items: mr.items.map((l, i) => ({ rfqItemIndex: rfq.items.findIndex((r) => r.itemName === l.itemName), itemName: l.itemName, quotedQty: l.quantity, unit: 'Kg', rate: rates[s][i], gstPercent: gst })),
    });
    quotes.push(quote);
  }
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
  const made = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
  const po = made.purchaseOrders ? made.purchaseOrders[0] : made.purchaseOrder;
  return { rfq, quotes, po: await getPo(po) };
};
const getRfq = (rfq) => A.ok.get(`/inventory/rfq/${idOf(rfq)}`);

/** GRN lines: [[poLine, qty, extra?]] */
const grnBody = (po, lines, extra = {}) => ({
  purchaseOrder: idOf(po), receiptDate: day(0),
  items: lines.map(([line, qty, more]) => ({ poItemId: idOf(line._id), receivedQty: qty, storageLocation: idOf(bin), ...(more || {}) })),
  ...extra,
});
const newGrn = (who, po, lines, extra) => who.post('/inventory/grn', grnBody(po, lines, extra));
/** GRN made, sent to QC, everything accepted → posted */
const receive = async (po, lines, extra) => {
  const grn = okStatus(await newGrn(A, po, lines, extra));
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};
const gate = (who, body) => who.post('/inventory/gate-entries', body);
const getGate = (ge) => A.ok.get(`/inventory/gate-entries/${idOf(ge)}`);

// =================================================================== 1. draft PO from an RFQ award: edits
test('1 RFQ-award draft: qty above award refused, lowered, raised back, rate / add line / supplier refused, line removed, deleted → award released, Send for PO again', async () => {
  const mr = await approvedMr([['Aggr Board', 100], ['Aggr Glue', 40]]);
  const { rfq, po } = await rfqPo(mr);
  expect(po).toMatchObject({ poStatus: 'draft' });
  expect(po.poNumber).toBeUndefined();
  expect(await plan(mr)).toMatchObject({ 'Aggr Board': { po: 100, rfq: 0, toRfq: 0 }, 'Aggr Glue': { po: 40, rfq: 0, toRfq: 0 } });
  await step('1.0 sent for PO');
  const board = lineOf(po, 'Aggr Board'); const glue = lineOf(po, 'Aggr Glue');

  // Above the award / quote
  refused(await putLines(A, po, [lineBody(board, { quantity: 101 }), lineBody(glue)]), /quoted 100/);
  expect(await figures(po)).toMatchObject({ 'Aggr Board': [100, 0, 0, 100] });
  // Lowered: the award follows, the rest goes back to buy
  okStatus(await putLines(A, po, [lineBody(board, { quantity: 70 }), lineBody(glue)]));
  let p = await plan(mr);
  expect(p['Aggr Board'].po).toBe(70);
  expect(p['Aggr Board'].po + p['Aggr Board'].rfq + p['Aggr Board'].toRfq).toBe(100);
  const awardsWithPo = (await getRfq(rfq)).awards.filter((a) => a.purchaseOrder && idOf(a.purchaseOrder) === idOf(po));
  expect(awardsWithPo.reduce((t, a) => t + a.quantity, 0)).toBe(110);
  expect((await poQtyOf(mr))['Aggr Board']).toBe(70);
  await step('1.1 lowered to 70');
  // Raised back to the quoted quantity (the MR still needs it)
  okStatus(await putLines(A, po, [lineBody(board, { quantity: 100 }), lineBody(glue)]));
  expect(await plan(mr)).toMatchObject({ 'Aggr Board': { po: 100, rfq: 0, toRfq: 0 } });
  await step('1.2 raised back');
  // Rate and GST follow the quote; lines cannot be added; the supplier cannot change
  refused(await putLines(A, po, [lineBody(board, { rate: 9 }), lineBody(glue)]), /rate and GST come from the accepted quotation/);
  refused(await putLines(A, po, [lineBody(board), lineBody(glue, { gstPercent: 12 })]), /rate and GST come from the accepted quotation/);
  refused(await putLines(A, po, [lineBody(board), lineBody(glue), { itemType: 'other', itemName: 'Aggr Extra', quantity: 5, unit: 'Kg', rate: 3, gstPercent: 18 }]), /Lines cannot be added/);
  refused(await A.put(`/inventory/purchase-order/${po._id}`, { supplier: idOf(sTwo) }), /supplier of a PO made from an RFQ cannot be changed/);
  refused(await putLines(A, po, []), /at least 1|Keep at least one/i);
  await step('1.3 refusals changed nothing');
  // Glue removed: its award is selected again without a PO (Send for PO again would make it)
  okStatus(await putLines(A, po, [lineBody(board)]));
  p = await plan(mr);
  expect(p['Aggr Glue'].po).toBe(0);
  expect(p['Aggr Glue'].rfq + p['Aggr Glue'].toRfq).toBe(40);
  expect((await poQtyOf(mr))['Aggr Glue']).toBe(0);
  await step('1.4 glue removed');
  // Deleted: every award selected again, no PO
  await A.ok.delete(`/inventory/purchase-order/${po._id}`);
  expect((await getRfq(rfq)).awards.filter((a) => a.purchaseOrder)).toHaveLength(0);
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Board': 0, 'Aggr Glue': 0 });
  p = await plan(mr);
  expect(p['Aggr Board'].po).toBe(0);
  expect(p['Aggr Board'].rfq + p['Aggr Board'].toRfq).toBe(100);
  await step('1.5 draft deleted');
  // Forward again: Send for PO makes both lines again (no double)
  const made = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
  const again = await getPo(made.purchaseOrders ? made.purchaseOrders[0] : made.purchaseOrder);
  expect(Object.fromEntries(again.items.map((l) => [l.itemName, l.quantity]))).toEqual({ 'Aggr Board': 100, 'Aggr Glue': 40 });
  refused(await A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`));
  expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1 })).toBe(1);
  await step('1.6 sent for PO again');
  // Forward: submit → numbered; edit of an approved (not sent) PO goes back to draft, keeps its number
  okStatus(await submit(A, again));
  const n = (await getPo(again)).poNumber;
  expect(n).toMatch(PO_NO);
  const ap = await getPo(again);
  okStatus(await putLines(A, again, ap.items.map((l) => lineBody(l, l.itemName === 'Aggr Glue' ? { quantity: 30 } : {}))));
  expect(await getPo(again)).toMatchObject({ poStatus: 'draft', poNumber: n });
  okStatus(await send(A, again));
  expect(await getPo(again)).toMatchObject({ poStatus: 'sent_to_vendor', poNumber: n });
  // A sent PO is not edited any more (only revised)
  refused(await A.put(`/inventory/purchase-order/${again._id}`, { remarks: 'late change' }), /Revise PO/);
  refused(await A.delete(`/inventory/purchase-order/${again._id}`), /Only draft POs can be deleted/);
  await step('1.7 sent');
});

// =================================================================== 2. direct draft PO from an MR: edits
test('2 direct MR draft: above MR need refused, lowered, rate changed (totals follow), same item twice refused, supplier changed, line removed, deleted → MR free', async () => {
  const mr = await approvedMr([['Aggr Ink', 50], ['Aggr Tape', 20]]);
  const po = await newPo(A, poBody({ mr, lines: [['Aggr Ink', 50, 10, 0], ['Aggr Tape', 20, 5, 1]] }));
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Ink': 50, 'Aggr Tape': 20 });
  await step('2.0 direct draft');
  let p = await getPo(po);
  refused(await putLines(A, po, p.items.map((l) => lineBody(l, l.itemName === 'Aggr Ink' ? { quantity: 51 } : {}))), /Aggr Ink: .* still needs only 50/);
  okStatus(await putLines(A, po, p.items.map((l) => lineBody(l, l.itemName === 'Aggr Ink' ? { quantity: 30, rate: 12 } : {}))));
  p = await getPo(po);
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Ink': 30, 'Aggr Tape': 20 });
  expect(await plan(mr)).toMatchObject({ 'Aggr Ink': { po: 30, toRfq: 20 } });
  // 30 × 12 + 20 × 5 = 460; same state: CGST = SGST = 9% = 41.40
  expect({ taxable: p.taxableAmount, cgst: p.cgstAmount, sgst: p.sgstAmount, igst: p.igstAmount, total: p.totalAmount }).toEqual({ taxable: 460, cgst: 41.4, sgst: 41.4, igst: 0, total: 542.8 });
  await step('2.1 lowered + rate');
  // The same MR item again on a second line (no MR link): counted against the MR, refused above the need
  refused(await putLines(A, po, [...p.items.map(lineBody), { itemType: 'other', itemName: 'aggr ink ', quantity: 21, unit: 'Kg', rate: 12, gstPercent: 18 }]), /still needs only/);
  // A line pointing at another item's MR line is refused
  refused(await putLines(A, po, [...p.items.map(lineBody), { itemType: 'other', itemName: 'Aggr Ribbon', quantity: 1, unit: 'Kg', rate: 1, gstPercent: 18, mrItemIndex: 0 }]), /is not the item on line 1/);
  // Supplier changed to another state: IGST instead of CGST + SGST
  okStatus(await A.put(`/inventory/purchase-order/${po._id}`, { supplier: idOf(sInter) }));
  p = await getPo(po);
  expect({ supplier: p.supplier.supplierName, inter: p.isInterState, cgst: p.cgstAmount, igst: p.igstAmount, total: p.totalAmount }).toEqual({ supplier: 'Aggr Mumbai Mill', inter: true, cgst: 0, igst: 82.8, total: 542.8 });
  await step('2.2 supplier changed');
  // Tape removed
  okStatus(await putLines(A, po, [lineBody(lineOf(p, 'Aggr Ink'))]));
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Ink': 30, 'Aggr Tape': 0 });
  await step('2.3 tape removed');
  // Deleted: the MR is free again
  await A.ok.delete(`/inventory/purchase-order/${po._id}`);
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Ink': 0, 'Aggr Tape': 0 });
  expect(await plan(mr)).toMatchObject({ 'Aggr Ink': { po: 0, toRfq: 50 }, 'Aggr Tape': { po: 0, toRfq: 20 } });
  refused(await A.delete(`/inventory/purchase-order/${po._id}`), /not found/i, 404);
  await step('2.4 deleted');
});

test('2b a PO raised against an approved MR refuses an extra line that is not on the MR (user rule 2026-10-24)', async () => {
  const mr = await approvedMr([['Aggr Varnish', 10]]);
  const po = await newPo(A, poBody({ mr, lines: [['Aggr Varnish', 10, 10, 0]] }));
  const p = await getPo(po);
  // A slightly different name / another item: not matched to an MR line, so not limited at all (purchaseOrder.service assertWithinMr)
  const res = await putLines(A, po, [...p.items.map(lineBody), { itemType: 'other', itemName: 'Aggr Varnish (gloss)', quantity: 100000, unit: 'Kg', rate: 10, gstPercent: 18 }]);
  refused(res, /is not on MR-.*advance purchase MR/);
  okStatus(await send(A, po));
  const sent = await getPo(po);
  expect(sent.items.map((l) => [l.itemName, l.quantity])).toEqual([['Aggr Varnish', 10]]);
  await step('2b extra line refused');
});

// =================================================================== 3. submit: required fields, no number burnt
test('3 submit: each missing required field refused by name; past delivery; rate 0; refused submits burn no number', async () => {
  const po = await newPo(raw, poBody({ supplier: sUnreg, lines: [['Aggr Strict', 5, 10]] }));
  const c0 = await counter();
  refused(await submit(raw, po), /^Fill in first: Mode of transport\.$/);
  refused(await send(raw, po), /^Fill in first: Mode of transport\.$/);
  // Expected delivery missing (an old draft)
  await PurchaseOrder.updateOne({ _id: po._id }, { $unset: { expectedDeliveryDate: 1 }, $set: { modeOfTransport: 'road' } });
  refused(await submit(raw, po), /^Fill in first: Expected delivery\.$/);
  // Past date: the form refuses it; a draft whose date passed is refused at submit
  refused(await raw.put(`/inventory/purchase-order/${po._id}`, { expectedDeliveryDate: day(-1) }), /cannot be in the past/);
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { expectedDeliveryDate: new Date(Date.now() - 3 * 864e5) } });
  refused(await submit(raw, po), /expected delivery date is in the past/);
  refused(await send(raw, po), /in the past/);
  okStatus(await raw.put(`/inventory/purchase-order/${po._id}`, { expectedDeliveryDate: day(3) }));
  // Rate 0
  let p = await getPo(po);
  okStatus(await putLines(raw, po, [lineBody(p.items[0], { rate: 0 })]));
  refused(await submit(raw, po), /^Row 1 \(Aggr Strict\): fill in the rate\.$/);
  refused(await send(raw, po), /fill in the rate/);
  okStatus(await putLines(raw, po, [lineBody((await getPo(po)).items[0], { rate: 10 })]));
  // Supplier missing (an old draft): named
  await PurchaseOrder.updateOne({ _id: po._id }, { $unset: { supplier: 1 } });
  refused(await submit(raw, po), /Fill in first: Supplier/);
  await PurchaseOrder.updateOne({ _id: po._id }, { $set: { supplier: sUnreg._id } });
  // Two required fields empty at once: both named
  await PurchaseOrder.updateOne({ _id: po._id }, { $unset: { expectedDeliveryDate: 1, modeOfTransport: 1 } });
  refused(await submit(raw, po), /^Fill in first: Expected delivery, Mode of transport\.$/);
  okStatus(await raw.put(`/inventory/purchase-order/${po._id}`, { expectedDeliveryDate: day(3), modeOfTransport: 'courier' }));
  // Nothing burnt so far
  expect(await counter()).toBe(c0);
  expect((await getPo(po)).poNumber).toBeUndefined();
  await step('3.1 refusals');
  okStatus(await submit(raw, po));
  p = await getPo(po);
  expect(p).toMatchObject({ poStatus: 'approved', modeOfTransport: 'courier' });
  expect(seqOf(p.poNumber)).toBe(c0 + 1);
  refused(await submit(raw, po), /Only draft POs can be submitted/);
  expect(await counter()).toBe(c0 + 1);
  await step('3.2 submitted');
});

// =================================================================== 4. numbers under concurrency
test('4 numbering under concurrency: double submit → one number; submit + send at once → one number; 5 at once → 5 sequential; a refused one in the batch burns none', async () => {
  const mk = (name, rate = 10) => newPo(A, poBody({ supplier: sUnreg, lines: [[name, 5, rate]] }));
  const c0 = await counter();
  const d1 = await mk('Aggr Twice');
  const both = await Promise.all([submit(A, d1), submit(A, d1)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(seqOf((await getPo(d1)).poNumber)).toBe(c0 + 1);
  expect(await counter()).toBe(c0 + 1);

  const d2 = await mk('Aggr Submit And Send');
  const mixed = await Promise.all([submit(A, d2), send(A, d2)]);
  expect(mixed.some((r) => r.status === 200)).toBe(true);
  mixed.filter((r) => r.status !== 200).forEach((r) => expect(r.status).toBeLessThan(500));
  expect(seqOf((await getPo(d2)).poNumber)).toBe(c0 + 2);
  expect(await counter()).toBe(c0 + 2);

  const five = [];
  for (let i = 0; i < 5; i += 1) five.push(await mk(`Aggr Batch ${i}`)); // eslint-disable-line no-await-in-loop
  const bad = await mk('Aggr Batch Bad', 10);
  await PurchaseOrder.updateOne({ _id: bad._id }, { $set: { 'items.0.rate': 0, totalAmount: 0 } });
  const results = await Promise.all([...five.map((d, i) => (i % 2 ? send(A, d) : submit(A, d))), submit(A, bad)]);
  expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 400]);
  const numbers = await Promise.all(five.map(async (d) => (await getPo(d)).poNumber));
  expect(new Set(numbers).size).toBe(5);
  expect(numbers.map(seqOf).sort((a, b) => a - b)).toEqual([c0 + 3, c0 + 4, c0 + 5, c0 + 6, c0 + 7]);
  expect((await getPo(bad)).poNumber).toBeUndefined();
  expect(await counter()).toBe(c0 + 7);
  // No duplicates anywhere
  const all = (await PurchaseOrder.find({ poNumber: { $exists: true } }).select('poNumber').lean()).map((x) => x.poNumber);
  expect(new Set(all).size).toBe(all.length);
  await step('4 numbers');
});

// =================================================================== 5. MR closed / cancelled with a draft PO
test('5 MR closed while its PO is still a draft: Create PO refused, the draft is not submitted', async () => {
  const mr = await approvedMr([['Aggr Closed Board', 30]]);
  const po = await newPo(A, poBody({ mr, lines: [['Aggr Closed Board', 30, 10, 0]] }));
  await step('5.0 draft');
  // Cancelling the MR is refused while a PO orders for it
  refused(await A.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'job dropped by the client' }));
  const close = await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job dropped by the client' });
  if (close.status >= 400) { refused(close); return; } // closing refused while a PO is a draft: fine
  expect((await getMr(mr)).mrStatus).toBe('closed');
  // Create PO refused: by the preview, and by a Confirm posted anyway (the MR is checked before the fingerprint)
  refused(await previewFromMr(A, { materialRequisition: idOf(mr) }), /not approved|closed/);
  refused(await A.post('/inventory/purchase-order/from-mr', { materialRequisition: idOf(mr) }), /not approved|closed/);
  refused(await newPo(A, poBody({ mr, lines: [['Aggr Closed Board', 1, 10, 0]] })).then(() => ({ status: 200 })).catch((e) => ({ status: 400, body: { message: e.message } })), /not approved|closed/);
  await step('5.1 MR closed');
});

test('fixed: an MR with a draft PO cannot be closed, so the draft can never go out for a closed MR (submit/send check: fixPoGrn #2)', async () => {
  const mr = await approvedMr([['Aggr Closed Glue', 30]]);
  const po = await newPo(A, poBody({ mr, lines: [['Aggr Closed Glue', 30, 10, 0]] }));
  const close = await A.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job dropped by the client' });
  expect(close.status).toBe(400);
  expect(close.body.message).toMatch(/PO|purchase order/i);
  expect((await getMr(mr)).mrStatus).not.toBe('closed');
  expect((await getPo(po)).poStatus).toBe('draft');
});

// =================================================================== 6. double POs, PO + RFQ on the same lines
test('6 two direct POs from one MR at once → one; Create PO + manual PO at once → one; PO and RFQ for the same lines never over-cover', async () => {
  const mr = await approvedMr([['Aggr Twin', 60], ['Aggr Side', 10]]);
  const body = poBody({ mr, lines: [['Aggr Twin', 60, 10, 0]] });
  const two = await Promise.all([A.post('/inventory/purchase-order', body), A.post('/inventory/purchase-order', body)]);
  expect(two.map((r) => r.status).sort()).toEqual([201, 400]);
  expect((await poQtyOf(mr))['Aggr Twin']).toBe(60);
  await step('6.1 double click');
  // Nothing left for Twin: RFQ for it refused, Create PO makes only Side
  refused(await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(sLocal) }], items: [{ itemType: 'other', itemName: 'Aggr Twin', quantity: 60, unit: 'Kg', mrItemIndex: 0 }] }));
  // Create PO shows its draft (Side only) first; then its Confirm, clicked twice with the same fingerprint, races a
  // manual PO for the same line
  const shownSide = okStatus(await previewFromMr(A, { materialRequisition: idOf(mr) }));
  expect(shownSide.po.items.map((l) => [l.itemName, l.quantity])).toEqual([['Aggr Side', 10]]);
  const [fromMr, fromMrAgain, manual] = await Promise.all([
    confirmFromMr(A, { materialRequisition: idOf(mr) }, shownSide.fingerprint),
    confirmFromMr(A, { materialRequisition: idOf(mr) }, shownSide.fingerprint),
    A.post('/inventory/purchase-order', poBody({ mr, lines: [['Aggr Side', 10, 3, 1]] })),
  ]);
  [fromMr, fromMrAgain, manual].forEach((r) => expect(r.status).toBeLessThan(500));
  expect([fromMr.status, fromMrAgain.status, manual.status].filter((s) => s === 201)).toHaveLength(1);
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Twin': 60, 'Aggr Side': 10 });
  await step('6.2 create PO + manual at once');

  // RFQ and direct PO for the same line at the same moment
  const mr2 = await approvedMr([['Aggr Race', 40]]);
  const [rfqRes, poRes] = await Promise.all([
    A.post('/inventory/rfq', { materialRequisition: idOf(mr2), validUntil: day(5), suppliers: [{ supplier: idOf(sLocal) }], items: [{ itemType: 'other', itemName: 'Aggr Race', quantity: 40, unit: 'Kg', mrItemIndex: 0 }] }),
    A.post('/inventory/purchase-order', poBody({ mr: mr2, lines: [['Aggr Race', 40, 10, 0]] })),
  ]);
  expect([rfqRes.status, poRes.status].filter((s) => s < 300)).toHaveLength(1);
  const p2 = (await plan(mr2))['Aggr Race'];
  expect(p2.po + p2.rfq).toBe(40);
  expect(p2.toRfq).toBe(0);
  await step('6.3 RFQ vs PO race');
  // The loser tried again: refused
  if (rfqRes.status < 300) refused(await A.post('/inventory/purchase-order', poBody({ mr: mr2, lines: [['Aggr Race', 1, 10, 0]] })), /still needs only 0/);
  else refused(await A.post('/inventory/rfq', { materialRequisition: idOf(mr2), validUntil: day(5), suppliers: [{ supplier: idOf(sLocal) }], items: [{ itemType: 'other', itemName: 'Aggr Race', quantity: 1, unit: 'Kg', mrItemIndex: 0 }] }));
  await step('6.4 loser refused');
});

// =================================================================== 7. hold / resume
test('7 hold: draft held → submit/send refused (no number) → resume → send; held while a GRN is in QC → posting, new GRN and gate entry refused → resume → posted', async () => {
  const po = await newPo(A, poBody({ supplier: sUnreg, lines: [['Aggr Hold Board', 100, 10]] }));
  const c0 = await counter();
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }));
  refused(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), /already on hold/);
  refused(await submit(A, po), /on hold \(client payment pending\)/);
  refused(await send(A, po), /on hold/);
  expect(await counter()).toBe(c0);
  expect((await getPo(po)).poNumber).toBeUndefined();
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' }));
  refused(await A.post(`/inventory/purchase-order/${po._id}/resume`, {}), /not on hold/);
  okStatus(await send(A, po));
  let p = await getPo(po);
  expect(p.poStatus).toBe('sent_to_vendor');
  expect(seqOf(p.poNumber)).toBe(c0 + 1);
  await step('7.1 held draft sent after resume');

  // A GRN at QC, then the PO is held
  const line = p.items[0];
  const grn = okStatus(await newGrn(A, po, [[line, 30]]));
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }));
  // QC can be recorded while held; posting waits (and says why)
  const qc = await A.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 30 }] });
  expect(qc.status).toBe(200);
  expect(qc.body.message).toMatch(/Not posted to stock yet: .* is on hold \(client payment pending\)/);
  expect((await A.ok.get(`/inventory/grn/${grn._id}`))).toMatchObject({ grnStatus: 'qc_passed' });
  expect((await A.ok.get(`/inventory/grn/${grn._id}`)).postedToInventory).not.toBe(true);
  refused(await A.post(`/inventory/grn/${grn._id}/post`), /on hold/);
  expect(await InventoryStock.countDocuments({ itemName: 'Aggr Hold Board', quantity: { $gt: 0 } })).toBe(0);
  refused(await newGrn(A, po, [[line, 10]]), /on hold/);
  refused(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(line._id), challanQty: 10 }] }), /on hold/);
  // Revise / cancel while held with a GRN in QC: the GRN blocks them
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'price changed by the mill' }), /in progress/);
  refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'not needed' }), /Cancel GRN-/);
  expect(await figures(po)).toMatchObject({ status: 'sent_to_vendor', 'Aggr Hold Board': [100, 0, 0, 100] });
  await step('7.2 held with GRN in QC');
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' }));
  // The QC can be completed now (it may have stopped half-way: the GRN status tells)
  const g = await A.ok.get(`/inventory/grn/${grn._id}`);
  if (g.grnStatus === 'pending_qc') await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 30 }] });
  else if (g.grnStatus !== 'posted') await A.ok.post(`/inventory/grn/${grn._id}/post`);
  expect((await A.ok.get(`/inventory/grn/${grn._id}`)).grnStatus).toBe('posted');
  expect(await figures(po)).toMatchObject({ status: 'partially_received', 'Aggr Hold Board': [100, 30, 0, 70] });
  // Hold → resume many times; the history keeps every step
  for (let i = 0; i < 3; i += 1) {
    okStatus(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: `payment pending round ${i}` })); // eslint-disable-line no-await-in-loop
    okStatus(await A.post(`/inventory/purchase-order/${po._id}/resume`, {})); // eslint-disable-line no-await-in-loop
  }
  p = await getPo(po);
  expect(p.holdHistory.map((h) => h.action)).toEqual(['held', 'resumed', 'held', 'resumed', 'held', 'resumed', 'held', 'resumed', 'held', 'resumed']);
  await step('7.3 resumed and posted');
});

test('7b hold vs send at the same moment: never "sent while on hold"', async () => {
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const po = await newPo(A, poBody({ supplier: sUnreg, lines: [[`Aggr Race Hold ${i}`, 5, 10]] }));
    // eslint-disable-next-line no-await-in-loop
    await Promise.all([send(A, po), A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' })]);
    // eslint-disable-next-line no-await-in-loop
    const p = await getPo(po);
    // Either sent then held (the supplier is told), or held and still a draft without a number
    if (p.poStatus === 'draft') expect(p.poNumber).toBeUndefined();
    else expect(p.poNumber).toMatch(PO_NO);
    expect(p.hold.active).toBe(true);
  }
  await step('7b');
});

// =================================================================== 8. revise a partly received PO
test('8 revise a partly received PO: open GRN blocks; below received / remove / rename refused; reorder lines; receive during the revision; send; GRNs still map by line id', async () => {
  const mr = await approvedMr([['Aggr Rev A', 100], ['Aggr Rev B', 50]]);
  const po = await sentPo(poBody({ mr, lines: [['Aggr Rev A', 100, 10, 0], ['Aggr Rev B', 50, 20, 1]] }));
  const n = po.poNumber;
  const A0 = lineOf(po, 'Aggr Rev A'); const B0 = lineOf(po, 'Aggr Rev B');
  await receive(po, [[A0, 40]], { challanNumber: 'R1' });
  expect(await figures(po)).toMatchObject({ status: 'partially_received', 'Aggr Rev A': [100, 40, 0, 60] });
  await step('8.0 40 received');
  // A GRN in progress blocks the revision
  const draftGrn = okStatus(await newGrn(A, po, [[B0, 10]]));
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' }), /in progress/);
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'short' }), /at least 10/);
  await A.ok.delete(`/inventory/grn/${draftGrn._id}`, { reason: 'made by mistake' });
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' }));
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price again' }), /only a PO with the supplier/);
  let p = await getPo(po);
  expect(p).toMatchObject({ poStatus: 'draft', revision: 1, poNumber: n });
  // The MR still counts the order in force
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Rev A': 100, 'Aggr Rev B': 50 });
  await step('8.1 revision open');
  const a = lineOf(p, 'Aggr Rev A'); const b = lineOf(p, 'Aggr Rev B');
  refused(await putLines(A, po, [lineBody(a, { quantity: 30 }), lineBody(b)]), /cannot go below 40/);
  refused(await putLines(A, po, [lineBody(b)]), /already has receipts/);
  refused(await putLines(A, po, [lineBody(a, { itemName: 'Aggr Rev Z' }), lineBody(b)]), /cannot be changed to another item/);
  refused(await A.put(`/inventory/purchase-order/${po._id}`, { supplier: idOf(sTwo) }), /supplier cannot be changed in a revision/);
  refused(await putLines(A, po, [lineBody(b, { quantity: 60 }), lineBody(a, { quantity: 90 })]), /still needs only 50/);
  // Reordered (B first) with A cut to 90 and a new rate
  okStatus(await putLines(A, po, [lineBody(b, { rate: 22 }), lineBody(a, { quantity: 90, rate: 11 })]));
  p = await getPo(po);
  expect(p.items.map((l) => [l.itemName, l.quantity, l.receivedQty || 0, idOf(l._id)])).toEqual([['Aggr Rev B', 50, 0, idOf(B0._id)], ['Aggr Rev A', 90, 40, idOf(A0._id)]]);
  expect(await poQtyOf(mr)).toEqual({ 'Aggr Rev A': 90, 'Aggr Rev B': 50 });
  await step('8.2 reordered');
  // Receiving stays open during a revision (the truck brings the order the supplier has); an open GRN holds the floor
  const during = okStatus(await newGrn(A, po, [[A0, 10]], { challanNumber: 'R2' }));
  const pr = await getPo(po);
  refused(await putLines(A, po, [lineBody(lineOf(pr, 'Aggr Rev B')), lineBody(lineOf(pr, 'Aggr Rev A'), { quantity: 45 })]), /cannot go below 50/);
  await A.ok.post(`/inventory/grn/${during._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${during._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] });
  p = await getPo(po);
  expect(p.poStatus).toBe('draft');
  expect(lineOf(p, 'Aggr Rev A').receivedQty).toBe(50);
  await step('8.3 received during the revision');
  okStatus(await send(A, po));
  p = await getPo(po);
  expect(p).toMatchObject({ poStatus: 'partially_received', revision: 1, poNumber: n });
  expect(p.revisions).toHaveLength(1);
  expect(await figures(po)).toMatchObject({ 'Aggr Rev A': [90, 50, 0, 40], 'Aggr Rev B': [50, 0, 0, 50] });
  // 50 × 22 + 90 × 11 = 2090
  expect(p.taxableAmount).toBe(2090);
  await step('8.4 revision sent');
  // A GRN by line id and one by the NEW position (A is line 1 now) both land on A
  await receive(po, [[A0, 5]], { challanNumber: 'R3' });
  const byIndex = okStatus(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 1, receivedQty: 5, storageLocation: idOf(bin) }] }));
  expect(byIndex.items[0].itemName).toBe('Aggr Rev A');
  refused(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 1, receivedQty: 31, storageLocation: idOf(bin) }] }), /only 30/);
  await A.ok.delete(`/inventory/grn/${byIndex._id}`, { reason: 'made by mistake' });
  expect(await figures(po)).toMatchObject({ 'Aggr Rev A': [90, 55, 0, 35] });
  const feed = await activityText(po);
  expect(feed).toMatch(/started a revision of the order/);
  expect(feed).toMatch(/mill raised the price/);
  await step('8.5 GRNs by id and by new position');
});

test('8b discard a revision: back to the version the supplier has; refused when goods came on a line the revision added; discard twice refused', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr Disc A', 100, 10]] }));
  await receive(po, [[po.items[0], 20]]);
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'quantity change asked' }));
  let p = await getPo(po);
  okStatus(await putLines(A, po, [lineBody(p.items[0], { quantity: 60, rate: 12 })]));
  expect((await getPo(po)).items[0]).toMatchObject({ quantity: 60, rate: 12 });
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/discard-revision`));
  p = await getPo(po);
  expect(p).toMatchObject({ poStatus: 'partially_received', revision: 0 });
  expect(p.items[0]).toMatchObject({ quantity: 100, rate: 10, receivedQty: 20 });
  expect(p.totalAmount).toBe(1000);
  refused(await A.post(`/inventory/purchase-order/${po._id}/discard-revision`), /no revision to discard/);
  expect(await activityText(po)).toMatch(/discarded the revision/);
  await step('8b.1 discarded');
  // Revision adds a line, goods come on it while the revision is open → cannot be discarded
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'add the second item' }));
  p = await getPo(po);
  okStatus(await putLines(A, po, [lineBody(p.items[0]), { itemType: 'other', itemName: 'Aggr Disc New', quantity: 10, unit: 'Kg', rate: 5, gstPercent: 18 }]));
  p = await getPo(po);
  // Is the new line receivable before the revision is sent? (the supplier does not have it yet)
  const early = await newGrn(A, po, [[lineOf(p, 'Aggr Disc New'), 5]]);
  if (early.status < 300) {
    await A.ok.post(`/inventory/grn/${early.body.data._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${early.body.data._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 5 }] });
    refused(await A.post(`/inventory/purchase-order/${po._id}/discard-revision`), /added in revision 1/);
  }
  okStatus(await send(A, po));
  refused(await A.post(`/inventory/purchase-order/${po._id}/discard-revision`), /already sent/);
  expect((await getPo(po)).revision).toBe(1);
  await step('8b.2 discard refused');
});

test('8c revise an RFQ-award PO: rate may change, quantity never above the quote, lines never added or removed', async () => {
  const mr = await approvedMr([['Aggr RfqRev A', 80], ['Aggr RfqRev B', 20]]);
  const { po } = await rfqPo(mr, { suppliers: [sLocal], rates: [[10, 4]] });
  okStatus(await send(A, po));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' }));
  const p = await getPo(po);
  const a = lineOf(p, 'Aggr RfqRev A'); const b = lineOf(p, 'Aggr RfqRev B');
  refused(await putLines(A, po, [lineBody(a, { quantity: 81 }), lineBody(b)]), /quoted 80/);
  refused(await putLines(A, po, [lineBody(a)]), /cannot be added or removed/);
  refused(await putLines(A, po, [lineBody(a), lineBody(b), { itemType: 'other', itemName: 'Aggr New', quantity: 1, unit: 'Kg', rate: 1, gstPercent: 18 }]), /cannot be added/);
  okStatus(await putLines(A, po, [lineBody(a, { rate: 10.5, quantity: 60 }), lineBody(b)]));
  okStatus(await send(A, po));
  const after = await getPo(po);
  expect(lineOf(after, 'Aggr RfqRev A')).toMatchObject({ quantity: 60, rate: 10.5 });
  const pl = await plan(mr);
  expect(pl['Aggr RfqRev A'].po).toBe(60);
  expect(pl['Aggr RfqRev A'].po + pl['Aggr RfqRev A'].rfq + pl['Aggr RfqRev A'].toRfq).toBe(80);
  await step('8c');
});

// =================================================================== 9z. GRN cancel after the scrapped part was bought again
test('a posted GRN whose rejected part was scrapped and bought again on another PO cannot be cancelled (it would order that part twice) — chaos seed 302', async () => {
  const mr = await approvedMr([['Aggr Twice Glue', 35]]);
  const po = await sentPo(poBody({ supplier: sUnreg, mr, lines: [['Aggr Twice Glue', 35, 10, 0]] }));
  const glue = lineOf(po, 'Aggr Twice Glue');
  // 35 received, 15 rejected at QC → return; scrapped (thrown away): the PO line is closed short by 15
  const grn = okStatus(await newGrn(A, po, [[glue, 35, { batchNumber: 'TW1' }]]));
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20, rejectedQty: 15, rejectionReasonCode: 'physical_damage' }] });
  const prId = idOf((await A.ok.get(`/inventory/grn/${grn._id}`)).purchaseReturn);
  await A.ok.post(`/inventory/purchase-return/${prId}/cancel`, { reason: 'leaking tins, thrown away', disposition: 'scrapped' });
  expect(lineOf(await getPo(po), 'Aggr Twice Glue')).toMatchObject({ receivedQty: 20, shortClosedQty: 15 });
  // The MR buys the 15 again on a second PO
  const again = await sentPo(poBody({ supplier: sUnreg, mr, lines: [['Aggr Twice Glue', 15, 10, 0]] }));
  expect((await getMr(mr)).items[0].poQty).toBe(35);
  await step('9z.0 scrapped part bought again');
  // Cancelling the first receipt would open the 15 again on the first PO: 50 on order for 35 → refused, nothing changed
  const res = await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery entered' });
  refused(res, new RegExp(`already ordered again \\(${again.poNumber}\\)`));
  expect((await A.ok.get(`/inventory/grn/${grn._id}`)).grnStatus).toBe('posted');
  expect(lineOf(await getPo(po), 'Aggr Twice Glue')).toMatchObject({ receivedQty: 20, shortClosedQty: 15 });
  expect((await getMr(mr)).items[0].poQty).toBe(35);
  await step('9z.1 cancel refused, nothing changed');
  // The second order cancelled first: then the receipt can be cancelled, and the MR is ordered exactly once
  okStatus(await A.post(`/inventory/purchase-order/${again._id}/cancel`, { reason: 'the first delivery is to be redone' }));
  okStatus(await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery entered' }));
  expect(lineOf(await getPo(po), 'Aggr Twice Glue')).toMatchObject({ receivedQty: 0, shortClosedQty: 0 });
  expect((await getMr(mr)).items[0].poQty).toBe(35);
  await step('9z.2 second PO cancelled, receipt cancelled');
});

// =================================================================== 9. return after the lines were reordered
test('fixed: after a revision reorders the PO lines, a debit note on an earlier return prices and closes the WRONG PO line (position-based lookup)', async () => {
  const mr = await approvedMr([['Aggr Map Cheap', 100], ['Aggr Map Dear', 50]]);
  const po = await sentPo(poBody({ supplier: sUnreg, mr, lines: [['Aggr Map Cheap', 100, 10, 0], ['Aggr Map Dear', 50, 50, 1]] }));
  const cheap = lineOf(po, 'Aggr Map Cheap');
  // 100 Cheap received, 20 rejected at QC → a draft purchase return for 20 Cheap
  const grn = okStatus(await newGrn(A, po, [[cheap, 100, { batchNumber: 'MAP1' }]]));
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 80, rejectedQty: 20, rejectionReasonCode: 'physical_damage' }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  const prId = idOf(posted.purchaseReturn);
  expect(prId).toMatch(/^[0-9a-f]{24}$/);
  await step('9.0 rejected 20');
  // Revision: Dear moved to the first line (nothing else changed), sent
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'reorder lines as the mill invoice' }));
  const p = await getPo(po);
  okStatus(await putLines(A, po, [lineBody(lineOf(p, 'Aggr Map Dear')), lineBody(lineOf(p, 'Aggr Map Cheap'))]));
  okStatus(await send(A, po));
  await step('9.1 reordered and sent');
  // The return goes back; the supplier gives a debit note
  await A.ok.post(`/inventory/purchase-return/${prId}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${prId}/goods-returned`, { dispatchChallanNo: 'DC-MAP' });
  const decided = await B.ok.post(`/inventory/purchase-return/${prId}/decision`, { type: 'debit_note' });
  const pr = await A.ok.get(`/inventory/purchase-return/${prId}`);
  const dn = await DebitNote.findById(idOf(decided.debitNote || pr.debitNote)).lean();
  const after = await figures(po);
  // Expected: 20 Cheap at 10 = 200, closed short on the Cheap line; Dear untouched
  expect({ dnSubtotal: r2(dn.subtotal), cheapClosed: after['Aggr Map Cheap'][2], dearClosed: after['Aggr Map Dear'][2] })
    .toEqual({ dnSubtotal: 200, cheapClosed: 20, dearClosed: 0 });
});

// =================================================================== 10. short close
test('10 short close with an open GRN: limited to what no GRN claims; two at once; rest posted → closed; nothing more received; cancel of a GRN on a closed PO', async () => {
  const mr = await approvedMr([['Aggr Short', 100]]);
  const po = await sentPo(poBody({ supplier: sUnreg, mr, lines: [['Aggr Short', 100, 10, 0]] }));
  const line = po.items[0];
  const close = (qty, who = B) => who.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(line._id), qty }], reason: 'mill stopped this grade' });
  refused(await close(10), /a PO that received nothing is cancelled instead/);
  const g1 = await receive(po, [[line, 40]]);
  const open = okStatus(await newGrn(A, po, [[line, 30]]));
  refused(await close(31), /only 30 Kg can be closed short .*30 in goods receipts not posted yet/);
  refused(await B.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(bin._id), qty: 1 }], reason: 'mill stopped this grade' }), /not on/);
  refused(await B.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(line._id), qty: 0 }], reason: 'mill stopped this grade' }));
  refused(await B.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(line._id), qty: 5 }, { poItemId: idOf(line._id), qty: 5 }], reason: 'mill stopped this grade' }), /chosen twice/);
  await step('10.1 refusals');
  // Two short closes of 20 at once: only 30 is closable → exactly one
  const both = await Promise.all([close(20), close(20)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(await figures(po)).toMatchObject({ status: 'partially_received', 'Aggr Short': [100, 40, 20, 40] });
  expect((await poQtyOf(mr))['Aggr Short']).toBe(80);
  expect((await plan(mr))['Aggr Short'].toRfq).toBe(20);
  await step('10.2 closed 20');
  // The open GRN cannot grow into the closed part
  refused(await A.put(`/inventory/grn/${open._id}`, { items: [{ poItemId: idOf(line._id), receivedQty: 41, storageLocation: idOf(bin) }] }));
  // Posted: 70 received, 10 still open → close it → Closed
  await A.ok.post(`/inventory/grn/${open._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${open._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 30 }] });
  expect(await figures(po)).toMatchObject({ status: 'partially_received', 'Aggr Short': [100, 70, 20, 10] });
  okStatus(await close(10));
  expect(await figures(po)).toMatchObject({ status: 'closed', 'Aggr Short': [100, 70, 30, 0] });
  expect((await poQtyOf(mr))['Aggr Short']).toBe(70);
  await step('10.3 closed');
  // Nothing more on a closed PO
  refused(await newGrn(A, po, [[line, 1]]));
  refused(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(line._id), challanQty: 1 }] }));
  refused(await close(1));
  refused(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), /nothing left to hold/);
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'reopen for more goods' }));
  refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'not needed' }));
  // A posted GRN cancelled on the closed PO: it opens again for what that GRN brought
  await A.ok.post(`/inventory/grn/${g1._id}/cancel`, { reason: 'wrong lot booked' });
  expect(await figures(po)).toMatchObject({ status: 'partially_received', 'Aggr Short': [100, 30, 30, 40] });
  await step('10.4 GRN cancelled on the closed PO');
  // Short close is recorded where an employee looks (remarks; the timeline?)
  expect((await getPo(po)).remarks).toMatch(/Closed short: 20 Kg Aggr Short/);
});

// =================================================================== 11. cancel / amend
test('11 cancel with a GRN refused; GRN cancelled → PO cancelled → MR free; nothing received on it; amend → <no>-1 draft; amend twice refused; amend when the MR was re-ordered refused', async () => {
  const mr = await approvedMr([['Aggr Amend', 20]]);
  const po = await sentPo(poBody({ supplier: sUnreg, mr, lines: [['Aggr Amend', 20, 10, 0]] }));
  const n = po.poNumber;
  const line = po.items[0];
  const g = okStatus(await newGrn(A, po, [[line, 5]]));
  refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }), new RegExp(`Cancel ${g.grnNumber} first`));
  refused(await A.post(`/inventory/purchase-order/${po._id}/amend`), /Only a cancelled PO can be amended; use "Revise PO"/);
  await A.ok.post(`/inventory/grn/${g._id}/cancel`, { reason: 'wrong delivery' });
  refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'x' }), /at least 5/);
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }));
  refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }), /cannot be cancelled/);
  expect((await poQtyOf(mr))['Aggr Amend']).toBe(0);
  expect((await plan(mr))['Aggr Amend']).toMatchObject({ po: 0, toRfq: 20 });
  refused(await newGrn(A, po, [[line, 1]]), /Cancelled; goods cannot be received/);
  refused(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(line._id), challanQty: 1 }] }), /Cancelled/);
  refused(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), /nothing left to hold/);
  refused(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'try to revive it' }));
  refused(await A.put(`/inventory/purchase-order/${po._id}`, { remarks: 'edit a cancelled PO' }));
  expect(await activityText(po)).toMatch(/Cancelled.*supplier backed out/);
  await step('11.1 cancelled');
  // Amend: a draft copy numbered <n>-1 for the same lines
  const c0 = await counter();
  const am = okStatus(await A.post(`/inventory/purchase-order/${po._id}/amend`));
  const amended = await getPo(am);
  expect(amended).toMatchObject({ poStatus: 'draft', poNumber: `${n}-1` });
  expect(amended.items.map((l) => [l.itemName, l.quantity, l.receivedQty || 0])).toEqual([['Aggr Amend', 20, 0]]);
  expect((await poQtyOf(mr))['Aggr Amend']).toBe(20);
  refused(await A.post(`/inventory/purchase-order/${po._id}/amend`), /amend/i);
  expect(await PurchaseOrder.countDocuments({ amendedFrom: po._id, status: 1 })).toBe(1);
  await step('11.2 amended');
  // The amendment is submitted and sent with its own number; the counter is not used
  okStatus(await send(A, am));
  expect(await getPo(am)).toMatchObject({ poStatus: 'sent_to_vendor', poNumber: `${n}-1` });
  expect(await counter()).toBe(c0);
  // Back again: the amendment cancelled, another PO covers the MR, then amending the amendment is refused (over-cover)
  okStatus(await A.post(`/inventory/purchase-order/${am._id}/cancel`, { reason: 'supplier backed out again' }));
  const other = await newPo(A, poBody({ supplier: sTwo, mr, lines: [['Aggr Amend', 20, 11, 0]] }));
  refused(await A.post(`/inventory/purchase-order/${am._id}/amend`), /still needs only 0/);
  await A.ok.delete(`/inventory/purchase-order/${other._id}`);
  const am2 = okStatus(await A.post(`/inventory/purchase-order/${am._id}/amend`));
  expect((await getPo(am2)).poNumber).toBe(`${n}-2`);
  await step('11.3 amend of the amendment');
});

test('11b a draft cancelled before it had a number: the backend refuses Amend (the PO list still shows the Amend button for it)', async () => {
  const po = await newPo(A, poBody({ supplier: sUnreg, lines: [['Aggr Draft Cancel', 5, 10]] }));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'made by mistake' }));
  const p = await getPo(po);
  expect(p).toMatchObject({ poStatus: 'cancelled', docstatus: 2 });
  expect(p.poNumber).toBeUndefined();
  refused(await A.post(`/inventory/purchase-order/${po._id}/amend`), /cancelled as a draft, before it had a number/);
  // The frontend condition for the button is isCancelledDoc(row) only (PurchaseOrderPage.jsx ~200): docstatus 2 → shown
  expect(p.docstatus).toBe(2);
  await step('11b');
});

// =================================================================== 12. gate entry → GRN
test('12 gate entry: create, unordered + link, other supplier refused, send back, cancel, GRN from it, second GRN refused, two at once → one, delete/cancel GRN → open again', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr Gate Roll', 100, 10], ['Aggr Gate Core', 20, 2]] }));
  const roll = lineOf(po, 'Aggr Gate Roll'); const core = lineOf(po, 'Aggr Gate Core');
  const otherPo = await sentPo(poBody({ supplier: sTwo, lines: [['Aggr Gate Roll', 10, 10]] }));
  const draftPo = await newPo(A, poBody({ supplier: sUnreg, lines: [['Aggr Gate Draft', 10, 10]] }));
  // On a draft PO: refused
  refused(await gate(A, { purchaseOrder: idOf(draftPo), items: [{ itemName: 'x', challanQty: 1 }] }), /not sent to the supplier yet/);
  refused(await gate(A, { items: [{ itemName: 'Mystery', challanQty: 1 }] }), /Say who the delivery is from/);
  refused(await gate(A, { supplierName: 'Walk-in', items: [] }));
  // Ordered entry
  const ge1 = okStatus(await gate(A, { purchaseOrder: idOf(po), vehicleNumber: 'GJ01AB1234', challanNumber: 'CH-1', items: [{ poItemId: idOf(roll._id), challanQty: 50 }] }));
  expect(ge1).toMatchObject({ entryStatus: 'open', unordered: false });
  expect(ge1.gateEntryNumber).toBeTruthy();
  // Unordered → GRN refused → linked to the PO (lines mapped) → GRN allowed
  const ge2 = okStatus(await gate(A, { supplierName: 'Aggr Small Trader', challanNumber: 'CH-2', items: [{ itemName: 'Paper cores', challanQty: 5 }] }));
  expect(ge2.unordered).toBe(true);
  refused(await newGrn(A, po, [[core, 5]], { gateEntry: idOf(ge2) }), /unordered delivery/);
  refused(await A.post(`/inventory/gate-entries/${ge2._id}/link-po`, { purchaseOrder: idOf(po) }), /not on/);
  okStatus(await A.post(`/inventory/gate-entries/${ge2._id}/link-po`, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(core._id), challanQty: 5 }] }));
  expect(await getGate(ge2)).toMatchObject({ unordered: false, items: [expect.objectContaining({ itemName: 'Aggr Gate Core', challanQty: 5 })] });
  // Linked to another supplier's PO: refused (the entry now has this supplier)
  refused(await A.post(`/inventory/gate-entries/${ge2._id}/link-po`, { purchaseOrder: idOf(otherPo), items: [{ poItemId: idOf(otherPo.items[0]._id), challanQty: 5 }] }), /another supplier/);
  // A GRN from ge1 for the other PO: refused
  refused(await newGrn(A, otherPo, [[otherPo.items[0], 5]], { gateEntry: idOf(ge1) }), /for another purchase order/);
  await step('12.1 entries');
  // GRN from ge1: challan 50, counted 48 without a reason refused; with the reason ok
  refused(await newGrn(A, po, [[roll, 48]], { gateEntry: idOf(ge1) }), /the challan says 50, 48 were counted/);
  expect((await getGate(ge1)).entryStatus).toBe('open');
  const g1 = okStatus(await newGrn(A, po, [[roll, 48, { varianceReason: { code: 'transit_shortage', text: '2 rolls short' } }]], { gateEntry: idOf(ge1) }));
  expect(g1).toMatchObject({ challanNumber: 'CH-1', vehicleNumber: 'GJ01AB1234' });
  expect(await getGate(ge1)).toMatchObject({ entryStatus: 'received' });
  refused(await newGrn(A, po, [[roll, 2]], { gateEntry: idOf(ge1) }), /is received; a GRN cannot be made from it/);
  refused(await A.post(`/inventory/gate-entries/${ge1._id}/cancel`, { reason: 'wrong truck' }), /Only an open gate entry/);
  refused(await A.post(`/inventory/gate-entries/${ge1._id}/return`, { reason: 'wrong truck' }), /Only an open gate entry/);
  // Deleted GRN → entry open again → a new GRN from it → cancelled (not posted) → open again
  await A.ok.delete(`/inventory/grn/${g1._id}`, { reason: 'made by mistake' });
  expect(await getGate(ge1)).toMatchObject({ entryStatus: 'open' });
  const g1b = okStatus(await newGrn(A, po, [[roll, 50]], { gateEntry: idOf(ge1) }));
  await A.ok.post(`/inventory/grn/${g1b._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${g1b._id}/cancel`, { reason: 'wrong delivery' });
  expect(await getGate(ge1)).toMatchObject({ entryStatus: 'open' });
  await step('12.2 GRN from gate entry back and forth');
  // Two GRNs from the same entry at the same moment → one
  const two = await Promise.all([newGrn(A, po, [[roll, 50]], { gateEntry: idOf(ge1) }), newGrn(B, po, [[roll, 50]], { gateEntry: idOf(ge1) })]);
  expect(two.filter((r) => r.status === 201)).toHaveLength(1);
  two.filter((r) => r.status !== 201).forEach((r) => expect(r.status).toBeLessThan(500));
  expect(await GRN.countDocuments({ gateEntry: ge1._id, status: 1, grnStatus: { $ne: 'cancelled' } })).toBe(1);
  await step('12.3 two GRNs at once');
  // Send back at the gate / cancel an entry; GRN from them refused
  const ge3 = okStatus(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(roll._id), challanQty: 10 }] }));
  refused(await A.post(`/inventory/gate-entries/${ge3._id}/return`, { reason: 'wet' }), /at least 5|length/);
  okStatus(await A.post(`/inventory/gate-entries/${ge3._id}/return`, { reason: 'rolls wet in the truck' }));
  refused(await newGrn(A, po, [[roll, 10]], { gateEntry: idOf(ge3) }), /is returned/);
  refused(await A.post(`/inventory/gate-entries/${ge3._id}/cancel`, { reason: 'rolls wet in the truck' }));
  const ge4 = okStatus(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(roll._id), challanQty: 10 }] }));
  okStatus(await A.post(`/inventory/gate-entries/${ge4._id}/cancel`, { reason: 'entered twice' }));
  refused(await newGrn(A, po, [[roll, 10]], { gateEntry: idOf(ge4) }), /is cancelled/);
  refused(await A.put(`/inventory/gate-entries/${ge4._id}`, { vehicleNumber: 'GJ05' }), /can no longer be changed/);
  // A sent-back delivery changed nothing on the PO
  expect(await figures(po)).toMatchObject({ status: 'sent_to_vendor', 'Aggr Gate Roll': [100, 0, 0, 100] });
  await step('12.4 sent back / cancelled');
  // Gate entry linked to a PO that is then held / cancelled: GRN refused
  const ge5 = okStatus(await gate(A, { purchaseOrder: idOf(otherPo), items: [{ poItemId: idOf(otherPo.items[0]._id), challanQty: 10 }] }));
  okStatus(await A.post(`/inventory/purchase-order/${otherPo._id}/hold`, { reason: 'client payment pending' }));
  refused(await newGrn(A, otherPo, [[otherPo.items[0], 10]], { gateEntry: idOf(ge5) }), /on hold/);
  expect((await getGate(ge5)).entryStatus).toBe('open');
  okStatus(await A.post(`/inventory/purchase-order/${otherPo._id}/resume`, {}));
  // A delivery still open at the gate blocks the PO cancel (as SAP with an open inbound delivery, 2026-10-24):
  // it is sent back at the gate first, then the PO is cancelled; nothing is left open against a cancelled PO
  refused(await A.post(`/inventory/purchase-order/${otherPo._id}/cancel`, { reason: 'supplier backed out' }), new RegExp(`${ge5.gateEntryNumber}.*still open at the gate`));
  expect((await getGate(ge5)).entryStatus).toBe('open');
  okStatus(await A.post(`/inventory/gate-entries/${ge5._id}/return`, { reason: 'order was cancelled' }));
  okStatus(await A.post(`/inventory/purchase-order/${otherPo._id}/cancel`, { reason: 'supplier backed out' }));
  refused(await newGrn(A, otherPo, [[otherPo.items[0], 10]], { gateEntry: idOf(ge5) }), /Cancelled|is returned/);
  await step('12.5 held / cancelled PO');
});

test('12b over-receipt: tolerance 10% → 110 of 100 allowed, 111 refused; open GRNs count; two GRNs for the rest at once → one', async () => {
  await fx.setting('over_receipt_tolerance_percent', 10);
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr Tol', 100, 10]] }));
  const line = po.items[0];
  refused(await newGrn(A, po, [[line, 111]]), /only 110 Kg can still be received \(ordered 100 \(\+10% allowed\)/);
  refused(await newGrn(A, po, [[line, 0]]));
  refused(await newGrn(A, po, [[line, -1]]));
  refused(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemId: idOf(line._id), receivedQty: 5, storageLocation: idOf(bin) }, { poItemId: idOf(line._id), receivedQty: 5, storageLocation: idOf(bin) }] }), /appears twice/);
  refused(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(2), items: [{ poItemId: idOf(line._id), receivedQty: 5, storageLocation: idOf(bin) }] }));
  refused(await A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 7, receivedQty: 5, storageLocation: idOf(bin) }] }), /Invalid PO item index/);
  const g1 = okStatus(await newGrn(A, po, [[line, 60]]));
  refused(await newGrn(A, po, [[line, 51]]), /only 50 .*in other open GRNs 60/);
  const two = await Promise.all([newGrn(A, po, [[line, 50]]), newGrn(B, po, [[line, 50]])]);
  expect(two.map((r) => r.status).sort()).toEqual([201, 400]);
  await step('12b.1 open GRNs');
  // All posted: 110 received, status received; nothing more
  await A.ok.post(`/inventory/grn/${g1._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${g1._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60 }] });
  const g2 = two.find((r) => r.status === 201).body.data;
  await A.ok.post(`/inventory/grn/${g2._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${g2._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50 }] });
  expect(await figures(po)).toMatchObject({ status: 'received', 'Aggr Tol': [100, 110, 0, 0] });
  refused(await newGrn(A, po, [[line, 1]]), /fully received/);
  await step('12b.2 over-received within tolerance');
});

// =================================================================== 13. GST / money
test('13 money: discounts, freight, intra-state CGST = SGST, inter-state IGST, unregistered no GST, odd paise, round-off setting', async () => {
  // An independent calculation (not the engine): taxable per line to paise, each tax summed and rounded once
  const expected = (lines, { disc = 0, charges = 0, inter = false, roundOff = false }) => {
    let taxable = 0; let gst = 0;
    lines.forEach(({ qty, rate, d = 0, g }) => {
      const t = Math.round(qty * rate * (1 - d / 100) * (1 - disc / 100) * 100) / 100;
      taxable += t; gst += (t * g) / 100;
    });
    const rnd = (v) => (roundOff ? Math.round(v) : Math.round(v * 100 + 1e-9) / 100);
    const half = rnd(gst / 2);
    const igst = rnd(gst);
    const tax = inter ? igst : half * 2;
    return { taxable: r2(taxable), cgst: inter ? 0 : half, sgst: inter ? 0 : half, igst: inter ? igst : 0, total: r2(taxable + tax + charges) };
  };
  const lines = [{ qty: 3, rate: 10.11, d: 5, g: 18 }, { qty: 7, rate: 33.33, g: 12 }, { qty: 1, rate: 0.07, g: 5 }];
  const body = (supplier) => poBody({
    supplier, discountPercent: 2.5, freightCharges: 150.5, packingCharges: 20, otherCharges: 0.33,
    lines: [['Aggr Money A', 3, 10.11, null, { discountPercent: 5 }], ['Aggr Money B', 7, 33.33, null, { gstPercent: 12 }], ['Aggr Money C', 1, 0.07, null, { gstPercent: 5 }]],
  });
  const pick = (p) => ({ taxable: p.taxableAmount, cgst: p.cgstAmount, sgst: p.sgstAmount, igst: p.igstAmount, total: p.totalAmount });
  const local = await getPo(await newPo(A, body(sLocal)));
  expect(pick(local)).toEqual(expected(lines, { disc: 2.5, charges: 170.83 }));
  expect(local.chargesAmount).toBe(170.83);
  // Lines add up exactly to the document
  expect(r2(local.items.reduce((t, l) => t + l.cgstAmount, 0))).toBe(local.cgstAmount);
  const inter = await getPo(await newPo(A, body(sInter)));
  expect(pick(inter)).toEqual(expected(lines, { disc: 2.5, charges: 170.83, inter: true }));
  expect(inter.isInterState).toBe(true);
  const unreg = await getPo(await newPo(A, body(sUnreg)));
  expect({ gst: unreg.totalGstAmount, rates: unreg.items.map((l) => l.gstPercent), total: unreg.totalAmount }).toEqual({ gst: 0, rates: [0, 0, 0], total: r2(local.taxableAmount + 170.83) });
  await step('13.1 three suppliers');
  // Totals follow every change: qty edit, discount, supplier switch, send, revise
  okStatus(await putLines(A, local, local.items.map((l) => lineBody(l, l.itemName === 'Aggr Money B' ? { quantity: 70 } : {})), { discountPercent: 0, freightCharges: 0 }));
  let p = await getPo(local);
  const lines2 = [{ qty: 3, rate: 10.11, d: 5, g: 18 }, { qty: 70, rate: 33.33, g: 12 }, { qty: 1, rate: 0.07, g: 5 }];
  expect(pick(p)).toEqual(expected(lines2, { charges: 20.33 }));
  okStatus(await send(A, local));
  okStatus(await A.post(`/inventory/purchase-order/${local._id}/revise`, { reason: 'freight added by the mill' }));
  okStatus(await A.put(`/inventory/purchase-order/${local._id}`, { freightCharges: 99.99 }));
  p = await getPo(local);
  expect(pick(p)).toEqual(expected(lines2, { charges: 120.32 }));
  okStatus(await send(A, local));
  // Round-off setting: whole rupees per tax
  await saveSetting('round_off_gst_values', true);
  const rounded = await getPo(await newPo(A, body(sLocal)));
  expect(pick(rounded)).toEqual(expected(lines, { disc: 2.5, charges: 170.83, roundOff: true }));
  // Negative charges / GST rate not allowed refused
  refused(await A.post('/inventory/purchase-order', { ...body(sLocal), freightCharges: -1 }), /cannot be negative/);
  refused(await A.post('/inventory/purchase-order', poBody({ supplier: sLocal, lines: [['Aggr Money X', 1, 10, null, { gstPercent: 7 }]] })), /GST/);
  await step('13.2 money follows changes');
});

// =================================================================== 14. permissions
test('14 permissions: PO-create only cannot submit / send / edit; storekeeper makes gate entries and GRNs but cannot edit, hold, cancel, revise or close a PO', async () => {
  const creator = api(await makeUser({ name: 'Creator', permissions: ['purchaseOrder_create', 'purchaseOrder_read'] }));
  const store = api(await makeUser({ name: 'Store', permissions: ['grn_create', 'grn_read', 'grn_update', 'purchaseOrder_read'] }));
  const editor = api(await makeUser({ name: 'Editor', permissions: ['purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update'] }));
  const draft = await newPo(creator, poBody({ supplier: sUnreg, lines: [['Aggr Perm', 50, 10]] }));
  const c0 = await counter();
  refused(await submit(creator, draft), /permission/, 403);
  refused(await send(creator, draft), /permission/, 403);
  refused(await creator.put(`/inventory/purchase-order/${draft._id}`, { remarks: 'x' }), /permission/, 403);
  refused(await creator.delete(`/inventory/purchase-order/${draft._id}`), /permission/, 403);
  refused(await creator.post(`/inventory/purchase-order/${draft._id}/hold`, { reason: 'client payment pending' }), /permission/, 403);
  // With update (no send right): submit gives the number, sending is refused
  refused(await send(editor, draft), /permission/, 403);
  expect(await counter()).toBe(c0);
  okStatus(await submit(editor, draft));
  expect((await getPo(draft)).poStatus).toBe('approved');
  refused(await send(editor, draft), /permission/, 403);
  okStatus(await send(A, draft));
  const po = await getPo(draft);
  await step('14.1 creator / editor');
  // Storekeeper: gate entry + GRN yes; PO changes no
  const ge = okStatus(await gate(store, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }));
  const g = okStatus(await newGrn(store, po, [[po.items[0], 20]], { gateEntry: idOf(ge) }));
  okStatus(await store.post(`/inventory/grn/${g._id}/submit-qc`));
  refused(await store.put(`/inventory/purchase-order/${po._id}`, { remarks: 'x' }), /permission/, 403);
  refused(await store.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), /permission/, 403);
  refused(await store.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'not needed' }), /permission/, 403);
  refused(await store.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'change the order now' }), /permission/, 403);
  refused(await store.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }), /permission/, 403);
  refused(await store.post('/inventory/purchase-order', poBody({ supplier: sUnreg, lines: [['Aggr Perm 2', 1, 1]] })), /permission/, 403);
  refused(await store.post(`/inventory/grn/${g._id}/post`), /permission/, 403);
  // The creator cannot receive goods
  refused(await creator.post('/inventory/grn', grnBody(po, [[po.items[0], 1]])), /permission/, 403);
  refused(await creator.post('/inventory/gate-entries', { purchaseOrder: idOf(po), items: [{ poItemId: idOf(po.items[0]._id), challanQty: 1 }] }), /permission/, 403);
  expect(await figures(po)).toMatchObject({ status: 'sent_to_vendor', 'Aggr Perm': [50, 0, 0, 50] });
  await step('14.2 storekeeper');
});

// =================================================================== 15. Create PO from an MR, round trips
test('15 Create PO from an MR (one click): draft → deleted → again → submitted → cancelled → again; never more than the MR needs', async () => {
  const mr = await approvedMr([['Aggr Click', 25]]);
  for (let round = 0; round < 3; round += 1) {
    // eslint-disable-next-line no-await-in-loop
    const made = await fromMrConfirmed(A, { materialRequisition: idOf(mr) });
    expect(made.status).toBe(201);
    const id = made.body.data._id;
    // eslint-disable-next-line no-await-in-loop
    expect((await poQtyOf(mr))['Aggr Click']).toBe(25);
    // A second click: the preview has nothing left to show, and a Confirm posted anyway is refused the same way
    // eslint-disable-next-line no-await-in-loop
    refused(await previewFromMr(A, { materialRequisition: idOf(mr) }), /nothing left to buy/);
    // eslint-disable-next-line no-await-in-loop
    refused(await A.post('/inventory/purchase-order/from-mr', { materialRequisition: idOf(mr) }), /nothing left to buy/);
    // The draft has rate 0 (no history): submit refused by name until the buyer enters it
    // eslint-disable-next-line no-await-in-loop
    const p = await getPo(id);
    if (!(p.items[0].rate > 0)) {
      refused(await submit(A, id), /fill in the rate/); // eslint-disable-line no-await-in-loop
      okStatus(await putLines(A, id, [lineBody(p.items[0], { rate: 9 })])); // eslint-disable-line no-await-in-loop
    }
    if (round === 0) await A.ok.delete(`/inventory/purchase-order/${id}`); // eslint-disable-line no-await-in-loop
    else {
      okStatus(await send(A, id)); // eslint-disable-line no-await-in-loop
      okStatus(await A.post(`/inventory/purchase-order/${id}/cancel`, { reason: `round ${round} supplier backed out` })); // eslint-disable-line no-await-in-loop
    }
    // eslint-disable-next-line no-await-in-loop
    expect((await poQtyOf(mr))['Aggr Click']).toBe(0);
    await step(`15 round ${round}`); // eslint-disable-line no-await-in-loop
  }
  // The last purchase now decides supplier and rate
  const made = okStatus(await fromMrConfirmed(A, { materialRequisition: idOf(mr) }));
  const last = await getPo(made);
  expect(last.items[0]).toMatchObject({ quantity: 25 });
  await step('15 end');
});

// =================================================================== 16. races between PO actions and GRNs
test('16 races: short close vs GRN, cancel vs GRN, delete draft vs send, revise vs GRN, hold vs GRN — never both where only one may win, never 5xx', async () => {
  const no5xx = (rs) => rs.forEach((r) => expect(r.status).toBeLessThan(500));
  for (let round = 0; round < 3; round += 1) {
    /* eslint-disable no-await-in-loop */
    // Short close 60 vs a GRN for the same 60
    const p1 = await sentPo(poBody({ supplier: sUnreg, lines: [[`Aggr RaceSC ${round}`, 100, 10]] }));
    await receive(p1, [[p1.items[0], 40]]);
    const r1 = await Promise.all([
      B.post(`/inventory/purchase-order/${p1._id}/short-close`, { lines: [{ poItemId: idOf(p1.items[0]._id), qty: 60 }], reason: 'mill stopped this grade' }),
      newGrn(A, p1, [[p1.items[0], 60]]),
    ]);
    no5xx(r1);
    expect(r1.filter((r) => r.status < 300)).toHaveLength(1);
    const l1 = (await getPo(p1)).items[0];
    const open1 = (await GRN.find({ purchaseOrder: p1._id, status: 1, grnStatus: 'draft' }).lean()).reduce((t, g) => t + g.items[0].receivedQty, 0);
    expect(l1.receivedQty + l1.shortClosedQty + open1).toBeLessThanOrEqual(100);
    await step(`16.${round} short close vs GRN`);

    // Cancel vs a GRN (nothing received yet)
    const p2 = await sentPo(poBody({ supplier: sUnreg, lines: [[`Aggr RaceCx ${round}`, 50, 10]] }));
    const r2 = await Promise.all([A.post(`/inventory/purchase-order/${p2._id}/cancel`, { reason: 'supplier backed out' }), newGrn(A, p2, [[p2.items[0], 10]])]);
    no5xx(r2);
    expect(r2.filter((r) => r.status < 300)).toHaveLength(1);
    const st2 = (await getPo(p2)).poStatus;
    const grns2 = await GRN.countDocuments({ purchaseOrder: p2._id, status: 1, grnStatus: { $ne: 'cancelled' } });
    expect(st2 === 'cancelled' ? grns2 : 1).toBe(st2 === 'cancelled' ? 0 : 1);
    await step(`16.${round} cancel vs GRN`);

    // Delete a draft vs Send it
    const d = await newPo(A, poBody({ supplier: sUnreg, lines: [[`Aggr RaceDel ${round}`, 5, 10]] }));
    const c0 = await counter();
    const r3 = await Promise.all([A.delete(`/inventory/purchase-order/${d._id}`), send(A, d)]);
    no5xx(r3);
    expect(r3.filter((r) => r.status < 300)).toHaveLength(1);
    const after = await PurchaseOrder.findById(d._id).lean();
    if (after.status === 2) expect({ number: after.poNumber || null, counter: await counter() }).toEqual({ number: null, counter: c0 });
    else expect(after).toMatchObject({ poStatus: 'sent_to_vendor' });
    await step(`16.${round} delete vs send`);

    // Revise vs GRN: both may succeed only as "revise first, then receive during the revision"
    const p4 = await sentPo(poBody({ supplier: sUnreg, lines: [[`Aggr RaceRev ${round}`, 50, 10]] }));
    const r4 = await Promise.all([A.post(`/inventory/purchase-order/${p4._id}/revise`, { reason: 'mill raised the price' }), newGrn(A, p4, [[p4.items[0], 10]])]);
    no5xx(r4);
    expect(r4[1].status).toBe(201); // receiving is never stopped by a revision
    await step(`16.${round} revise vs GRN`);

    // Hold vs GRN: the GRN may be made first; it then cannot post while held
    const p5 = await sentPo(poBody({ supplier: sUnreg, lines: [[`Aggr RaceHold ${round}`, 50, 10]] }));
    const r5 = await Promise.all([A.post(`/inventory/purchase-order/${p5._id}/hold`, { reason: 'client payment pending' }), newGrn(A, p5, [[p5.items[0], 10]])]);
    no5xx(r5);
    expect(r5[0].status).toBe(200);
    if (r5[1].status === 201) {
      const gid = r5[1].body.data._id;
      okStatus(await A.post(`/inventory/grn/${gid}/submit-qc`));
      const qc = await A.post(`/inventory/grn/${gid}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] });
      expect(qc.body.message).toMatch(/Not posted to stock yet: .*on hold/);
      refused(await A.post(`/inventory/grn/${gid}/post`), /on hold/);
    }
    expect((await getPo(p5)).items[0].receivedQty || 0).toBe(0);
    await step(`16.${round} hold vs GRN`);
    /* eslint-enable no-await-in-loop */
  }
});

// =================================================================== 17. RFQ PO cancelled → amend
test('fixed: Amend of a cancelled RFQ-award PO is always refused ("100 in open RFQs" = its own released award); the RFQ re-link in amend() can never run', async () => {
  const mr = await approvedMr([['Aggr RfqAm', 100]]);
  const { rfq, po } = await rfqPo(mr, { suppliers: [sLocal, sTwo], rates: [[10], [11]] });
  okStatus(await send(A, po));
  const n = (await getPo(po)).poNumber;
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier asked to re-issue' }));
  const p = (await plan(mr))['Aggr RfqAm'];
  expect(p.po).toBe(0);
  expect(p.po + p.rfq + p.toRfq).toBe(100);
  await step('17.1 cancelled');
  // The award is released on cancel (purchaseOrder unset, releasedFrom = the PO)
  expect((await getRfq(rfq)).awards.map((a) => [a.quantity, a.purchaseOrder || null, idOf(a.releasedFrom)])).toEqual([[100, null, idOf(po)]]);
  const am = await A.post(`/inventory/purchase-order/${po._id}/amend`);
  // Expected: a draft <no>-1 tied to the same RFQ / quotation, the award pointing at it, the MR covered once
  expect({ status: am.status, message: am.status >= 400 ? am.body.message : 'ok' }).toEqual({ status: 201, message: 'ok' });
  expect((await getPo(am.body.data._id)).poNumber).toBe(`${n}-1`);
  expect((await plan(mr))['Aggr RfqAm']).toMatchObject({ po: 100, rfq: 0, toRfq: 0 });
  await step('17.2 amended');
});

test('17b RFQ-award PO cancelled → the buyer\'s way back: drop the award → choose again → Send for PO; no double PO', async () => {
  const mr = await approvedMr([['Aggr RfqBack', 100]]);
  const { rfq, po, quotes } = await rfqPo(mr, { suppliers: [sLocal, sTwo], rates: [[10], [11]] });
  okStatus(await send(A, po));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }));
  refused(await A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`));
  okStatus(await A.post(`/inventory/rfq/${idOf(rfq)}/drop-award`, { purchaseOrderId: idOf(po), reason: 'choose the other supplier' }));
  okStatus(await A.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(quotes[1]), selectionReason: 'first supplier backed out' }));
  const [g1, g2] = await Promise.all([A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`), A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`)]);
  expect([g1.status, g2.status].filter((x) => x < 300)).toHaveLength(1);
  expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1, poStatus: { $ne: 'cancelled' } })).toBe(1);
  expect((await plan(mr))['Aggr RfqBack']).toMatchObject({ po: 100, rfq: 0, toRfq: 0 });
  const second = await PurchaseOrder.findOne({ linkedRfq: rfq._id, status: 1, poStatus: 'draft' }).lean();
  expect(idOf(second.supplier)).toBe(idOf(sTwo));
  await step('17b');
});

// =================================================================== 18. gate entry edited to another supplier's PO
test('fixed: a gate entry recorded for one supplier\'s PO can be edited (PUT) onto another supplier\'s PO — link-po refuses the same move', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr GE Board', 50, 10]] }));
  const other = await sentPo(poBody({ supplier: sTwo, lines: [['Aggr GE Board', 50, 12]] }));
  const ge = okStatus(await gate(A, { purchaseOrder: idOf(po), challanNumber: 'TRADER-1', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }));
  const res = await A.put(`/inventory/gate-entries/${ge._id}`, { purchaseOrder: idOf(other), items: [{ poItemId: idOf(other.items[0]._id), challanQty: 20 }] });
  const after = await getGate(ge);
  // Expected: refused like link-po ("… is with another supplier"); the entry stays on the trader's PO
  expect({ status: res.status, supplier: idOf(after.supplier), po: idOf(after.purchaseOrder) }).toEqual({ status: 400, supplier: idOf(sUnreg), po: idOf(po) });
});

test('18b GRN from a gate entry may add a line that is not on the challan (no challan quantity, no variance asked)', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr GE Roll', 50, 10], ['Aggr GE Core', 20, 2]] }));
  const ge = okStatus(await gate(A, { purchaseOrder: idOf(po), items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }));
  const res = await newGrn(A, po, [[po.items[0], 20], [po.items[1], 20]], { gateEntry: idOf(ge) });
  // Recorded as behaviour: the second line is received although the truck's challan does not list it
  expect(res.status).toBe(201);
  expect(res.body.data.items.map((l) => [l.itemName, l.challanQty ?? null])).toEqual([['Aggr GE Roll', 20], ['Aggr GE Core', null]]);
  await step('18b');
});

// =================================================================== 19. history
test('fixed: hold / resume leave no entry in the PO timeline (activity), and the hold history is not shown anywhere once resumed', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr Hist', 10, 10]] }));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' }));
  expect((await getPo(po)).holdHistory.map((h) => h.action)).toEqual(['held', 'resumed']);
  const feed = await activityText(po);
  expect({ hold: /hold/i.test(feed), resume: /resum/i.test(feed) }).toEqual({ hold: true, resume: true });
});

// =================================================================== 20. hold during a revision; MR moved on a draft
test('20 hold during a revision blocks submit and send of the revision; a direct draft moved to another MR re-sums both MRs', async () => {
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr HoldRev', 40, 10]] }));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' }));
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }));
  const p = await getPo(po);
  okStatus(await putLines(A, po, [lineBody(p.items[0], { rate: 11 })]));
  refused(await submit(A, po), /on hold/);
  refused(await send(A, po), /on hold/);
  // Receiving against the order in force is also stopped while held
  refused(await newGrn(A, po, [[p.items[0], 5]]), /on hold/);
  okStatus(await A.post(`/inventory/purchase-order/${po._id}/resume`, {}));
  okStatus(await send(A, po));
  expect(await getPo(po)).toMatchObject({ poStatus: 'sent_to_vendor', revision: 1 });
  expect((await getPo(po)).items[0].rate).toBe(11);
  await step('20.1 hold during revision');

  const mr1 = await approvedMr([['Aggr Move', 30]]);
  const mr2 = await approvedMr([['Aggr Move', 30]]);
  const d = await newPo(A, poBody({ mr: mr1, lines: [['Aggr Move', 30, 10, 0]] }));
  expect((await poQtyOf(mr1))['Aggr Move']).toBe(30);
  okStatus(await A.put(`/inventory/purchase-order/${d._id}`, { materialRequisition: idOf(mr2), items: [lineBody((await getPo(d)).items[0], { mrItemId: undefined })] }));
  expect([(await poQtyOf(mr1))['Aggr Move'], (await poQtyOf(mr2))['Aggr Move']]).toEqual([0, 30]);
  await step('20.2 moved to another MR');
  // Moving it back onto MR1 while a second PO already covers MR1 is refused
  await newPo(A, poBody({ mr: mr1, lines: [['Aggr Move', 30, 10, 0]] }));
  refused(await A.put(`/inventory/purchase-order/${d._id}`, { materialRequisition: idOf(mr1), items: [lineBody((await getPo(d)).items[0], { mrItemId: undefined })] }), /still needs only 0/);
  await step('20.3 move back refused');
});

// =================================================================== 21. odds and ends
test('21 MR undo-send with a draft PO, double revise / double hold at once, cancel while held', async () => {
  // MR line taken back from the RFQ list while a draft PO orders it: refused
  const mr = await approvedMr([['Aggr Undo', 10]]);
  await newPo(A, poBody({ mr, lines: [['Aggr Undo', 10, 10, 0]] }));
  refused(await B.post(`/inventory/material-requisition/${mr._id}/undo-send`, { lineIds: [idOf(mr.items[0]._id)] }));
  refused(await A.post(`/inventory/material-requisition/${mr._id}/send-back`, { lineIds: [idOf(mr.items[0]._id)], reason: 'not needed now' }));
  await step('21.1');
  // Two revisions started at the same moment → one; two holds → one
  const po = await sentPo(poBody({ supplier: sUnreg, lines: [['Aggr Twice Rev', 10, 10]] }));
  const rv = await Promise.all([A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' }), B.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill raised the price' })]);
  expect(rv.filter((r) => r.status === 200)).toHaveLength(1);
  rv.forEach((r) => expect(r.status).toBeLessThan(500));
  expect((await getPo(po)).revision).toBe(1);
  const hd = await Promise.all([A.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), B.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' })]);
  expect(hd.filter((r) => r.status === 200)).toHaveLength(1);
  expect((await getPo(po)).holdHistory).toHaveLength(1);
  // Cancel while held (the order is dropped: allowed or refused, never half-done); resume of a cancelled PO refused
  const cx = await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'client cancelled the job' });
  // eslint-disable-next-line no-console
  console.log('21 cancel while held:', cx.status, cx.body.message);
  if (cx.status === 200) {
    refused(await A.post(`/inventory/purchase-order/${po._id}/resume`, {}), /nothing to resume/);
    expect((await getPo(po)).poStatus).toBe('cancelled');
  }
  await step('21.2');
});

test('fixed: a draft PO is submitted and sent to a supplier that was deleted from the supplier master after the draft was made', async () => {
  const gone = await Supplier.create({ supplierName: 'Aggr Gone Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] });
  const d = await newPo(A, poBody({ supplier: gone, lines: [['Aggr Gone', 5, 10]] }));
  await Supplier.updateOne({ _id: gone._id }, { $set: { status: 2 } });
  // Creating a new PO for it is refused ("Supplier not found"), but the old draft goes out
  refused(await A.post('/inventory/purchase-order', poBody({ supplier: gone, lines: [['Aggr Gone', 5, 10]] })), /Supplier not found/);
  const res = await send(A, d);
  const after = await getPo(d);
  expect({ status: res.status, poStatus: after.poStatus, number: after.poNumber || null }).toEqual({ status: 400, poStatus: 'draft', number: null });
});
