/**
 * Quotation Review (comparative statement, CS): only the reviewer (second user) chooses. The ink RFQ is sent back,
 * corrected and sent again (version 2), then one supplier gets it all; the paper RFQ is split by quantity over two
 * suppliers (the outside one quoted only 3 of the 4 Ream). Send for PO makes one draft PO per supplier and RFQ: no
 * number yet, the quotation's units and rates, the RFQ's payment terms (locked), the local supplier's freight shared
 * by its part of the quantity.
 */
import { idOf } from '../../lib/client.js';
import {
  PAPER, INKS, masters, mrSentForRfq, paperRfqLine, inkRfqLines, sentRfq, quoteOk, quoteFacts, rfqFacts, planOf,
  sendForReview, csPath, csFacts, poPath, poFacts, negatives, answer,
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
  const reviewerPage = await t.approver.ok.get(csPath(inkCs));
  t.fact('inReview', {
    paper: csFacts(paperCs), ink: csFacts(inkCs), reviewer: { canSelect: reviewerPage.canSelect, actions: reviewerPage.actions },
    correctWhileInReview: answer(await t.api.put(`/inventory/rfq/quote/${idOf(inkQuotes.outside)}`, { revision: 0, items: inks(430).map((l, i) => ({ rfqItemIndex: i, ...l })) })),
  });

  // Ink: sent back to the buyer, corrected, sent again (same CS, version 2), one supplier gets it all
  const inkRefused = {
    sendForPoBeforeSelect: answer(await t.approver.post(`${csPath(inkCs)}/send-for-po`)),
    sendBackWithoutRemark: answer(await t.approver.post(`${csPath(inkCs)}/send-back`, { remark: 'no' })),
  };
  const back = await t.approver.post(`${csPath(inkCs)}/send-back`, { remark: 'ask Mumbai for a better rate' });
  const whileReturned = await t.approver.post(`${csPath(inkCs)}/select`, { quoteId: idOf(inkQuotes.outside) });
  const rfqReturned = await rfqFacts(t, inkRfq);
  const corrected = await t.api.put(`/inventory/rfq/quote/${idOf(inkQuotes.outside)}`, { revision: 0, items: inks(430).map((l, i) => ({ rfqItemIndex: i, ...l })) });
  const again = await sendForReview(t, inkRfq, 'Mumbai revised its rate');
  t.fact('inkSentBack', {
    refused: inkRefused, sendBack: answer(back), csAfter: back.body?.data?.cs?.status ?? null, rfq: rfqReturned, selectWhileReturned: answer(whileReturned),
    correction: answer(corrected), again: { ...csFacts(again), previousVersions: (again.previousSnapshots || []).length },
  });
  t.check('a CS sent again keeps its number and counts its version', [again.csNumber, again.version], [inkCs.csNumber, 2]);

  const single = await t.approver.post(`${csPath(inkCs)}/select`, { quoteId: idOf(inkQuotes.outside), selectionReason: 'lowest after revision' });
  const planSelected = await planOf(t, mr);
  t.fact('inkSelected', {
    answer: answer(single), cs: csFacts(single.body.data.cs), rfq: await rfqFacts(t, inkRfq),
    awards: (single.body.data.rfq?.awards || []).map((a) => ({ supplier: a.supplierName, line: a.rfqItemIndex, qty: a.quantity })),
    mrInks: planSelected.filter((p) => INKS.includes(p.item)),
  });
  const inkSent = await t.approver.post(`${csPath(inkCs)}/send-for-po`);
  t.fact('inkSentForPo', { answer: answer(inkSent), cs: inkSent.body?.data?.cs?.status ?? null, pos: (inkSent.body?.data?.purchaseOrders || []).length });

  // Paper: split by quantity (refused: more than the RFQ asks, more than a quotation offers)
  const split = (awards) => t.approver.post(`${csPath(paperCs)}/select`, { awards: awards.map(([q, quantity]) => ({ rfqItemIndex: 0, quoteId: idOf(q), quantity })), selectionReason: 'Mumbai cheaper but offers only 3 Ream' });
  const paperRefused = {
    moreThanRfq: answer(await split([[paperQuotes.outside, 3], [paperQuotes.local, 2]])),
    moreThanQuoted: answer(await split([[paperQuotes.outside, 4]])),
  };
  const splitOk = await split([[paperQuotes.outside, 3], [paperQuotes.local, 1]]);
  const paperSent = await t.approver.post(`${csPath(paperCs)}/send-for-po`);
  t.fact('paperSplit', {
    refused: paperRefused, answer: answer(splitOk), cs: csFacts(splitOk.body.data.cs),
    awards: (splitOk.body.data.rfq?.awards || []).map((a) => ({ supplier: a.supplierName, qty: a.quantity })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
    sendForPo: answer(paperSent), pos: (paperSent.body?.data?.purchaseOrders || []).length,
  });

  // The draft POs (sorted by supplier, then first item)
  const made = [...inkSent.body.data.purchaseOrders, ...paperSent.body.data.purchaseOrders];
  const pos = [];
  for (const p of made) pos.push(await t.api.ok.get(poPath(p)));
  const facts = pos.map(poFacts).sort((a, b) => `${a.supplier}|${a.lines[0].item}`.localeCompare(`${b.supplier}|${b.lines[0].item}`));
  t.fact('draftPos', facts);
  t.check('draft POs have no number yet', facts.map((p) => [p.po, p.status]), facts.map(() => [null, 'draft']));
  t.check('every PO takes the RFQ\'s payment terms', facts.map((p) => p.terms), facts.map(() => 'net_45'));

  // PO money = the awarded quotation's money for the awarded quantity
  const inkPo = facts.find((p) => p.lines[0].item === INKS[0]);
  const paperPos = facts.filter((p) => p.lines[0].item === PAPER);
  const outsideInk = await t.api.ok.get(`/inventory/rfq/quote/${idOf(inkQuotes.outside)}`);
  t.check('the ink PO = the whole awarded quotation', [inkPo.supplier, inkPo.taxable, inkPo.gst, inkPo.total], [outside.supplierName, outsideInk.subtotal, outsideInk.totalGst, outsideInk.grandTotal]);
  t.check('each paper PO line = quoted rate × awarded quantity', paperPos.map((p) => [p.supplier, p.lines[0].qty, p.lines[0].rate, p.lines[0].taxable]),
    [[outside.supplierName, 3, 1900, 5700], [local.supplierName, 1, 2000, 2000]].sort((a, b) => a[0].localeCompare(b[0])));
  t.check('the split POs add up to the RFQ quantity', paperPos.reduce((s, p) => s + p.lines[0].qty, 0), 4);
  t.check('GST: same state CGST = SGST, other state IGST only', facts.map((p) => (p.interState ? [p.cgst, p.sgst, r2(p.igst) === r2(p.gst)] : [p.cgst === p.sgst, p.igst, r2(p.cgst + p.sgst) === r2(p.gst)])),
    facts.map((p) => (p.interState ? [0, 0, true] : [true, 0, true])));

  // Terms and rates are the quotation's: refused on the draft
  const localPaper = pos.find((p) => (p.supplierName || p.supplier?.supplierName) === local.supplierName);
  const refusedEdits = {
    changeTerms: answer(await t.api.put(poPath(localPaper), { paymentTerms: 'advance', __v: localPaper.__v })),
    changeRate: answer(await t.api.put(poPath(localPaper), { items: localPaper.items.map((l) => ({ ...l, rate: l.rate + 1 })), __v: localPaper.__v })),
  };
  const unchanged = poFacts(await t.api.ok.get(poPath(localPaper)));
  t.fact('refusedPoEdits', refusedEdits);
  t.check('a refused PO edit changes nothing', unchanged, facts.find((p) => p.supplier === local.supplierName && p.lines[0].item === PAPER));

  // The MR: everything on order (4 Ream = 2,000 Sheets), nothing left in RFQ or to RFQ
  const plan = await planOf(t, mr);
  t.fact('mrAfterSendForPo', plan);
  t.check('the MR has the POs on order in its own unit', plan.map((p) => [p.onOrder, p.inRfq, p.toRfq]), [[2000, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0]]);
  t.check('no MR figure is below zero', negatives(plan), []);
};
