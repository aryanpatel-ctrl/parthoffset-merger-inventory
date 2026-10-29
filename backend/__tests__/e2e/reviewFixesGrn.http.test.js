/**
 * GRN / purchase return / stock fixes from the 2026-10-29 review of the merge (each case failed before the fix):
 *   1. cancelling a posted GRN whose CANCELLED return had been reviewed is refused (scrap closed the PO short), and
 *      the give-back on a GRN cancel returns a review's scrapClosedQty too, whatever the return's disposition
 *   2. rejected goods always go to quarantine batch "QC-<GRN no>": two receipts of one supplier batch never share a
 *      quarantine row (kept goods leave at their own receipt's rate)
 *   3. a return is not cancelled when a retest started between its check and its write
 *   4. cancelling a posted GRN / stock adjustment needs the post right on the status read in the transaction (posted
 *      by someone else after the route ran)
 *   5. amending a no-QC GRN keeps "no QC" only for a user with grn_skip_qc
 *   6. the stock summary KPI counts usable stock only (quarantine / expired rows left out)
 *   7. the GRN pre-save keeps accepted 0.1 (0.1 + 0.2 is not 0.3) and money in paise
 *   8. GRN stats count "today" from India midnight, not the server's
 */
const { setup, ctx, rejectedDelivery, receive, quarantine, rowAt, inQuarantine, usable, poLine, prOf, line, day, idOf, fx } = require('../helpers/inbound');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const withTransaction = require('../../core/utils/withTransaction');
const returnFlow = require('../../modules/inventory/services/purchaseReturnFlow.service');
const grnService = require('../../modules/inventory/services/grn.service');
const stockAdjustmentService = require('../../modules/inventory/services/stockAdjustment.service');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');

setup();
const { InventoryStock, InventoryTransaction, PurchaseReturn, PurchaseOrder, GRN } = fx.models;
const users = {};
let seq = 0;
const name = (t) => { seq += 1; return `${t} ${seq}`; };

beforeAll(async () => {
  users.boss = await makeUser({ name: 'Boss', superAdmin: true });
  // Records receipts and cancels them, never posts to stock
  users.clerk = await makeUser({ name: 'Clerk', permissions: ['grn_read', 'grn_create', 'grn_update', 'stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update'] });
  // Inspector without the post right: QC done, the GRN waits "not posted"
  users.inspector = await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] });
});

/** Approved advance MR -> PO for `itemName` at `rate`, sent */
const orderFor = async (itemName, quantity, rate) => {
  const { A, B, supplier } = ctx;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};

const review = (pr, part, note = 'Checked with production for the test') => ctx.B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note, lines: line(pr, part) });

describe('1. GRN cancel after its return was reviewed and cancelled', () => {
  test('review scraps 5, the return is cancelled: the GRN cancel is refused and nothing moves', async () => {
    const { A, B } = ctx;
    const { grn, pr, po, itemName, batch } = await rejectedDelivery({ quantity: 100, rejected: 20 });
    await review(pr, { scrap: 5 });
    expect((await prOf(pr)).items[0].scrapClosedQty).toBe(5);
    await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Rest is soaked too', disposition: 'scrapped' });
    const before = await poLine(po);
    expect({ received: before.receivedQty, shortClosed: before.shortClosedQty }).toEqual({ received: 80, shortClosed: 20 });

    const res = await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery note' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already reviewed/);
    const after = await poLine(po);
    expect({ grn: (await A.ok.get(`/inventory/grn/${grn._id}`)).grnStatus, received: after.receivedQty, shortClosed: after.shortClosedQty, usable: await usable(itemName, batch) })
      .toEqual({ grn: 'posted', received: 80, shortClosed: 20, usable: 80 });
    await expectConsistent('1: GRN cancel refused');
  });

  test('the give-back returns the review scrap (scrapClosedQty) for a return cancelled as scrapped and as kept', async () => {
    const { B } = ctx;
    const scrapped = await rejectedDelivery({ quantity: 100, rejected: 20 });
    await review(scrapped.pr, { scrap: 5 });
    await B.ok.post(`/inventory/purchase-return/${scrapped.pr._id}/cancel`, { reason: 'Rest is soaked too', disposition: 'scrapped' });
    const kept = await rejectedDelivery({ quantity: 100, rejected: 20 });
    await review(kept.pr, { scrap: 5 });
    await B.ok.post(`/inventory/purchase-return/${kept.pr._id}/cancel`, { reason: 'Production will use the rest', disposition: 'kept' });
    expect([(await poLine(scrapped.po)).shortClosedQty, (await poLine(kept.po)).shortClosedQty]).toEqual([20, 5]);

    // Called the way cancelPosted calls it (the GRN cancel itself is refused, test above)
    const restored = await withTransaction(async (session) => {
      const out = [];
      for (const d of [scrapped, kept]) {
        // eslint-disable-next-line no-await-in-loop
        out.push((await returnFlow.reverseScrapShortClose(d.grn._id, fx.userId(), session)).reduce((t, r) => t + r.quantity, 0));
        // eslint-disable-next-line no-await-in-loop
        await require('../../modules/inventory/services/purchaseOrder.service').recomputeMrsOf(await PurchaseOrder.findById(d.po._id).session(session), session);
      }
      return out;
    });
    // Scrapped: 15 closed by the cancel + 5 by the review; kept: the review's 5 (was 0: only disposition scrap was read)
    expect(restored).toEqual([20, 5]);
    expect([(await poLine(scrapped.po)).shortClosedQty, (await poLine(kept.po)).shortClosedQty]).toEqual([0, 0]);
    const lines = (await PurchaseReturn.find({ _id: { $in: [scrapped.pr._id, kept.pr._id] } }).lean()).map((p) => [p.items[0].shortClosedQty, p.items[0].scrapClosedQty]);
    expect(lines).toEqual([[0, 0], [0, 0]]);
  });
});

describe('2. quarantine batch is always QC-<GRN no>', () => {
  test('two receipts of the same supplier batch at ₹100 and ₹120: two quarantine rows; keeping the first leaves at ₹100', async () => {
    const itemName = name('Same lot board');
    const poA = await orderFor(itemName, 20, 100);
    const poB = await orderFor(itemName, 20, 120);
    const grnA = await receive(poA, 20, 10, 'LOT-7');
    const grnB = await receive(poB, 20, 10, 'LOT-7');
    const q = (await quarantine())._id;
    expect(grnA.items[0]).toMatchObject({ batchNumber: 'LOT-7', quarantineBatch: `QC-${grnA.grnNumber}` });
    expect(await rowAt(itemName, q, 'LOT-7')).toBeNull();
    expect([(await rowAt(itemName, q, `QC-${grnA.grnNumber}`)).rate, (await rowAt(itemName, q, `QC-${grnB.grnNumber}`)).rate]).toEqual([100, 120]);
    // The Quarantine page shows the supplier lot next to each receipt's row
    const page = await ctx.A.ok.get('/inventory/stock/quarantine');
    const listed = (Array.isArray(page) ? page : page.rows || []).filter((r) => r.itemName === itemName);
    expect(listed.map((r) => [r.batchNumber, r.supplierLot]).sort()).toEqual([[`QC-${grnA.grnNumber}`, 'LOT-7'], [`QC-${grnB.grnNumber}`, 'LOT-7']].sort());

    const prA = await prOf(grnA.purchaseReturn);
    await review(prA, { keep: 10 });
    const keptIn = await InventoryTransaction.findOne({ referenceType: 'GRN', referenceId: grnA._id, movementType: 'from_quarantine', quantity: { $gt: 0 } }).lean();
    expect({ qty: keptIn.quantity, rate: keptIn.rate, batch: keptIn.batchNumber }).toEqual({ qty: 10, rate: 100, batch: 'LOT-7' });
    expect([await inQuarantine(itemName, `QC-${grnA.grnNumber}`), await inQuarantine(itemName, `QC-${grnB.grnNumber}`)]).toEqual([0, 10]);
    await expectConsistent('2: kept at its own rate');
  });
});

describe('3. return cancel while a retest starts', () => {
  test('a review sends 5 to retest between the check and the write: the cancel is refused, the retest stays held', async () => {
    const { B } = ctx;
    const { pr, grn, itemName } = await rejectedDelivery({ quantity: 100, rejected: 20 });
    const realUpdate = PurchaseReturn.updateOne.bind(PurchaseReturn);
    let injected = false;
    const spy = jest.spyOn(PurchaseReturn, 'updateOne').mockImplementation((filter, update, options) => {
      if (injected || update?.$set?.returnStatus !== 'cancelled') return realUpdate(filter, update, options);
      injected = true;
      // Another manager's review commits after cancel() checked the return and before its write
      return returnFlow.reviewRejected(pr._id, users.boss._id, { lines: line(pr, { retest: 5 }), note: 'Recheck the GSM on five' })
        .then(() => realUpdate(filter, update, options));
    });
    let res;
    try {
      res = await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Rest is soaked too', disposition: 'scrapped' });
    } finally {
      spy.mockRestore();
    }
    expect(injected).toBe(true);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/retest/);
    const now = await prOf(pr);
    expect({ status: now.returnStatus, retest: now.items[0].retestQty, toReturn: now.items[0].returnQty }).toEqual({ status: pr.returnStatus, retest: 5, toReturn: 15 });
    expect(await inQuarantine(itemName, `QC-${grn.grnNumber}`)).toBe(20);
    await expectConsistent('3: cancel refused during retest');
  });
});

describe('4. the post right is decided on the status the service reads', () => {
  test('GRN posted by someone else after the route ran: a user without grn_post cannot reverse it', async () => {
    const { A } = ctx;
    const po = await orderFor(name('Race board'), 50, 10);
    const draft = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: idOf(ctx.bin), batchNumber: 'RB1' }] });
    await A.ok.post(`/inventory/grn/${draft._id}/submit-qc`);
    // QC by an inspector who may not post: the GRN waits, not posted
    await api(users.inspector).ok.post(`/inventory/grn/${draft._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 0 }] });
    expect((await A.ok.get(`/inventory/grn/${draft._id}`)).grnStatus).toBe('qc_passed');

    const realCancel = grnService.cancel.bind(grnService);
    const spy = jest.spyOn(grnService, 'cancel').mockImplementationOnce(async (...args) => {
      await grnService.postToInventory(draft._id, users.boss._id); // the boss posts it meanwhile
      return realCancel(...args);
    });
    let res;
    try {
      res = await api(users.clerk).post(`/inventory/grn/${draft._id}/cancel`, { reason: 'wrong delivery note' });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/post to stock/);
    const grn = await A.ok.get(`/inventory/grn/${draft._id}`);
    expect({ status: grn.grnStatus, usable: await usable(grn.items[0].itemName, 'RB1') }).toEqual({ status: 'posted', usable: 50 });
    await expectConsistent('4: GRN cancel refused');
  });

  test('stock adjustment posted after the route ran: a user without stockAdjustment_post cannot reverse it', async () => {
    const { A } = ctx;
    const itemName = name('Race glue');
    const { stock } = await withTransaction((s) => postStockMovement({
      itemType: 'other', itemName, location: ctx.bin._id, batchNumber: 'RG1', unit: 'Kg', qty: 100, rate: 10, transactionType: 'opening',
      referenceType: 'Opening', referenceNumber: 'test opening', idempotencyKey: `test-opening-${itemName}`, userId: fx.userId(),
    }, s));
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'increase', reasonCode: 'found', reasonDescription: 'drums found behind the rack', items: [{ itemType: 'other', itemName, inventoryStock: String(stock._id), location: String(ctx.bin._id), batchNumber: 'RG1', unit: 'Kg', adjustmentQty: 5 }] });
    const submitted = await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    if (submitted.adjustmentStatus === 'pending_approval') await ctx.B.ok.post(`/inventory/adjustments/${adj._id}/approve`);

    const realCancel = stockAdjustmentService.cancel.bind(stockAdjustmentService);
    const spy = jest.spyOn(stockAdjustmentService, 'cancel').mockImplementationOnce(async (...args) => {
      await stockAdjustmentService.postToInventory(adj._id, users.boss._id); // posted by someone else meanwhile
      return realCancel(...args);
    });
    let res;
    try {
      res = await api(users.clerk).post(`/inventory/adjustments/${adj._id}/cancel`, { reason: 'counted twice' });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(403);
    expect({ status: (await A.ok.get(`/inventory/adjustments/${adj._id}`)).adjustmentStatus, qty: (await InventoryStock.findById(stock._id).lean()).quantity })
      .toEqual({ status: 'posted', qty: 105 });
    await expectConsistent('4: adjustment cancel refused');
  });
});

describe('5. amending a GRN received without QC', () => {
  test('the amendment needs QC again unless the user amending holds grn_skip_qc', async () => {
    const boss = api(users.boss);
    const clerk = api(users.clerk);
    const po = await orderFor(name('No QC board'), 100, 10);
    const noQcDraft = () => boss.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), qualityCheckRequired: false, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: idOf(ctx.bin), batchNumber: 'NQ1' }] });

    const first = await noQcDraft();
    expect(first.qualityCheckRequired).toBe(false);
    await clerk.ok.post(`/inventory/grn/${first._id}/cancel`, { reason: 'typed on the wrong PO line' }); // not posted: grn_update is enough
    const byClerk = await clerk.ok.post(`/inventory/grn/${first._id}/amend`);
    expect(byClerk.qualityCheckRequired).toBe(true);
    const skip = await boss.post(`/inventory/grn/${byClerk._id}/skip-qc`);
    expect({ status: skip.status, message: skip.body.message }).toEqual({ status: 400, message: expect.stringMatching(/needs a quality check/) });

    const second = await noQcDraft();
    await boss.ok.post(`/inventory/grn/${second._id}/cancel`, { reason: 'typed on the wrong PO line' });
    expect((await boss.ok.post(`/inventory/grn/${second._id}/amend`)).qualityCheckRequired).toBe(false);
  });
});

describe('6. stock summary KPI counts usable stock only', () => {
  test('quarantine-only and expired-only items are out of stock; quarantine never lifts an item above its minimum', async () => {
    const boss = api(users.boss);
    const q = await require('../../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
    const put = (itemName, location, qty, batch) => withTransaction((s) => postStockMovement({
      itemType: 'other', itemName, location: location._id, batchNumber: batch, unit: 'Kg', qty, rate: 10, transactionType: 'opening',
      referenceType: 'Opening', referenceNumber: 'test opening', idempotencyKey: `test-opening-${itemName}-${batch}`, userId: fx.userId(),
      ...(batch === 'EXP' ? { expiryDate: new Date(`${day(30)}T00:00:00.000Z`) } : {}),
    }, s));
    const before = await boss.ok.get('/inventory/stock/summary');

    await put(name('KPI held only'), q, 50, 'H1');
    const expired = name('KPI expired only');
    await put(expired, ctx.bin, 30, 'EXP');
    await InventoryStock.updateOne({ itemName: expired }, { $set: { expiryDate: new Date(`${day(-2)}T00:00:00.000Z`) } });
    const low = name('KPI low with quarantine');
    await put(low, ctx.bin, 5, 'L1');
    await put(low, q, 100, 'L1Q');
    await InventoryStock.updateMany({ itemName: low }, { $set: { minLevel: 10 } });

    const after = await boss.ok.get('/inventory/stock/summary');
    expect({ items: after.totalItems - before.totalItems, out: after.outOfStockCount - before.outOfStockCount, low: after.lowStockCount - before.lowStockCount })
      .toEqual({ items: 1, out: 2, low: 1 });
  });
});

describe('7. GRN pre-save: quantity tolerance and paise', () => {
  test('received 0.3, rejected 0.2: accepted stays 0.1 at posting and the amount is ₹1.01 (0.1 × 10.11)', async () => {
    const { A, B } = ctx;
    const po = await orderFor(name('Fine powder'), 0.3, 10.11);
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 0.3, storageLocation: idOf(ctx.bin), batchNumber: 'FP1' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 0.1, rejectedQty: 0.2, rejectionReasonCode: 'physical_damage' }] });
    const saved = await GRN.findById(grn._id).lean();
    expect({ status: saved.grnStatus, accepted: saved.items[0].acceptedQty, amount: saved.items[0].amount, subtotal: saved.subtotal, total: saved.totalAmount })
      .toEqual({ status: 'posted', accepted: 0.1, amount: 1.01, subtotal: 1.01, total: 1.01 });
    expect((await poLine(po)).receivedQty).toBe(0.1);
    await expectConsistent('7: posted at QC precision');
  });
});

describe('8. GRN stats: today in India', () => {
  test('a GRN made a minute after India midnight is today; one a minute before is not (server on UTC)', async () => {
    const { startOfIstDay, todayIst } = require('../../modules/inventory/services/stockDates');
    const start = startOfIstDay(todayIst());
    const ids = [];
    // The servers run on UTC (this machine may be on IST, and Jest gives the test its own copy of process.env, so TZ
    // cannot be switched here): the local-time Date methods a "server midnight" uses act as UTC during the calls
    const asUtc = [['setHours', 'setUTCHours'], ['getDate', 'getUTCDate'], ['setDate', 'setUTCDate']]
      .map(([local, utc]) => jest.spyOn(Date.prototype, local).mockImplementation(function asUtcMethod(...args) { return Date.prototype[utc].apply(this, args); }));
    try {
      const before = (await api(users.boss).ok.get('/inventory/grn/stats')).todayCount;
      for (const [no, at] of [['IST-TODAY', start.getTime() + 60e3], ['IST-YESTERDAY', start.getTime() - 60e3]]) {
        // eslint-disable-next-line no-await-in-loop
        const r = await GRN.collection.insertOne({ grnNumber: `${no}-${seq}`, status: 1, grnStatus: 'cancelled', docstatus: 2, items: [], createdAt: new Date(at), updatedAt: new Date(at) });
        ids.push(r.insertedId);
      }
      const after = (await api(users.boss).ok.get('/inventory/grn/stats')).todayCount;
      expect(after - before).toBe(1);
    } finally {
      asUtc.forEach((s) => s.mockRestore());
      await GRN.collection.deleteMany({ _id: { $in: ids } });
    }
  });
});
