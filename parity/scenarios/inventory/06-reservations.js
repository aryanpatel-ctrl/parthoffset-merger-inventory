/**
 * Stock reserved for Job Card MRs: an approved Job Card MR keeps the usable stock it needs (oldest approval first);
 * what is left is free. Only free stock can be adjusted away (damage / write-off): more is refused, naming the MR that
 * holds it, and nothing moves. A second Job Card MR finds nothing free; when the first is cancelled, its stock goes to
 * the second (worked out from the documents), while each MR keeps the figures saved at its review.
 * Stock: 2,500 sheets of the paper and 5 Kg of Cyan.
 */
import {
  PAPER, masters, adjust, paperStock, inkStock, freeStock, approvedJobCardMr, mrPath, getMr, sendForRfq,
  planOf, planLine, decisionsOf, mrState, negatives, answer,
} from './_setup.js';

export const title = 'Reservations: Job Card MR keeps its stock; adjusting away more than free is refused; cancel hands it to the next MR';

const consistent = (s) => s.reserved + s.free === s.onHand && s.reserved <= s.onHand;

export const run = async (t) => {
  const m = await masters(t);
  t.fact('opening', await adjust(t, [paperStock(m, 2500, 'OPEN-P1'), inkStock(m, 'Process Cyan', 5, 'OPEN-C1')]));
  const paperStockNow = () => freeStock(t, 'paper', m.paper);

  // MR A approved: 2,000 sheets and 1 Kg of Cyan kept for its Job Card; stock covers those lines, so they wait for no Send
  const a = await approvedJobCardMr(t, m);
  const planA = await planOf(t, a);
  const reservedA = { paper: await paperStockNow(), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) };
  t.fact('approvedA', {
    ...mrState(a), decisions: decisionsOf(a), lines: a.items.map((l) => ({ item: l.itemName, waitingForSend: !!l.rfqSendPending })), plan: planA, stock: reservedA,
    sendCoveredLine: answer(await sendForRfq(t, a, [PAPER])), sendTheRest: answer(await sendForRfq(t, a)),
  });
  t.check('reserved + free = on hand, reserved never above on hand', [consistent(reservedA.paper), consistent(reservedA.cyan)], [true, true]);
  t.check('a covered line has nothing to buy', [planA[0].need, planA[0].toBuy, planA[0].toRfq], [0, 0, 0]);
  t.check('no MR figure is below zero', negatives(planA), []);

  // Adjusting away more than the free 500 sheets: refused at posting (damage and write-off alike), nothing moves
  const damaged = await adjust(t, [paperStock(m, -600, 'OPEN-P1')], { type: 'decrease', reasonCode: 'damaged', reason: 'water damage in the store' });
  const writeOff = await adjust(t, [paperStock(m, -600, 'OPEN-P1')], { type: 'write_off', reasonCode: 'damaged', reason: 'water damage in the store' });
  const afterRefused = await paperStockNow();
  t.fact('refusedBeyondFree', { damaged, writeOff, stock: afterRefused });
  t.check('a refused adjustment changes nothing', afterRefused, reservedA.paper);

  // The free 500 can go
  const freeGone = await adjust(t, [paperStock(m, -500, 'OPEN-P1')], { type: 'decrease', reasonCode: 'damaged', reason: 'water damage in the store' });
  const afterFree = await paperStockNow();
  t.fact('freeAdjustedAway', { adjustment: freeGone, stock: afterFree, mrA: await planLine(t, a, PAPER) });
  t.check('only the free stock went', [afterFree.onHand, afterFree.reserved, afterFree.free], [2000, 2000, 0]);

  // MR B for another Job Card: nothing free, so all of its paper is to buy
  const b = await approvedJobCardMr(t, m);
  const atReviewB = decisionsOf(b);
  t.fact('approvedB', { ...mrState(b), decisions: atReviewB, paper: await planLine(t, b, PAPER), stock: await paperStockNow() });

  // MR A cancelled (the job is dropped): its stock goes to MR B; B's review figures stay as decided
  const cancelShort = await t.api.post(`${mrPath(a)}/cancel`, { reason: '' });
  const cancel = await t.api.post(`${mrPath(a)}/cancel`, { reason: 'job dropped by the client' });
  const afterCancel = await paperStockNow();
  const bNow = await getMr(t, b);
  const planB = await planOf(t, b);
  t.fact('cancelledA', {
    short: answer(cancelShort), answer: answer(cancel), a: mrState(await getMr(t, a)), stock: afterCancel, paperB: planB.find((p) => p.item === PAPER),
    decisionsB: decisionsOf(bNow), oneMoreSheet: await adjust(t, [paperStock(m, -1, 'OPEN-P1')], { type: 'decrease', reasonCode: 'damaged', reason: 'one sheet torn' }),
  });
  t.check('a cancelled MR keeps nothing; the next MR takes it', afterCancel.reservedFor.map((h) => [h.mr, h.qty]), [[b.requisitionNo, 2000]]);
  t.check('the figures saved with B\'s decision do not move', decisionsOf(bNow), atReviewB);
  t.check('reserved + free = on hand, reserved never above on hand', consistent(afterCancel), true);
  t.check('no MR figure is below zero', negatives(planB), []);
};
