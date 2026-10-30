/**
 * SOB Update Quantity after the Job Sheet is complete (problem 1, fixed in the current app 2026-10-29), on the platform:
 * the order (which owns the quantity; SOB and ArtWork show it) takes the new carton count; the complete Job Sheet keeps
 * its sheet count and shows what is still to plan; a Job Card and MR made afterwards ask for sheets, never cartons.
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, updateQuantity, sheetRows, quantityLog, answer } from './_chain.js';

export const title = 'Update Quantity 10,000 → 16,000 cartons with a planned Job Sheet (6 UPS)';

export const run = async (t) => {
  const m = await masters(t);
  const o = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [o]);

  const res = await updateQuantity(t, o.sob, 16000);
  t.fact('updateQuantity', answer(res));
  t.check('Update Quantity is accepted', res.status < 300, true);

  const order = await t.api.ok.get(`/orders-received/${o.order.id}`);
  const sob = await t.api.ok.get(`/sales-order-bookings/${o.sob.id}`);
  const aw = await t.api.ok.get(`/art-work/${o.artWork.id}`);
  const js = await t.api.ok.get(`/job-sheets/${sheet.id}`);
  const rows = await sheetRows(t, js);
  t.fact('after', {
    order: order.quantity, sob: sob.order.quantity, artWork: aw.order.quantity, quantityLog: await quantityLog(t, order),
    jobSheetQuantity: String(js.sheetQuantity), rows,
  });
  t.check('order, SOB and ArtWork follow the new quantity', [order.quantity, sob.order.quantity, aw.order.quantity], [16000, 16000, 16000]);
  t.check('the Job Sheet keeps its sheet count (never the carton count)', String(js.sheetQuantity), '1667');
  // The platform says what is still to plan (6,000); the current app keeps production − order (−6,000)
  t.check('the planned row shows what is still to plan', js.rows[0].pendingQty, 6000);

  const card = await jobCardOf(t, js);
  const mr = await mrOf(t, card);
  const paper = mr.lines.find((l) => l.itemId === m.paper.id);
  t.fact('jobCardAndMr', { totalSheet: card.paperSheets, paper: paper?.quantity });
  t.check('Job Card and MR ask for sheets', [card.paperSheets, paper?.quantity], [1667, 1667]);
};
