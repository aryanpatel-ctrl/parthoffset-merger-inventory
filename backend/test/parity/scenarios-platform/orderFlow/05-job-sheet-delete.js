/**
 * Deleting a Job Sheet whose Job Card has an open MR (problem 4, fixed in the current app 2026-10-29), on the
 * platform: a Job Sheet is cancelled, never deleted. Refused while the MR is open; still refused once the MR is
 * cancelled, while its Job Card is open (owner decision: nothing cancelled while a later document is open: the card
 * is cancelled first, no cascade); then allowed, and a cancelled sheet is not cancelled again.
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, answer, recordStatus } from './_chain.js';

export const title = 'Job Sheet delete with an open MR on its Job Card';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const card = await jobCardOf(t, sheet);
  const mr = await mrOf(t, card);
  const cancelSheet = (reason) => t.api.post(`/job-sheets/${sheet.id}/cancel`, { reason });

  const refused = await cancelSheet('parity');
  const cardNow = await t.api.ok.get(`/job-cards/${card.id}`);
  t.fact('deleteWithOpenMr', { ...answer(refused), cardStatus: recordStatus(cardNow.status) });
  t.check('refused while the MR is open', refused.status >= 400, true);
  t.check('the Job Card stays', recordStatus(cardNow.status), 1);

  await t.api.ok.post(`/material-requisitions/${mr.id}/cancel`, { reason: 'job dropped' });
  const done = await cancelSheet('parity');
  // The platform's next step: the Job Card cancelled first, then the sheet
  await t.api.ok.post(`/job-cards/${card.id}/cancel`, { reason: 'job dropped' });
  const cancelled = await cancelSheet('parity');
  const again = await cancelSheet('again');
  t.fact('deleteAfterMrCancelled', { ...answer(done), again: answer(again) });
  t.check('refused while its Job Card is open, once the MR is cancelled', done.status >= 400, true);
  t.check('allowed once the MR and the Job Card are cancelled', cancelled.status < 300, true);
  t.check('a deleted sheet is not deleted again', again.status >= 400, true);
};
