/**
 * Problem 7 on the platform: cancelled things moving forward. Owner decisions: A a cancelled order can't be
 * completed; B nothing is cancelled while a later document is open (the SOB cancel is refused while its ArtWork,
 * Job Sheet and Job Card are open: no cascade); C an MR only from an open Job Card.
 */
import { masters, takeOrder, orderToArtWork, jobSheetOf, jobCardOf, answer, recordStatus } from './_chain.js';

export const title = 'Cancelled order completed; SOB cancel without cascade; MR on a completed Job Card';

export const run = async (t) => {
  const m = await masters(t);

  // A: order cancelled while pending, then completed
  const order = await takeOrder(t, m, { poNo: 'PO-CANCEL', quantity: 10000, artworkKind: 'new', artworkNumber: 'AW-CANCEL' });
  const cancel = await t.api.post(`/orders-received/${order.id}/cancel`, { reason: 'parity' });
  const complete = await t.api.post(`/orders-received/${order.id}/complete`);
  const sobs = (await t.api.ok.get(`/orders-received/${order.id}/flow`)).filter((f) => f.docType === 'SOB');
  t.fact('cancelledOrderCompleted', { cancel: answer(cancel), complete: answer(complete), sobCreated: sobs.length > 0 });

  // B: SOB cancelled with its ArtWork, Job Sheet and Job Card open
  const b = await orderToArtWork(t, m);
  const sheet = await jobSheetOf(t, m, [b]);
  const card = await jobCardOf(t, sheet);
  const sobCancel = await t.api.post(`/sales-order-bookings/${b.sob.id}/cancel`, { reason: 'parity' });
  t.fact('sobCancelled', {
    cancel: answer(sobCancel),
    order: recordStatus((await t.api.ok.get(`/orders-received/${b.order.id}`)).status),
    artWork: recordStatus((await t.api.ok.get(`/art-work/${b.artWork.id}`)).status),
    jobSheet: recordStatus((await t.api.ok.get(`/job-sheets/${sheet.id}`)).status),
    jobCard: recordStatus((await t.api.ok.get(`/job-cards/${card.id}`)).status),
  });

  // C: MR on a completed Job Card
  const c = await orderToArtWork(t, m);
  const cSheet = await jobSheetOf(t, m, [c]);
  const cCard = await jobCardOf(t, cSheet);
  const done = await t.api.post(`/job-cards/${cCard.id}/complete`);
  const mr = await t.api.post(`/job-cards/${cCard.id}/material-requisition`, {});
  t.fact('mrOnCompletedCard', { complete: answer(done), mr: answer(mr) });
};
