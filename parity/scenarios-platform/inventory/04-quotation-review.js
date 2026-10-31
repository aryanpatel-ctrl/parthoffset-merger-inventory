/**
 * Platform version of scenarios/inventory/04: quotation review. The ink RFQ is sent back, corrected (a new revision
 * on the platform) and sent again, then one supplier gets it all; the paper RFQ is split by quantity over two
 * suppliers (the outside one quoted only 3 of the 4 Ream). Send for PO makes one draft PO per supplier and RFQ: no
 * number yet, the quote's units and rates, the RFQ's payment terms (locked), the local supplier's freight shared by
 * its part of the ordered value. Sent back and sent again, it is the same review in its next version (as the current
 * app); each step's remark is kept, and the review answers what the reviewer may do on it (actions, canSelect).
 */
import {
  PAPER, INKS, masters, mrSentForRfq, paperRfqLine, inkRfqLines, sentRfq, quoteOk, recordQuote, currentQuote, quoteFacts, rfqFacts, planOf,
  sendForReview, csPath, csFacts, choose, poPath, poFacts, negatives, answer, rfqPath,
} from './_setup.js';

export const title = 'Quotation review: send back → version 2 → one supplier; split by quantity; draft POs with locked terms';

const r2 = (v) => Math.round(v * 100) / 100;

export const run = async (t) => {
  const m = await masters(t);
  const { local, outside } = m.suppliers;
  const mr = await mrSentForRfq(t, m);

  const paperRfq = await sentRfq(t, mr, [paperRfqLine(m, mr, 4)], [local, outside]);
  const inkRfq = await sentRfq(t, mr, inkRfqLines(m, mr), [local, outside]);
  const paperQuotes = {
    local: await quoteOk(t, paperRfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12, deliveryDays: 3 }], { freightCharges: 500 }),
    outside: await quoteOk(t, paperRfq, outside, [{ itemName: PAPER, quotedQty: 3, unit: 'Ream', rate: 1900, gstPercent: 12, deliveryDays: 7 }]),
  };
  const inks = (rate) => INKS.map((n) => ({ itemName: n, quotedQty: 1, unit: 'Kg', rate, gstPercent: 18 }));
  const inkQuotes = { local: await quoteOk(t, inkRfq, local, inks(450)), outside: await quoteOk(t, inkRfq, outside, inks(440)) };
  t.fact('quotes', {
    paper: { local: quoteFacts(paperQuotes.local), outside: quoteFacts(paperQuotes.outside) },
    ink: { local: quoteFacts(inkQuotes.local), outside: quoteFacts(inkQuotes.outside) },
  });

  const paperCs = await sendForReview(t, paperRfq, 'two quotations');
  const inkCs = await sendForReview(t, inkRfq, 'two quotations');
  // What the reviewer may do on it: the review's actions and canSelect, as its page reads them
  const reviewerPage = await t.approver.ok.get(csPath(inkCs));
  t.fact('inReview', {
    paper: await csFacts(t, paperCs), ink: await csFacts(t, inkCs), reviewer: { canSelect: reviewerPage.canSelect, actions: reviewerPage.actions },
    correctWhileInReview: answer(await recordQuote(t, inkRfq, outside, inks(430))),
  });

  // Ink: sent back to the buyer, corrected, sent again, one supplier gets it all
  const inkRefused = {
    sendForPoBeforeSelect: answer(await t.approver.post(`${csPath(inkCs)}/send-for-po`)),
    sendBackWithoutRemark: answer(await t.approver.post(`${csPath(inkCs)}/send-back`, { remark: 'no' })),
  };
  const back = await t.approver.post(`${csPath(inkCs)}/send-back`, { remark: 'ask Mumbai for a better rate' });
  const whileReturned = await choose(t, inkCs, { supplier: outside });
  const rfqReturned = await rfqFacts(t, inkRfq);
  const corrected = await recordQuote(t, inkRfq, outside, inks(430));
  const againCs = await sendForReview(t, inkRfq, 'Mumbai revised its rate');
  const again = await csFacts(t, againCs);
  t.fact('inkSentBack', {
    refused: inkRefused, sendBack: answer(back), csAfter: back.body?.data?.status ?? null, rfq: rfqReturned, selectWhileReturned: answer(whileReturned),
    correction: answer(corrected), again: { ...again, previousVersions: again.version - 1 },
  });
  t.check('a CS sent again keeps its number and counts its version', [again.cs, again.version], [inkCs.number, 2]);

  const single = await choose(t, againCs, { supplier: outside, remark: 'lowest after revision' });
  const planSelected = await planOf(t, mr);
  const selected = await csFacts(t, againCs);
  const inkRfqNow = await t.api.ok.get(rfqPath(inkRfq));
  const reviewNow = await t.approver.ok.get(csPath(againCs));
  t.fact('inkSelected', {
    answer: answer(single), cs: selected, rfq: await rfqFacts(t, inkRfq),
    awards: reviewNow.awards.map((a) => ({ supplier: outside.id === a.supplierId ? outside.name : local.name, line: inkRfqNow.lines.findIndex((l) => l.id === a.rfqLineId), qty: a.quantity }))
      .sort((a, b) => a.line - b.line),
    mrInks: planSelected.filter((p) => INKS.includes(p.item)),
  });
  const inkSent = await t.approver.post(`${csPath(againCs)}/send-for-po`);
  t.fact('inkSentForPo', { answer: answer(inkSent), cs: inkSent.body?.data?.review?.status ?? null, pos: (inkSent.body?.data?.poIds || []).length });

  // Paper: split by quantity (refused: more than the RFQ asks, more than a quote offers)
  const split = (awards) => choose(t, paperCs, { split: awards, remark: 'Mumbai cheaper but offers only 3 Ream' });
  const paperRefused = {
    moreThanRfq: answer(await split([[outside, 3], [local, 2]])),
    moreThanQuoted: answer(await split([[outside, 4]])),
  };
  const splitOk = await split([[outside, 3], [local, 1]]);
  const paperCsSplit = await csFacts(t, paperCs);
  const paperSent = await t.approver.post(`${csPath(paperCs)}/send-for-po`);
  const paperReview = await t.approver.ok.get(csPath(paperCs));
  const paperRfqNow = await t.api.ok.get(rfqPath(paperRfq));
  const toSupplier = new Map(paperRfqNow.suppliers.map((s) => [s.supplierId, s.name]));
  t.fact('paperSplit', {
    refused: paperRefused, answer: answer(splitOk), cs: paperCsSplit,
    awards: paperReview.awards.map((a) => ({ supplier: toSupplier.get(a.supplierId), qty: a.quantity / (paperRfqNow.lines[0].quantity / paperRfqNow.lines[0].askedQuantity) }))
      .sort((a, b) => a.supplier.localeCompare(b.supplier)),
    sendForPo: answer(paperSent), pos: (paperSent.body?.data?.poIds || []).length,
  });

  const made = [...inkSent.body.data.poIds, ...paperSent.body.data.poIds];
  const pos = [];
  for (const id of made) pos.push(await t.api.ok.get(poPath(id)));
  const facts = pos.map(poFacts).sort((a, b) => `${a.supplier}|${a.lines[0].item}`.localeCompare(`${b.supplier}|${b.lines[0].item}`));
  t.fact('draftPos', facts);
  t.check('draft POs have no number yet', facts.map((p) => [p.po, p.status]), facts.map(() => [null, 'draft']));
  t.check('every PO takes the RFQ\'s payment terms', facts.map((p) => p.terms), facts.map(() => 'net_45'));

  const inkPo = facts.find((p) => p.lines[0].item === INKS[0]);
  const paperPos = facts.filter((p) => p.lines[0].item === PAPER);
  const outsideInk = currentQuote(await t.api.ok.get(rfqPath(inkRfq)), outside);
  const outsideInkGst = r2(outsideInk.cgstAmount + outsideInk.sgstAmount + outsideInk.igstAmount);
  t.check('the ink PO = the whole awarded quotation', [inkPo.supplier, inkPo.taxable, inkPo.gst, inkPo.total], [outside.name, outsideInk.taxableAmount, outsideInkGst, outsideInk.totalAmount]);
  t.check('each paper PO line = quoted rate × awarded quantity', paperPos.map((p) => [p.supplier, p.lines[0].qty, p.lines[0].rate, p.lines[0].taxable]),
    [[outside.name, 3, 1900, 5700], [local.name, 1, 2000, 2000]].sort((a, b) => a[0].localeCompare(b[0])));
  t.check('the split POs add up to the RFQ quantity', paperPos.reduce((s, p) => s + p.lines[0].qty, 0), 4);
  t.check('GST: same state CGST = SGST, other state IGST only', facts.map((p) => (p.interState ? [p.cgst, p.sgst, r2(p.igst) === r2(p.gst)] : [p.cgst === p.sgst, p.igst, r2(p.cgst + p.sgst) === r2(p.gst)])),
    facts.map((p) => (p.interState ? [0, 0, true] : [true, 0, true])));

  // Terms and rates are the quote's: the platform's PO edit takes neither (they are not fields it changes)
  const localPaper = pos.find((p) => p.supplierName === local.name);
  const refusedEdits = {
    changeTerms: answer(await t.api.patch(poPath(localPaper), { paymentTerms: 'advance' })),
    changeRate: answer(await t.api.patch(poPath(localPaper), { lines: localPaper.lines.map((l) => ({ lineId: l.id, quantity: l.quantity, rate: l.rate + 1 })) })),
  };
  const unchanged = poFacts(await t.api.ok.get(poPath(localPaper)));
  t.fact('refusedPoEdits', refusedEdits);
  t.check('a refused PO edit changes nothing', unchanged, facts.find((p) => p.supplier === local.name && p.lines[0].item === PAPER));

  const plan = await planOf(t, mr);
  t.fact('mrAfterSendForPo', plan);
  t.check('the MR has the POs on order in its own unit', plan.map((p) => [p.onOrder, p.inRfq, p.toRfq]), [[2000, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0]]);
  t.check('no MR figure is below zero', negatives(plan), []);
};
