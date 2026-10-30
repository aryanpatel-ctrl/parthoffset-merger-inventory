/**
 * A Job Card's MR through Inventory › Review, line by line (SAP / PeopleSoft style): submitted (then read-only), every
 * line decided at once (approve, approve less with a reason, hold, reject with a reason), the held line decided later,
 * Send for RFQ per line. The figures saved with each decision (stock at review) stay; the live plan moves with stock.
 * Stock: 500 sheets of the paper and 2 Kg of Cyan before the review; 300 more sheets after it.
 */
import { idOf } from '../../lib/client.js';
import {
  PAPER, masters, adjust, paperStock, inkStock, freeStock, jobCardMr, mrPath, getMr, decide, sendForRfq,
  planOf, planLine, decisionsOf, mrState, waitingRows, negatives, answer,
} from './_setup.js';

export const title = 'Job Card MR: submit → review per line (approve / approve less / hold / reject) → held line later → Send for RFQ';

export const run = async (t) => {
  const m = await masters(t);
  await adjust(t, [paperStock(m, 500, 'OPEN-P1'), inkStock(m, 'Process Cyan', 2, 'OPEN-C1')]);
  t.fact('stockBefore', { paper: await freeStock(t, 'paper', m.paper), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) });

  // The Job Card's MR: 2,000 sheets + 1 Kg of each process ink, a draft
  const mr = await jobCardMr(t, m);
  t.fact('draft', { ...mrState(mr), remarks: mr.remarks || null, lines: mr.items.map((l) => ({ type: l.itemType, item: l.itemName, qty: l.quantity, unit: l.unit, linkedToMaster: !!l.item })) });
  t.check('the MR asks the Job Card\'s 2,000 sheets', mr.items.find((l) => l.itemName === PAPER)?.quantity, 2000);

  // Submitted: waiting for review, read-only on the MR side
  const submit = await t.api.post(`${mrPath(mr)}/submit`);
  const refusedBeforeReview = {
    submitAgain: answer(await t.api.post(`${mrPath(mr)}/submit`)),
    editWhileWaiting: answer(await t.api.put(mrPath(mr), { remarks: 'late change' })),
    sendForRfqBeforeReview: answer(await sendForRfq(t, mr)),
  };
  const waiting = await getMr(t, mr);
  t.fact('submitted', { submit: answer(submit), ...mrState(waiting), refused: refusedBeforeReview });
  t.check('a refused edit changes nothing', [waiting.mrStatus, waiting.remarks, waiting.items.map((l) => l.quantity)], ['pending_approval', mr.remarks, [2000, 1, 1, 1, 1]]);

  // Wrong decisions: refused, nothing recorded
  const asAsked = { [PAPER]: { decision: 'approved' }, 'Process Cyan': { decision: 'approved' }, 'Process Magenta': { decision: 'approved' }, 'Process Yellow': { decision: 'approved' }, 'Process Black': { decision: 'approved' } };
  const wrong = {
    onlyOneLine: answer(await decide(t, mr, { [PAPER]: { decision: 'approved' } })),
    approveMoreThanAsked: answer(await decide(t, mr, { ...asAsked, [PAPER]: { decision: 'approved', approvedQty: 2500 } })),
    approveLessWithoutReason: answer(await decide(t, mr, { ...asAsked, [PAPER]: { decision: 'approved', approvedQty: 1800 } })),
    rejectWithoutReason: answer(await decide(t, mr, { ...asAsked, 'Process Black': { decision: 'rejected' } })),
  };
  const stillWaiting = await getMr(t, mr);
  t.fact('wrongDecisions', wrong);
  t.check('refused decisions change nothing', [stillWaiting.mrStatus, decisionsOf(stillWaiting).map((d) => d.decision)], ['pending_approval', [null, null, null, null, null]]);

  // Every line decided at once by the approver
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
  // KNOWN ISSUE: the answer says "3 item(s) are short in stock: send them for RFQ" and counts the held Magenta line, which cannot be sent until decided
  t.fact('reviewed', { answer: answer(reviewed), outcome: reviewed.body?.data?.outcome ?? null, counts: reviewed.body?.data?.counts ?? null, ...mrState(decided), decisions: atReview });
  t.fact('reviewComment', decided.reviewHistory.at(-1)?.comment ?? null);
  t.fact('planAfterReview', planAfterReview);
  t.fact('stockAfterReview', { paper: await freeStock(t, 'paper', m.paper), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) });
  t.check('the approved quantity is never more than asked', atReview.every((d) => d.approved === null || d.approved <= d.asked), true);
  t.check('a held or rejected line has nothing to buy', planAfterReview.filter((p) => ['hold', 'rejected'].includes(p.decision)).map((p) => p.toBuy), [0, 0]);
  t.check('nothing goes to an RFQ before Send for RFQ', planAfterReview.map((p) => p.toRfq), [0, 0, 0, 0, 0]);
  t.check('no MR figure is below zero', negatives(planAfterReview), []);

  // More stock arrives: the decision's figures stay, the live plan moves
  await adjust(t, [paperStock(m, 300, 'OPEN-P2')]);
  const later = await getMr(t, mr);
  t.fact('afterMoreStock', { decisions: decisionsOf(later), paper: await planLine(t, mr, PAPER), stock: await freeStock(t, 'paper', m.paper) });
  t.check('the figures saved with the decision do not move with later stock', decisionsOf(later), atReview);
  t.fact('editAfterApproval', answer(await t.api.put(mrPath(mr), { items: later.items.map((l) => ({ itemType: l.itemType, itemName: l.itemName, quantity: l.quantity + 1, unit: l.unit })) })));

  // Send for RFQ (Review step 3): the approved lines still to buy go to the RFQ list; a held line does not
  const sent = await sendForRfq(t, mr);
  const sendAgain = await sendForRfq(t, mr);
  const planSent = await planOf(t, mr);
  t.fact('sentForRfq', { answer: answer(sent), again: answer(sendAgain), ...mrState(await getMr(t, mr)), plan: planSent, waitingRows: await waitingRows(t, mr) });
  t.check('a held line is not sent for RFQ', planSent.find((p) => p.item === 'Process Magenta')?.toRfq, 0);
  t.check('no MR figure is below zero', negatives(planSent), []);

  // The held line decided later (only held / resubmitted lines are decided again); it waits for its own send
  const notHeld = await decide(t, mr, { 'Process Cyan': { decision: 'hold' } });
  const released = await decide(t, mr, { 'Process Magenta': { decision: 'approved' } });
  const afterRelease = await getMr(t, mr);
  const sendHeld = await sendForRfq(t, mr, ['Process Magenta']);
  const planEnd = await planOf(t, mr);
  t.fact('heldDecidedLater', {
    decideApprovedLineAgain: answer(notHeld), release: answer(released), ...mrState(afterRelease),
    magenta: decisionsOf(afterRelease).find((d) => d.item === 'Process Magenta'), send: answer(sendHeld), plan: planEnd, waitingRows: await waitingRows(t, mr),
  });
  t.check('the released line can be bought once sent', planEnd.find((p) => p.item === 'Process Magenta')?.toRfq, 1);

  // The requester accepts the rejected line: it is dropped for good
  const accepted = await t.api.post(`${mrPath(mr)}/rejected-lines`, { lines: [{ lineId: idOf(afterRelease.items.find((l) => l.itemName === 'Process Black')._id), action: 'accept' }] });
  const end = await getMr(t, mr);
  t.fact('rejectionAccepted', { answer: answer(accepted), ...mrState(end), black: end.items.find((l) => l.itemName === 'Process Black').rejectionLog.map((e) => e.event) });
};
