/**
 * The happy path on the platform: a new job from the order to its MR. What each step creates, its numbers and statuses.
 */
import { masters, orderToArtWork, jobSheetOf, jobCardOf, mrOf, sheetRows, cardRows, jobCardFlag, statusName, typeOf } from './_chain.js';

export const title = 'New job: Order → SOB → ArtWork → Job Sheet → Job Card → MR';

export const run = async (t) => {
  const m = await masters(t);
  t.fact('masters', { clientCode: m.client.code, productCode: m.product.code, productClient: !!(m.product.clientId || m.product.client?.id) });

  // Order (pending) → complete: an SOB; SOB complete: an ArtWork; approved by us
  const o = await orderToArtWork(t, m);
  t.fact('order', { orderNo: o.order.number, status: o.order.status, totalQuantity: o.order.quantity, jobType: o.order.artworkKind });
  t.fact('sob', { sobNo: o.sob.number, orderNo: o.sob.order.number, status: o.sob.status, totalQuantity: o.sob.order.quantity, poNo: o.sob.order.poNo, colors: o.sob.front.colors });
  t.fact('artWork', { artWorkNo: o.artWork.number, sobNo: o.artWork.sob.number, artWorkNumber: o.artWork.order.artworkNumber, status: statusName(o.artWork.status), totalQuantity: o.artWork.order.quantity });
  t.check('the SOB carries the order quantity', o.sob.order.quantity, 10000);
  t.check('the ArtWork belongs to the SOB', o.artWork.sob.number, o.sob.number);

  // Job Sheet: 10,000 cartons at 6 UPS = 1,667 sheets
  const sheet = await jobSheetOf(t, m, [o]);
  t.fact('jobSheet', { status: sheet.status, jobCardFlag: await jobCardFlag(t, sheet), jobSheetQuantity: String(sheet.sheetQuantity), rows: await sheetRows(t, sheet) });
  t.check('job sheet quantity = production ÷ UPS', String(sheet.sheetQuantity), '1667');

  // Job Card from the sheet; the sheet then has one
  const card = await jobCardOf(t, sheet);
  t.fact('jobCard', { totalSheet: card.paperSheets, jobSheetQuantity: card.sheetQuantity, status: statusName(card.status), rows: await cardRows(t, card) });
  t.fact('jobSheetAfterCard', { jobCardFlag: await jobCardFlag(t, sheet) });
  t.check('the Job Card needs the sheet\'s 1,667 sheets', card.paperSheets, 1667);

  // MR from the Job Card: paper in sheets + the process inks
  const mr = await mrOf(t, card);
  const lines = mr.lines.map((l) => ({ type: typeOf(l.itemId), name: l.itemName, quantity: l.quantity, unit: l.uom }));
  t.fact('mr', { status: mr.status, lines });
  t.check('the MR asks the Job Card\'s paper', lines.find((l) => l.type === 'paper')?.quantity, 1667);
};
