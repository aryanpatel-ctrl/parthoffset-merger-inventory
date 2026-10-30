import { createTransport, Transporter } from 'nodemailer';
import { Env } from '../../config/env';

/**
 * How an email leaves the server, behind one interface: SMTP (the settings in the environment), "disabled" (nothing
 * leaves; the message is recorded as not sent) or the in-memory test double (tests only: what would have gone out).
 */
export interface OutgoingMail {
  from: { name: string; address: string };
  to: string;
  cc: string[];
  replyTo?: string | null;
  subject: string;
  html: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType: string; cid?: string }[];
}

/**
 * A send that failed. temporary: worth another try (the server could not be reached, said "try later" with a 4xx);
 * otherwise it will not work by trying again (a wrong address, the login refused, a 5xx answer)
 */
export class SendError extends Error {
  constructor(message: string, readonly temporary: boolean) {
    super(message);
  }
}

export interface MailTransport {
  readonly kind: 'disabled' | 'smtp' | 'memory';
  /** The address mail is sent from (null: email is off) */
  readonly fromAddress: string | null;
  send(mail: OutgoingMail): Promise<{ messageId: string | null }>;
}

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

/** Network trouble or "try later" (the current app's sendQueue.js list), or an SMTP 4xx */
const TEMPORARY = /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ESOCKET|ECONNECTION|EDNS|EAI_AGAIN|ENOTFOUND|socket hang up|Greeting never received|try again later|temporar|rate limit|throttl|\b(421|450|451|452)\b/i;
export const isTemporary = (error: unknown): boolean => {
  const e = error as { responseCode?: number; code?: string; message?: string };
  if (typeof e?.responseCode === 'number') return e.responseCode >= 400 && e.responseCode < 500;
  return TEMPORARY.test(`${e?.code || ''} ${e?.message || String(error)}`);
};

export class DisabledMailTransport implements MailTransport {
  readonly kind = 'disabled' as const;
  readonly fromAddress = null;
  async send(): Promise<{ messageId: string | null }> {
    throw new SendError('Email is turned off on this server (MAIL_TRANSPORT=disabled)', false);
  }
}

export class SmtpMailTransport implements MailTransport {
  readonly kind = 'smtp' as const;
  readonly fromAddress: string;
  private readonly transporter: Transporter;

  constructor(env: Pick<Env, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURE' | 'SMTP_USER' | 'SMTP_PASSWORD' | 'MAIL_FROM_EMAIL'>) {
    this.fromAddress = env.MAIL_FROM_EMAIL as string;
    this.transporter = createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE === 'true',
      ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {}),
      pool: true,
      maxConnections: 3,
      // Fail fast instead of holding an event when the mail server is unreachable
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }

  async send(mail: OutgoingMail): Promise<{ messageId: string | null }> {
    try {
      const info = await this.transporter.sendMail({
        from: { name: mail.from.name, address: mail.from.address },
        to: mail.to,
        cc: mail.cc.length ? mail.cc : undefined,
        replyTo: mail.replyTo || undefined,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        attachments: mail.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, ...(a.cid ? { cid: a.cid } : {}) })),
      });
      return { messageId: info.messageId ?? null };
    } catch (error) {
      throw new SendError(error instanceof Error ? error.message : String(error), isTemporary(error));
    }
  }
}

/**
 * The tests' mail server: keeps what was sent, and fails on purpose when told to (the next n sends, or every send to
 * one address), temporarily or for good. Nothing leaves the process.
 */
export class InMemoryMailTransport implements MailTransport {
  readonly kind = 'memory' as const;
  readonly fromAddress = 'patelaryan2707+erp@gmail.com';
  readonly sent: OutgoingMail[] = [];
  private failures: { times: number; temporary: boolean; message: string; to?: string }[] = [];
  private seq = 0;

  async send(mail: OutgoingMail): Promise<{ messageId: string | null }> {
    const i = this.failures.findIndex((f) => f.times > 0 && (!f.to || f.to === mail.to));
    if (i >= 0) {
      const f = this.failures[i];
      f.times -= 1;
      throw new SendError(f.message, f.temporary);
    }
    this.sent.push(mail);
    this.seq += 1;
    return { messageId: `memory-${this.seq}` };
  }

  /** The next `times` sends (to `to` only, when given) fail */
  failNext(times: number, { temporary = true, message, to }: { temporary?: boolean; message?: string; to?: string } = {}): void {
    this.failures.push({ times, temporary, message: message ?? (temporary ? 'Connection timeout' : '550 No such user'), to });
  }

  to(address: string): OutgoingMail[] {
    return this.sent.filter((m) => m.to === address);
  }

  clear(): void {
    this.sent.length = 0;
    this.failures = [];
  }
}

export const mailTransportFor = (env: Env): MailTransport => {
  if (env.MAIL_TRANSPORT === 'smtp') return new SmtpMailTransport(env);
  if (env.MAIL_TRANSPORT === 'memory') return new InMemoryMailTransport();
  return new DisabledMailTransport();
};
