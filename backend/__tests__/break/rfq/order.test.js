/**
 * BREAK 1: actions in the wrong order (RFQ, Quotation Review CS, PO from the CS). Each test asserts the CORRECT
 * behaviour: a refusal (4xx, never 5xx) with nothing changed, checked with expectConsistent after.
 */
const K = require('./_kit');

const { idOf, day } = K;
beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

describe('review ON', () => {
  beforeEach(() => K.fresh({ review: true }));

  test('send an RFQ that is already sent; record a quote on a draft and on a cancelled RFQ; send a draft for review', async () => {
    const L = [[K.name('Board'), 50]];
    const mr = await K.mkMr(L);
    const draft = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, L, [K.s1, K.s2]));
    K.refused(await K.BUYER.post(`/inventory/rfq/${draft._id}/quote`, K.quoteBody(draft, K.s1, [[L[0][0], 50, 10]])), /sent RFQs/);
    K.refused(await K.BUYER.post(`/inventory/rfq/${draft._id}/send-for-review`), /not been sent/);
    await K.BUYER.ok.post(`/inventory/rfq/${draft._id}/send`, { sendVia: 'manual' });
    K.refused(await K.BUYER.post(`/inventory/rfq/${draft._id}/send`, { sendVia: 'manual' }), /draft|already sent/i);
    await K.BUYER.ok.post(`/inventory/rfq/${draft._id}/cancel`, { reason: 'not needed any more' });
    K.refused(await K.BUYER.post(`/inventory/rfq/${draft._id}/quote`, K.quoteBody(draft, K.s1, [[L[0][0], 50, 10]])));
    expect(await K.models.VendorQuote.countDocuments({ vendorRFQ: draft._id })).toBe(0);
    await K.expectConsistent('wrong-order basics');
  });

  test('send for review: no quotes, twice, after a selection on the CS', async () => {
    const empty = await K.rfqWithQuotes({ quotes: [] });
    K.refused(await K.BUYER.post(`/inventory/rfq/${empty.rfq._id}/send-for-review`), /No quotation/);
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/send-for-review`), /already in Quotation Review/);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/send-for-review`));
    expect(await K.models.QuotationReview.countDocuments({ vendorRFQ: rfq._id })).toBe(1);
    await K.expectConsistent('send for review refusals');
  });

  test('select on the CS twice; send back a selected CS; send for PO before selection, twice, after the CS is cancelled', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    K.refused(await K.csPost('REV', cs, 'send-for-po'), /selected supplier/);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    K.refused(await K.csPost('REV2', cs, 'select', { quoteId: idOf(q2) }), /pending review/);
    K.refused(await K.csPost('REV', cs, 'send-back', { remark: 'please check again' }));
    expect((await K.awardsOf(rfq)).map((a) => a.quote)).toEqual([idOf(q1)]);
    await K.csOk('REV', cs, 'send-for-po');
    K.refused(await K.csPost('REV2', cs, 'send-for-po'));
    expect((await K.livePos(rfq)).length).toBe(1);

    const b = await K.rfqWithQuotes();
    const csB = await K.sendForReview(b.rfq);
    await K.csOk('REV', csB, 'select', { quoteId: idOf(b.quotes[0]) });
    await K.csOk('REV', csB, 'cancel', { reason: 'project dropped' });
    K.refused(await K.csPost('REV', csB, 'send-for-po'));
    expect((await K.livePos(b.rfq)).length).toBe(0);
    await K.expectConsistent('select / send for PO order');
  });

  test('undo the selection after Send for PO (draft PO exists) is refused; the CS stays sent for PO', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    await K.csOk('REV', cs, 'send-for-po');
    K.refused(await K.csPost('REV', cs, 'undo-selection', { reason: 'changed my mind' }));
    expect((await K.getCs(cs)).cs.status).toBe('sent_for_po');
    expect((await K.awardsOf(rfq))).toHaveLength(1);
    await K.expectConsistent('undo after PO');
  });

  test('cancel the RFQ while in review (pending and selected) and with a live PO: refused', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'try to cancel' }), /Quotation Review/);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'try to cancel' }), /Quotation Review/);
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'try to cancel' }), /purchase order/);
    await K.sendPo(po._id);
    K.refused(await K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'try to cancel' }), /purchase order/);
    expect((await K.getRfq(rfq)).rfqStatus).toBe('po_generated');
    await K.expectConsistent('cancel refusals');
  });

  test('PO cancelled (open award on the CS, RFQ unlocked): the buyer cancelling the RFQ must not leave the CS "sent for PO" behind', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    await K.sendPo(po._id);
    await K.BUYER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    expect((await K.getCs(cs)).cs.status).toBe('sent_for_po');
    // The open award is the reviewer's to re-award or release. The buyer's RFQ cancel: refused, or it ends the CS too
    const res = await K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'buyer gives up' });
    const after = await K.models.QuotationReview.findById(cs._id).lean();
    const rfqNow = await K.models.VendorRFQ.findById(rfq._id).lean();
    if (res.status < 300) {
      expect({ rfq: rfqNow.rfqStatus, cs: after.status, openFor: after.openFor || null }).toEqual({ rfq: 'cancelled', cs: 'cancelled', openFor: null });
    } else {
      expect({ status: res.status, rfq: rfqNow.rfqStatus }).toEqual({ status: 400, rfq: 'closed' });
    }
    await K.expectConsistent('RFQ cancel vs open CS');
  });

  test('re-award to the failed supplier; select the failed supplier after release; drop the award twice', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    await K.sendPo(po._id);
    await K.BUYER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    K.refused(await K.csPost('REV', cs, 'reaward', { purchaseOrderId: idOf(po._id), quoteId: idOf(q1), reason: 'same supplier again' }), /different/);
    await K.csOk('REV', cs, 'drop-award', { purchaseOrderId: idOf(po._id), reason: 'release to a new RFQ' });
    K.refused(await K.csPost('REV', cs, 'drop-award', { purchaseOrderId: idOf(po._id), reason: 'release to a new RFQ' }));
    // The CS is pending review again (nothing awarded); the failed supplier cannot be selected again
    expect((await K.getCs(cs)).cs.status).toBe('pending_review');
    K.refused(await K.csPost('REV', cs, 'select', { quoteId: idOf(q1) }), /lost its award/);
    expect((await K.awardsOf(rfq))).toEqual([]);
    // q2 still can (for what the MR still needs)
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q2) });
    await K.expectConsistent('failed supplier');
  });

  test('every reviewer action on a cancelled CS is refused and changes nothing', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'cancel', { reason: 'quotes too high' });
    const calls = [
      ['select', { quoteId: idOf(q1) }], ['undo-selection', { reason: 'undo please' }], ['send-for-po', {}], ['send-back', { remark: 'send it back' }],
      ['cancel', { reason: 'cancel again' }], ['reaward', { fromQuoteId: idOf(q1), quoteId: idOf(q1), reason: 'reaward it' }], ['drop-award', { quoteId: idOf(q1), reason: 'drop it now' }],
    ];
    for (const [action, body] of calls) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      const res = await K.csPost('REV', cs, action, body);
      expect({ action, ok: res.status >= 400 && res.status < 500 }).toEqual({ action, ok: true });
    }
    const now = await K.models.QuotationReview.findById(cs._id).lean();
    expect(now.status).toBe('cancelled');
    expect(now.history.map((h) => h.type)).toEqual(['sent_for_review', 'cancelled']);
    expect((await K.getRfq(rfq)).awards).toEqual([]);
    // A cancelled CS no longer locks the RFQ: the buyer can record / send again (a new CS)
    const again = await K.sendForReview(rfq);
    expect(again.csNumber).not.toBe(now.csNumber);
    await K.expectConsistent('cancelled CS');
  });
});

describe('review OFF (direct path)', () => {
  beforeEach(() => K.fresh({ review: false }));

  test('select twice, generate PO twice / before selection, undo after PO, drop award twice', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes();
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/generate-po`), /selected/);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }), /already selected/);
    const { purchaseOrders: [po] } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    // (observed message: "A supplier must be selected before generating PO" although one is selected: cosmetic)
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/generate-po`));
    expect((await K.livePos(rfq)).length).toBe(1);
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'changed my mind' }), /draft PO/);
    await K.sendPo(po._id, 'SUPER');
    await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'release to a new RFQ' });
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'release to a new RFQ' }));
    K.refused(await K.SUPER.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'after the release' }));
    await K.expectConsistent('direct order');
  });

  test('quote with a deadline already passed cannot be sent; an RFQ created with rfqDate and deadline in the past is not sendable', async () => {
    const L = [[K.name('Board'), 10]];
    const mr = await K.mkMr(L);
    const res = await K.BUYER.post('/inventory/rfq', { ...K.rfqBody(mr, L, [K.s1]), rfqDate: day(-20), validUntil: day(-10) });
    if (res.status < 300) {
      const id = res.body.data._id || res.body.data.data?._id;
      K.refused(await K.BUYER.post(`/inventory/rfq/${id}/send`, { sendVia: 'manual' }), /deadline/);
    }
    await K.expectConsistent('past deadline');
  });
});
