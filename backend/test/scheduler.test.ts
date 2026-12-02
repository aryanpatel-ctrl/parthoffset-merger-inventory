/**
 * The scheduled reminders, run with the tests' own clock (SchedulerService.runDue(now)) and the in-memory mail
 * transport: off unless SCHEDULER=true (nothing is scheduled here: the setting is not given); the RFQ's one automatic
 * reminder in the last 24 hours before its deadline, to suppliers reached 12 hours or more before and not answered;
 * PO hold reminders every po.hold_reminder_days days the way the PO reached the supplier; each claimed once, also
 * when two servers run at the same moment.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { ENV, Env } from '../src/config/env';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { RfqReminderService } from '../src/integration/messaging/rfq-reminders.service';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { endOfLocalDay } from '../src/common/local-dates';
import { PoService } from '../src/modules/purchasing/po.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const H = 3600000;
const SHREE = 'patelaryan2707+shree@gmail.com';
const GBH = 'patelaryan2707+gbh@gmail.com';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'https://erp.example.test', MAIL_TRANSPORT: 'memory' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  mail.clear();
  await owner.query(`update suppliers set email = $2 where id = $1`, [s.t.mumbai, SHREE]);
  await owner.query(`update suppliers set contact_email = $2 where id = $1`, [s.t.local, GBH]);
});

const drain = () => app.get(EventDispatcher).drain();
const scheduler = () => app.get(SchedulerService);
const claims = async () => (await owner.query(`select kind, cycle, reminder_no, event_id is not null as has_event from scheduled_reminders order by kind, reminder_no`)).rows;

test('off unless SCHEDULER=true: not set here, so no timer runs and nothing is claimed by itself', async () => {
  expect(app.get<Env>(ENV).SCHEDULER).toBe('false');
  expect(scheduler().running).toBe(false);
  const { po } = await s.sentPo('local');
  await s.inT((ctx) => app.get(PoService).hold(ctx, po.id, 'Client payment pending'), 'nita');
  await owner.query(`update purchase_orders set held_at = now() - interval '30 days' where id = $1`, [po.id]);
  await drain();
  expect(await claims()).toEqual([]);
});

describe('the RFQ\'s automatic reminder', () => {
  const setUp = async () => {
    const { rfq, links } = await s.sentRfq();
    await drain();
    mail.clear();
    const deadline = endOfLocalDay(rfq.quoteDeadline as string, 'Asia/Kolkata');
    // The RFQ emails went out 13 hours before "now" (6 hours before the deadline)
    const now = new Date(deadline.getTime() - 6 * H);
    await owner.query(`update outbound_messages set sent_at = $1, created_at = $1 where purpose = 'rfq_invitation'`, [new Date(now.getTime() - 13 * H)]);
    return { rfq, links, deadline, now };
  };

  test('once, in the last 24 hours, to the suppliers that have not answered, with their links; never again for that deadline', async () => {
    const { rfq, links, deadline, now } = await setUp();
    expect(await scheduler().runDue(new Date(deadline.getTime() - 30 * H))).toMatchObject({ rfqReminders: 0, poHoldReminders: 0, failed: 0, stagedFilesRemoved: 0, stockMismatches: 0, issueMismatches: 0, expiredHolds: 0, progressMismatches: 0 });
    expect(await scheduler().runDue(now)).toMatchObject({ rfqReminders: 1, poHoldReminders: 0, failed: 0, stagedFilesRemoved: 0, stockMismatches: 0, issueMismatches: 0, expiredHolds: 0, progressMismatches: 0 });
    expect(await claims()).toEqual([{ kind: 'rfq_auto', cycle: rfq.quoteDeadline, reminder_no: 1, has_event: true }]);
    await drain();
    expect(mail.sent.map((m) => m.to).sort()).toEqual([GBH, SHREE]);
    expect(mail.to(SHREE)[0].subject).toMatch(new RegExp(`^Reminder: quotation for ${rfq.number} due`));
    expect(mail.to(SHREE)[0].html).toContain(links.find((l) => l.supplierId === s.t.mumbai)?.linkPath as string);
    mail.clear();
    expect((await scheduler().runDue(new Date(now.getTime() + H))).rfqReminders).toBe(0);
    await drain();
    expect(mail.sent).toEqual([]);
  });

  test('only suppliers reached 12 hours or more before and not answered; none due: the reminder is not used up', async () => {
    const { links, now } = await setUp();
    await owner.query(`update outbound_messages set sent_at = $1 where purpose = 'rfq_invitation'`, [new Date(now.getTime() - 2 * H)]);
    expect((await scheduler().runDue(now)).rfqReminders).toBe(0);
    expect(await claims()).toEqual([]);
    // Gujarat Board House answers (declines); Shree Paper Mart was reached long enough ago
    const token = (links.find((l) => l.supplierId === s.t.local)?.linkPath as string).split('/').at(-1);
    expect((await http().post(`/api/public/supplier-quote/acme/${token}/decline`).send({ reason: 'Out of stock for this quality' })).status).toBe(200);
    await owner.query(`update outbound_messages set sent_at = $1 where purpose = 'rfq_invitation' and recipient = $2`, [new Date(now.getTime() - 13 * H), SHREE]);
    expect((await scheduler().runDue(now)).rfqReminders).toBe(1);
    await drain();
    expect(mail.sent.filter((m) => m.subject.startsWith('Reminder')).map((m) => m.to)).toEqual([SHREE]);
  });

  test('two servers at the same moment: one reminder', async () => {
    const { rfq, now } = await setUp();
    const db = app.get(DbService);
    const reminders = app.get(RfqReminderService);
    const runs = await Promise.all([0, 1].map(() => db.inContext({ tenantId: s.t.tenantId }, (ctx) => reminders.autoRemind(ctx, rfq.id, now))));
    expect(runs.sort()).toEqual([false, true]);
    await drain();
    expect(mail.sent.filter((m) => m.subject.startsWith('Reminder')).map((m) => m.to).sort()).toEqual([GBH, SHREE]);
  });

  test('not while the RFQ is in quotation review or cancelled', async () => {
    const { rfq, now } = await setUp();
    await s.inT((ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'The job was cancelled'), 'nita');
    expect((await scheduler().runDue(now)).rfqReminders).toBe(0);
    expect(await claims()).toEqual([]);
  });
});

describe('PO hold reminders', () => {
  /** Shree Paper Mart's PO emailed, then put on hold */
  const heldPo = async () => {
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    const pos = app.get(PoService);
    const po = await s.inT(async (ctx) => pos.send(ctx, draft.id, 'email', await s.who('nita')), 'nita');
    await drain();
    await s.inT((ctx) => pos.hold(ctx, po.id, 'Client payment pending'), 'nita');
    await drain();
    mail.clear();
    const [{ held_at: heldAt }] = (await owner.query(`select held_at from purchase_orders where id = $1`, [po.id])).rows;
    return { po, heldAt: new Date(heldAt) };
  };

  test('every 3 days after the hold, to the address the PO went to (never the reason); not twice; stops when resumed', async () => {
    const { po, heldAt } = await heldPo();
    const at = (days: number) => new Date(heldAt.getTime() + days * 24 * H);
    expect((await scheduler().runDue(at(2.9))).poHoldReminders).toBe(0);
    expect((await scheduler().runDue(at(3))).poHoldReminders).toBe(1);
    expect((await scheduler().runDue(at(3.5))).poHoldReminders).toBe(0);
    await drain();
    expect(mail.sent.map((m) => [m.to, m.subject])).toEqual([[SHREE, `Still on hold: Purchase Order ${po.number} from Acme Cartons`]]);
    expect(mail.sent[0].text).toContain('On hold since');
    expect(mail.sent[0].html + mail.sent[0].text).not.toContain('payment');
    // The next one 3 days after the last
    expect((await scheduler().runDue(at(5.9))).poHoldReminders).toBe(0);
    expect((await scheduler().runDue(at(6.1))).poHoldReminders).toBe(1);
    expect((await claims()).map((c) => [c.kind, c.reminder_no])).toEqual([['po_hold', 1], ['po_hold', 2]]);
    await s.inT((ctx) => app.get(PoService).resume(ctx, po.id), 'nita');
    expect((await scheduler().runDue(at(20))).poHoldReminders).toBe(0);
  });

  test('the company\'s own interval; two servers at once: one reminder; a held PO never sent is not reminded', async () => {
    const { po, heldAt } = await heldPo();
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'po.hold_reminder_days', 5, { companyId: s.t.companyId }));
    const at = (days: number) => new Date(heldAt.getTime() + days * 24 * H);
    expect((await scheduler().runDue(at(4))).poHoldReminders).toBe(0);
    const db = app.get(DbService);
    const runs = await Promise.all([0, 1].map(() => db.inContext({ tenantId: s.t.tenantId }, (ctx) => scheduler().holdReminder(ctx, po.id, at(5)))));
    expect(runs.sort()).toEqual([false, true]);
    await drain();
    expect(mail.sent).toHaveLength(1);

    const { po: draft } = await s.sentPo('local', { send: false });
    await s.inT((ctx) => app.get(PoService).hold(ctx, draft.id, 'Client payment pending'), 'nita');
    await owner.query(`update purchase_orders set held_at = now() - interval '30 days' where id = $1`, [draft.id]);
    await scheduler().runDue(new Date(Date.now() + 30 * 24 * H));
    expect((await owner.query(`select count(*)::int as n from scheduled_reminders where doc_id = $1`, [draft.id])).rows[0].n).toBe(0);
  });
});
