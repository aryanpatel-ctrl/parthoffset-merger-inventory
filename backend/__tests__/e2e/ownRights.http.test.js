/**
 * Own rights (user decision 2026-10-25): acting on your own document is decided by role, not by global settings.
 *
 *   MR (approve / decide / reject)          materialRequisition_approve   + "Approve own MR"          (materialRequisition_approveOwn)
 *   Quotation Review (select, send for PO…) quotationReview_approve       + "Review own quotation"    (quotationReview_approveOwn)
 *   GRN quality check                       grn_qc                        + "QC own receipt"          (grn_qcOwn)
 *   Stock adjustment approval               stockAdjustment_approve       + "Approve own adjustment"  (stockAdjustment_approveOwn)
 *
 * For each: the base right without the own right → own document refused (403, the message names the right), nothing
 * changes; someone else's document → allowed; base + own right → own document allowed; Super Admin (holds every right)
 * → allowed. The old settings (mr_allow_self_approval, qr_allow_self_review, qc_allow_receiver,
 * adjustment_allow_self_approval) are switched on and change nothing. The approval-rules endpoint reports the own rights.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { MaterialRequisition, QuotationReview, GRN, StockAdjustment } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const MR = '/inventory/material-requisition';

const refusedOwn = (res, pattern) => {
  expect({ status: res.status, message: res.body?.message }).toEqual({ status: 403, message: expect.stringMatching(pattern) });
};
const allowed = (res) => {
  if (res.status >= 400) throw new Error(`expected success, got ${res.status}: ${res.body?.message}`);
  return res.body.data;
};

let SA; let s1; let s2; let bin;

beforeAll(async () => {
  SA = api(await makeUser({ name: 'Owner', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Own Mill One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Own Mill Two' });
  bin = await fx.location({ fullName: 'Own rights store' });
  await fx.setting('quotation_review_required', true, 'approval');
  // The old switches on: they no longer let anyone act on their own documents
  for (const key of ['mr_allow_self_approval', 'qr_allow_self_review', 'qc_allow_receiver', 'adjustment_allow_self_approval']) {
    await fx.setting(key, true, 'approval'); // eslint-disable-line no-await-in-loop
  }
});

// ------------------------------------------------------------------ MR
describe('MR: "Approve own MR"', () => {
  const MR_BASE = ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'];
  const submitted = async (who, name) => {
    const mr = await who.ok.post(MR, {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'own rights test' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity: 10, unit: 'Nos' }],
    });
    await who.ok.post(`${MR}/${mr._id}/submit`);
    return mr;
  };
  const statusOf = async (mr) => (await MaterialRequisition.findById(idOf(mr)).lean()).mrStatus;

  test('base right only: own MR refused (approve, decide, reject) with the right named; someone else\'s approved', async () => {
    const P = api(await makeUser({ name: 'Planner', permissions: MR_BASE }));
    const O = api(await makeUser({ name: 'Other', permissions: MR_BASE }));
    const own = await submitted(P, 'Own MR board');
    const line = (await P.ok.get(`${MR}/${own._id}`)).items[0];
    refusedOwn(await P.post(`${MR}/${own._id}/approve`, { comment: 'my own' }), /^You requested MR-\S+: only a role with 'Approve own MR' may approve it\. Ask another approver, or log in as one\.$/);
    refusedOwn(await P.post(`${MR}/${own._id}/review-lines`, { lines: [{ lineId: idOf(line._id), decision: 'approved' }] }), /only a role with 'Approve own MR' may decide its items/);
    refusedOwn(await P.post(`${MR}/${own._id}/reject`, { reason: 'withdrawing it' }), /only a role with 'Approve own MR' may reject it\. To withdraw your own MR, delete it/);
    expect(await statusOf(own)).toBe('pending_approval');
    expect((await P.ok.get('/inventory/settings/approval-rules')).ownRights.mr).toBe(false);
    // Someone else's MR: the base right is enough
    const theirs = await submitted(O, 'Their MR board');
    allowed(await P.post(`${MR}/${theirs._id}/approve`, { comment: 'checked' }));
    expect(await statusOf(theirs)).toBe('approved');
    await expectConsistent('MR base right');
  });

  test('base + own right: own MR approved; Super Admin approves his own', async () => {
    const P2 = api(await makeUser({ name: 'Head', permissions: [...MR_BASE, 'materialRequisition_approveOwn'] }));
    expect((await P2.ok.get('/inventory/settings/approval-rules')).ownRights.mr).toBe(true);
    const own = await submitted(P2, 'Head own board');
    allowed(await P2.post(`${MR}/${own._id}/approve`, { comment: 'one-person store' }));
    expect(await statusOf(own)).toBe('approved');
    const sa = await submitted(SA, 'Owner own board');
    allowed(await SA.post(`${MR}/${sa._id}/approve`, { comment: 'owner' }));
    expect(await statusOf(sa)).toBe('approved');
    // The own right alone (without materialRequisition_approve) decides nothing: the route asks for the base right
    const onlyOwn = api(await makeUser({ name: 'OnlyOwn', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approveOwn'] }));
    const mine = await submitted(onlyOwn, 'Only own board');
    expect((await onlyOwn.post(`${MR}/${mine._id}/approve`, { comment: 'mine' })).status).toBe(403);
    expect(await statusOf(mine)).toBe('pending_approval');
    await expectConsistent('MR own right');
  });
});

// ------------------------------------------------------------------ Quotation Review
describe('Quotation Review: "Review own quotation"', () => {
  const BUYER = ['vendorRFQ_create', 'vendorRFQ_read', 'vendorRFQ_update', 'purchaseOrder_read', 'purchaseOrder_update', 'quotationReview_read'];
  const REVIEW = ['quotationReview_read', 'quotationReview_approve'];
  let seq = 0;
  /** An MR approved and sent for RFQ (Super Admin), an RFQ with two quotes by `who`, sent for review by `who` */
  const csSentBy = async (who) => {
    seq += 1;
    const itemName = `Own CS item ${seq}`;
    const mr = await SA.ok.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity: 100, unit: 'Nos' }] });
    await SA.ok.post(`${MR}/${mr._id}/submit`);
    await SA.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved' });
    await SA.post(`${MR}/${mr._id}/send-for-rfq`);
    const rfq = await who.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [s1, s2].map((s) => ({ supplier: idOf(s) })), items: [{ itemType: 'other', itemName, quantity: 100, unit: 'Nos', mrItemIndex: 0 }] });
    await who.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const quotes = [];
    for (const [i, s] of [s1, s2].entries()) {
      // eslint-disable-next-line no-await-in-loop
      const { quote } = await who.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: 100, unit: 'Nos', rate: 10 + i, gstPercent: 0, deliveryDays: 3 }] });
      quotes.push(quote);
    }
    const sent = await who.post(`/inventory/rfq/${rfq._id}/send-for-review`, {});
    if (sent.status !== 201) throw new Error(`send-for-review → ${sent.status}: ${sent.body?.message}`);
    return { cs: sent.body.data, quotes };
  };
  const select = (who, cs, quote) => who.post(`/inventory/quotation-review/${cs._id}/select`, { quoteId: idOf(quote), selectionReason: 'cheapest' });
  const statusOf = async (cs) => (await QuotationReview.findById(idOf(cs)).lean()).status;

  test('base right only: own review refused (select, send back, cancel) with the right named; someone else\'s selected', async () => {
    const H = api(await makeUser({ name: 'HeadBuyer', permissions: [...BUYER, ...REVIEW] }));
    const { cs, quotes } = await csSentBy(H);
    refusedOwn(await select(H, cs, quotes[0]), /^You sent CS-\S+ for review: only a role with 'Review own quotation' may select the supplier on it\. Ask a reviewer, or log in as one\.$/);
    refusedOwn(await H.post(`/inventory/quotation-review/${cs._id}/send-back`, { remark: 'my own back' }), /only a role with 'Review own quotation' may send it back/);
    refusedOwn(await H.post(`/inventory/quotation-review/${cs._id}/cancel`, { reason: 'my own cancel' }), /only a role with 'Review own quotation' may cancel it/);
    const page = await H.ok.get(`/inventory/quotation-review/${cs._id}`);
    expect(page).toMatchObject({ canSelect: false, actions: { select: false, sendBack: false, cancel: false } });
    expect(page.reasonCannotSelect).toMatch(/only a role with 'Review own quotation' may select the supplier on it/);
    expect(await statusOf(cs)).toBe('pending_review');
    // A review someone else sent: the base right is enough
    const other = api(await makeUser({ name: 'Buyer', permissions: BUYER }));
    const theirs = await csSentBy(other);
    allowed(await select(H, theirs.cs, theirs.quotes[0]));
    expect(await statusOf(theirs.cs)).toBe('selected');
    await expectConsistent('QR base right');
  });

  test('base + own right: own review selected and sent for PO; Super Admin selects on his own', async () => {
    const H2 = api(await makeUser({ name: 'SoloBuyer', permissions: [...BUYER, ...REVIEW, 'quotationReview_approveOwn'] }));
    expect((await H2.ok.get('/inventory/settings/approval-rules')).ownRights.quotationReview).toBe(true);
    const { cs, quotes } = await csSentBy(H2);
    expect((await H2.ok.get(`/inventory/quotation-review/${cs._id}`)).actions).toMatchObject({ select: true, sendBack: true, cancel: true });
    allowed(await select(H2, cs, quotes[0]));
    allowed(await H2.post(`/inventory/quotation-review/${cs._id}/send-for-po`, {}));
    expect(await statusOf(cs)).toBe('sent_for_po');
    const sa = await csSentBy(SA);
    allowed(await select(SA, sa.cs, sa.quotes[1]));
    expect(await statusOf(sa.cs)).toBe('selected');
    await expectConsistent('QR own right');
  });
});

// ------------------------------------------------------------------ GRN quality check
describe('GRN QC: "QC own receipt"', () => {
  const STORE = ['grn_create', 'grn_read', 'grn_update', 'grn_qc', 'purchaseOrder_read'];
  const sentPo = async (itemName) => {
    const po = await SA.ok.post('/inventory/purchase-order', { supplier: idOf(s1), expectedDeliveryDate: day(7), items: [{ itemType: 'other', itemName, quantity: 50, unit: 'Kg', rate: 10, gstPercent: 18 }] });
    await SA.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    return po;
  };
  const inQc = async (who, po, qty = 10) => {
    const grn = await who.ok.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: `OWN${Date.now() % 100000}` }] });
    await who.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    return grn;
  };
  const qc = (who, grn, qty = 10) => who.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
  const statusOf = async (grn) => (await GRN.findById(idOf(grn)).lean()).grnStatus;

  test('base right only: own receipt refused with the right named; a receipt someone else made is inspected', async () => {
    const po = await sentPo('Own QC board');
    const S = api(await makeUser({ name: 'Store', permissions: STORE }));
    const own = await inQc(S, po);
    refusedOwn(await qc(S, own), /^You received GRN-\S+: only a role with 'QC own receipt' may record its quality check \(the receiver is not the inspector\)\. Ask a QC inspector, or log in as one\.$/);
    expect(await statusOf(own)).toBe('pending_qc');
    expect((await S.ok.get('/inventory/settings/approval-rules')).ownRights.qc).toBe(false);
    const other = api(await makeUser({ name: 'StoreTwo', permissions: STORE }));
    const theirs = await inQc(other, po);
    allowed(await qc(S, theirs));
    expect(await statusOf(theirs)).toBe('qc_passed');
    await expectConsistent('QC base right');
  });

  test('base + own right: own receipt inspected; Super Admin inspects his own', async () => {
    const po = await sentPo('Own QC sheet');
    const S2 = api(await makeUser({ name: 'SoloStore', permissions: [...STORE, 'grn_qcOwn'] }));
    expect((await S2.ok.get('/inventory/settings/approval-rules')).ownRights.qc).toBe(true);
    const own = await inQc(S2, po);
    allowed(await qc(S2, own));
    expect(await statusOf(own)).toBe('qc_passed');
    const sa = await inQc(SA, po);
    allowed(await qc(SA, sa));
    // (the Super Admin also holds grn_post: his QC result goes to stock at once)
    expect(['qc_passed', 'posted']).toContain(await statusOf(sa));
    await expectConsistent('QC own right');
  });
});

// ------------------------------------------------------------------ Stock adjustment
describe('Stock adjustment: "Approve own adjustment"', () => {
  const ADJ = ['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'inventoryStock_read'];
  let row; let n = 0;
  beforeAll(async () => {
    await fx.setting('adjustment_approval_threshold', 100, 'approval');
    ({ stock: row } = await withTransaction((session) => postStockMovement({
      itemType: 'other', itemName: 'Own adjust glue', itemCode: 'OWN-GLUE', location: bin._id, batchNumber: 'OG1', unit: 'Kg', qty: 500, rate: 10,
      transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'Opening stock', idempotencyKey: 'own-rights-opening', userId: fx.userId(), remarks: 'Opening stock',
    }, session)));
  });
  /** An adjustment above the approval limit (−20 Kg at 10 = 200), submitted: waiting for approval */
  const pending = async (who) => {
    n += 1;
    const adj = await who.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: `wet drums ${n}`, items: [{ itemType: 'other', itemName: 'Own adjust glue', inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'OG1', unit: 'Kg', adjustmentQty: -20 }] });
    expect((await who.ok.post(`/inventory/adjustments/${adj._id}/submit`)).adjustmentStatus).toBe('pending_approval');
    return adj;
  };
  const approve = (who, adj) => who.post(`/inventory/adjustments/${adj._id}/approve`);
  const statusOf = async (adj) => (await StockAdjustment.findById(idOf(adj)).lean()).adjustmentStatus;

  test('base right only: own adjustment refused with the right named; someone else\'s approved', async () => {
    const K = api(await makeUser({ name: 'Keeper', permissions: ADJ }));
    const own = await pending(K);
    refusedOwn(await approve(K, own), /^You created \S+: only a role with 'Approve own adjustment' may approve it\. Ask another approver, or log in as one\.$/);
    expect(await statusOf(own)).toBe('pending_approval');
    expect((await K.ok.get('/inventory/settings/approval-rules')).ownRights.adjustment).toBe(false);
    const other = api(await makeUser({ name: 'KeeperTwo', permissions: ADJ }));
    const theirs = await pending(other);
    allowed(await approve(K, theirs));
    expect(await statusOf(theirs)).toBe('approved');
  });

  test('base + own right: own adjustment approved; Super Admin approves his own', async () => {
    const K2 = api(await makeUser({ name: 'SoloKeeper', permissions: [...ADJ, 'stockAdjustment_approveOwn'] }));
    expect((await K2.ok.get('/inventory/settings/approval-rules')).ownRights.adjustment).toBe(true);
    const own = await pending(K2);
    allowed(await approve(K2, own));
    expect(await statusOf(own)).toBe('approved');
    const sa = await pending(SA);
    allowed(await approve(SA, sa));
    expect(await statusOf(sa)).toBe('approved');
  });
});

// ------------------------------------------------------------------ the pages' view of the rights
test('approval-rules: own rights per user (Super Admin all; revoked on the user removes one; extra on the user adds one)', async () => {
  const all = { mr: true, quotationReview: true, qc: true, adjustment: true };
  expect((await SA.ok.get('/inventory/settings/approval-rules')).ownRights).toEqual(all);
  const { User } = require('../../core/models');
  const u = await makeUser({ name: 'Mixed', permissions: ['materialRequisition_approveOwn', 'grn_qcOwn'] });
  await User.updateOne({ _id: u._id }, { $set: { revokedPermissions: ['grn_qcOwn'], extraPermissions: ['stockAdjustment_approveOwn'] } });
  expect((await api(u).ok.get('/inventory/settings/approval-rules')).ownRights).toEqual({ mr: true, quotationReview: false, qc: false, adjustment: true });
});
