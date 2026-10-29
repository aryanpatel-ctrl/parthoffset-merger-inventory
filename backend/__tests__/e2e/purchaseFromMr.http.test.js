/**
 * "Create PO" straight from an MR (Vendor RFQ list, no RFQ):
 *  - the PO line takes the item master's purchase-rate unit (locked) and rate, the MR quantity converted into it,
 *    and the MR counts the PO in its own unit (17.5 Ream ordered = 1,750 Sheets on order / received)
 *  - the last purchase rate is the newest PO's rate for the item, per the same unit
 *  - a re-order after a debit note can be ordered from one of the old RFQ's other quotes without a new RFQ; the old
 *    RFQ is not edited and the debit-note supplier's quote is never offered
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let A; let B; let bin; let seq = 0;

const makeSupplier = async (name) => {
  seq += 1;
  return Supplier.create({ supplierName: `${name} ${seq}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
};
const approvedMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production',
    requiredDate: day(10), items,
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};
const planOf = async (mrId) => (await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items[0];
const mrLine = async (mrId) => (await A.ok.get(`/inventory/material-requisition/${mrId}`)).items[0];
const submitAndSend = async (poId) => {
  await A.ok.post(`/inventory/purchase-order/${poId}/submit`);
  await A.ok.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
};
const receive = async (po, { quantity, batch, qc = {} }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity, ...qc }] });  // QC posts to stock in the same action
  return grn;
};

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  bin = await fx.location();
});

test('PO from an MR: unit locked to the master (Ream), rate from the master, MR counts it in Sheets; last purchase rate', async () => {
  const paper = await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], purchaseRate: '700', purchaseRateUom: 'Ream', hsnCode: '4810', status: 1 });
  // The master form saves the unit the purchase rate is for
  await A.ok.put(`/paper/${paper._id}`, { purchaseRateUom: 'Ream', purchaseRateType: 'Ream' });
  expect((await Paper.findById(paper._id).lean()).purchaseRateUom).toBe('Ream');
  const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: 'Art Card - 300 GSM - ITC', quantity: 1750, unit: 'Sheets' };
  const mr = await approvedMr([line]);

  const prefill = await A.ok.get(`/inventory/purchase-order/prefill/${mr._id}`);
  expect(prefill.lines).toHaveLength(1);
  expect(prefill.lines[0]).toMatchObject({ unit: 'Ream', unitLocked: true, conversionFactor: 100, quantity: 17.5, mrQty: 1750, mrUnit: 'Sheets', rate: 700, lastPurchase: null });

  const supplier = await makeSupplier('Paper house');
  const poLine = (quantity) => ({ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: line.itemName, quantity, unit: 'Ream', rate: 700, gstPercent: 12, mrItemIndex: 0 });
  // 18 Ream = 1,800 Sheets: more than the MR asks
  const over = await A.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [poLine(18)] });
  expect(over.status).toBe(400);
  expect(over.body.message).toMatch(/still needs only 1750 Sheets/);

  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [poLine(17.5)] });
  expect(po.items[0]).toMatchObject({ unit: 'Ream', quantity: 17.5, conversionFactor: 100 });
  // The MR counts the PO in its own unit
  expect(await mrLine(mr._id)).toMatchObject({ quantity: 1750, poQty: 1750 });
  expect(await planOf(mr._id)).toMatchObject({ onOrder: 1750, toRfq: 0 });
  await submitAndSend(po._id);

  // Received in Ream, stocked in Sheets, counted on the MR in Sheets: the advance purchase is complete
  await receive(po, { quantity: 17.5, batch: 'AC-R1' });
  expect(await planOf(mr._id)).toMatchObject({ receivedQty: 1750, toRfq: 0 });
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('fulfilled');
  await expectConsistent('PO in Ream for an MR in Sheets');

  // The next MR for the same paper shows the last purchase rate, per Ream
  const mr2 = await approvedMr([{ ...line, quantity: 1000 }]);
  const next = await A.ok.get(`/inventory/purchase-order/prefill/${mr2._id}`);
  expect(next.lines[0]).toMatchObject({ unit: 'Ream', quantity: 10, rate: 700 });
  expect(next.lines[0].lastPurchase).toMatchObject({ rate: 700, unit: 'Ream', poNumber: (await A.ok.get(`/inventory/purchase-order/${po._id}`)).poNumber, supplierName: supplier.supplierName });
});

test('re-order after a debit note: PO from the old RFQ\'s other quote, no new RFQ, old RFQ untouched', async () => {
  const sA = await makeSupplier('Board A');
  const sB = await makeSupplier('Board B');
  const mr = await approvedMr([{ itemType: 'other', itemName: 'White board 400', quantity: 100, unit: 'Kg' }]);
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(sA) }, { supplier: idOf(sB) }], items: [{ itemType: 'other', itemName: 'White board 400', quantity: 100, unit: 'Kg', mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const qA = (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(sA), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'White board 400', quotedQty: 100, unit: 'Kg', rate: 10 }] })).quote;
  const qB = (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(sB), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'White board 400', quotedQty: 100, unit: 'Kg', rate: 11 }] })).quote;
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) });
  const { purchaseOrder: poA } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  await submitAndSend(poA._id);
  const grn = await receive(poA, { quantity: 100, batch: 'WB4', qc: { acceptedQty: 90, rejectedQty: 10, rejectionReasonCode: 'physical_damage' } });
  const pr = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
  const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const urgentId = idOf(decided.urgentRequisition);
  await B.ok.post(`/inventory/material-requisition/${urgentId}/approve`, { comment: 'buy the 10 again' });
  await B.post(`/inventory/material-requisition/${urgentId}/send-for-rfq`); // approved lines are bought once sent for RFQ
  const rfqBefore = await A.ok.get(`/inventory/rfq/${rfq._id}`);

  // The debit-note supplier's own quote is never offered
  const refused = await A.post('/inventory/purchase-order/from-old-quote', { materialRequisition: urgentId, quoteId: idOf(qA) });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toMatch(/not offered for this re-order/);

  const po = await A.ok.post('/inventory/purchase-order/from-old-quote', { materialRequisition: urgentId, quoteId: idOf(qB) });
  expect(idOf(po.supplier)).toBe(idOf(sB));
  expect(po).toMatchObject({ poStatus: 'draft' });
  expect(po.items[0]).toMatchObject({ itemName: 'White board 400', quantity: 10, rate: 11 });
  expect(idOf(po.sourceQuote)).toBe(idOf(qB));
  expect(idOf(po.materialRequisition)).toBe(urgentId);
  expect(await planOf(urgentId)).toMatchObject({ onOrder: 10, toRfq: 0 });
  // The old RFQ is exactly as it was
  const rfqAfter = await A.ok.get(`/inventory/rfq/${rfq._id}`);
  expect(rfqAfter.awards.map((a) => [idOf(a.purchaseOrder), a.quantity])).toEqual(rfqBefore.awards.map((a) => [idOf(a.purchaseOrder), a.quantity]));
  expect(rfqAfter.rfqStatus).toBe(rfqBefore.rfqStatus);
  // Ordered once only: a second PO for the same re-order is refused (nothing left to buy)
  const twice = await A.post('/inventory/purchase-order/from-old-quote', { materialRequisition: urgentId, quoteId: idOf(qB) });
  expect(twice.status).toBe(400);
  await expectConsistent('re-order ordered from the old quote');
});
