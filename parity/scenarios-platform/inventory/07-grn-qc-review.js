/**
 * Receiving against the sent PO (4 Ream = 2,000 Sheets, landed 4.2 a Sheet): a receipt dated before the PO was sent;
 * a counted quantity that differs from the challan needs its reason; never more than the PO line still has open (a GRN
 * not yet checked counts); sent to QC; the QC accepts 2 Ream and rejects 1 (a purchase return, draft); the manager's
 * review keeps 0.2, retests 0.4, scraps 0.2 Ream (0.2 to go back); the retest passes 0.2 and fails 0.2; two deliveries
 * of one supplier batch in QC together while the PO is put on hold: no new receipt, the goods in hand checked. The
 * stock (Sheets) and the PO line (Ream) after each step. On the platform's API (_receiving.js says how its answers are
 * put in the current app's shapes).
 */
import { masters as inventoryMasters } from './_setup.js';
import {
  withQuarantine, answer, day, paperPoSent, poLineFacts, paperStockFacts, mrPaperFacts, makeGrn, grnOk, sendToQc, recordQc, cancelGrn, grnFacts, returnOfGrn,
  returnFacts, reviewReturn, retestReturn, postIfChecked,
} from './_receiving.js';

export const title = 'GRN → QC → review: receipt date, variance, part delivery, accept / reject, keep / retest / scrap, held PO, one batch in QC together';

export const run = async (t) => {
  const m = await withQuarantine(t, await inventoryMasters(t));
  const { mr, po } = await paperPoSent(t, m);
  const P = `/purchase-orders/${po.id}`;
  t.fact('sentPo', { po: await poLineFacts(t, po), stock: await paperStockFacts(t, m), mrPaper: await mrPaperFacts(t, mr) });

  // A receipt dated two days before the PO was sent (the current app allows up to 7 days before the PO was raised)
  const early = await makeGrn(t, m, po, 1, { receiptDate: day(-2) });
  t.fact('receiptBeforePoSent', answer(early));
  if (early.status < 300) await cancelGrn(t, early.body.data, 'dated before the PO was sent');

  // Counted 3 Ream where the challan says 3.5: refused without the reason, saved with it; then only 1 Ream is open
  const noReason = await makeGrn(t, m, po, 3, { challanQty: 3.5 });
  const grn1 = await grnOk(t, m, po, 3, { challanQty: 3.5, varianceReason: 'transit_shortage' });
  const over = await makeGrn(t, m, po, 1.5, { batch: 'MILL-B9' });
  t.fact('receipt', { varianceWithoutReason: answer(noReason), moreThanOpen: answer(over), grn: await grnFacts(t, grn1), po: await poLineFacts(t, po) });
  t.check('a count that differs from the challan needs its reason', noReason.status >= 400, true);
  t.check('a GRN not yet checked counts against what is open', over.status >= 400, true);

  await sendToQc(t, grn1);
  t.fact('sentToQc', { grn: (await grnFacts(t, grn1)).status, stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) });

  // QC: 2 Ream accepted, 1 Ream rejected (physical damage): a purchase return for it (draft)
  const qc = await recordQc(t, grn1, 2, 1);
  const pr = await returnOfGrn(t, grn1);
  const afterQc = { stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) };
  t.fact('qc', { answer: answer(qc), grn: await grnFacts(t, grn1), ...afterQc, mrPaper: await mrPaperFacts(t, mr), return: pr ? await returnFacts(t, pr) : null });
  t.check('accepted goods are usable, rejected goods in quarantine (Sheets)', [afterQc.stock.usable, afterQc.stock.quarantine], [1000, 500]);
  t.check('stock is valued at landed cost (rate + its share of the freight)', afterQc.stock.value, 6300);
  t.check('only accepted goods count as received on the PO', [afterQc.po.received, afterQc.po.pending], [2, 2]);

  // Review: more than was rejected is refused; keep 0.2, retest 0.4, scrap 0.2 Ream
  const tooMuch = await reviewReturn(t, pr, { keep: 1.2 });
  const reviewed = await reviewReturn(t, pr, { keep: 0.2, retest: 0.4, scrap: 0.2 });
  const afterReview = { stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) };
  t.fact('review', { tooMuch: answer(tooMuch), answer: answer(reviewed), return: await returnFacts(t, pr), ...afterReview, mrPaper: await mrPaperFacts(t, mr) });
  t.check('kept goods are usable and received; scrapped goods are written off and closed short', [afterReview.stock.usable, afterReview.stock.quarantine, afterReview.po.received, afterReview.po.closedShort], [1100, 300, 2.2, 0.2]);

  // Retest: 0.2 Ream passed (usable, received), 0.2 failed (to go back)
  const retested = await retestReturn(t, pr, 0.2, 0.2);
  const afterRetest = { stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) };
  t.fact('retest', { answer: answer(retested), return: await returnFacts(t, pr), ...afterRetest });
  t.check('goods that pass the retest are usable and received', [afterRetest.stock.usable, afterRetest.stock.quarantine, afterRetest.po.received], [1200, 200, 2.4]);

  // The last Ream in two deliveries of one supplier batch (MILL-B2), both in QC together
  const grn2 = await grnOk(t, m, po, 0.6, { batch: 'MILL-B2' });
  const grn3 = await grnOk(t, m, po, 0.4, { batch: 'MILL-B2' });
  const sent2 = await sendToQc(t, grn2);
  const sent3 = await sendToQc(t, grn3);
  t.fact('sameBatchInQc', { sent: [answer(sent2), answer(sent3)], stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) });

  // The PO on hold (client payment pending): a new receipt is refused; the goods already in hand are checked
  await t.api.ok.post(`${P}/hold`, { reason: 'client payment pending' });
  const newGrn = await makeGrn(t, m, po, 0.2, { batch: 'MILL-B3' });
  const qcHeld = await recordQc(t, grn2, 0.6, 0);
  t.fact('heldPo', { newReceipt: answer(newGrn), qcOfGoodsInHand: answer(qcHeld), po: await poLineFacts(t, po) });
  t.check('a held PO takes no new receipt', newGrn.status >= 400, true);
  await t.api.ok.post(`${P}/resume`, { note: 'payment received' });
  // (The current app records the QC on a held PO but posts it only once the PO is resumed)
  if (qcHeld.status >= 400) await recordQc(t, grn2, 0.6, 0);
  else await postIfChecked(t, grn2);
  await recordQc(t, grn3, 0.4, 0);
  const end = { stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) };
  t.fact('afterHold', {
    grns: [(await grnFacts(t, grn2)).status, (await grnFacts(t, grn3)).status], ...end, mrPaper: await mrPaperFacts(t, mr), return: await returnFacts(t, pr),
  });
  t.check('the PO waits only for the goods still to be replaced', [end.po.received, end.po.closedShort, end.po.pending], [3.4, 0.2, 0.4]);
};
