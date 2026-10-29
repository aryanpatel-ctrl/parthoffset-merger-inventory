/**
 * QUOTATION REVIEW (comparative statement, CS; user decisions 2026-10-25), over HTTP with the setting
 * quotation_review_required ON (a settings row is made for every test; the other API tests run without one = off).
 *
 *   buyer (limited role): RFQ Draft → Sent → Responses (records quotes), Compare is view-only → Send for Quotation Review
 *   reviewer (limited role, quotationReview_approve): selects the supplier on the CS (single / split / undo), Send for PO
 *   buyer: completes and sends the draft PO; the PO names the CS
 *
 * Covered: the happy path with limited roles (single and split), who may do what (403 / 400), self-review, the RFQ's
 * own award endpoints refused while the review is required, the RFQ locked while in review (each locked action names
 * the CS), send back → change → send again (version 2, new frozen comparison, version 1 kept), undo, double clicks
 * (one wins), the frozen comparison after a quote edit and a supplier rename, a cancelled PO's release / re-award
 * through the CS, cancel, counts and list filters. expectConsistent (stock = ledger, MR poQty = live POs) after steps.
 */
const request = require('supertest');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { Role } = require('../../core/models');

const { VendorRFQ, PurchaseOrder, QuotationReview } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const LOCKED = /RFQ-\d{4}-\d{4} is in Quotation Review CS-\d{4}-\d{4}; the reviewer can send it back/;
const DIRECT = /On RFQ-\d{4}-\d{4} the supplier is selected in Quotation Review: send it for review/;

const BUYER_PERMS = ['vendorRFQ_create', 'vendorRFQ_read', 'vendorRFQ_update', 'vendorRFQ_cancel', 'purchaseOrder_read', 'purchaseOrder_update',
  'purchaseOrder_send', 'purchaseOrder_cancel', 'purchaseOrder_delete', 'quotationReview_read'];
const REVIEWER_PERMS = ['quotationReview_read', 'quotationReview_approve'];

let R; let B; let BUYER; let REV; let REV2; let SUPER; let s1; let s2; let s3; let seq = 0;

/** A fresh database: people, three suppliers, the review switched on */
const fresh = async () => {
  await db.clear();
  R = api(await makeUser({ name: 'Requester', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  BUYER = api(await makeUser({ name: 'Buyer', permissions: BUYER_PERMS }));
  REV = api(await makeUser({ name: 'Reviewer', permissions: REVIEWER_PERMS }));
  REV2 = api(await makeUser({ name: 'Reviewer Two', permissions: REVIEWER_PERMS }));
  SUPER = api(await makeUser({ name: 'Owner', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Review Mill One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Review Mill Two' });
  s3 = await Supplier.create({ ...base, supplierName: 'Review Mill Three' });
  await fx.setting('quotation_review_required', true, 'approval');
};
beforeEach(fresh);

/**
 * An approved MR sent for RFQ, an RFQ (BUYER) to s1, s2, s3 with the given lines, sent; quotes recorded by BUYER:
 * quotes = [{ supplier, rates: [per line], qty?: [per line] }]
 */
const rfqWithQuotes = async ({ lines = [{ qty: 100 }], quotes = [{ s: () => s1, rates: [10] }, { s: () => s2, rates: [12] }] } = {}) => {
  seq += 1;
  const items = lines.map((l, i) => ({ itemType: 'other', itemName: `CS item ${seq}-${i}`, quantity: l.qty, unit: 'Nos' }));
  const mr = await R.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items });
  await R.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const rfq = await BUYER.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [s1, s2, s3].map((s) => ({ supplier: idOf(s) })), items: items.map((it, i) => ({ ...it, mrItemIndex: i })) });
  await BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const recorded = [];
  for (const q of quotes) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const { quote } = await BUYER.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(q.s()), validUntil: day(30), items: items.map((it, i) => ({ rfqItemIndex: i, itemName: it.itemName, quotedQty: q.qty?.[i] ?? it.quantity, unit: 'Nos', rate: q.rates[i], gstPercent: 0, deliveryDays: 3 + i })) });
    recorded.push(quote);
  }
  return { mr, rfq, items, quotes: recorded };
};

const sendForReview = async (rfqId, who = BUYER, body = {}) => {
  const res = await who.post(`/inventory/rfq/${rfqId}/send-for-review`, body);
  if (res.status !== 201) throw new Error(`send-for-review → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
const getCs = (id, who = REV) => who.ok.get(`/inventory/quotation-review/${id}`);
const csPost = (who, id, action, body = {}) => who.post(`/inventory/quotation-review/${id}/${action}`, body);
const csOk = async (who, id, action, body = {}) => {
  const res = await csPost(who, id, action, body);
  if (res.status >= 400) throw new Error(`CS ${action} → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
const rfqOf = (id) => SUPER.ok.get(`/inventory/rfq/${id}`);
const sendPo = async (poId) => {
  await BUYER.ok.post(`/inventory/purchase-order/${poId}/submit`);
  await BUYER.ok.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
};

// ------------------------------------------------------------------ the happy path

test('happy path (limited roles): buyer sends for review, reviewer selects and sends for PO, buyer sends the PO; the PO names the CS; timelines', async () => {
  const { rfq, quotes: [q1, q2], mr } = await rfqWithQuotes();
  await expectConsistent('quoted');

  const cs = await sendForReview(rfq._id, BUYER, { remarks: 'Mill One is cheaper, Two faster' });
  expect(cs).toMatchObject({ status: 'pending_review', version: 1, rfqNumber: rfq.rfqNumber });
  expect(cs.csNumber).toMatch(/^CS-\d{4}-\d{4}$/);
  // The frozen comparison: per line every quote, lowest flagged; per supplier totals
  expect(cs.snapshot.version).toBe(1);
  expect(cs.snapshot.lines).toHaveLength(1);
  const cells = cs.snapshot.lines[0].quotes;
  expect(cells.map((c) => [c.supplierName, c.rate, c.quotedQty, c.amount, c.lowest, c.available, c.expired])).toEqual([
    ['Review Mill One', 10, 100, 1000, true, true, false], ['Review Mill Two', 12, 100, 1200, false, true, false],
  ]);
  expect(cs.snapshot.suppliers.map((x) => [x.supplierName, x.grandTotal, x.lowest, x.complete, x.deliveryDays])).toEqual([
    ['Review Mill One', 1000, true, true, 3], ['Review Mill Two', 1200, false, true, 3],
  ]);
  expect(cs.history.map((h) => [h.type, h.version, h.comment])).toEqual([['sent_for_review', 1, 'Mill One is cheaper, Two faster']]);
  await expectConsistent('sent for review');

  // The RFQ page shows where it is: its CS and that the review decides
  const onRfq = await rfqOf(rfq._id);
  expect(onRfq.quotationReview).toMatchObject({ csNumber: cs.csNumber, status: 'pending_review' });
  expect(onRfq.reviewRequired).toBe(true);
  const listRow = (await BUYER.ok.get('/inventory/rfq', { search: rfq.rfqNumber })).data.find((r) => idOf(r._id) === idOf(rfq._id));
  expect(listRow.quotationReview).toMatchObject({ csNumber: cs.csNumber, status: 'pending_review' });
  expect((await SUPER.ok.get('/inventory/settings/approval-rules'))).toMatchObject({ quotationReviewRequired: true, ownRights: { quotationReview: true } });
  expect((await REV.ok.get('/inventory/settings/approval-rules')).ownRights).toMatchObject({ quotationReview: false });

  // The buyer cannot decide: no reviewer permission (403); the reviewer's page says it may select
  const byBuyer = await getCs(cs._id, BUYER);
  expect(byBuyer).toMatchObject({ canSelect: false });
  expect(byBuyer.reasonCannotSelect).toMatch(/permission/);
  expect((await csPost(BUYER, cs._id, 'select', { quoteId: idOf(q1) })).status).toBe(403);
  expect((await csPost(BUYER, cs._id, 'send-for-po')).status).toBe(403);
  const byRev = await getCs(cs._id);
  expect(byRev).toMatchObject({ canSelect: true, reasonCannotSelect: null, actions: { select: true, sendBack: true, sendForPo: false } });
  expect(byRev.rfq._id).toBe(idOf(rfq._id));
  expect(byRev.quotes.map((q) => q.quoteNumber).sort()).toEqual([q1.quoteNumber, q2.quoteNumber].sort());

  // Reviewer selects Mill One
  const selected = await csOk(REV, cs._id, 'select', { quoteId: idOf(q1), selectionReason: 'lowest price' });
  expect(selected.cs).toMatchObject({ status: 'selected', selectedSuppliers: ['Review Mill One'], split: false, selectionReason: 'lowest price' });
  expect(selected.rfq).toMatchObject({ rfqStatus: 'closed' });
  expect(selected.rfq.awards.map((a) => [a.supplierName, a.quantity])).toEqual([['Review Mill One', 100]]);
  await expectConsistent('selected');
  // Still locked while selected; the buyer still cannot send for PO
  expect((await BUYER.post(`/inventory/rfq/${rfq._id}/quotes/${q2._id}/extend`, { validUntil: day(60), note: 'confirmed by phone today' })).body.message).toMatch(LOCKED);
  expect((await csPost(BUYER, cs._id, 'send-for-po')).status).toBe(403);

  // Reviewer sends for PO: one draft PO, carrying the CS; the CS is sent for PO and the RFQ unlocked
  const sent = await csOk(REV, cs._id, 'send-for-po');
  expect(sent.purchaseOrders).toHaveLength(1);
  expect(sent.cs.status).toBe('sent_for_po');
  const poId = idOf(sent.purchaseOrders[0]);
  const po = await BUYER.ok.get(`/inventory/purchase-order/${poId}`);
  expect(po).toMatchObject({ poStatus: 'draft', quotationReview: { csNumber: cs.csNumber, status: 'sent_for_po' } });
  expect((await VendorRFQ.findById(rfq._id).lean()).quotationReviewLock).toBeFalsy();
  await expectConsistent('sent for PO');

  // The buyer completes and sends the PO
  await sendPo(poId);
  expect((await BUYER.ok.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe('sent_to_vendor');
  expect((await R.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(100);
  await expectConsistent('PO sent');

  // Timelines: the CS's own (every step, who and why) and the RFQ's
  const csFeed = JSON.stringify(await REV.ok.get(`/inventory/activity/quotationReview/${cs._id}`));
  expect(csFeed).toMatch(new RegExp(`sent ${rfq.rfqNumber} for review \\(version 1\\)`));
  expect(csFeed).toMatch(/selected Review Mill One/);
  expect(csFeed).toMatch(/sent it for PO/);
  expect(csFeed).toMatch(/Reviewer/);
  const rfqFeed = JSON.stringify(await SUPER.ok.get(`/inventory/activity/rfq/${rfq._id}`));
  expect(rfqFeed).toMatch(new RegExp(`sent this for Quotation Review ${cs.csNumber}`));
  // The RFQ's history ends at the send (user decision 2026-10-25): the selection and the PO are the review's only
  expect(rfqFeed).not.toMatch(/Review Mill One selected|selected Review Mill One|sent for PO|draft PO|generated PO-|Supplier Selected|PO Generated/);

  // The RFQ list (user decision 2026-10-25): it is under "Sent for Quotation Review", not in the buyer's own views
  const listOf = async (q) => { const body = await SUPER.ok.get(`/inventory/rfq?${q}&limit=200`); return (Array.isArray(body) ? body : body.data || []).map((r) => r.rfqNumber); };
  expect(await listOf('rfqStatus=sent_for_review')).toContain(rfq.rfqNumber);
  expect(await listOf('rfqStatus=sent,partially_received,all_received,closed,po_generated&inReview=exclude')).not.toContain(rfq.rfqNumber);
  const stats = await SUPER.ok.get('/inventory/rfq/stats');
  expect(stats.sentForReview).toBeGreaterThanOrEqual(1);
  expect(stats.quotesReceivedOwn + stats.awaitingQuotesOwn + stats.sentForReview).toBeLessThanOrEqual(stats.total);
  // The CS statuses have labels in the enum catalogue the screens read
  const enums = await SUPER.ok.get('/inventory/settings/enums');
  expect(enums.statuses.quotationReview).toEqual([
    { value: 'pending_review', label: 'Pending review' }, { value: 'selected', label: 'Supplier selected' }, { value: 'sent_for_po', label: 'Sent for PO' },
    { value: 'returned', label: 'Sent back' }, { value: 'cancelled', label: 'Cancelled' },
  ]);
});

test('split award by the reviewer: one draft PO per supplier, each naming the CS; undo on the CS before that', async () => {
  const { rfq, quotes: [q1, q2] } = await rfqWithQuotes({ lines: [{ qty: 100 }, { qty: 40 }], quotes: [{ s: () => s1, rates: [10, 5] }, { s: () => s2, rates: [11, 4] }] });
  const cs = await sendForReview(rfq._id);
  // Lowest per line: line 1 Mill One, line 2 Mill Two; neither quote is lowest overall alone by much: One = 1200, Two = 1260
  expect(cs.snapshot.lines.map((l) => l.quotes.filter((c) => c.lowest).map((c) => c.supplierName))).toEqual([['Review Mill One'], ['Review Mill Two']]);
  expect(cs.snapshot.suppliers.filter((x) => x.lowest).map((x) => x.supplierName)).toEqual(['Review Mill One']);

  // First a single award, undone on the CS (pending again, every quote selectable)
  await csOk(REV, cs._id, 'select', { quoteId: idOf(q2) });
  const undone = await csOk(REV, cs._id, 'undo-selection', { reason: 'split it per line instead' });
  expect(undone.cs).toMatchObject({ status: 'pending_review', selectedSuppliers: [] });
  expect(undone.rfq).toMatchObject({ rfqStatus: 'partially_received', awards: [] });
  expect(undone.cs.history.map((h) => h.type)).toEqual(['sent_for_review', 'selected', 'selection_undone']);
  await expectConsistent('undone');

  const split = await csOk(REV, cs._id, 'select', {
    awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 100 }, { rfqItemIndex: 1, quoteId: idOf(q2), quantity: 40 }],
    selectionReason: 'cheapest per line',
  });
  expect(split.cs).toMatchObject({ status: 'selected', split: true });
  expect(split.cs.selectedSuppliers.sort()).toEqual(['Review Mill One', 'Review Mill Two']);
  const sent = await csOk(REV, cs._id, 'send-for-po');
  expect(sent.purchaseOrders).toHaveLength(2);
  expect(sent.cs.status).toBe('sent_for_po');
  const pos = await PurchaseOrder.find({ linkedRfq: rfq._id }).lean();
  expect(pos.map((p) => idOf(p.quotationReview))).toEqual([idOf(cs._id), idOf(cs._id)]);
  for (const p of pos) await sendPo(p._id); // eslint-disable-line no-restricted-syntax, no-await-in-loop
  await expectConsistent('split POs sent');
  const feed = JSON.stringify(await REV.ok.get(`/inventory/activity/quotationReview/${cs._id}`));
  expect(feed).toMatch(/split the award: Review Mill One, Review Mill Two|split the award: Review Mill Two, Review Mill One/);
  expect(feed).toMatch(/undid the supplier selection/);
});

// ------------------------------------------------------------------ who may do what

test('self-review refused unless the role holds "Review own quotation"; the RFQ\'s own award endpoints refused while the review is required', async () => {
  const { rfq, quotes: [q1] } = await rfqWithQuotes();
  // Direct selection on the RFQ (a super admin passes every permission check): refused, says to send it for review
  const direct = await SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
  expect(direct.status).toBe(400);
  expect(direct.body.message).toMatch(DIRECT);

  // A head buyer who may review (quotationReview_approve) sends it and may not decide on it himself
  const head = await makeUser({ name: 'HeadBuyer', permissions: [...BUYER_PERMS, ...REVIEWER_PERMS] });
  const HEAD = api(head);
  const cs = await sendForReview(rfq._id, HEAD);
  const own = await getCs(cs._id, HEAD);
  const SELF = /You sent CS-\d{4}-\d{4} for review: only a role with 'Review own quotation' may/;
  expect(own.canSelect).toBe(false);
  expect(own.reasonCannotSelect).toMatch(/You sent CS-\d{4}-\d{4} for review: only a role with 'Review own quotation' may select the supplier on it\./);
  const self = await csPost(HEAD, cs._id, 'select', { quoteId: idOf(q1) });
  expect(self.status).toBe(403);
  expect(self.body.message).toMatch(SELF);
  // Sending back / cancelling is the reviewer's too: not the sender's
  const ownBack = await csPost(HEAD, cs._id, 'send-back', { remark: 'sending my own back' });
  expect({ status: ownBack.status, message: ownBack.body.message }).toEqual({ status: 403, message: expect.stringMatching(/You sent CS-\d{4}-\d{4} for review: only a role with 'Review own quotation' may send it back/) });
  expect((await csPost(HEAD, cs._id, 'cancel', { reason: 'cancelling my own review' })).status).toBe(403);
  expect(own.actions).toMatchObject({ select: false, sendBack: false, cancel: false });
  expect((await HEAD.ok.get('/inventory/settings/approval-rules')).ownRights.quotationReview).toBe(false);
  // The old setting no longer lets the sender decide
  await fx.setting('qr_allow_self_review', true, 'approval');
  expect((await csPost(HEAD, cs._id, 'select', { quoteId: idOf(q1) })).status).toBe(403);
  // ... naming the CS on the direct endpoint now
  const named = await SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
  expect(named.body.message).toMatch(new RegExp(`${DIRECT.source} \\(${cs.csNumber}\\)`));

  // With the own right on his role (a one-person purchase team), the sender may decide
  await Role.updateOne({ _id: head.role._id }, { $addToSet: { permissions: 'quotationReview_approveOwn' } });
  expect((await HEAD.ok.get('/inventory/settings/approval-rules')).ownRights.quotationReview).toBe(true);
  expect((await getCs(cs._id, HEAD)).actions).toMatchObject({ select: true, sendBack: true, cancel: true });
  await csOk(HEAD, cs._id, 'select', { quoteId: idOf(q1) });
  for (const [path, body] of [['undo-selection', { reason: 'direct undo attempt' }], ['generate-po', {}]]) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await SUPER.post(`/inventory/rfq/${rfq._id}/${path}`, body);
    expect({ path, status: res.status, message: res.body.message }).toEqual({ path, status: 400, message: expect.stringMatching(new RegExp(`\\(${cs.csNumber}\\)`)) });
  }
  const sent = await csOk(HEAD, cs._id, 'send-for-po');
  expect(sent.purchaseOrders).toHaveLength(1);
  await expectConsistent('self review allowed');

  // The review switched off: the buyer's RFQ decides again (old behaviour)
  await fx.setting('quotation_review_required', false, 'approval');
  const other = await rfqWithQuotes();
  await SUPER.ok.post(`/inventory/rfq/${other.rfq._id}/select-quote`, { quoteId: idOf(other.quotes[0]) });
  expect((await SUPER.ok.post(`/inventory/rfq/${other.rfq._id}/generate-po`)).purchaseOrders).toHaveLength(1);
  expect((await rfqOf(other.rfq._id)).reviewRequired).toBe(false);
  await expectConsistent('review off');
});

test('send for review refused: no quotation yet, a draft RFQ, already in review; reviewer actions in the wrong status refused', async () => {
  const { rfq } = await rfqWithQuotes({ quotes: [] });
  const none = await BUYER.post(`/inventory/rfq/${rfq._id}/send-for-review`);
  expect(none.status).toBe(400);
  expect(none.body.message).toMatch(/No quotation is recorded/);
  const { rfq: r2, quotes: [q1] } = await rfqWithQuotes();
  const cs = await sendForReview(r2._id);
  const twice = await BUYER.post(`/inventory/rfq/${r2._id}/send-for-review`);
  expect(twice.status).toBe(400);
  expect(twice.body.message).toMatch(new RegExp(`already in Quotation Review ${cs.csNumber}`));
  // Nothing selected: no send for PO / undo
  expect((await csPost(REV, cs._id, 'send-for-po')).status).toBe(400);
  expect((await csPost(REV, cs._id, 'undo-selection')).status).toBe(400);
  // Send back needs a remark
  expect((await csPost(REV, cs._id, 'send-back', { remark: 'no' })).status).toBe(400);
  await csOk(REV, cs._id, 'select', { quoteId: idOf(q1) });
  // Selected: cannot be sent back before the selection is undone, nor selected twice
  expect((await csPost(REV, cs._id, 'send-back', { remark: 'please check again' })).status).toBe(400);
  expect((await csPost(REV2, cs._id, 'select', { quoteId: idOf(q1) })).status).toBe(400);
  const draft = await BUYER.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: 'Loose item', quantity: 5, unit: 'Nos' }] }).catch(() => null);
  if (draft) expect((await BUYER.post(`/inventory/rfq/${draft._id}/send-for-review`)).status).toBe(400);
  await expectConsistent('refusals');
});

test('the setting switched off while a CS is open: the RFQ\'s own award endpoints still refuse (the CS decides, or is cancelled first)', async () => {
  const { rfq, quotes: [q1] } = await rfqWithQuotes();
  const cs = await sendForReview(rfq._id);
  await fx.setting('quotation_review_required', false, 'approval');
  const direct = await SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
  expect({ status: direct.status, message: direct.body.message }).toEqual({ status: 400, message: expect.stringMatching(new RegExp(`${DIRECT.source} \\(${cs.csNumber}\\)`)) });
  expect((await rfqOf(rfq._id)).awards).toEqual([]);
  expect(String((await VendorRFQ.findById(rfq._id).lean()).quotationReviewLock)).toBe(idOf(cs._id));
  // Once the reviewer cancels it, the buyer's RFQ decides (the review is off)
  await csOk(REV, cs._id, 'cancel', { reason: 'review switched off' });
  await SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
  expect((await SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrders).toHaveLength(1);
  await expectConsistent('setting off after cancel');
});

test('a cancelled PO amended: the amendment is listed on the CS and names it; the CS stays sent for PO', async () => {
  const { rfq, quotes: [q1] } = await rfqWithQuotes();
  const cs = await sendForReview(rfq._id);
  await csOk(REV, cs._id, 'select', { quoteId: idOf(q1) });
  const poId = idOf((await csOk(REV, cs._id, 'send-for-po')).purchaseOrders[0]);
  await sendPo(poId);
  await BUYER.ok.post(`/inventory/purchase-order/${poId}/cancel`, { reason: 'wrong delivery address' });
  const amended = await SUPER.ok.post(`/inventory/purchase-order/${poId}/amend`);
  expect(amended).toMatchObject({ quotationReview: { csNumber: cs.csNumber } });
  const after = (await getCs(cs._id)).cs;
  expect(after.status).toBe('sent_for_po');
  expect(after.purchaseOrders.map((p) => idOf(p._id)).sort()).toEqual([poId, idOf(amended._id)].sort());
  await expectConsistent('amended');
});

// ------------------------------------------------------------------ the lock

test('quotes locked while in review: every locked action is refused naming the CS; after send back they work again', async () => {
  const { rfq, quotes: [q1, q2], items } = await rfqWithQuotes();
  const cs = await sendForReview(rfq._id);
  const live = await rfqOf(rfq._id);
  const entryOf = (s) => live.suppliers.find((e) => idOf(e.supplier) === idOf(s));
  const before = JSON.stringify(await getCs(cs._id).then((x) => x.cs.snapshot));
  const link = await BUYER.ok.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entryOf(s3)._id)}/link`);
  const token = String(link.url).split('/').pop();
  const quoteBody = { supplier: idOf(s3), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: items[0].itemName, quotedQty: 100, unit: 'Nos', rate: 9, gstPercent: 0 }] };
  const locked = [
    ['record a quote', () => BUYER.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody)],
    ['edit a quote', () => BUYER.put(`/inventory/rfq/quote/${q2._id}`, { revision: 0, items: [{ rfqItemIndex: 0, itemName: items[0].itemName, quotedQty: 100, unit: 'Nos', rate: 8, gstPercent: 0 }] })],
    ['remove a quote', () => BUYER.post(`/inventory/rfq/${rfq._id}/quotes/${q2._id}/remove`, { reason: 'entered by mistake' })],
    ['add a supplier', async () => { const extra = await Supplier.create({ supplierName: 'Review Late Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] }); return BUYER.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(extra)], sendVia: 'manual' }); }],
    ['withdraw a supplier', () => BUYER.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entryOf(s3)._id)}/withdraw`, { reason: 'not needed', notifySupplier: false })],
    ['extend validity', () => BUYER.post(`/inventory/rfq/${rfq._id}/quotes/${q1._id}/extend`, { validUntil: day(60), note: 'confirmed by phone today' })],
    ['ask for an extension', () => BUYER.post(`/inventory/rfq/${rfq._id}/quotes/${q1._id}/request-extension`, { reason: 'please extend' })],
    ['change the deadline', () => BUYER.patch(`/inventory/rfq/${rfq._id}/deadline`, { validUntil: new Date(Date.now() + 9 * 864e5).toISOString(), reason: 'more time', notifySuppliers: false })],
    ['reopen a supplier', () => BUYER.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entryOf(s1)._id)}/reopen`, { until: new Date(Date.now() + 3 * 864e5).toISOString(), reason: 'revise the rate please' })],
    ['cancel the RFQ', () => BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'not needed any more' })],
  ];
  for (const [label, call] of locked) { // eslint-disable-line no-restricted-syntax
    const res = await call(); // eslint-disable-line no-await-in-loop
    expect({ label, status: res.status, message: res.body?.message }).toEqual({ label, status: 400, message: expect.stringMatching(new RegExp(`${rfq.rfqNumber} is in Quotation Review ${cs.csNumber}; the reviewer can send it back`)) });
  }
  // The supplier's own link: refused too (the page says the buyer is reviewing)
  const portal = await request(server).post(`/vendor-quote/api/${token}/quote`).send({ validUntil: day(20), contactName: 'Desk', items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 100, rate: 7, gstPercent: 0, deliveryDays: 3 }] });
  expect(portal.status).toBe(400);
  expect(portal.body.message).toMatch(/reviewing the quotations/);
  const page = await request(server).get(`/vendor-quote/api/${token}`);
  expect(page.body.data).toMatchObject({ state: 'in_review', canSubmit: false });
  // Nothing changed: the RFQ, its quotes and the frozen comparison
  const after = await rfqOf(rfq._id);
  expect(after.suppliers.map((e) => e.responseStatus).sort()).toEqual(['pending', 'quoted', 'quoted']);
  expect(after.rfqStatus).toBe('partially_received');
  expect(JSON.stringify((await getCs(cs._id)).cs.snapshot)).toBe(before);
  await expectConsistent('locked');

  // Sent back: unlocked, the buyer can work on it again
  await csOk(REV, cs._id, 'send-back', { remark: 'get a third quotation please' });
  await BUYER.ok.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody);
  await BUYER.ok.post(`/inventory/rfq/${rfq._id}/quotes/${q1._id}/extend`, { validUntil: day(60), note: 'confirmed by phone today' });
  expect((await rfqOf(rfq._id)).rfqStatus).toBe('all_received');
  await expectConsistent('unlocked');
});

// ------------------------------------------------------------------ send back and again; frozen comparison

test('send back → buyer records another quote and edits one → resend: same CS, version 2, new snapshot, version 1 kept; frozen against a quote edit and a supplier rename', async () => {
  const { rfq, quotes: [, q2], items } = await rfqWithQuotes();
  const cs = await sendForReview(rfq._id);
  // The supplier master renamed after the send: the CS keeps the name it was compared under
  await Supplier.updateOne({ _id: s1._id }, { $set: { supplierName: 'Review Mill One Pvt Ltd' } });
  expect((await getCs(cs._id)).cs.snapshot.suppliers.map((x) => x.supplierName)).toEqual(['Review Mill One', 'Review Mill Two']);

  const back = await csOk(REV, cs._id, 'send-back', { remark: 'ask Mill Three too' });
  expect(back.cs).toMatchObject({ status: 'returned', returnRemark: 'ask Mill Three too' });
  expect(back.rfq.quotationReview).toMatchObject({ csNumber: cs.csNumber, status: 'returned' });
  expect((await csPost(REV, cs._id, 'select', { quoteId: idOf(q2) })).status).toBe(400);

  // The buyer changes things: Mill Three quotes, Mill Two's rate is cut
  await BUYER.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s3), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: items[0].itemName, quotedQty: 80, unit: 'Nos', rate: 9.5, gstPercent: 0, deliveryDays: 9 }] });
  await BUYER.ok.put(`/inventory/rfq/quote/${q2._id}`, { revision: 0, items: [{ rfqItemIndex: 0, itemName: items[0].itemName, quotedQty: 100, unit: 'Nos', rate: 9, gstPercent: 0, deliveryDays: 2 }] });
  // While returned, the CS still shows version 1 as it was
  const still = (await getCs(cs._id)).cs;
  expect(still.snapshot.lines[0].quotes.map((c) => [c.supplierName, c.rate])).toEqual([['Review Mill One', 10], ['Review Mill Two', 12]]);

  const again = await sendForReview(rfq._id, BUYER, { remarks: 'third quote in, Two revised' });
  expect(idOf(again._id)).toBe(idOf(cs._id));
  expect(again).toMatchObject({ csNumber: cs.csNumber, status: 'pending_review', version: 2 });
  expect(again.snapshot.version).toBe(2);
  expect(again.snapshot.lines[0].quotes.map((c) => [c.supplierName, c.rate, c.quotedQty, c.lowest])).toEqual([
    ['Review Mill One Pvt Ltd', 10, 100, false], ['Review Mill Two', 9, 100, true], ['Review Mill Three', 9.5, 80, false],
  ]);
  // "Lowest" overall: the buyer's grid rule (cheapest grand total among the complete quotations, i.e. pricing every line
  // for the full RFQ quantity): Mill Two (900). Mill Three offers only 80 of 100 (partial supply), so it is not
  // complete and its smaller total (760) is never the lowest; the line flags show the rates
  expect(again.snapshot.suppliers.map((x) => [x.supplierName, x.grandTotal, x.complete, x.lowest])).toEqual([
    ['Review Mill One Pvt Ltd', 1000, true, false], ['Review Mill Two', 900, true, true], ['Review Mill Three', 760, false, false],
  ]);
  expect(again.previousSnapshots).toHaveLength(1);
  expect(again.previousSnapshots[0].version).toBe(1);
  expect(again.previousSnapshots[0].lines[0].quotes.map((c) => [c.supplierName, c.rate])).toEqual([['Review Mill One', 10], ['Review Mill Two', 12]]);
  expect(again.history.map((h) => [h.type, h.version])).toEqual([['sent_for_review', 1], ['sent_back', 1], ['sent_for_review', 2]]);
  expect(again.history[1]).toMatchObject({ comment: 'ask Mill Three too', by: { name: expect.stringMatching(/^Reviewer/) } });

  // A later rename does not touch version 2 either
  await Supplier.updateOne({ _id: s2._id }, { $set: { supplierName: 'Review Mill Two Renamed' } });
  expect((await getCs(cs._id)).cs.snapshot.suppliers.map((x) => x.supplierName)).toEqual(['Review Mill One Pvt Ltd', 'Review Mill Two', 'Review Mill Three']);
  const rfqFeed = JSON.stringify(await SUPER.ok.get(`/inventory/activity/rfq/${rfq._id}`));
  expect(rfqFeed).toMatch(new RegExp(`${cs.csNumber} sent back: ask Mill Three too`));
  expect(rfqFeed).toMatch(new RegExp(`Sent for Quotation Review ${cs.csNumber} \\(version 2\\)`));
  await csOk(REV, cs._id, 'select', { quoteId: idOf(q2) });
  expect((await csOk(REV, cs._id, 'send-for-po')).purchaseOrders).toHaveLength(1);
  await expectConsistent('version 2 ordered');
});

// ------------------------------------------------------------------ double clicks

test('double clicks: two selects, two sends for PO, send back vs select, two sends for review: one wins, nothing doubled', async () => {
  const ones = (results) => results.filter((r) => r.status < 300).length;
  const noFive = (results) => results.forEach((r) => expect(r.status).toBeLessThan(500));

  const a = await rfqWithQuotes();
  const sends = await Promise.all([BUYER.post(`/inventory/rfq/${a.rfq._id}/send-for-review`), BUYER.post(`/inventory/rfq/${a.rfq._id}/send-for-review`)]);
  noFive(sends);
  expect(ones(sends)).toBe(1);
  expect(await QuotationReview.countDocuments({ vendorRFQ: a.rfq._id })).toBe(1);
  const cs = (await QuotationReview.findOne({ vendorRFQ: a.rfq._id }).lean());

  const selects = await Promise.all([csPost(REV, cs._id, 'select', { quoteId: idOf(a.quotes[0]) }), csPost(REV2, cs._id, 'select', { quoteId: idOf(a.quotes[1]) })]);
  noFive(selects);
  expect(ones(selects)).toBe(1);
  expect((await rfqOf(a.rfq._id)).awards).toHaveLength(1);
  await expectConsistent('double select');

  const pos = await Promise.all([csPost(REV, cs._id, 'send-for-po'), csPost(REV2, cs._id, 'send-for-po')]);
  noFive(pos);
  expect(ones(pos)).toBe(1);
  expect(await PurchaseOrder.countDocuments({ linkedRfq: a.rfq._id, status: { $ne: 2 } })).toBe(1);
  await expectConsistent('double send for PO');

  const b = await rfqWithQuotes();
  const csB = await sendForReview(b.rfq._id);
  const race = await Promise.all([csPost(REV, csB._id, 'send-back', { remark: 'race with select' }), csPost(REV2, csB._id, 'select', { quoteId: idOf(b.quotes[0]) })]);
  noFive(race);
  expect(ones(race)).toBe(1);
  const after = (await getCs(csB._id)).cs;
  const rfqB = await VendorRFQ.findById(b.rfq._id).lean();
  // Whichever won, the RFQ agrees with the CS
  if (after.status === 'returned') expect({ awards: rfqB.awards.length, locked: !!rfqB.quotationReviewLock }).toEqual({ awards: 0, locked: false });
  else expect({ status: after.status, awards: rfqB.awards.length, locked: !!rfqB.quotationReviewLock }).toEqual({ status: 'selected', awards: 1, locked: true });
  await expectConsistent('send back vs select');

  // A quote recorded at the same moment as the send for review: either the quote is in first (and in the frozen
  // comparison) or it is refused naming the CS; never a quote recorded on an RFQ in review that the CS left out
  const c = await rfqWithQuotes();
  const [sendC, quoteC] = await Promise.all([
    BUYER.post(`/inventory/rfq/${c.rfq._id}/send-for-review`),
    BUYER.post(`/inventory/rfq/${c.rfq._id}/quote`, { supplier: idOf(s3), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: c.items[0].itemName, quotedQty: 100, unit: 'Nos', rate: 9, gstPercent: 0 }] }),
  ]);
  noFive([sendC, quoteC]);
  const csC = await QuotationReview.findOne({ vendorRFQ: c.rfq._id }).lean();
  if (sendC.status === 201 && quoteC.status < 300) expect(csC.snapshot.suppliers).toHaveLength(3);
  if (sendC.status === 201 && quoteC.status >= 400) expect({ status: quoteC.status, message: quoteC.body.message, suppliers: csC.snapshot.suppliers.length }).toEqual({ status: 400, message: expect.stringMatching(LOCKED), suppliers: 2 });
  if (sendC.status >= 400) expect(sendC.status).toBe(409);
  await expectConsistent('quote vs send for review');
});

// ------------------------------------------------------------------ after a cancelled PO

test('PO cancelled → re-award and release through the CS (direct refused); a deleted draft brings the CS back to selected; the status follows the RFQ', async () => {
  const { rfq, quotes: [q1, q2] } = await rfqWithQuotes();
  const cs = await sendForReview(rfq._id);
  await csOk(REV, cs._id, 'select', { quoteId: idOf(q1) });
  const first = await csOk(REV, cs._id, 'send-for-po');
  const draftId = idOf(first.purchaseOrders[0]);

  // The buyer deletes the draft PO: the award waits for its PO again, the CS is "selected" (and locked) again
  await BUYER.ok.delete(`/inventory/purchase-order/${draftId}`, { reason: 'made by mistake' });
  const reselected = (await getCs(cs._id)).cs;
  expect(reselected.status).toBe('selected');
  expect(reselected.history.at(-1)).toMatchObject({ type: 'status_changed' });
  expect(String((await VendorRFQ.findById(rfq._id).lean()).quotationReviewLock)).toBe(idOf(cs._id));
  await expectConsistent('draft deleted');

  const second = await csOk(REV, cs._id, 'send-for-po');
  const poId = idOf(second.purchaseOrders[0]);
  await sendPo(poId);
  await BUYER.ok.post(`/inventory/purchase-order/${poId}/cancel`, { reason: 'supplier backed out' });
  const afterCancel = await getCs(cs._id);
  expect(afterCancel.cs.status).toBe('sent_for_po');
  expect(afterCancel.actions).toMatchObject({ reaward: true, dropAward: true, sendForPo: false, cancel: false });
  await expectConsistent('PO cancelled');

  // Direct re-award on the RFQ refused; through the CS by the reviewer
  const fb = await REV.ok.get(`/inventory/quotation-review/${cs._id}/fallback-options`, { purchaseOrderId: poId });
  expect(fb.options.map((o) => idOf(o.quoteId))).toContain(idOf(q2));
  const direct = await SUPER.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: poId, quoteId: idOf(q2), reason: 'other supplier takes it' });
  expect(direct.status).toBe(400);
  expect(direct.body.message).toMatch(new RegExp(`\\(${cs.csNumber}\\)`));
  expect((await csPost(BUYER, cs._id, 'reaward', { purchaseOrderId: poId, quoteId: idOf(q2), reason: 'other supplier takes it' })).status).toBe(403);
  const re = await csOk(REV, cs._id, 'reaward', { purchaseOrderId: poId, quoteId: idOf(q2), reason: 'other supplier takes it' });
  expect(re.cs).toMatchObject({ status: 'selected', selectedSuppliers: ['Review Mill Two'] });
  const third = await csOk(REV, cs._id, 'send-for-po');
  expect(third.cs.status).toBe('sent_for_po');
  const thirdPo = await BUYER.ok.get(`/inventory/purchase-order/${idOf(third.purchaseOrders[0])}`);
  expect(thirdPo).toMatchObject({ quotationReview: { csNumber: cs.csNumber } });
  expect(idOf(thirdPo.supplier)).toBe(idOf(s2));
  await expectConsistent('re-awarded and sent for PO');

  // That PO cancelled too: nobody else can take it → released to a new RFQ; nothing awarded → pending review
  await sendPo(idOf(third.purchaseOrders[0]));
  await BUYER.ok.post(`/inventory/purchase-order/${idOf(third.purchaseOrders[0])}/cancel`, { reason: 'second supplier backed out' });
  const dropped = await csOk(REV, cs._id, 'drop-award', { purchaseOrderId: idOf(third.purchaseOrders[0]), reason: 'ask new suppliers' });
  expect(dropped.cs.status).toBe('pending_review');
  expect(dropped.rfq).toMatchObject({ rfqStatus: 'closed', awards: [] });
  // Nothing left to order on it: the review is cancelled (no live PO)
  const cancelled = await csOk(REV, cs._id, 'cancel', { reason: 'released to a new RFQ' });
  expect(cancelled.cs).toMatchObject({ status: 'cancelled', cancelReason: 'released to a new RFQ' });
  expect(cancelled.rfq.quotationReview).toBeNull();
  const feed = JSON.stringify(await REV.ok.get(`/inventory/activity/quotationReview/${cs._id}`));
  expect(feed).toMatch(/gave an open award to another supplier/);
  expect(feed).toMatch(/released an open award back to the MR/);
  expect(feed).toMatch(/cancelled the review/);
  await expectConsistent('released and cancelled');
});

// ------------------------------------------------------------------ cancel, counts, list

test('cancel: pending (unlocks), selected (undone in the same step), refused with a live PO; counts and list filters', async () => {
  const a = await rfqWithQuotes();
  const csA = await sendForReview(a.rfq._id);
  expect((await csPost(REV, csA._id, 'cancel', { reason: 'x' })).status).toBe(400);
  const cA = await csOk(REV, csA._id, 'cancel', { reason: 'quotes too high, new RFQ' });
  expect(cA.cs.status).toBe('cancelled');
  expect((await VendorRFQ.findById(a.rfq._id).lean()).quotationReviewLock).toBeFalsy();
  // Unlocked: the buyer may cancel the RFQ now, or send it again (a new CS)
  const csA2 = await sendForReview(a.rfq._id);
  expect(csA2.csNumber).not.toBe(csA.csNumber);
  expect(csA2.version).toBe(1);

  const b = await rfqWithQuotes();
  const csB = await sendForReview(b.rfq._id);
  await csOk(REV, csB._id, 'select', { quoteId: idOf(b.quotes[0]) });
  const cB = await csOk(REV, csB._id, 'cancel', { reason: 'project on hold' });
  expect(cB.cs.status).toBe('cancelled');
  expect(cB.rfq).toMatchObject({ rfqStatus: 'partially_received', awards: [] });
  await BUYER.ok.post(`/inventory/rfq/${b.rfq._id}/cancel`, { reason: 'project on hold' });
  await expectConsistent('cancelled selected');

  const c = await rfqWithQuotes();
  const csC = await sendForReview(c.rfq._id);
  await csOk(REV, csC._id, 'select', { quoteId: idOf(c.quotes[1]) });
  await csOk(REV, csC._id, 'send-for-po');
  const refused = await csPost(REV, csC._id, 'cancel', { reason: 'too late for this' });
  expect(refused.status).toBe(400);

  const d = await rfqWithQuotes();
  const csD = await sendForReview(d.rfq._id);
  await csOk(REV, csD._id, 'send-back', { remark: 'wrong item asked' });

  const counts = await REV.ok.get('/inventory/quotation-review/counts');
  expect(counts).toEqual({ pending_review: 1, selected: 0, sent_for_po: 1, returned: 1, cancelled: 2 });
  const list = (q) => BUYER.ok.get('/inventory/quotation-review', q);
  const all = await list({});
  expect(all.pagination.total).toBe(5);
  const row = all.data.find((r) => idOf(r._id) === idOf(csC._id));
  expect(row).toMatchObject({ csNumber: csC.csNumber, status: 'sent_for_po', vendorRFQ: { rfqNumber: c.rfq.rfqNumber }, suppliersCount: 2, lowestTotal: 1000, selectedSuppliers: ['Review Mill Two'], version: 1, sentBy: { name: expect.stringMatching(/^Buyer/) } });
  expect(row.materialRequisitions[0].requisitionNo).toBe(c.mr.requisitionNo);
  expect(row.purchaseOrders).toHaveLength(1);
  expect((await list({ status: 'pending_review' })).data.map((r) => r.csNumber)).toEqual([csA2.csNumber]);
  expect((await list({ status: 'returned,sent_for_po' })).data.map((r) => r.csNumber).sort()).toEqual([csC.csNumber, csD.csNumber].sort());
  expect((await list({ search: csB.csNumber })).data.map((r) => r.csNumber)).toEqual([csB.csNumber]);
  expect((await list({ search: d.rfq.rfqNumber })).data.map((r) => r.csNumber)).toEqual([csD.csNumber]);
  expect((await list({ search: d.mr.requisitionNo })).data.map((r) => r.csNumber)).toEqual([csD.csNumber]);
  expect((await list({ page: 2, limit: 2 })).data).toHaveLength(2);
  // A user without any review permission sees no list
  expect((await R.get('/inventory/quotation-review')).status).toBe(200);
  const nobody = api(await makeUser({ name: 'Clerk', permissions: ['vendorRFQ_read'] }));
  expect((await nobody.get('/inventory/quotation-review')).status).toBe(403);
  // The buyer cancels the RFQ that was sent back: its CS ends with it
  await BUYER.ok.post(`/inventory/rfq/${d.rfq._id}/cancel`, { reason: 'wrong item asked' });
  expect((await getCs(csD._id)).cs).toMatchObject({ status: 'cancelled', cancelReason: 'RFQ cancelled: wrong item asked' });
  expect((await REV.ok.get('/inventory/quotation-review/counts'))).toMatchObject({ returned: 0, cancelled: 3 });
  await expectConsistent('list');
});
