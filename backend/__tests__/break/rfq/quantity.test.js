/**
 * BREAK 6: quantity integrity between MR plan (need / rfq / onOrder / toRfq), RFQ lines, awards, POs and the frozen CS.
 */
const K = require('./_kit');

const { idOf, day } = K;
const { VendorRFQ, QuotationReview } = K.models;

beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

const expectPlan = async (mr, name, figures, label) => {
  const p = (await K.plan(mr))[name];
  expect({ label, ...p }).toMatchObject({ label, ...figures });
  await K.expectConsistent(label);
};
const receive = async (po, qty, bin, batch) => {
  const g = await K.SUPER.ok.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), batchNumber: batch }] });
  await K.SUPER.ok.post(`/inventory/grn/${g._id}/submit-qc`);
  await K.SUPER.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
};

describe('review OFF', () => {
  beforeEach(() => K.fresh({ review: false }));

  test('RFQ > MR need refused; same line twice adding up over the need refused; exact fit accepted', async () => {
    const L = [[K.name('Board'), 100]];
    const mr = await K.mkMr(L);
    K.refused(await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 101]], [K.s1])), /only 100/);
    K.refused(await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 60], [L[0][0], 41]], [K.s1])), /only 100/);
    await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 60], [L[0][0], 40]], [K.s1]));
    await expectPlan(mr, L[0][0], { need: 100, rfq: 100, toRfq: 0 }, 'exact fit');
    K.refused(await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 0.001]], [K.s2])));
  });

  test('combined RFQ line for two MRs: cancelling / closing one MR while the RFQ is open is refused (or the RFQ follows)', async () => {
    const name = K.name('Board');
    const mr1 = await K.mkMr([[name, 100]]);
    const mr2 = await K.mkMr([[name, 50]]);
    const rfq = await K.BUYER.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(K.s1) }], items: [{ itemType: 'other', itemName: name, quantity: 150, unit: 'Nos', sources: [{ materialRequisition: idOf(mr1), mrItemIndex: 0, quantity: 100 }, { materialRequisition: idOf(mr2), mrItemIndex: 0, quantity: 50 }] }] });
    await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const cancel = await K.SUPER.post(`/inventory/material-requisition/${mr2._id}/cancel`, { reason: 'job dropped' });
    const close = await K.SUPER.post(`/inventory/material-requisition/${mr1._id}/close`, { reason: 'job needs no more' });
    expect({ cancel: cancel.status, close: close.status }).toEqual({ cancel: 400, close: 400 });
    await K.expectConsistent('combined MR cancel');
  });

  test('split award above the line, above the quote, the same quote twice: refused; partial award leaves the rest to RFQ again', async () => {
    const { mr, rfq, lines: [[name]], quotes: [q1, q2] } = await K.rfqWithQuotes({ quotes: [{ s: 's1', rates: [10], qty: [80] }, { s: 's2', rates: [12] }] });
    const sel = (awards) => K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards });
    K.refused(await sel([{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 60 }, { rfqItemIndex: 0, quoteId: idOf(q2), quantity: 41 }]), /add up to 101/);
    K.refused(await sel([{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 81 }]), /quoted 80/);
    K.refused(await sel([{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 30 }, { rfqItemIndex: 0, quoteId: idOf(q1), quantity: 30 }]), /twice/);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 60 }] });
    await expectPlan(mr, name, { need: 100, rfq: 60, toRfq: 40 }, 'partial award');
    const second = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, [[name, 40]], [K.s3]));
    await expectPlan(mr, name, { rfq: 100, toRfq: 0 }, 'rest on a 2nd RFQ');
    // Undo on the first RFQ: it reopens only for what the MR still needs (60), never the full 100
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'choose again please' });
    await expectPlan(mr, name, { rfq: 100, toRfq: 0 }, 'undo after the 2nd RFQ');
    const total = (await VendorRFQ.find({ materialRequisition: mr._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } }).lean()).reduce((t, r) => t + r.items.reduce((s, i) => s + i.quantity, 0), 0);
    expect(total).toBeLessThanOrEqual(100);
    expect(idOf(second._id)).toBeTruthy();
  });

  test('a dust award (1e-12 Nos) is refused: it would close the RFQ and reject every other quotation for nothing', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const res = await K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 1e-12 }] });
    const after = await K.getRfq(rfq);
    expect({ status: res.status, rfqStatus: after.rfqStatus }).toEqual({ status: 400, rfqStatus: 'partially_received' });
  });

  test('PO cancel → open award (rfq 100, po 0); draft delete → selected again; close short 30 after 70 received → 30 open exactly', async () => {
    const bin = await K.fx.location();
    const { mr, rfq, lines: [[name]], quotes: [q1, q2] } = await K.rfqWithQuotes();
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    let { purchaseOrders: [po] } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await expectPlan(mr, name, { po: 100, rfq: 0, toRfq: 0 }, 'draft PO');
    await K.SUPER.ok.delete(`/inventory/purchase-order/${po._id}`, { reason: 'made by mistake' });
    expect(await K.awardsOf(rfq)).toEqual([{ line: 0, quote: idOf(q1), qty: 100, po: null, released: false }]);
    await expectPlan(mr, name, { po: 0, rfq: 100, toRfq: 0 }, 'draft deleted');
    ({ purchaseOrders: [po] } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`));
    await K.sendPo(po._id, 'SUPER');
    await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    expect(await K.awardsOf(rfq)).toEqual([{ line: 0, quote: idOf(q1), qty: 100, po: null, released: true }]);
    await expectPlan(mr, name, { po: 0, rfq: 100, toRfq: 0 }, 'PO cancelled');
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'runner up takes it' });
    const { purchaseOrders: [po2] } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await K.sendPo(po2._id, 'SUPER');
    await receive(po2, 70, bin, `B-${K.seq}`);
    const lineId = idOf((await K.SUPER.ok.get(`/inventory/purchase-order/${po2._id}`)).items[0]._id);
    await K.SUPER.ok.post(`/inventory/purchase-order/${po2._id}/short-close`, { lines: [{ poItemId: lineId, qty: 30 }], reason: 'supplier short' });
    const aw = await K.awardsOf(rfq);
    expect(aw.map((a) => [a.qty, !!a.po, a.released]).sort()).toEqual([[30, false, true], [70, true, false]]);
    await expectPlan(mr, name, { po: 70, rfq: 30, toRfq: 0 }, 'closed short');
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po2._id), reason: 'buy the rest elsewhere' });
    await expectPlan(mr, name, { po: 70, rfq: 0, toRfq: 30 }, 'released 30');
  });
});

describe('review ON', () => {
  beforeEach(() => K.fresh({ review: true }));

  test('frozen CS: version 1 stays as compared after a staff edit and a supplier link revision; v2 freezes the new figures', async () => {
    const { rfq, lines: [[name]], quotes: [, q2] } = await K.rfqWithQuotes();
    const token = await K.tokenOf(rfq, K.s3);
    expect((await K.portal.quote(token, K.portalBody([[90, 11]]))).status).toBe(200);
    const cs = await K.sendForReview(rfq);
    const v1 = JSON.stringify(cs.snapshot);
    await K.csOk('REV', cs, 'send-back', { remark: 'negotiate please' });
    await K.BUYER.ok.put(`/inventory/rfq/quote/${q2._id}`, { revision: 0, items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 100, unit: 'Nos', rate: 8, gstPercent: 0 }] });
    expect((await K.portal.quote(token, K.portalBody([[100, 7]]))).status).toBe(200);
    // While sent back the CS still shows version 1 unchanged
    expect(JSON.stringify((await K.getCs(cs)).cs.snapshot)).toBe(v1);
    const again = await K.sendForReview(rfq);
    expect(JSON.stringify(again.previousSnapshots[0])).toBe(v1);
    expect(again.snapshot.lines[0].quotes.map((c) => [c.supplierName, c.rate, c.quotedQty]).sort()).toEqual([['Break Mill One', 10, 100], ['Break Mill Three', 7, 100], ['Break Mill Two', 8, 100]]);
    await K.expectConsistent('frozen CS');
  });

  test('released through the CS, a new RFQ takes the quantity: selecting another quote on the old CS is refused (nothing left)', async () => {
    const { mr, rfq, lines: [[name]], quotes: [q1, q2] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    await K.sendPo(po._id);
    await K.BUYER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    await K.csOk('REV', cs, 'drop-award', { purchaseOrderId: idOf(po._id), reason: 'release to a new RFQ' });
    await expectPlan(mr, name, { rfq: 0, toRfq: 100, po: 0 }, 'released via CS');
    await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, [[name, 100]], [K.s3]));
    K.refused(await K.csPost('REV', cs, 'select', { quoteId: idOf(q2) }), /Nothing is left/);
    await expectPlan(mr, name, { rfq: 100, toRfq: 0 }, 'new RFQ holds it');
    expect((await QuotationReview.findById(cs._id).lean()).status).toBe('pending_review');
  });
});
