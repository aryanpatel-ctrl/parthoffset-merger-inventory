/**
 * Problem 7 (open): cancelled things still move forward. Today's behaviour (facts):
 *  A a cancelled (pending) order can be completed, B an SOB cancel leaves its ArtWork / Job Sheet / Job Card active,
 *  C an MR can be raised on a completed Job Card.
 */
import { idOf, rowsOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf, answer } from './_chain.js';

export const title = 'Cancelled order completed; SOB cancel without cascade; MR on a completed Job Card';

export const run = async (t) => {
  const m = await masters(t);

  // A: order cancelled while pending, then completed
  const created = await t.api.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), poDate: new Date(Date.now() - 864e5).toISOString(), orderMode: idOf(m.orderMode),
    client: idOf(m.client), product: idOf(m.product), products: [idOf(m.product)], category: idOf(m.category), paperType: idOf(m.paperType),
    poNo: 'PO-CANCEL', gsm: 300, totalQuantity: 10000, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad', isBatchRequired: 'false', artWork: 'new', artWorkNumber: 'AW-CANCEL',
  });
  const order = created?.allCreated ? created.allCreated[0] : (Array.isArray(created) ? created[0] : created);
  const cancel = await t.api.put(`/order-received/${idOf(order)}`, { status: 3, editReasons: 'Order Cancel', cancelReason: 'parity' });
  const complete = await t.api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  // by-order answers with the SOB itself (one document), not a list
  const found = await t.api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(found.body?.data)[0] || found.body?.data;
  t.fact('cancelledOrderCompleted', { cancel: answer(cancel), complete: answer(complete), sobCreated: !!sob?.sobNo });

  // B: SOB cancelled with its ArtWork, Job Sheet and Job Card active
  const b = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [b]);
  const card = await jobCardOf(t, sheet);
  const sobCancel = await t.api.put(`/sales-order-booking/${idOf(b.sob)}`, { status: 3, editReasons: 'Order Cancel', cancelReason: 'parity' });
  t.fact('sobCancelled', {
    cancel: answer(sobCancel),
    order: (await t.api.ok.get(`/order-received/${idOf(b.order)}`)).status,
    artWork: (await t.api.ok.get(`/art-work/${idOf(b.artWork)}`)).status,
    jobSheet: (await t.api.ok.get(`/job-sheet-preparation/${idOf(sheet)}`)).status,
    jobCard: (await t.api.ok.get(`/job-card-generate/${idOf(card)}`)).status,
  });

  // C: MR on a completed Job Card
  const c = await orderToArtWork(t, m);
  const cSheet = await jobSheetOf(t, m, [c]);
  const cCard = await jobCardOf(t, cSheet);
  const done = await t.api.put(`/job-card-generate/${idOf(cCard)}/complete`, {});
  const mr = await t.api.post(`/inventory/material-requisition/simple-from-job-card/${idOf(cCard)}`, {});
  t.fact('mrOnCompletedCard', { complete: answer(done), mr: answer(mr) });
};
