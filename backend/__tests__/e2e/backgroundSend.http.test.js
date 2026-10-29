/**
 * Owner request 2026-10-28: the Send button waited for every email / WhatsApp, one after another (RFQ to 2 suppliers
 * ~9 s, PO ~6 s). Now the messages are queued with the send and go out in the background, several at once:
 *  - the answer comes back with the suppliers "sending"; they become "sent" without anyone waiting
 *  - more than one message is in flight at the same time
 *  - a temporary failure (mail server timeout) goes back to "sending" and is retried; on the last try it is "failed"
 *    (never "sending" for ever)
 *  - the PO's email goes the same way
 */
process.env.MESSAGES_IN_BACKGROUND = 'true';
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const flaky = new Set();
let inFlight = 0;
let maxInFlight = 0;
const mockSend = jest.fn(async (mail) => {
  inFlight += 1;
  maxInFlight = Math.max(maxInFlight, inFlight);
  await new Promise((r) => setTimeout(r, 150));
  inFlight -= 1;
  if (flaky.has(mail.to)) throw new Error('Connection timeout (ETIMEDOUT)');
  return { messageId: `m-${mail.to}` };
});
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const K = require('../break/rfq/_kit');
const outbox = require('../../core/utils/outbox');
const OutboxEvent = require('../../core/models/outboxEvent.model');

const { idOf, day } = K;
const { PurchaseOrder } = K.models;

beforeAll(K.connect);
afterAll(K.disconnect);
beforeEach(async () => {
  await K.fresh({ review: false });
  await K.Supplier.updateMany({}, [{ $set: { email: { $concat: [{ $toLower: { $substrCP: ['$supplierName', 11, 5] } }, '@mill.test'] } } }]);
  mockSend.mockClear();
  flaky.clear();
  maxInFlight = 0;
});

const until = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // eslint-disable-next-line no-await-in-loop
    if (await check()) return true;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};
// The first try has run and failed (a new event is "pending" too: wait for its attempt, not just the status)
const tried = async (event) => {
  const now = await OutboxEvent.findById(event._id).lean();
  return now.status === 'pending' && (now.attempts || 0) >= 1;
};
const entriesOf = async (rfq) => (await K.getRfq(rfq)).suppliers.map((e) => ({ name: e.supplier?.supplierName, email: e.emailStatus }));
const sentRfq = async () => {
  const lines = [[K.name('Board'), 100]];
  const mr = await K.mkMr(lines);
  const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1, K.s2, K.s3]));
  const res = await K.BUYER.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'email' });
  return { rfq, res };
};

test('Send RFQ answers at once; the emails go out in the background, several at a time', async () => {
  const { rfq, res } = await sentRfq();
  expect(res.status).toBe(200);
  expect(res.body.message).toMatch(/Sending it to 3 suppliers now/);
  expect(res.body.data.sending).toBe(3);
  // Nothing was waited for: right after the answer the suppliers are still "sending"
  expect((await entriesOf(rfq)).some((e) => e.email === 'sending')).toBe(true);

  expect(await until(async () => (await entriesOf(rfq)).every((e) => e.email === 'sent'))).toBe(true);
  expect(mockSend).toHaveBeenCalledTimes(3);
  expect(maxInFlight).toBeGreaterThan(1);
  const log = (await K.getRfq(rfq)).communicationLog.filter((l) => l.type === 'email_sent');
  expect(log).toHaveLength(3);
});

test('a temporary mail failure goes back to "sending" and is retried; nothing is sent twice', async () => {
  const flakyAddress = (await K.Supplier.findById(K.s2._id).lean()).email;
  flaky.add(flakyAddress);
  const { rfq } = await sentRfq();
  // The others are sent; the flaky one waits for the retry (the event is pending again, 1 minute later)
  expect(await until(async () => {
    const e = await entriesOf(rfq);
    return e.filter((x) => x.email === 'sent').length === 2 && e.some((x) => x.email === 'sending');
  })).toBe(true);
  const event = await OutboxEvent.findOne({ type: 'rfq.sendInvitations' }).lean();
  expect(await until(async () => tried(event))).toBe(true);
  // The background run that made the first try may still be looking for its next event: let it finish, so the
  // retry below runs here and not in that run
  await outbox.whenIdle();
  expect((await OutboxEvent.findById(event._id).lean()).lastError).toMatch(/Will try again/);

  // The mail server is back: the retry sends only the one that failed
  flaky.clear();
  await OutboxEvent.updateOne({ _id: event._id }, { $set: { runAfter: new Date() } });
  await outbox.processPending();
  expect((await entriesOf(rfq)).every((e) => e.email === 'sent')).toBe(true);
  expect(mockSend.mock.calls.filter(([m]) => m.to === flakyAddress)).toHaveLength(2);
  expect(mockSend).toHaveBeenCalledTimes(4);
});

test('on the last try a failure is final: "failed", never "sending" for ever', async () => {
  const flakyAddress = (await K.Supplier.findById(K.s1._id).lean()).email;
  flaky.add(flakyAddress);
  const { rfq } = await sentRfq();
  const event = await OutboxEvent.findOne({ type: 'rfq.sendInvitations' }).lean();
  expect(await until(async () => tried(event))).toBe(true);
  // The background run that made the first try may still be looking for its next event: let it finish, so the
  // retry below runs here and not in that run
  await outbox.whenIdle();
  await OutboxEvent.updateOne({ _id: event._id }, { $set: { runAfter: new Date(), attempts: 4 } });
  await outbox.processPending();
  const e = await entriesOf(rfq);
  expect(e.filter((x) => x.email === 'sent')).toHaveLength(2);
  expect(e.filter((x) => x.email === 'failed')).toHaveLength(1);
  // Nothing left to retry: the queue is done with it; the RFQ page shows the failure (and offers Send again)
  expect((await OutboxEvent.findById(event._id).lean()).status).toBe('done');
  expect((await K.getRfq(rfq)).suppliers.find((x) => x.emailStatus === 'failed').emailError).toMatch(/ETIMEDOUT/);
});

test('Send to supplier on a PO answers at once; its email (with CC) goes out in the background', async () => {
  const po = await K.SUPER.ok.post('/inventory/purchase-order', {
    supplier: idOf(K.s1), expectedDeliveryDate: day(9), modeOfTransport: 'road',
    items: [{ itemType: 'other', itemName: K.name('Glue'), quantity: 5, unit: 'Nos', rate: 20, gstPercent: 0 }],
  });
  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const res = await K.SUPER.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'email', cc: ['accounts@mill.test'] });
  expect(res.status).toBe(200);
  expect(res.body.message).toMatch(/email is going out now/);
  expect(res.body.data.sending).toBe(true);
  expect(await until(async () => (await PurchaseOrder.findById(po._id).lean()).emailStatus === 'sent')).toBe(true);
  const mail = mockSend.mock.calls.find(([m]) => /Purchase Order/.test(m.subject))[0];
  expect(mail.cc).toBe('accounts@mill.test');
  expect(mail.attachments[0].filename).toMatch(/\.pdf$/);
});
