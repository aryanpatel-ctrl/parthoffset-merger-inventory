/**
 * Platform version of scenarios/inventory/03: RFQ from the MR lines sent for RFQ, the paper asked by the Ream (the MR
 * counts it in Sheets), our payment terms on the RFQ, sent; quotes from a supplier in our state, one in another
 * state and an unregistered one; a correction and the supplier's own revision; a quote removed with a reason; sent
 * for Quotation Review. The platform has no supplier quotation link (the supplier's revision is entered by the
 * purchase team, as a new revision) and no correction in place (a correction is a new revision too).
 */
import {
  PAPER, masters, mrSentForRfq, paperRfqLine, rfqBody, rfqPath, quoteOk, recordQuote, currentQuote, quoteFacts, rfqFacts,
  planOf, planLine, sendForReview, csFacts, waitingRows, negatives, answer, absent,
} from './_setup.js';

export const title = 'RFQ: paper in Ream, payment terms, 3 quotations (CGST+SGST / IGST / no GST), correction, supplier revision, removal, send for review';

export const run = async (t) => {
  const m = await masters(t);
  const { local, outside, small } = m.suppliers;
  const mr = await mrSentForRfq(t, m);
  const three = [local, outside, small];

  t.fact('refusedAtCreate', {
    moreThanNeeded: answer(await t.api.post('/rfqs', rfqBody(mr, [paperRfqLine(m, mr, 5)], three))),
    termsNotFromList: answer(await t.api.post('/rfqs', rfqBody(mr, [paperRfqLine(m, mr, 4)], three, { paymentTerms: 'Net 45 Days' }))),
  });

  const made = await t.api.post('/rfqs', rfqBody(mr, [paperRfqLine(m, mr, 4)], three, { deliveryTerms: 'Door delivery at our store' }));
  const rfq = made.body.data;
  const R = rfqPath(rfq);
  const planDraft = await planLine(t, mr, PAPER);
  t.fact('draft', {
    answer: answer(made), ...(await rfqFacts(t, rfq)),
    lines: rfq.lines.map((l) => ({ item: l.itemName, qty: l.askedQuantity, unit: l.askedUom, factor: l.quantity / l.askedQuantity, stockUnit: l.uom })),
    mrPaper: planDraft, waitingRows: await waitingRows(t, mr),
  });
  t.check('the MR counts 4 Ream as 2,000 Sheets in RFQ', [planDraft.inRfq, planDraft.toRfq], [2000, 0]);
  t.fact('quoteOnDraft', answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12 }])));

  const sent = await t.api.post(`${R}/send`);
  t.fact('sent', { answer: answer(sent), ...(await rfqFacts(t, rfq)) });

  t.fact('refusedQuotes', {
    otherUnit: answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 2000, unit: 'Sheets', rate: 4, gstPercent: 12 }])),
    moreThanAsked: answer(await recordQuote(t, rfq, local, [{ itemName: PAPER, quotedQty: 5, unit: 'Ream', rate: 2000, gstPercent: 12 }])),
  });
  const line = (rate, extra = {}) => [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate, gstPercent: 12, deliveryDays: 5, ...extra }];
  const qLocal = await quoteOk(t, rfq, local, line(2000, { deliveryDays: 3 }), { freightCharges: 500, paymentTerms: 'advance' });
  const afterOne = await rfqFacts(t, rfq);
  const qOutside = await quoteOk(t, rfq, outside, line(1950));
  const qSmall = await quoteOk(t, rfq, small, line(1900));
  t.fact('quotes', { local: quoteFacts(qLocal), outside: quoteFacts(qOutside), small: quoteFacts(qSmall) });
  // A second quote from the same supplier (the current app refuses it as a duplicate; the platform keeps revisions)
  const afterThree = await rfqFacts(t, rfq);
  t.fact('rfqAfterQuotes', { afterOne: afterOne.status, afterThree, duplicate: answer(await recordQuote(t, rfq, outside, line(1800))) });
  t.check('every quotation takes the RFQ\'s payment terms', [qLocal, qOutside, qSmall].map((q) => q.paymentTerms), ['net_45', 'net_45', 'net_45']);
  t.check('quotation taxable = quantity × rate (+ charges in the total)', [qLocal, qOutside, qSmall].map((q) => [q.taxableAmount, Math.round((q.totalAmount - (q.cgstAmount + q.sgstAmount + q.igstAmount) - q.taxableAmount) * 100) / 100]), [[8000, 500], [7800, 0], [7600, 0]]);
  t.check('same state CGST + SGST, other state IGST', [qLocal.isInterState, qOutside.isInterState], [false, true]);
  t.check('an unregistered supplier charges no GST', Math.round((qSmall.cgstAmount + qSmall.sgstAmount + qSmall.igstAmount) * 100) / 100, 0);

  // The correction (rate given on the phone): a new revision on the platform
  const fixed = await recordQuote(t, rfq, outside, line(1925, { deliveryDays: 4 }));
  const corrected = currentQuote(await t.api.ok.get(R), outside);
  // The supplier's own revision: no supplier link on the platform; the purchase team enters it (another revision)
  const revised = await recordQuote(t, rfq, outside, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 1900, gstPercent: 12, deliveryDays: 6 }]);
  const afterRevision = currentQuote(await t.api.ok.get(R), outside);
  t.fact('correction', { answer: answer(fixed), quote: quoteFacts(corrected) });
  t.fact('supplierLink', {
    page: absent('no supplier quotation link'), revise: answer(revised), quote: quoteFacts(afterRevision), via: null,
  });
  t.check('the supplier\'s revision keeps our payment terms', afterRevision.paymentTerms, 'net_45');

  const removeShort = await t.api.post(`${R}/suppliers/${small.id}/remove-quote`, { reason: 'no' });
  const removed = await t.api.post(`${R}/suppliers/${small.id}/remove-quote`, { reason: 'entered against the wrong RFQ' });
  t.fact('removed', { short: answer(removeShort), answer: answer(removed), ...(await rfqFacts(t, rfq)) });

  const planBefore = await planOf(t, mr);
  const cs = await sendForReview(t, rfq);
  const lockedQuote = await recordQuote(t, rfq, small, line(1850));
  const planAfter = await planOf(t, mr);
  t.fact('sentForReview', { cs: await csFacts(t, cs), rfq: await rfqFacts(t, rfq), recordWhileInReview: answer(lockedQuote), mr: planAfter });
  t.check('sending for review does not change what the MR has in RFQ', planAfter, planBefore);
  t.check('no MR figure is below zero', negatives(planAfter), []);
};
