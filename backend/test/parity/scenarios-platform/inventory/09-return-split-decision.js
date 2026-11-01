/**
 * The supplier settles one return partly by replacement and partly by debit note: 1 Ream rejected, 0.6 Ream to be
 * replaced, 0.4 Ream debited (owner decision for the platform: the decision may be split, per line, by quantity). Then
 * the goods go back, the replacement comes, the debit note is settled. The return, the debit note, the re-order MR,
 * the stock (Sheets) and the PO line (Ream) after each step.
 */
import { masters as inventoryMasters } from './_setup.js';
import {
  withQuarantine, answer, paperPoSent, poLineFacts, paperStockFacts, mrPaperFacts, grnOk, sendToQc, recordQc, returnOfGrn, returnFacts, sendReturn, decideReturn,
  dispatchReturn, debitNoteFacts, settleDebitNote, reorderFacts,
} from './_receiving.js';

export const title = 'Purchase return settled 0.6 Ream by replacement, 0.4 Ream by debit note';

export const run = async (t) => {
  const m = await withQuarantine(t, await inventoryMasters(t));
  const { mr, po } = await paperPoSent(t, m);
  const figures = async () => ({ stock: await paperStockFacts(t, m), po: await poLineFacts(t, po) });

  const grn = await grnOk(t, m, po, 4, { batch: 'MILL-B1' });
  await sendToQc(t, grn);
  await recordQc(t, grn, 3, 1);
  const pr = await returnOfGrn(t, grn);
  await sendReturn(t, pr);
  t.fact('sent', { return: await returnFacts(t, pr), ...(await figures()) });

  const split = await decideReturn(t, pr, null, { replacement: 0.6, debitNote: 0.4 });
  t.fact('split', {
    answer: answer(split), return: await returnFacts(t, pr), debitNote: await debitNoteFacts(t, pr), reorder: await reorderFacts(t, pr, mr), ...(await figures()),
    mrPaper: await mrPaperFacts(t, mr),
  });

  // The goods go back; the replacement comes (0.6 Ream, all good); the debit note is settled
  const back = await dispatchReturn(t, pr);
  const repl = await grnOk(t, m, po, 0.6, { batch: 'MILL-B2' });
  await sendToQc(t, repl);
  await recordQc(t, repl, 0.6, 0);
  t.fact('replaced', { goodsBack: answer(back), return: await returnFacts(t, pr), ...(await figures()) });
  const settled = (await debitNoteFacts(t, pr)) ? await settleDebitNote(t, pr) : null;
  t.fact('settled', { answer: settled ? answer(settled) : null, return: await returnFacts(t, pr), debitNote: (await debitNoteFacts(t, pr))?.status ?? null, ...(await figures()), mrPaper: await mrPaperFacts(t, mr) });
};
