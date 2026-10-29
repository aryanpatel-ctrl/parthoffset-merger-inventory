/**
 * Point-in-time rule (SAP / ERPNext / Odoo) on the Material Requisition and Inventory › Review:
 *  - what the approver decided, and the figures saved with the decision (quantity asked / approved, reason, who and
 *    when, stockAtReview { available, toRfq, at }), stay as they were whatever happens later: stock in / out, RFQ,
 *    PO, GRN, issue, master changes (item, user), substitutes accepted on the buying side
 *  - progress (in RFQ, on order, received, issued, available now) is live, worked out from the posted documents
 *    (GET /:id/rfq-plan), and never written back over the decision's figures
 * Tests named "fixed(snapshot): ..." were point-in-time gaps of the 2026-10-24 audit and pass since the fixes;
 * the others are guards.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const ledger = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');
const { User } = require('../../core/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
let buyer; let approver; let A; let B; let bin; let supplier;

beforeAll(async () => {
  buyer = await makeUser({ name: 'Store', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer);
  B = api(approver);
  bin = await fx.location({ fullName: 'Main Store - SN - 1' });
  supplier = await Supplier.create({ supplierName: 'Snapshot Mills', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

/** Opening stock through the ledger */
const opening = ({ itemName, quantity, rate = 10, unit = 'Kg', batch }) => withTransaction((s) => ledger.postStockMovement({
  itemType: 'other', itemName, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: bin._id, locationName: bin.fullName,
  batchNumber: batch, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
  idempotencyKey: `opening:${itemName}:${batch}:${Math.random()}`, userId: buyer._id, remarks: 'opening stock for the test',
}, s));

const mrOf = (mr) => A.ok.get(`/inventory/material-requisition/${idOf(mr)}`);
const planOf = (mr) => A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`);
const lineOf = (mr, name) => mr.items.find((l) => l.itemName === name);

/** The decision's own figures of every line: what must never change after the step */
const frozen = (mr) => ({
  approvedBy: idOf(mr.approvedBy),
  approvedAt: mr.approvedAt,
  history: (mr.reviewHistory || []).filter((h) => ['approved', 'held', 'hold_released', 'lines_reviewed'].includes(h.action))
    .map((h) => [h.action, h.comment, idOf(h.by), h.at]),
  lines: mr.items.filter((l) => !l.substituteOf).map((l) => ({
    itemName: l.itemName,
    unit: l.unit,
    decision: l.review?.decision ?? null,
    approvedQty: l.review?.approvedQty ?? null,
    reason: l.review?.reason ?? null,
    by: l.review?.by ? idOf(l.review.by) : null,
    at: l.review?.at ?? null,
    stockAtReview: l.stockAtReview ? { available: l.stockAtReview.available, toRfq: l.stockAtReview.toRfq, at: l.stockAtReview.at } : null,
  })),
});

/** Job Card MR (stock counts for it), submitted by the store, each line decided by the approver */
const jobCardMr = async (items, decisions) => {
  const { JobCardGenerate } = require('../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await A.ok.post('/inventory/material-requisition', {
    requestingDepartment: 'production', requiredDate: day(10), origin: 'job_card', jobCard: String(jc._id),
    items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Kg' })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  const submitted = await mrOf(mr);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
    lines: submitted.items.map((l) => ({ lineId: idOf(l._id), ...(decisions[l.itemName] || { decision: 'approved' }) })),
  });
  return { mr: await mrOf(mr), jc };
};

/** Advance purchase MR, submitted */
const advanceMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season build' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map((it) => ({ itemType: 'other', unit: 'Nos', ...it })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  return mrOf(mr);
};

const sentPoFor = async (mr, name, quantity, unit = 'Kg') => {
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName: name, quantity, unit, rate: 12, mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const receive = async (po, quantity, batch) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity }] });
  return A.ok.get(`/inventory/grn/${grn._id}`);
};

// ------------------------------------------------------------------------------------------------------------------
describe('Review figures stay as the approver saw them', () => {
  test('guard: stock in, PO, GRN, more stock, issue and an approver rename leave the decision and stockAtReview as decided; the plan (now) moves', async () => {
    const item = 'Snap board';
    await opening({ itemName: item, quantity: 100, batch: 'SB1' });
    const { mr } = await jobCardMr([[item, 300]], {});
    const decided = frozen(mr);
    // Saved with the decision: 100 usable then, 200 to buy
    expect(decided.lines[0]).toMatchObject({ decision: 'approved', by: approver.id, stockAtReview: { available: 100, toRfq: 200 } });
    expect(decided.lines[0].stockAtReview.at).toBeTruthy();
    expect(lineOf(mr, item).quantity).toBe(300);

    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const po = await sentPoFor(mr, item, 200);
    expect(frozen(await mrOf(mr))).toEqual(decided);
    await receive(po, 200, 'SB2');
    expect(frozen(await mrOf(mr))).toEqual(decided);
    // More stock arrives from elsewhere
    await opening({ itemName: item, quantity: 500, batch: 'SB3' });
    const after = await mrOf(mr);
    expect(frozen(after)).toEqual(decided);
    expect(lineOf(after, item).quantity).toBe(300);
    // Live progress comes from the documents: received 200, the 300 covered by stock now
    const plan = await planOf(mr);
    expect(plan.items[0]).toMatchObject({ receivedQty: 200, need: 0 });
    expect(plan.items[0].availableStock).toBeGreaterThanOrEqual(300);
    // The plan never writes over the saved figures
    expect(plan.items[0].stockAtReview).toMatchObject({ available: 100, toRfq: 200 });

    // Issued to the floor
    const issue = await A.ok.post('/inventory/material-issue', {
      issueDate: day(0), issuedTo: buyer.id, materialRequisition: mr._id,
      items: [{ itemType: 'other', itemName: item, issuedQty: 300, unit: 'Kg', mrItemIndex: 0 }],
    });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    const issued = await mrOf(mr);
    expect(lineOf(issued, item).issuedQty).toBe(300);
    expect(frozen(issued)).toEqual(decided);

    // The approver's user record renamed: the person who acted is kept by id (the name shown is looked up now,
    // as ERPNext shows a user's full name; recorded here so the report states it from a run)
    await User.updateOne({ _id: approver._id }, { $set: { name: 'Renamed Approver' } });
    const renamed = await mrOf(mr);
    expect(frozen(renamed)).toEqual(decided);
    expect(renamed.approvedBy).toMatchObject({ _id: approver.id, name: 'Renamed Approver' });
    const queueRow = rowsOf(await B.ok.get('/inventory/material-requisition/review-queue?reviewStatus=all&limit=200')).find((r) => idOf(r) === idOf(mr));
    expect(queueRow.items[0].review).toMatchObject({ decision: 'approved', by: { _id: approver.id, name: 'Renamed Approver' } });
    await User.updateOne({ _id: approver._id }, { $set: { name: approver.user.name } });
    await expectConsistent('snapshot: decision kept through PO, GRN, stock in, issue');
  });

  test('guard: a held line keeps its hold-time figures until it is decided again; the release saves new ones', async () => {
    const item = 'Snap ink';
    await opening({ itemName: item, quantity: 40, batch: 'SI1' });
    const { mr } = await jobCardMr([[item, 100], ['Snap plate', 10]], { [item]: { decision: 'hold' } });
    const held = lineOf(mr, item);
    expect(held.review.decision).toBe('hold');
    expect(held.stockAtReview).toMatchObject({ available: 40, toRfq: 60 });
    await opening({ itemName: item, quantity: 30, batch: 'SI2' });
    expect(lineOf(await mrOf(mr), item).stockAtReview).toEqual(held.stockAtReview);
    // Released: approved for less, with the figures of that moment (70 usable, 80 approved → 10 to buy)
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
      lines: [{ lineId: idOf(held._id), decision: 'approved', approvedQty: 80, reason: 'only one run this month' }],
    });
    const released = lineOf(await mrOf(mr), item);
    expect(released.review).toMatchObject({ decision: 'approved', approvedQty: 80, reason: 'only one run this month' });
    expect(released.stockAtReview).toMatchObject({ available: 70, toRfq: 10 });
    expect(new Date(released.stockAtReview.at).getTime()).toBeGreaterThan(new Date(held.stockAtReview.at).getTime());
    await opening({ itemName: item, quantity: 500, batch: 'SI3' });
    expect(lineOf(await mrOf(mr), item).stockAtReview).toEqual(released.stockAtReview);
    // The activity line of the release names the decision as taken
    const feed = JSON.stringify(await A.ok.get(`/inventory/activity/mr/${mr._id}`));
    expect(feed).toMatch(/decided the items on hold: Snap ink approved for 80 of 100 Kg/);
  });

  test('guard: the item master changed after the review leaves the MR line (name, GSM, HSN, unit) as asked', async () => {
    const paper = await Paper.create({ quality: 'Snap Art', gsm: 250, mill: 'ITC', sizeWidth: '20', sizeLength: '30', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const mr = await A.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season build' }, requestingDepartment: 'production', requiredDate: day(10),
      items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: 'Snap Art - 250 GSM - ITC', gsm: 250, length: '30', width: '20', quantity: 1000, unit: 'Sheets' }],
    });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    const submitted = await mrOf(mr);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(submitted.items[0]._id), decision: 'approved' }] });
    const before = await mrOf(mr);
    const asAsked = (l) => ({ itemName: l.itemName, gsm: l.gsm, length: l.length, width: l.width, hsnCode: l.hsnCode, unit: l.unit, quantity: l.quantity, stockAtReview: l.stockAtReview });
    await Paper.updateOne({ _id: paper._id }, { $set: { quality: 'Renamed Art', gsm: 300, hsnCode: '4811', sizeWidth: '23', sizeLength: '36', stockUom: 'Ream' } });
    const after = await mrOf(mr);
    expect(asAsked(after.items[0])).toEqual(asAsked(before.items[0]));
    expect(frozen(after)).toEqual(frozen(before));
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('Substitute accepted after the review', () => {
  // 500 asked, approved for 400 (cut, with a reason), sent for RFQ; then 100 taken as a substitute material
  const setup = async (name) => {
    const mr = await advanceMr([{ itemName: name, quantity: 500 }]);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
      lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved', approvedQty: 400, reason: 'only 400 needed now' }],
    });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const decided = await mrOf(mr);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/substitute`, {
      lineId: idOf(decided.items[0]._id), quantity: 100, reason: 'mill out of stock', substitute: { itemName: `${name} (alt mill)` },
    });
    return { decided, after: await mrOf(mr) };
  };

  test('fixed(snapshot): the approver\'s decision still reads "400 of 500 asked" after a substitute is accepted', async () => {
    const { decided, after } = await setup('Snap carton');
    const orig = after.items.find((l) => !l.substituteOf);
    expect(lineOf(decided, 'Snap carton').review).toMatchObject({ decision: 'approved', approvedQty: 400 });
    // The decision record (shown in Review: Decision "Approved 400 of 500", list "Asked 500 / Approved 400")
    expect(orig.review.approvedQty).toBe(400);
    expect(orig.review.askedQty ?? orig.quantity).toBe(500);
  });

  test('fixed(snapshot): the substitute line does not carry figures the approver never saw (stockAtReview copied from the original)', async () => {
    const { after } = await setup('Snap tray');
    const sub = after.items.find((l) => l.substituteOf);
    expect(sub.quantity).toBe(100);
    // Inventory › Review shows Available / To RFQ from stockAtReview: a copied 400 "To RFQ" on a 100 line
    expect(sub.stockAtReview?.toRfq ?? 0).toBeLessThanOrEqual(sub.quantity);
  });

  test('fixed(snapshot): the original line\'s saved "To RFQ" stays consistent with the decision it was saved with', async () => {
    const { decided, after } = await setup('Snap sleeve');
    const before = lineOf(decided, 'Snap sleeve');
    const orig = after.items.find((l) => !l.substituteOf);
    // Saved at the review: approved 400 → 400 to buy. After the split the line reads approved 300 with "To RFQ 400"
    expect(before.stockAtReview).toMatchObject({ available: 0, toRfq: 400 });
    expect(orig.stockAtReview.toRfq).toBeLessThanOrEqual(orig.review.approvedQty ?? orig.quantity);
  });


  test('guard: the net after a substitute is derived from the decision: the plan, the PO limit and a refused sign-off', async () => {
    const { after } = await setup('Snap liner');
    const orig = after.items.find((l) => !l.substituteOf);
    const sub = after.items.find((l) => l.substituteOf);
    // The line keeps the rest (400 of the 500 asked), the decision stays 400 approved: 300 still counts on it
    expect(orig.quantity).toBe(400);
    expect(orig.review).toMatchObject({ decision: 'approved', approvedQty: 400, askedQty: 500 });
    expect(sub.stockAtReview).toMatchObject({ available: 0, toRfq: 100, step: 'substitute' });
    expect(sub.rfqSentAt ?? null).toBeNull();
    const plan = await planOf(after);
    expect(plan.items.map((p) => [p.itemName, p.need])).toEqual([['Snap liner', 300], ['Snap liner (alt mill)', 100]]);
    // A PO cannot order more than the 300 left on the original line
    const po = await A.post('/inventory/purchase-order', {
      supplier: idOf(supplier), materialRequisition: idOf(after), expectedDeliveryDate: day(5),
      items: [{ itemType: 'other', itemName: 'Snap liner', quantity: 301, unit: 'Nos', rate: 12, mrItemIndex: 0 }],
    });
    expect(po.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(po.body)).toMatch(/still needs only 300/);
    // A second substitute of the same material adds to its line; the original still reads 400 of 500
    await B.ok.post(`/inventory/material-requisition/${after._id}/substitute`, {
      lineId: idOf(orig._id), quantity: 50, reason: 'mill out of stock', substitute: { itemName: 'Snap liner (alt mill)' },
    });
    const twice = await mrOf(after);
    expect(twice.items.map((l) => l.quantity)).toEqual([350, 150]);
    expect(twice.items[0].review).toMatchObject({ approvedQty: 400, askedQty: 500 });
    expect((await planOf(after)).items.map((p) => p.need)).toEqual([250, 150]);
  });

  test('guard: a substitute refused by production goes back on the line; the decision never moved', async () => {
    const setSetting = (settingKey, settingValue) => mongoose.model('InventorySettings').collection.updateOne(
      { settingKey }, { $set: { settingKey, settingValue, status: 1, category: 'general', valueType: 'boolean' } }, { upsert: true }
    );
    await setSetting('substitute_signoff_required', true);
    try {
      const { after } = await setup('Snap divider');
      const sub = after.items.find((l) => l.substituteOf);
      expect(sub.signOff).toMatchObject({ status: 'pending' });
      await B.ok.post(`/inventory/material-requisition/${after._id}/substitute-signoff`, { lineId: idOf(sub._id), approve: false, note: 'wrong board grade' });
      const back = await mrOf(after);
      expect(back.items).toHaveLength(1);
      expect(back.items[0]).toMatchObject({ quantity: 500, review: { decision: 'approved', approvedQty: 400, askedQty: 500 } });
      expect((await planOf(after)).items[0].need).toBe(400);
    } finally {
      await setSetting('substitute_signoff_required', false);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('Whole-MR approval (POST /approve)', () => {
  test('fixed(snapshot): approving the whole MR keeps a decision per line (who / when), so Review does not read "Waiting for review"', async () => {
    const mr = await advanceMr([{ itemName: 'Snap glue', quantity: 20 }, { itemName: 'Snap tape', quantity: 30 }]);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'all fine' });
    const approved = await mrOf(mr);
    expect(approved.approvedAt).toBeTruthy();
    // The figures are saved (guard)
    expect(approved.items.map((l) => l.stockAtReview?.toRfq)).toEqual([20, 30]);
    // The Review list's item table (ReviewItemsTable) and count text (reviewCountsText) read the line's review:
    // without one an approved line shows "Waiting for review", "—" and "2 waiting"
    const row = rowsOf(await B.ok.get('/inventory/material-requisition/review-queue?reviewStatus=all&limit=200')).find((r) => idOf(r) === idOf(mr));
    expect(row.items.map((l) => [l.review?.decision, idOf(l.review?.by), !!l.review?.at])).toEqual([
      ['approved', approver.id, true], ['approved', approver.id, true],
    ]);
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe('Lines decided before stockAtReview existed', () => {
  test('fixed(snapshot): a decided line without saved figures has nothing frozen to show (Review falls back to the stock now, unlabelled)', async () => {
    const item = 'Snap legacy';
    await opening({ itemName: item, quantity: 50, batch: 'SL1' });
    const { mr } = await jobCardMr([[item, 80]], {});
    // As an MR decided before 2026-10-23 is stored: the decision without the figures
    await mongoose.connection.collection('materialrequisitions').updateOne({ _id: new mongoose.Types.ObjectId(idOf(mr)) }, { $unset: { 'items.0.stockAtReview': '' } });
    await opening({ itemName: item, quantity: 1000, batch: 'SL2' });
    // The backfill (scripts/backfill-stock-at-review.js) gives the line back the figures saved with its decision,
    // from the MR's audit log copy of that save (decisions from before the figures existed have none: "now" on screen)
    const backfill = require('../../scripts/backfill-stock-at-review');
    const dry = await backfill.run({ write: false, mrIds: [mr._id], log: () => {} });
    expect(dry).toMatchObject({ lines: 1, restored: 1, missing: [] });
    await backfill.run({ write: true, mrIds: [mr._id], log: () => {} });
    const now = await mrOf(mr);
    const plan = await planOf(mr);
    // What the page would show: MrItemsGrid reviewFigures() falls back to plan.availableStock (now 1,000+) under
    // the same "Available" / "To RFQ" headers. A point-in-time figure (backfilled, or the API saying "now") is expected
    expect(plan.items[0].availableStock).toBeGreaterThan(50);
    // Expected: the API returns frozen figures for every decided line (backfilled from the decision's audit record),
    // or the screen labels the fallback "now" (frontend, not testable here)
    expect(lineOf(now, item).review?.decision ?? 'approved').toBe('approved');
    expect(lineOf(now, item).stockAtReview?.available ?? null).not.toBeNull();
    // ...and they are the figures of the decision (50 usable then, 30 to buy), not today's stock
    expect(lineOf(now, item).stockAtReview).toMatchObject({ available: 50, toRfq: 30 });
    expect(lineOf(now, item).stockAtReview.at).toEqual(lineOf(mr, item).stockAtReview.at);
  });
});
