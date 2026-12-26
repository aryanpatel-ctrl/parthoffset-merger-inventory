/**
 * WhatsApp Web when things go wrong (found in the audit of 2026-12-11): a message made while it is not connected waits
 * and goes when it connects; a chat WhatsApp can't find is a failure, not "sent"; a send that never answers does not
 * hold the others; a failed message is emailed instead; the connection comes back by itself, is not trusted when its
 * browser is dead, never hangs on "starting", opens one browser for two clicks, and Disconnect really disconnects.
 * A fake client stands in for the browser: no network.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { loadEnv } from '../src/config/env';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { InMemoryMailTransport, MAIL_TRANSPORT, SendError } from '../src/integration/mail/mail-transport';
import { SESSION_FOLDER, WebClient, WebTimings, WhatsAppWebService } from '../src/integration/whatsapp/web/whatsapp-web.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const GROUP = `120363000000000001${'@g'}.us`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const QUICK: WebTimings = { start: 150, send: 150, health: 40, reconnect: [30] };

class Fake implements WebClient {
  handlers: Record<string, (...a: any[]) => void> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  destroyed = false;
  sent: string[] = [];
  mode: 'ok' | 'vanish' | 'throw' | 'hang' = 'ok';
  health: 'CONNECTED' | 'dead' = 'CONNECTED';
  browserEnded: (() => void) | null = null;
  pupBrowser = { on: (_: string, f: () => void) => { this.browserEnded = f; } };
  info = { wid: { user: '91' }, pushname: 'x' };
  on(e: string, f: (...a: any[]) => void) { this.handlers[e] = f; return this; } // eslint-disable-line @typescript-eslint/no-explicit-any
  async initialize() {}
  async destroy() { this.destroyed = true; }
  async logout() {}
  async getState() { if (this.health === 'dead') throw new Error('Session closed'); return this.health; }
  async getChats() { return []; }
  async getNumberId(n: string) { return { _serialized: n }; }
  async sendMessage(id: string) {
    if (this.mode === 'hang') return new Promise<never>(() => {});
    if (this.mode === 'throw') throw new Error('network down');
    if (this.mode === 'vanish') return undefined as never;
    this.sent.push(id);
    return { id: { _serialized: `m${this.sent.length}` } };
  }
}

const dirs = () => mkdtempSync(path.join(tmpdir(), 'wa-rel-'));

describe('the connection', () => {
  class Service extends WhatsAppWebService {
    made: Fake[] = [];
    protected timings = QUICK;
    protected async createClient() { await wait(10); const f = new Fake(); this.made.push(f); return f; }
    last() { return this.made[this.made.length - 1]; }
  }
  const make = (linked = true) => {
    const dir = dirs();
    if (linked) mkdirSync(path.join(dir, SESSION_FOLDER));
    return new Service(loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/x', JWT_SECRET: 'x'.repeat(40), PUBLIC_APP_URL: 'https://e.com', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'web', WHATSAPP_WEB_SESSION_DIR: dir }));
  };
  const ready = async (linked = true) => { const s = make(linked); await s.connect(); s.last().handlers.ready(); return s; };

  test('two Connects at once open one browser', async () => {
    const s = make();
    await Promise.all([s.connect(), s.connect(), s.connect()]);
    expect(s.made).toHaveLength(1);
    await s.onModuleDestroy();
  });

  test('Disconnect while it is still starting really disconnects', async () => {
    const s = make();
    const starting = s.connect();
    await s.disconnect();
    await starting;
    s.made[0]?.handlers.ready?.();
    expect(s.status().state).toBe('idle');
    expect(s.made.every((f) => f.destroyed)).toBe(true);
    await wait(100);
    expect(s.made.length).toBeLessThanOrEqual(1);
  });

  test('a browser that closes while the code waits to be scanned does not leave a dead code on the screen', async () => {
    const s = make();
    await s.connect();
    s.last().handlers.qr('code');
    s.last().browserEnded?.();
    await wait(5);
    expect(s.status().qr).toBeNull();
    expect(s.status().state).toBe('failed');
    await s.onModuleDestroy();
  });

  test('a code that was never scanned leaves no login behind; a scanned one is kept', async () => {
    const s = make();
    await s.connect();
    s.last().handlers.qr('code');
    expect(s.hasSavedSession()).toBe(false);
    s.last().handlers.authenticated();
    s.last().handlers.ready();
    expect(s.hasSavedSession()).toBe(true);
    await s.onModuleDestroy();
  });

  test('a dropped connection comes back by itself with the kept login', async () => {
    const s = await ready();
    s.last().handlers.disconnected('CONNECTION_LOST');
    await wait(120);
    expect(s.made.length).toBe(2);
    expect(s.made[0].destroyed).toBe(true);
    s.last().handlers.ready();
    expect(s.status().state).toBe('ready');
    await s.onModuleDestroy();
  });

  test('a logout from the phone is not retried: it needs a new scan', async () => {
    const s = await ready();
    s.last().handlers.disconnected('LOGOUT');
    await wait(120);
    expect(s.made).toHaveLength(1);
    expect(s.status().state).toBe('idle');
    expect(s.status().error).toMatch(/scan the code again/);
  });

  test('a browser that stops answering is no longer "connected", and is replaced', async () => {
    const s = await ready();
    s.last().health = 'dead';
    await wait(200);
    expect(s.made[0].destroyed).toBe(true);
    expect(s.made.length).toBeGreaterThan(1);
    expect(s.status().state).not.toBe('ready');
    await s.onModuleDestroy();
  });

  test('a browser that closes is noticed at once', async () => {
    const s = await ready();
    s.last().browserEnded?.();
    await wait(10);
    expect(s.status().state).not.toBe('ready');
    await s.onModuleDestroy();
  });

  test('starting that never finishes is given up and tried again', async () => {
    const s = make();
    await s.connect();
    s.last().handlers.authenticated();
    await wait(300);
    expect(s.made[0].destroyed).toBe(true);
    expect(s.made.length).toBeGreaterThan(1);
    await s.onModuleDestroy();
  });

  test('a code waiting to be scanned is not given up', async () => {
    const s = make(false);
    await s.connect();
    s.last().handlers.qr('CODE');
    await wait(300);
    expect(s.status()).toMatchObject({ state: 'qr', qr: 'CODE' });
    expect(s.made).toHaveLength(1);
    await s.onModuleDestroy();
  });

  test('a chat WhatsApp cannot find is a failure, not "sent"', async () => {
    const s = await ready();
    s.last().mode = 'vanish';
    const e = await s.sendText({ groupId: GROUP }, 'x').catch((x) => x);
    expect(e).toBeInstanceOf(SendError);
    expect(e.temporary).toBe(false);
    expect(e.message).toMatch(/did not find this group/);
    await s.onModuleDestroy();
  });

  test('a send that never answers ends, and is not sent again by itself (it may have gone)', async () => {
    const s = await ready();
    s.last().mode = 'hang';
    const e = await s.sendText({ groupId: GROUP }, 'x').catch((x) => x);
    expect(e).toBeInstanceOf(SendError);
    expect(e.temporary).toBe(false);
    expect(e.message).toMatch(/did not confirm/);
    await s.onModuleDestroy();
  });
});

describe('messages', () => {
  const GBH = 'patelaryan2707+gbh@gmail.com';
  const DIR = dirs();
  let app: INestApplication;
  let http: Awaited<ReturnType<typeof startApp>>['http'];
  let owner: Pool;
  let s: Awaited<ReturnType<typeof buyingSetup>>;
  let mail: InMemoryMailTransport;
  const fake = new Fake();

  beforeAll(async () => {
    ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'https://erp.example.test', MAIL_TRANSPORT: 'memory', WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'web', WHATSAPP_WEB_SESSION_DIR: dirs(), FILE_STORAGE: 'disk', FILE_STORAGE_DIR: DIR }));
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
    fake.mode = 'ok';
    await owner.query(`update suppliers set contact_email = $2, whatsapp_group_id = $3 where id = $1`, [s.t.local, GBH, GROUP]);
    await s.inT((ctx) => app.get(SuppliersService).setWhatsappConsent(ctx, s.t.local, true));
  });

  const drain = () => app.get(EventDispatcher).drain();
  const due = () => owner.query(`update outbox_events set run_after = now() where status = 'pending'`);
  const connect = async () => { await app.get(WhatsAppWebService).connect(); fake.handlers.ready(); };
  const rows = async (docType: string) => (await owner.query(`select status, coalesce(last_error, '') as why, attempts from outbound_messages where channel = 'whatsapp' and doc_type = $1 order by created_at`, [docType])).rows;
  const poOnWhatsApp = async () => {
    const { po } = await s.sentPo('local', { send: false });
    return s.inT(async (ctx) => app.get(PoService).send(ctx, po.id, 'whatsapp', await s.who('nita')), 'nita');
  };

  test('made while not connected: it waits, using up no attempt, and goes when WhatsApp connects', async () => {
    await s.sentRfq();
    await drain();
    expect(await rows('RFQ')).toEqual([{ status: 'queued', why: 'Waiting for WhatsApp to connect', attempts: 0 }]);
    // Looked at again and again meanwhile: still waiting, still nothing used up
    for (let i = 0; i < 12; i++) { await due(); await drain(); }
    expect(await rows('RFQ')).toEqual([{ status: 'queued', why: 'Waiting for WhatsApp to connect', attempts: 0 }]);
    // On its one event, however long it waits: no pile of records (was a new one every minute)
    expect((await owner.query(`select status, attempts from outbox_events where type = 'MESSAGE.deliver' and payload ? 'whatsapp'`)).rows).toEqual([{ status: 'pending', attempts: 0 }]);
    expect(fake.sent).toEqual([]);
    await connect();
    await due();
    await drain();
    expect(fake.sent).toEqual([GROUP]);
    expect((await rows('RFQ'))[0]).toMatchObject({ status: 'sent', why: '' });
    // Once only
    await due();
    await drain();
    expect(fake.sent).toHaveLength(1);
  });

  test('a PO that waited a whole day is given up, and the supplier has it by email', async () => {
    await connect();
    const sent = await poOnWhatsApp();
    await app.get(WhatsAppWebService).disconnect();
    mail.clear();
    await drain();
    expect((await rows('PO'))[0]).toMatchObject({ status: 'queued', why: 'Waiting for WhatsApp to connect' });
    await owner.query(`update outbound_messages set created_at = now() - interval '25 hours' where channel = 'whatsapp' and doc_type = 'PO'`);
    for (let i = 0; i < 3; i++) { await due(); await drain(); }
    expect((await rows('PO'))[0]).toMatchObject({ status: 'failed', why: 'WhatsApp stayed disconnected for a day: not sent' });
    // By email exactly once (when it was made while disconnected, or after giving up)
    expect(mail.sent.filter((m) => m.subject === `Purchase Order ${sent.number} from Acme Cartons`).map((m) => m.to)).toEqual([GBH]);
  });

  test('a PO whose group is gone is marked failed and emailed instead, once', async () => {
    await connect();
    fake.mode = 'vanish';
    const sent = await poOnWhatsApp();
    for (let i = 0; i < 3; i++) { await due(); await drain(); }
    expect((await rows('PO'))[0]).toMatchObject({ status: 'failed' });
    expect(mail.sent.filter((m) => m.subject === `Purchase Order ${sent.number} from Acme Cartons`).map((m) => m.to)).toEqual([GBH]);
  });

  test('one WhatsApp send that never answers does not hold the emails behind it', async () => {
    await connect();
    fake.mode = 'hang';
    (app.get(WhatsAppWebService) as unknown as { timings: WebTimings }).timings = QUICK;
    await s.sentRfq();
    await drain();
    expect((await rows('RFQ'))[0].status).toBe('failed');
    expect((await owner.query(`select count(*)::int as n from outbound_messages where channel = 'email' and status = 'queued'`)).rows[0].n).toBe(0);
    expect(mail.sent.length).toBeGreaterThan(0);
  });
});
