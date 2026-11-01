/**
 * Rejected goods back to the supplier and the supplier's decision, on the sent PO (4 Ream = 2,000 Sheets):
 *   delivery 1 (2 Ream): 0.4 Ream rejected → return 1, sent, the supplier will replace it
 *   delivery 2 (1.6 Ream): fills the order first (replacement counts last), 0.4 Ream rejected → return 2, sent, the
 *     supplier settles it by debit note: the PO line is closed short for it, a debit note at the receipt values and a
 *     re-order MR for the job (the original MR untouched)
 *   delivery 3 (0.8 Ream): 0.4 Ream to complete the order, 0.4 Ream replaces return 1
 *   the goods of both returns go back; the debit note is settled
 * The returns, the stock (Sheets), the PO line (Ream) and the job MR's paper after each step.
 */
import { masters as inventoryMasters } from './_setup.js';
import {
  withQuarantine, answer, paperPoSent, poLineFacts, paperStockFacts, mrPaperFacts, grnOk, sendToQc, recordQc, returnOfGrn, returnFacts, sendReturn, decideReturn,
  dispatchReturn, debitNoteFacts, settleDebitNote, reorderFacts,
} from './_receiving.js';

export const title = 'Purchase returns: replacement counted last, debit note + re-order MR, goods back, settled, closed';

const delivery = async (t, m, po, quantity, accepted, rejected, batch) => {
  const grn = await grnOk(t, m, po, quantity, { batch });
  await sendToQc(t, grn);
  const qc = await recordQc(t, grn, accepted, rejected);
  if (qc.status >= 400) throw new Error(`QC → ${qc.status}: ${qc.body?.message}`);
  return { grn, pr: rejected ? await returnOfGrn(t, grn) : null };
};

export const run = async (t) => {
  const m = await withQuarantine(t, await inventoryMasters(t));
  const { mr, po } = await paperPoSent(t, m);
  const figures = async () => ({ stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) });

  // Delivery 1: 2 Ream, 0.4 rejected → return 1, sent; the supplier will replace it
  const d1 = await delivery(t, m, po, 2, 1.6, 0.4, 'MILL-B1');
  const sent1 = await sendReturn(t, d1.pr);
  t.fact('firstReturn', { sent: answer(sent1), return: await returnFacts(t, d1.pr), ...(await figures()) });
  const chosen1 = await decideReturn(t, d1.pr, 'replacement');
  t.fact('replacementChosen', { answer: answer(chosen1), return: await returnFacts(t, d1.pr), ...(await figures()), mrPaper: await mrPaperFacts(t, mr) });
  t.check('a replacement keeps the rejected quantity open on the PO', (await poLineFacts(t, po)).pending, 2.4);

  // Delivery 2: 1.6 Ream fills the order first (nothing of it replaces return 1); 0.4 rejected → return 2
  const d2 = await delivery(t, m, po, 1.6, 1.2, 0.4, 'MILL-B2');
  const afterD2 = await returnFacts(t, d1.pr);
  t.fact('secondDelivery', { return1: afterD2, return2: await returnFacts(t, d2.pr), ...(await figures()) });
  t.check('replacement counts last: a delivery fills the order before it replaces', afterD2.lines[0].replaced, 0);

  // Return 2 settled by debit note: closed short on the PO, a debit note, a re-order MR for the job
  await sendReturn(t, d2.pr);
  const debited = await decideReturn(t, d2.pr, 'debit_note');
  const dn = await debitNoteFacts(t, d2.pr);
  t.fact('debitNote', {
    answer: answer(debited), return: await returnFacts(t, d2.pr), debitNote: dn, reorder: await reorderFacts(t, d2.pr, mr), ...(await figures()), mrPaper: await mrPaperFacts(t, mr),
  });
  // With the PO's freight on those goods as its own line (owner decision 2026-10-31): 0.4 of the 4 Ream's 400 = 40, GST 0%
  t.check('the debit note is for the rejected goods at the receipt rate', dn ? [dn.taxable, dn.gst, dn.total] : null, [840, 96, 936]);

  // Delivery 3: 0.8 Ream, all good: 0.4 completes the order, 0.4 replaces return 1
  await delivery(t, m, po, 0.8, 0.8, 0, 'MILL-B3');
  const replaced = await returnFacts(t, d1.pr);
  t.fact('replacementDelivered', { return1: replaced, return2: await returnFacts(t, d2.pr), ...(await figures()) });
  t.check('the delivery beyond the order replaces return 1', replaced.lines[0].replaced, 0.4);

  // The goods of return 1 go back; then return 2's; the debit note is settled
  const back1 = await dispatchReturn(t, d1.pr);
  t.fact('return1GoodsBack', { answer: answer(back1), return: await returnFacts(t, d1.pr), stock: await paperStockFacts(t, m) });
  const back2 = await dispatchReturn(t, d2.pr);
  t.fact('return2GoodsBack', { answer: answer(back2), return: await returnFacts(t, d2.pr), debitNote: (await debitNoteFacts(t, d2.pr))?.status ?? null, stock: await paperStockFacts(t, m) });
  const settled = await settleDebitNote(t, d2.pr);
  const end = await figures();
  t.fact('settled', {
    answer: answer(settled), return1: await returnFacts(t, d1.pr), return2: await returnFacts(t, d2.pr), debitNote: (await debitNoteFacts(t, d2.pr))?.status ?? null,
    ...end, mrPaper: await mrPaperFacts(t, mr),
  });
  t.check('nothing is left in quarantine; the PO has all it ordered or closed short', [end.stock.quarantine, end.po.received, end.po.closedShort, end.po.pending], [0, 3.6, 0.4, 0]);
};
