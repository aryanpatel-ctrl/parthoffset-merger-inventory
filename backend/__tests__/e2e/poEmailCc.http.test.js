/**
 * PO email with CC (user request 2026-10-23): the send popup takes extra addresses; the PO email goes To the
 * supplier's email (supplier master) with them on CC. Each must be a valid address (at most 10); the supplier's own
 * address is not copied twice. The CC is kept on the PO and used again by "Email PO again".
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const mockSend = jest.fn(async () => ({ messageId: 'test-message' }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
let A; let supplier;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Mailing buyer', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Cc Supplier', email: 'orders@ccsupplier.com', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

test('Send to supplier by email: To the supplier, CC the typed addresses; refused with a bad one; Email PO again keeps the CC', async () => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(7), modeOfTransport: 'road', items: [{ itemType: 'other', itemName: 'Cc board', quantity: 5, unit: 'Kg', rate: 10 }] });

  const bad = await A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'email', cc: ['accounts@ccsupplier.com', 'not-an-email'] });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(bad.body)).toMatch(/not a valid email address/);
  expect(mockSend).not.toHaveBeenCalled();
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poNumber).toBeUndefined();

  const sent = await A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'email', cc: ['Accounts@CcSupplier.com', 'orders@ccsupplier.com', 'store@ourcompany.com'] });
  expect(sent.status).toBe(200);
  expect(sent.body.message).toMatch(/emailed to orders@ccsupplier\.com \(cc: accounts@ccsupplier\.com, store@ourcompany\.com\)/);
  expect(mockSend).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls[0][0]).toMatchObject({ to: 'orders@ccsupplier.com', cc: 'accounts@ccsupplier.com, store@ourcompany.com' });
  const saved = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  expect(saved).toMatchObject({ poStatus: 'sent_to_vendor', emailTo: 'orders@ccsupplier.com', emailCc: ['accounts@ccsupplier.com', 'store@ourcompany.com'], emailStatus: 'sent' });
  expect(saved.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);

  // Email PO again: the same people
  await A.ok.post(`/inventory/purchase-order/${po._id}/resend-email`);
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockSend.mock.calls[1][0]).toMatchObject({ to: 'orders@ccsupplier.com', cc: 'accounts@ccsupplier.com, store@ourcompany.com' });

  // Email PO again with a changed CC (user request 2026-10-24): the new list is used and kept; a bad one is refused
  expect((await A.post(`/inventory/purchase-order/${po._id}/resend-email`, { cc: ['nope'] })).status).toBe(400);
  expect(mockSend).toHaveBeenCalledTimes(2);
  const again = await A.post(`/inventory/purchase-order/${po._id}/resend-email`, { cc: ['buyer2@ourcompany.com'] });
  expect(again.body.message).toMatch(/\(cc: buyer2@ourcompany\.com\)/);
  expect(mockSend.mock.calls[2][0]).toMatchObject({ to: 'orders@ccsupplier.com', cc: 'buyer2@ourcompany.com' });
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).emailCc).toEqual(['buyer2@ourcompany.com']);
  // CC cleared: no copy at all
  await A.ok.post(`/inventory/purchase-order/${po._id}/resend-email`, { cc: [] });
  expect(mockSend.mock.calls[3][0].cc).toBeUndefined();
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).emailCc).toEqual([]);
});
