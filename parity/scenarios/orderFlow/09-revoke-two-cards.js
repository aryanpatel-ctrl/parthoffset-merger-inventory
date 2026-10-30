/**
 * Problem 8 (open): Job Card A cancelled, B made from the same sheet, then A revoked → two active cards.
 * Today's behaviour (facts). Also records our order-increase panel's view of the SOB (fixed 2026-10-29: a cancelled
 * card is not counted).
 */
import { idOf, rowsOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, updateQuantity, answer } from './_chain.js';

export const title = 'Cancel Job Card A, make B, revoke A';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const a = await jobCardOf(t, sheet);
  const cancel = await t.api.put(`/job-card-generate/${idOf(a)}`, { status: 3, editReasons: 'Order Hold', cancelReason: 'parity cancel A' });
  const sheetAfterCancel = await t.api.ok.get(`/job-sheet-preparation/${idOf(sheet)}`);
  const b = await jobCardOf(t, sheet);
  t.fact('cancelAndRemake', { cancel: answer(cancel), sheetFlagAfterCancel: sheetAfterCancel.jobCardFlag, twoDifferentCards: idOf(a) !== idOf(b) });

  await updateQuantity(t, o.sob, 13000);
  const panel = await t.api.ok.get(`/inventory/material-requisition/order-increase/${idOf(o.sob)}`);
  t.fact('orderIncreaseBeforeRevoke', { applies: panel.applies, mode: panel.mode || null, reason: panel.reason || null });
  t.check('the order-increase panel ignores the cancelled card', /Job Cards/.test(panel.reason || ''), false);

  const revoke = await t.api.put(`/job-card-generate/${idOf(a)}`, { status: 1, isRevoked: true });
  const filter = encodeURIComponent(JSON.stringify({ jobCardNo: idOf(sheet) }));
  const active = rowsOf(await t.api.ok.get(`/job-card-generate?filter=${filter}&limit=20`));
  t.fact('afterRevoke', { revoke: answer(revoke), activeCardsOnSheet: active.length });
};
