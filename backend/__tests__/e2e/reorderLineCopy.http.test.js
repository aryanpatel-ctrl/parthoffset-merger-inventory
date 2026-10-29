/**
 * A debit note's re-order MR line takes only the item from the original MR line (2026-10-29, MR-2026-0011 on the
 * live test system showed "To RFQ 1,000 at review" on a 350-sheet re-order: the original line's stockAtReview had
 * been copied). Never the original's review, its figures frozen at review, its Send for RFQ, its rejections:
 *  - waiting for approval: it has no "at review" figures until its own review, which freezes its own quantity
 *  - approved at once (setting reorder_mr_auto_approve): straight to the RFQ list for its own quantity, nothing
 *    blocks it and nothing says it was sent already
 */
const { setup, ctx, rejectedDelivery, fx, idOf } = require('../helpers/inbound');

setup();

const { MaterialRequisition } = fx.models;
const COPIED_HISTORY = ['review', 'stockAtReview', 'rfqSendPending', 'rfqSentAt', 'rejectionLog', 'substituteOf', 'signOff', 'reorderedQty', 'availableStock'];

/** 100 bought on a reviewed and sent MR; 30 rejected at QC; the supplier settles them by debit note → re-order MR */
const reorderAfterDebitNote = async () => {
  const { A, B } = ctx;
  const d = await rejectedDelivery({ quantity: 100, rejected: 30 });
  const original = await MaterialRequisition.findById(idOf(d.mr)).lean();
  // The original line carries its own history: frozen at its review (to RFQ 100) and its Send for RFQ
  expect(original.items[0].stockAtReview?.toRfq).toBe(100);
  expect(original.items[0].rfqSentAt).toBeTruthy();
  await A.ok.post(`/inventory/purchase-return/${d.pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const decided = await B.ok.post(`/inventory/purchase-return/${d.pr._id}/decision`, { type: 'debit_note' });
  const reorder = await MaterialRequisition.findById(idOf(decided.urgentRequisition)).lean();
  return { d, original, reorder };
};

test('waiting for approval: the item is copied, none of the original line\'s history; its own review freezes its own 30', async () => {
  const { A, B } = ctx;
  const { d, original, reorder } = await reorderAfterDebitNote();
  expect(reorder.mrStatus).toBe('pending_approval');
  const line = reorder.items[0];
  expect(line).toMatchObject({ itemType: original.items[0].itemType, itemName: d.itemName, unit: 'Kg', quantity: 30, issuedQty: 0, poQty: 0 });
  COPIED_HISTORY.forEach((field) => {
    const v = line[field];
    // Counters start at the schema's 0 on a new line; everything else is absent
    const empty = v === undefined || v === null || v === 0 || (Array.isArray(v) && v.length === 0) || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
    expect([field, empty]).toEqual([field, true]);
  });

  // Its own review: "at review" is its own 30 (an advance / re-order MR buys its full quantity), never the original 100
  await B.ok.post(`/inventory/material-requisition/${reorder._id}/approve`, { comment: 'approved' });
  const reviewed = await MaterialRequisition.findById(reorder._id).lean();
  expect(reviewed.items[0].stockAtReview.toRfq).toBe(30);
  expect(new Date(reviewed.items[0].stockAtReview.at) > new Date(original.items[0].stockAtReview.at)).toBe(true);
  // Waits for its own Send for RFQ, then the plan buys 30
  expect(reviewed.items[0].rfqSentAt || null).toBeNull();
  await B.ok.post(`/inventory/material-requisition/${reorder._id}/send-for-rfq`);
  const plan = await A.ok.get(`/inventory/material-requisition/${reorder._id}/rfq-plan`);
  expect(plan.items[0]).toMatchObject({ toRfq: 30 });
});

test('approved at once (reorder_mr_auto_approve): on the RFQ list for its own 30, nothing blocks it or says it was sent', async () => {
  const { A } = ctx;
  await fx.setting('reorder_mr_auto_approve', true, 'procurement');
  try {
    const { reorder } = await reorderAfterDebitNote();
    expect(reorder.mrStatus).toBe('approved');
    const line = reorder.items[0];
    ['stockAtReview', 'rfqSendPending', 'rfqSentAt'].forEach((field) => expect([field, line[field] ?? null]).toEqual([field, null]));
    const plan = await A.ok.get(`/inventory/material-requisition/${reorder._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 30, toRfq: 30 });
    expect(plan.items[0].sendAgain).toBeFalsy();
  } finally {
    await fx.models.InventorySettings.deleteMany({ settingKey: 'reorder_mr_auto_approve' });
  }
});

test('clean-up of older re-order MRs (scripts/fix-reorder-copied-history): clears only what came from the original', async () => {
  const { run } = require('../../scripts/fix-reorder-copied-history');
  const { reorder } = await reorderAfterDebitNote();
  const made = new Date(reorder.createdAt);
  const before = new Date(made.getTime() - 30 * 60 * 1000);
  const after = new Date(made.getTime() + 30 * 60 * 1000);
  // As the old code left it: the original line's review figures, Send for RFQ and a rejection, all older than the MR
  await MaterialRequisition.collection.updateOne({ _id: reorder._id }, { $set: {
    'items.0.stockAtReview': { available: 0, toRfq: 100, at: before },
    'items.0.rfqSentAt': before,
    'items.0.rfqSendPending': false,
    'items.0.rejectionLog': [{ action: 'rejected', reason: 'original', at: before }, { action: 'rejected', reason: 'own', at: after }],
  } });
  // Another re-order MR reviewed on its own (figures after it was made): never touched
  const { reorder: own } = await reorderAfterDebitNote();
  await ctx.B.ok.post(`/inventory/material-requisition/${own._id}/approve`, { comment: 'approved' });
  const ownBefore = (await MaterialRequisition.findById(own._id).lean()).items[0];

  const lines = [];
  const dry = await run({ write: false, log: (l) => lines.push(l) });
  expect(dry.changed.map((c) => c.requisitionNo)).toEqual([reorder.requisitionNo]);
  expect(lines.join('\n')).toMatch(/WOULD CLEAR .*To RFQ 100/);
  expect((await MaterialRequisition.findById(reorder._id).lean()).items[0].stockAtReview.toRfq).toBe(100); // dry run wrote nothing

  await run({ write: true, log: () => {} });
  const fixed = (await MaterialRequisition.findById(reorder._id).lean()).items[0];
  expect(fixed.stockAtReview).toBeUndefined();
  expect(fixed.rfqSentAt).toBeUndefined();
  expect(fixed.rfqSendPending).toBeUndefined();
  expect(fixed.rejectionLog.map((e) => e.reason)).toEqual(['own']);
  const ownAfter = (await MaterialRequisition.findById(own._id).lean()).items[0];
  expect(ownAfter.stockAtReview).toEqual(ownBefore.stockAtReview);
  expect((await run({ write: false, log: () => {} })).lines).toBe(0); // nothing left
});
