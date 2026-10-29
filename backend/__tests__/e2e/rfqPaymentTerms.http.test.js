/**
 * Payment terms are ours (owner decision 2026-10-28): the buyer sets them on the RFQ, one for every supplier; the
 * supplier sees them read-only on the quotation page and cannot change them; every quote and the PO take the RFQ's
 * terms; a PO made from a quotation keeps them (only a manual PO chooses its terms).
 */
const K = require('../break/rfq/_kit');
const { fromMrConfirmedOk } = require('../helpers/poFromMr');

const { VendorQuote, PurchaseOrder } = K.models;
const { idOf, day } = K;

beforeAll(K.connect);
afterAll(K.disconnect);
beforeEach(() => K.fresh({ review: false }));

const sentRfq = async (extra = {}, lines = [[K.name('Board'), 100]]) => {
  const mr = await K.mkMr(lines);
  const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1, K.s2], extra));
  await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  return { mr, rfq: await K.getRfq(rfq), lines };
};

describe('the RFQ holds our payment terms', () => {
  test('Net 30 days unless chosen; only values from the list; a draft without terms cannot be sent', async () => {
    const lines = [[K.name('Board'), 50]];
    const mr = await K.mkMr(lines);
    const plain = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1]));
    expect(plain.paymentTerms).toBe('net_30');

    K.refused(await K.BUYER.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1], { paymentTerms: 'Net 45 Days' })), /payment terms/i);

    await K.BUYER.ok.put(`/inventory/rfq/${plain._id}`, { paymentTerms: '' });
    K.refused(await K.BUYER.post(`/inventory/rfq/${plain._id}/send`, { sendVia: 'manual' }), /Choose the payment terms before sending/);
    await K.BUYER.ok.put(`/inventory/rfq/${plain._id}`, { paymentTerms: 'net_45' });
    await K.BUYER.ok.post(`/inventory/rfq/${plain._id}/send`, { sendVia: 'manual' });
    expect((await K.getRfq(plain)).paymentTerms).toBe('net_45');
  });
});

describe('the supplier quotes on our terms', () => {
  test('the quotation page shows them (label) and ignores a value the supplier sends', async () => {
    const { rfq } = await sentRfq({ paymentTerms: 'net_60' });
    const token = await K.tokenOf(rfq, K.s1);
    const view = await K.portal.get(token);
    expect(view.status).toBe(200);
    expect(view.body.data.rfq).toMatchObject({ paymentTerms: 'net_60', paymentTermsLabel: 'Net 60 days' });

    const res = await K.portal.quote(token, K.portalBody([[100, 9]], { paymentTerms: 'advance' }));
    expect(res.status).toBe(200);
    const quote = await VendorQuote.findOne({ vendorRFQ: rfq._id, supplier: K.s1._id }).lean();
    expect(quote.paymentTerms).toBe('net_60');
  });

  test('a quote entered by the purchase team takes the RFQ terms; changing them on the quote is ignored', async () => {
    const { rfq, lines } = await sentRfq({ paymentTerms: 'net_15' });
    const res = await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/quote`, { ...K.quoteBody(rfq, K.s1, [[lines[0][0], 100, 10]]), paymentTerms: 'advance' });
    expect(res.quote.paymentTerms).toBe('net_15');
    const stored = await VendorQuote.findById(res.quote._id).lean();
    await K.BUYER.ok.put(`/inventory/rfq/quote/${res.quote._id}`, { paymentTerms: 'cod', remarks: 'rate checked', revision: stored.revision || 0 });
    const after = await VendorQuote.findById(res.quote._id).lean();
    expect(after).toMatchObject({ paymentTerms: 'net_15', remarks: 'rate checked' });
  });

  test('a supplier revising through its link keeps the warranty terms the purchase team entered', async () => {
    const { rfq, lines } = await sentRfq();
    const recorded = (await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/quote`, { ...K.quoteBody(rfq, K.s1, [[lines[0][0], 100, 10]]), warrantyTerms: '12 months on coating' })).quote;
    const token = await K.tokenOf(rfq, K.s1);
    expect((await K.portal.quote(token, K.portalBody([[100, 9.5]]))).status).toBe(200);
    const after = await VendorQuote.findById(recorded._id).lean();
    expect(after.items[0].rate).toBe(9.5);
    expect(after.warrantyTerms).toBe('12 months on coating');
  });
});

describe('the PO takes the RFQ terms and keeps them', () => {
  test('PO from the RFQ: RFQ terms, not the supplier master; locked on the PO; a manual PO can change its own', async () => {
    await K.Supplier.updateOne({ _id: K.s1._id }, { $set: { paymentTerms: '7 days' } });
    const { rfq, lines } = await sentRfq({ paymentTerms: 'net_45' });
    const q1 = await K.quote(rfq, K.s1, [[lines[0][0], 100, 10]]);
    await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    const { purchaseOrders: [made] } = await K.SUPER.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const po = await PurchaseOrder.findById(made._id).lean();
    expect(po.paymentTerms).toBe('net_45');

    K.refused(await K.SUPER.put(`/inventory/purchase-order/${po._id}`, { paymentTerms: 'advance', __v: po.__v }), /payment terms .* come from the RFQ/);
    // Saving the PO with the same terms (the whole form) is fine
    await K.SUPER.ok.put(`/inventory/purchase-order/${po._id}`, { paymentTerms: 'net_45', specialInstructions: 'Pack in bundles', __v: po.__v });

    const manual = await K.SUPER.ok.post('/inventory/purchase-order', {
      supplier: idOf(K.s2), expectedDeliveryDate: day(10), modeOfTransport: 'road', paymentTerms: 'net_30',
      items: [{ itemType: 'other', itemName: K.name('Loose item'), quantity: 5, unit: 'Nos', rate: 20, gstPercent: 0 }],
    });
    const fresh = await PurchaseOrder.findById(manual._id).lean();
    await K.SUPER.ok.put(`/inventory/purchase-order/${manual._id}`, { paymentTerms: 'advance', __v: fresh.__v });
    expect((await PurchaseOrder.findById(manual._id).lean()).paymentTerms).toBe('advance');
  });

  test('a PO made without an RFQ (Create PO on the RFQ list) takes the supplier master terms', async () => {
    await K.Supplier.updateOne({ _id: K.s1._id }, { $set: { paymentTerms: '21 days credit', itemTypes: ['other'] } });
    await K.Supplier.updateMany({ _id: { $in: [K.s2._id, K.s3._id] } }, { $set: { itemTypes: ['ink'] } });
    const mr = await K.mkMr([[K.name('Gum tape'), 40]]);
    // Create PO shows the draft first; Confirm sends the preview's fingerprint
    const po = await fromMrConfirmedOk(K.SUPER, { materialRequisition: idOf(mr) });
    expect(idOf(po.supplier)).toBe(idOf(K.s1));
    expect(po.paymentTerms).toBe('21 days credit');
  });
});
