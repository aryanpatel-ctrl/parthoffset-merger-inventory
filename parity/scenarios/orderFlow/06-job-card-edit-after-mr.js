/**
 * Problem 5 (open): a Job Card can still be edited after its MR exists; its sheets change and the MR no longer
 * fits. Recorded as today's behaviour (facts); the agreed fix goes into intended-changes.json when decided.
 */
import { idOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, answer } from './_chain.js';

export const title = 'Job Card edited (paper cut 2, wastage 50) after its MR → the MR is refused at submit';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const card = await jobCardOf(t, sheet);
  const mr = await mrOf(t, card);

  const edit = await t.api.put(`/job-card-generate/${idOf(card)}`, { paperCut: 2, wastage: 50 });
  const cardAfter = await t.api.ok.get(`/job-card-generate/${idOf(card)}`);
  t.fact('editWithMr', { ...answer(edit), totalSheet: Number(cardAfter.totalSheet), paperSheetQty: Number(cardAfter.paperSheetQty), totalJobSheetQty: Number(cardAfter.totalJobSheetQty) });

  const submit = await t.api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  t.fact('mrSubmit', { status: submit.status, message: submit.body?.message });
};
