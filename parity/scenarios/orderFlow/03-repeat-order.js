/**
 * Repeat orders share the artwork number (problem 2, fixed 2026-10-29): editing order Y's SOB (process selection,
 * quantity) changes only order Y, never order X's Job Sheet, Job Card or ArtWork; X's own edits still reach X.
 */
import { idOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, updateQuantity, rowFacts, blackOnly, back } from './_chain.js';

export const title = 'Repeat order Y (same artwork number as X): Y\'s edits stay on Y';

export const run = async (t) => {
  const m = await masters(t);
  const X = await orderToArtWork(t, m, { artWorkNumber: 'AW-REPEAT' });
  const xSheet = await jobSheetOf(t, m, [X]);
  const xCard = await jobCardOf(t, xSheet);
  const Y = await orderToArtWork(t, m, { artWorkNumber: 'AW-REPEAT', repeat: true, processFields: false });
  t.fact('repeat', { yJobType: Y.order.artWork, sameArtWorkNumber: Y.artWork.artWorkNumber === X.artWork.artWorkNumber, yArtWorkNo: Y.artWork.artWorkNo });

  const xRows = async () => ({
    sheet: (await t.api.ok.get(`/job-sheet-preparation/${idOf(xSheet)}`)).artWorkDetails.map(rowFacts),
    card: (await t.api.ok.get(`/job-card-generate/${idOf(xCard)}`)).artWorkDetails.map(rowFacts),
  });
  const before = await xRows();

  // Y's Process Selection → black only (the SOB screen sends the whole SOB, with Y's PO number)
  await t.api.ok.patch(`/sales-order-booking/${idOf(Y.sob)}`, { printingFrontSide: blackOnly(), printingBackSide: back(), poNo: Y.sob.poNo });
  const afterProcess = await xRows();
  t.fact('xAfterYProcess', afterProcess);
  t.check('order X\'s Job Sheet and Job Card rows are unchanged by Y\'s SOB edit', afterProcess, before);

  // Y's quantity → 7,777
  t.check('Update Quantity on Y is accepted', (await updateQuantity(t, Y.sob, 7777)).status, 200);
  const xAw = await t.api.ok.get(`/art-work/${idOf(X.artWork)}`);
  const yAw = await t.api.ok.get(`/art-work/${idOf(Y.artWork)}`);
  t.fact('artWorks', { x: xAw.totalQuantity, y: yAw.totalQuantity });
  t.check('Y\'s ArtWork follows; X\'s stays', [xAw.totalQuantity, yAw.totalQuantity], [10000, 7777]);

  // X's own edit still reaches X's rows
  await t.api.ok.patch(`/sales-order-booking/${idOf(X.sob)}`, { printingFrontSide: blackOnly(), printingBackSide: back(), poNo: X.sob.poNo });
  const own = await xRows();
  t.fact('xAfterOwnEdit', own);
  t.check('X\'s own edit reaches its Job Sheet and Job Card', [own.sheet[0].colors, own.card[0].colors], [blackOnly().colors, blackOnly().colors]);
};
