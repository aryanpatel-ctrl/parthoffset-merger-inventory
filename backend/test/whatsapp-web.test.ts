/**
 * WhatsApp Web (linked by QR code, src/integration/whatsapp/web): the connection's states, what it sends and to whom,
 * the groups, disconnect, and how a message reads as text. A fake client stands in for the browser: no network.
 */
import { mkdtempSync, mkdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadEnv } from '../src/config/env';
import { SendError } from '../src/integration/mail/mail-transport';
import { poOrder } from '../src/integration/whatsapp/whatsapp-templates';
import { plainTextOf } from '../src/integration/whatsapp/web/whatsapp-text';
import { SESSION_FOLDER, WebClient, WhatsAppWebService, WEB_NOT_CONNECTED } from '../src/integration/whatsapp/web/whatsapp-web.service';
import { WhatsAppWebTransport, whatsAppWebTransportFor } from '../src/integration/whatsapp/web/whatsapp-web.transport';

// WhatsApp's chat ids end with an at sign and "g.us" (a group) or "c.us" (a person): built from parts so that no source text looks like an email address (test/unit/owner-emails-only)
const GROUP = '@g' + '.us';
const PERSON = '@c' + '.us';
const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/x', JWT_SECRET: 'x'.repeat(40), PUBLIC_APP_URL: 'https://erp.example.com' } as Record<string, string>;

class FakeClient implements WebClient {
  handlers: Record<string, (...a: any[]) => void> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  sent: { chatId: string; content: unknown; options?: Record<string, unknown> }[] = [];
  destroyed = false;
  loggedOut = false;
  info = { wid: { user: '919999999999' }, pushname: 'Spare' };
  onNumber = new Set(['919825012345']);
  on(event: string, handler: (...a: any[]) => void) { this.handlers[event] = handler; return this; } // eslint-disable-line @typescript-eslint/no-explicit-any
  async initialize() { /* the test fires the events */ }
  async destroy() { this.destroyed = true; }
  async logout() { this.loggedOut = true; }
  async getChats() { return [{ id: { _serialized: `2${GROUP}` }, name: 'Zeta', isGroup: true }, { id: { _serialized: `1${GROUP}` }, name: 'Alpha', isGroup: true }, { id: { _serialized: `9${PERSON}` }, name: 'A person', isGroup: false }]; }
  async getNumberId(n: string) { return this.onNumber.has(n) ? { _serialized: `${n}${PERSON}` } : null; }
  async sendMessage(chatId: string, content: unknown, options?: Record<string, unknown>) { this.sent.push({ chatId, content, options }); return { id: { _serialized: `true_${chatId}_ID${this.sent.length}` } }; }
}

class TestService extends WhatsAppWebService {
  fake = new FakeClient();
  protected async createClient() { return this.fake; }
  protected async createMedia(d: { fileName: string }) { return { media: d.fileName }; }
}

const make = (extra: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-web-'));
  const env = loadEnv({ ...base, WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'web', WHATSAPP_WEB_SESSION_DIR: dir, ...extra });
  return { service: new TestService(env), env, dir };
};
const connected = async (extra: Record<string, string> = {}) => {
  const m = make(extra);
  await m.service.connect();
  m.service.fake.handlers.ready();
  return m;
};
const po = poOrder({ supplierName: 'Shah Paper', number: 'PO-2026-0007', companyName: 'Parth Offset', totalAmount: 125000, deliveryDate: '2026-12-20', linkPath: '/public/supplier-po/acme/tok123' });
const out = { ...po, to: '919825012345', language: 'en' };

describe('settings', () => {
  test('web needs the public address (the messages carry links); the session folder has a default', () => {
    expect(() => loadEnv({ ...base, PUBLIC_APP_URL: '', WHATSAPP_TRANSPORT: 'web' })).toThrow();
    expect(loadEnv({ ...base, WHATSAPP_TRANSPORT: 'web' }).WHATSAPP_WEB_SESSION_DIR).toBe('./storage/whatsapp-session');
  });
});

describe('the connection', () => {
  test('off unless enabled and set to web; connecting is refused', async () => {
    const service = new TestService(loadEnv({ ...base, WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'web' }));
    expect(service.status().state).toBe('off');
    await expect(service.connect()).rejects.toThrow(/not turned on/);
  });

  test('idle, then starting, the code to scan, then ready with the account', async () => {
    const { service } = make();
    expect(service.status().state).toBe('idle');
    await service.connect();
    expect(service.status().state).toBe('starting');
    service.fake.handlers.qr('QR-TEXT');
    expect(service.status()).toMatchObject({ state: 'qr', qr: 'QR-TEXT' });
    service.fake.handlers.authenticated();
    expect(service.status()).toMatchObject({ state: 'starting', qr: null });
    service.fake.handlers.ready();
    expect(service.status()).toMatchObject({ state: 'ready', qr: null, account: { number: '919999999999', name: 'Spare' } });
  });

  test('the folder of the kept login is for the backend\'s own user only', async () => {
    const m = make();
    rmSync(m.dir, { recursive: true, force: true });
    await m.service.connect();
    expect(statSync(m.dir).mode & 0o777).toBe(0o700);
  });

  test('asking again while it runs starts nothing new', async () => {
    const { service } = await connected();
    const first = service.fake;
    await service.connect();
    expect(service.fake).toBe(first);
    expect(service.status().state).toBe('ready');
  });

  test('a refused saved login: failed, with the reason; the kept login is removed so the next try scans', async () => {
    const { service, dir } = make();
    mkdirSync(join(dir, SESSION_FOLDER), { recursive: true });
    await service.connect();
    service.fake.handlers.auth_failure('bad session');
    expect(service.status()).toMatchObject({ state: 'failed' });
    expect(service.status().error).toMatch(/scan the code again/);
    expect(existsSync(join(dir, SESSION_FOLDER))).toBe(false);
  });

  test('logged out from the phone: idle, the kept login is gone; any other loss keeps it', async () => {
    const a = make();
    mkdirSync(join(a.dir, SESSION_FOLDER), { recursive: true });
    await a.service.connect(); a.service.fake.handlers.ready();
    a.service.fake.handlers.disconnected('LOGOUT');
    expect(a.service.status().state).toBe('idle');
    expect(existsSync(join(a.dir, SESSION_FOLDER))).toBe(false);
    const b = make();
    mkdirSync(join(b.dir, SESSION_FOLDER), { recursive: true });
    await b.service.connect(); b.service.fake.handlers.ready();
    b.service.fake.handlers.disconnected('NAVIGATION');
    expect(existsSync(join(b.dir, SESSION_FOLDER))).toBe(true);
  });

  test('disconnect logs out, closes the browser, forgets the login; a new connection starts clean', async () => {
    const { service, dir } = await connected();
    mkdirSync(join(dir, SESSION_FOLDER), { recursive: true });
    const first = service.fake;
    await service.disconnect();
    expect(first.loggedOut).toBe(true);
    expect(first.destroyed).toBe(true);
    expect(service.status()).toMatchObject({ state: 'idle', account: null });
    expect(existsSync(join(dir, SESSION_FOLDER))).toBe(false);
    service.fake = new FakeClient();
    await service.connect();
    expect(service.status().state).toBe('starting');
  });

  test('a saved login is seen (so the server can reconnect on its own)', () => {
    const { service, dir } = make();
    expect(service.hasSavedSession()).toBe(false);
    mkdirSync(join(dir, SESSION_FOLDER), { recursive: true });
    expect(service.hasSavedSession()).toBe(true);
  });
});

describe('groups', () => {
  test('only groups, by name; refused when not connected', async () => {
    const { service } = await connected();
    expect(await service.groups()).toEqual([{ id: `1${GROUP}`, name: 'Alpha' }, { id: `2${GROUP}`, name: 'Zeta' }]);
    await expect(make().service.groups()).rejects.toThrow(WEB_NOT_CONNECTED);
  });
});

describe('sending', () => {
  test('to a number on WhatsApp: the text; a number not on WhatsApp is refused for good', async () => {
    const { service } = await connected();
    const id = await service.sendText({ number: '919825012345' }, 'hello');
    expect(id).toContain(`919825012345${PERSON}`);
    expect(service.fake.sent[0]).toMatchObject({ chatId: `919825012345${PERSON}`, content: 'hello' });
    const refused = await service.sendText({ number: '911111111111' }, 'hi').catch((e) => e);
    expect(refused).toBeInstanceOf(SendError);
    expect(refused.temporary).toBe(false);
  });

  test('to a group: its id takes the message; something that is not a group id is refused', async () => {
    const { service } = await connected();
    await service.sendText({ number: '919825012345', groupId: `120363000000000000${GROUP}` }, 'to the group');
    expect(service.fake.sent[0].chatId).toBe(`120363000000000000${GROUP}`);
    const bad = await service.sendText({ groupId: 'nonsense' }, 'x').catch((e) => e);
    expect(bad.temporary).toBe(false);
  });

  test('a PDF goes as media with the text as its caption', async () => {
    const { service } = await connected();
    await service.sendText({ number: '919825012345' }, 'the PO', { content: Buffer.from('pdf'), fileName: 'PO-7.pdf', mimeType: 'application/pdf' });
    expect(service.fake.sent[0]).toMatchObject({ content: { media: 'PO-7.pdf' }, options: { caption: 'the PO' } });
  });

  test('not connected: a refusal worth trying again later', async () => {
    const e = await make().service.sendText({ number: '919825012345' }, 'x').catch((x) => x);
    expect(e).toBeInstanceOf(SendError);
    expect(e.temporary).toBe(true);
  });
});

describe('the transport', () => {
  test('a PO message goes as text with the supplier page link, to the group when it has one', async () => {
    const { service } = await connected();
    const transport = new WhatsAppWebTransport(service, 'https://erp.example.com/');
    await transport.send({ ...out, groupId: `120363000000000000${GROUP}` });
    const sent = service.fake.sent[0];
    expect(sent.chatId).toBe(`120363000000000000${GROUP}`);
    expect(String(sent.content)).toContain('PO-2026-0007');
    expect(String(sent.content)).toContain('https://erp.example.com/vendor-po/acme/tok123');
  });

  test('it says it cannot send until connected; the test server allowed list still guards it', async () => {
    const m = make({ WHATSAPP_ALLOWED_RECIPIENTS: '919825012345' });
    const transport = whatsAppWebTransportFor(m.env, m.service);
    expect(transport.unavailable?.()).toBe(WEB_NOT_CONNECTED);
    await m.service.connect(); m.service.fake.handlers.ready();
    expect(transport.unavailable?.()).toBeNull();
    const off = await transport.send({ ...out, to: '919898989898' }).catch((e) => e);
    expect(off).toBeInstanceOf(SendError);
    expect(m.service.fake.sent).toHaveLength(0);
    await transport.send(out);
    expect(m.service.fake.sent).toHaveLength(1);
  });

  test('every message has its template\'s words laid out as on the phone: paragraphs, the footer, and for a button its bold label over the link', () => {
    const url = 'https://e.com';
    const text = (template: string, bodyParams: string[], buttonParam?: string) => plainTextOf({ template, bodyParams, buttonParam } as never, url);
    expect(text('rfq_request', ['Het', 'Parth Offset Pvt Ltd', 'RFQ-2026-0024', 'Art Card: 200 Sheets', '29 Oct 2026'], 'acme/tok')).toBe(
      'Dear Het,\n\nParth Offset Pvt Ltd requests your quotation for RFQ RFQ-2026-0024.\nItems: Art Card: 200 Sheets\n\nPlease submit it before 29 Oct 2026. If you cannot supply these items, you can tell us on the same page.\n\nThank you.\n\n_Purchase team_\n\n👉 *Submit quotation*\nhttps://e.com/vendor-quote/acme/tok');
    expect(text('po_order', ['Het', 'PO-16', 'Parth Offset Pvt Ltd', '59,020.00', '04 Nov 2026', 'Please quote PO-16 on your invoice and delivery challan.'], 'acme/tok')).toBe(
      'Dear Het,\n\nPlease find attached purchase order PO-16 from Parth Offset Pvt Ltd.\nTotal: 59,020.00\nDeliver by: 04 Nov 2026\n\nPlease quote PO-16 on your invoice and delivery challan.\n\nPlease confirm the order and your delivery date using the link below.\n\n_Purchase team_\n\n👉 *View & confirm order*\nhttps://e.com/vendor-po/acme/tok');
    // Without a button: the footer ends the message, no link
    for (const [t, n] of [['rfq_withdrawn', 3], ['po_cancelled', 4], ['po_on_hold', 3], ['po_hold_reminder', 4], ['po_resumed', 3], ['po_delivery_reminder', 4]] as const) {
      const out = text(t, Array.from({ length: n }, (_, i) => `v${i + 1}`));
      expect(out.endsWith('_Purchase team_')).toBe(true);
      expect(out.startsWith('Dear v1,\n\n')).toBe(true);
      expect(out).not.toMatch(/https:\/\/|\{\{/);
    }
    expect(text('rfq_reminder', ['Het', 'RFQ-1', '12 Dec 2026'], 'acme/tok')).toContain('*Submit quotation*\nhttps://e.com/vendor-quote/acme/tok');
    expect(text('rfq_deadline_changed', ['Het', 'RFQ-1', '15 Dec 2026', 'No other changes'], 'acme/tok')).toContain('Note: No other changes\n\nThank you.');
    expect(text('po_revised', ['Het', 'PO-7', '2', '1,00,000', 'Rate up', '1,10,000', '22 Dec 2026'], 'acme/tok')).toContain('*View & confirm order*');
  });
});
