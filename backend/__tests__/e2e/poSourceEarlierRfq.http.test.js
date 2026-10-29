/**
 * Owner requests 2026-10-28:
 *  - a PO bought on an earlier RFQ's quotation (re-order after a debit note) stores how it was made (source) and the
 *    PO list shows that RFQ's NUMBER (it showed "-"); it keeps the RFQ's payment terms and is locked to the quote
 *  - Create RFQ shows the earlier RFQ in full (GET /material-requisition/:id/earlier-rfq): why, who was asked, every
 *    quote line, what was decided, what happened after; debit-note money only for users who may read debit notes
 *  - a second debit note on such a PO still offers the earlier RFQ's other quotes (never a supplier already
 *    settled by debit note on it)
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { fromMrConfirmedOk } = require('../helpers/poFromMr');
const Supplier = require('../../modules/master/models/supplier.model');
const { sourceOf } = require('../../scripts/backfill-po-source');

const { PurchaseOrder } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let A; let B; let VIEWER; let bin; let seq = 0;

const makeSupplier = async (name) => {
  seq += 1;
  return Supplier.create({ supplierName: `${name} ${seq}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] });
};
const approvedMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production', requiredDate: day(10), items,
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return mr;
};
const submitAndSend = async (poId) => {
  await A.ok.post(`/inventory/purchase-order/${poId}/submit`);
  await A.ok.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
};
/** Received in full, some rejected at QC; the supplier settles by debit note: the re-order MR, approved */
const rejectAndDebitNote = async (po, { quantity, rejected, batch }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, rejectionReasonCode: 'physical_damage' }] });
  const pr = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
  const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const urgentId = idOf(decided.urgentRequisition);
  await B.ok.post(`/inventory/material-requisition/${urgentId}/approve`, { comment: 'buy it again' });
  await B.post(`/inventory/material-requisition/${urgentId}/send-for-rfq`);
  return { grn, pr, urgentId };
};

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  VIEWER = api(await makeUser({ name: 'RFQ maker', permissions: ['materialRequisition_read', 'vendorRFQ_read', 'vendorRFQ_create'] }));
  bin = await fx.location();
});

test('re-order from an earlier RFQ\'s quote: source stored, RFQ number in the list, RFQ terms, locked; full earlier-RFQ panel; second debit note', async () => {
  const sA = await makeSupplier('Board A');
  const sB = await makeSupplier('Board B');
  const sC = await makeSupplier('Board C');
  const mr = await approvedMr([{ itemType: 'other', itemName: 'White board 450', quantity: 100, unit: 'Kg' }]);
  const rfq = await A.ok.post('/inventory/rfq', {
    materialRequisition: mr._id, validUntil: day(5), paymentTerms: 'net_45', suppliers: [sA, sB, sC].map((s) => ({ supplier: idOf(s) })),
    items: [{ itemType: 'other', itemName: 'White board 450', quantity: 100, unit: 'Kg', mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const quote = async (s, rate) => (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, {
    supplier: idOf(s), validUntil: day(30), freightCharges: 50, remarks: `${s.supplierName} offer`,
    items: [{ rfqItemIndex: 0, itemName: 'White board 450', quotedQty: 100, unit: 'Kg', rate, gstPercent: 12, deliveryDays: 4 }],
  })).quote;
  const qA = await quote(sA, 10);
  const qB = await quote(sB, 11);
  const qC = await quote(sC, 12);
  await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) });
  const { purchaseOrder: poA } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
  expect((await PurchaseOrder.findById(poA._id).lean()).source).toMatchObject({ kind: 'rfq' });
  await submitAndSend(poA._id);
  const first = await rejectAndDebitNote(poA, { quantity: 100, rejected: 10, batch: 'WB45' });

  // PO from the other supplier's old quote: the earlier RFQ stored with it, not as its own RFQ
  const po = await A.ok.post('/inventory/purchase-order/from-old-quote', { materialRequisition: first.urgentId, quoteId: idOf(qB) });
  const raw = await PurchaseOrder.findById(po._id).lean();
  expect(raw.linkedRfq).toBeUndefined();
  expect(idOf(raw.sourceQuote)).toBe(idOf(qB));
  expect(raw.source).toMatchObject({ kind: 'old_quote', reason: 'debit_note' });
  expect(idOf(raw.source.rfq)).toBe(idOf(rfq));
  expect(raw.paymentTerms).toBe('net_45');

  // The PO list row has the RFQ number (it showed "-")
  const rows = listOf(await A.ok.get('/inventory/purchase-order?page=1&limit=50'));
  const row = rows.find((r) => idOf(r) === idOf(po));
  expect(row.source?.rfq?.rfqNumber || row.sourceQuote?.vendorRFQ?.rfqNumber).toBe(rfq.rfqNumber);
  // The PO page too
  const page = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  expect(page.source.rfq.rfqNumber).toBe(rfq.rfqNumber);
  expect(page.sourceQuote).toMatchObject({ quoteNumber: qB.quoteNumber });

  // Locked to the quotation like a PO of the RFQ: no other rate, no other terms
  K_refused(await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ ...page.items[0], rate: 9 }], __v: raw.__v }), /rate and GST come from the accepted quotation/);
  K_refused(await A.put(`/inventory/purchase-order/${po._id}`, { paymentTerms: 'advance', __v: raw.__v }), /payment terms .* come from the RFQ/);

  // The earlier RFQ in full, for the Create RFQ page
  const ctx = await A.ok.get(`/inventory/material-requisition/${first.urgentId}/earlier-rfq`);
  expect(ctx).toMatchObject({ applies: true, kind: 'debit_note' });
  expect(ctx.why.failedPo).toMatchObject({ poNumber: (await PurchaseOrder.findById(poA._id).lean()).poNumber });
  expect(ctx.why.purchaseReturn).toMatchObject({ returnNumber: first.pr.returnNumber });
  expect(ctx.why.purchaseReturn.lines[0]).toMatchObject({ itemName: 'White board 450', rejectedQty: 10 });
  expect(ctx.why.purchaseReturn.decision).toMatchObject({ type: 'debit_note' });
  expect(ctx.why.debitNote.debitNoteNumber).toMatch(/^DN-/);
  expect(ctx.why.debitNote.totalAmount).toBeGreaterThan(0); // a user who may read debit notes sees the money
  expect(ctx.rfq).toMatchObject({ rfqNumber: rfq.rfqNumber, paymentTerms: 'net_45', paymentTermsLabel: 'Net 45 days' });
  expect(ctx.suppliers.map((s) => s.responseStatus).sort()).toEqual(['quoted', 'quoted', 'quoted']);
  expect(ctx.quotes).toHaveLength(3);
  const shown = Object.fromEntries(ctx.quotes.map((q) => [q.quoteNumber, q]));
  expect(shown[qC.quoteNumber]).toMatchObject({ freightCharges: 50, remarks: expect.stringMatching(/offer/), paymentTermsLabel: 'Net 45 days', offered: true, leftOut: null });
  // (GST 0: an unregistered supplier charges none, whatever was typed)
  expect(shown[qC.quoteNumber].lines[0]).toMatchObject({ itemName: 'White board 450', quotedQty: 100, rate: 12, gstPercent: 0, deliveryDays: 4 });
  expect(shown[qA.quoteNumber]).toMatchObject({ offered: false, leftOut: expect.stringMatching(/rejected/) });
  expect(ctx.review).toMatchObject({ selectedBy: expect.any(String) });
  expect(ctx.after.map((p) => p.how).sort()).toEqual(['quote_reused', 'rfq']);
  expect(ctx.after.find((p) => p.how === 'rfq').grns[0]).toMatchObject({ received: 100, accepted: 90, rejected: 10 });

  // Without the debit-note right: the same panel, no money of the return / debit note
  const limited = await VIEWER.ok.get(`/inventory/material-requisition/${first.urgentId}/earlier-rfq`);
  expect(limited.why.debitNote.debitNoteNumber).toBe(ctx.why.debitNote.debitNoteNumber);
  expect(limited.why.debitNote.totalAmount).toBeUndefined();
  expect(limited.why.purchaseReturn.totalAmount).toBeUndefined();
  expect(limited.why.purchaseReturn.lines[0].amount).toBeUndefined();

  // A second debit note, on the PO bought from the earlier quote: the earlier RFQ is still found; neither A nor B
  // (both settled by debit note on it) is offered, C is
  await submitAndSend(po._id);
  const second = await rejectAndDebitNote(po, { quantity: 10, rejected: 4, batch: 'WB45B' });
  const sourcing = await A.ok.get(`/inventory/material-requisition/${second.urgentId}/shortfall-sourcing`);
  expect(sourcing).toMatchObject({ applies: true, rfq: { rfqNumber: rfq.rfqNumber } });
  expect(sourcing.options.map((o) => o.quoteNumber)).toEqual([qC.quoteNumber]);
  await expectConsistent('PO from an earlier quote, two debit notes');
});

test('a manual PO and a Create-PO draft store how they were made', async () => {
  const s = await makeSupplier('Gum Co');
  const manual = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(s), expectedDeliveryDate: day(10), modeOfTransport: 'road',
    items: [{ itemType: 'other', itemName: 'Loose gum', quantity: 5, unit: 'Nos', rate: 20, gstPercent: 0 }],
  });
  expect((await PurchaseOrder.findById(manual._id).lean()).source).toMatchObject({ kind: 'manual' });

  const mr = await approvedMr([{ itemType: 'other', itemName: `Gum tape ${seq}`, quantity: 40, unit: 'Nos' }]);
  // Create PO: the draft is shown first, Confirm sends the preview's fingerprint
  const draft = await fromMrConfirmedOk(A, { materialRequisition: idOf(mr) });
  // This item was never bought and has no rate contract: a supplier set up for the item type
  expect(['supplier_master', 'last_purchase']).toContain((await PurchaseOrder.findById(draft._id).lean()).source.kind);
});

test('backfill: how an older PO was made, from what it holds', () => {
  const ctx = { quoteRfqOf: () => 'RFQ1', mrOf: (id) => (id === 'MRI' ? { supplementaryReason: { category: 'order_increase' } } : null) };
  expect(sourceOf({ linkedRfq: 'R' }, ctx)).toEqual({ kind: 'rfq' });
  expect(sourceOf({ sourceQuote: 'Q', materialRequisition: 'MRD' }, ctx)).toEqual({ kind: 'old_quote', rfq: 'RFQ1', reason: 'debit_note' });
  expect(sourceOf({ sourceQuote: 'Q', materialRequisition: 'MRI' }, ctx)).toEqual({ kind: 'old_quote', rfq: 'RFQ1', reason: 'order_increase' });
  expect(sourceOf({ remarks: 'Draft from MR-2026-0001 (Create PO on the RFQ list). Supplier: rate contract RC-2026-0004.' }, ctx)).toEqual({ kind: 'rate_contract', ref: 'RC-2026-0004' });
  expect(sourceOf({ remarks: 'Draft from MR-2026-0001 (Create PO on the RFQ list). Supplier: last bought from them (PO-2026-0009).' }, ctx)).toEqual({ kind: 'last_purchase', ref: 'PO-2026-0009' });
  expect(sourceOf({ remarks: 'Draft from MR-2026-0001 (Create PO on the RFQ list). Supplier: set up for paper in the supplier master.' }, ctx)).toEqual({ kind: 'supplier_master' });
  expect(sourceOf({ remarks: 'Urgent' }, ctx)).toEqual({ kind: 'manual' });
});

function K_refused(res, re) {
  expect(res.status).toBe(400);
  expect([res.body?.message, ...(res.body?.errors || [])].filter(Boolean).join(' | ')).toMatch(re);
}
