/**
 * An advance-purchase MR (no Job Card; bought ahead, with its purpose): it buys its full quantity even with free stock
 * on hand, and reserves nothing (the stock stays free for Job Cards). Every line held first: the MR stays in review
 * until they are decided. A Job Card MR made afterwards takes the free stock the advance MR left.
 * Stock: 800 free sheets of the paper before the MR.
 */
import { idOf } from '../../lib/client.js';
import {
  PAPER, day, masters, adjust, paperStock, freeStock, mrPath, getMr, decide, sendForRfq, planOf, planLine,
  decisionsOf, mrState, waitingRows, negatives, approvedJobCardMr, answer,
} from './_setup.js';

export const title = 'Advance-purchase MR: buys its full quantity with stock on hand, reserves nothing; all held → decided later';

export const run = async (t) => {
  const m = await masters(t);
  await adjust(t, [paperStock(m, 800, 'OPEN-P1')]);
  const paper = (quantity) => ({ itemType: 'paper', item: idOf(m.paper), itemModel: 'Paper', itemName: PAPER, quantity, unit: 'Sheets' });
  const cyan = (quantity) => ({ itemType: 'ink', item: idOf(m.ink['Process Cyan']), itemModel: 'InkAndChemical', itemName: 'Process Cyan', quantity, unit: 'Kg' });
  const header = { requestingDepartment: 'production', requiredDate: day(10) };
  const purpose = { category: 'price_increase', text: 'the mill raises its price next month' };

  // Refused: no purpose, a Sales Order MR (the factory buys after the Job Card), a past date, the same item twice
  t.fact('refusedAtCreate', {
    noPurpose: answer(await t.api.post('/inventory/material-requisition', { ...header, items: [paper(1000)] })),
    salesOrder: answer(await t.api.post('/inventory/material-requisition', { ...header, origin: 'sales_order', items: [paper(1000)] })),
    pastRequiredDate: answer(await t.api.post('/inventory/material-requisition', { ...header, origin: 'advance_purchase', purpose, requiredDate: day(-1), items: [paper(1000)] })),
    sameItemTwice: answer(await t.api.post('/inventory/material-requisition', { ...header, origin: 'advance_purchase', purpose, items: [paper(1000), paper(5)] })),
  });

  const made = await t.api.post('/inventory/material-requisition', { ...header, origin: 'advance_purchase', purpose, items: [paper(1000), cyan(5)] });
  const mr = made.body?.data;
  t.fact('created', {
    answer: answer(made), ...mrState(mr), origin: mr.origin, purpose: mr.purpose?.category || null,
    lines: mr.items.map((l) => ({ item: l.itemName, qty: l.quantity, unit: l.unit, hsn: l.hsnCode || null })),
  });

  // Every line on hold: the MR stays in review, cannot be sent or edited
  await t.api.ok.post(`${mrPath(mr)}/submit`);
  const held = await decide(t, mr, { [PAPER]: { decision: 'hold' }, 'Process Cyan': { decision: 'hold' } });
  const inReview = await getMr(t, mr);
  t.fact('allHeld', {
    answer: answer(held), ...mrState(inReview), decisions: decisionsOf(inReview),
    sendWhileHeld: answer(await sendForRfq(t, mr)), editWhileHeld: answer(await t.api.put(mrPath(mr), { remarks: 'late change' })),
    decideOnlyOne: answer(await decide(t, mr, { [PAPER]: { decision: 'approved' } })),
  });
  t.check('an MR with every line on hold stays in review', inReview.mrStatus, 'under_review');

  // Decided later: the paper as asked, Cyan for less
  const later = await decide(t, mr, { [PAPER]: { decision: 'approved' }, 'Process Cyan': { decision: 'approved', approvedQty: 3, reason: 'three tins are enough' } });
  const approved = await getMr(t, mr);
  const plan = await planOf(t, mr);
  const stock = await freeStock(t, 'paper', m.paper);
  t.fact('decidedLater', { answer: answer(later), ...mrState(approved), decisions: decisionsOf(approved), plan, stock });
  t.check('an advance purchase buys its full quantity, stock on hand or not', plan.map((p) => p.need), [1000, 3]);
  t.check('an advance purchase reserves nothing', stock.reserved, 0);

  // Sent for RFQ: to RFQ = what was approved
  const sent = await sendForRfq(t, mr);
  const planSent = await planOf(t, mr);
  t.fact('sentForRfq', { answer: answer(sent), plan: planSent, waitingRows: await waitingRows(t, mr) });
  t.check('to RFQ = the approved quantity', planSent.map((p) => p.toRfq), [1000, 3]);
  t.check('no MR figure is below zero', negatives(planSent), []);

  // A Job Card MR made afterwards takes the free stock; the advance MR's figures do not change
  const job = await approvedJobCardMr(t, m);
  t.fact('jobCardMrAfter', {
    job: { ...mrState(job), paper: await planLine(t, job, PAPER), atReview: decisionsOf(job).find((d) => d.item === PAPER).atReview },
    advance: await planLine(t, mr, PAPER), stock: await freeStock(t, 'paper', m.paper),
  });
  t.check('the advance MR still buys its full quantity', (await planLine(t, mr, PAPER)).toRfq, 1000);
};
