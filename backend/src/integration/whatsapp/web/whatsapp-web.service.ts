import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ENV, Env } from '../../../config/env';
import { DomainError } from '../../../core/domain-error';
import { SendError } from '../../mail/mail-transport';
import { closeLeftoverBrowser, writeOwner } from './leftover-browser';

/**
 * WhatsApp Web linked by QR code (whatsapp-web.js), run inside the backend: the same client as the shared
 * "WhatsApp Message API" bridge (LocalAuth: the login is kept in a folder, so a restart reconnects without a new scan),
 * but started and stopped from the ERP: connect (shows the QR), status, groups, disconnect (logs out).
 *
 * Off unless WHATSAPP_ENABLED=true and WHATSAPP_TRANSPORT=web. The browser (puppeteer) is loaded only when a connection
 * is asked for, so a server that does not use it pays nothing. This is not WhatsApp's official API: no delivery
 * reports, and the link can be lost (the QR is then scanned again).
 */
export type WebState = 'off' | 'idle' | 'starting' | 'qr' | 'ready' | 'failed';

export interface WebStatus {
  state: WebState;
  enabled: boolean;
  /** The text of the QR code to scan (state "qr" only) */
  qr: string | null;
  /** The linked account (state "ready" only) */
  account: { number: string; name: string } | null;
  error: string | null;
}

export interface WebGroup { id: string; name: string }

/** The part of whatsapp-web.js's Client used here (so a test can stand in for it) */
export interface WebClient {
  on(event: string, handler: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  initialize(): Promise<void>;
  destroy(): Promise<void>;
  logout(): Promise<void>;
  getChats(): Promise<{ id: { _serialized: string }; name: string; isGroup: boolean }[]>;
  getNumberId(number: string): Promise<{ _serialized: string } | null>;
  sendMessage(chatId: string, content: unknown, options?: Record<string, unknown>): Promise<{ id: { _serialized: string } }>;
  /** "CONNECTED" while the link works */
  getState?(): Promise<string | null>;
  /** The hidden browser (the real client): its end is noticed at once */
  pupBrowser?: { on(event: string, handler: () => void): unknown } | null;
  info?: { wid?: { user?: string }; pushname?: string };
}

/** The waits of the connection (a test makes them short) */
export interface WebTimings {
  /** Starting, or after the scan, without becoming ready: given up and tried again */
  start: number;
  /** A send (or a number check) that never answers */
  send: number;
  /** How often a connection that says ready is asked whether it still is */
  health: number;
  /** Waits before each new try after a lost connection (the last one repeats) */
  reconnect: number[];
}
export const TIMINGS: WebTimings = { start: 120_000, send: 60_000, health: 30_000, reconnect: [5_000, 15_000, 30_000, 60_000, 120_000, 300_000] };

class Slow extends Error {}
/** The work, or Slow after ms (the work itself can't be stopped; its late answer is ignored) */
const within = <T>(work: Promise<T>, ms: number): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Slow(`no answer in ${Math.round(ms / 1000)} seconds`)), ms);
  work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});
/** An error that means the hidden browser is gone, not that one message was wrong */
const BROWSER_GONE = /session closed|target closed|browser has disconnected|detached frame|execution context was destroyed|connection closed|protocol error/i;
const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const CLIENT_ID = 'client-one';
/** Where LocalAuth keeps the login under its data path */
export const SESSION_FOLDER = `session-${CLIENT_ID}`;
/** Left beside the browser's folder until the phone has scanned: such a folder holds no login and may not open again */
export const UNSCANNED = 'not-scanned';
export const WEB_NOT_CONNECTED = 'WhatsApp is not connected: open WhatsApp at the top of the screen and scan the code';
/** Chrome's arguments, as the shared bridge runs it (needed in a container / on a server) */
const CHROME_ARGS = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-accelerated-2d-canvas', '--no-first-run', '--no-zygote', '--disable-gpu'];

/** Where an installed Chrome is on a server and on a Mac */
const CHROME_PLACES = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];

/**
 * whatsapp-web.js, loaded only when a connection is asked for. It is a CommonJS package: loaded with import() its
 * classes are under `default` (the named exports are not all seen), so both shapes are read.
 */
const loadLibrary = async (): Promise<typeof import('whatsapp-web.js')> => {
  const loaded = (await import('whatsapp-web.js')) as unknown as { default?: typeof import('whatsapp-web.js') };
  return (loaded.default ?? loaded) as typeof import('whatsapp-web.js');
};

@Injectable()
export class WhatsAppWebService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('WhatsAppWeb');
  private client: WebClient | null = null;
  private state: WebState;
  private qr: string | null = null;
  private account: WebStatus['account'] = null;
  private error: string | null = null;
  /** Each new connection (and each Disconnect) has its own number: a slower, older one gives up when it sees a newer */
  private generation = 0;
  private connecting: Promise<void> | null = null;
  private retries = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private startTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private guard: ((reason: unknown) => void) | null = null;
  private readonly watched = new WeakSet<WebClient>();
  protected timings: WebTimings = TIMINGS;

  constructor(@Inject(ENV) protected readonly env: Env) {
    this.state = this.enabled ? 'idle' : 'off';
  }

  /** Turned on for this server (WHATSAPP_ENABLED=true and WHATSAPP_TRANSPORT=web) */
  get enabled(): boolean {
    return this.env.WHATSAPP_ENABLED === 'true' && this.env.WHATSAPP_TRANSPORT === 'web';
  }

  private get sessionDir(): string {
    return resolve(this.env.WHATSAPP_WEB_SESSION_DIR);
  }

  /** A login was kept by an earlier connection (so the server can reconnect without a scan) */
  hasSavedSession(): boolean {
    return existsSync(join(this.sessionDir, SESSION_FOLDER)) && !existsSync(join(this.sessionDir, UNSCANNED));
  }

  /** At start: reconnect on its own when a login is kept; with none, wait for someone to connect (a QR nobody scans costs memory) */
  onModuleInit(): void {
    if (!this.enabled) return;
    this.keepAliveOnLibraryErrors();
    if (!this.hasSavedSession()) return;
    this.connect().catch((e) => this.log.warn(`Could not reconnect: ${words(e)}`));
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.clearTimers();
    if (this.guard) process.removeListener('unhandledRejection', this.guard);
    await this.dispose();
  }

  status(): WebStatus {
    return { state: this.state, enabled: this.enabled, qr: this.state === 'qr' ? this.qr : null, account: this.state === 'ready' ? this.account : null, error: this.error };
  }

  /** Starts the connection: the status then goes starting, qr (scan it), ready. Asking again while it runs changes nothing */
  async connect(): Promise<void> {
    if (!this.enabled) throw new DomainError('WhatsApp Web is not turned on for this server (WHATSAPP_ENABLED=true and WHATSAPP_TRANSPORT=web)', 409);
    // Two at once (a double click, two screens, the start of the server and a click): one browser, both wait for it
    if (this.connecting) return this.connecting;
    if (this.client && ['starting', 'qr', 'ready'].includes(this.state)) return;
    const attempt = this.open().finally(() => { if (this.connecting === attempt) this.connecting = null; });
    this.connecting = attempt;
    return attempt;
  }

  private async open(): Promise<void> {
    const generation = ++this.generation;
    this.stopped = false;
    this.clearTimers();
    this.state = 'starting';
    this.error = null;
    this.qr = null;
    this.account = null;
    let client: WebClient;
    try {
      this.protectSessionDir();
      await this.takeSessionDir();
      if (existsSync(join(this.sessionDir, UNSCANNED))) this.forgetSession();
      // A new login is not one until the phone has scanned it
      if (!existsSync(join(this.sessionDir, SESSION_FOLDER))) this.markScanned(false);
      client = await this.createClient();
    } catch (e) {
      if (generation !== this.generation) return;
      const message = `WhatsApp Web could not start: ${words(e)}`;
      this.fail(message);
      this.scheduleReconnect();
      throw new DomainError(message, 409);
    }
    // Disconnect was pressed meanwhile: this one never starts
    if (generation !== this.generation) { await this.close(client); return; }
    this.client = client;
    const current = () => this.client === client;
    this.armStartTimer(client);
    client.on('qr', (qr: string) => { if (!current()) return; this.clearStartTimer(); this.watchBrowser(client); this.markScanned(false); this.state = 'qr'; this.qr = qr; });
    client.on('authenticated', () => { if (!current()) return; this.markScanned(true); this.state = 'starting'; this.qr = null; this.armStartTimer(client); });
    client.on('ready', () => {
      if (!current()) return;
      this.clearStartTimer();
      this.markScanned(true);
      this.state = 'ready';
      this.qr = null;
      this.error = null;
      this.retries = 0;
      this.account = { number: client.info?.wid?.user ?? '', name: client.info?.pushname ?? '' };
      this.watchBrowser(client);
      this.watch(client);
      this.log.log(`Connected as ${this.account.number}`);
    });
    client.on('auth_failure', (message: string) => {
      if (!current()) return;
      this.clearTimers();
      this.fail(`WhatsApp refused the saved login (${message}): scan the code again`);
      this.forgetSession();
      void this.dispose();
    });
    client.on('disconnected', (reason: string) => {
      if (!current()) return;
      // Logged out from the phone: the kept login is dead, only a new scan brings it back
      if (String(reason).toUpperCase() === 'LOGOUT') {
        this.clearTimers();
        this.state = 'idle';
        this.account = null;
        this.qr = null;
        this.error = 'WhatsApp was logged out from the phone: connect and scan the code again';
        this.forgetSession();
        void this.dispose();
        return;
      }
      void this.lost(client, `WhatsApp disconnected (${reason})`);
    });
    client.initialize().then(
      // Closed while it was still starting: its browser must not stay behind
      () => { if (!current()) void this.close(client); },
      (e) => { if (current()) void this.lost(client, `WhatsApp Web could not start: ${words(e)}`); },
    );
  }

  /** Logs out of WhatsApp (the phone's linked device goes) and forgets the login: the next connection asks for a scan */
  async disconnect(): Promise<void> {
    this.generation += 1;
    this.connecting = null;
    this.retries = 0;
    this.clearTimers();
    const client = this.client;
    if (client && this.state === 'ready') {
      try { await within(client.logout(), 15_000); } catch (e) { this.log.warn(`Logout: ${words(e)}`); }
    }
    await this.dispose();
    this.forgetSession();
    this.state = this.enabled ? 'idle' : 'off';
    this.qr = null;
    this.account = null;
    this.error = null;
  }

  /** The connection is gone without anyone asking: closed, and tried again by itself with the kept login */
  private async lost(client: WebClient, why: string): Promise<void> {
    if (this.client !== client) return;
    this.clearTimers();
    this.fail(why);
    await this.dispose();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.enabled || this.reconnectTimer || !this.hasSavedSession()) return;
    const waits = this.timings.reconnect;
    const wait = waits[Math.min(this.retries, waits.length - 1)];
    this.retries += 1;
    this.error = `${this.error ?? 'WhatsApp is not connected'}. Trying again by itself.`;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((e) => this.log.warn(`Could not reconnect: ${words(e)}`));
    }, wait);
    this.reconnectTimer.unref();
  }

  private armStartTimer(client: WebClient): void {
    this.clearStartTimer();
    this.startTimer = setTimeout(() => void this.lost(client, 'WhatsApp did not finish starting'), this.timings.start);
    this.startTimer.unref();
  }

  /** The browser closing by itself loses the connection, also while its code is still waiting to be scanned */
  private watchBrowser(client: WebClient): void {
    if (this.watched.has(client) || !client.pupBrowser) return;
    this.watched.add(client);
    client.pupBrowser.on('disconnected', () => void this.lost(client, 'The WhatsApp browser closed'));
  }

  /** Ready is not taken on trust: an unanswered or "not connected" check twice running loses it */
  private watch(client: WebClient): void {
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (!client.getState) return;
    let bad = 0;
    this.healthTimer = setInterval(() => {
      if (this.client !== client || !client.getState) return;
      within(client.getState(), Math.min(this.timings.health, 15_000)).then(
        (state) => { bad = state === 'CONNECTED' ? 0 : bad + 1; },
        () => { bad += 1; },
      ).finally(() => { if (bad >= 2) void this.lost(client, 'WhatsApp stopped answering'); });
    }, this.timings.health);
    this.healthTimer.unref();
  }

  private clearStartTimer(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  private clearTimers(): void {
    this.clearStartTimer();
    if (this.healthTimer) clearInterval(this.healthTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.healthTimer = null;
    this.reconnectTimer = null;
  }

  /**
   * The library works in event handlers of its own: an error there (while a browser closes) is no one's to catch and
   * would end the whole backend. Only its errors are kept from doing that; any other ends the process as before
   */
  private keepAliveOnLibraryErrors(): void {
    if (this.guard) return;
    this.guard = (reason: unknown) => {
      const trace = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason);
      if (/node_modules[\\/](whatsapp-web\.js|puppeteer|puppeteer-core)[\\/]/.test(trace)) {
        this.log.warn(`WhatsApp library error (ignored): ${words(reason)}`);
        return;
      }
      setImmediate(() => { throw reason; });
    };
    process.on('unhandledRejection', this.guard);
  }

  /** The groups of the linked account, by name */
  async groups(): Promise<WebGroup[]> {
    const client = this.ready();
    const chats = await client.getChats();
    return chats.filter((c) => c.isGroup).map((c) => ({ id: c.id._serialized, name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Sends a text (a PDF with it as its caption) to a group, or to a number. A number that is not on WhatsApp, or a
   * group id that is not one, is refused for good; "not connected" is worth trying again later.
   */
  async sendText(target: { number?: string; groupId?: string }, text: string, document?: { content: Buffer; fileName: string; mimeType: string }): Promise<string | null> {
    if (this.state !== 'ready' || !this.client) throw new SendError(WEB_NOT_CONNECTED, true);
    const client = this.client;
    let chatId: string;
    if (target.groupId) {
      if (!/@g\.us$/.test(target.groupId)) throw new SendError(`"${target.groupId}" is not a WhatsApp group id`, false);
      chatId = target.groupId;
    } else {
      const digits = String(target.number ?? '').replace(/\D/g, '');
      if (!digits) throw new SendError('No WhatsApp number to send to', false);
      let found: { _serialized: string } | null;
      try {
        found = await within(client.getNumberId(digits), this.timings.send);
      } catch (e) {
        if (BROWSER_GONE.test(words(e))) void this.lost(client, 'The WhatsApp browser stopped');
        throw new SendError(`Could not check the number on WhatsApp: ${words(e)}`, true);
      }
      if (!found) throw new SendError(`${digits} is not on WhatsApp`, false);
      chatId = found._serialized;
    }
    let sent: { id: { _serialized: string } } | null | undefined;
    try {
      const content = document ? await this.createMedia(document) : text;
      sent = await within(client.sendMessage(chatId, content, document ? { caption: text } : undefined), this.timings.send);
    } catch (e) {
      // It may have gone: never sent again by itself
      if (e instanceof Slow) throw new SendError(`WhatsApp did not confirm the message (${e.message}): check the chat before sending it again`, false);
      if (BROWSER_GONE.test(words(e))) void this.lost(client, 'The WhatsApp browser stopped');
      throw new SendError(`WhatsApp Web could not send: ${words(e)}`, true);
    }
    // The library answers nothing, without an error, when it can't find the chat
    if (!sent) {
      throw new SendError(target.groupId ? 'WhatsApp did not find this group: choose it again on the supplier (the connected number must be in it)' : 'WhatsApp did not accept the message for this number', false);
    }
    return sent.id?._serialized ?? null;
  }

  private ready(): WebClient {
    if (this.state !== 'ready' || !this.client) throw new DomainError(WEB_NOT_CONNECTED, 409);
    return this.client;
  }

  private fail(message: string): void {
    this.state = 'failed';
    this.error = message;
    this.qr = null;
    this.account = null;
    this.log.warn(message);
  }

  /** Closes the browser (the login stays) */
  private async dispose(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) await this.close(client);
  }

  private async close(client: WebClient): Promise<void> {
    try { await within(client.destroy(), 10_000); } catch (e) { this.log.warn(`Closing the browser: ${words(e)}`); }
  }

  /** The kept login is the whole WhatsApp account: its folder is for the backend's own user only (not other users of the machine) */
  private protectSessionDir(): void {
    try {
      mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
      chmodSync(this.sessionDir, 0o700);
    } catch (e) {
      this.log.warn(`Could not restrict the login folder: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Closes a browser a killed backend left on the login folder, then keeps this backend as its owner */
  private async takeSessionDir(): Promise<void> {
    const found = await closeLeftoverBrowser(this.sessionDir, join(this.sessionDir, SESSION_FOLDER));
    if (found === 'closed') this.log.warn('Closed a browser left over from an earlier run of the backend');
    if (found === 'in_use') throw new Error('another running backend is using WhatsApp: stop it first (only one backend can hold the connection)');
    writeOwner(this.sessionDir);
  }

  private markScanned(scanned: boolean): void {
    const mark = join(this.sessionDir, UNSCANNED);
    try {
      if (scanned) rmSync(mark, { force: true });
      else writeFileSync(mark, '');
    } catch (e) { this.log.warn(`Noting the scan: ${words(e)}`); }
  }

  private forgetSession(): void {
    try {
      rmSync(join(this.sessionDir, SESSION_FOLDER), { recursive: true, force: true });
      rmSync(join(this.sessionDir, UNSCANNED), { force: true });
    } catch (e) { this.log.warn(`Removing the kept login: ${e instanceof Error ? e.message : e}`); }
  }

  /** The server's own Chrome or Chromium: none is downloaded with the packages (.puppeteerrc.cjs) */
  private chrome(): string {
    const found = this.env.WHATSAPP_WEB_CHROME_PATH ?? CHROME_PLACES.find((p) => existsSync(p));
    if (!found) throw new Error('no Google Chrome or Chromium on this server: install it, or name it in WHATSAPP_WEB_CHROME_PATH');
    return found;
  }

  /** The real client (puppeteer is loaded here, only now); a test overrides this */
  protected async createClient(): Promise<WebClient> {
    const wweb = await loadLibrary();
    const client = new wweb.Client({
      authStrategy: new wweb.LocalAuth({ clientId: CLIENT_ID, dataPath: this.sessionDir }),
      puppeteer: { headless: true, args: CHROME_ARGS, executablePath: this.chrome() },
    });
    // The library's listeners for incoming messages, calls and reactions: we only send, and attaching them can hang for
    // good on a kept login, so "ready" never came after a restart (seen 2026-12-26). A logout from the phone is still
    // told by the library, a lost connection by our own check (watch)
    (client as unknown as { attachEventListeners: () => Promise<void> }).attachEventListeners = async () => undefined;
    return client as unknown as WebClient;
  }

  protected async createMedia(document: { content: Buffer; fileName: string; mimeType: string }): Promise<unknown> {
    const wweb = await loadLibrary();
    return new wweb.MessageMedia(document.mimeType, document.content.toString('base64'), document.fileName);
  }
}
