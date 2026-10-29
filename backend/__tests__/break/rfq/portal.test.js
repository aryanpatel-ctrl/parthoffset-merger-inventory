/**
 * BREAK 3: the public supplier quotation link (/vendor-quote/api/:token). Tokens come from the staff link route
 * (no email is sent). Correct = a clear 4xx with nothing changed; never a 5xx, never another supplier's data.
 */
const crypto = require('crypto');
const K = require('./_kit');

const { idOf, day } = K;
const { VendorRFQ, VendorQuote } = K.models;
const RfqVendorLink = require('../../../modules/inventory/models/rfqVendorLink.model');

beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

const quotesOf = (rfq, s) => VendorQuote.find({ vendorRFQ: idOf(rfq), supplier: idOf(s), status: { $ne: 2 } }).lean();

describe('review OFF', () => {
  beforeEach(() => K.fresh({ review: false }));

  test('random, malformed, regenerated (old) and expired tokens: the same generic 404 on read and submit', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const random = crypto.randomBytes(32).toString('base64url');
    for (const t of [random, 'abc', `${random}x`, '../../etc/passwd', '%00']) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      const [g, p] = await Promise.all([K.portal.get(t), K.portal.quote(t, K.portalBody([[100, 5]]))]);
      expect({ t, g: g.status, p: p.status }).toEqual({ t, g: 404, p: 404 });
    }
    const old = await K.tokenOf(rfq, K.s1);
    const entry = await K.entryOf(rfq, K.s1);
    const { url } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/regenerate-link`, { sendEmail: false });
    const fresh = url.split('/').pop();
    expect((await K.portal.get(old)).status).toBe(404);
    K.refused(await K.portal.quote(old, K.portalBody([[100, 5]])));
    expect((await K.portal.get(fresh)).status).toBe(200);
    // Expired (180 days): set in the past directly
    await RfqVendorLink.updateMany({ vendorRFQ: rfq._id, active: true }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await K.portal.get(fresh)).status).toBe(404);
    expect((await K.portal.quote(fresh, K.portalBody([[100, 5]]))).status).toBe(404);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(0);
    await K.expectConsistent('bad tokens');
  });

  test('a token only ever acts for its own RFQ and supplier (supplier / RFQ / status in the body are ignored)', async () => {
    const a = await K.rfqWithQuotes({ quotes: [] });
    const b = await K.rfqWithQuotes({ quotes: [] });
    const tokenA1 = await K.tokenOf(a.rfq, K.s1);
    const res = await K.portal.quote(tokenA1, { ...K.portalBody([[100, 5]]), supplier: idOf(K.s2), vendorRFQ: idOf(b.rfq), quoteStatus: 'selected', grandTotal: 1, rfqItemIndex: 0 });
    expect(res.status).toBe(200);
    expect((await quotesOf(a.rfq, K.s1)).map((q) => [q.quoteStatus, q.grandTotal])).toEqual([['received', 500]]);
    expect(await quotesOf(a.rfq, K.s2)).toHaveLength(0);
    expect(await VendorQuote.countDocuments({ vendorRFQ: b.rfq._id })).toBe(0);
    // The page shows only this supplier's own quote, nothing of the others
    await K.quote(a.rfq, K.s2, [[a.lines[0][0], 100, 4]]);
    const page = JSON.stringify((await K.portal.get(tokenA1)).body.data);
    expect(page).not.toMatch(/Break Mill Two/);
    expect(page).not.toMatch(/"rate":4\b/);
    await K.expectConsistent('token scope');
  });

  test('payload abuse: qty > RFQ, zero / negative rate, missing line, extra line, duplicate line, GST not allowed, validity 2 years / past, quote date in future, 5,000 lines', async () => {
    const { rfq } = await K.rfqWithQuotes({ lines: [[K.name('Board'), 100], [K.name('Board'), 50]], quotes: [] });
    const token = await K.tokenOf(rfq, K.s1);
    const ok = K.portalBody([[100, 5], [50, 6]]);
    const bad = [
      ['qty above RFQ', K.portalBody([[101, 5], [50, 6]]), /we need 100/],
      ['zero rate', K.portalBody([[100, 0], [50, 6]]), /Rate must be more than 0/],
      ['negative rate', K.portalBody([[100, -1], [50, 6]]), /Rate must be more than 0/],
      ['negative qty', K.portalBody([[-5, 5], [50, 6]]), /Quantity must be more than 0/],
      ['missing line', K.portalBody([[100, 5]]), /answer every item/],
      ['extra line', { ...ok, items: [...ok.items, { rfqItemIndex: 2, isAvailable: true, quotedQty: 1, rate: 1, gstPercent: 0, deliveryDays: 1 }] }, /unknown item/],
      ['duplicate line', { ...ok, items: [ok.items[0], ok.items[0]] }, /twice/],
      ['GST 7%', { ...ok, items: ok.items.map((i) => ({ ...i, gstPercent: 7 })) }, /not an allowed rate/],
      ['validity 2 years', { ...ok, validUntil: day(730) }, /one year/],
      ['validity yesterday', { ...ok, validUntil: day(-1) }, /from today/],
      ['quote date tomorrow', { ...ok, quoteDate: day(1) }, /future/],
      ['nothing available', K.portalBody([[null], [null]]), /not available/],
      ['5,000 lines', { ...ok, items: Array.from({ length: 5000 }, () => ok.items[0]) }, /twice|unknown/],
      ['operator in body', { ...ok, validUntil: { $gt: '' } }, /validity|date/i],
    ];
    for (const [label, body, re] of bad) { // eslint-disable-line no-restricted-syntax
      // eslint-disable-next-line no-await-in-loop
      const res = await K.portal.quote(token, body);
      // 5,000 lines may already be stopped by the public quote route's body size limit (413, app.js): refused too
      if (label === '5,000 lines' && res.status === 413) continue; // eslint-disable-line no-continue
      expect({ label, status: res.status, ok: [res.body?.message, ...(res.body?.errors || [])].join(' | ').match(re) !== null })
        .toEqual({ label, status: 400, ok: true });
    }
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(0);
    expect((await K.getRfq(rfq)).rfqStatus).toBe('sent');
    await K.expectConsistent('payload abuse');
  });

  test('HTML in notes is kept as text; the page is no-store / no-referrer; the page route has a strict CSP', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const token = await K.tokenOf(rfq, K.s1);
    const html = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const res = await K.portal.quote(token, K.portalBody([[100, 5]], { remarks: html, paymentTerms: html }));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const [q] = await quotesOf(rfq, K.s1);
    expect(q.remarks).toBe(html);
    const page = await require('supertest')(require('../../helpers/http').server).get(`/vendor-quote/${token}`);
    expect(page.headers['content-security-policy']).toMatch(/script-src 'self'/);
    await K.expectConsistent('html notes');
  });

  test('replay the same submit twice: one quotation, revised once, same total; decline after quoting refused', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const token = await K.tokenOf(rfq, K.s1);
    const body = K.portalBody([[100, 5]]);
    const r1 = await K.portal.quote(token, body);
    const r2 = await K.portal.quote(token, body);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const qs = await quotesOf(rfq, K.s1);
    expect(qs.map((q) => [q.revision, q.grandTotal])).toEqual([[1, 500]]);
    K.refused(await K.portal.decline(token, { reason: 'changed our mind about it' }), /already submitted/);
    expect((await K.entryOf(rfq, K.s1)).responseStatus).toBe('quoted');
    await K.expectConsistent('replay');
  });

  test('after the deadline, after withdraw, after the award (runner-up), after cancel: refused / not found', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes({ quotes: [{ s: 's1', rates: [10] }] });
    const t2 = await K.tokenOf(rfq, K.s2);
    const t3 = await K.tokenOf(rfq, K.s3);
    // withdraw s3 (not quoted)
    const e3 = await K.entryOf(rfq, K.s3);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(e3._id)}/withdraw`, { reason: 'wrong supplier', notifySupplier: false });
    K.refused(await K.portal.quote(t3, K.portalBody([[100, 5]])), /no longer needs/);
    K.refused(await K.portal.decline(t3, { reason: 'we cannot do it' }));
    // deadline passed for s2
    await VendorRFQ.updateOne({ _id: rfq._id }, { $set: { validUntil: new Date(Date.now() - 864e5) } });
    K.refused(await K.portal.quote(t2, K.portalBody([[100, 5]])), /deadline/);
    expect((await K.portal.get(t2)).body.data.state).toBe('deadline_passed');
    await VendorRFQ.updateOne({ _id: rfq._id }, { $set: { validUntil: new Date(Date.now() + 5 * 864e5) } });
    // award to s1: s2's link is closed
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    K.refused(await K.portal.quote(t2, K.portalBody([[100, 5]])), /closed/);
    K.refused(await K.portal.decline(t2, { reason: 'we cannot do it' }), /closed/);
    // cancel: every link stops
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'cancel it after all' });
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'not needed any more' });
    expect((await K.portal.get(t2)).status).toBe(404);
    expect((await K.portal.quote(t2, K.portalBody([[100, 5]]))).status).toBe(404);
    expect(await quotesOf(rfq, K.s2)).toHaveLength(0);
    await K.expectConsistent('closed states');
  });

  test('revise after the award (reopened): the awarded quantity must be kept; a revision keeping it is accepted', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const token = await K.tokenOf(rfq, K.s1);
    await K.portal.quote(token, K.portalBody([[100, 5]]));
    const [q] = await quotesOf(rfq, K.s1);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q._id), quantity: 80 }] });
    const entry = await K.entryOf(rfq, K.s1);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/reopen`, { until: new Date(Date.now() + 2 * 864e5).toISOString(), reason: 'please revise the validity' });
    K.refused(await K.portal.quote(token, K.portalBody([[70, 5]])), /awarded 80/);
    K.refused(await K.portal.quote(token, K.portalBody([[null]])));
    expect((await K.portal.quote(token, K.portalBody([[80, 5]]))).status).toBe(200);
    expect((await K.awardsOf(rfq)).map((a) => a.qty)).toEqual([80]);
    await K.expectConsistent('revise after award');
  });

  test('a cancelled RFQ\'s links stay dead: the staff "copy link" must not hand out a new working link', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const old = await K.tokenOf(rfq, K.s1);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'not needed any more' });
    expect((await K.portal.get(old)).status).toBe(404);
    const entry = await K.entryOf(rfq, K.s1);
    const res = await K.SUPER.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`);
    const live = await RfqVendorLink.countDocuments({ vendorRFQ: rfq._id, active: true });
    expect({ status: res.status, liveLinks: live }).toEqual({ status: 400, liveLinks: 0 });
  });

  test('after the PO is made the awarded supplier\'s link is revoked (P-12); copying it again must not reopen it', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [] });
    const token = await K.tokenOf(rfq, K.s1);
    await K.portal.quote(token, K.portalBody([[100, 5]]));
    const [q] = await quotesOf(rfq, K.s1);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q._id) });
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect((await K.portal.get(token)).status).toBe(404);
    const entry = await K.entryOf(rfq, K.s1);
    const res = await K.SUPER.get(`/inventory/rfq/${rfq._id}/suppliers/${idOf(entry._id)}/link`);
    let extended = null;
    if (res.status === 200) {
      const fresh = res.body.data.url.split('/').pop();
      extended = (await K.portal.extend(fresh, { validUntil: day(200) })).status;
    }
    const after = await VendorQuote.findById(q._id).lean();
    expect({ link: res.status, extended, validityChanged: (after.validityHistory || []).length > 0 }).toEqual({ link: 400, extended: null, validityChanged: false });
  });
});

describe('review ON', () => {
  beforeEach(() => K.fresh({ review: true }));

  test('in review: submit, decline and extend on the link are refused; the page says in_review', async () => {
    const { rfq } = await K.rfqWithQuotes({ quotes: [{ s: 's1', rates: [10] }] });
    const t1 = await K.tokenOf(rfq, K.s1);
    const t3 = await K.tokenOf(rfq, K.s3);
    await K.sendForReview(rfq);
    K.refused(await K.portal.quote(t3, K.portalBody([[100, 5]])), /reviewing/);
    K.refused(await K.portal.decline(t3, { reason: 'we cannot do it' }), /reviewing/);
    K.refused(await K.portal.extend(t1, { validUntil: day(90) }), /reviewing/);
    K.refused(await K.portal.quote(t1, K.portalBody([[100, 9]])), /reviewing/);
    expect((await K.portal.get(t1)).body.data).toMatchObject({ state: 'in_review', canSubmit: false, canExtend: false });
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id })).toBe(1);
    await K.expectConsistent('link in review');
  });
});
