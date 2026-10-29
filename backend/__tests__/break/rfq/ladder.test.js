/**
 * BREAK 7: one long forward / backward ladder through the RFQ and the Quotation Review (review ON), checked after
 * EVERY step: expectConsistent, the MR plan (po / rfq / toRfq), the CS status, the RFQ lock and the award total.
 */
const K = require('./_kit');

const { idOf, day } = K;
const { VendorRFQ, QuotationReview, PurchaseOrder } = K.models;

beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(10 * 60 * 1000);
beforeEach(() => K.fresh({ review: true }));

test('send → quote → review → select → undo → split → undo → send back → v2 → split → PO → delete draft → PO → cancel → re-award → PO → close short → drop → new RFQ', async () => {
  const bin = await K.fx.location();
  const name = K.name('Ladder board');
  const mr = await K.mkMr([[name, 100]]);
  let rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, [[name, 100]], [K.s1, K.s2, K.s3]));
  let cs = null;

  const step = async (label, { plan, csStatus, locked, awarded }) => {
    await K.expectConsistent(label);
    const p = (await K.plan(mr))[name];
    expect({ label, ...p }).toMatchObject({ label, ...plan });
    const r = await VendorRFQ.findById(rfq._id).lean();
    const total = (r.awards || []).reduce((t, a) => t + a.quantity, 0);
    expect({ label, total: K.r6(total), within: total <= 100 + 1e-9 }).toEqual({ label, total: awarded, within: true });
    if (csStatus !== undefined) {
      const c = cs ? await QuotationReview.findById(cs._id).lean() : null;
      expect({ label, cs: c?.status || null, locked: !!r.quotationReviewLock }).toEqual({ label, cs: csStatus, locked });
    }
  };

  await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  rfq = await K.getRfq(rfq);
  await step('sent', { plan: { rfq: 100, po: 0, toRfq: 0 }, csStatus: null, locked: false, awarded: 0 });
  const q1 = await K.quote(rfq, K.s1, [[name, 100, 10]]);
  const q2 = await K.quote(rfq, K.s2, [[name, 100, 12]]);
  const t3 = await K.tokenOf(rfq, K.s3);
  expect((await K.portal.quote(t3, K.portalBody([[100, 11]]))).status).toBe(200);
  const q3 = (await K.models.VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: K.s3._id }).lean());
  await step('quoted', { plan: { rfq: 100 }, csStatus: null, locked: false, awarded: 0 });

  cs = await K.sendForReview(rfq);
  await step('in review', { plan: { rfq: 100 }, csStatus: 'pending_review', locked: true, awarded: 0 });
  await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
  await step('selected q1', { plan: { rfq: 100, po: 0 }, csStatus: 'selected', locked: true, awarded: 100 });
  await K.csOk('REV', cs, 'undo-selection', { reason: 'split instead' });
  await step('undone', { plan: { rfq: 100 }, csStatus: 'pending_review', locked: true, awarded: 0 });
  const split = { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(q2), quantity: 40 }], selectionReason: 'split' };
  await K.csOk('REV', cs, 'select', split);
  await step('split', { plan: { rfq: 100 }, csStatus: 'selected', locked: true, awarded: 100 });
  await K.csOk('REV', cs, 'undo-selection', { reason: 'ask for a better rate' });
  await K.csOk('REV', cs, 'send-back', { remark: 'negotiate Mill Two please' });
  await step('sent back', { plan: { rfq: 100 }, csStatus: 'returned', locked: false, awarded: 0 });
  await K.BUYER.ok.put(`/inventory/rfq/quote/${q2._id}`, { revision: 0, items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 100, unit: 'Nos', rate: 9, gstPercent: 0 }] });
  cs = await K.sendForReview(rfq);
  expect(cs.version).toBe(2);
  await step('v2', { plan: { rfq: 100 }, csStatus: 'pending_review', locked: true, awarded: 0 });

  await K.csOk('REV', cs, 'select', split);
  const sent = await K.csOk('REV', cs, 'send-for-po');
  expect(sent.purchaseOrders).toHaveLength(2);
  const poOf = (s) => sent.purchaseOrders.find((p) => idOf(p.supplier) === idOf(s));
  await step('2 drafts', { plan: { po: 100, rfq: 0, toRfq: 0 }, csStatus: 'sent_for_po', locked: false, awarded: 100 });

  await K.BUYER.ok.delete(`/inventory/purchase-order/${poOf(K.s2)._id}`, { reason: 'made by mistake' });
  await step('draft deleted', { plan: { po: 60, rfq: 40 }, csStatus: 'selected', locked: true, awarded: 100 });
  const again = await K.csOk('REV', cs, 'send-for-po');
  expect(again.purchaseOrders).toHaveLength(1);
  const po2 = again.purchaseOrders[0];
  await step('draft again', { plan: { po: 100, rfq: 0 }, csStatus: 'sent_for_po', locked: false, awarded: 100 });

  await K.sendPo(poOf(K.s1)._id);
  await K.sendPo(po2._id);
  await K.BUYER.ok.post(`/inventory/purchase-order/${po2._id}/cancel`, { reason: 'Mill Two backed out' });
  await step('PO 2 cancelled', { plan: { po: 60, rfq: 40, toRfq: 0 }, csStatus: 'sent_for_po', locked: false, awarded: 100 });

  K.refused(await K.csPost('REV', cs, 'reaward', { purchaseOrderId: idOf(po2._id), quoteId: idOf(q2), reason: 'same supplier' }));
  await K.csOk('REV', cs, 'reaward', { purchaseOrderId: idOf(po2._id), quoteId: idOf(q3._id), reason: 'Mill Three takes the 40' });
  await step('re-awarded', { plan: { po: 60, rfq: 40 }, csStatus: 'selected', locked: true, awarded: 100 });
  const third = await K.csOk('REV', cs, 'send-for-po');
  const po3 = third.purchaseOrders[0];
  expect(idOf(po3.supplier)).toBe(idOf(K.s3));
  expect((await PurchaseOrder.findById(po3._id).lean()).items[0].rate).toBe(11);
  await K.sendPo(po3._id);
  await step('PO 3', { plan: { po: 100, rfq: 0 }, csStatus: 'sent_for_po', locked: false, awarded: 100 });

  const g = await K.SUPER.ok.post('/inventory/grn', { purchaseOrder: idOf(po3._id), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 20, storageLocation: idOf(bin), batchNumber: 'LAD-1' }] });
  await K.SUPER.ok.post(`/inventory/grn/${g._id}/submit-qc`);
  await K.SUPER.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20 }] });
  const lineId = idOf((await K.SUPER.ok.get(`/inventory/purchase-order/${po3._id}`)).items[0]._id);
  await K.SUPER.ok.post(`/inventory/purchase-order/${po3._id}/short-close`, { lines: [{ poItemId: lineId, qty: 20 }], reason: 'Mill Three short' });
  await step('closed short 20', { plan: { po: 80, rfq: 20, toRfq: 0 }, csStatus: 'sent_for_po', locked: false, awarded: 100 });

  await K.csOk('REV', cs, 'drop-award', { purchaseOrderId: idOf(po3._id), reason: 'buy the 20 elsewhere' });
  await step('dropped', { plan: { po: 80, rfq: 0, toRfq: 20 }, csStatus: 'sent_for_po', locked: false, awarded: 80 });
  K.refused(await K.csPost('REV', cs, 'drop-award', { purchaseOrderId: idOf(po3._id), reason: 'drop again now' }));

  const next = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, [[name, 20]], [K.s2]));
  K.refused(await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[name, 1]], [K.s1])), /only 0/);
  rfq = await K.getRfq(next);
  await step('new RFQ for the 20', { plan: { po: 80, rfq: 20, toRfq: 0 }, awarded: 0 });
});
