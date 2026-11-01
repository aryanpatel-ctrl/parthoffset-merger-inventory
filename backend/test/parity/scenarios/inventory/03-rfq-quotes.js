/**
 * RFQ from the MR lines sent for RFQ: the paper asked by the Ream (the MR counts it in Sheets), our payment terms on the
 * RFQ (every quotation takes them), sent; quotations from a supplier in our state (CGST + SGST), one in another state
 * (IGST) and an unregistered one (no GST); a staff correction and the supplier's own revision through its link; a
 * quotation removed with a reason; sent for Quotation Review (the comparison frozen, the RFQ locked).
 * Quotations have the same unit as the RFQ line: the app refuses one in another unit (recorded).
 */
import { idOf } from '../../lib/client.js';
import {
  PAPER, masters, mrSentForRfq, paperRfqLine, rfqBody, quoteOk, recordQuote, quoteFacts, rfqFacts, planOf, planLine,
  sendForReview, csFacts, waitingRows, negatives, answer, day,
} from './_setup.js';

export const title = 'RFQ: paper in Ream, payment terms, 3 quotations (CGST+SGST / IGST / no GST), correction, supplier revision, removal, send for review';

export const run = async (t) => {
  const m = await masters(t);
  const { local, outside, small } = m.suppliers;
  const mr = await mrSentForRfq(t, m);
  const three = [local, outside, small];

  // Refused: more than the MR still needs (5 Ream = 2,500 Sheets), payment terms not from the list
  t.fact('refusedAtCreate', {
    moreThanNeeded: answer(await t.api.post('/inventory/rfq', rfqBody(mr, [paperRfqLine(m, mr, 5)], three))),
    termsNotFromList: answer(await t.api.post('/inventory/rfq', rfqBody(mr, [paperRfqLine(m, mr, 4)], three, { paymentTerms: 'Net 45 Days' }))),
  });

  // Draft RFQ: 4 Ream = 2,000 Sheets, Net 45 days
  const made = await t.api.post('/inventory/rfq', rfqBody(mr, [paperRfqLine(m, mr, 4)], three, { deliveryTerms: 'Door delivery at our store' }));
  const rfq = made.body.data;
  const R = `/inventory/rfq/${idOf(rfq)}`;
  const planDraft = await planLine(t, mr, PAPER);
  t.fact('draft', {
    answer: answer(made), ...(await rfqFacts(t, rfq)),
    lines: rfq.items.map((l) => ({ item: l.itemName, qty: l.quantity, unit: l.unit, factor: l.conversionFactor, stockUnit: l.stockUom || null })),
    mrPaper: planDraft, waitingRows: await waitingRows(t, mr),
  });
  t.check('the MR counts 4 Ream as 2,000 Sheets in RFQ', [planDraft.inRfq, planDraft.toRfq], [2000, 0]);
  t.fact('quoteOnDraft', answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12 }])));

  const sent = await t.api.post(`${R}/send`, { sendVia: 'manual' });
  t.fact('sent', { answer: answer(sent), ...(await rfqFacts(t, rfq)) });

  // Quotations (in the RFQ's unit; at most what it asks)
  t.fact('refusedQuotes', {
    otherUnit: answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 2000, unit: 'Sheets', rate: 4, gstPercent: 12 }])),
    moreThanAsked: answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 5, unit: 'Ream', rate: 2000, gstPercent: 12 }])),
  });
  const line = (rate, extra = {}) => [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate, gstPercent: 12, deliveryDays: 5, ...extra }];
  // The local supplier adds freight and asks for advance payment: the RFQ's terms stay
  const qLocal = await quoteOk(t, rfq, local, line(2000, { deliveryDays: 3 }), { freightCharges: 500, paymentTerms: 'advance' });
  const afterOne = await rfqFacts(t, rfq);
  const qOutside = await quoteOk(t, rfq, outside, line(1950));
  const qSmall = await quoteOk(t, rfq, small, line(1900));
  t.fact('quotes', { local: quoteFacts(qLocal), outside: quoteFacts(qOutside), small: quoteFacts(qSmall) });
  t.fact('rfqAfterQuotes', { afterOne: afterOne.status, afterThree: await rfqFacts(t, rfq), duplicate: answer(await recordQuote(t, rfq, outside, line(1800))) });
  t.check('every quotation takes the RFQ\'s payment terms', [qLocal, qOutside, qSmall].map((q) => q.paymentTerms), ['net_45', 'net_45', 'net_45']);
  t.check('quotation taxable = quantity × rate (+ charges in the total)', [qLocal, qOutside, qSmall].map((q) => [q.subtotal, q.grandTotal - q.totalGst - q.subtotal]), [[8000, 500], [7800, 0], [7600, 0]]);
  t.check('same state CGST + SGST, other state IGST', [qLocal.isInterState, qOutside.isInterState], [false, true]);
  t.check('an unregistered supplier charges no GST', qSmall.totalGst, 0);

  // A correction by the purchase team (rate given on the phone), then the supplier's own revision through its link
  const fixed = await t.api.put(`/inventory/rfq/quote/${idOf(qOutside)}`, { revision: qOutside.revision || 0, items: line(1925, { rfqItemIndex: 0, deliveryDays: 4 }), remarks: 'rate cut on the phone' });
  const corrected = await t.api.ok.get(`/inventory/rfq/quote/${idOf(qOutside)}`);
  const rfqNow = await t.api.ok.get(R);
  const entry = rfqNow.suppliers.find((s) => idOf(s.supplier) === idOf(outside));
  const link = await t.api.ok.get(`${R}/suppliers/${idOf(entry._id)}/link`);
  const token = String(link.url).split('/').pop();
  const page = await t.site.get(`/vendor-quote/api/${token}`);
  const revised = await t.site.post(`/vendor-quote/api/${token}/quote`, {
    validUntil: day(20), contactName: 'Sales desk', paymentTerms: 'advance',
    items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 4, rate: 1900, gstPercent: 12, deliveryDays: 6 }],
  });
  const afterRevision = await t.api.ok.get(`/inventory/rfq/quote/${idOf(qOutside)}`);
  t.fact('correction', { answer: answer(fixed), quote: quoteFacts(corrected) });
  t.fact('supplierLink', {
    page: { status: page.status, state: page.body?.data?.state ?? null, canSubmit: page.body?.data?.canSubmit ?? null, terms: page.body?.data?.rfq?.paymentTerms ?? null, termsLabel: page.body?.data?.rfq?.paymentTermsLabel ?? null },
    revise: answer(revised), quote: quoteFacts(afterRevision), via: afterRevision.submittedVia || null,
  });
  t.check('the supplier\'s revision keeps our payment terms', afterRevision.paymentTerms, 'net_45');

  // The unregistered supplier's quotation removed (entered against the wrong RFQ)
  const removeShort = await t.api.post(`${R}/quotes/${idOf(qSmall)}/remove`, { reason: 'no' });
  const removed = await t.api.post(`${R}/quotes/${idOf(qSmall)}/remove`, { reason: 'entered against the wrong RFQ' });
  t.fact('removed', { short: answer(removeShort), answer: answer(removed), ...(await rfqFacts(t, rfq)) });

  // Sent for Quotation Review: the comparison is frozen, the RFQ locked; the MR's figures do not move
  const planBefore = await planOf(t, mr);
  const cs = await sendForReview(t, rfq, 'Mumbai is cheapest, Ahmedabad faster');
  const lockedQuote = await recordQuote(t, rfq, small, line(1850));
  const planAfter = await planOf(t, mr);
  t.fact('sentForReview', { cs: csFacts(cs), rfq: await rfqFacts(t, rfq), recordWhileInReview: answer(lockedQuote), mr: planAfter });
  t.check('sending for review does not change what the MR has in RFQ', planAfter, planBefore);
  t.check('no MR figure is below zero', negatives(planAfter), []);
};
