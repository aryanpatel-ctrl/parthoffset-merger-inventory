/**
 * POINT-IN-TIME audit of the inbound documents (gate entry, GRN, QC, purchase return, supplier return page, debit note).
 *
 * Rule (SAP / ERPNext / Odoo): a document's own figures are frozen when its step happened. Changing a master
 * (supplier, bin), revising the PO, or later documents must not change them. Progress figures (replaced, settled)
 * are live. Each test does the step, changes things afterwards, and checks the earlier figures.
 *
 * Expectations labelled "fixed(snapshot): …" were real gaps (fixed 2026-10-24); the others are guards.
 * Masters are changed straight in the in-memory database (the same result as saving the master form).
 */
const request = require('supertest');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryLocation, GRN, GateEntry } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

let A; let B; let bin;
let seq = 0;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  B = api(await makeUser({ name: 'Manager', superAdmin: true }));
  bin = await fx.location();
});

/** A registered supplier of its own per test (each test renames / re-registers it) */
const newSupplier = async (tag) => Supplier.create({
  supplierName: `Snap ${tag} Mill`, gstRegistrationType: 'registered', gstNo: '24AAAAA0000A1Z5', state: 'Gujarat',
  email: `snap-${tag.toLowerCase()}@mill.test`, officeAddress: 'Old Road 1, Ahmedabad', status: 1, itemTypes: ['other'],
});

const poOf = (po) => A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const grnOf = (grn) => A.ok.get(`/inventory/grn/${idOf(grn)}`);
const prOf = (pr) => A.ok.get(`/inventory/purchase-return/${idOf(pr)}`);
const dnOf = (dn) => A.ok.get(`/inventory/debit-note/${idOf(dn)}`);
const tokenOf = async (pr) => String((await A.ok.get(`/inventory/purchase-return/${idOf(pr)}/supplier-link`)).url).split('/').filter(Boolean).pop();
const portal = async (token) => (await request(server).get(`/vendor-return/api/${token}`)).body.data;

const sendPo = async (po) => {
  await A.ok.post(`/inventory/purchase-order/${idOf(po)}/submit`);
  if ((await poOf(po)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${idOf(po)}/approve`);
  await A.ok.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
};

/** Approved advance MR → PO (rate, GST %, HSN, freight) sent to the supplier */
const sentPo = async (supplier, { quantity = 100, rate = 10, gstPercent = 18, freight = 0 } = {}) => {
  seq += 1;
  const itemName = `Snap board ${seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: freight,
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent, hsnCode: '4810', mrItemIndex: 0 }],
  });
  await sendPo(po);
  return { mr, po: await poOf(po), itemName };
};

/** One GRN: `qty` received into `bin`, `rejected` of it rejected at QC (with notes), posted */
const receive = async (po, qty, rejected = 0, { batch, extra = {} } = {}) => {
  const grn = await A.ok.post('/inventory/grn', {
    purchaseOrder: idOf(po), receiptDate: day(0), challanNumber: `CH-${seq}-${qty}-${rejected}-${Math.random().toString(36).slice(2, 6)}`,
    items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(extra.bin || bin), batchNumber: batch || `SB${seq}` }],
  });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, {
    qualityCheckNotes: 'Checked GSM and edges',
    items: [{ itemIndex: 0, acceptedQty: qty - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage', rejectionReason: 'torn edges' } : {}) }],
  });
  const posted = await grnOf(grn);
  expect(posted.grnStatus).toBe('posted');
  return { grn: posted, pr: posted.purchaseReturn ? await prOf(posted.purchaseReturn) : null };
};

/** Revise the sent PO: new line figures (rate / GST / quantity …), then send the revision */
const revisePo = async (po, lineChange = {}, header = {}) => {
  await A.ok.post(`/inventory/purchase-order/${idOf(po)}/revise`, { reason: 'mill changed its price list today' });
  const p = await poOf(po);
  const l = p.items[0];
  await A.ok.put(`/inventory/purchase-order/${idOf(po)}`, {
    ...header,
    items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent, hsnCode: l.hsnCode, ...(Number.isInteger(l.mrItemIndex) ? { mrItemIndex: l.mrItemIndex } : {}), ...lineChange }],
  });
  await sendPo(po);
  return poOf(po);
};

/** What a GRN shows of a line (mirrors GoodsReceiptNoteDoc.jsx columns) */
const grnLineView = (l) => ({
  orderedQty: l.orderedQty, previousReceivedQty: l.previousReceivedQty, pendingQty: l.pendingQty, receivedQty: l.receivedQty,
  acceptedQty: l.acceptedQty, rejectedQty: l.rejectedQty, rate: l.rate, amount: l.amount, hsnCode: l.hsnCode,
  conversionFactor: l.conversionFactor, batchNumber: l.batchNumber, qcStatus: l.qcStatus,
  rejectionReasonCode: l.rejectionReasonCode || null, rejectionReason: l.rejectionReason || null,
});
const grnView = (g) => ({
  lines: g.items.map(grnLineView), subtotal: g.subtotal, totalAmount: g.totalAmount, receiptDate: g.receiptDate,
  qualityCheckedBy: idOf(g.qualityCheckedBy), qualityCheckDate: g.qualityCheckDate, qualityCheckNotes: g.qualityCheckNotes,
  postedBy: idOf(g.postedBy), postedAt: g.postedAt, stockValue: g.stockValue || null,
});
/** The Location column of GoodsReceiptNoteDoc.jsx (the name stored at receipt wins; older GRNs: the bin as it is now) */
const locationShown = (l) => l.locationName || (l.storageLocation && typeof l.storageLocation === 'object' ? l.storageLocation.fullName || l.storageLocation.locationCode : null) || '—';
const prLineView = (l) => ({ rejectedQty: l.rejectedQty, returnQty: l.returnQty, rate: l.rate, gstPercent: l.gstPercent, hsnCode: l.hsnCode, amount: l.amount, cgstAmount: l.cgstAmount, sgstAmount: l.sgstAmount, igstAmount: l.igstAmount, rejectionReasonCode: l.rejectionReasonCode, unit: l.unit });
const prMoney = (p) => ({ subtotal: p.subtotal, cgstAmount: p.cgstAmount, sgstAmount: p.sgstAmount, igstAmount: p.igstAmount, totalAmount: p.totalAmount, isInterState: !!p.isInterState });
const dnView = (d) => ({
  items: d.items.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, rate: l.rate, hsnCode: l.hsnCode, gstPercent: l.gstPercent, amount: l.amount, cgstAmount: l.cgstAmount, sgstAmount: l.sgstAmount, igstAmount: l.igstAmount })),
  subtotal: d.subtotal, cgstAmount: d.cgstAmount, sgstAmount: d.sgstAmount, igstAmount: d.igstAmount, totalAmount: d.totalAmount,
  isInterState: !!d.isInterState, debitNoteDate: d.debitNoteDate, vendorAcknowledgedAt: d.vendorAcknowledgedAt,
});

// =================================================================== GRN: PO revision after receipt

test('guard: a PO revision after receipt (quantity, rate, GST, freight) leaves the GRN\'s ordered / received so far / pending / rate / amount / HSN / stock value as at receipt', async () => {
  const supplier = await newSupplier('Rev');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10, gstPercent: 18, freight: 100 });
  const { grn } = await receive(po, 40);
  const before = grnView(grn);
  expect(before.lines[0]).toMatchObject({ orderedQty: 100, previousReceivedQty: 0, pendingQty: 60, receivedQty: 40, acceptedQty: 40, rate: 10, amount: 400, hsnCode: '4810' });
  expect(before.stockValue).toMatchObject({ total: expect.any(Number) });

  await revisePo(po, { quantity: 90, rate: 12, gstPercent: 12 }, { freightCharges: 500 });
  const revised = await poOf(po);
  expect(revised.items[0]).toMatchObject({ quantity: 90, rate: 12, gstPercent: 12 });
  const { grn: second } = await receive(po, 30);
  await expectConsistent('GRN after a PO revision');

  expect(grnView(await grnOf(grn))).toEqual(before);
  // The second GRN shows the PO as its receiver saw it (revised order, 40 received before)
  expect(grnLineView(second.items[0])).toMatchObject({ orderedQty: 90, previousReceivedQty: 40, pendingQty: 20, rate: 12 });
});

// =================================================================== GRN: bin renamed after posting

test('GRN Location column after the bin is renamed', async () => {
  const supplier = await newSupplier('Bin');
  const myBin = await fx.location({ warehouse: 'Main Store', zone: 'A', rack: 'R1', fullName: 'Main Store - A - R1' });
  const { po } = await sentPo(supplier);
  const { grn } = await receive(po, 20, 0, { extra: { bin: myBin } });
  expect(locationShown(grn.items[0])).toBe('Main Store - A - R1');
  // The store renames / re-uses the rack
  await InventoryLocation.updateOne({ _id: myBin._id }, { $set: { rack: 'R9', fullName: 'Main Store - A - R9 (moved)' } });
  const after = await grnOf(grn);
  expect({ note: 'fixed(snapshot): GRN shows the bin name from the bin master now, not the one the goods were put in (items.locationName is never stored)', shown: locationShown(after.items[0]), stored: after.items[0].locationName || null })
    .toEqual({ note: expect.any(String), shown: 'Main Store - A - R1', stored: 'Main Store - A - R1' });
});

// =================================================================== supplier master changed after the documents

describe('supplier master changed after receipt, return and debit note', () => {
  const s = {};
  beforeAll(async () => {
    s.supplier = await newSupplier('Master');
    const { po, itemName } = await sentPo(s.supplier, { quantity: 100, rate: 10, gstPercent: 18 });
    s.po = po; s.itemName = itemName;
    s.gate = await A.ok.post('/inventory/gate-entries', { purchaseOrder: idOf(po), vehicleNumber: 'GJ01AB1234', challanNumber: 'GE-CH-1', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 50 }] });
    const { grn, pr } = await receive(po, 50, 10);
    s.grn = grn; s.pr = pr;
    await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
    s.token = await tokenOf(pr);
    s.portalBefore = await portal(s.token);
    await request(server).post(`/vendor-return/api/${s.token}/decision`).send({ type: 'debit_note', acceptAmount: true, contactName: 'Mill rep' }).expect(200);
    s.prAfterDecision = await prOf(pr);
    s.dn = await dnOf(s.prAfterDecision.debitNote);
    s.dnBefore = dnView(s.dn);
    s.grnBefore = grnView(await grnOf(grn));
    s.gateBefore = await A.ok.get(`/inventory/gate-entries/${s.gate._id}`);
    // The supplier renames itself, gets a new GSTIN (moved to Maharashtra) and a new email / address
    await Supplier.updateOne({ _id: s.supplier._id }, { $set: { supplierName: 'Renamed Paper Pvt Ltd', gstNo: '27ZZZZZ9999Z1Z5', state: 'Maharashtra', email: 'new@renamed.test', officeAddress: 'New Road 9, Mumbai' } });
  });

  test('guard: debit note amounts / GST split / lines unchanged by the supplier\'s new state and GSTIN', async () => {
    expect(dnView(await dnOf(s.dn))).toEqual(s.dnBefore);
    expect(s.dnBefore.subtotal).toBe(100);
  });

  test('debit note header: supplier name and GSTIN as on the day it was raised', async () => {
    const dn = await dnOf(s.dn);
    expect({ note: 'fixed(snapshot): debit note shows the supplier name / GSTIN / email from the supplier master now (no copy stored on the debit note)', name: dn.supplier?.supplierName, gstNo: dn.supplier?.gstNo, email: dn.supplier?.email })
      .toEqual({ note: expect.any(String), name: 'Snap Master Mill', gstNo: '24AAAAA0000A1Z5', email: 'snap-master@mill.test' });
  });

  test('purchase return page: supplier as on the return', async () => {
    const pr = await prOf(s.pr);
    expect({ note: 'fixed(snapshot): purchase return shows the supplier name / GSTIN from the supplier master now', name: pr.supplier?.supplierName, gstNo: pr.supplier?.gstNo })
      .toEqual({ note: expect.any(String), name: 'Snap Master Mill', gstNo: '24AAAAA0000A1Z5' });
    // its own figures are frozen
    expect(pr.items.map(prLineView)).toEqual(s.prAfterDecision.items.map(prLineView));
    expect(prMoney(pr)).toEqual(prMoney(s.prAfterDecision));
  });

  test('supplier return page (portal): addressed to the supplier as on the return', async () => {
    const page = await portal(s.token);
    expect(page.pr.items).toEqual(s.portalBefore.pr.items);
    expect(page.pr.totalAmount).toBe(s.portalBefore.pr.totalAmount);
    expect({ note: 'fixed(snapshot): supplier return page addresses the supplier by its name in the master now', name: page.supplier.name })
      .toEqual({ note: expect.any(String), name: 'Snap Master Mill' });
  });

  test('GRN / QC: figures frozen; supplier name as at receipt', async () => {
    const grn = await grnOf(s.grn);
    expect(grnView(grn)).toEqual(s.grnBefore);
    expect({ note: 'fixed(snapshot): GRN / Quality Check header shows the supplier name from the master now', name: grn.supplier?.supplierName })
      .toEqual({ note: expect.any(String), name: 'Snap Master Mill' });
  });

  test('gate entry: challan lines frozen; supplier name as at the gate', async () => {
    const ge = await A.ok.get(`/inventory/gate-entries/${s.gate._id}`);
    expect(ge.items.map((l) => ({ itemName: l.itemName, unit: l.unit, challanQty: l.challanQty }))).toEqual(s.gateBefore.items.map((l) => ({ itemName: l.itemName, unit: l.unit, challanQty: l.challanQty })));
    // GateEntry.jsx:23 shows row.supplier?.supplierName before row.supplierName
    expect({ note: 'fixed(snapshot): gate entry shows the supplier name from the master now (supplierName is only stored when typed)', shown: ge.supplier?.supplierName || ge.supplierName })
      .toEqual({ note: expect.any(String), shown: 'Snap Master Mill' });
  });
});

// =================================================================== debit note after a PO revision

test('debit note raised after a PO revision is priced at the receipt / return rate and GST the supplier accepted', async () => {
  const supplier = await newSupplier('DnRate');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10, gstPercent: 18 });
  const { grn, pr } = await receive(po, 100, 30);
  expect(prMoney(pr)).toMatchObject({ subtotal: 300 });
  expect(pr.items.map(prLineView)[0]).toMatchObject({ rate: 10, gstPercent: 18, returnQty: 30, amount: 300 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const token = await tokenOf(pr);

  // The mill raises the price for the rest of the order; the PO is revised and sent again
  const revised = await revisePo(po, { rate: 12, gstPercent: 12 });
  expect(revised.items[0]).toMatchObject({ rate: 12, gstPercent: 12 });
  const shown = await portal(token);
  // guard: the return the supplier sees is still at the receipt rate
  expect(shown.pr).toMatchObject({ subtotal: 300, totalAmount: pr.totalAmount });
  expect(shown.pr.items[0]).toMatchObject({ rate: 10, gstPercent: 18, amount: 300 });
  expect(grnLineView((await grnOf(grn)).items[0])).toMatchObject({ rate: 10, amount: 700, rejectedQty: 30 });

  // The buyer's decision dialog shows what the debit note will be raised at: the receipt figures too
  const full = await A.ok.get(`/inventory/purchase-return/${pr._id}/full`);
  expect(full.debitNotePreview).toMatchObject({ quantity: 30, subtotal: 300, totalAmount: shown.pr.totalAmount });
  // The supplier ticks "I accept the debit note amount" for the amount on its page
  await request(server).post(`/vendor-return/api/${token}/decision`).send({ type: 'debit_note', acceptAmount: true }).expect(200);
  const after = await prOf(pr);
  const dn = await dnOf(after.debitNote);
  expect(dn.totalAmount).toBe(full.debitNotePreview.totalAmount);
  await expectConsistent('debit note after a PO revision');
  expect({
    note: 'fixed(snapshot): debit note is priced from the PO line as it is now (revised rate / GST), not the rate the goods were received at and the amount the supplier accepted',
    rate: dn.items[0].rate, gstPercent: dn.items[0].gstPercent, subtotal: dn.subtotal, totalAmount: dn.totalAmount,
  }).toEqual({ note: expect.any(String), rate: 10, gstPercent: 18, subtotal: 300, totalAmount: shown.pr.totalAmount });
  // guard: the return keeps its own amounts
  expect(prMoney(after)).toEqual(prMoney(pr));
});

// =================================================================== material review after a PO revision

test('material review after a PO revision keeps the return\'s rate / GST (only the quantity left to return changes)', async () => {
  const supplier = await newSupplier('Review');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10, gstPercent: 18 });
  const { pr } = await receive(po, 100, 30);
  await revisePo(po, { rate: 12, gstPercent: 12 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Five sheets are beyond repair', lines: [{ lineId: idOf(pr.items[0]._id), scrap: 5 }] });
  const after = await prOf(pr);
  await expectConsistent('review after a PO revision');
  expect(after.items[0].returnQty).toBe(25);
  expect({
    note: 'fixed(snapshot): a material review re-prices the return from the PO line as it is now (repriceReturn), so a revised PO rate / GST replaces the rate the goods were received at',
    rate: after.items[0].rate, gstPercent: after.items[0].gstPercent, amount: after.items[0].amount, subtotal: after.subtotal,
  }).toEqual({ note: expect.any(String), rate: 10, gstPercent: 18, amount: 250, subtotal: 250 });
});

test('guard: a return made before the receipt rate was stored (no taxableRate) keeps its own rate / GST through a review and its debit note', async () => {
  const supplier = await newSupplier('OldRet');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10, gstPercent: 18 });
  const { pr } = await receive(po, 100, 30);
  // As saved before 2026-10-24: no unrounded rate on the line
  await fx.models.PurchaseReturn.updateOne({ _id: pr._id }, { $unset: { 'items.0.taxableRate': '' } });
  await revisePo(po, { rate: 12, gstPercent: 12 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Two sheets beyond repair', lines: [{ lineId: idOf(pr.items[0]._id), scrap: 2 }] });
  const reviewed = await prOf(pr);
  expect(reviewed.items[0]).toMatchObject({ returnQty: 28, rate: 10, gstPercent: 18, amount: 280 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await dnOf((await prOf(pr)).debitNote);
  expect({ rate: dn.items[0].rate, gstPercent: dn.items[0].gstPercent, subtotal: dn.subtotal, totalAmount: dn.totalAmount }).toEqual({ rate: 10, gstPercent: 18, subtotal: 280, totalAmount: reviewed.totalAmount });
  await expectConsistent('old return after a PO revision');
});

// =================================================================== debit note after later events

test('guard: a debit note keeps its figures after a later PO revision, the supplier moving state, and a part settlement (settled / pending are live)', async () => {
  const supplier = await newSupplier('DnLater');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10, gstPercent: 18 });
  const { grn, pr } = await receive(po, 50, 10);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-SNAP-1' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note', recoveredCharges: { freight: 20 } });
  const prDecided = await prOf(pr);
  const dn0 = await dnOf(prDecided.debitNote);
  const before = dnView(dn0);
  expect(before.subtotal).toBe(120); // 10 × 10 + 20 freight recovered
  const grnBefore = grnView(await grnOf(grn));
  const prBefore = { lines: prDecided.items.map(prLineView), money: prMoney(prDecided), dispatchChallanNo: prDecided.dispatchChallanNo, dispatchDate: prDecided.dispatchDate, decision: { type: prDecided.decision.type, at: prDecided.decision.at, by: idOf(prDecided.decision.by) } };

  // Later: the PO's open 50 Kg is revised (rate 15, GST 5), the supplier moves to another state, half the debit note is settled
  await revisePo(po, { quantity: 90, rate: 15, gstPercent: 5 }); // the re-order MR now buys the 10 debited
  await Supplier.updateOne({ _id: supplier._id }, { $set: { state: 'Maharashtra', gstNo: '27ZZZZZ9999Z1Z5' } });
  const half = r2(dn0.totalAmount / 2);
  const settled = await A.ok.post(`/inventory/debit-note/${dn0._id}/settle`, { settledAmount: half, settledAgainst: 'Bill 77' });
  await receive(po, 20);
  await expectConsistent('debit note after later events');

  const dn = await dnOf(dn0);
  expect(dnView(dn)).toEqual(before);
  // progress: live from the settlement posted
  expect({ settledAmount: dn.settledAmount, pendingAmount: dn.pendingAmount, status: dn.debitNoteStatus }).toEqual({ settledAmount: half, pendingAmount: r2(dn0.totalAmount - half), status: 'partially_settled' });
  expect(settled.settledAmount).toBe(half);
  // the GRN and the return are untouched by all of it
  expect(grnView(await grnOf(grn))).toEqual(grnBefore);
  const prNow = await prOf(pr);
  expect({ lines: prNow.items.map(prLineView), money: prMoney(prNow), dispatchChallanNo: prNow.dispatchChallanNo, dispatchDate: prNow.dispatchDate, decision: { type: prNow.decision.type, at: prNow.decision.at, by: idOf(prNow.decision.by) } }).toEqual(prBefore);
});

// =================================================================== QC result after a material review

test('guard: QC result (accepted / rejected / reason / inspector / date / notes) stays as inspected after a review keeps part of the rejected goods', async () => {
  const supplier = await newSupplier('Qc');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10 });
  const { grn, pr } = await receive(po, 60, 20);
  const before = grnView(grn);
  expect(before.lines[0]).toMatchObject({ acceptedQty: 40, rejectedQty: 20, rejectionReasonCode: 'physical_damage', rejectionReason: 'torn edges' });
  expect(before.qualityCheckNotes).toBe('Checked GSM and edges');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Usable for inner cartons', lines: [{ lineId: idOf(pr.items[0]._id), keep: 5 }] });
  await expectConsistent('QC after a review');
  const after = await grnOf(grn);
  expect(grnView(after)).toEqual(before);
  // The kept goods show on the return (progress), not by rewriting the QC result
  expect((await prOf(pr)).items[0]).toMatchObject({ rejectedQty: 20, keptQty: 5, returnQty: 15 });
  // and in the DB the GRN line itself is untouched
  const raw = await GRN.findById(grn._id).lean();
  expect({ accepted: raw.items[0].acceptedQty, rejected: raw.items[0].rejectedQty }).toEqual({ accepted: 40, rejected: 20 });
});

// =================================================================== gate entry after a PO revision

test('guard: a gate entry keeps its challan lines after the PO is revised', async () => {
  const supplier = await newSupplier('Gate');
  const { po } = await sentPo(supplier, { quantity: 100, rate: 10 });
  const ge = await A.ok.post('/inventory/gate-entries', { purchaseOrder: idOf(po), vehicleNumber: 'GJ05XY9999', challanNumber: 'GATE-SNAP', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 70 }] });
  await revisePo(po, { quantity: 80, rate: 11 });
  const after = await A.ok.get(`/inventory/gate-entries/${ge._id}`);
  expect(after.items.map((l) => ({ itemName: l.itemName, unit: l.unit, challanQty: l.challanQty }))).toEqual(ge.items.map((l) => ({ itemName: l.itemName, unit: l.unit, challanQty: l.challanQty })));
  expect({ vehicleNumber: after.vehicleNumber, challanNumber: after.challanNumber, gateInAt: after.gateInAt }).toEqual({ vehicleNumber: ge.vehicleNumber, challanNumber: ge.challanNumber, gateInAt: ge.gateInAt });
  expect(await GateEntry.countDocuments({ _id: ge._id })).toBe(1);
});

