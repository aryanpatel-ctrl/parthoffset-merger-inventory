/**
 * Deleting a Job Sheet whose Job Card has an open MR (problem 4, fixed 2026-10-29): refused while the MR is open;
 * allowed once it is cancelled (the Job Card goes with it); a deleted sheet is not deleted again.
 */
import { idOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, answer } from './_chain.js';

export const title = 'Job Sheet delete with an open MR on its Job Card';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const card = await jobCardOf(t, sheet);
  const mr = await mrOf(t, card);

  const refused = await t.api.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'parity' });
  const cardNow = await t.api.ok.get(`/job-card-generate/${idOf(card)}`);
  t.fact('deleteWithOpenMr', { status: refused.status, message: refused.body?.message, cardStatus: cardNow.status });
  t.check('refused while the MR is open', refused.status, 400);
  t.check('the Job Card stays', cardNow.status, 1);

  await t.api.ok.post(`/inventory/material-requisition/${idOf(mr)}/cancel`, { reason: 'job dropped' });
  const done = await t.api.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'parity' });
  const again = await t.api.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'again' });
  t.fact('deleteAfterMrCancelled', { ...answer(done), again: answer(again) });
  t.check('allowed once the MR is cancelled', done.status < 300, true);
  t.check('a deleted sheet is not deleted again', again.status, 404);
};
