/**
 * Flow-safety fixes from the 2026-10-26 review (each case failed before the fix):
 *   B1. whole-MR Approve / Reject decide on the review step the page loaded: another approver's hold since refuses them
 *   B2. a PO typed by hand cannot buy an MR line that waits for the approver's Send for RFQ again
 *   B3. return quantities at QC's precision (0.074): nothing stranded in quarantine, a replacement closes the return,
 *       a debit note closes the PO line exactly
 *   B4. an auto-approved adjustment that is now above the approval limit goes for approval instead of posting
 *   B5. re-award never goes back to a supplier whose earlier PO on the RFQ was cancelled
 *   B6. a debit note whose re-order MR was rejected in Review can be cancelled (the MR stays rejected)
 *   B7. kept goods leave quarantine at their own receipt's rate (two receipts, two rates, no batch)
 *   B8. GRN after QC: a return cancelled as kept counts as kept; "Into stock" shows goods kept after a full rejection
 */
const { setup, ctx, rejectedDelivery, receive, quarantine, rowAt, inQuarantine, poLine, prOf, day, idOf, fx } = require('../helpers/inbound');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

setup();
const { InventoryStock } = fx.models;
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');
let seq = 0;
/** Opening stock through the stock ledger (the shared invariants check every row against its ledger rows) */
const opening = (fields) => postStockMovement({
  itemType: 'other', unit: 'Kg', transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'test opening',
  idempotencyKey: `test-opening-${fields.itemName}-${fields.batchNumber}`, userId: fx.userId(), ...fields,
});
const name = (t) => { seq += 1; return `${t} ${seq}`; };

describe('B1. whole-MR decisions on a stale page', () => {
  test('approve / reject with the version the page loaded are refused after someone else held the items', async () => {
    const { A, B } = ctx;
    const item = name('Stale tape');
    const mr = await A.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10),
      items: [{ itemType: 'other', itemName: item, quantity: 5, unit: 'Kg' }],
    });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    // The second approver's page loaded at version 0; the first approver holds the item meanwhile
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'hold' }], reviewVersion: 0 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('under_review');
    const C = ctx.C || (ctx.C = require('../helpers/http').api(await require('../helpers/http').makeUser({ name: 'Approver two', superAdmin: true })));
    const approve = await C.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'all fine', reviewVersion: 0 });
    expect(approve.status).toBe(400);
    const reject = await C.post(`/inventory/material-requisition/${mr._id}/reject`, { reason: 'not needed this month', reviewVersion: 0 });
    expect(reject.status).toBe(400);
    const still = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    expect({ status: still.mrStatus, decision: still.items[0].review.decision }).toEqual({ status: 'under_review', decision: 'hold' });
    // On the page as it is now (version 1) the decision goes through
    await C.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'released and approved', reviewVersion: 1 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('approved');
  });
});

describe('B2. a PO typed by hand respects "Send for RFQ again"', () => {
  test('stock covered the line at approval, then expired: RFQ plan says send again, and the manual PO is refused', async () => {
    const { A, B, bin, supplier } = ctx;
    const item = name('Expiring ink');
    await opening({ itemName: item, location: bin._id, qty: 100, rate: 3, batchNumber: 'EXP-1', expiryDate: new Date(`${day(20)}T00:00:00.000Z`) });
    const { JobCardGenerate } = require('../../modules/process_approval/models');
    const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: item, quantity: 60, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'covered by stock' });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].rfqSendPending).toBe(false);
    // The lot expires: the line now needs buying, and waits for the approver's Send again
    await InventoryStock.updateOne({ itemName: item }, { $set: { expiryDate: new Date(`${day(-2)}T00:00:00.000Z`) } });
    const p = (await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`)).items[0];
    expect({ toBuy: p.toBuy, toRfq: p.toRfq, sendAgain: p.sendAgain }).toEqual({ toBuy: 60, toRfq: 0, sendAgain: true });
    const po = await A.post('/inventory/purchase-order', {
      supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: item, quantity: 60, unit: 'Kg', rate: 2, mrItemIndex: 0 }],
    });
    expect(po.status).toBe(400);
    expect(po.body.message).toMatch(/sends it for RFQ again in Inventory › Review first/);
  });
});

describe('B3. return quantities at QC precision', () => {
  test('debit note: 0.074 Kg debited and closed exactly; dispatch empties the quarantine row', async () => {
    const { A, B } = ctx;
    const { itemName, po, pr, qBatch } = await rejectedDelivery({ quantity: 10, rejected: 0.074 });
    expect(pr.items[0].returnQty).toBe(0.074);
    await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
    await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    expect(await poLine(po)).toMatchObject({ shortClosedQty: 0.074, pendingQty: 0 });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('closed');
    await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: day(0), dispatchChallanNo: 'DC-1' });
    // The receipt's own quarantine row (QC-<GRN no>)
    expect((await rowAt(itemName, (await quarantine())._id, qBatch)).quantity).toBe(0);
    await expectConsistent('B3 debit note');
  });

  test('replacement: re-sent 0.074 Kg closes the return', async () => {
    const { A, B } = ctx;
    const { po, pr } = await rejectedDelivery({ quantity: 10, rejected: 0.074 });
    await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
    await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
    await receive(po, 0.074, 0, 'REPL-074');
    const after = await prOf(pr);
    expect({ replaced: after.items[0].replacedQty, status: after.returnStatus }).toEqual({ replaced: 0.074, status: 'replacement_received' });
    await expectConsistent('B3 replacement');
  });
});

describe('B4. adjustment approval limit at posting', () => {
  test('a ₹0 write-off auto-approved at submit goes for approval when the stock is worth ₹50,000 at posting', async () => {
    const { A, B, bin } = ctx;
    const item = name('Adj glue');
    const made = await A.ok.post('/inventory/adjustments', {
      adjustmentType: 'write_off', reasonCode: 'damaged', reasonDescription: 'drums leaked',
      items: [{ itemType: 'other', itemName: item, location: idOf(bin), batchNumber: 'ADJ-B4', unit: 'Kg', adjustmentQty: -100, rate: 0 }],
    });
    const id = made._id || made.data?._id;
    const submitted = await A.ok.post(`/inventory/adjustments/${id}/submit`);
    expect(submitted.adjustmentStatus).toBe('approved');
    // The batch arrives worth ₹500 / Kg before the write-off is posted
    await opening({ itemName: item, location: bin._id, batchNumber: 'ADJ-B4', qty: 100, rate: 500 });
    const post = await A.post(`/inventory/adjustments/${id}/post`);
    expect(post.status).toBe(400);
    expect(post.body.message).toMatch(/now worth ₹50,000 .* above the ₹10,000 approval limit: it was not posted and is sent for approval/);
    const waiting = await A.ok.get(`/inventory/adjustments/${id}`);
    expect({ status: waiting.adjustmentStatus, requiresApproval: waiting.requiresApproval }).toEqual({ status: 'pending_approval', requiresApproval: true });
    expect((await InventoryStock.findOne({ itemName: item }).lean()).quantity).toBe(100);
    // Approved by someone else, it posts
    await B.ok.post(`/inventory/adjustments/${id}/approve`);
    await A.ok.post(`/inventory/adjustments/${id}/post`);
    expect((await InventoryStock.findOne({ itemName: item }).lean()).quantity).toBe(0);
  });
});

describe('B5. re-award never returns to a supplier that already failed on the RFQ', () => {
  test('A cancelled → B cancelled: A is not offered and is refused; C is accepted', async () => {
    const { A, B } = ctx;
    const item = name('Reaward board');
    const sup = (n) => Supplier.create({ supplierName: `${item} ${n}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] });
    const [sA, sB, sC] = [await sup('A'), await sup('B'), await sup('C')];
    const mr = await A.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10),
      items: [{ itemType: 'other', itemName: item, quantity: 50, unit: 'Nos' }],
    });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [sA, sB, sC].map((s) => ({ supplier: idOf(s) })), items: [{ itemType: 'other', itemName: item, quantity: 50, unit: 'Nos', mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const q = async (s, rate) => (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: item, quotedQty: 50, unit: 'Nos', rate }] })).quote;
    const [qA, qB, qC] = [await q(sA, 10), await q(sB, 11), await q(sC, 12)];
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) });
    const sendAndCancel = async () => {
      const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
      await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
      await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier cannot deliver' });
      return po;
    };
    const poA = await sendAndCancel();
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poA), quoteId: idOf(qB), reason: 'runner up takes it' });
    const poB = await sendAndCancel();
    const options = await A.ok.get(`/inventory/rfq/${rfq._id}/fallback-options`, { purchaseOrderId: idOf(poB) });
    expect(options.options.map((o) => idOf(o.quoteId))).toEqual([idOf(qC)]);
    const back = await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poB), quoteId: idOf(qA), reason: 'try A again' });
    expect(back.status).toBe(400);
    expect(back.body.message).toMatch(/purchase order on this RFQ was cancelled/);
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(poB), quoteId: idOf(qC), reason: 'third supplier' });
    await expectConsistent('B5');
  });
});

describe('B6. debit note cancel after its re-order MR was rejected', () => {
  test('the dispute is accepted: the debit note cancels, the rejected MR stays rejected', async () => {
    const { A, B } = ctx;
    const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 20 });
    await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
    await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const decided = await prOf(pr);
    const reorderId = idOf(decided.urgentRequisition);
    const reorder = await A.ok.get(`/inventory/material-requisition/${reorderId}`);
    expect(reorder.mrStatus).toBe('pending_approval');
    await B.ok.post(`/inventory/material-requisition/${reorderId}/reject`, { reason: 'job no longer needs the board' });
    const dnId = idOf(decided.debitNote);
    await A.ok.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier says the goods were fine' }).catch(() => null);
    const cancel = await A.post(`/inventory/debit-note/${dnId}/cancel`, { reason: 'supplier proved the goods were fine' });
    expect(cancel.status).toBe(200);
    expect((await A.ok.get(`/inventory/material-requisition/${reorderId}`)).mrStatus).toBe('rejected');
    expect((await prOf(pr)).returnStatus).toBe('sent_to_vendor');
    expect((await poLine(po)).shortClosedQty).toBe(0);
    await expectConsistent('B6');
  });
});

describe('B7. kept goods leave quarantine at their own receipt\'s rate', () => {
  test('two receipts without a batch (₹10 and ₹20): keeping the first one\'s 10 Kg brings ₹100 into stock', async () => {
    const { B } = ctx;
    const first = await rejectedDelivery({ quantity: 50, rejected: 10, rate: 10, batch: '' });
    const second = await rejectedDelivery({ quantity: 50, rejected: 10, rate: 20, batch: '' });
    // Each receipt's rejected goods in their own quarantine row
    const q = (await quarantine())._id;
    expect((await rowAt(first.itemName, q, `QC-${first.grn.grnNumber}`)).rate).toBe(10);
    expect((await rowAt(second.itemName, q, `QC-${second.grn.grnNumber}`)).rate).toBe(20);
    await B.ok.post(`/inventory/purchase-return/${first.pr._id}/review`, { note: 'usable after all', lines: [{ lineId: idOf(first.pr.items[0]._id), keep: 10 }] });
    const g = await ctx.A.ok.get(`/inventory/grn/${first.grn._id}`);
    expect(g.afterQc.releasedValue.total).toBe(100);
    expect(await inQuarantine(first.itemName, `QC-${first.grn.grnNumber}`)).toBe(0);
    await expectConsistent('B7');
  });
});

describe('B8. GRN after QC', () => {
  test('a return cancelled as kept: the line says kept, nothing in quarantine, 100 of 100 in stock', async () => {
    const { A, B } = ctx;
    const { grn, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
    await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
    const g = await A.ok.get(`/inventory/grn/${grn._id}`);
    expect(g.afterQc.lines[0]).toMatchObject({ inStockQty: 100, open: false });
    expect(g.afterQc.lines[0].text).toBe('30 Kg kept, use as is (in stock)');
    expect(g.afterQc.summary).toMatch(/In stock from this receipt: 100 of 100 Kg\./);
  });

  test('everything rejected, then kept on review: the receipt still shows what came into stock', async () => {
    const { A, B } = ctx;
    const { grn, pr } = await rejectedDelivery({ quantity: 20, rejected: 20 });
    await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'usable after all', lines: [{ lineId: idOf(pr.items[0]._id), keep: 20 }] });
    const g = await A.ok.get(`/inventory/grn/${grn._id}`);
    expect(g.stockValue).toBeFalsy();
    expect(g.afterQc.releasedValue.total).toBe(200);
  });
});

