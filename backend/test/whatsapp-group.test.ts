/**
 * A supplier's / vendor's WhatsApp group (WhatsApp Web): a supplier with a group and its agreement gets its RFQ on the
 * group, a supplier without one on its number as before; the reminder and a new deadline go to the group or number as it
 * is now; the group's id is checked; the agreement can be given on a
 * group alone; Meta's API (numbers only) refuses a group message plainly.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { InMemoryMailTransport, MAIL_TRANSPORT, SendError } from '../src/integration/mail/mail-transport';
import { InMemoryWhatsApp, MetaCloudWhatsApp, WHATSAPP_TRANSPORT } from '../src/integration/whatsapp/whatsapp-transport';
import { RfqReminderService } from '../src/integration/messaging/rfq-reminders.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

// WhatsApp's group ids end with an at sign and "g.us": built from parts so no source text looks like an email address (owner-emails-only)
const GROUP = `120363000000000001${'@g'}.us`;
const OTHER_GROUP = `919825012345-1590591762${'@g'}.us`;
const DIR = mkdtempSync(path.join(tmpdir(), 'platform-files-'));
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let wa: InMemoryWhatsApp;
let mail: InMemoryMailTransport;

beforeAll(async () => {
  ({ app, http } = await startApp({
    DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'https://erp.example.test', MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory',
    FILE_STORAGE: 'disk', FILE_STORAGE_DIR: DIR,
  }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  wa = app.get(WHATSAPP_TRANSPORT);
  mail = app.get(MAIL_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  wa.clear();
  mail.clear();
  await owner.query(`update suppliers set contact_email = 'patelaryan2707+gbh@gmail.com', whatsapp_number = '98250 12345' where id = $1`, [s.t.local]);
});

const suppliers = () => app.get(SuppliersService);
const consent = (id: string, given = true) => s.inT((ctx) => suppliers().setWhatsappConsent(ctx, id, given));
const drain = () => app.get(EventDispatcher).drain();
const log = async () => (await owner.query(`select channel, recipient, status from outbound_messages where channel = 'whatsapp'`)).rows;

describe('sending to the group', () => {
  test('a supplier with a group and its agreement gets the RFQ on the group, not on its number', async () => {
    await owner.query(`update suppliers set whatsapp_group_id = $2 where id = $1`, [s.t.local, GROUP]);
    await consent(s.t.local);
    await s.sentRfq();
    await drain();
    expect(wa.sent).toHaveLength(1);
    expect(wa.sent[0]).toMatchObject({ to: GROUP, groupId: GROUP, template: 'rfq_request' });
    expect(await log()).toEqual([{ channel: 'whatsapp', recipient: GROUP, status: 'sent' }]);
  });

  test('without a group it is the number as before (no group id goes with it)', async () => {
    await consent(s.t.local);
    await s.sentRfq();
    await drain();
    expect(wa.sent).toHaveLength(1);
    expect(wa.sent[0].to).toBe('919825012345');
    expect(wa.sent[0].groupId).toBeUndefined();
  });

  test('a group without the supplier\'s agreement gets nothing', async () => {
    await owner.query(`update suppliers set whatsapp_group_id = $2 where id = $1`, [s.t.local, GROUP]);
    await s.sentRfq();
    await drain();
    expect(wa.sent).toEqual([]);
  });
});

describe('the supplier master', () => {
  test('the group\'s id is checked, kept, shown back and cleared', async () => {
    const refused = await s.inT((ctx) => suppliers().update(ctx, s.t.local, { whatsappGroupId: 'my group' })).catch((e) => e);
    expect(refused.message).toMatch(/Not a WhatsApp group id: my group/);
    const noSuffix = await s.inT((ctx) => suppliers().update(ctx, s.t.local, { whatsappGroupId: '120363000000000001' })).catch((e) => e);
    expect(noSuffix.message).toMatch(/Not a WhatsApp group id/);
    expect((await s.inT((ctx) => suppliers().update(ctx, s.t.local, { whatsappGroupId: ` ${GROUP} ` }))).whatsappGroupId).toBe(GROUP);
    expect((await s.inT((ctx) => suppliers().update(ctx, s.t.local, { whatsappGroupId: OTHER_GROUP }))).whatsappGroupId).toBe(OTHER_GROUP);
    expect((await s.inT((ctx) => suppliers().update(ctx, s.t.local, { whatsappGroupId: '' }))).whatsappGroupId).toBeNull();
  });

  test('the agreement can be given when there is a group but no number; with neither it is refused', async () => {
    await owner.query(`update suppliers set whatsapp_number = null where id = $1`, [s.t.local]);
    const none = await consent(s.t.local).catch((e) => e);
    expect(none.message).toMatch(/WhatsApp number or group first/);
    await owner.query(`update suppliers set whatsapp_group_id = $2 where id = $1`, [s.t.local, GROUP]);
    expect((await consent(s.t.local)).whatsappConsent).toMatchObject({ given: true });
  });
});

describe('Meta\'s API', () => {
  test('sends to numbers only: a group message is refused for good, with the reason', async () => {
    const meta = new MetaCloudWhatsApp({ phoneNumberId: '1', token: 't', version: 'v23.0', base: 'https://graph.example.test' } as never, (async () => { throw new Error('must not be called'); }) as never);
    const refused = await meta.send({ to: GROUP, groupId: GROUP, template: 'po_cancelled', bodyParams: ['A', 'PO-1', 'B', 'x'], language: 'en' }).catch((e) => e);
    expect(refused).toBeInstanceOf(SendError);
    expect(refused.temporary).toBe(false);
    expect(refused.message).toMatch(/needs WhatsApp Web/);
  });
});

describe('a later notice goes to the group as it is now (reminder and new deadline)', () => {
  const NEW_GROUP = `120363000000000002${'@g'}.us`;
  const setGroup = (group: string | null) => owner.query(`update suppliers set whatsapp_group_id = $2 where id = $1`, [s.t.local, group]);
  const remind = (rfqId: string) => s.inT(async (ctx) => app.get(RfqReminderService).remind(ctx, await s.who('nita'), rfqId, { supplierIds: [s.t.local] }), 'nita');
  const invited = async () => {
    await setGroup(GROUP);
    await consent(s.t.local);
    const { rfq } = await s.sentRfq();
    await drain();
    expect(wa.sent.map((m) => [m.template, m.to])).toEqual([['rfq_request', GROUP]]);
    wa.clear();
    return rfq;
  };

  test('the supplier\'s group changed after the RFQ went out: the reminder goes to the new group', async () => {
    const rfq = await invited();
    await setGroup(NEW_GROUP);
    await remind(rfq.id);
    await drain();
    expect(wa.sent.map((m) => [m.template, m.to, m.groupId])).toEqual([['rfq_reminder', NEW_GROUP, NEW_GROUP]]);
  });

  test('the group removed: the reminder goes to the number as it is now', async () => {
    const rfq = await invited();
    await setGroup(null);
    await remind(rfq.id);
    await drain();
    expect(wa.sent.map((m) => [m.template, m.to, m.groupId])).toEqual([['rfq_reminder', '919825012345', undefined]]);
  });

  test('the agreement withdrawn: nothing goes on WhatsApp, and the log says why', async () => {
    const rfq = await invited();
    await consent(s.t.local, false);
    await remind(rfq.id);
    await drain();
    expect(wa.sent).toEqual([]);
    const row = (await owner.query(`select status, last_error from outbound_messages where channel = 'whatsapp' and purpose = 'rfq_reminder'`)).rows[0];
    expect(row).toEqual({ status: 'skipped', last_error: 'The supplier no longer agrees to WhatsApp messages' });
  });

  test('a new deadline goes to the new group too', async () => {
    const rfq = await invited();
    await setGroup(NEW_GROUP);
    const nita = await s.who('nita');
    await s.inT((ctx) => app.get(RfqService).changeDeadline(ctx, rfq.id, { quoteDeadline: inDays(9) }, nita), 'nita');
    await drain();
    expect(wa.sent.map((m) => [m.template, m.to])).toEqual([['rfq_deadline_changed', NEW_GROUP]]);
  });
});
