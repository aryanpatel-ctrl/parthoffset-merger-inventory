/**
 * The email allowlist of a test server (MAIL_ALLOWED_RECIPIENTS, the current app's mailGuard.js), with the in-memory
 * mail transport (nothing leaves the process): only patelaryan2707@gmail.com is allowed (its "+tag" forms count as
 * it), hetnpatel2004@gmail.com and its +tags are the blocked side. Every kind of message obeys it: blocked addresses
 * dropped from to and cc, a cc promoted to "to" when the "to" was dropped, an email left with nobody recorded as not
 * sent with the reason and never tried again. WhatsApp is switched off here (WHATSAPP_ENABLED not set): nothing is
 * sent, the reason recorded.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { SettingsService } from '../src/core/settings/settings.service';
import { BLOCKED_MESSAGE, mailboxOf } from '../src/integration/mail/mail-guard';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { MESSAGE_PURPOSES, OutboundService } from '../src/integration/messaging/outbound.service';
import { WHATSAPP_OFF, WHATSAPP_TRANSPORT, WhatsAppTransport } from '../src/integration/whatsapp/whatsapp-transport';
import { GrnService } from '../src/modules/receiving/grn.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const BASE = 'https://erp.example.test';
const ALLOWED = 'patelaryan2707@gmail.com';
const SHREE = 'hetnpatel2004+shree@gmail.com';
const GBH = 'patelaryan2707+gbh@gmail.com';
const NITA = 'hetnpatel2004+nita@gmail.com';
const BUYING = 'patelaryan2707+buying@gmail.com';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;

beforeAll(async () => {
  ({ app, http } = await startApp({
    DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', MAIL_ALLOWED_RECIPIENTS: ` ${ALLOWED.toUpperCase()} `,
    // The switch is not set: even the tests' WhatsApp double is never used
    WHATSAPP_TRANSPORT: 'memory',
  }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  mail.clear();
  await owner.query(`update suppliers set email = $2 where id = $1`, [s.t.mumbai, SHREE]);
  await owner.query(`update suppliers set contact_email = $2, whatsapp_number = '98250 12345' where id = $1`, [s.t.local, GBH]);
  await owner.query(`update users set email = $2 where id = $1`, [s.t.users.nita.id, NITA]);
  await s.inT((ctx) => app.get(SettingsService).set(ctx, 'mail.alert_emails', { purchase: [BUYING] }, { companyId: s.t.companyId }));
});

const drain = () => app.get(EventDispatcher).drain();
const dueNow = () => owner.query(`update outbox_events set run_after = now() where status = 'pending'`);
const log = async (where = 'true') => (await owner.query(`select channel, purpose, recipient, cc, blocked_recipients, status, attempts, last_error from outbound_messages where ${where} order by created_at, recipient`)).rows;
/** Every address an email went out to (to and cc) is the allowed mailbox */
const onlyAllowedWentOut = () => {
  for (const m of mail.sent) for (const a of [m.to, ...m.cc]) expect(mailboxOf(a)).toBe(ALLOWED);
};

describe('every kind of message', () => {
  test('to a blocked address: not sent, the reason recorded, never tried again; to an allowed one (a +tag): sent without the blocked cc', async () => {
    const outbound = app.get(OutboundService);
    const event = { id: randomUUID(), type: 'TEST.messages', docType: null, docId: null, payload: {}, attempts: 0 };
    const tag = (p: string) => p.replace(/_/g, '-');
    await s.inT((ctx) => outbound.queue(ctx, event, s.t.companyId, MESSAGE_PURPOSES.flatMap((purpose) => [
      { channel: 'email' as const, to: `hetnpatel2004+${tag(purpose)}@gmail.com`, recipientKind: 'supplier', purpose, content: { subject: `${purpose} blocked`, html: '<p>x</p>', text: 'x' } },
      { channel: 'email' as const, to: `PatelAryan2707+${tag(purpose)}@gmail.com`, cc: ['hetnpatel2004@gmail.com'], recipientKind: 'supplier', purpose, content: { subject: `${purpose} allowed`, html: '<p>x</p>', text: 'x' } },
    ])));
    await drain();
    await dueNow();
    await drain();
    expect(mail.sent.map((m) => m.subject).sort()).toEqual(MESSAGE_PURPOSES.map((p) => `${p} allowed`).sort());
    onlyAllowedWentOut();
    expect(mail.sent.every((m) => m.cc.length === 0)).toBe(true);
    const rows = await log();
    expect(rows).toHaveLength(MESSAGE_PURPOSES.length * 2);
    for (const purpose of MESSAGE_PURPOSES) {
      expect(rows.filter((r) => r.purpose === purpose).map((r) => [r.recipient, r.status, r.attempts, r.last_error, r.blocked_recipients]).sort()).toEqual([
        [`hetnpatel2004+${tag(purpose)}@gmail.com`, 'skipped', 0, BLOCKED_MESSAGE, [`hetnpatel2004+${tag(purpose)}@gmail.com`]],
        [`patelaryan2707+${tag(purpose)}@gmail.com`, 'sent', 1, null, ['hetnpatel2004@gmail.com']],
      ]);
    }
    // Only the allowed ones were ever handed to the sender
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'MESSAGE.deliver'`)).rows[0].n).toBe(MESSAGE_PURPOSES.length);
  });

  test('a message of an unknown kind is refused (every kind is on the list this test covers)', async () => {
    const outbound = app.get(OutboundService);
    const event = { id: randomUUID(), type: 'TEST.messages', docType: null, docId: null, payload: {}, attempts: 0 };
    await expect(s.inT((ctx) => outbound.queue(ctx, event, s.t.companyId, [{ channel: 'email', to: ALLOWED, recipientKind: 'internal', purpose: 'newsletter', content: { subject: 'x', html: 'x', text: 'x' } }])))
      .rejects.toThrow('Unknown message purpose newsletter: add it to MESSAGE_PURPOSES');
  });
});

describe('the business flows', () => {
  test('RFQ: the blocked supplier is not sent its link (nor reminded), the allowed one is; the buyer\'s alert only to the allowed address; WhatsApp is off', async () => {
    await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, true));
    const { rfq, links } = await s.sentRfq();
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([GBH]);
    expect((await log()).map((r) => [r.channel, r.recipient, r.status, r.last_error]).sort()).toEqual([
      ['email', SHREE, 'skipped', BLOCKED_MESSAGE], ['email', GBH, 'sent', null], ['whatsapp', '919825012345', 'skipped', WHATSAPP_OFF],
    ]);
    expect((app.get(WHATSAPP_TRANSPORT) as WhatsAppTransport).kind).toBe('disabled');

    // A supplier quotes: the buyer (blocked) is not told, the purchase alert list (allowed) is
    const token = (links.find((l) => l.supplierId === s.t.local)?.linkPath as string).split('/').at(-1);
    mail.clear();
    expect((await http().post(`/api/public/supplier-quote/acme/${token}/quote`).send({ validUntil: inDays(10), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, quantity: l.askedQuantity, rate: 10, gstPercent: 12, deliveryDays: 5 })) })).status).toBe(200);
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([BUYING]);
    expect((await log(`purpose = 'rfq_response_alert'`)).map((r) => [r.recipient, r.status, r.last_error])).toEqual([[NITA, 'skipped', BLOCKED_MESSAGE], [BUYING, 'sent', null]]);

    // Reminded by hand: Shree Paper Mart was never reached, so it would get the full RFQ email: blocked again
    mail.clear();
    const res = await http().post(`/admin/rfqs/${rfq.id}/remind`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({});
    expect(res.body.data.queued).toBe(1);
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log(`recipient = '${SHREE}'`)).map((r) => [r.purpose, r.status, r.last_error])).toEqual([['rfq_invitation', 'skipped', BLOCKED_MESSAGE], ['rfq_invitation', 'skipped', BLOCKED_MESSAGE]]);
  });

  test('PO: to a blocked supplier with an allowed CC, the CC becomes the "to"; the hold notice to the blocked address alone is not sent', async () => {
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    await drain();
    mail.clear();
    const accounts = 'patelaryan2707+accounts@gmail.com';
    const po = await s.inT(async (ctx) => app.get(PoService).send(ctx, draft.id, 'email', await s.who('nita'), { cc: [accounts, 'hetnpatel2004+accounts@gmail.com'] }), 'nita');
    await drain();
    expect(mail.sent.map((m) => [m.to, m.cc, m.subject])).toEqual([[accounts, [], `Purchase Order ${po.number} from Acme Cartons`]]);
    expect(mail.sent[0].attachments.map((a) => a.contentType)).toEqual(['application/pdf']);
    expect((await log(`purpose = 'po_order'`)).map((r) => [r.recipient, r.cc, r.blocked_recipients, r.status])).toEqual([
      [SHREE, [accounts, 'hetnpatel2004+accounts@gmail.com'], [SHREE, 'hetnpatel2004+accounts@gmail.com'], 'sent'],
    ]);
    mail.clear();
    await s.inT((ctx) => app.get(PoService).hold(ctx, po.id, 'Client payment pending'), 'nita');
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log(`purpose = 'po_hold_notice'`)).map((r) => [r.recipient, r.status, r.last_error])).toEqual([[SHREE, 'skipped', BLOCKED_MESSAGE]]);
    onlyAllowedWentOut();
  });

  test('purchase return: its notice only to the supplier, and only to an allowed address; to a blocked one recorded as not sent, never tried again', async () => {
    const { po } = await s.sentPo('local');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    const qc = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
    const prId = qc.purchaseReturnId as string;
    await drain();
    mail.clear();
    // Gujarat Board House's address is allowed (a +tag of the allowed mailbox): sent, to it alone
    await s.inT(async (ctx) => app.get(PurchaseReturnService).send(ctx, await s.who('mohan'), prId, { via: 'email' }), 'mohan');
    await drain();
    expect(mail.sent.map((m) => [m.to, m.cc])).toEqual([[GBH, []]]);
    // Its address now a blocked one: emailed again, it is recorded as not sent and never tried again
    const blocked = 'hetnpatel2004+gbh@gmail.com';
    await owner.query(`update suppliers set contact_email = $2 where id = $1`, [s.t.local, blocked]);
    mail.clear();
    expect((await http().post(`/admin/purchase-returns/${prId}/resend`).set('Authorization', `Bearer ${s.t.users.mohan.token}`).send({})).status).toBe(200);
    await drain();
    await dueNow();
    await drain();
    expect(mail.sent).toEqual([]);
    expect((await log(`doc_type = 'PR'`)).map((r) => [r.purpose, r.recipient, r.cc, r.blocked_recipients, r.status, r.attempts, r.last_error])).toEqual([
      ['purchase_return', GBH, [], [], 'sent', 1, null], ['purchase_return', blocked, [], [blocked], 'skipped', 0, BLOCKED_MESSAGE],
    ]);
  });

  test('the allowed list is applied again just before sending: a message queued for an address no longer allowed is not sent and not retried', async () => {
    const { rfq } = await s.sentRfq();
    await drain();
    // As if it was queued on a server without the list: the row and its send event exist for the blocked address
    await owner.query(`update outbound_messages set status = 'queued', last_error = null, blocked_recipients = '{}' where recipient = $1`, [SHREE]);
    const [{ id }] = (await owner.query(`select id from outbound_messages where recipient = $1`, [SHREE])).rows;
    await owner.query(`insert into outbox_events (tenant_id, type, doc_type, doc_id, payload) values ($1, 'MESSAGE.deliver', 'RFQ', $2, $3)`,
      [s.t.tenantId, rfq.id, { messageId: id, email: { content: { subject: 'x', html: 'x', text: 'x' }, cc: [], replyTo: null, attachments: [] } }]);
    await drain();
    await dueNow();
    await drain();
    expect(mail.to(SHREE)).toEqual([]);
    expect((await log(`recipient = '${SHREE}'`)).map((r) => [r.status, r.last_error])).toEqual([['skipped', BLOCKED_MESSAGE]]);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'MESSAGE.deliver' and status <> 'done'`)).rows[0].n).toBe(0);
  });
});
