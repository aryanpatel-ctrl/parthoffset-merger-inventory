/**
 * Problem 5 on the platform: a Job Card edited after its MR exists (paper cut 2, wastage 50). Owner decision: the
 * card's paper and quantities are locked while an MR of it is open, so the MR still fits and is submitted.
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, answer } from './_chain.js';

export const title = 'Job Card edited (paper cut 2, wastage 50) after its MR → the MR is refused at submit';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);
  const card = await jobCardOf(t, sheet);
  const mr = await mrOf(t, card);

  const edit = await t.api.patch(`/job-cards/${card.id}`, { paperCut: 2, wastage: 50 });
  const cardAfter = await t.api.ok.get(`/job-cards/${card.id}`);
  t.fact('editWithMr', { ...answer(edit), totalSheet: cardAfter.paperSheets, paperSheetQty: cardAfter.paperSheets, totalJobSheetQty: cardAfter.sheetQuantity + cardAfter.wastage });

  const submit = await t.api.post(`/material-requisitions/${mr.id}/submit`);
  t.fact('mrSubmit', answer(submit));
};
