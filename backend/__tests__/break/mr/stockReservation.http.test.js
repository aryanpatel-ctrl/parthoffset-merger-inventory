/**
 * BREAK 6: stock / reservation interplay. Only approved Job Card MRs reserve, oldest approval first; an advance
 * purchase reserves nothing; a held line keeps its reservation, a rejected one releases it; reserved never exceeds
 * on hand; free-stock and rfq-plan agree.
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const ok = (res, label) => { if (res.status >= 400) throw new Error(`${label}: ${res.status} ${res.body?.message}`); return res.body?.data; };
const free = (itemName) => h.R.ok.get(`${MR}/free-stock`, { itemType: 'other', itemName });
let n = 0;
/** A submitted Job Card MR (its own Job Card) asking `qty` of an "other" item */
const jcMr = async (itemName, qty) => {
  n += 1;
  const jc = await h.simpleJobCard(100 + n);
  const mr = await h.R.ok.post(MR, { jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ itemType: 'other', itemName, quantity: qty, unit: 'Pcs' }] });
  ok(await h.submit(mr), 'submit');
  return h.raw(mr);
};

test('two Job Card MRs for a scarce item: the older approval gets its full share, the newer the rest; reserved never above on hand', async () => {
  await h.addStock({ itemName: 'Scarce glue', qty: 100 });
  const m1 = await jcMr('Scarce glue', 70);
  const m2 = await jcMr('Scarce glue', 70);
  ok(await h.decide(m1, { 'Scarce glue': { decision: 'approved' } }), 'approve m1');
  ok(await h.decide(m2, { 'Scarce glue': { decision: 'approved' } }), 'approve m2');
  const fs = await free('Scarce glue');
  expect({ onHand: fs.onHand, reserved: fs.reserved, free: fs.free, holders: fs.reservedFor.map((r) => [r.requisitionNo, r.qty]) })
    .toEqual({ onHand: 100, reserved: 100, free: 0, holders: [[m1.requisitionNo, 70], [m2.requisitionNo, 30]] });
  expect((await h.planOf(m1))['Scarce glue']).toMatchObject({ toBuy: 0 });
  expect((await h.planOf(m2))['Scarce glue']).toMatchObject({ toBuy: 40 });
  // m1 covered at its approval: it does not wait for a Send; m2 does
  expect((await h.raw(m1)).items[0].rfqSendPending).toBe(false);
  expect((await h.raw(m2)).items[0].rfqSendPending).toBe(true);
  await h.check('scarce two', m1);
  await h.check('scarce two', m2);
  // m1 cancelled: m2 takes 70
  ok(await h.R.post(`${MR}/${m1._id}/cancel`, { reason: 'job dropped by client' }), 'cancel m1');
  const fs2 = await free('Scarce glue');
  expect({ reserved: fs2.reserved, free: fs2.free, holders: fs2.reservedFor.map((r) => r.qty) }).toEqual({ reserved: 70, free: 30, holders: [70] });
  await h.check('m1 cancelled', m2);
});

test('approval order, not creation order, decides who is served first', async () => {
  await h.addStock({ itemName: 'Order glue', qty: 50 });
  const older = await jcMr('Order glue', 40);
  const newer = await jcMr('Order glue', 40);
  ok(await h.decide(newer, { 'Order glue': { decision: 'approved' } }), 'approve newer first');
  ok(await h.decide(older, { 'Order glue': { decision: 'approved' } }), 'approve older second');
  const fs = await free('Order glue');
  expect(fs.reservedFor.map((r) => [r.requisitionNo, r.qty])).toEqual([[newer.requisitionNo, 40], [older.requisitionNo, 10]]);
});

test('an advance purchase reserves nothing (before or after approval); a pending Job Card MR reserves nothing either', async () => {
  await h.addStock({ itemName: 'Adv glue', qty: 30 });
  const adv = await h.submittedMr([['Adv glue', 25]]);
  const pend = await jcMr('Adv glue', 10);
  expect(await free('Adv glue')).toMatchObject({ onHand: 30, reserved: 0, free: 30 });
  ok(await h.decide(adv, { 'Adv glue': { decision: 'approved' } }), 'approve advance');
  expect(await free('Adv glue')).toMatchObject({ onHand: 30, reserved: 0, free: 30 });
  // An advance purchase buys its full quantity whatever the stock
  expect((await h.planOf(adv))['Adv glue']).toMatchObject({ toBuy: 25 });
  await h.check('advance', adv);
  await h.check('pending jc', pend);
});

test('held line keeps its reservation; approved for less reserves less; rejected releases; edit decisions follow', async () => {
  await h.addStock({ itemName: 'Hold glue', qty: 60 });
  n += 1;
  const jc = await h.simpleJobCard(100 + n);
  const mr0 = await h.R.ok.post(MR, { jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ itemType: 'other', itemName: 'Hold glue', quantity: 50, unit: 'Pcs' }, { itemType: 'other', itemName: 'Hold tape', quantity: 1, unit: 'Pcs' }] });
  ok(await h.submit(mr0), 'submit');
  const mr = await h.raw(mr0);
  // One line approved (the MR is approved), the glue line on hold
  ok(await h.decide(mr, { 'Hold glue': { decision: 'hold' }, 'Hold tape': { decision: 'approved' } }), 'hold');
  expect(await free('Hold glue')).toMatchObject({ reserved: 50, free: 10 });
  expect((await h.planOf(mr))['Hold glue']).toMatchObject({ toBuy: 0 });
  ok(await h.decide(mr, { 'Hold glue': { decision: 'approved', approvedQty: 20, reason: 'job is smaller now' } }), 'release less');
  expect(await free('Hold glue')).toMatchObject({ reserved: 20, free: 40 });
  await h.check('released less', mr);
  ok(await h.editDecide(mr, { 'Hold glue': { decision: 'rejected', reason: 'job cancelled by the client' } }), 'reject by edit');
  expect(await free('Hold glue')).toMatchObject({ reserved: 0, free: 60 });
  await h.check('rejected by edit', mr);
});

test('observation: a Job Card MR whose every line is on hold (never approved) reserves nothing', async () => {
  await h.addStock({ itemName: 'Allhold glue', qty: 60 });
  const mr = await jcMr('Allhold glue', 50);
  ok(await h.decide(mr, { 'Allhold glue': { decision: 'hold' } }), 'hold all');
  expect(await free('Allhold glue')).toMatchObject({ reserved: 0, free: 60 });
});

test('two Job Card MRs approved at the same moment for the same scarce item: reserved = on hand, older-approved first, consistent', async () => {
  await h.addStock({ itemName: 'Race glue', qty: 80 });
  const a = await jcMr('Race glue', 60);
  const b = await jcMr('Race glue', 60);
  const res = await Promise.all([h.decide(a, { 'Race glue': { decision: 'approved' } }), h.decide(b, { 'Race glue': { decision: 'approved' } }, h.C)]);
  res.forEach((r) => expect(r.status).toBe(200));
  const fs = await free('Race glue');
  expect({ reserved: fs.reserved, free: fs.free, sum: fs.reservedFor.reduce((t, r) => t + r.qty, 0) }).toEqual({ reserved: 80, free: 0, sum: 80 });
  // The figures saved with each decision: together they never promise more than was on hand
  const [da, dbb] = [await h.raw(a), await h.raw(b)];
  const promised = [da, dbb].reduce((t, d) => t + Math.max(0, 60 - (d.items[0].stockAtReview?.toRfq ?? 60)), 0);
  expect({ promisedFromStock: promised <= 80 }).toEqual({ promisedFromStock: true });
  await h.check('race a', a);
  await h.check('race b', b);
});

test('a line covered by stock at its approval (not waiting for a Send) loses that stock to an older MR raised back to full: it must not reach the RFQ list without a Send for RFQ', async () => {
  await h.addStock({ itemName: 'Steal glue', qty: 100 });
  const older = await jcMr('Steal glue', 100);
  ok(await h.decide(older, { 'Steal glue': { decision: 'approved', approvedQty: 40, reason: 'part of the job only' } }), 'older cut to 40');
  const newer = await jcMr('Steal glue', 60);
  ok(await h.decide(newer, { 'Steal glue': { decision: 'approved' } }), 'newer approved, covered by stock');
  expect((await h.raw(newer)).items[0].rfqSendPending).toBe(false);
  expect((await h.planOf(newer))['Steal glue']).toMatchObject({ toBuy: 0, toRfq: 0 });
  // The older MR's cut is edited back to the full 100 (approved earlier: served first)
  ok(await h.editDecide(older, { 'Steal glue': { decision: 'approved' } }), 'older back to full');
  const fs = await free('Steal glue');
  expect(fs.reservedFor.map((r) => [r.requisitionNo, r.qty])).toEqual([[older.requisitionNo, 100]]);
  const plan = (await h.planOf(newer))['Steal glue'];
  const doc = await h.raw(newer);
  // Now 60 to buy for the newer MR. Expected: it waits for the approver's Send for RFQ (toRfq 0) or the edit was refused
  const rfq = await h.rfqFor(newer, 'Steal glue', 60);
  expect({ toBuy: plan.toBuy, toRfq: plan.toRfq, waitsForSend: doc.items[0].rfqSendPending === true, rfqWithoutSend: rfq.status }).toEqual({ toBuy: 60, toRfq: 0, waitsForSend: true, rfqWithoutSend: 400 });
});

test('stock-review and free-stock agree with the plan for a Job Card MR (available = reserved + free for that line)', async () => {
  await h.addStock({ itemName: 'Agree glue', qty: 45 });
  const mr = await jcMr('Agree glue', 30);
  const sr = await h.R.ok.get(`${MR}/${mr._id}/stock-review`);
  expect(sr).toBeTruthy();
  ok(await h.decide(mr, { 'Agree glue': { decision: 'approved' } }), 'approve');
  const fs = await free('Agree glue');
  expect(fs).toMatchObject({ onHand: 45, reserved: 30, free: 15 });
  const plan = (await h.planOf(mr))['Agree glue'];
  expect(plan).toMatchObject({ toBuy: 0 });
  await h.check('agree', mr);
});
