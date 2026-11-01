/**
 * Problem 8 on the platform: Job Card A cancelled, B made from the same sheet, then A revoked. Owner decision: a
 * revoke is refused while the sheet has another open card. Also the order increase after the quantity grows: the
 * platform's step (POST /job-cards/:id/order-increase) on the open card B, the cancelled A not counted (the current
 * app's panel answers the same question without changing the card).
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, updateQuantity, liveCards, jobCardFlag, answer } from './_chain.js';

export const title = 'Cancel Job Card A, make B, revoke A';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const a = await jobCardOf(t, sheet);
  const cancel = await t.api.post(`/job-cards/${a.id}/cancel`, { reason: 'parity cancel A' });
  const flagAfterCancel = await jobCardFlag(t, sheet);
  const b = await jobCardOf(t, sheet);
  t.fact('cancelAndRemake', { cancel: answer(cancel), sheetFlagAfterCancel: flagAfterCancel, twoDifferentCards: a.id !== b.id });

  await updateQuantity(t, o.sob, 13000);
  const grown = await t.api.post(`/job-cards/${b.id}/order-increase`, {});
  const g = grown.body?.data;
  t.fact('orderIncreaseBeforeRevoke', { applies: grown.status < 300, mode: g?.extraSheets > 0 ? 'increase' : null, reason: g?.note || (grown.status >= 300 ? grown.body?.message : null) || null });
  t.check('the order-increase panel ignores the cancelled card', /Job Cards/.test(g?.note || grown.body?.message || ''), false);

  const revoke = await t.api.post(`/job-cards/${a.id}/revoke`, {});
  t.fact('afterRevoke', { revoke: answer(revoke), activeCardsOnSheet: (await liveCards(t, sheet)).length });
};
