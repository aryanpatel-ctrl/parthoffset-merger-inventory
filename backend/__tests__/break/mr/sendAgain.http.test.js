/**
 * BREAK 8: a line stock covered at its approval (it never waited for a Send for RFQ) that needs buying later goes
 * back to "Not sent": the RFQ plan holds it (toRfq 0), an RFQ is refused, Send for RFQ (Review step 3) releases it.
 */
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { build, MR, day, idOf } = require('./setup');
const { postStockMovement } = require('../../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../../core/utils/withTransaction');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const ok = (res, label) => { if (res.status >= 400) throw new Error(`${label}: ${res.status} ${res.body?.message}`); return res.body?.data; };
let n = 0;
const jcMr = async (itemName, qty) => {
  n += 1;
  const jc = await h.simpleJobCard(200 + n);
  const mr = await h.R.ok.post(MR, { jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: [{ itemType: 'other', itemName, quantity: qty, unit: 'Pcs' }] });
  ok(await h.submit(mr), 'submit');
  return h.raw(mr);
};

test('older MR raised back to full: the newer covered line is "Not sent" (stored + history), Send for RFQ then lets the RFQ through', async () => {
  await h.addStock({ itemName: 'Again glue', qty: 100 });
  const older = await jcMr('Again glue', 100);
  ok(await h.decide(older, { 'Again glue': { decision: 'approved', approvedQty: 40, reason: 'part of the job only' } }), 'older cut');
  const newer = await jcMr('Again glue', 60);
  ok(await h.decide(newer, { 'Again glue': { decision: 'approved' } }), 'newer covered');
  ok(await h.editDecide(older, { 'Again glue': { decision: 'approved' } }), 'older back to full');
  const doc = await h.raw(newer);
  expect({ pending: doc.items[0].rfqSendPending, awaiting: doc.awaitingRfqSend, last: doc.reviewHistory.at(-1).action }).toEqual({ pending: true, awaiting: true, last: 'send_needed_again' });
  expect((await h.rfqFor(newer, 'Again glue', 60)).status).toBe(400);
  ok(await h.sendFor(newer, ['Again glue']), 'send');
  expect((await h.planOf(newer))['Again glue']).toMatchObject({ toBuy: 60, toRfq: 60 });
  expect((await h.rfqFor(newer, 'Again glue', 60)).status).toBe(201);
  await h.check('send again', newer);
});

test('stock lost without any MR step (a stock movement out): the plan still holds the line until Send for RFQ, which accepts it', async () => {
  const { stock } = await h.addStock({ itemName: 'Lost glue', qty: 50 });
  const mr = await jcMr('Lost glue', 50);
  ok(await h.decide(mr, { 'Lost glue': { decision: 'approved' } }), 'covered');
  expect((await h.raw(mr)).items[0].rfqSendPending).toBe(false);
  await withTransaction((session) => postStockMovement({
    stockId: stock._id, qty: -30, transactionType: 'adjustment', referenceType: 'StockAdjustment', referenceNumber: 'Test loss',
    idempotencyKey: `lost-${Date.now()}`, userId: fx.userId(), remarks: 'lost in a test',
  }, session));
  expect((await h.planOf(mr))['Lost glue']).toMatchObject({ toBuy: 30, toRfq: 0 });
  expect((await h.rfqFor(mr, 'Lost glue', 30)).status).toBe(400);
  ok(await h.sendFor(mr, ['Lost glue']), 'send');
  expect((await h.planOf(mr))['Lost glue']).toMatchObject({ toBuy: 30, toRfq: 30 });
  await h.check('lost stock', mr);
});
