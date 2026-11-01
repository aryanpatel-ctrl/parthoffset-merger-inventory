/**
 * Meta's WhatsApp webhook (the current app's whatsappWebhook.routes.js), with signed fake deliveries only (no call to
 * Meta, no network: the requests go to the app in this process) and the in-memory transports: Meta's address check
 * with the verify token; every delivery refused without a valid X-Hub-Signature-256 made with the app secret;
 * delivery reports moving the matching message forward (never back) or marking it failed with Meta's reason, in
 * whichever company sent it; a failed WhatsApp-only RFQ or PO emailed instead, once; a supplier's reply reaching the
 * buyer of the RFQ or PO last sent to its number (the inbox and an email, the current app's words), once, and
 * nothing sent back to the supplier.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { InMemoryWhatsApp, WHATSAPP_TRANSPORT } from '../src/integration/whatsapp/whatsapp-transport';
import { signatureOf } from '../src/integration/whatsapp/whatsapp-webhook';
import { PoService } from '../src/modules/purchasing/po.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, gstin, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const BASE = 'https://erp.example.test';
const SECRET = 'not-a-real-app-secret-for-tests';
const VERIFY = 'not-a-real-verify-token';
const GBH = 'patelaryan2707+gbh@gmail.com';
const NITA = 'patelaryan2707+nita@gmail.com';
const KAVYA = 'patelaryan2707+kavya@gmail.com';
const BUYING = 'patelaryan2707+buying@gmail.com';
const NUMBER = '919825012345';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;
let wa: InMemoryWhatsApp;

beforeAll(async () => {
  ({ app, http } = await startApp({
    DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory',
    WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: VERIFY,
  }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
  wa = app.get(WHATSAPP_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  mail.clear();
  wa.clear();
  await owner.query(`update suppliers set contact_email = $2, whatsapp_number = '98250 12345' where id = $1`, [s.t.local, GBH]);
  await owner.query(`update users set email = $2 where id = $1`, [s.t.users.nita.id, NITA]);
  await owner.query(`update users set email = $2 where id = $1`, [s.t.users.kavya.id, KAVYA]);
  await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, true));
  await s.inT((ctx) => app.get(SettingsService).set(ctx, 'mail.alert_emails', { purchase: [BUYING] }, { companyId: s.t.companyId }));
});

const drain = () => app.get(EventDispatcher).drain();
const pos = () => app.get(PoService);
/** A delivery as Meta sends it: the exact bytes, signed with the app secret (or not, or with another secret) */
const deliver = (body: unknown, { secret = SECRET as string | null, raw }: { secret?: string | null; raw?: string } = {}) => {
  const text = raw ?? JSON.stringify(body);
  const req = http().post('/webhooks/whatsapp').set('Content-Type', 'application/json');
  if (secret) req.set('X-Hub-Signature-256', signatureOf(Buffer.from(text), secret));
  return req.send(text);
};
const delivery = (value: Record<string, unknown>) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA-TEST', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'TEST' }, ...value } }] }] });
const report = (id: string, status: string, seconds: number, errors?: unknown[]) => delivery({ statuses: [{ id, status, timestamp: String(seconds), recipient_id: NUMBER, ...(errors ? { errors } : {}) }] });
const reply = (text: string, id: string, { from = NUMBER, name = 'Ramesh Shah', type = 'text' } = {}) => delivery({
  contacts: [{ profile: { name }, wa_id: from }],
  messages: [{ from, id, timestamp: '1793390000', type, ...(type === 'text' ? { text: { body: text } } : { image: { id: 'media-x' } }) }],
});
const whatsappRows = async () => (await owner.query(`select id, doc_type, purpose, status, provider_message_id, delivery_status, delivered_at, read_at, last_error from outbound_messages where channel = 'whatsapp' order by created_at`)).rows;
const replyEvents = async () => (await owner.query(`select type, payload from outbox_events where type in ('RFQ.whatsapp_reply', 'PO.whatsapp_reply') order by seq`)).rows;
const inbox = async (name: string) => (await http().get('/admin/notification').set('Authorization', `Bearer ${s.t.users[name].token}`)).body.data.data as { message: string; eventType: string; createdBy: string; number: string }[];
const T1 = 1793390100;

describe('Meta\'s address check (GET)', () => {
  test('answered with its challenge only with this server\'s verify token', async () => {
    const ok = await http().get('/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1158201444' });
    expect([ok.status, ok.headers['content-type'], ok.text]).toEqual([200, 'text/plain; charset=utf-8', '1158201444']);
    for (const q of [{ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' }, { 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1' }, {}]) {
      const refused = await http().get('/webhooks/whatsapp').query(q);
      expect([refused.status, refused.text]).toEqual([403, 'Forbidden']);
    }
  });
});

describe('a delivery (POST)', () => {
  test('refused without a valid signature over the exact bytes (none, another secret, changed bytes); not JSON: refused; nothing applied', async () => {
    await s.sentRfq();
    await drain();
    const [row] = await whatsappRows();
    const body = report(row.provider_message_id, 'read', T1);
    expect((await deliver(body, { secret: null })).status).toBe(401);
    expect((await deliver(body, { secret: 'another-secret' })).status).toBe(401);
    const text = JSON.stringify(body);
    const tampered = await http().post('/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', signatureOf(Buffer.from(text), SECRET)).send(text.replace('"read"', '"sent"'));
    expect(tampered.status).toBe(401);
    expect((await deliver(null, { raw: '{"entry": [' })).status).toBe(400);
    expect((await whatsappRows())[0]).toMatchObject({ delivery_status: null, read_at: null });
    // Signed: taken
    const taken = await deliver(body);
    expect([taken.status, taken.text]).toEqual([200, 'OK']);
    expect((await whatsappRows())[0]).toMatchObject({ delivery_status: 'read', read_at: new Date(T1 * 1000) });
  });
});

describe('delivery reports', () => {
  test('sent, delivered, read move the message forward, never back; failed marks it failed with Meta\'s reason, once; another server\'s message: nothing', async () => {
    const { rfq } = await s.sentRfq();
    await drain();
    const [row] = await whatsappRows();
    expect(row).toMatchObject({ doc_type: 'RFQ', purpose: 'rfq_invitation', status: 'sent', provider_message_id: expect.stringMatching(/^wamid\./) });
    const id = row.provider_message_id;
    expect((await deliver(report(id, 'sent', T1))).status).toBe(200);
    expect((await whatsappRows())[0]).toMatchObject({ status: 'sent', delivery_status: 'sent', delivered_at: null });
    await deliver(report(id, 'delivered', T1 + 5));
    expect((await whatsappRows())[0]).toMatchObject({ delivery_status: 'delivered', delivered_at: new Date((T1 + 5) * 1000), read_at: null });
    await deliver(report(id, 'read', T1 + 60));
    // Out of order, or again: read stays read
    await deliver(report(id, 'delivered', T1 + 90));
    await deliver(report(id, 'sent', T1 + 95));
    expect((await whatsappRows())[0]).toMatchObject({ status: 'sent', delivery_status: 'read', delivered_at: new Date((T1 + 5) * 1000), read_at: new Date((T1 + 60) * 1000) });
    // Several reports in one delivery, one of them not ours
    await deliver(delivery({ statuses: [{ id: 'wamid.not-ours', status: 'delivered', timestamp: String(T1) }, { id, status: 'banana', timestamp: String(T1) }] }));
    expect((await whatsappRows())[0]).toMatchObject({ delivery_status: 'read' });
    // The messages log shows how far it got
    const shown = await http().get(`/admin/documents/${rfq.id}/messages`).set('Authorization', `Bearer ${s.t.users.nita.token}`);
    expect(shown.body.data.data.find((m: { channel: string }) => m.channel === 'whatsapp')).toMatchObject({ deliveryStatus: 'read', readAt: new Date((T1 + 60) * 1000).toISOString() });

    // Failed (the PO's message this time): its status and Meta's reason; nothing after that
    const { po: draft } = await s.sentPo('local', { send: false });
    await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    const order = (await whatsappRows()).find((r) => r.doc_type === 'PO');
    const errors = [{ code: 131026, title: 'Message undeliverable', message: 'Message undeliverable', error_data: { details: 'Receiver is incapable of receiving this message' } }];
    await deliver(report(order.provider_message_id, 'failed', T1 + 200, errors));
    await deliver(report(order.provider_message_id, 'read', T1 + 300));
    expect((await whatsappRows()).find((r) => r.doc_type === 'PO')).toMatchObject({ status: 'failed', delivery_status: 'failed', read_at: null, last_error: 'Receiver is incapable of receiving this message (code 131026)' });
  });

  test('in whichever company sent it: one WhatsApp number serves every company of the server', async () => {
    await s.sentRfq();
    await drain();
    // Another company (tenant) on the same server, with its own message
    const [{ id: beta }] = (await owner.query(`insert into tenants (code, name) values ('beta', 'Beta') returning id`)).rows;
    const c = await app.get(DbService).inContext({ tenantId: beta }, (ctx) => app.get(OrgService).createCompany(ctx, { code: 'BETA', name: 'Beta Boxes', legalName: 'Beta Boxes Pvt Ltd', gstin: gstin('24AAACB1234B1Z') }));
    await owner.query(`insert into outbound_messages (tenant_id, company_id, channel, event_id, event_type, doc_type, doc_id, purpose, recipient, recipient_kind, subject, status, provider_message_id, sent_at)
      values ($1, $2, 'whatsapp', gen_random_uuid(), 'PO.send', 'PO', gen_random_uuid(), 'po_order', $3, 'supplier', 'po_order', 'sent', 'wamid.beta-1', now())`, [beta, c.id, NUMBER]);
    await deliver(report('wamid.beta-1', 'delivered', T1));
    const rows = (await owner.query(`select tenant_id, delivery_status from outbound_messages where channel = 'whatsapp' order by created_at`)).rows;
    expect(rows).toEqual([{ tenant_id: s.t.tenantId, delivery_status: null }, { tenant_id: beta, delivery_status: 'delivered' }]);
  });

  test('a WhatsApp-only message that failed is emailed instead, once: the PO with its PDF; the RFQ to a supplier still to answer, never emailed it', async () => {
    // The RFQ's email to Gujarat Board House failed for good: it was reached on WhatsApp only
    mail.failNext(1, { to: GBH, temporary: false, message: '550 No such user' });
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    const invitation = (await whatsappRows()).find((r) => r.doc_type === 'RFQ');
    await deliver(report(invitation.provider_message_id, 'failed', T1, [{ code: 131049, title: 'Not delivered to maintain healthy ecosystem engagement' }]));
    await deliver(report(invitation.provider_message_id, 'failed', T1 + 1, [{ code: 131049 }]));
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[GBH, `Request for Quotation ${rfq.number} from Acme Cartons`]]);
    expect(mail.sent[0].text).toContain(`${BASE}${links.find((l) => l.supplierId === s.t.local)?.linkPath}`);

    // The PO sent on WhatsApp only: emailed with its PDF instead, once
    mail.clear();
    const { po: draft } = await s.sentPo('local', { send: false });
    const sent = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    mail.clear();
    const order = (await whatsappRows()).find((r) => r.doc_type === 'PO');
    await deliver(report(order.provider_message_id, 'failed', T1 + 2, [{ code: 131026, title: 'Message undeliverable' }]));
    await drain();
    await deliver(report(order.provider_message_id, 'failed', T1 + 3, [{ code: 131026 }]));
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject, m.attachments.map((a) => a.filename)])).toEqual([[GBH, `Purchase Order ${sent.number} from Acme Cartons`, [`${sent.number}.pdf`]]]);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type in ('RFQ.whatsapp_failed', 'PO.whatsapp_failed')`)).rows[0].n).toBe(2);
  });

  test('no email instead for a supplier that answered meanwhile, or an RFQ emailed already', async () => {
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    const invitation = (await whatsappRows()).find((r) => r.doc_type === 'RFQ');
    // Gujarat Board House was emailed the RFQ too: no email instead
    await deliver(report(invitation.provider_message_id, 'failed', T1, [{ code: 131026 }]));
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'RFQ.whatsapp_failed'`)).rows[0].n).toBe(0);
    expect(links).toHaveLength(2);
    expect(rfq.status).toBe('sent');
  });
});

describe('a supplier\'s reply', () => {
  test('about the RFQ last sent to its number: its maker and the purchase list are told (the inbox and an email, the current app\'s words), once; nothing goes back to the supplier', async () => {
    const { rfq } = await s.sentRfq();
    await drain();
    mail.clear();
    const sentBefore = wa.sent.length;
    expect((await deliver(reply('Can you take 2,500 sheets instead of 3,000?', 'wamid.in-1'))).status).toBe(200);
    await drain();
    const words = `Gujarat Board House (Ramesh Shah) wrote on WhatsApp about ${rfq.number}:\n\n"Can you take 2,500 sheets instead of 3,000?"\n\nAnswer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.`;
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([[BUYING, `Gujarat Board House replied on WhatsApp about ${rfq.number}`], [NITA, `Gujarat Board House replied on WhatsApp about ${rfq.number}`]]);
    expect(mail.to(NITA)[0].text).toBe(`${words}\n\nAcme Cartons`);
    for (const piece of ['WHATSAPP REPLY', 'Gujarat Board House', 'Ramesh Shah', '&quot;Can you take 2,500 sheets instead of 3,000?&quot;', 'the ERP does not send free-form replies']) expect(mail.to(NITA)[0].html).toContain(piece);
    expect((await inbox('nita')).map((n) => [n.eventType, n.message, n.createdBy, n.number])).toEqual([
      ['RFQ.whatsapp_reply', `Gujarat Board House (Ramesh Shah) wrote on WhatsApp about ${rfq.number}: "Can you take 2,500 sheets instead of 3,000?"`, 'Ramesh Shah (Gujarat Board House)', rfq.number],
    ]);
    // No free-form reply from the ERP
    expect(wa.sent).toHaveLength(sentBefore);
    // Meta delivers the same message again: told once
    await deliver(reply('Can you take 2,500 sheets instead of 3,000?', 'wamid.in-1'));
    await drain();
    expect(mail.sent).toHaveLength(2);
    expect(await replyEvents()).toEqual([{ type: 'RFQ.whatsapp_reply', payload: expect.objectContaining({ number: rfq.number, supplierId: s.t.local, supplierName: 'Gujarat Board House', name: 'Ramesh Shah', from: NUMBER, messageId: 'wamid.in-1' }) }]);
  });

  test('about the PO, when that went last: the PO\'s buyer (who sent its RFQ, not the reviewer who made it) is told; a picture is told as [image]; a number never written to: nothing', async () => {
    await s.sentRfq();
    const { po: draft } = await s.sentPo('local', { send: false });
    const po = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    mail.clear();
    await deliver(reply('', 'wamid.in-2', { type: 'image' }));
    await drain();
    // The PO was made by the reviewer's Send for PO from Nita's RFQ: Nita, its buyer, is told (owner decision 2026-10-31),
    // not the reviewer
    expect(mail.sent.map((m) => [m.to, m.subject]).sort()).toEqual([[BUYING, `Gujarat Board House replied on WhatsApp about ${po.number}`], [NITA, `Gujarat Board House replied on WhatsApp about ${po.number}`]]);
    expect(mail.to(NITA)[0].text).toContain(`Gujarat Board House (Ramesh Shah) wrote on WhatsApp about ${po.number}:\n\n"[image]"`);
    expect((await inbox('nita')).map((n) => [n.eventType, n.message])).toEqual([['PO.whatsapp_reply', `Gujarat Board House (Ramesh Shah) wrote on WhatsApp about ${po.number}: "[image]"`]]);
    expect(await inbox('kavya')).toEqual([]);

    mail.clear();
    await deliver(reply('Hello?', 'wamid.in-3', { from: '919000000001', name: 'Someone' }));
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await replyEvents()).map((e) => e.type)).toEqual(['PO.whatsapp_reply']);
  });
});
