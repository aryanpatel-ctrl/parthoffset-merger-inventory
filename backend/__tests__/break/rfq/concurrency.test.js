/**
 * BREAK 2: the same or conflicting actions at the same moment (Promise.all). Correct = one wins, the others are a
 * clean 4xx (never 5xx), nothing doubled, the RFQ / CS / POs agree; expectConsistent after.
 */
const K = require('./_kit');

const { idOf } = K;
const { VendorRFQ, VendorQuote, QuotationReview, PurchaseOrder } = K.models;
beforeAll(K.connect);
afterAll(K.disconnect);
jest.setTimeout(5 * 60 * 1000);

/** The CS and its RFQ agree (lock, awards, status) */
const expectCsMatchesRfq = async (csId, label) => {
  const cs = await QuotationReview.findById(csId).lean();
  const rfq = await VendorRFQ.findById(cs.vendorRFQ).lean();
  const awards = (rfq.awards || []).length;
  const locked = String(rfq.quotationReviewLock || '') === String(cs._id);
  const view = { label, cs: cs.status, awards: awards > 0, locked };
  const ok = {
    pending_review: { awards: false, locked: true },
    selected: { awards: true, locked: true },
    returned: { awards: false, locked: false },
    cancelled: { awards: false, locked: false },
    sent_for_po: { awards: true, locked: false },
  }[cs.status];
  expect(view).toEqual({ label, cs: cs.status, ...ok });
};

describe('review ON', () => {
  beforeEach(() => K.fresh({ review: true }));

  test('send three times at once: sent once, one "marked as sent" history entry', async () => {
    const L = [[K.name('Board'), 40]];
    const mr = await K.mkMr(L);
    const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, L, [K.s1, K.s2]));
    const res = await Promise.all([1, 2, 3].map(() => K.BUYER.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' })));
    K.noFive(res);
    expect(K.wins(res)).toBe(1);
    const doc = await VendorRFQ.findById(rfq._id).lean();
    expect((doc.communicationLog || []).filter((l) => l.type === 'manual_sent')).toHaveLength(1);
    await K.expectConsistent('triple send');
  });

  test('two staff record the same supplier\'s quote at once, and staff vs the supplier link at once: one quotation each time', async () => {
    const { rfq, lines: [[name]] } = await K.rfqWithQuotes({ quotes: [] });
    const body = K.quoteBody(rfq, K.s1, [[name, 100, 10]]);
    const two = await Promise.all([K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, body), K.SUPER.post(`/inventory/rfq/${rfq._id}/quote`, { ...body, items: body.items.map((i) => ({ ...i, rate: 11 })) })]);
    K.noFive(two);
    expect(K.wins(two)).toBe(1);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id, supplier: K.s1._id, status: { $ne: 2 } })).toBe(1);

    const token = await K.tokenOf(rfq, K.s2);
    const mixed = await Promise.all([
      K.BUYER.post(`/inventory/rfq/${rfq._id}/quote`, K.quoteBody(rfq, K.s2, [[name, 100, 9]])),
      K.portal.quote(token, K.portalBody([[100, 8]])),
    ]);
    K.noFive(mixed);
    expect(await VendorQuote.countDocuments({ vendorRFQ: rfq._id, supplier: K.s2._id, status: { $ne: 2 } })).toBe(1);
    const entry = await K.entryOf(rfq, K.s2);
    expect({ quoted: entry.responseStatus, hasQuote: !!entry.quoteId }).toEqual({ quoted: 'quoted', hasQuote: true });
    await K.expectConsistent('quote races');
  });

  test('double send for review; select vs send back; select vs cancel CS; undo vs send for PO: the CS and the RFQ always agree', async () => {
    const a = await K.rfqWithQuotes();
    const sends = await Promise.all([K.BUYER.post(`/inventory/rfq/${a.rfq._id}/send-for-review`), K.BUYER.post(`/inventory/rfq/${a.rfq._id}/send-for-review`)]);
    K.noFive(sends);
    expect(K.wins(sends)).toBe(1);
    const cs = await QuotationReview.findOne({ vendorRFQ: a.rfq._id }).lean();
    const race1 = await Promise.all([K.csPost('REV', cs._id, 'send-back', { remark: 'race with select' }), K.csPost('REV2', cs._id, 'select', { quoteId: idOf(a.quotes[0]) })]);
    K.noFive(race1);
    expect(K.wins(race1)).toBe(1);
    await expectCsMatchesRfq(cs._id, 'send back vs select');

    const b = await K.rfqWithQuotes();
    const csB = await K.sendForReview(b.rfq);
    const race2 = await Promise.all([K.csPost('REV', csB._id, 'cancel', { reason: 'race with select' }), K.csPost('REV2', csB._id, 'select', { quoteId: idOf(b.quotes[1]) })]);
    K.noFive(race2);
    await expectCsMatchesRfq(csB._id, 'cancel vs select');

    const c = await K.rfqWithQuotes();
    const csC = await K.sendForReview(c.rfq);
    await K.csOk('REV', csC._id, 'select', { quoteId: idOf(c.quotes[0]) });
    const race3 = await Promise.all([K.csPost('REV', csC._id, 'undo-selection', { reason: 'race with send for PO' }), K.csPost('REV2', csC._id, 'send-for-po')]);
    K.noFive(race3);
    expect(K.wins(race3)).toBe(1);
    await expectCsMatchesRfq(csC._id, 'undo vs send for PO');
    const pos = await K.livePos(c.rfq);
    const rfqC = await VendorRFQ.findById(c.rfq._id).lean();
    // Never a draft PO for an RFQ without its award
    if (pos.length) expect(rfqC.awards.every((x) => idOf(x.purchaseOrder) === idOf(pos[0]._id))).toBe(true);
    else expect(rfqC.awards).toEqual([]);
    await K.expectConsistent('CS races');
  });

  test('double Send for PO on the CS (three at once): one draft PO', async () => {
    const { rfq, quotes: [q1] } = await K.rfqWithQuotes();
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    const res = await Promise.all([K.csPost('REV', cs, 'send-for-po'), K.csPost('REV2', cs, 'send-for-po'), K.csPost('REV', cs, 'send-for-po')]);
    K.noFive(res);
    expect(K.wins(res)).toBe(1);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: { $ne: 2 } })).toBe(1);
    await expectCsMatchesRfq(cs._id, 'triple send for PO');
    await K.expectConsistent('triple send for PO');
  });

  test('re-award vs drop-award of the same cancelled PO at once; PO cancel vs re-award at once', async () => {
    const { rfq, quotes: [q1, q2] } = await K.rfqWithQuotes({ quotes: [{ s: 's1', rates: [10] }, { s: 's2', rates: [12] }, { s: 's3', rates: [13] }] });
    const cs = await K.sendForReview(rfq);
    await K.csOk('REV', cs, 'select', { quoteId: idOf(q1) });
    const { purchaseOrders: [po] } = await K.csOk('REV', cs, 'send-for-po');
    await K.sendPo(po._id);
    // PO cancel and a re-award at the same moment: the re-award can only take what the cancel released
    const race = await Promise.all([
      K.BUYER.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }),
      K.csPost('REV', cs, 'reaward', { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'runner up takes it' }),
    ]);
    K.noFive(race);
    await K.expectConsistent('cancel vs reaward');
    const awardsMid = await K.awardsOf(rfq);
    expect(awardsMid.reduce((t, x) => t + x.qty, 0)).toBeLessThanOrEqual(100);
    // Whatever is still open from the cancelled PO: re-award and drop at once, one wins
    const open = awardsMid.filter((x) => x.released && !x.po);
    if (open.length) {
      const both = await Promise.all([
        K.csPost('REV', cs, 'reaward', { purchaseOrderId: idOf(po._id), quoteId: idOf(q2), reason: 'runner up takes it' }),
        K.csPost('REV2', cs, 'drop-award', { purchaseOrderId: idOf(po._id), reason: 'release it instead' }),
      ]);
      K.noFive(both);
      // Both may win only in the sequential order "re-award, then release that re-award" (drop-award also takes a
      // re-award not yet ordered): then nothing is awarded and the re-awarded quote is no longer selected
      if (K.wins(both) === 2) {
        const r = await VendorRFQ.findById(rfq._id).lean();
        const q2now = await VendorQuote.findById(q2._id).lean();
        const csNow = await QuotationReview.findById(cs._id).lean();
        expect({ awards: r.awards.length, q2: q2now.quoteStatus, cs: csNow.status, history: csNow.history.slice(-2).map((h) => h.type) })
          .toEqual({ awards: 0, q2: 'rejected', cs: 'pending_review', history: ['reawarded', 'award_dropped'] });
      }
    }
    const final = await K.awardsOf(rfq);
    expect(final.reduce((t, x) => t + x.qty, 0)).toBeLessThanOrEqual(100);
    expect(final.filter((x) => x.quote === idOf(q1))).toEqual([]);
    await K.expectConsistent('reaward vs drop');
  });

  test('supplier link submit vs send for review at the same moment: the quote is in the frozen comparison, or refused', async () => {
    for (let i = 0; i < 3; i += 1) { // eslint-disable-line no-plusplus
      // eslint-disable-next-line no-await-in-loop
      const { rfq } = await K.rfqWithQuotes();
      // eslint-disable-next-line no-await-in-loop
      const token = await K.tokenOf(rfq, K.s3);
      // eslint-disable-next-line no-await-in-loop
      const [send, link] = await Promise.all([K.BUYER.post(`/inventory/rfq/${rfq._id}/send-for-review`), K.portal.quote(token, K.portalBody([[100, 7]]))]);
      K.noFive([send, link]);
      // eslint-disable-next-line no-await-in-loop
      const cs = await QuotationReview.findOne({ vendorRFQ: rfq._id }).lean();
      // eslint-disable-next-line no-await-in-loop
      const q3 = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: K.s3._id, status: { $ne: 2 } }).lean();
      if (cs) expect({ i, inSnapshot: cs.snapshot.suppliers.some((x) => idOf(x.supplier) === idOf(K.s3)) }).toEqual({ i, inSnapshot: !!q3 });
    }
    await K.expectConsistent('link vs send for review');
  });

  test('buyer cancels the RFQ while the reviewer sends the CS back: never a cancelled RFQ with a live CS', async () => {
    for (let i = 0; i < 3; i += 1) { // eslint-disable-line no-plusplus
      // eslint-disable-next-line no-await-in-loop
      const { rfq } = await K.rfqWithQuotes();
      // eslint-disable-next-line no-await-in-loop
      const cs = await K.sendForReview(rfq);
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([K.BUYER.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'race with send back' }), K.csPost('REV', cs, 'send-back', { remark: 'race with cancel' })]);
      K.noFive(res);
      // eslint-disable-next-line no-await-in-loop
      const r = await VendorRFQ.findById(rfq._id).lean();
      // eslint-disable-next-line no-await-in-loop
      const c = await QuotationReview.findById(cs._id).lean();
      if (r.rfqStatus === 'cancelled') expect({ i, cs: c.status, openFor: c.openFor || null }).toEqual({ i, cs: 'cancelled', openFor: null });
    }
    await K.expectConsistent('cancel vs send back');
  });
});

describe('RFQ create at the same moment', () => {
  beforeEach(() => K.fresh({ review: false }));

  test('four RFQs for the same MR line at once (60 each of 100): never more than the MR needs', async () => {
    const L = [[K.name('Board'), 100]];
    const mr = await K.mkMr(L);
    const res = await Promise.all([K.s1, K.s2, K.s3, K.s1].map((s) => K.BUYER.post('/inventory/rfq', K.rfqBody(mr, [[L[0][0], 60]], [s]))));
    K.noFive(res);
    expect(K.wins(res)).toBe(1);
    const total = (await VendorRFQ.find({ materialRequisition: mr._id, status: { $ne: 2 } }).lean()).reduce((t, r) => t + r.items.reduce((s, it) => s + it.quantity, 0), 0);
    expect(total).toBe(60);
    expect((await K.plan(mr))[L[0][0]]).toMatchObject({ rfq: 60, toRfq: 40 });
    await K.expectConsistent('parallel create');
  });
});
