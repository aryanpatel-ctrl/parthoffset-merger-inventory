/**
 * Platform version of scenarios/inventory/02: an advance-purchase MR (no Job Card; bought ahead, with its purpose)
 * buys its full quantity even with free stock on hand and reserves nothing; every line held first, decided later;
 * a Job Card MR made afterwards takes the free stock. Stock: 800 free sheets of the paper before the MR.
 * The purpose has its category and text, as the current app; a Sales Order MR is not one of the platform's MR types.
 */
import {
  PAPER, day, masters, adjust, paperStock, freeStock, mrPath, getMr, decide, reviewSummary, sendForRfq, planOf, planLine,
  decisionsOf, mrState, waitingRows, negatives, approvedJobCardMr, answer,
} from './_setup.js';

export const title = 'Advance-purchase MR: buys its full quantity with stock on hand, reserves nothing; all held → decided later';

export const run = async (t) => {
  const m = await masters(t);
  await adjust(t, [paperStock(m, 800, 'OPEN-P1')]);
  const paper = (quantity) => ({ itemId: m.paper.id, quantity });
  const cyan = (quantity) => ({ itemId: m.ink['Process Cyan'].id, quantity });
  const header = { plantId: t.session.org.plantId, requiredBy: day(10) };
  // A purpose category and its text, as the current app
  const purpose = 'the mill raises its price next month';
  const purposeCategory = 'price_increase';
  const make = (body) => t.api.post('/material-requisitions', { ...header, ...body });

  // Refused: no purpose, a Sales Order MR (the factory buys after the Job Card), a past date, the same item twice
  t.fact('refusedAtCreate', {
    noPurpose: answer(await make({ mrType: 'advance', lines: [paper(1000)] })),
    salesOrder: answer(await make({ mrType: 'sales_order', lines: [paper(1000)] })),
    pastRequiredDate: answer(await make({ mrType: 'advance', purposeCategory, purpose, requiredBy: day(-1), lines: [paper(1000)] })),
    sameItemTwice: answer(await make({ mrType: 'advance', purposeCategory, purpose, lines: [paper(1000), paper(5)] })),
  });

  const made = await make({ mrType: 'advance', purposeCategory, purpose, lines: [paper(1000), cyan(5)] });
  const mr = await getMr(t, made.body.data);
  // origin: the platform's MR type; the purpose category and each line's HSN (from the item master) as the current app
  t.fact('created', {
    answer: answer(made), ...mrState(mr), origin: mr.mrType, purpose: mr.purposeCategory ?? null,
    lines: mr.lines.map((l) => ({ item: l.itemName, qty: l.quantity, unit: l.uom, hsn: l.hsnCode || null })),
  });

  await t.api.ok.post(`${mrPath(mr)}/submit`);
  const held = await decide(t, mr, { [PAPER]: { decision: 'hold' }, 'Process Cyan': { decision: 'hold' } });
  const inReview = await getMr(t, mr);
  t.fact('allHeld', {
    answer: answer(held), ...mrState(inReview), decisions: decisionsOf(inReview),
    sendWhileHeld: answer(await sendForRfq(t, mr)), editWhileHeld: answer(await t.api.patch(mrPath(mr), { remarks: 'late change' })),
    decideOnlyOne: answer(await decide(t, mr, { [PAPER]: { decision: 'approved' } })),
  });
  t.check('an MR with every line on hold stays in review', inReview.status, 'under_review');

  // Decided later: the paper as asked, Cyan for less. The platform took the one-line decision above (a held line may
  // stay held), so the paper is approved already: only what is still held is decided now
  const stillHeld = (await getMr(t, mr)).lines.filter((l) => l.decision === 'held').map((l) => l.itemName);
  const laterDecisions = { [PAPER]: { decision: 'approved' }, 'Process Cyan': { decision: 'approved', approvedQty: 3, reason: 'three tins are enough' } };
  const later = await decide(t, mr, Object.fromEntries(Object.entries(laterDecisions).filter(([name]) => stillHeld.includes(name))));
  const approved = await getMr(t, mr);
  const plan = await planOf(t, mr);
  const stock = await freeStock(t, 'paper', m.paper);
  t.fact('decidedLater', { answer: answer(later), ...mrState(approved), decisions: decisionsOf(approved), plan, stock });
  t.check('an advance purchase buys its full quantity, stock on hand or not', plan.map((p) => p.need), [1000, 3]);
  t.check('an advance purchase reserves nothing', stock.reserved, 0);

  const sent = await sendForRfq(t, mr);
  const planSent = await planOf(t, mr);
  t.fact('sentForRfq', { answer: answer(sent), plan: planSent, waitingRows: await waitingRows(t, mr) });
  t.check('to RFQ = the approved quantity', planSent.map((p) => p.toRfq), [1000, 3]);
  t.check('no MR figure is below zero', negatives(planSent), []);

  const job = await approvedJobCardMr(t, m);
  t.fact('jobCardMrAfter', {
    job: { ...mrState(job), paper: await planLine(t, job, PAPER), atReview: decisionsOf(job).find((d) => d.item === PAPER).atReview },
    advance: await planLine(t, mr, PAPER), stock: await freeStock(t, 'paper', m.paper),
  });
  t.check('the advance MR still buys its full quantity', (await planLine(t, mr, PAPER)).toRfq, 1000);
};
