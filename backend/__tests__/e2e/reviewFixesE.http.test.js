/**
 * Screen-facing fixes from the 2026-10-26 review:
 *   E4. the supplier's return page shows the debit note it would accept: only what is still owed (part re-delivered
 *       before it answered is not debited), not the whole return
 */
const request = require('supertest');
const { setup, ctx, rejectedDelivery, receive } = require('../helpers/inbound');
const { server } = require('../helpers/http');

setup();

test('E4. 30 rejected, 10 re-delivered before the answer: the page offers a debit note for the other 20', async () => {
  const { A } = ctx;
  const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 30, rate: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await receive(po, 10, 0, 'EARLY-10');
  const { url } = await A.ok.get(`/inventory/purchase-return/${pr._id}/supplier-link`);
  const page = await request(server).get(`/vendor-return/api/${url.split('/').pop()}`).set('Accept', 'application/json');
  expect(page.status).toBe(200);
  const view = page.body.data;
  expect(view.canDecide).toBe(true);
  expect(view.pr.totalAmount).toBe(300);
  expect(view.pr.debitNoteAmount).toBe(200);
});
