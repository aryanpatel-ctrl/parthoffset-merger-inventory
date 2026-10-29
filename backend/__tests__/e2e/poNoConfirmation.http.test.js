/**
 * Owner decision 2026-10-28: we do not take the supplier's approval of a PO. The supplier's PO page (email /
 * WhatsApp link) only shows the order and its PDF: no "Confirm order" / "Can't accept", no delivery date to give. An
 * older page posting an answer is told so and nothing is recorded; the buyer's "record confirmation" is gone too.
 * POs a supplier answered before still show that answer.
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const mockSend = jest.fn(async () => ({ messageId: 'test-message' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const request = require('supertest');
const db = require('../helpers/db');
const { api, makeUser, server } = require('../helpers/http');
const { legacyConfirm, legacyDecline } = require('../helpers/legacyPoAnswer');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
let A; let supplier; let seq = 0;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Plain Supplier', email: 'orders@plainsupplier.com', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const sentPo = async (sendVia = 'manual') => {
  seq += 1;
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: String(supplier._id), expectedDeliveryDate: day(6), modeOfTransport: 'road', items: [{ itemType: 'other', itemName: `Plain glue ${seq}`, quantity: 10, unit: 'Kg', rate: 10 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia });
  return po;
};
const tokenOf = async (po) => String((await A.ok.get(`/inventory/purchase-order/${po._id}/supplier-link`)).url).split('/').pop();
const page = async (token) => (await request(server).get(`/vendor-po/api/${token}`)).body.data;
const getPo = (po) => A.ok.get(`/inventory/purchase-order/${po._id}`);

test('a sent PO: the supplier page only shows it; an answer posted to it is refused and nothing is recorded', async () => {
  const po = await sentPo();
  const token = await tokenOf(po);
  const view = await page(token);
  expect(view).toMatchObject({ state: 'open', po: { poNumber: expect.stringMatching(/^PO-/) } });
  expect(view.canRespond).toBeUndefined();

  for (const [path, body] of [['confirm', { revision: 0, confirmedDeliveryDate: day(5), contactName: 'Desk' }], ['decline', { revision: 0, reason: 'cannot supply' }]]) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await request(server).post(`/vendor-po/api/${token}/${path}`).send(body);
    expect(res.status).toBe(410);
    expect(res.body.message).toMatch(/No confirmation is needed/);
  }
  const after = await getPo(po);
  expect(after.poStatus).toBe('sent_to_vendor');
  expect(after.supplierResponse?.status || 'pending').toBe('pending');
  expect((after.communicationLog || []).filter((l) => ['confirmed', 'declined'].includes(l.type))).toHaveLength(0);

  // The buyer's "record the supplier's confirmation" is gone
  expect((await A.post(`/inventory/purchase-order/${po._id}/record-confirmation`, { contactName: 'Ramesh', confirmedDeliveryDate: day(5) })).status).toBe(404);
});

test('the PO email asks the supplier to supply, not to confirm', async () => {
  mockSend.mockClear();
  await sentPo('email');
  const mail = mockSend.mock.calls[0][0];
  expect(mail.html).toMatch(/Please supply by/);
  expect(mail.html).toMatch(/View Order/);
  // No confirmation asked anywhere in the PO email (owner, 2026-10-28)
  expect(`${mail.html} ${mail.text}`).not.toMatch(/confirm/i);
});

test('older POs keep the answer given before; a fully received PO says so', async () => {
  const confirmed = await sentPo();
  await legacyConfirm(confirmed._id, { deliveryDate: day(8), referenceNo: 'SO-9' });
  const c = await page(await tokenOf(confirmed));
  expect(c).toMatchObject({ state: 'open', response: { status: 'confirmed', referenceNo: 'SO-9' } });

  const declined = await sentPo();
  await legacyDecline(declined._id, { reason: 'mill shut this week' });
  expect(await page(await tokenOf(declined))).toMatchObject({ state: 'declined', response: { status: 'declined', reason: 'mill shut this week' } });
});
