/**
 * Platform version of scenarios/inventory/01: a Job Card's MR through Inventory › Review, line by line, the held line
 * decided later, Send for RFQ per line; the figures saved with each decision stay, the live plan moves with stock.
 * Stock: 500 sheets of the paper and 2 Kg of Cyan before the review; 300 more sheets after it.
 */
import {
  PAPER, masters, adjust, paperStock, inkStock, freeStock, jobCardMr, mrPath, getMr, decide, reviewSummary, sendForRfq,
  planOf, planLine, decisionsOf, mrState, waitingRows, negatives, answer, lineId,
} from './_setup.js';

export const title = 'Job Card MR: submit → review per line (approve / approve less / hold / reject) → held line later → Send for RFQ';

export const run = async (t) => {
  const m = await masters(t);
  await adjust(t, [paperStock(m, 500, 'OPEN-P1'), inkStock(m, 'Process Cyan', 2, 'OPEN-C1')]);
  t.fact('stockBefore', { paper: await freeStock(t, 'paper', m.paper), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) });

  const mr = await jobCardMr(t, m);
  t.fact('draft', {
    ...(mrState(mr)), remarks: mr.remarks || null,
    lines: await Promise.all(mr.lines.map(async (l) => ({ type: (await t.api.ok.get(`/items/${l.itemId}`)).itemType, item: l.itemName, qty: l.quantity, unit: l.uom, linkedToMaster: !!l.itemId }))),
  });
  t.check('the MR asks the Job Card\'s 2,000 sheets', mr.lines.find((l) => l.itemName === PAPER)?.quantity, 2000);

  const submit = await t.api.post(`${mrPath(mr)}/submit`);
  const refusedBeforeReview = {
    submitAgain: answer(await t.api.post(`${mrPath(mr)}/submit`)),
    editWhileWaiting: answer(await t.api.patch(mrPath(mr), { remarks: 'late change' })),
    sendForRfqBeforeReview: answer(await sendForRfq(t, mr)),
  };
  const waiting = await getMr(t, mr);
  t.fact('submitted', { submit: answer(submit), ...(mrState(waiting)), refused: refusedBeforeReview });
  t.check('a refused edit changes nothing', [waiting.status, waiting.remarks, waiting.lines.map((l) => l.quantity)], ['pending_approval', mr.remarks, [2000, 1, 1, 1, 1]]);

  const asAsked = { [PAPER]: { decision: 'approved' }, 'Process Cyan': { decision: 'approved' }, 'Process Magenta': { decision: 'approved' }, 'Process Yellow': { decision: 'approved' }, 'Process Black': { decision: 'approved' } };
  const wrong = {
    onlyOneLine: answer(await decide(t, mr, { [PAPER]: { decision: 'approved' } })),
    approveMoreThanAsked: answer(await decide(t, mr, { ...asAsked, [PAPER]: { decision: 'approved', approvedQty: 2500 } })),
    approveLessWithoutReason: answer(await decide(t, mr, { ...asAsked, [PAPER]: { decision: 'approved', approvedQty: 1800 } })),
    rejectWithoutReason: answer(await decide(t, mr, { ...asAsked, 'Process Black': { decision: 'rejected' } })),
  };
  const stillWaiting = await getMr(t, mr);
  t.fact('wrongDecisions', wrong);
  t.check('refused decisions change nothing', [stillWaiting.status, decisionsOf(stillWaiting).map((d) => d.decision)], ['pending_approval', [null, null, null, null, null]]);

  const reviewed = await decide(t, mr, {
    [PAPER]: { decision: 'approved', approvedQty: 1800, reason: 'one run less this month' },
    'Process Cyan': { decision: 'approved' },
    'Process Magenta': { decision: 'hold' },
    'Process Yellow': { decision: 'approved' },
    'Process Black': { decision: 'rejected', reason: 'black ink is at the press' },
  });
  const decided = await getMr(t, mr);
  const atReview = decisionsOf(decided);
  const planAfterReview = await planOf(t, mr);
  t.fact('reviewed', { answer: answer(reviewed), ...reviewSummary(reviewed), ...(mrState(decided)), decisions: atReview });
  // The review's comment (the current app's last reviewHistory comment) is the reason of its change document
  const log = await t.api.ok.get(`/documents/${mr.id}/changes`);
  t.fact('reviewComment', log.filter((e) => e.action === 'update').at(-1)?.reason ?? null);
  t.fact('planAfterReview', planAfterReview);
  t.fact('stockAfterReview', { paper: await freeStock(t, 'paper', m.paper), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) });
  t.check('the approved quantity is never more than asked', atReview.every((d) => d.approved === null || d.approved <= d.asked), true);
  t.check('a held or rejected line has nothing to buy', planAfterReview.filter((p) => ['hold', 'rejected'].includes(p.decision)).map((p) => p.toBuy), [0, 0]);
  t.check('nothing goes to an RFQ before Send for RFQ', planAfterReview.map((p) => p.toRfq), [0, 0, 0, 0, 0]);
  t.check('no MR figure is below zero', negatives(planAfterReview), []);

  await adjust(t, [paperStock(m, 300, 'OPEN-P2')]);
  const later = await getMr(t, mr);
  t.fact('afterMoreStock', { decisions: decisionsOf(later), paper: await planLine(t, mr, PAPER), stock: await freeStock(t, 'paper', m.paper) });
  t.check('the figures saved with the decision do not move with later stock', decisionsOf(later), atReview);
  t.fact('editAfterApproval', answer(await t.api.patch(mrPath(mr), { lines: later.lines.map((l) => ({ id: l.id, itemId: l.itemId, quantity: l.quantity + 1 })) })));

  const sent = await sendForRfq(t, mr);
  const sendAgain = await sendForRfq(t, mr);
  const planSent = await planOf(t, mr);
  t.fact('sentForRfq', { answer: answer(sent), again: answer(sendAgain), ...(mrState(await getMr(t, mr))), plan: planSent, waitingRows: await waitingRows(t, mr) });
  t.check('a held line is not sent for RFQ', planSent.find((p) => p.item === 'Process Magenta')?.toRfq, 0);
  t.check('no MR figure is below zero', negatives(planSent), []);

  const notHeld = await decide(t, mr, { 'Process Cyan': { decision: 'hold' } });
  const released = await decide(t, mr, { 'Process Magenta': { decision: 'approved' } });
  const afterRelease = await getMr(t, mr);
  const sendHeld = await sendForRfq(t, mr, ['Process Magenta']);
  const planEnd = await planOf(t, mr);
  t.fact('heldDecidedLater', {
    decideApprovedLineAgain: answer(notHeld), release: answer(released), ...(mrState(afterRelease)),
    magenta: decisionsOf(afterRelease).find((d) => d.item === 'Process Magenta'), send: answer(sendHeld), plan: planEnd, waitingRows: await waitingRows(t, mr),
  });
  t.check('the released line can be bought once sent', planEnd.find((p) => p.item === 'Process Magenta')?.toRfq, 1);

  // The requester accepts the rejected line: it is dropped for good (POST /:id/accept-rejection)
  const accepted = await t.api.post(`${mrPath(mr)}/accept-rejection`, { lineIds: [lineId(afterRelease, 'Process Black')] });
  const end = await getMr(t, mr);
  t.fact('rejectionAccepted', { answer: answer(accepted), ...(mrState(end)), black: end.lines.find((l) => l.itemName === 'Process Black').rejectionLog.map((e) => e.event) });
};
