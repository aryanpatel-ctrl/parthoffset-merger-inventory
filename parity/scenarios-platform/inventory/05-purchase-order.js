/**
 * Platform version of scenarios/inventory/05: the PO from the review (4 Ream from the local supplier) to the supplier
 * and back. The platform has no PO approval and no submit step (owner decision: no PO approval): a draft is completed
 * and sent, and gets its number when sent ("Draft PO" until then). Hold and resume on the draft and on the sent PO;
 * then cancelled: the need goes straight back to the MR (owner decision), with the MR line's earlier quotes that
 * still hold offered for buying it again (there is no award to release on the review).
 */
import {
  PAPER, masters, paperPoThroughReview, poPath, poFacts, csPath, planLine, planOf, negatives, answer, absent, day,
} from './_setup.js';

export const title = 'PO: draft → complete → submit → sent (manual) → hold / resume → cancel → award released to the MR';

const NO_SUBMIT = 'no PO approval: no submit step (the PO is numbered when sent)';

/** Hold / resume entries of the PO's change documents */
const holdHistory = async (t, po) => (await t.api.ok.get(`/documents/${po.id}/changes`))
  .filter((e) => e.action === 'update' && e.changes.some((c) => c.field === 'on hold'))
  .map((e) => ({ action: e.changes.find((c) => c.field === 'on hold').to ? 'held' : 'resumed', reason: e.reason || null }));

export const run = async (t) => {
  const m = await masters(t);
  const { mr, cs, po: draft } = await paperPoThroughReview(t, m);
  const P = poPath(draft);
  const mrPaper = () => planLine(t, mr, PAPER);
  t.fact('draft', { po: poFacts(draft), mrPaper: await mrPaper() });
  t.check('the draft PO is on order on the MR, in Sheets', (await mrPaper()).onOrder, 2000);

  t.fact('refusedIncomplete', {
    submit: absent(NO_SUBMIT),
    send: answer(await t.api.post(`${P}/send`, { via: 'manual' })),
    pastDeliveryDate: answer(await t.api.patch(P, { deliveryDate: day(-1), modeOfTransport: 'road' })),
  });

  // Held while still a draft: it cannot be sent (the platform's numbering step) until resumed
  const draftHold = await t.api.post(`${P}/hold`, { reason: 'client payment pending' });
  const sendHeld = await t.api.post(`${P}/send`, { via: 'manual' });
  const draftResume = await t.api.post(`${P}/resume`, { note: 'payment received' });
  t.fact('draftHold', { hold: answer(draftHold), submitWhileHeld: answer(sendHeld), resume: answer(draftResume), po: poFacts(await t.api.ok.get(P)) });

  // Completed (no submit on the platform); then sent: numbered now
  const completed = await t.api.patch(P, { deliveryDate: day(10), modeOfTransport: 'road' });
  const afterSubmit = await t.api.ok.get(P);
  t.fact('submitted', { complete: answer(completed), submit: absent(NO_SUBMIT), po: poFacts(afterSubmit), mrPaper: await mrPaper() });
  // No submit step on the platform (owner decision): a draft PO has no number until it is sent
  t.check('a PO has no number until it is sent', afterSubmit.number ?? null, null);
  const sent = await t.api.post(`${P}/send`, { via: 'manual' });
  const afterSend = await t.api.ok.get(P);
  t.check('a PO is numbered when it is sent', /^PO-/.test(afterSend.number || ''), true);
  t.fact('sent', { answer: answer(sent), po: poFacts(afterSend), sentVia: afterSend.sentVia || null, mrPaper: await mrPaper() });
  t.check('the PO keeps the quotation\'s money once sent', [afterSend.taxableAmount, afterSend.cgstAmount, afterSend.sgstAmount, afterSend.totalAmount], [8000, 480, 480, 8960]);

  const holdShort = await t.api.post(`${P}/hold`, { reason: 'no' });
  const hold = await t.api.post(`${P}/hold`, { reason: 'client payment pending' });
  const held = await t.api.ok.get(P);
  const holdAgain = await t.api.post(`${P}/hold`, { reason: 'client payment pending' });
  const heldMr = await mrPaper();
  t.fact('held', { short: answer(holdShort), answer: answer(hold), again: answer(holdAgain), po: poFacts(held), mrPaper: heldMr });
  t.check('a held PO stays on order on the MR', heldMr.onOrder, 2000);
  t.check('a refused second hold changes nothing', poFacts(await t.api.ok.get(P)), poFacts(held));
  const resume = await t.api.post(`${P}/resume`, { note: 'payment received' });
  const resumed = await t.api.ok.get(P);
  const resumeAgain = await t.api.post(`${P}/resume`, { note: '' });
  t.fact('resumed', { answer: answer(resume), again: answer(resumeAgain), po: poFacts(resumed), history: await holdHistory(t, resumed) });

  // Cancelled: nothing on order; on the platform the need goes straight back to the MR
  const cancelShort = await t.api.post(`${P}/cancel`, { reason: 'no' });
  const cancel = await t.api.post(`${P}/cancel`, { reason: 'supplier cannot deliver in time' });
  const cancelled = await t.api.ok.get(P);
  const cancelAgain = await t.api.post(`${P}/cancel`, { reason: 'supplier cannot deliver in time' });
  const review = await t.approver.ok.get(csPath(cs));
  const cancelledMr = await mrPaper();
  t.fact('cancelled', {
    short: answer(cancelShort), answer: answer(cancel), again: answer(cancelAgain), po: poFacts(cancelled), mrPaper: cancelledMr,
    review: { status: review.status, actions: absent('the review answers with no actions summary') },
  });
  t.check('a cancelled PO is no longer on order', cancelledMr.onOrder, 0);

  // Buying it again: the MR line's earlier quotes that still hold (no award to release: the need is already back)
  const fresh = await t.api.ok.get(`/material-requisitions/${mr.id}`);
  const earlier = await t.api.ok.get(`/rfqs/earlier-quotes/${fresh.lines.find((l) => l.itemName === PAPER).id}`);
  const plan = await planOf(t, mr);
  const rfq = await t.api.ok.get(`/rfqs/${cs.rfqId}`);
  t.fact('released', {
    fallback: { open: absent('no open award: the cancelled PO\'s need is back on the MR'), options: earlier.length },
    answer: absent('no award to release'), review: review.status, rfq: rfq.status, mrPaper: plan.find((p) => p.item === PAPER),
  });
  t.check('the released quantity is to buy again on the MR', plan.find((p) => p.item === PAPER).toRfq, 2000);
  t.check('no MR figure is below zero', negatives(plan), []);
};
