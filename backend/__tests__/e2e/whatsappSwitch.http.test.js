/**
 * The WhatsApp switch (owner decision 2026-10-29): WHATSAPP_ENABLED=false turns WhatsApp off on a server.
 *  - nothing reaches Meta (sends, uploads, the admin set-up tools), even with WhatsApp set up
 *  - every signed-in user can read the switch (GET /inventory/whatsapp/enabled): the screens grey the buttons out
 *  - the send screens' status says so (canWhatsApp false, whatsapp.enabled false)
 *  - "Email + WhatsApp" sends the email and no WhatsApp; the queue does not retry the switched-off WhatsApp
 *  - unset (or anything but "false"): on, as before
 */
process.env.WHATSAPP_ENABLED = 'false';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'test-number-id';
process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';

const mockSend = jest.fn(async (mail) => ({ messageId: `m-${mail.to}` }));
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const K = require('../break/rfq/_kit');
const whatsapp = require('../../core/utils/whatsapp');
const { isTemporary } = require('../../modules/inventory/services/sendQueue');

const { idOf } = K;
let fetchSpy;

beforeAll(K.connect);
afterAll(K.disconnect);
beforeEach(async () => {
  await K.fresh({ review: false });
  // Every supplier reachable on both channels: only the switch can stop WhatsApp
  await K.Supplier.updateMany({}, [{ $set: {
    email: { $concat: [{ $toLower: { $substrCP: ['$supplierName', 11, 5] } }, '@mill.test'] },
    whatsappNumber: '919800000001',
    whatsappConsent: { given: true, at: new Date() },
  } }]);
  mockSend.mockClear();
  fetchSpy = jest.spyOn(global, 'fetch');
});
afterEach(() => fetchSpy.mockRestore());

const metaCalls = () => fetchSpy.mock.calls.filter(([url]) => /graph\.facebook\.com/.test(String(url)));

test('switched off: no request reaches Meta, whatever asks; the reason is never read as a passing failure', async () => {
  expect(whatsapp.isWhatsAppEnabled()).toBe(false);
  expect(whatsapp.isWhatsAppConfigured()).toBe(false);
  expect(whatsapp.whatsappBlocker()).toBe(whatsapp.WHATSAPP_OFF);
  expect(await whatsapp.sendTemplate({ to: '919800000001', template: 'rfq_invite', bodyParams: ['x'] })).toMatchObject({ success: false, error: whatsapp.WHATSAPP_OFF });
  expect((await whatsapp.uploadMedia(Buffer.from('%PDF'), { fileName: 'po.pdf' })).success).toBe(false);
  expect((await whatsapp.listTemplates()).success).toBe(false);
  expect(metaCalls()).toHaveLength(0);
  // The send queue retries only passing failures (timeouts, rate limits): never this one
  expect(isTemporary(whatsapp.WHATSAPP_OFF)).toBe(false);
});

test('every signed-in user reads the switch; the send screens\' status says WhatsApp is off', async () => {
  const plain = K.api(await K.makeUser({ name: 'Plain', permissions: [] }));
  expect(await plain.ok.get('/inventory/whatsapp/enabled')).toEqual({ enabled: false });
  const status = await K.BUYER.ok.get('/inventory/rfq/email-status');
  expect(status).toMatchObject({ canEmail: true, canWhatsApp: false, whatsapp: { enabled: false, configured: false } });
});

test('"Email + WhatsApp" / "WhatsApp only" are refused with the reason, nothing sent; "Email only" goes out', async () => {
  const lines = [[K.name('Board'), 100]];
  const mr = await K.mkMr(lines);
  const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1, K.s2]));
  for (const sendVia of ['both', 'whatsapp']) {
    const refused = await K.BUYER.post(`/inventory/rfq/${rfq._id}/send`, { sendVia }); // eslint-disable-line no-await-in-loop
    expect([refused.status, refused.body.message]).toEqual([400, whatsapp.WHATSAPP_OFF]);
  }
  expect(mockSend).not.toHaveBeenCalled();
  expect((await K.getRfq(rfq)).rfqStatus).not.toBe('sent');

  // The screens pick "Email only" when WhatsApp is off: the emails go out, no WhatsApp
  expect((await K.BUYER.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'email' })).status).toBeLessThan(400);
  const after = await K.getRfq(rfq);
  expect(after.suppliers.map((e) => e.emailStatus)).toEqual(['sent', 'sent']);
  expect(after.suppliers.every((e) => !['sent', 'delivered', 'read', 'sending'].includes(e.waStatus))).toBe(true);
  expect(mockSend).toHaveBeenCalledTimes(2);

  // Sending one supplier the RFQ on WhatsApp afterwards: refused with the reason
  const wa = await K.BUYER.post(`/inventory/rfq/${rfq._id}/suppliers/${idOf(after.suppliers[0])}/whatsapp`, {});
  expect(wa.status).toBeGreaterThanOrEqual(400);
  expect(wa.body.message).toMatch(/turned off/);
  expect(metaCalls()).toHaveLength(0);
});

test('unset or anything but "false": on, as before', () => {
  for (const value of [undefined, '', 'true', 'TRUE', 'yes']) {
    if (value === undefined) delete process.env.WHATSAPP_ENABLED; else process.env.WHATSAPP_ENABLED = value;
    expect(whatsapp.isWhatsAppEnabled()).toBe(true);
    expect(whatsapp.whatsappBlocker()).toBeNull();
  }
  process.env.WHATSAPP_ENABLED = 'false';
});
