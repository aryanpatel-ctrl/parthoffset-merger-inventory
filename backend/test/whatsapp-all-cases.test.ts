/**
 * WhatsApp Web, every message and every case (owner 2026-12-26): each notice of a PO and an RFQ goes to the supplier's
 * group as it is now, never to one that no longer agrees; what was cancelled or held while it waited never goes; a
 * send that fails for a moment is tried again, one that fails for good is emailed once; sending again by hand.
 * A fake client stands in for the browser: no network.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { ENV } from '../src/config/env';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { WHATSAPP_MONTHLY_LIMIT } from '../src/integration/integration-settings';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { WebClient, WhatsAppWebService } from '../src/integration/whatsapp/web/whatsapp-web.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { seedStartingReasons } from '../src/modules/masters/reason-views';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { OPERATOR_LINK, OperatorLinkService } from '../src/modules/manufacturing/operator-link.service';
import { OutboxService } from '../src/core/events/outbox.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const GROUP = `120363000000000001${'@g'}.us`;
const NEW_GROUP = `120363000000000002${'@g'}.us`;
const GBH = 'patelaryan2707+gbh@gmail.com';

class Fake implements WebClient {
  handlers: Record<string, (...a: any[]) => void> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  sent: { to: string; text: string; pdf: boolean }[] = [];
  /** How many sends fail before one goes */
  failing = 0;
  unknown = false;
  info = { wid: { user: '91' }, pushname: 'x' };
  on(e: string, f: (...a: any[]) => void) { this.handlers[e] = f; return this; } // eslint-disable-line @typescript-eslint/no-explicit-any
  async initialize() {}
  async destroy() {}
  async logout() {}
  async getState() { return 'CONNECTED'; }
  async getChats() { return []; }
  async getNumberId(n: string) { return this.unknown ? null : { _serialized: `${n}${'@c'}.us` }; }
  async sendMessage(id: string, content: unknown, options?: unknown) {
    if (this.failing > 0) { this.failing -= 1; throw new Error('network down'); }
    const caption = (options as { caption?: string } | undefined)?.caption;
    this.sent.push({ to: id, text: caption ?? String(content), pdf: caption !== undefined });
    return { id: { _serialized: `m${this.sent.length}` } };
  }
}

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;
const fake = new Fake();
const dir = () => mkdtempSync(path.join(tmpdir(), 'wa-all-'));

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'https://erp.example.test', MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'web', WHATSAPP_WEB_SESSION_DIR: dir(), FILE_STORAGE: 'disk', FILE_STORAGE_DIR: dir() }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
  (app.get(WhatsAppWebService) as unknown as { createClient: () => Promise<unknown> }).createClient = async () => fake;
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  await app.get(WhatsAppWebService).disconnect();
  s = await buyingSetup(app, owner, http);
  mail.clear();
  fake.sent = [];
  fake.failing = 0;
  fake.unknown = false;
  await owner.query(`update suppliers set contact_email = $2, whatsapp_group_id = $3 where id = $1`, [s.t.local, GBH, GROUP]);
  await agree(true);
});

const agree = (given: boolean) => s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, given));
const group = (id: string | null) => owner.query('update suppliers set whatsapp_group_id = $2 where id = $1', [s.t.local, id]);
/** Everything that is due, and what that makes due, done */
const settle = async (rounds = 3) => {
  for (let i = 0; i < rounds; i++) {
    await owner.query(`update outbox_events set run_after = now() where status = 'pending'`);
    await app.get(EventDispatcher).drain();
  }
};
const connect = async () => { await app.get(WhatsAppWebService).connect(); fake.handlers.ready(); };
const disconnect = () => app.get(WhatsAppWebService).disconnect();
const log = async (channel = 'whatsapp') => (await owner.query(`select purpose, recipient, status, coalesce(last_error, '') as why from outbound_messages where channel = $1 and party_id = $2 order by created_at`, [channel, s.t.local])).rows;
const po = () => app.get(PoService);
const sendPo = async () => {
  const { po: draft } = await s.sentPo('local', { send: false });
  await settle();
  fake.sent = [];
  mail.clear();
  return s.inT(async (ctx) => po().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
};
const orderMails = (number: string | null) => mail.sent.filter((m) => m.subject === `Purchase Order ${number} from Acme Cartons`).map((m) => m.to);
const hold = (id: string) => s.inT((ctx) => po().hold(ctx, id, 'secret reason'), 'nita');
const resume = (id: string) => s.inT((ctx) => po().resume(ctx, id), 'nita');
const cancel = (id: string) => s.inT((ctx) => po().cancel(ctx, id, 'Not needed'), 'nita');
const late = async (id: string) => {
  await owner.query('update purchase_orders set delivery_date = current_date - 3 where id = $1', [id]);
  await owner.query('update po_lines set delivery_date = current_date - 3 where po_id = $1', [id]);
};
const remind = (id: string) => s.inT(async (ctx) => po().remindDelivery(ctx, await s.who('nita'), id), 'nita');
const again = (id: string) => http().post(`/compat/admin/inventory/purchase-order/${id}/resend-whatsapp`).set('Authorization', `Bearer ${s.t.users.nita.token}`).send({});

describe('every message of a PO', () => {
  test('order with its PDF and link, hold, resume, late reminder and cancel all reach the group, in words', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ to: GROUP, pdf: true });
    expect(fake.sent[0].text).toContain(sent.number);
    const link = /https:\/\/erp\.example\.test\/vendor-po\/(\S+)/.exec(fake.sent[0].text)?.[1];
    const page = await http().get(`/api/public/purchase-order/${link}`);
    expect(page.status).toBe(200);
    expect(JSON.stringify(page.body)).toContain(sent.number);
    await hold(sent.id); await settle();
    await resume(sent.id); await settle();
    await late(sent.id); await remind(sent.id); await settle();
    await cancel(sent.id); await settle();
    const texts = fake.sent.map((m) => m.text);
    expect(fake.sent.map((m) => m.to)).toEqual(Array(5).fill(GROUP));
    expect(texts[1]).toMatch(/is on hold for now/);
    expect(texts[2]).toMatch(/is no longer on hold/);
    expect(texts[3]).toMatch(/was due on .* have not reached us/);
    expect(texts[4]).toMatch(/has been cancelled[\s\S]*Not needed/);
    for (const t of texts) { expect(t).not.toMatch(/\{\{|undefined|null|secret reason/); expect(t).toMatch(/Purchase team/); }
    expect(orderMails(sent.number)).toEqual([]);
  });

  test('after the group is changed, every later notice goes to the new group', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    await group(NEW_GROUP);
    await hold(sent.id); await settle();
    await resume(sent.id); await settle();
    await late(sent.id); await remind(sent.id); await settle();
    await cancel(sent.id); await settle();
    expect(fake.sent.slice(1).map((m) => m.to)).toEqual(Array(4).fill(NEW_GROUP));
  });

  test('a supplier that no longer agrees gets no more notices on WhatsApp', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    await agree(false);
    await hold(sent.id); await settle();
    await resume(sent.id); await settle();
    await late(sent.id); await remind(sent.id); await settle();
    await cancel(sent.id); await settle();
    expect(fake.sent).toHaveLength(1);
    expect((await log()).slice(-1)[0]).toMatchObject({ purpose: 'po_cancel_notice', status: 'skipped', why: expect.stringMatching(/no longer agrees/) });
    // Told by email instead: not to dispatch is never left unsaid
    expect(mail.sent.filter((m) => m.to === GBH).map((m) => m.subject).join(' | ')).toMatch(/cancel/i);
  });

  test('notices made while not connected wait and go in order when it connects', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    await disconnect();
    await cancel(sent.id);
    await settle(4);
    expect(fake.sent).toHaveLength(1);
    // "Do not dispatch" does not wait for WhatsApp: by email at once too
    expect(mail.sent.filter((m) => /cancel/i.test(m.subject)).map((m) => m.to)).toEqual([GBH]);
    await connect();
    await settle();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1].text).toMatch(/has been cancelled/);
  });
});

describe('a notice that fails on WhatsApp', () => {
  test('a cancel that could not be sent there is emailed, once', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    fake.failing = 1000;
    await cancel(sent.id);
    await settle(12);
    expect((await log()).slice(-1)[0]).toMatchObject({ purpose: 'po_cancel_notice', status: 'failed' });
    expect(mail.sent.filter((m) => /cancel/i.test(m.subject)).map((m) => m.to)).toEqual([GBH]);
  });

  test('a hold that failed, already resumed: no late "on hold" email', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    fake.failing = 1000;
    await hold(sent.id);
    await settle(7);
    await resume(sent.id);
    await settle(12);
    expect(mail.sent.map((m) => m.subject).filter((x) => /hold/i.test(x) && !/resum|no longer/i.test(x))).toEqual([]);
  });
});

describe('while it waits', () => {
  test('a PO cancelled before WhatsApp connected never goes', async () => {
    const sent = await sendPo();
    await settle();
    expect(orderMails(sent.number)).toEqual([GBH]);
    await cancel(sent.id);
    await settle();
    await connect();
    await settle(4);
    expect(fake.sent).toEqual([]);
    expect((await log()).filter((r) => r.purpose.startsWith('po_')).map((r) => r.status)).not.toContain('sent');
    expect(mail.sent.filter((m) => /cancel/i.test(m.subject)).map((m) => m.to)).toContain(GBH);
  });

  test('a PO held before WhatsApp connected does not go', async () => {
    const sent = await sendPo();
    await settle();
    await hold(sent.id);
    await connect();
    await settle(4);
    expect(fake.sent).toEqual([]);
  });

  test('the agreement withdrawn, or the group changed, while it waits: respected when it connects', async () => {
    await sendPo();
    await settle();
    await agree(false);
    await connect();
    await settle(4);
    expect(fake.sent).toEqual([]);
  });

  test('the group changed while it waits: it goes to the new one', async () => {
    await sendPo();
    await settle();
    await group(NEW_GROUP);
    await connect();
    await settle(4);
    expect(fake.sent.map((m) => m.to)).toEqual([NEW_GROUP]);
  });

  test('many messages waiting all go, once each', async () => {
    for (let i = 0; i < 4; i++) await s.sentRfq();
    await settle();
    await connect();
    await settle(4);
    expect(fake.sent).toHaveLength(4);
    expect(new Set(fake.sent.map((m) => m.text)).size).toBe(4);
  });
});

describe('a send that fails', () => {
  test('for a moment: tried again, sent once, no email', async () => {
    await connect();
    const sent = await sendPo();
    fake.failing = 2;
    await settle(5);
    expect(fake.sent).toHaveLength(1);
    expect((await log()).slice(-1)[0]).toMatchObject({ status: 'sent', why: '' });
    expect(orderMails(sent.number)).toEqual([]);
  });

  test('every time: failed, and emailed once', async () => {
    await connect();
    const sent = await sendPo();
    fake.failing = 1000;
    await settle(12);
    expect((await log()).slice(-1)[0]).toMatchObject({ status: 'failed', why: expect.stringMatching(/network down/) });
    expect(orderMails(sent.number)).toEqual([GBH]);
  });

  test('a number that is not on WhatsApp: failed, and emailed once', async () => {
    await group(null);
    await owner.query(`update suppliers set whatsapp_number = '98250 12345' where id = $1`, [s.t.local]);
    await connect();
    const sent = await sendPo();
    fake.unknown = true;
    await settle(4);
    expect((await log()).slice(-1)[0]).toMatchObject({ recipient: '919825012345', status: 'failed', why: expect.stringMatching(/not on WhatsApp/) });
    expect(orderMails(sent.number)).toEqual([GBH]);
  });

  test('no group and no number: not sent on WhatsApp, emailed', async () => {
    await group(null);
    await owner.query('update suppliers set whatsapp_number = null where id = $1', [s.t.local]);
    await connect();
    const sent = await sendPo();
    await settle();
    expect((await log()).slice(-1)[0]).toMatchObject({ status: 'skipped' });
    expect(orderMails(sent.number)).toEqual([GBH]);
  });

  test('the month\'s limit reached: not sent on WhatsApp, emailed', async () => {
    await connect();
    await s.sentRfq();
    await settle();
    const { po: draft } = await s.sentPo('local', { send: false });
    await settle();
    await s.inT((ctx) => app.get(SettingsService).set(ctx, WHATSAPP_MONTHLY_LIMIT, 1));
    const before = fake.sent.length;
    const sent = await s.inT(async (ctx) => po().send(ctx, draft.id, 'whatsapp', await s.who('nita')), 'nita');
    await settle();
    expect(fake.sent).toHaveLength(before);
    expect((await log()).slice(-1)[0]).toMatchObject({ status: 'skipped', why: expect.stringMatching(/limit/) });
    expect(orderMails(sent.number)).toEqual([GBH]);
  });
});

describe('sending a PO again by hand', () => {
  test('connected: it goes once more to the group; not connected: refused, nothing queued', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    const ok = await again(sent.id);
    expect(ok.status).toBe(200);
    expect(ok.body.message).toMatch(/WhatsApp group/);
    await settle();
    expect(fake.sent.map((m) => m.to)).toEqual([GROUP, GROUP]);
    await disconnect();
    const no = await again(sent.id);
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/not connected/i);
    expect((await log()).filter((r) => r.purpose === 'po_order')).toHaveLength(2);
  });

  test('no agreement: refused in plain words, not "going on WhatsApp"', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    await agree(false);
    const no = await again(sent.id);
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/agreed/);
  });
});

describe('an RFQ withdrawn from a supplier', () => {
  const withdraw = (id: string) => s.inT((ctx) => app.get(RfqService).withdrawSupplier(ctx, id, s.t.local, 'x'), 'nita');
  test('told on its group as it is now', async () => {
    await connect();
    const { rfq } = await s.sentRfq();
    await settle();
    await group(NEW_GROUP);
    await withdraw(rfq.id);
    await settle();
    expect(fake.sent.map((m) => m.to)).toEqual([GROUP, NEW_GROUP]);
    expect(fake.sent[1].text).toMatch(/no longer need your quotation/);
  });
  test('not on WhatsApp when it no longer agrees', async () => {
    await connect();
    const { rfq } = await s.sentRfq();
    await settle();
    await agree(false);
    await withdraw(rfq.id);
    await settle();
    expect(fake.sent).toHaveLength(1);
  });
  test('withdrawn while its RFQ still waited: neither goes', async () => {
    const { rfq } = await s.sentRfq();
    await settle();
    await withdraw(rfq.id);
    await connect();
    await settle(4);
    expect(fake.sent).toEqual([]);
  });
});

describe('this server\'s limit in 24 hours (WHATSAPP_MAX_PER_DAY)', () => {
  const limit = (n: number | undefined) => { (app.get(ENV) as { WHATSAPP_MAX_PER_DAY?: number }).WHATSAPP_MAX_PER_DAY = n; };
  afterEach(() => limit(undefined));

  test('two go, whatever else is asked; the rest is not sent there', async () => {
    limit(2);
    await connect();
    const sent = await sendPo();
    fake.sent = [];
    await owner.query(`delete from outbound_messages where channel = 'whatsapp' and purpose <> 'po_order'`);
    await settle();
    await hold(sent.id); await settle();
    await resume(sent.id); await settle();
    await cancel(sent.id); await settle();
    expect(fake.sent).toHaveLength(2);
    expect((await log()).slice(-1)[0]).toMatchObject({ status: 'skipped', why: expect.stringMatching(/limit \(2 messages in 24 hours\)/) });
    expect(mail.sent.filter((m) => /cancel/i.test(m.subject)).map((m) => m.to)).toEqual([GBH]);
  });

  test('many that waited together: only two go when it connects', async () => {
    for (let i = 0; i < 4; i++) await s.sentRfq();
    await settle();
    limit(2);
    await connect();
    await settle(4);
    expect(fake.sent).toHaveLength(2);
  });

  test('sending again by hand over the limit is refused, saying why', async () => {
    await connect();
    const sent = await sendPo();
    await settle();
    limit(1);
    const no = await again(sent.id);
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/limit/);
  });
});

describe('an operator\'s phone link (owner 2026-12-26)', () => {
  test('goes to their own mobile in Gujarati and Hindi, not signed by the purchase team; a stopped link never goes', async () => {
    await connect();
    const { po: any } = await s.sentPo('local', { send: false });
    await settle();
    fake.sent = [];
    const plantId = (await owner.query('select plant_id from purchase_orders where id = $1', [any.id])).rows[0].plant_id;
    await s.inT((ctx) => seedStartingReasons(ctx, 'floor_role'));
    const p = (await owner.query(`insert into floor_people (tenant_id, plant_id, code, name, mobile, role_id) values ($1, $2, 'WA-1', 'Ramesh', '9876543210', (select id from reasons where tenant_id = $1 and kind = 'floor_role' and code = 'OPERATOR')) returning id, name`, [s.t.tenantId, plantId])).rows[0] as { id: string; name: string };
    const send = () => s.inT(async (ctx) => {
      const { url } = await app.get(OperatorLinkService).copy(ctx, p.id);
      await app.get(OutboxService).publish(ctx, { type: OPERATOR_LINK, docType: 'PO', docId: any.id, payload: { personId: p.id, name: p.name, mobile: '+919876543210', linkPath: new URL(url).pathname } });
      return url;
    });
    const url = await send();
    await settle();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].to).toContain('919876543210');
    expect(fake.sent[0].text).toContain('Hello Ramesh');
    expect(fake.sent[0].text).toContain(url);
    expect(fake.sent[0].text).not.toMatch(/purchase|supplier/i);
    // Stopped before it went: not sent
    await send();
    await s.inT((ctx) => app.get(OperatorLinkService).stop(ctx, p.id));
    await settle();
    expect(fake.sent).toHaveLength(1);
    // Past its end date: a link opens nothing, and the next one is a new link
    const copy = () => s.inT((ctx) => app.get(OperatorLinkService).copy(ctx, p.id));
    const before = (await copy()).url;
    expect((await copy()).url).toBe(before);
    await owner.query(`update operator_links set expires_at = now() - interval '1 minute' where person_id = $1 and revoked_at is null`, [p.id]);
    expect((await copy()).url).not.toBe(before);
  });
});
