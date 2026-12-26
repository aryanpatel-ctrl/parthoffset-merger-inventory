/**
 * The overdue PO's "Remind supplier" (the current app's remind-delivery, user decision 2026-10-24), with the in-memory
 * transports (nothing leaves the process): a PO with the supplier (sent or partly received), not on hold, past its
 * delivery date with something still to receive is reminded by hand (purchaseOrder_send), not again within 10
 * minutes; it goes the way the PO was sent (the email with the order's CC and the buyer's note, the approved WhatsApp
 * template when WhatsApp is on); a PO handed over by hand is noted in its history (the buyer phones the supplier).
 * Refused on hold, not with the supplier (a draft, received, closed, cancelled) and before the delivery date has passed.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { InMemoryWhatsApp, WHATSAPP_OFF, WHATSAPP_TRANSPORT } from '../src/integration/whatsapp/whatsapp-transport';
import { PoService } from '../src/modules/purchasing/po.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const BASE = 'https://erp.example.test';
const SHREE = 'patelaryan2707+shree@gmail.com';
const GBH = 'patelaryan2707+gbh@gmail.com';
const NITA = 'hetnpatel2004+nita@gmail.com';
const DAY = /^\d{2} [A-Z][a-z]{2} \d{4}$/;

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;
let wa: InMemoryWhatsApp;

const prepare = async (a: INestApplication, h: typeof http) => {
  const setup = await buyingSetup(a, owner, h);
  await owner.query(`update suppliers set email = $2 where id = $1`, [setup.t.mumbai, SHREE]);
  await owner.query(`update suppliers set contact_email = $2, whatsapp_number = '98250 12345' where id = $1`, [setup.t.local, GBH]);
  await owner.query(`update users set email = $2 where id = $1`, [setup.t.users.nita.id, NITA]);
  return setup;
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
  wa = app.get(WHATSAPP_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await prepare(app, http);
  mail.clear();
  wa.clear();
});

const drain = (a = app) => a.get(EventDispatcher).drain();
const pos = (a = app) => a.get(PoService);
const remind = (poId: string, body: Record<string, unknown> = {}, as = 'nita', h = http, setup = s) => h().post(`/admin/purchase-orders/${poId}/remind-delivery`).set('Authorization', `Bearer ${setup.t.users[as].token}`).send(body);
/** The PO's delivery date moved into the past (as time passing would) */
// The PO's date and its lines' (each line is due on its own date since report 2026-12-01 item 18; setting the PO's sets them)
const dueOn = async (poId: string, date: string) => {
  await owner.query(`update purchase_orders set delivery_date = $1 where id = $2`, [date, poId]);
  await owner.query(`update po_lines set delivery_date = $1 where po_id = $2`, [date, poId]);
};
const reminders = async () => (await owner.query(`select channel, recipient, cc, status, last_error, subject from outbound_messages where purpose = 'po_delivery_reminder' order by created_at, channel`)).rows;
const history = async (poId: string) => (await owner.query(`select changes, reason from change_log where doc_id = $1 and changes::text like '%delivery reminder%' order by seq`, [poId])).rows;

/** A PO sent to Shree Paper Mart by email with a CC, now `daysLate` days past its delivery date */
const overdueByEmail = async (daysLate = 3) => {
  const { po: draft } = await s.sentPo('mumbai', { send: false });
  const po = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'email', await s.who('nita'), { cc: ['patelaryan2707+accounts@gmail.com'] }), 'nita');
  await drain();
  mail.clear();
  await dueOn(po.id, inDays(-daysLate));
  return po;
};

describe('Remind supplier on an overdue PO', () => {
  test('emailed the way the PO was sent, with its CC and the buyer\'s note, on the letterhead; noted in the PO history; not again within 10 minutes', async () => {
    const po = await overdueByEmail(3);
    const res = await remind(po.id, { note: 'Please send by Friday' });
    expect([res.status, res.body.message]).toEqual([200, 'Delivery reminder queued for Shree Paper Mart: it goes the way the PO was sent']);
    expect(res.body.data).toMatchObject({ po: po.number, via: 'email', noted: false, dueDate: inDays(-3), daysLate: 3, pending: [{ itemName: 'Art Card - 300 GSM - ITC', quantity: 6, uom: 'Ream' }], note: 'Please send by Friday' });
    expect(mail.sent).toEqual([]);
    await drain();
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0];
    expect([m.to, m.cc, m.replyTo, m.subject]).toEqual([SHREE, ['patelaryan2707+accounts@gmail.com'], NITA, `Delivery reminder: Purchase Order ${po.number} from Acme Cartons`]);
    expect(m.text).toContain(`Purchase Order ${po.number} was due on `);
    expect(m.text).toContain('(3 days ago) and these items have not reached us yet. Please send them, or tell us the new delivery date.');
    expect(m.text).toContain('- Art Card - 300 GSM - ITC: 6 Ream');
    expect(m.text).toContain('Please send by Friday');
    for (const piece of ['DELIVERY REMINDER', 'Acme Cartons', 'Shree Paper Mart', 'MESSAGE FROM NITA', 'Please send by Friday']) expect(m.html).toContain(piece);
    expect(wa.sent).toEqual([]);
    expect(await reminders()).toEqual([{ channel: 'email', recipient: SHREE, cc: ['patelaryan2707+accounts@gmail.com'], status: 'sent', last_error: null, subject: m.subject }]);
    expect(await history(po.id)).toEqual([{ changes: [{ field: 'delivery reminder', from: null, to: '3 days late, sent the way the PO was sent (email)' }], reason: 'Please send by Friday' }]);

    // Again at once: refused (double clicks); 11 minutes later: sent again, never twice for one reminder
    expect((await remind(po.id)).body).toEqual({ status: false, message: 'A reminder was sent a few minutes ago' });
    await owner.query(`update outbox_events set created_at = created_at - interval '11 minutes' where type = 'PO.delivery_reminder'`);
    expect((await remind(po.id)).status).toBe(200);
    await drain();
    await drain();
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1].text).not.toContain('Please send by Friday');
  });

  test('partly received: only what is still to come; the right, a PO not overdue yet, on hold, and every PO not with the supplier are refused', async () => {
    const po = await overdueByEmail(1);
    // The right to send POs, for its plant
    expect((await remind(po.id, {}, 'sunil')).status).toBe(403);
    expect((await remind(po.id, { note: 'x'.repeat(501) })).body).toEqual({ status: false, message: 'The note to the supplier is at most 500 characters' });
    // Not overdue on the delivery day itself, nor before it
    await dueOn(po.id, inDays(0));
    expect((await remind(po.id)).body).toEqual({ status: false, message: `${po.number} is not overdue: it is due on ${inDays(0)}` });
    await dueOn(po.id, inDays(2));
    expect((await remind(po.id)).body).toEqual({ status: false, message: `${po.number} is not overdue: it is due on ${inDays(2)}` });
    await dueOn(po.id, inDays(-1));
    // On hold: not reminded (we asked the supplier to wait); resumed: it is
    await s.inT((ctx) => pos().hold(ctx, po.id, 'Client payment pending'), 'nita');
    expect((await remind(po.id)).body).toEqual({ status: false, message: `${po.number} is on hold: resume it before reminding the supplier.` });
    await s.inT((ctx) => pos().resume(ctx, po.id), 'nita');
    // 2 of the 6 Ream received: the rest is still to come
    const line = po.lines[0];
    await s.inT((ctx) => pos().receive(ctx, po.id, [{ lineId: line.id, quantity: (line.quantityStock / 6) * 2 }], 'GRN accepted'), 'sunil');
    const part = await remind(po.id);
    expect(part.status).toBe(200);
    expect(part.body.data.pending).toEqual([{ itemName: 'Art Card - 300 GSM - ITC', quantity: 4, uom: 'Ream' }]);
    await drain();
    expect(mail.sent.filter((m) => m.subject.startsWith('Delivery reminder')).map((m) => m.text.includes('- Art Card - 300 GSM - ITC: 4 Ream'))).toEqual([true]);
    await owner.query(`update outbox_events set created_at = created_at - interval '11 minutes' where type = 'PO.delivery_reminder'`);
    // Closed (ERPNext's Close: a partly received PO stops expecting the rest): not with the supplier any more
    await s.inT((ctx) => pos().close(ctx, po.id, 'The rest is not needed any more'), 'nita');
    expect((await remind(po.id)).body).toEqual({ status: false, message: `${po.number} is not with the supplier, so there is nothing to remind.` });
    // Re-opened, it waits for the rest again; everything received: not with the supplier any more
    await s.inT((ctx) => pos().reopen(ctx, po.id), 'nita');
    await s.inT((ctx) => pos().receive(ctx, po.id, [{ lineId: line.id, quantity: (line.quantityStock / 6) * 4 }], 'GRN accepted'), 'sunil');
    expect((await remind(po.id)).body).toEqual({ status: false, message: `${po.number} is not with the supplier, so there is nothing to remind.` });

    // A draft, and a cancelled PO
    const { po: draft } = await s.sentPo('local', { send: false });
    expect((await remind(draft.id)).body).toEqual({ status: false, message: 'Draft PO is not with the supplier, so there is nothing to remind.' });
    const sent = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'email', await s.who('nita')), 'nita');
    await dueOn(sent.id, inDays(-2));
    await s.inT((ctx) => pos().cancel(ctx, sent.id, 'Not needed any more'), 'nita');
    expect((await remind(sent.id)).body).toEqual({ status: false, message: `${sent.number} is not with the supplier, so there is nothing to remind.` });
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'PO.delivery_reminder'`)).rows[0].n).toBe(1);
  });

  test('put on hold before the reminder went out: it is not sent', async () => {
    const po = await overdueByEmail(2);
    expect((await remind(po.id)).status).toBe(200);
    await s.inT((ctx) => pos().hold(ctx, po.id, 'Client payment pending'), 'nita');
    await drain();
    expect(mail.sent.map((m) => m.subject)).toEqual([`On hold: Purchase Order ${po.number} from Acme Cartons`]);
    expect(await reminders()).toEqual([expect.objectContaining({ channel: 'email', recipient: SHREE, status: 'skipped', last_error: 'The PO is on hold' })]);
  });

  test('sent on WhatsApp: reminded there with the approved po_delivery_reminder template, no email; handed over by hand: noted in its history, nothing sent', async () => {
    await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, true));
    const { po: draft } = await s.sentPo('local', { send: false });
    const po = await s.inT(async (ctx) => pos().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await drain();
    wa.clear();
    await dueOn(po.id, inDays(-4));
    expect((await remind(po.id, { note: 'Truck?' })).body.data).toMatchObject({ via: 'whatsapp', daysLate: 4 });
    await drain();
    expect(mail.sent).toEqual([]);
    expect(wa.sent).toEqual([expect.objectContaining({ to: '919825012345', template: 'po_delivery_reminder', bodyParams: ['Gujarat Board House', po.number, 'Acme Cartons', expect.stringMatching(DAY)] })]);
    expect(wa.sent[0].buttonParam).toBeUndefined();
    expect(await reminders()).toEqual([expect.objectContaining({ channel: 'whatsapp', recipient: '919825012345', status: 'sent', subject: 'po_delivery_reminder' })]);

    // By hand: nothing goes out, the PO's history keeps it
    const { po: byHand } = await s.sentPo('mumbai');
    await dueOn(byHand.id, inDays(-1));
    mail.clear();
    wa.clear();
    const noted = await remind(byHand.id, { note: 'Called Mr Shah' });
    expect([noted.status, noted.body.message, noted.body.data.noted]).toEqual([200, 'Noted in the PO history: remind the supplier by phone (this PO was not sent by email or WhatsApp)', true]);
    await drain();
    expect([mail.sent, wa.sent]).toEqual([[], []]);
    expect((await owner.query(`select count(*)::int as n from outbound_messages where doc_id = $1 and purpose = 'po_delivery_reminder'`, [byHand.id])).rows[0].n).toBe(0);
    expect(await history(byHand.id)).toEqual([{ changes: [{ field: 'delivery reminder', from: null, to: 'noted: 1 day late, the supplier reminded by phone / in person' }], reason: 'Called Mr Shah' }]);
  });
});

describe('WhatsApp switched off (WHATSAPP_ENABLED not set)', () => {
  let off: INestApplication;
  let offHttp: typeof http;
  beforeAll(async () => {
    ({ app: off, http: offHttp } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: BASE, MAIL_TRANSPORT: 'memory', WHATSAPP_TRANSPORT: 'memory' }));
    registerTestJob(off);
  });
  afterAll(async () => { await off.close(); });

  test('a PO that reached the supplier on WhatsApp: the reminder is recorded as not sent there, with the reason, and emailed; nothing reaches Meta', async () => {
    const t = await prepare(off, offHttp);
    // The PO's WhatsApp message went out earlier (while WhatsApp was on)
    const { po } = await t.sentPo('local');
    await owner.query(`update purchase_orders set sent_via = 'whatsapp' where id = $1`, [po.id]);
    await owner.query(`insert into outbound_messages (tenant_id, company_id, channel, event_id, event_type, doc_type, doc_id, purpose, recipient, recipient_kind, party_id, subject, status, sent_at)
      values ($1, $2, 'whatsapp', gen_random_uuid(), 'PO.send', 'PO', $3, 'po_order', '919825012345', 'supplier', $4, 'po_order', 'sent', now())`, [t.t.tenantId, t.t.companyId, po.id, t.t.local]);
    await owner.query(`update suppliers set whatsapp_number = '919825012345', whatsapp_consent = '{"given": true}' where id = $1`, [t.t.local]);
    await dueOn(po.id, inDays(-2));
    expect((await remind(po.id, {}, 'nita', offHttp, t)).status).toBe(200);
    await drain(off);
    // The email instead, as the PO itself (2026-12-26): the reminder is never left unsaid
    expect((off.get(MAIL_TRANSPORT) as InMemoryMailTransport).sent).toHaveLength(1);
    expect((off.get(WHATSAPP_TRANSPORT) as { kind: string }).kind).toBe('disabled');
    expect((await reminders()).filter((r) => r.channel === 'whatsapp')).toEqual([expect.objectContaining({ recipient: '919825012345', status: 'skipped', last_error: WHATSAPP_OFF })]);
  });
});
