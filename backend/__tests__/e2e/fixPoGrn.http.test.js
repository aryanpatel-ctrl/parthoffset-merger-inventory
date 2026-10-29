/**
 * Fixes of 2026-10-24 on the PO → gate entry → GRN stage (edge cases next to the aggr* findings):
 *  1. units: a PO made by "Send for PO" carries the stock-unit factor; a GRN refuses a PO line in another unit than
 *     the stock unit that has no factor (older POs) instead of booking 1 : 1
 *  2. submit / send re-check the MR(s) (closed / cancelled since the draft) and the supplier (deleted / inactive)
 *     inside their transaction
 *  3. amend of a cancelled RFQ-award PO takes its released award back; refused when the award was dropped
 *  4. gate entry edit cannot move the delivery onto another supplier's PO
 *  5. every line of an MR-linked PO is an MR line (older lines already on the PO stay)
 *  6. QC right (grn_qc), receiver ≠ inspector (unless grn_qcOwn), inspector = acting user, GRN edits by stage
 *  7. accepted goods never go into a quarantine / scrap / at-vendor / in-transit bin
 * After every scenario: expectConsistent (stock = ledger, PO received = posted GRNs, MR ordered = live POs).
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { PurchaseOrder, MaterialRequisition, GRN, VendorRFQ } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const refused = (res, pattern, status) => {
  if (!(res.status >= 400 && res.status < 500)) throw new Error(`expected a refusal, got ${res.status}: ${res.body?.message}`);
  if (status) expect(res.status).toBe(status);
  if (pattern) expect(`${res.body?.message} ${JSON.stringify(res.body?.errors || '')}`).toMatch(pattern);
  return res;
};
const ok = (res) => {
  if (res.status >= 400 || res.body?.status === false) throw new Error(`expected success, got ${res.status}: ${res.body?.message}`);
  return res.body.data?.data?._id ? res.body.data.data : res.body.data;
};

let A; let B; let sOne; let sTwo; let bin;
beforeEach(async () => {
  await db.clear();
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other', 'paper'] };
  sOne = await Supplier.create({ ...base, supplierName: 'Fix Mill One' });
  sTwo = await Supplier.create({ ...base, supplierName: 'Fix Mill Two' });
  bin = await fx.location();
});

const approvedMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'fix po grn test' }, requestingDepartment: 'production', requiredDate: day(10),
    items: items.map(([itemName, quantity, extra = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Kg', ...extra })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const line = (itemName, quantity, rate, extra = {}) => ({ itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent: 18, ...extra });
const newPo = (body) => A.post('/inventory/purchase-order', { supplier: idOf(sOne), expectedDeliveryDate: day(7), ...body });
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const submit = (po) => A.post(`/inventory/purchase-order/${idOf(po)}/submit`);
const send = (po) => A.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
const sentPo = async (body) => { const po = ok(await newPo(body)); ok(await send(po)); return getPo(po); };
const grnBody = (po, qty, extra = {}) => ({ purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: 'FX1' }], ...extra });

/** MR → RFQ (two suppliers) → quotes → first selected → Send for PO: the draft PO */
const rfqPo = async (mr, { unit = 'Kg', qty, rates = [10, 11], item = {} } = {}) => {
  const l = mr.items[0];
  const quantity = qty ?? l.quantity;
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(sOne) }, { supplier: idOf(sTwo) }], items: [{ itemType: l.itemType, itemName: l.itemName, quantity, unit, mrItemIndex: 0, ...item }] });
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
  const quotes = [];
  for (const [i, s] of [sOne, sTwo].entries()) {
    // eslint-disable-next-line no-await-in-loop
    const { quote } = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: l.itemName, quotedQty: quantity, unit, rate: rates[i], gstPercent: 12 }] });
    quotes.push(quote);
  }
  await A.ok.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
  const made = await A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
  return { rfq, quotes, po: await getPo(made.purchaseOrders ? made.purchaseOrders[0] : made.purchaseOrder) };
};

// =================================================================== 1. units
test('1 Send for PO in Ream keeps factor 100 through an edit; a GRN refuses an older PO line in Kg for paper stocked in Sheets with no factor', async () => {
  const paper = await Paper.create({ quality: 'Fix Maplitho', gsm: 90, mill: 'JK', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], hsnCode: '4802', status: 1 });
  const name = 'Fix Maplitho - 90 GSM - JK';
  const master = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
  const mr = await approvedMr([[name, 1000, { ...master, unit: 'Sheets' }]]);
  const { po } = await rfqPo(mr, { unit: 'Ream', qty: 10, rates: [700, 720], item: master });
  expect(po.items[0]).toMatchObject({ unit: 'Ream', quantity: 10, conversionFactor: 100, stockUom: 'Sheets' });
  // A transport edit and a lowered quantity keep the factor; the MR counts it in Sheets
  ok(await A.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: 'road', items: [{ _id: idOf(po.items[0]._id), ...master, itemName: name, quantity: 8, unit: 'Ream', rate: po.items[0].rate, gstPercent: po.items[0].gstPercent }] }));
  expect((await getPo(po)).items[0]).toMatchObject({ quantity: 8, conversionFactor: 100 });
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(800);
  await expectConsistent('1.1 Ream PO edited');

  // An older PO (made before the factors): line in Kg, no stock unit, factor 1 → GRN refused, nothing claimed
  const old = await sentPo({ items: [line('Fix Kg board', 50, 10)] });
  await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(old._id) }, { $set: { 'items.0.item': paper._id, 'items.0.itemModel': 'Paper', 'items.0.itemType': 'paper', 'items.0.conversionFactor': 1 }, $unset: { 'items.0.stockUom': '' } });
  refused(await A.post('/inventory/grn', grnBody(old, 10)), /ordered in Kg but the item is stocked in Sheets.*Revise the PO/);
  expect(await GRN.countDocuments({ purchaseOrder: old._id })).toBe(0);
  // A PO line in its stock unit without a stored stock unit (older data) is received as before
  const plain = await sentPo({ items: [line('Fix plain glue', 20, 5)] });
  await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(plain._id) }, { $unset: { 'items.0.stockUom': '' } });
  ok(await A.post('/inventory/grn', grnBody(plain, 5)));
  await expectConsistent('1.2 old PO refused at GRN');
});

// =================================================================== 2. submit / send re-check MR and supplier
test('2 MR closed / cancelled behind a draft (or an approved PO) and an inactive supplier: submit and send refused, nothing numbered or sent', async () => {
  const mr = await approvedMr([['Fix Closed Ink', 30]]);
  const draft = ok(await newPo({ materialRequisition: idOf(mr), items: [line('Fix Closed Ink', 10, 10, { mrItemIndex: 0 })] }));
  const approved = ok(await newPo({ materialRequisition: idOf(mr), items: [line('Fix Closed Ink', 10, 10, { mrItemIndex: 0 })] }));
  ok(await submit(approved));
  expect((await getPo(approved)).poStatus).toBe('approved');
  // Closed directly (as an older close, or one that raced the submit, left it)
  await MaterialRequisition.updateOne({ _id: mr._id }, { $set: { mrStatus: 'closed' } });
  refused(await submit(draft), /is closed: nothing more is bought/);
  refused(await send(draft), /is closed/);
  refused(await send(approved), /is closed/);
  expect((await getPo(draft))).toMatchObject({ poStatus: 'draft' });
  expect((await getPo(draft)).poNumber).toBeUndefined();
  expect((await getPo(approved)).poStatus).toBe('approved');
  await MaterialRequisition.updateOne({ _id: mr._id }, { $set: { mrStatus: 'cancelled' } });
  refused(await submit(draft), /is cancelled/);
  await MaterialRequisition.updateOne({ _id: mr._id }, { $set: { mrStatus: 'approved' } });
  ok(await send(approved));
  await expectConsistent('2.1 MR closed behind POs');

  // Supplier set inactive / deleted after the draft
  const d = ok(await newPo({ supplier: idOf(sTwo), items: [line('Fix Inactive', 5, 10)] }));
  await Supplier.updateOne({ _id: sTwo._id }, { $set: { status: 0 } });
  refused(await submit(d), /inactive in the supplier master/);
  refused(await send(d), /inactive in the supplier master/);
  await Supplier.updateOne({ _id: sTwo._id }, { $set: { status: 1 } });
  const two = await Promise.all([submit(d), submit(d)]);
  expect(two.map((r) => r.status).sort()).toEqual([200, 400]);
  expect((await getPo(d)).poNumber).toMatch(/^PO-/);
  await expectConsistent('2.2 supplier inactive');
});

// =================================================================== 3. amend a cancelled RFQ PO
test('3 amend a cancelled RFQ PO: takes its award back once (two amends at once → one); refused after the award was dropped', async () => {
  const mr = await approvedMr([['Fix RfqAm', 100]]);
  const { rfq, po } = await rfqPo(mr);
  ok(await send(po));
  ok(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier asked to re-issue' }));
  const both = await Promise.all([A.post(`/inventory/purchase-order/${po._id}/amend`), A.post(`/inventory/purchase-order/${po._id}/amend`)]);
  expect(both.map((r) => r.status).sort()).toEqual([201, 400]);
  const am = both.find((r) => r.status === 201).body.data;
  const r = await A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
  expect(r.awards.map((a) => [a.quantity, idOf(a.purchaseOrder), a.releasedFrom || null])).toEqual([[100, idOf(am._id), null]]);
  expect(r.rfqStatus).toBe('po_generated');
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(100);
  await expectConsistent('3.1 amended');
  // The amendment deleted: its award is selected again (as for any RFQ draft); Send for PO makes it again
  ok(await A.delete(`/inventory/purchase-order/${am._id}`));
  ok(await A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`));
  await expectConsistent('3.2 amendment deleted, sent for PO again');

  // Award dropped after the cancel (released to a new RFQ): amend refused, telling the buyer what to do
  const mr2 = await approvedMr([['Fix RfqDrop', 50]]);
  const two = await rfqPo(mr2);
  ok(await send(two.po));
  ok(await A.post(`/inventory/purchase-order/${two.po._id}/cancel`, { reason: 'supplier backed out' }));
  ok(await A.post(`/inventory/rfq/${idOf(two.rfq)}/drop-award`, { purchaseOrderId: idOf(two.po), reason: 'buy it on a new RFQ' }));
  refused(await A.post(`/inventory/purchase-order/${two.po._id}/amend`), /no longer open on RFQ-.*cannot be amended/);
  expect(await PurchaseOrder.countDocuments({ amendedFrom: two.po._id })).toBe(0);
  await expectConsistent('3.3 award dropped');
});

// =================================================================== 4. gate entry edit
test('4 gate entry edit: onto another PO of the same supplier allowed; another supplier refused (nothing changed)', async () => {
  const po = await sentPo({ items: [line('Fix GE Roll', 50, 10)] });
  const same = await sentPo({ items: [line('Fix GE Roll', 30, 10)] });
  const other = await sentPo({ supplier: idOf(sTwo), items: [line('Fix GE Roll', 50, 12)] });
  const ge = ok(await A.post('/inventory/gate-entries', { purchaseOrder: idOf(po), challanNumber: 'CH-1', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }));
  refused(await A.put(`/inventory/gate-entries/${ge._id}`, { purchaseOrder: idOf(other), items: [{ poItemId: idOf(other.items[0]._id), challanQty: 20 }] }), /is with another supplier/);
  refused(await A.put(`/inventory/gate-entries/${ge._id}`, { supplier: idOf(sTwo) }), /another supplier/);
  expect(idOf((await A.ok.get(`/inventory/gate-entries/${ge._id}`)).purchaseOrder)).toBe(idOf(po));
  const moved = ok(await A.put(`/inventory/gate-entries/${ge._id}`, { purchaseOrder: idOf(same), items: [{ poItemId: idOf(same.items[0]._id), challanQty: 20 }] }));
  expect(idOf(moved.purchaseOrder)).toBe(idOf(same));
});

// =================================================================== 5. lines not on the MR
test('5 MR-linked PO: a line not on the MR is refused on create / edit / revise; a line already on an older PO stays', async () => {
  const mr = await approvedMr([['Fix Varnish', 10]]);
  refused(await newPo({ materialRequisition: idOf(mr), items: [line('Fix Varnish', 10, 10), line('Fix Varnish (gloss)', 5, 10)] }), /"Fix Varnish \(gloss\)" is not on MR-.*advance purchase MR/);
  const po = ok(await newPo({ materialRequisition: idOf(mr), items: [line('Fix Varnish', 4, 10)] }));
  const body = (extra) => ({ items: [{ _id: idOf(po.items[0]._id), ...line('Fix Varnish', 4, 10, { mrItemIndex: 0 }) }, ...extra] });
  refused(await A.put(`/inventory/purchase-order/${po._id}`, body([line('Fix Thinner', 2, 5)])), /"Fix Thinner" is not on MR-/);
  // An older PO already holding such a line (made before the rule): it stays, the PO stays editable
  const extraLine = { _id: new mongoose.Types.ObjectId(), ...line('Fix Old extra', 3, 5), conversionFactor: 1, stockUom: 'Kg', amount: 15 };
  await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(po._id) }, { $push: { items: extraLine } });
  ok(await A.put(`/inventory/purchase-order/${po._id}`, body([{ _id: idOf(extraLine._id), ...line('Fix Old extra', 2, 5) }])));
  // ...but it cannot be turned into another item
  refused(await A.put(`/inventory/purchase-order/${po._id}`, body([{ _id: idOf(extraLine._id), ...line('Fix Other thing', 2, 5) }])), /"Fix Other thing" is not on MR-/);
  // A revision of a sent order: no new item either
  ok(await send(po));
  ok(await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'the mill changed the price list' }));
  refused(await A.put(`/inventory/purchase-order/${po._id}`, body([{ _id: idOf(extraLine._id), ...line('Fix Old extra', 2, 5) }, line('Fix New item', 1, 5)])), /"Fix New item" is not on MR-/);
  await expectConsistent('5 lines not on the MR');
});

// =================================================================== 6. QC right and receiver ≠ inspector
test('6 QC: grn_qc alone inspects; the receiver may not (unless his role holds grn_qcOwn); inspector = acting user; edits by stage', async () => {
  const store = await makeUser({ name: 'Store', permissions: ['grn_create', 'grn_read', 'grn_update', 'grn_qc', 'purchaseOrder_read'] });
  const S = api(store);
  const inspector = await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] });
  const Q = api(inspector);
  const legacy = await makeUser({ name: 'OldQc', permissions: ['grn_read', 'grn_update'] });
  const L = api(legacy);
  const po = await sentPo({ items: [line('Fix QC board', 100, 10)] });
  const grn = ok(await S.post('/inventory/grn', grnBody(po, 40)));

  // Draft: the inspector (no grn_create) cannot change the receipt or delete it
  refused(await L.put(`/inventory/grn/${grn._id}`, { challanNumber: 'BY-QC' }), /Only someone who records goods receipts/, 403);
  refused(await L.delete(`/inventory/grn/${grn._id}`), /permission/, 403);
  ok(await S.put(`/inventory/grn/${grn._id}`, { challanNumber: 'CH-OK' }));
  ok(await S.post(`/inventory/grn/${grn._id}/submit-qc`));

  // In QC: the receipt is fixed; attachments may be added; the QC result goes through Complete QC
  refused(await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 40, acceptedQty: 10, rejectedQty: 30 }] }), /is in quality check/);
  refused(await A.put(`/inventory/grn/${grn._id}`, { qualityCheckedBy: legacy.id }), /is in quality check/);
  ok(await A.put(`/inventory/grn/${grn._id}`, { attachments: [{ name: 'photo.jpg', path: 'uploads/grn/photo.jpg' }] }));

  // The receiver (holding grn_qc) is refused with 403 and nothing changes
  const qcBody = { items: [{ itemIndex: 0, acceptedQty: 40 }] };
  refused(await S.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody), /You received GRN-.*: only a role with 'QC own receipt' may record its quality check/, 403);
  expect((await GRN.findById(grn._id).lean()).grnStatus).toBe('pending_qc');
  // Naming another person as the inspector is refused; the inspector records it under their own name
  refused(await Q.post(`/inventory/grn/${grn._id}/complete-qc`, { ...qcBody, qualityCheckedBy: store.id }), /recorded under the person who does it/);
  const done = await Q.post(`/inventory/grn/${grn._id}/complete-qc`, { ...qcBody, attachments: [{ name: 'report.pdf', path: 'uploads/grn/report.pdf' }] });
  expect(done.status).toBe(200);
  const saved = await GRN.findById(grn._id).lean();
  expect({ status: saved.grnStatus, inspector: idOf(saved.qualityCheckedBy), files: saved.attachments.map((a) => a.name) }).toEqual({ status: 'qc_passed', inspector: inspector.id, files: ['report.pdf'] });
  // Reset by the inspector (grn_qc), then a role from before grn_qc (grn_update) also inspects
  ok(await Q.post(`/inventory/grn/${grn._id}/reset-qc`));
  ok(await L.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody));
  expect(idOf((await GRN.findById(grn._id).lean()).qualityCheckedBy)).toBe(legacy.id);
  ok(await A.post(`/inventory/grn/${grn._id}/post`));
  await expectConsistent('6.1 QC by the inspector');

  // One-person store: a role with the own right "QC own receipt" (grn_qcOwn) lets the receiver inspect
  const solo = await makeUser({ name: 'SoloStore', permissions: ['grn_create', 'grn_read', 'grn_update', 'grn_qc', 'grn_qcOwn', 'purchaseOrder_read'] });
  const SO = api(solo);
  const g2 = ok(await SO.post('/inventory/grn', grnBody(po, 10)));
  ok(await SO.post(`/inventory/grn/${g2._id}/submit-qc`));
  ok(await SO.post(`/inventory/grn/${g2._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] }));
  expect(idOf((await GRN.findById(g2._id).lean()).qualityCheckedBy)).toBe(solo.id);
  // Without any QC right: 403
  const N = api(await makeUser({ name: 'Viewer', permissions: ['grn_read'] }));
  refused(await N.post(`/inventory/grn/${g2._id}/reset-qc`), /permission/, 403);
  await expectConsistent('6.2 one-person store');
});

// =================================================================== 7. bin types
test('7 accepted goods never go into a quarantine / scrap / at-vendor / in-transit bin (create, edit, warehouse, posting)', async () => {
  const quarantine = await fx.location({ locationType: 'quarantine', fullName: 'Quarantine Q1' });
  const scrap = await fx.location({ locationType: 'scrap', fullName: 'Scrap yard' });
  const transit = await fx.location({ locationType: 'in_transit', fullName: 'On the road' });
  const po = await sentPo({ items: [line('Fix Bin board', 100, 10)] });
  refused(await A.post('/inventory/grn', { ...grnBody(po, 10), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: idOf(quarantine) }] }), /is a quarantine bin, not a store bin/);
  refused(await A.post('/inventory/grn', { ...grnBody(po, 10), items: [{ poItemIndex: 0, receivedQty: 10 }], receivingWarehouse: idOf(transit) }), /The receiving warehouse: .* is a in transit bin/);
  const grn = ok(await A.post('/inventory/grn', grnBody(po, 10)));
  refused(await A.put(`/inventory/grn/${grn._id}`, { items: [{ _id: idOf(grn.items[0]._id), poItemIndex: 0, receivedQty: 10, storageLocation: idOf(scrap) }] }), /is a scrap bin/);
  ok(await A.post(`/inventory/grn/${grn._id}/submit-qc`));
  // Older data: the bin was changed behind the GRN → QC is saved, posting is refused and nothing goes to stock
  await GRN.updateOne({ _id: grn._id }, { $set: { 'items.0.storageLocation': scrap._id } });
  const qc = ok(await B.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 8, rejectedQty: 2, rejectionReasonCode: 'physical_damage' }] }));
  expect(qc.posted).toBe(false);
  refused(await A.post(`/inventory/grn/${grn._id}/post`), /is a scrap bin.*before posting/);
  expect(await mongoose.model('InventoryStock').countDocuments({ itemName: 'Fix Bin board', quantity: { $gt: 0 } })).toBe(0);
  await GRN.updateOne({ _id: grn._id }, { $set: { 'items.0.storageLocation': bin._id } });
  ok(await A.post(`/inventory/grn/${grn._id}/post`));
  expect((await getPo(po)).items[0].receivedQty).toBe(8);
  await expectConsistent('7 bins');
});

// =================================================================== 8. RFQ PO: line not on the RFQ's MR
test('8 Send for PO refuses an RFQ line that is not on its MR (an RFQ line added outside the MR)', async () => {
  const mr = await approvedMr([['Fix Rfq board', 20]]);
  const { rfq, po } = await rfqPo(mr);
  ok(await A.delete(`/inventory/purchase-order/${po._id}`));
  // The RFQ line pointed at nothing on the MR (older data / a line added without a link)
  await VendorRFQ.collection.updateOne({ _id: new mongoose.Types.ObjectId(idOf(rfq)) }, { $set: { 'items.0.itemName': 'Fix Not on MR', 'items.0.mrItemIndex': null }, $unset: { 'items.0.mrItemId': '' } });
  refused(await A.post(`/inventory/rfq/${idOf(rfq)}/generate-po`), /"Fix Not on MR" is not on MR-.*advance purchase MR/);
  expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: { $ne: 2 } })).toBe(0);
});

// =================================================================== 9. cancel a posted GRN vs reservations
test('9 cancelling a posted GRN may not take stock reserved for another Job Card MR; the PO\'s own MR reservation does not stop it', async () => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const receiveAll = async (po, qty) => {
    const g = ok(await A.post('/inventory/grn', grnBody(po, qty)));
    ok(await A.post(`/inventory/grn/${g._id}/submit-qc`));
    ok(await B.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] }));
    expect((await GRN.findById(g._id).lean()).grnStatus).toBe('posted');
    return g;
  };
  const jobCardMr = async (itemName, quantity) => {
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    return A.ok.get(`/inventory/material-requisition/${mr._id}`);
  };
  const onHand = async (name) => (await mongoose.model('InventoryStock').find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + r.quantity, 0);

  // 40 received on a plain PO, then a Job Card MR reserves 30 of them: the GRN cannot be cancelled (it names the MR)
  const po = await sentPo({ items: [line('Fix Res board', 40, 10)] });
  const g = await receiveAll(po, 40);
  const other = await jobCardMr('Fix Res board', 30);
  refused(await A.post(`/inventory/grn/${g._id}/cancel`, { reason: 'wrong delivery entered' }), new RegExp(`GRN-.*reserved for ${other.requisitionNo}.*Nothing was taken back out of stock`));
  expect({ status: (await GRN.findById(g._id).lean()).grnStatus, onHand: await onHand('Fix Res board') }).toEqual({ status: 'posted', onHand: 40 });
  await expectConsistent('9.1 cancel refused');

  // The Job Card MR buys its own: received for it, reserved for it, and that receipt can still be cancelled
  const own = await jobCardMr('Fix Own board', 20);
  const ownPo = ok(await newPo({ materialRequisition: idOf(own), items: [line('Fix Own board', 20, 10, { mrItemIndex: 0 })] }));
  ok(await send(ownPo));
  const g2 = await receiveAll(ownPo, 20);
  ok(await A.post(`/inventory/grn/${g2._id}/cancel`, { reason: 'entered on the wrong PO' }));
  expect(await onHand('Fix Own board')).toBe(0);
  await expectConsistent('9.2 own reservation');
});
