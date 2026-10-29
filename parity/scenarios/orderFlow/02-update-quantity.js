/**
 * SOB Update Quantity after the Job Sheet exists (problem 1, fixed 2026-10-29): the order, SOB and ArtWork follow the
 * new carton count; the planned Job Sheet keeps its sheet count and shows the shortage in pending; a Job Card and MR
 * made afterwards ask for sheets, never cartons.
 */
import { idOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, updateQuantity, rowFacts } from './_chain.js';

export const title = 'Update Quantity 10,000 → 16,000 cartons with a planned Job Sheet (6 UPS)';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);

  const res = await updateQuantity(t, o.sob, 16000);
  t.fact('updateQuantity', { status: res.status, message: res.body?.message });
  t.check('Update Quantity is accepted', res.status, 200);

  const order = await t.api.ok.get(`/order-received/${idOf(o.order)}`);
  const sob = await t.api.ok.get(`/sales-order-booking/${idOf(o.sob)}`);
  const aw = await t.api.ok.get(`/art-work/${idOf(o.artWork)}`);
  const js = await t.api.ok.get(`/job-sheet-preparation/${idOf(sheet)}`);
  const log = (sob.quantityLogs || []).map((l) => ({ from: l.previousQuantity, to: l.newQuantity, reason: l.reason }));
  t.fact('after', {
    order: order.totalQuantity, sob: sob.totalQuantity, artWork: aw.totalQuantity, quantityLog: log,
    jobSheetQuantity: String(js.jobSheetQuantity), rows: js.artWorkDetails.map(rowFacts),
  });
  t.check('order, SOB and ArtWork follow the new quantity', [order.totalQuantity, sob.totalQuantity, aw.totalQuantity], [16000, 16000, 16000]);
  t.check('the Job Sheet keeps its sheet count (never the carton count)', String(js.jobSheetQuantity), '1667');
  t.check('the planned row shows what is still to plan', rowFacts(js.artWorkDetails[0]).pendingQty, -6000);

  const card = await jobCardOf(t, sheet);
  const mr = await mrOf(t, card);
  const paper = (mr.items || []).find((l) => l.itemType === 'paper');
  t.fact('jobCardAndMr', { totalSheet: Number(card.totalSheet), paper: Number(paper?.quantity) });
  t.check('Job Card and MR ask for sheets', [Number(card.totalSheet), Number(paper?.quantity)], [1667, 1667]);
};
