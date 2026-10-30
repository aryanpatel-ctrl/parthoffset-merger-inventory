/**
 * Platform version of scenarios/inventory/06: stock reserved for Job Card MRs. An approved job MR keeps the usable
 * stock it needs (by required-by date, then approval time: owner decision); what is left is free. Only free stock can
 * be taken out (scrap): more is refused, naming the MR that holds it, and nothing moves. A second job MR finds nothing
 * free; the first is then cancelled (the job is dropped) and its stock should go to the second.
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

  const a = await approvedJobCardMr(t, m);
  const planA = await planOf(t, a);
  const reservedA = { paper: await paperStockNow(), cyan: await freeStock(t, 'ink', m.ink['Process Cyan']) };
  const waitingA = planA.map((p) => ({ item: p.item, waitingForSend: p.waitingForSend }));
  t.fact('approvedA', {
    ...mrState(a), decisions: decisionsOf(a), lines: waitingA, plan: planA, stock: reservedA,
    sendCoveredLine: answer(await sendForRfq(t, a, [PAPER])), sendTheRest: answer(await sendForRfq(t, a)),
  });
  t.check('reserved + free = on hand, reserved never above on hand', [consistent(reservedA.paper), consistent(reservedA.cyan)], [true, true]);
  t.check('a covered line has nothing to buy', [planA[0].need, planA[0].toBuy, planA[0].toRfq], [0, 0, 0]);
  t.check('no MR figure is below zero', negatives(planA), []);

  // Taking away more than the free 500 sheets (damage and write-off: both a scrap on the platform)
  const damaged = await adjust(t, [paperStock(m, -600, 'OPEN-P1')], { type: 'decrease', reason: 'water damage in the store' });
  const writeOff = await adjust(t, [paperStock(m, -600, 'OPEN-P1')], { type: 'write_off', reason: 'water damage in the store' });
  const afterRefused = await paperStockNow();
  t.fact('refusedBeyondFree', { damaged, writeOff, stock: afterRefused });
  t.check('a refused adjustment changes nothing', afterRefused, reservedA.paper);

  const freeGone = await adjust(t, [paperStock(m, -500, 'OPEN-P1')], { type: 'decrease', reason: 'water damage in the store' });
  const afterFree = await paperStockNow();
  t.fact('freeAdjustedAway', { adjustment: freeGone, stock: afterFree, mrA: await planLine(t, a, PAPER) });
  t.check('only the free stock went', [afterFree.onHand, afterFree.reserved, afterFree.free], [2000, 2000, 0]);

  const b = await approvedJobCardMr(t, m);
  const atReviewB = decisionsOf(b);
  t.fact('approvedB', { ...mrState(b), decisions: atReviewB, paper: await planLine(t, b, PAPER), stock: await paperStockNow() });

  // MR A cancelled (the job is dropped): its stock should go to MR B; B's review figures stay as decided
  const cancelShort = await t.api.post(`${mrPath(a)}/cancel`, { reason: '' });
  const cancel = await t.api.post(`${mrPath(a)}/cancel`, { reason: 'job dropped by the client' });
  const afterCancel = await paperStockNow();
  const bNow = await getMr(t, b);
  const planB = await planOf(t, b);
  t.fact('cancelledA', {
    short: answer(cancelShort), answer: answer(cancel), a: mrState(await getMr(t, a)), stock: afterCancel, paperB: planB.find((p) => p.item === PAPER),
    decisionsB: decisionsOf(bNow), oneMoreSheet: await adjust(t, [paperStock(m, -1, 'OPEN-P1')], { type: 'decrease', reason: 'one sheet torn' }),
  });
  t.check('a cancelled MR keeps nothing; the next MR takes it', afterCancel.reservedFor.map((h) => [h.mr, h.qty]), [[b.number, 2000]]);
  t.check('the figures saved with B\'s decision do not move', decisionsOf(bNow), atReviewB);
  t.check('reserved + free = on hand, reserved never above on hand', consistent(afterCancel), true);
  t.check('no MR figure is below zero', negatives(planB), []);
};
