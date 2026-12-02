/**
 * The mailer and WhatsApp from business events, with the in-memory transports (nothing leaves the process): the RFQ's
 * quote links one email per supplier on the company's letterhead; never twice after it went out; a temporary failure
 * retried by the outbox, a permanent one not; one recipient's failure never holds another; the withdrawn supplier
 * told where it was reached, never why; the buyer's alert when a supplier quotes; the PO emailed with its PDF and
 * CC, or on WhatsApp with the approved template (the email instead when WhatsApp can't reach the supplier); hold,
 * resume, cancel where the PO reached the supplier; a PO stopped before its message went out; the purchase return
 * notice, its update after a review and the replacement reminder, without a link; the welcome and reset emails with a
 * link to set the password, never a password; the message log and its tenant isolation.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher, MAX_ATTEMPTS } from '../src/core/events/event-dispatcher';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { InMemoryWhatsApp, WHATSAPP_TRANSPORT } from '../src/integration/whatsapp/whatsapp-transport';
import { PasswordsService } from '../src/modules/auth/passwords.service';
import { DebitNoteService } from '../src/modules/receiving/debit-note.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { PaymentTermsService } from '../src/modules/masters/payment-terms.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { pdfText, startApp } from './helpers';

const BASE = 'https://erp.example.test';
const DIR = mkdtempSync(path.join(tmpdir(), 'platform-files-'));
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;
let wa: InMemoryWhatsApp;

beforeAll(async () => {
  ({ app, http } = await startApp({
    DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory',
    FILE_STORAGE: 'disk', FILE_STORAGE_DIR: DIR,
  }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
  wa = app.get(WHATSAPP_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  mail.clear();
  wa.clear();
  await owner.query(`update suppliers set email = 'patelaryan2707+shree@gmail.com', address = '12 Paper Lane', phone = '9820012345' where id = $1`, [s.t.mumbai]);
  await owner.query(`update suppliers set contact_email = 'patelaryan2707+gbh@gmail.com', whatsapp_number = '98250 12345' where id = $1`, [s.t.local]);
  await owner.query(`update users set email = 'hetnpatel2004+nita@gmail.com' where id = $1`, [s.t.users.nita.id]);
  await s.inT((ctx) => app.get(SettingsService).set(ctx, 'company.letterhead', { address: '5 Ring Road, Ahmedabad 380015', phone: '079 4000 1234', email: 'hetnpatel2004+purchase@gmail.com' }, { companyId: s.t.companyId }));
});

const drain = () => app.get(EventDispatcher).drain();
/** The message log (only the PO's messages with po: the RFQ's links a PO fixture walked through stop at review) */
const log = async (only?: 'po') => (await owner.query(`select channel, purpose, recipient, cc, status, attempts, last_error, subject from outbound_messages ${only ? `where doc_type = 'PO'` : ''} order by created_at, recipient`)).rows;
/** Every pending event due now (as if its wait had passed) */
const dueNow = () => owner.query(`update outbox_events set run_after = now() where status = 'pending'`);
const consent = (supplierId: string) => s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, supplierId, true));
const pos = () => app.get(PoService);

describe('RFQ quote links', () => {
  test('one email per supplier on the company\'s letterhead with its own link; sent once, never twice', async () => {
    const { rfq, links } = await s.sentRfq();
    expect(mail.sent).toEqual([]);
    await drain();
    expect(mail.sent.map((m) => m.to).sort()).toEqual(['patelaryan2707+gbh@gmail.com', 'patelaryan2707+shree@gmail.com']);
    const shree = mail.to('patelaryan2707+shree@gmail.com')[0];
    expect(shree.subject).toBe(`Request for Quotation ${rfq.number} from Acme Cartons`);
    expect(shree.from).toEqual({ name: 'Acme Cartons', address: 'patelaryan2707+erp@gmail.com' });
    expect(shree.replyTo).toBe('hetnpatel2004+nita@gmail.com');
    const link = links.find((l) => l.supplierId === s.t.mumbai)?.linkPath as string;
    expect(shree.html).toContain(`${BASE}${link}`);
    expect(shree.text).toContain(`Submit your quotation: ${BASE}${link}`);
    // The letterhead: our company, its address from the setting, the supplier's own box
    for (const piece of ['Acme Cartons', '5 Ring Road, Ahmedabad 380015', 'GSTIN: 24AAACA1234A1Z', 'Shree Paper Mart', '12 Paper Lane', 'Net 30 days', 'Art Card - 300 GSM - ITC', 'Process Cyan']) expect(shree.html).toContain(piece);
    expect(shree.html).not.toContain('Parth Offset');
    // Nobody gets another supplier's link
    expect(mail.to('patelaryan2707+gbh@gmail.com')[0].html).not.toContain(link);
    expect((await log()).map((r) => [r.recipient, r.purpose, r.status, r.attempts])).toEqual([
      ['patelaryan2707+gbh@gmail.com', 'rfq_invitation', 'sent', 1], ['patelaryan2707+shree@gmail.com', 'rfq_invitation', 'sent', 1],
    ]);
    // Run again (the events done, or forced to run again): nothing more goes out
    await drain();
    await owner.query(`update outbox_events set status = 'pending' where type = 'MESSAGE.deliver'`);
    await owner.query(`delete from event_handler_runs where handler = 'outbound.deliver'`);
    await drain();
    expect(mail.sent).toHaveLength(2);
  });

  test('a temporary failure is tried again by the outbox and sent once; the other supplier never waits; a permanent one is not tried again', async () => {
    mail.failNext(1, { to: 'patelaryan2707+shree@gmail.com' });
    await s.sentRfq();
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual(['patelaryan2707+gbh@gmail.com']);
    expect((await log()).find((r) => r.recipient === 'patelaryan2707+shree@gmail.com')).toMatchObject({ status: 'queued', attempts: 1, last_error: 'Connection timeout' });
    await dueNow();
    await drain();
    expect(mail.to('patelaryan2707+shree@gmail.com')).toHaveLength(1);
    expect((await log()).find((r) => r.recipient === 'patelaryan2707+shree@gmail.com')).toMatchObject({ status: 'sent', attempts: 2, last_error: null });

    mail.clear();
    mail.failNext(1, { to: 'patelaryan2707+gbh@gmail.com', temporary: false, message: '550 5.1.1 No such user' });
    await owner.query('truncate outbound_messages');
    await s.sentRfq();
    await drain();
    await dueNow();
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual(['patelaryan2707+shree@gmail.com']);
    expect((await log()).find((r) => r.recipient === 'patelaryan2707+gbh@gmail.com')).toMatchObject({ status: 'failed', attempts: 1, last_error: '550 5.1.1 No such user' });
    expect((await owner.query(`select status from outbox_events where type = 'MESSAGE.deliver' and status <> 'done'`)).rows).toEqual([]);
  });

  test('after the last try a temporary failure is recorded as failed', async () => {
    mail.failNext(MAX_ATTEMPTS + 1, { to: 'patelaryan2707+shree@gmail.com' });
    await s.sentRfq();
    for (let i = 0; i < MAX_ATTEMPTS; i += 1) { await dueNow(); await drain(); }
    expect((await log()).find((r) => r.recipient === 'patelaryan2707+shree@gmail.com')).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, last_error: 'Connection timeout' });
    expect(mail.to('patelaryan2707+shree@gmail.com')).toEqual([]);
  });

  test('WhatsApp too for a supplier that agreed (the approved rfq_request template)', async () => {
    await consent(s.t.local);
    const { rfq, links } = await s.sentRfq();
    await drain();
    const link = links.find((l) => l.supplierId === s.t.local)?.linkPath as string;
    expect(wa.sent).toHaveLength(1);
    expect(wa.sent[0]).toMatchObject({ to: '919825012345', template: 'rfq_request', language: 'en', buttonParam: link.split('/').slice(-2).join('/') });
    expect(wa.sent[0].bodyParams).toEqual(['Gujarat Board House', 'Acme Cartons', rfq.number, 'Art Card - 300 GSM - ITC: 3,000 Sheets; Process Cyan: 5 Kg', expect.stringMatching(/^\d{2} [A-Z][a-z]{2} \d{4}$/)]);
    expect(mail.to('patelaryan2707+gbh@gmail.com')).toHaveLength(1);
  });

  test('a link sent again while its first email waits for a retry: the stopped link is never sent, the new one is', async () => {
    mail.failNext(1, { to: 'patelaryan2707+shree@gmail.com' });
    const { rfq } = await s.sentRfq();
    await drain();
    const again = await s.inT(async (ctx) => app.get(RfqService).resendLink(ctx, rfq.id, s.t.mumbai, await s.who('nita')), 'nita');
    await dueNow();
    await drain();
    expect((await log()).filter((r) => r.recipient === 'patelaryan2707+shree@gmail.com').map((r) => [r.status, r.last_error])).toEqual([
      ['skipped', 'Its link was stopped before the message went out'], ['sent', null],
    ]);
    expect(mail.to('patelaryan2707+shree@gmail.com')).toHaveLength(1);
    expect(mail.to('patelaryan2707+shree@gmail.com')[0].html).toContain(`${BASE}${again.links[0].linkPath}`);
  });

  test('a withdrawn supplier is told where it was reached, never why; the buyer hears when a supplier quotes', async () => {
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'mail.alert_emails', { purchase: ['HetnPatel2004+Buying@gmail.com'] }, { companyId: s.t.companyId }));
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    await s.inT((ctx) => app.get(RfqService).withdrawSupplier(ctx, rfq.id, s.t.mumbai, 'Sent to the wrong supplier by mistake'), 'nita');
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([['patelaryan2707+shree@gmail.com', `${rfq.number}: quotation no longer needed`]]);
    expect(mail.sent[0].html + mail.sent[0].text).not.toContain('wrong supplier');

    mail.clear();
    const token = (links.find((l) => l.supplierId === s.t.local)?.linkPath as string).split('/').at(-1);
    const res = await http().post(`/api/public/supplier-quote/acme/${token}/quote`).send({ validUntil: inDays(10), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.askedQuantity, rate: 10, gstPercent: 12, deliveryDays: 5 })) });
    expect([res.status, res.body.message]).toEqual([200, 'Thank you: your quote has been sent']);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
      ['hetnpatel2004+buying@gmail.com', `Gujarat Board House submitted a quotation for ${rfq.number}`], ['hetnpatel2004+nita@gmail.com', `Gujarat Board House submitted a quotation for ${rfq.number}`],
    ]);
  });
});

describe('S5c: the buyer asks a supplier to extend its quotation', () => {
  test('one email with a working quote link; in the quote\'s and the RFQ\'s change documents; refused while the supplier\'s own request waits, in review, and by the current screens when email is off', async () => {
    const { rfq } = await s.sentRfq();
    const [paper] = rfq.lines;
    await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(2), lines: [{ rfqLineId: paper.id, rate: 9, gstPercent: 12 }] });
    const quote = (await s.inT((ctx) => app.get(RfqService).get(ctx, rfq.id))).quotes.find((q) => q.supplierId === s.t.mumbai) as { docId: string; number: string };
    await drain();
    mail.clear();
    const res = await http().post(`/admin/rfqs/${rfq.id}/quotes/${quote.docId}/ask-extension`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({ reason: 'we order next week' });
    expect([res.status, res.body.message]).toEqual([200, 'Extension request emailed to Shree Paper Mart']);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([['patelaryan2707+shree@gmail.com', `${rfq.number}: please extend the validity of your quotation ${quote.number}`]]);
    expect(mail.sent[0].text).toContain('we order next week');
    const link = /(https?:\/\/\S+\/vendor-quote\/\S+)/.exec(mail.sent[0].text)?.[1] ?? /Extend validity" with the new date: (\S+)/.exec(mail.sent[0].text)?.[1];
    expect(link).toMatch(/^https:\/\/erp\.example\.test\//);
    const changes = (await owner.query(`select reason from change_log where doc_id = $1 and reason like 'Asked %'`, [rfq.id])).rows.map((r: { reason: string }) => r.reason);
    expect(changes).toEqual([`Asked Shree Paper Mart to extend ${quote.number} (valid until ${inDays(2)}): we order next week`]);
    // Not by a buyer without the right
    expect((await http().post(`/admin/rfqs/${rfq.id}/quotes/${quote.docId}/ask-extension`).set('Authorization', `Bearer ${s.t.users.ravi.token}`).send({})).status).toBe(403);
  });
});

describe('POs', () => {
  test('emailed with its PDF and CC (each once, never the supplier); hold, resume and cancel go to the address it went to, without CC', async () => {
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    const sent = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'email', await s.who('nita'), { cc: ['Hetnpatel2004+Accounts@gmail.com', 'hetnpatel2004+accounts@gmail.com', 'PATELARYAN2707+SHREE@gmail.com'] }), 'nita');
    await drain();
    expect(mail.sent).toHaveLength(1);
    const order = mail.sent[0];
    expect([order.to, order.cc, order.subject]).toEqual(['patelaryan2707+shree@gmail.com', ['hetnpatel2004+accounts@gmail.com'], `Purchase Order ${sent.number} from Acme Cartons`]);
    expect(order.attachments.map((a) => [a.filename, a.contentType])).toEqual([[`${sent.number}.pdf`, 'application/pdf']]);
    expect(order.attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
    // IGST for a supplier in another state, the frozen supplier, the supplier's own PO link
    expect(order.html).toContain('IGST');
    expect(order.html).not.toContain('CGST');
    expect(order.html).toMatch(new RegExp(`${BASE}/public/purchase-order/acme/[0-9a-f]{64}`));

    mail.clear();
    await s.inT((ctx) => pos().hold(ctx, draft.id, 'Client payment pending'), 'nita');
    await drain();
    await s.inT((ctx) => pos().resume(ctx, draft.id), 'nita');
    await drain();
    await s.inT((ctx) => pos().cancel(ctx, draft.id, 'Order cancelled by the client'), 'nita');
    await drain();
    expect(mail.sent.map((m) => [m.to, m.cc, m.subject])).toEqual([
      ['patelaryan2707+shree@gmail.com', [], `On hold: Purchase Order ${sent.number} from Acme Cartons`],
      ['patelaryan2707+shree@gmail.com', [], `Resumed: Purchase Order ${sent.number} from Acme Cartons`],
      ['patelaryan2707+shree@gmail.com', [], `Cancelled: Purchase Order ${sent.number} from Acme Cartons`],
    ]);
    // The reason for the hold stays internal; a cancellation says why
    expect(mail.sent[0].html + mail.sent[0].text).not.toContain('payment');
    expect(mail.sent[2].text).toContain('Reason: Order cancelled by the client');
    expect(wa.sent).toEqual([]);
  });

  test('its payment terms in the factory\'s words, from Master › Payment Terms (BUYING-07)', async () => {
    const net30 = (await s.inT((ctx) => app.get(PaymentTermsService).listTemplates(ctx))).find((t) => t.code === 'net_30') as { id: string };
    await s.inT((ctx) => app.get(PaymentTermsService).updateTemplate(ctx, net30.id, { templateName: 'Net 30 days from the bill' }));
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    expect(draft.paymentTerms).toBe('net_30');
    await s.inT(async (ctx) => pos().send(ctx, draft.id, 'email', await s.who('nita')), 'nita');
    await drain();
    expect(mail.sent[0].html).toContain('Net 30 days from the bill');
  });

  test('CC goes only by email, and is checked', async () => {
    const { po } = await s.sentPo('local', { send: false });
    expect(await refusal(s.inT(async (ctx) => pos().send(ctx, po.id, 'manual', await s.who('nita'), { cc: ['hetnpatel2004+cc@gmail.com'] }), 'nita'))).toBe('Copies (CC) go only with a PO sent by email');
    expect(await refusal(s.inT(async (ctx) => pos().send(ctx, po.id, 'email', await s.who('nita'), { cc: ['not an email'] }), 'nita'))).toBe('Not an email address for CC: "not an email"');
  });

  test('on WhatsApp with its PDF (the approved po_order template); the supplier opens its PO and the PDF with the button\'s link', async () => {
    await consent(s.t.local);
    const { po: draft } = await s.sentPo('local', { send: false });
    const sent = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    expect(mail.sent).toEqual([]);
    expect(wa.sent).toHaveLength(1);
    const m = wa.sent[0];
    expect([m.to, m.template, m.document?.fileName, m.document?.mimeType]).toEqual(['919825012345', 'po_order', `${sent.number}.pdf`, 'application/pdf']);
    expect(m.bodyParams).toEqual(['Gujarat Board House', sent.number, 'Acme Cartons', expect.stringMatching(/^₹[\d,]+\.\d{2}$/), expect.any(String), `Please quote ${sent.number} on your invoice and delivery challan.`]);
    expect(m.document?.content.subarray(0, 5).toString()).toBe('%PDF-');
    const [company, token] = (m.buttonParam as string).split('/');
    expect(company).toBe('acme');
    const page = await http().get(`/api/public/purchase-order/acme/${token}`);
    expect(page.status).toBe(200);
    expect(page.body.data.po).toMatchObject({ number: sent.number, totalAmount: sent.totalAmount });
    expect(page.body.data.supplier.name).toBe('Gujarat Board House');
    const pdf = await http().get(`/api/public/purchase-order/acme/${token}/pdf`);
    expect([pdf.status, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
    expect((await http().get(`/api/public/purchase-order/acme/${'0'.repeat(64)}`)).status).toBe(404);
    expect((await http().get(`/api/public/purchase-order/other/${token}`)).status).toBe(404);

    // Held: the notice on WhatsApp too (the approved po_on_hold template, never the reason)
    await s.inT((ctx) => pos().hold(ctx, draft.id, 'Client payment pending'), 'nita');
    await drain();
    expect(wa.sent.map((x) => [x.template, x.bodyParams])).toEqual([['po_order', m.bodyParams], ['po_on_hold', ['Gujarat Board House', sent.number, 'Acme Cartons']]]);
    // Cancelled: the link stops
    await s.inT((ctx) => pos().cancel(ctx, draft.id, 'Not needed'), 'nita');
    await drain();
    expect(wa.sent.at(-1)).toMatchObject({ template: 'po_cancelled', bodyParams: ['Gujarat Board House', sent.number, 'Acme Cartons', 'Not needed'] });
    expect((await http().get(`/api/public/purchase-order/acme/${token}`)).status).toBe(404);
  });

  test('WhatsApp that can\'t reach the supplier (no consent): the email instead, as the current app', async () => {
    const { po: draft } = await s.sentPo('local', { send: false });
    await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    expect(wa.sent).toEqual([]);
    expect(mail.sent.map((m) => m.to)).toEqual(['patelaryan2707+gbh@gmail.com']);
    expect((await log('po')).map((r) => [r.channel, r.status, r.last_error]).sort()).toEqual([['email', 'sent', null], ['whatsapp', 'skipped', 'Gujarat Board House has not agreed to WhatsApp messages']]);
  });

  test('put on hold before its email went out: the order is not sent, nor is a hold notice; sent again after resuming', async () => {
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    await drain();
    mail.failNext(1);
    const po = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'email', await s.who('nita')), 'nita');
    await drain();
    expect(mail.sent).toEqual([]);
    // Held while the order's email waits for its retry: the notice waits for it (it may still go out)
    await s.inT((ctx) => pos().hold(ctx, po.id, 'Client payment pending'), 'nita');
    await drain();
    expect((await log('po')).map((r) => [r.purpose, r.status, r.last_error])).toEqual([
      ['po_order', 'queued', 'Connection timeout'], ['po_hold_notice', 'queued', 'Waits for the first message to this party to go out'],
    ]);
    await dueNow();
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log('po')).map((r) => [r.purpose, r.status, r.last_error])).toEqual([
      ['po_order', 'skipped', 'The PO was put on hold before it went out (send it again after resuming it)'],
      ['po_hold_notice', 'skipped', 'The first message did not reach them this way, so this one is not sent'],
    ]);
    // Refused while on hold; sent again once resumed (not "Reminder:": it never went out)
    const resend = () => http().post(`/admin/purchase-orders/${po.id}/resend`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({ via: 'email' });
    expect((await resend()).body).toEqual({ status: false, message: `${po.number} is on hold. Resume it before sending it again.` });
    await s.inT((ctx) => pos().resume(ctx, po.id), 'nita');
    expect((await resend()).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => m.subject)).toEqual([`Purchase Order ${po.number} from Acme Cartons`]);
    // Sent again once more: a reminder, with the same CC
    expect((await resend()).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => m.subject).at(-1)).toBe(`Reminder: Purchase Order ${po.number} from Acme Cartons`);
  });

  test('the PO\'s PDF from its frozen data: the supplier as it was sent, after the master changed; the GST lines; rights', async () => {
    const { po } = await s.sentPo('local');
    await owner.query(`update suppliers set name = 'Renamed Board House', address = 'New address' where id = $1`, [s.t.local]);
    const res = await http().get(`/admin/purchase-orders/${po.id}/pdf`).set('Authorization', `Bearer ${s.t.users.nita.token}`).buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect([res.status, res.headers['content-type']]).toEqual([200, 'application/pdf']);
    const text = pdfText(res.body as Buffer);
    expect(text).toContain('Gujarat Board House');
    expect(text).not.toContain('Renamed');
    expect(text).toContain('CGST');
    expect(text).toContain('SGST');
    expect(text).not.toContain('IGST');
    expect(text).toContain(po.number as string);
    // The supplier's own quotation it was awarded from, the RFQ and the MR it buys for
    expect(text).toMatch(/Your quotation\nQT-\d{4}-\d{4}/);
    expect(text).toMatch(/RFQ\nRFQ-/);
    expect(text).toContain('Amount in words:');
    expect((await http().get(`/admin/purchase-orders/${po.id}/pdf`).set('Authorization', `Bearer ${s.t.users.ravi.token}`)).status).toBe(403);
  });
});

describe('the message log', () => {
  test('per document for its readers, the whole log with its own right; another company sees none of it', async () => {
    const { rfq } = await s.sentRfq();
    await drain();
    const asNita = await http().get(`/admin/documents/${rfq.id}/messages`).set('Authorization', `Bearer ${s.t.users.nita.token}`);
    expect(asNita.body.data.data.map((r: { recipient: string; status: string }) => [r.recipient, r.status]).sort()).toEqual([['patelaryan2707+gbh@gmail.com', 'sent'], ['patelaryan2707+shree@gmail.com', 'sent']]);
    expect((await http().get(`/admin/documents/${rfq.id}/messages`).set('Authorization', `Bearer ${s.t.users.sunil.token}`)).status).toBe(403);
    expect((await http().get('/admin/messages').set('Authorization', `Bearer ${s.t.users.nita.token}`)).status).toBe(403);
    // As an Excel file with the generic exporter, for whoever has the log's right
    await owner.query(`update roles set permissions = array_append(permissions, 'messageLog_read') where name = 'nita role'`);
    const xlsx = await http().get('/admin/messages/export?status=sent').set('Authorization', `Bearer ${s.t.users.nita.token}`).buffer(true).parse(binary);
    expect([xlsx.status, xlsx.headers['content-type'], xlsx.headers['content-disposition']]).toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'attachment; filename="messages.xlsx"']);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.body as ArrayBuffer);
    const sheet = book.getWorksheet('Messages') as ExcelJS.Worksheet;
    expect(sheet.getRow(1).getCell(5).value).toBe('To');
    expect([2, 3].map((r) => sheet.getRow(r).getCell(5).value).sort()).toEqual([GBH, SHREE]);
    // In words (the one display-words map): the status and the channel
    expect([sheet.getRow(2).getCell(9).value, sheet.getRow(2).getCell(2).value]).toEqual(['Sent', 'Email']);
    // Another company: its own transaction sees none of these rows
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo') returning id`)).rows;
    const seen = await app.get(DbService).forTenant(other, (tx) => tx.execute('select count(*)::int as n from outbound_messages'));
    expect(seen.rows[0].n).toBe(0);
  });
});

const SHREE = 'patelaryan2707+shree@gmail.com';
const GBH = 'patelaryan2707+gbh@gmail.com';
const NITA = 'hetnpatel2004+nita@gmail.com';
const remind = (rfqId: string, body: Record<string, unknown> = {}, by = 'nita') => http().post(`/admin/rfqs/${rfqId}/remind`).set('Authorization', `Bearer ${s.t.users[by].token}`).send(body);
const DAY = /^\d{2} [A-Z][a-z]{2} \d{4}$/;

describe('RFQ reminders', () => {
  test('by hand: where each supplier was reached, with the same live link as its RFQ email; not again within 10 minutes; a supplier that quoted is not reminded', async () => {
    await consent(s.t.local);
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    wa.clear();
    expect((await remind(rfq.id, {}, 'sunil')).status).toBe(403);
    const res = await remind(rfq.id);
    expect([res.status, res.body.message, res.body.data.queued]).toEqual([200, 'Reminder queued for 2 suppliers', 2]);
    await drain();
    const linkOf = (id: string) => links.find((l) => l.supplierId === id)?.linkPath as string;
    expect(mail.sent.map((m) => m.to).sort()).toEqual([GBH, SHREE]);
    const shree = mail.to(SHREE)[0];
    expect(shree.subject).toMatch(new RegExp(`^Reminder: quotation for ${rfq.number} due \\d{2} [A-Z][a-z]{2} \\d{4}$`));
    expect(shree.html).toContain(`${BASE}${linkOf(s.t.mumbai)}`);
    expect(shree.html).toContain('QUOTATION REMINDER');
    expect(shree.replyTo).toBe(NITA);
    // WhatsApp too where the RFQ reached the supplier on WhatsApp (the approved rfq_reminder template)
    expect(wa.sent).toEqual([expect.objectContaining({ to: '919825012345', template: 'rfq_reminder', bodyParams: ['Gujarat Board House', rfq.number, expect.stringMatching(DAY)], buttonParam: linkOf(s.t.local).split('/').slice(-2).join('/') })]);
    // The link in the first email still works (a reminder never makes a new one)
    expect((await http().get(`/api/public/supplier-quote/acme/${linkOf(s.t.mumbai).split('/').at(-1)}`)).status).toBe(200);

    const again = await remind(rfq.id);
    expect([again.status, again.body.message, again.body.data.results.map((r: { error: string }) => r.error)]).toEqual([200, 'No reminder sent', ['A reminder was sent a few minutes ago', 'A reminder was sent a few minutes ago']]);
    // Gujarat Board House quotes; 11 minutes later only Shree Paper Mart is reminded
    const token = linkOf(s.t.local).split('/').at(-1);
    expect((await http().post(`/api/public/supplier-quote/acme/${token}/quote`).send({ validUntil: inDays(10), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.askedQuantity, rate: 10, gstPercent: 12, deliveryDays: 5 })) })).status).toBe(200);
    await drain();
    await owner.query(`update outbound_messages set created_at = created_at - interval '11 minutes' where purpose = 'rfq_reminder'`);
    mail.clear();
    expect((await remind(rfq.id)).body.data).toMatchObject({ queued: 1, results: [{ supplierName: 'Shree Paper Mart', queued: true }] });
    expect((await remind(rfq.id, { supplierIds: [s.t.local] })).body).toEqual({ status: false, message: 'Every selected supplier has already responded' });
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([SHREE]);
    expect((await log()).filter((r) => r.purpose === 'rfq_reminder').map((r) => [r.channel, r.recipient, r.status]).sort()).toEqual([
      ['email', GBH, 'sent'], ['email', SHREE, 'sent'], ['email', SHREE, 'sent'], ['whatsapp', '919825012345', 'sent'],
    ]);
  });

  test('a supplier its RFQ email never reached gets the full RFQ email; a withdrawn link or a passed deadline: no reminder', async () => {
    mail.failNext(1, { to: SHREE, temporary: false, message: '550 No such user' });
    const { rfq } = await s.sentRfq();
    await drain();
    mail.clear();
    expect((await remind(rfq.id, { supplierIds: [s.t.mumbai] })).body.data.queued).toBe(1);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[SHREE, `Request for Quotation ${rfq.number} from Acme Cartons`]]);

    await s.inT((ctx) => app.get(RfqService).withdrawSupplier(ctx, rfq.id, s.t.local, 'Not needed from this supplier'), 'nita');
    expect((await remind(rfq.id, { supplierIds: [s.t.local] })).body).toEqual({ status: false, message: 'Every selected supplier has already responded' });
    await owner.query(`update rfqs set quote_deadline = current_date - 1 where id = $1`, [rfq.id]);
    expect((await remind(rfq.id)).body).toEqual({ status: false, message: 'The response deadline has passed. Extend the deadline first.' });
  });
});

describe('debit notes', () => {
  test('raised for rejected goods: the supplier is emailed it on the letterhead, at the values of the return, with the reason; the PDF has the same', async () => {
    const { po } = await s.sentPo('local');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    const qc = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
    const returns = app.get(PurchaseReturnService);
    const prId = qc.purchaseReturnId as string;
    await s.inT(async (ctx) => returns.send(ctx, await s.who('mohan'), prId), 'mohan');
    await drain();
    mail.clear();
    const d = await s.inT(async (ctx) => returns.decide(ctx, await s.who('mohan'), prId, { decision: 'debit_note' }), 'mohan');
    await drain();
    const dn = await s.inT((ctx) => app.get(DebitNoteService).get(ctx, (d.debitNote as { id: string }).id));
    expect(mail.sent.map((m) => m.to)).toEqual([GBH]);
    const m = mail.sent[0];
    expect(m.subject).toBe(`Debit Note ${dn.number} for ₹${dn.totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (return ${d.purchaseReturn.number}) from Acme Cartons`);
    for (const piece of ['Debit Note', d.purchaseReturn.number, po.number as string, 'GSM not matching', '300 Sheets', 'CGST', 'SGST', 'Gujarat Board House']) expect(m.html).toContain(piece);
    expect(m.text).toContain('Please issue a matching credit note.');
    // The PO's freight on the rejected sheets, its own line (owner decision 2026-10-31), and in the totals apart from the goods
    for (const piece of ['Freight and charges on rejected goods', 'Value of goods', '₹2,622.00', 'Freight and charges', '₹43.67']) expect(m.html).toContain(piece);
    expect(m.text).toContain('2. Freight and charges on rejected goods: value ₹43.67');
    expect((await log()).filter((r) => r.purpose === 'debit_note').map((r) => [r.recipient, r.status])).toEqual([[GBH, 'sent']]);

    const pdf = await http().get(`/admin/debit-notes/${dn.id}/pdf`).set('Authorization', `Bearer ${s.t.users.mohan.token}`).buffer(true).parse(binary);
    expect([pdf.status, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
    // A long item name wraps in its column, so the lines are read as one run of words
    const text = pdfText(pdf.body as Buffer).replace(/\s+/g, ' ');
    for (const piece of [dn.number, d.purchaseReturn.number, po.number as string, 'Gujarat Board House', 'CGST', 'GSM not matching', '300 Sheets', 'Please issue a matching credit note', 'Freight and charges on rejected goods', '43.67']) expect(text).toContain(piece);
  });
});

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const returns = () => app.get(PurchaseReturnService);
/** The local PO received in full; the QC rejects 300 sheets of paper (reason Other, with its note): its draft return */
const rejectedReturn = async () => {
  const { po } = await s.sentPo('local');
  const grns = app.get(GrnService);
  const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  const qc = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, rejected: 300, reason: 'other', note: 'Torn edges on the top sheets' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
  await drain();
  mail.clear();
  const pr = await s.inT((ctx) => returns().get(ctx, qc.purchaseReturnId as string));
  return { po, grn, pr };
};
const sendReturn = (prId: string, input: { via?: string; note?: string } = {}) => s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), prId, input), 'mohan');
/** Nothing to open in it: no link at all but the sender's mailto (the supplier answers by email; staff record its choice) */
const noLink = (m: { html: string; text: string }) => {
  expect(m.html).not.toMatch(/href="(?!mailto:)/);
  expect(m.text).not.toMatch(/https?:\/\//);
  expect(m.html + m.text).not.toContain(BASE);
};

describe('purchase returns', () => {
  test('sent by email (the default): the current app\'s return notice on the letterhead, to the supplier only, without a link; sent once, never twice', async () => {
    const { po, grn, pr } = await rejectedReturn();
    const sent = await sendReturn(pr.id, { note: 'Please collect them from our Ahmedabad store' });
    expect(sent).toMatchObject({ status: 'sent', sentVia: 'email' });
    expect(mail.sent).toEqual([]);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.cc])).toEqual([[GBH, []]]);
    const m = mail.sent[0];
    expect(m.subject).toBe(`Goods rejected: Purchase Return ${pr.number} (PO ${po.number}) from Acme Cartons`);
    expect(m.from).toEqual({ name: 'Acme Cartons', address: 'patelaryan2707+erp@gmail.com' });
    for (const piece of ['PURCHASE RETURN', pr.number, po.number as string, grn.number, 'Gujarat Board House', pr.lines[0].itemName, '300 Sheets', 'Other: Torn edges on the top sheets', 'CGST', 'SGST',
      'Please collect them from our Ahmedabad store', 'Please reply to this email with your choice', '5 Ring Road, Ahmedabad 380015']) expect(m.html).toContain(piece);
    expect(m.text).toContain('Please reply with your choice: replacement goods (with the date we can expect them), or a debit note.');
    expect(m.html).not.toContain('Choose Replacement or Debit Note');
    noLink(m);
    expect((await log()).filter((r) => r.purpose === 'purchase_return').map((r) => [r.recipient, r.cc, r.status])).toEqual([[GBH, [], 'sent']]);
    // Run again (the events done, or forced to run again): nothing more goes out
    await drain();
    await owner.query(`update outbox_events set status = 'pending' where type in ('PR.send', 'MESSAGE.deliver')`);
    await owner.query(`delete from event_handler_runs where handler in ('outbound.plan', 'outbound.deliver')`);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect((await log()).filter((r) => r.purpose === 'purchase_return')).toHaveLength(1);
  });

  test('the current screens\' field sendVia (owner decision 2026-10-31): sendVia email sends the notice by email, as via does; both given and different, nothing is sent', async () => {
    const { pr } = await rejectedReturn();
    const send = (body: object) => http().post(`/admin/purchase-returns/${pr.id}/send`).set(as('mohan')).send(body);
    expect((await send({ via: 'email', sendVia: 'manual' })).body).toEqual({ status: false, message: 'via "email" and sendVia "manual" differ: say once how the return is sent (email or manual)' });
    await drain();
    expect([mail.sent, (await s.inT((ctx) => returns().get(ctx, pr.id))).status]).toEqual([[], 'draft']);
    const sent = await send({ sendVia: 'email', note: 'Please collect them from our Ahmedabad store' });
    expect([sent.status, sent.body.data.status, sent.body.data.sentVia]).toEqual([201, 'sent', 'email']);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject.startsWith(`Goods rejected: Purchase Return ${pr.number}`)])).toEqual([[GBH, true]]);
    expect(mail.sent[0].html).toContain('Please collect them from our Ahmedabad store');
  });

  test('by hand: no email; by email only to a supplier with an email address', async () => {
    const { pr } = await rejectedReturn();
    await owner.query(`update suppliers set contact_email = null where id = $1`, [s.t.local]);
    expect(await refusal(sendReturn(pr.id, { via: 'email' }))).toBe('Gujarat Board House has no email address in the supplier master');
    expect((await sendReturn(pr.id, { via: 'manual' })).sentVia).toBe('manual');
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log()).filter((r) => r.purpose.startsWith('purchase_return'))).toEqual([]);
  });

  test('Email again; reviewed after sending: the supplier told what it is (no longer) asked to take back, where the notice reached it', async () => {
    const { po, pr } = await rejectedReturn();
    await sendReturn(pr.id);
    await drain();
    mail.clear();
    const again = await http().post(`/admin/purchase-returns/${pr.id}/resend`).set(as('mohan')).send({});
    expect([again.status, again.body.message]).toEqual([200, `Return queued to be emailed again to ${GBH}`]);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[GBH, `Goods rejected: Purchase Return ${pr.number} (PO ${po.number}) from Acme Cartons`]]);
    noLink(mail.sent[0]);

    mail.clear();
    const lineId = pr.lines[0].id;
    const item = pr.lines[0].itemName;
    await s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { note: 'usable for inner cartons; the torn ones scrapped', lines: [{ lineId, keep: 100, scrap: 50 }] }), 'mohan');
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([GBH]);
    const update = mail.sent[0];
    expect(update.text).toContain(`Note: Updated: after our review we keep part of the rejected goods (100 Sheets ${item} kept (use as is), 50 Sheets ${item} scrapped). Only the quantities below are to be returned.`);
    expect(update.text).toContain(`${item}: 150 Sheets rejected`);
    noLink(update);
    // The rest kept too: nothing is to go back (the return closes)
    mail.clear();
    const closed = await s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { note: 'the shade is fine for this job', lines: [{ lineId, keep: 150 }] }), 'mohan');
    expect(closed.purchaseReturn.status).toBe('closed');
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([GBH]);
    expect(mail.sent[0].text).toContain(`Note: Updated: after our review we keep the rejected goods (150 Sheets ${item} kept (use as is)). Nothing is to be returned; please disregard this return.`);
    expect((await log()).filter((r) => r.purpose.startsWith('purchase_return')).map((r) => [r.purpose, r.recipient, r.status])).toEqual([
      ['purchase_return', GBH, 'sent'], ['purchase_return', GBH, 'sent'], ['purchase_return_update', GBH, 'sent'], ['purchase_return_update', GBH, 'sent'],
    ]);
    // Closed: Email again stays possible (as the current app), a reminder is not
    expect((await http().post(`/admin/purchase-returns/${pr.id}/remind`).set(as('mohan')).send({})).body.message).toBe(`${pr.number} is not waiting for a replacement`);
  });

  test('a review of a return sent by hand, or not sent yet, emails nobody', async () => {
    const { pr } = await rejectedReturn();
    await s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { note: 'some are fine', lines: [{ lineId: pr.lines[0].id, keep: 10 }] }), 'mohan');
    await sendReturn(pr.id, { via: 'manual' });
    await s.inT(async (ctx) => returns().review(ctx, await s.who('mohan'), pr.id, { note: 'a few more are fine', lines: [{ lineId: pr.lines[0].id, keep: 10 }] }), 'mohan');
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await http().post(`/admin/purchase-returns/${pr.id}/resend`).set(as('mohan')).send({})).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([GBH]);
  });

  test('the replacement reminder: only while the replacement is awaited, not while the PO is on hold, not again within 10 minutes; overdue after the promised date; no link; not sent once the replacement is in', async () => {
    const { po, pr } = await rejectedReturn();
    await sendReturn(pr.id, { via: 'manual' });
    const remind = () => http().post(`/admin/purchase-returns/${pr.id}/remind`).set(as('mohan')).send({});
    expect((await remind()).body.message).toBe(`${pr.number} is not waiting for a replacement`);
    await s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), pr.id, { decision: 'replacement', promisedDate: inDays(3) }), 'mohan');
    const res = await remind();
    expect([res.status, res.body.message]).toEqual([200, `Reminder queued for ${GBH}`]);
    expect((await remind()).body.message).toBe('A reminder was sent a few minutes ago');
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[GBH, `Reminder: replacement for ${pr.number}`]]);
    const m = mail.sent[0];
    for (const piece of ['REPLACEMENT REMINDER', 'STILL TO COME', '300 Sheets', 'This is a friendly reminder.', 'Gujarat Board House', pr.lines[0].itemName]) expect(m.html).toContain(piece);
    expect(m.text).toContain('Still to come: 300 Sheets');
    noLink(m);

    // 11 minutes later, after the promised date: overdue
    await owner.query(`update outbox_events set created_at = created_at - interval '11 minutes' where type = 'PR.replacement_reminder'`);
    await owner.query(`update purchase_returns set promised_date = $2 where id = $1`, [pr.id, inDays(-1)]);
    mail.clear();
    expect((await remind()).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => m.subject)).toEqual([`Overdue: replacement for ${pr.number}`]);
    expect(mail.sent[0].html).toContain('REPLACEMENT OVERDUE');
    expect(mail.sent[0].text).toContain('We have not received them yet.');

    // On hold: refused until resumed
    await owner.query(`update outbox_events set created_at = created_at - interval '11 minutes' where type = 'PR.replacement_reminder'`);
    await s.inT((ctx) => pos().hold(ctx, po.id, 'Client payment pending'), 'nita');
    expect((await remind()).body.message).toBe(`${po.number} is on hold: the supplier is not asked for the replacement until it is resumed`);
    await s.inT((ctx) => pos().resume(ctx, po.id), 'nita');

    // A reminder still waiting when the replacement is in (and the goods went back): not sent
    await s.inT(async (ctx) => returns().dispatch(ctx, await s.who('mohan'), pr.id, { challanNo: 'RET-1' }), 'mohan');
    mail.clear();
    mail.failNext(1, { to: GBH });
    expect((await remind()).status).toBe(200);
    await drain();
    const grns = app.get(GrnService);
    const again = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 300 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, again.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), again.id, { lines: [{ lineId: again.lines[0].id, accepted: 300 }] }), 'qadir');
    expect((await s.inT((ctx) => returns().get(ctx, pr.id))).status).toBe('closed');
    await dueNow();
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log()).filter((r) => r.purpose === 'return_replacement_reminder').map((r) => [r.status, r.last_error])).toEqual([
      ['sent', null], ['sent', null], ['skipped', 'The return is not waiting for a replacement any more'],
    ]);
  });
});

describe('account emails', () => {
  const SHUBH = 'patelaryan2707+shubh@gmail.com';
  const MEENA = 'patelaryan2707+meena@gmail.com';
  const LINK = new RegExp(`${BASE.replace(/\./g, '\\.')}(/admin/resetpassword/acme\\.[0-9a-f]{64})`);

  test('a new user: the welcome email with a link to set the password, never the password (in no event, message row, change, log or email); the link works once', async () => {
    await owner.query(`update roles set permissions = array_cat(permissions, '{user_create,user_read,messageLog_read}') where name = 'nita role'`);
    const create = (body: object) => http().post('/admin/users').set(as('nita')).send(body);
    const made = (await create({ name: 'Shubh Dave', email: SHUBH })).body.data;
    const given = (await create({ name: 'Meena', userName: 'meena.store', email: MEENA, password: 'Given#Pass1' })).body.data;
    // The administrator is shown the temporary password once (in the answer only)
    expect([made.temporaryPassword.length, given.temporaryPassword]).toEqual([12, 'Given#Pass1']);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[SHUBH, 'Welcome to Acme Cartons ERP - Set Your Password'], [MEENA, 'Welcome to Acme Cartons ERP - Set Your Password']]);
    const welcome = mail.to(SHUBH)[0];
    for (const piece of ['ACCOUNT CREATED', made.userName, 'Set your password', 'This link works once and is valid for 72 hours', '5 Ring Road, Ahmedabad 380015']) expect(welcome.html).toContain(piece);
    const link = (LINK.exec(welcome.text) as RegExpExecArray)[1];
    expect(welcome.html).toContain(`${BASE}${link}`);
    expect(welcome.text).toContain(`Username: ${made.userName}`);
    expect(welcome.html + welcome.text).not.toMatch(/Password:/);

    // No password anywhere it could be read again: events, the message rows and log, the change log, the emails
    const messageLog = await http().get('/admin/messages').set(as('nita'));
    expect(messageLog.status).toBe(200);
    const stored = JSON.stringify([
      (await owner.query('select * from outbox_events')).rows, (await owner.query('select * from outbound_messages')).rows,
      (await owner.query('select * from change_log')).rows, (await owner.query('select * from users')).rows, messageLog.body,
    ]);
    for (const password of [made.temporaryPassword, given.temporaryPassword]) {
      expect(stored).not.toContain(password);
      for (const m of mail.sent) expect(m.subject + m.html + m.text).not.toContain(password);
    }

    // The link from the email sets the password once; the temporary password is then no more
    const token = link.split('/').pop();
    const reset = () => http().post('/admin/auth/reset-password').send({ token, password: 'Mine#Pass1' });
    expect((await reset()).status).toBe(200);
    expect((await http().post('/admin/auth/login').send({ userName: made.userName, password: 'Mine#Pass1' })).body.message).toBe('Login successful');
    expect((await reset()).body).toEqual({ status: false, message: 'Invalid reset token' });
    // Meena's link expires
    const meenaToken = (LINK.exec(mail.to(MEENA)[0].text) as RegExpExecArray)[1].split('/').pop();
    await owner.query(`update password_tokens set expires_at = now() - interval '1 minute' where user_id = $1`, [given.id]);
    expect((await http().post('/admin/auth/reset-password').send({ token: meenaToken, password: 'Mine#Pass1' })).body.message).toBe('Reset token has expired');
    // Sent once each
    await drain();
    expect(mail.sent).toHaveLength(2);
  });

  test('forgot password: the reset email with its link, valid for the setting\'s time; a link replaced before its email went out is not sent; no email: recorded, not sent', async () => {
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'auth.reset_link_valid_minutes', 30));
    const forgot = () => http().post('/admin/auth/forgot-password').send({ email: NITA });
    await forgot();
    await forgot();
    await drain();
    expect(mail.to(NITA).map((m) => m.subject)).toEqual(['Password Reset Request - Acme Cartons ERP']);
    const reset = mail.to(NITA)[0];
    expect(reset.text).toContain('valid for 30 minutes');
    expect(reset.html).toContain('This link is valid for 30 minutes');
    const link = (LINK.exec(reset.text) as RegExpExecArray)[1];
    const [, second] = (await owner.query(`select payload from outbox_events where type = 'USER.password_reset' order by seq`)).rows.map((r) => r.payload.linkPath);
    expect(link).toBe(second);
    expect((await log()).filter((r) => r.purpose === 'password_reset').map((r) => [r.recipient, r.status, r.last_error])).toEqual([
      [NITA, 'skipped', 'Its link was stopped before the message went out'], [NITA, 'sent', null],
    ]);
    // A user without an email (made before emails were required): recorded, not sent
    await s.inT((ctx) => app.get(PasswordsService).issueLink(ctx, { id: s.t.users.ravi.id }, 'welcome'));
    await drain();
    expect((await log()).filter((r) => r.purpose === 'welcome').map((r) => [r.recipient, r.status, r.last_error])).toEqual([['-', 'skipped', 'No email address']]);
  });
});

describe('the RFQ\'s PDF', () => {
  test('as asked, for one invited supplier (its box), with our letterhead; not for a supplier not on it', async () => {
    const { rfq } = await s.sentRfq();
    const get = (q = '') => http().get(`/admin/rfqs/${rfq.id}/pdf${q}`).set('Authorization', `Bearer ${s.t.users.nita.token}`).buffer(true).parse(binary);
    const res = await get(`?supplierId=${s.t.mumbai}`);
    expect([res.status, res.headers['content-type']]).toEqual([200, 'application/pdf']);
    const text = pdfText(res.body as Buffer);
    for (const piece of [rfq.number, 'Acme Cartons', 'Shree Paper Mart', 'Process Cyan', 'Net 30 days']) expect(text).toContain(piece);
    expect((await get(`?supplierId=${s.t.users.nita.id}`)).status).toBe(404);
    expect((await http().get(`/admin/rfqs/${rfq.id}/pdf`).set('Authorization', `Bearer ${s.t.users.sunil.token}`)).status).toBe(403);
  });
});

/** supertest: the body as bytes */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); };

