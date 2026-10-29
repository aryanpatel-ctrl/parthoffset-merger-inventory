/**
 * BREAK 4: who may do what on the RFQ and the Quotation Review. Correct = 403 (permission / own work) or 400 (the
 * direct path while the review decides), nothing changed.
 */
const K = require('./_kit');

const { idOf } = K;
const { Role } = require('../../../core/models');

beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

const status = async (p) => (await p).status;

describe('review ON', () => {
  beforeEach(() => K.fresh({ review: true }));

  test('the buyer (no review right) can do none of the reviewer actions', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    const actions = [['select', { quoteId: idOf(q1) }], ['undo-selection', { reason: 'undo please' }], ['send-for-po', {}], ['send-back', { remark: 'sending back' }], ['cancel', { reason: 'cancel it now' }],
      ['reaward', { fromQuoteId: idOf(q1), quoteId: idOf(q2), reason: 'reaward it' }], ['drop-award', { quoteId: idOf(q1), reason: 'drop it now' }]];
    for (const [a, body] of actions) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      expect({ a, s: await status(K.csPost('BUYER', cs, a, body)) }).toEqual({ a, s: 403 });
    }
    const READER = K.api(await K.makeUser({ name: 'CsReader', permissions: ['quotationReview_read'] }));
    expect((await READER.get(`/inventory/quotation-review/${cs._id}`)).status).toBe(200);
    expect((await READER.post(`/inventory/quotation-review/${cs._id}/select`, { quoteId: idOf(q1) })).status).toBe(403);
    const NOBODY = K.api(await K.makeUser({ name: 'Nobody', permissions: ['vendorRFQ_read'] }));
    expect((await NOBODY.get(`/inventory/quotation-review/${cs._id}`)).status).toBe(403);
    expect((await NOBODY.get(`/inventory/quotation-review/${cs._id}/fallback-options`)).status).toBe(403);
    expect((await K.getCs(cs)).cs.status).toBe('pending_review');
    await K.expectConsistent('buyer refused');
  });

  test('the sender without "Review own quotation": every decision on the CS refused (select, undo, send for PO, send back, cancel, re-award, drop)', async () => {
    const head = await K.makeUser({ name: 'HeadBuyer', permissions: [...K.BUYER_PERMS, ...K.REVIEWER_PERMS] });
    K.HEAD = K.api(head);
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes({ who: 'HEAD' });
    const cs = await K.sendForReview(rfq, 'HEAD');
    expect(await status(K.csPost('HEAD', cs, 'select', { quoteId: idOf(q1) }))).toBe(403);
    expect(await status(K.csPost('HEAD', cs, 'send-back', { remark: 'my own send back' }))).toBe(403);
    // Another reviewer selects; the sender still may not undo / send for PO
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    expect(await status(K.csPost('HEAD', cs, 'undo-selection', { reason: 'my own undo' }))).toBe(403);
    expect(await status(K.csPost('HEAD', cs, 'send-for-po'))).toBe(403);
    expect(await status(K.csPost('HEAD', cs, 'cancel', { reason: 'my own cancel' }))).toBe(403);
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    await K.sendPo(po._id, 'HEAD');
    await K.HEAD.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
    expect(await status(K.csPost('HEAD', cs, 'reaward', { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'my own reaward' }))).toBe(403);
    expect(await status(K.csPost('HEAD', cs, 'drop-award', { purchaseOrderId: idOf(po._id), reason: 'my own drop' }))).toBe(403);
    // With the own right on the role it is allowed
    await Role.updateOne({ _id: head.role._id }, { $addToSet: { permissions: 'quotationReview_approveOwn' } });
    await K.csOk('HEAD', cs, 'reaward', { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'own right now held' });
    await K.expectConsistent('self review');
  });

  test('observed (rule = "the sender"): the person who recorded the quotes but did not press Send for review may select on the CS', async () => {
    const head = await K.makeUser({ name: 'HeadBuyer', permissions: [...K.BUYER_PERMS, ...K.REVIEWER_PERMS] });
    K.HEAD = K.api(head);
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes({ who: 'HEAD' });
    const cs = await K.sendForReview(rfq, 'BUYER');
    // Allowed today: segregation of duties looks only at cs.sentBy
    expect(await status(K.csPost('HEAD', cs, 'select', { quoteId: idOf(q1) }))).toBe(200);
  });

  test('the RFQ\'s own award routes while the review is ON: refused for a super admin (select, undo, generate PO, re-award, drop)', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes();
    const routes = [['select-quote', { quoteId: idOf(q1) }], ['undo-selection', { reason: 'direct undo attempt' }], ['generate-po', {}],
      ['reaward', { fromQuoteId: idOf(q1), quoteId: idOf(q2), reason: 'direct reaward' }], ['drop-award', { quoteId: idOf(q1), reason: 'direct drop now' }]];
    // before any CS: select refused (send for review); the others have nothing to act on (4xx)
    for (const [path, body] of routes) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      const res = await K.SUPER.post(`/inventory/rfq/${rfq._id}/${path}`, body);
      expect({ path, ok: res.status >= 400 && res.status < 500 }).toEqual({ path, ok: true });
    }
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    for (const [path, body] of routes) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      const res = await K.SUPER.post(`/inventory/rfq/${rfq._id}/${path}`, body);
      expect({ path, status: res.status, names: /Quotation Review/.test(res.body?.message || '') }).toEqual({ path, status: 400, names: true });
    }
    expect((await K.awardsOf(rfq)).map((a) => a.quote)).toEqual([idOf(q1)]);
    expect(await K.livePos(rfq)).toHaveLength(0);
    await K.expectConsistent('direct refused');
  });
});

describe('review OFF', () => {
  beforeEach(() => K.fresh({ review: false }));

  test('a viewer cannot create, send, quote, copy a link, send for review or cancel; a buyer without approve cannot select / PO / undo / re-award / drop', async () => {
    const { rfq, mr, lines, quotes: [q1, q2] } = await K.rfqWithQuotes();
    const VIEW = K.api(await K.makeUser({ name: 'Viewer', permissions: ['vendorRFQ_read', 'materialRequisition_read'] }));
    const entry = await K.entryOf(rfq, K.s3);
    const calls = [
      ['create', VIEW.post('/inventory/rfq', K.rfqBody(mr, [[lines[0][0], 1]], [K.s1]))],
      ['send', VIEW.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' })],
      ['quote', VIEW.post(`/inventory/rfq/${rfq._id}/quote`, K.quoteBody(rfq, K.s3, [[lines[0][0], 100, 1]]))],
      ['link', VIEW.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`)],
      ['send-for-review', VIEW.post(`/inventory/rfq/${rfq._id}/send-for-review`)],
      ['cancel', VIEW.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'viewer cancels' })],
      ['edit quote', VIEW.put(`/inventory/rfq/quote/${q2._id}`, { revision: 0, remarks: 'x' })],
    ];
    for (const [label, p] of calls) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      expect({ label, s: await status(p) }).toEqual({ label, s: 403 });
    }
    // BUYER has vendorRFQ_update but not vendorRFQ_approve
    for (const [path, body] of [['select-quote', { quoteId: idOf(q1) }], ['generate-po', {}], ['undo-selection', { reason: 'undo attempt' }], ['reaward', { fromQuoteId: idOf(q1), quoteId: idOf(q2), reason: 'reaward attempt' }], ['drop-award', { quoteId: idOf(q1), reason: 'drop attempt' }]]) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      expect({ path, s: await status(K.BUYER.post(`/inventory/rfq/${rfq._id}/${path}`, body)) }).toEqual({ path, s: 403 });
    }
    expect((await K.getRfq(rfq)).awards).toEqual([]);
    await K.expectConsistent('permissions');
  });
});
