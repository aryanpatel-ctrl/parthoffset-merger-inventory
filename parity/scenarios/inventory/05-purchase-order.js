/**
 * The PO from the review (4 Ream from the local supplier) to the supplier and back: a draft is never sent with a
 * required field empty (mode of transport); it gets its number on submit (approved at once under the approval
 * limit) and is marked sent (manual). Hold (client payment pending) and resume, on the draft and on the sent PO; then
 * cancelled: the award goes back to the review (re-award / release), and released it is to buy again on the MR.
 * The MR's on order / in RFQ / to RFQ after each step.
 */
import {
  PAPER, masters, paperPoThroughReview, poPath, poFacts, csPath, planLine, planOf, negatives, answer, day,
} from './_setup.js';

export const title = 'PO: draft → complete → submit → sent (manual) → hold / resume → cancel → award released to the MR';

const holdHistory = (po) => (po.holdHistory || []).map((h) => ({ action: h.action, reason: h.reason || null }));

export const run = async (t) => {
  const m = await masters(t);
  const { mr, cs, po: draft } = await paperPoThroughReview(t, m);
  const P = poPath(draft);
  const mrPaper = () => planLine(t, mr, PAPER);
  t.fact('draft', { po: poFacts(draft), mrPaper: await mrPaper() });
  t.check('the draft PO is on order on the MR, in Sheets', (await mrPaper()).onOrder, 2000);

  // A draft cannot be submitted or sent with the mode of transport empty, nor dated in the past
  t.fact('refusedIncomplete', {
    submit: answer(await t.api.post(`${P}/submit`)),
    send: answer(await t.api.post(`${P}/send-to-vendor`, { sendVia: 'manual' })),
    pastDeliveryDate: answer(await t.api.put(P, { expectedDeliveryDate: day(-1), modeOfTransport: 'road', __v: draft.__v })),
  });

  // Held while still a draft: it cannot be submitted until resumed
  const draftHold = await t.api.post(`${P}/hold`, { reason: 'client payment pending' });
  const submitHeld = await t.api.post(`${P}/submit`);
  const draftResume = await t.api.post(`${P}/resume`, { note: 'payment received' });
  t.fact('draftHold', { hold: answer(draftHold), submitWhileHeld: answer(submitHeld), resume: answer(draftResume), po: poFacts(await t.api.ok.get(P)) });

  // Completed and submitted: numbered, approved (under the approval limit); then marked sent
  const current = await t.api.ok.get(P);
  const completed = await t.api.put(P, { expectedDeliveryDate: day(10), modeOfTransport: 'road', __v: current.__v });
  const submitted = await t.api.post(`${P}/submit`);
  const afterSubmit = await t.api.ok.get(P);
  t.fact('submitted', { complete: answer(completed), submit: answer(submitted), po: poFacts(afterSubmit), mrPaper: await mrPaper() });
  t.check('a PO is numbered when submitted', /^PO-/.test(afterSubmit.poNumber || ''), true);
  const sent = await t.api.post(`${P}/send-to-vendor`, { sendVia: 'manual' });
  const afterSend = await t.api.ok.get(P);
  t.fact('sent', { answer: answer(sent), po: poFacts(afterSend), sentVia: afterSend.sentVia || null, mrPaper: await mrPaper() });
  t.check('the PO keeps the quotation\'s money once sent', [afterSend.taxableAmount, afterSend.cgstAmount, afterSend.sgstAmount, afterSend.totalAmount], [8000, 480, 480, 8960]);

  // Hold (the supplier is told not to dispatch) and resume; the goods stay on order meanwhile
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
  t.fact('resumed', { answer: answer(resume), again: answer(resumeAgain), po: poFacts(resumed), history: holdHistory(resumed) });

  // Cancelled: nothing on order; the award goes back to the review, so the quantity is "in RFQ" again
  const cancelShort = await t.api.post(`${P}/cancel`, { reason: 'no' });
  const cancel = await t.api.post(`${P}/cancel`, { reason: 'supplier cannot deliver in time' });
  const cancelled = await t.api.ok.get(P);
  const cancelAgain = await t.api.post(`${P}/cancel`, { reason: 'supplier cannot deliver in time' });
  const csPage = await t.approver.ok.get(csPath(cs));
  const cancelledMr = await mrPaper();
  t.fact('cancelled', {
    short: answer(cancelShort), answer: answer(cancel), again: answer(cancelAgain), po: poFacts(cancelled), mrPaper: cancelledMr,
    review: { status: csPage.cs.status, actions: csPage.actions },
  });
  t.check('a cancelled PO is no longer on order', cancelledMr.onOrder, 0);

  // The reviewer releases the open award: the MR has it to buy again (a new RFQ)
  const fallback = await t.approver.ok.get(`${csPath(cs)}/fallback-options?purchaseOrderId=${draft._id}`);
  const drop = await t.approver.post(`${csPath(cs)}/drop-award`, { purchaseOrderId: String(draft._id), reason: 'ask the suppliers again' });
  const plan = await planOf(t, mr);
  t.fact('released', {
    fallback: { open: (fallback.open || []).map((o) => ({ item: o.itemName, qty: o.quantity, unit: o.unit })), options: (fallback.options || []).length },
    answer: answer(drop), review: drop.body?.data?.cs?.status ?? null, rfq: drop.body?.data?.rfq?.rfqStatus ?? null, mrPaper: plan.find((p) => p.item === PAPER),
  });
  t.check('the released quantity is to buy again on the MR', plan.find((p) => p.item === PAPER).toRfq, 2000);
  t.check('no MR figure is below zero', negatives(plan), []);
};
