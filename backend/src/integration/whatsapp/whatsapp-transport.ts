import { Env } from '../../config/env';
import { SendError } from '../mail/mail-transport';
import { TemplateMessage } from './whatsapp-templates';

/**
 * How a WhatsApp message leaves the server, behind one interface: Meta's Cloud API (an approved template, a PDF
 * uploaded first as its header when it has one), "disabled" (nothing leaves) or the in-memory test double. The Meta
 * adapter takes its `fetch` from outside, so the tests check what it would send without any network.
 */
export interface OutgoingWhatsApp extends TemplateMessage {
  /** Digits with the country code (919825012345) */
  to: string;
  language: string;
  /** web only: a WhatsApp group id (digits, then "g.us" after an at sign) that takes the message instead of the number */
  groupId?: string;
  document?: { content: Buffer; fileName: string; mimeType: string };
}

export interface WhatsAppTransport {
  readonly kind: 'disabled' | 'meta' | 'web' | 'memory';
  /** Why nothing can be sent (disabled only): recorded on every message not sent */
  readonly offReason?: string;
  /** web only: why nothing can be sent right now although it is set up (not connected), or null when it can */
  unavailable?(): string | null;
  send(message: OutgoingWhatsApp): Promise<{ messageId: string | null }>;
}

/** The switch is off (WHATSAPP_ENABLED is not "true"): the current app's wording */
export const WHATSAPP_OFF = 'WhatsApp is turned off on this server for now (WHATSAPP_ENABLED=false). Send by email instead.';
/** On, but no transport set up */
export const WHATSAPP_NOT_SET_UP = 'WhatsApp is not set up on this server (WHATSAPP_TRANSPORT=disabled)';

export const WHATSAPP_TRANSPORT = Symbol('WHATSAPP_TRANSPORT');

/**
 * A number in the form WhatsApp expects: country code + number, digits only (919825012345). A 10-digit Indian mobile
 * gets 91, a leading 0 or 00 is dropped; '' when it can't be a number (the current app's normalizePhone)
 */
export const normalizePhone = (value: unknown, defaultCountry = '91'): string => {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `${defaultCountry}${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : '';
};

/** A template value may not hold new lines, tabs or more than 4 spaces in a row (Meta's rule); never empty */
export const templateParam = (value: unknown, max = 900): string => {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
  return (text || '-').slice(0, max);
};

/** Nothing leaves: no network call at all (the switch is off, or no transport is set up) */
export class DisabledWhatsApp implements WhatsAppTransport {
  readonly kind = 'disabled' as const;
  constructor(readonly offReason: string = WHATSAPP_NOT_SET_UP) {}
  async send(): Promise<{ messageId: string | null }> {
    throw new SendError(this.offReason, false);
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string | FormData; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Meta's WhatsApp Business Cloud API (Graph API) */
export class MetaCloudWhatsApp implements WhatsAppTransport {
  readonly kind = 'meta' as const;

  constructor(
    private readonly settings: { phoneNumberId: string; token: string; version: string; base: string; names?: Readonly<Record<string, string>> },
    private readonly fetchImpl: Fetch = fetch as unknown as Fetch,
    private readonly timeoutMs = 20000,
  ) {}

  private async call(path: string, body: string | FormData, json: boolean): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.settings.base.replace(/\/+$/, '')}/${this.settings.version}/${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.settings.token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
        body,
        signal: controller.signal,
      });
      const answer = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string; error_data?: { details?: string } } };
      if (!res.ok || answer.error) {
        const e = answer.error || {};
        const message = `${e.error_data?.details || e.message || `HTTP ${res.status}`}${e.code ? ` (code ${e.code})` : ''}`;
        // Meta's throttling (code 4, 80007, 130429, 131048, 131056) and its own 5xx are passing; the rest is not
        const temporary = res.status >= 500 || res.status === 429 || [4, 80007, 130429, 131048, 131056].includes(Number(e.code));
        throw new SendError(message, temporary);
      }
      return answer as Record<string, unknown>;
    } catch (error) {
      if (error instanceof SendError) throw error;
      const aborted = error instanceof Error && error.name === 'AbortError';
      throw new SendError(aborted ? 'WhatsApp did not answer in time' : `Could not reach WhatsApp: ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      clearTimeout(timer);
    }
  }

  async send(m: OutgoingWhatsApp): Promise<{ messageId: string | null }> {
    // Meta's API cannot send to a group a business did not create through its Groups API: WhatsApp Web does
    if (m.groupId) throw new SendError('This supplier has a WhatsApp group, which needs WhatsApp Web (WHATSAPP_TRANSPORT=web); Meta\'s API sends to numbers only', false);
    const components: Record<string, unknown>[] = [];
    if (m.document) {
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', m.document.mimeType);
      form.append('file', new Blob([new Uint8Array(m.document.content)], { type: m.document.mimeType }), m.document.fileName);
      const uploaded = await this.call(`${this.settings.phoneNumberId}/media`, form, false);
      components.push({ type: 'header', parameters: [{ type: 'document', document: { id: uploaded.id, filename: m.document.fileName } }] });
    }
    if (m.bodyParams.length) components.push({ type: 'body', parameters: m.bodyParams.map((p) => ({ type: 'text', text: templateParam(p) })) });
    if (m.buttonParam) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: m.buttonParam }] });
    const answer = await this.call(`${this.settings.phoneNumberId}/messages`, JSON.stringify({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to, type: 'template',
      // The template's name on this account (WHATSAPP_TEMPLATE_NAMES: another approved version, e.g. one whose button opens another address)
      template: { name: this.settings.names?.[m.template] ?? m.template, language: { code: m.language }, components },
    }), true);
    const messages = answer.messages as { id?: string }[] | undefined;
    return { messageId: messages?.[0]?.id ?? null };
  }
}

/** The tests' WhatsApp: keeps what was sent; fails on purpose when told to */
export class InMemoryWhatsApp implements WhatsAppTransport {
  readonly kind = 'memory' as const;
  readonly sent: OutgoingWhatsApp[] = [];
  private failures: { times: number; temporary: boolean; message: string }[] = [];

  async send(m: OutgoingWhatsApp): Promise<{ messageId: string | null }> {
    const f = this.failures.find((x) => x.times > 0);
    if (f) {
      f.times -= 1;
      throw new SendError(f.message, f.temporary);
    }
    this.sent.push(m);
    return { messageId: `wamid.memory${this.sent.length}` };
  }

  failNext(times: number, { temporary = true, message }: { temporary?: boolean; message?: string } = {}): void {
    this.failures.push({ times, temporary, message: message ?? (temporary ? 'WhatsApp did not answer in time' : 'Recipient phone number not in allowed list (code 131030)') });
  }

  clear(): void {
    this.sent.length = 0;
    this.failures = [];
  }
}

/** Why a number off the test server's list got nothing */
export const notAllowedReason = (to: string) => `Not sent: ${to} is not on this server's allowed list (WHATSAPP_ALLOWED_RECIPIENTS)`;

/**
 * Test servers only (as MAIL_ALLOWED_RECIPIENTS for email): a message goes out only to a number or a group on the list; any other
 * is refused before Meta, never retried, and recorded as not sent with the reason. An empty list lets everyone through
 */
export class GuardedWhatsApp implements WhatsAppTransport {
  constructor(private readonly inner: WhatsAppTransport, private readonly allowed: readonly string[]) {}
  get kind() { return this.inner.kind; }
  get offReason() { return this.inner.offReason; }
  unavailable() { return this.inner.unavailable?.() ?? null; }
  async send(message: OutgoingWhatsApp): Promise<{ messageId: string | null }> {
    const to = message.groupId ?? normalizePhone(message.to);
    if (!this.allowed.includes(to)) throw new SendError(notAllowedReason(to || String(message.to)), false);
    return this.inner.send(message);
  }
}

/** Off unless WHATSAPP_ENABLED=true; then Meta, the tests' double, or nothing (not set up); a test server's allowed list around it */
export const whatsAppTransportFor = (env: Env): WhatsAppTransport => {
  const guarded = (t: WhatsAppTransport) => ((env.WHATSAPP_ALLOWED_RECIPIENTS ?? []).length ? new GuardedWhatsApp(t, env.WHATSAPP_ALLOWED_RECIPIENTS) : t);
  if (env.WHATSAPP_ENABLED !== 'true') return new DisabledWhatsApp(WHATSAPP_OFF);
  if (env.WHATSAPP_TRANSPORT === 'meta') {
    return guarded(new MetaCloudWhatsApp({ phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID as string, token: env.WHATSAPP_ACCESS_TOKEN as string, version: env.WHATSAPP_API_VERSION, base: env.WHATSAPP_API_BASE, names: env.WHATSAPP_TEMPLATE_NAMES }));
  }
  if (env.WHATSAPP_TRANSPORT === 'memory') return guarded(new InMemoryWhatsApp());
  return new DisabledWhatsApp();
};
