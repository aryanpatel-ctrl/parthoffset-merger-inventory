/**
 * Repeat orders share the artwork number (problem 2, fixed in the current app 2026-10-29), on the platform: editing
 * order Y's SOB (process, quantity) changes only order Y, never order X's Job Sheet, Job Card or ArtWork. X's own
 * process edit is tried while X's Job Card is open (the platform refuses SOB edits then: the card keeps the process
 * it was made with).
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, updateQuantity, sheetRows, cardRows, blackOnly, back } from './_chain.js';

export const title = 'Repeat order Y (same artwork number as X): Y\'s edits stay on Y';

export const run = async (t) => {
  const m = await masters(t);
  const X = await orderToArtWork(t, m, { artWorkNumber: 'AW-REPEAT' });
  const xSheet = await jobSheetOf(t, m, [X]);
  const xCard = await jobCardOf(t, xSheet);
  const Y = await orderToArtWork(t, m, { artWorkNumber: 'AW-REPEAT', repeat: true, processFields: false });
  t.fact('repeat', { yJobType: Y.order.artworkKind, sameArtWorkNumber: Y.artWork.order.artworkNumber === X.artWork.order.artworkNumber, yArtWorkNo: Y.artWork.number });

  const xRows = async () => ({
    sheet: await sheetRows(t, await t.api.ok.get(`/job-sheets/${xSheet.id}`)),
    card: await cardRows(t, await t.api.ok.get(`/job-cards/${xCard.id}`)),
  });
  const before = await xRows();

  // Y's Process Selection → black only
  await t.api.ok.patch(`/sales-order-bookings/${Y.sob.id}`, { front: blackOnly(), back: back() });
  const afterProcess = await xRows();
  t.fact('xAfterYProcess', afterProcess);
  t.check('order X\'s Job Sheet and Job Card rows are unchanged by Y\'s SOB edit', afterProcess, before);

  // Y's quantity → 7,777
  t.check('Update Quantity on Y is accepted', (await updateQuantity(t, Y.sob, 7777)).status < 300, true);
  const xAw = await t.api.ok.get(`/art-work/${X.artWork.id}`);
  const yAw = await t.api.ok.get(`/art-work/${Y.artWork.id}`);
  t.fact('artWorks', { x: xAw.order.quantity, y: yAw.order.quantity });
  t.check('Y\'s ArtWork follows; X\'s stays', [xAw.order.quantity, yAw.order.quantity], [10000, 7777]);

  // X's own edit: refused while X's Job Card is open (the answer is not a fact: the current app's step has none)
  await t.api.patch(`/sales-order-bookings/${X.sob.id}`, { front: blackOnly(), back: back() });
  const own = await xRows();
  t.fact('xAfterOwnEdit', own);
  t.check('X\'s own edit reaches its Job Sheet and Job Card', [own.sheet[0].colors, own.card[0].colors], [blackOnly().colors, blackOnly().colors]);
};
