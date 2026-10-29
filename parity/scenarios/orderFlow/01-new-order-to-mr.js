/**
 * The happy path: a new job from the order to its MR. What each step creates, its numbers and statuses.
 */
import { idOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, rowFacts } from './_chain.js';

export const title = 'New job: Order → SOB → ArtWork → Job Sheet → Job Card → MR';

export const run = async (t) => {
  const m = await masters(t);
  t.fact('masters', { clientCode: m.client.clientCode, productCode: m.product.productCode, productClient: !!m.product.client });

  // Order (pending) → complete: an SOB and an ArtWork are made
  const o = await orderToArtWork(t, m);
  t.fact('order', { orderNo: o.order.orderNo, status: o.order.orderReceivedStatus, totalQuantity: o.order.totalQuantity, jobType: o.order.artWork });
  t.fact('sob', { sobNo: o.sob.sobNo, orderNo: o.sob.orderNo, status: o.sob.salesOrderBookingStatus, totalQuantity: o.sob.totalQuantity, poNo: o.sob.poNo, colors: o.sob.printingFrontSide?.colors });
  t.fact('artWork', { artWorkNo: o.artWork.artWorkNo, sobNo: o.artWork.sobNo, artWorkNumber: o.artWork.artWorkNumber, status: o.artWork.artWorkStatus, totalQuantity: o.artWork.totalQuantity });
  t.check('the SOB carries the order quantity', o.sob.totalQuantity, 10000);
  t.check('the ArtWork belongs to the SOB', o.artWork.sobNo, o.sob.sobNo);

  // Job Sheet: 10,000 cartons at 6 UPS = 1,667 sheets
  const sheet = await jobSheetOf(t, m, [o]);
  t.fact('jobSheet', { status: sheet.jobSheetStatus, jobCardFlag: sheet.jobCardFlag, jobSheetQuantity: String(sheet.jobSheetQuantity), rows: sheet.artWorkDetails.map(rowFacts) });
  t.check('job sheet quantity = production ÷ UPS', String(sheet.jobSheetQuantity), '1667');

  // Job Card from the sheet; the sheet is then marked as having one
  const card = await jobCardOf(t, sheet);
  const sheetAfter = await t.api.ok.get(`/job-sheet-preparation/${idOf(sheet)}`);
  t.fact('jobCard', { totalSheet: Number(card.totalSheet), jobSheetQuantity: Number(card.jobSheetQuantity), status: card.jobCardStatus, rows: card.artWorkDetails.map(rowFacts) });
  t.fact('jobSheetAfterCard', { jobCardFlag: sheetAfter.jobCardFlag });
  t.check('the Job Card needs the sheet\'s 1,667 sheets', Number(card.totalSheet), 1667);

  // MR from the Job Card: paper in sheets + the process inks
  const mr = await mrOf(t, card);
  const lines = (mr.items || []).map((l) => ({ type: l.itemType, name: l.itemName, quantity: Number(l.quantity), unit: l.unit }));
  t.fact('mr', { status: mr.mrStatus, lines });
  t.check('the MR asks the Job Card\'s paper', lines.find((l) => l.type === 'paper')?.quantity, 1667);
};
