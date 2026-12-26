import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, gt, gte, inArray, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { ENV, Env } from '../../config/env';
import { DomainError } from '../../core/domain-error';
import { MAX_ATTEMPTS, Postpone, StoredEvent } from '../../core/events/event-dispatcher';
import { OutboxService } from '../../core/events/outbox.service';
import { hashOf } from '../../core/links/secrets';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx, DbService } from '../../db/db.service';
import { artworkTokens, companies, outboundMessages, passwordTokens, processStepTokens, purchaseOrders, documents, operatorLinks, rfqSupplierLinks, suppliers } from '../../db/schema';
import { CompanyProfileService } from '../company-profile.service';
import { WHATSAPP_MONTHLY_LIMIT } from '../integration-settings';
import { EmailContent } from '../mail/email-templates';
import { BLOCKED_MESSAGE, Guarded, guardRecipients } from '../mail/mail-guard';
import { MAIL_TRANSPORT, MailTransport, OutgoingMail, SendError } from '../mail/mail-transport';
import { DocumentPdfService } from '../pdf/document-pdf.service';
import { checkShape, TemplateMessage } from '../whatsapp/whatsapp-templates';
import { isWhatsAppGroupId } from '../../common/whatsapp-group';
import { normalizePhone, WHATSAPP_TRANSPORT, WhatsAppTransport } from '../whatsapp/whatsapp-transport';

/** The event that sends one message (the integration module's own) */
export const MESSAGE_DELIVER = 'MESSAGE.deliver';

/** What a message attaches: the PO's PDF (made when it is sent, from the PO's frozen data) or the company logo */
export type AttachmentSpec = { kind: 'po_pdf'; poId: string } | { kind: 'logo'; fileId: string };
/**
 * A private link the message carries: it is not sent once the link was stopped (the supplier withdrawn …; a password
 * link used, or replaced by a newer one, the user's email changed or the user deactivated)
 */
export type LinkCheck = { kind: 'rfq' | 'artwork' | 'process_step' | 'password' | 'operator'; linkPath: string };

interface Common {
  /** null: nobody to send to (the reason in skip) */
  to: string | null;
  recipientKind: string;
  partyId?: string | null;
  purpose: string;
  /** Not sent, on purpose (no address, no consent …): recorded as skipped with this reason */
  skip?: string | null;
  link?: LinkCheck;
}
export interface PlannedEmail extends Common { channel: 'email'; content: EmailContent; cc?: string[]; replyTo?: string | null; attachments?: AttachmentSpec[] }
export interface PlannedWhatsApp extends Common { channel: 'whatsapp'; message: TemplateMessage; document?: AttachmentSpec }
export type Planned = PlannedEmail | PlannedWhatsApp;

export const PO_ORDER = 'po_order';
export const RFQ_INVITATION = 'rfq_invitation';
export const PURCHASE_RETURN = 'purchase_return';
export const RETURN_REPLACEMENT_REMINDER = 'return_replacement_reminder';
export const RFQ_DEADLINE_PURPOSE = 'rfq_deadline_changed';
export const RFQ_REOPENED_PURPOSE = 'rfq_reopened';
export const WHATSAPP_REPLY_ALERT = 'whatsapp_reply_alert';
/** A factory operator's personal phone link (owner 2026-12-26) */
export const OPERATOR_LINK_PURPOSE = 'operator_link';
/** Every kind of message the mailer and WhatsApp send (a message of another purpose is refused: a programming error) */
export const MESSAGE_PURPOSES = [
  RFQ_INVITATION, 'rfq_reminder', RFQ_DEADLINE_PURPOSE, RFQ_REOPENED_PURPOSE, 'rfq_withdrawn', 'rfq_response_alert', WHATSAPP_REPLY_ALERT, 'quote_extension_ask',
  PO_ORDER, 'po_hold_notice', 'po_resume_notice', 'po_hold_reminder', 'po_cancel_notice', 'po_delivery_reminder',
  PURCHASE_RETURN, 'purchase_return_update', RETURN_REPLACEMENT_REMINDER, 'debit_note', 'welcome', 'password_reset',
  'artwork_link', 'artwork_reminder', 'artwork_sent_alert', 'artwork_decision_alert', 'artwork_decision_copy',
  'process_step_link', 'process_step_response_alert', 'process_step_review', OPERATOR_LINK_PURPOSE,
] as const;
/**
 * Follow-ups that go only where the first message reached the party (the current app: "the way the PO was sent",
 * "follow-ups go where the supplier was reached before"): purpose → the message it follows
 */
export const FOLLOWS: Record<string, string> = {
  po_hold_notice: PO_ORDER, po_resume_notice: PO_ORDER, po_hold_reminder: PO_ORDER, po_cancel_notice: PO_ORDER, po_delivery_reminder: PO_ORDER,
  rfq_withdrawn: RFQ_INVITATION, [RFQ_DEADLINE_PURPOSE]: RFQ_INVITATION,
  purchase_return_update: PURCHASE_RETURN,
};

type Row = typeof outboundMessages.$inferSelect;
export interface LogQuery { docId?: string; status?: string; channel?: string; eventType?: string }
interface DeliverPayload {
  messageId: string;
  email?: { content: EmailContent; cc: string[]; replyTo: string | null; attachments: AttachmentSpec[] };
  whatsapp?: { message: TemplateMessage; document: AttachmentSpec | null };
  link?: LinkCheck;
}

/** What a WhatsApp message's log says while it waits for the connection */
export const WAITING_FOR_WHATSAPP = 'Waiting for WhatsApp to connect';
/** How long such a message waits before it is given up, and how often it is looked at */
export const WHATSAPP_WAIT_MS = 24 * 3600 * 1000;
export const WHATSAPP_RETRY_MS = 60 * 1000;
/** A WhatsApp Web message that failed for good (the email goes instead) */
export const WHATSAPP_SEND_FAILED = 'WHATSAPP.send_failed';

/** A notice (hold, cancel …) that failed on WhatsApp: the same notice by email */
export const NOTICE_WHATSAPP_FAILED = 'NOTICE.whatsapp_failed';
export const NO_LONGER_AGREES = 'The supplier no longer agrees to WhatsApp messages';

/** Where a supplier's WhatsApp messages go as the master has it now: its group, else its number; null: it does not agree */
export const whatsappAddressOf = (s: { whatsappConsent: unknown; whatsappGroupId: string | null; whatsappNumber: string | null }): { to: string | null } | null => {
  if (!(s.whatsappConsent as { given?: boolean } | null)?.given) return null;
  return { to: s.whatsappGroupId || s.whatsappNumber };
};

/** Waiting for something to happen first (the PO's own message): tried again later */
class NotYet extends SendError {
  constructor(message: string) { super(message, true); }
}

/** Nobody on the email is on this server's allowed list: recorded as not sent, never tried again */
class Blocked extends SendError {
  constructor() { super(BLOCKED_MESSAGE, false); }
}

/**
 * The messages business events ask for (SAP: output management). queue() records one row per recipient and
 * channel with the event and publishes its own outbox event; deliver() sends that one message. So a recipient never
 * waits for another, a failure is retried by the outbox (MAX_ATTEMPTS, growing waits) only when it is temporary,
 * and a message is never sent twice after it went out: its row says "sent" (written at once in its own transaction,
 * before the event's), and one row per event, channel, recipient and purpose.
 */
@Injectable()
export class OutboundService {
  private readonly logger = new Logger('Outbound');

  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly profiles: CompanyProfileService,
    private readonly pdfs: DocumentPdfService,
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
    @Inject(WHATSAPP_TRANSPORT) private readonly whatsapp: WhatsAppTransport,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** This tenant's WhatsApp messages that went out (or are going) this calendar month, India time as the current app */
  private async whatsappThisMonth(ctx: Ctx): Promise<number> {
    const [row] = await ctx.tx.select({ n: count() }).from(outboundMessages)
      .where(and(eq(outboundMessages.channel, 'whatsapp'), inArray(outboundMessages.status, ['sent', 'queued']),
        gte(outboundMessages.createdAt, sql`(date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`)));
    return row.n;
  }

  /**
   * This server's limit of messages in any 24 hours (WHATSAPP_MAX_PER_DAY), counted from the log, so a restart or a
   * script does not get past it. A send that failed after it was tried counts too: it may have gone
   */
  private async dayLimitReached(ctx: Ctx, withQueued: boolean): Promise<string | null> {
    const limit = this.env.WHATSAPP_MAX_PER_DAY;
    if (limit === undefined) return null;
    const since = sql`now() - interval '24 hours'`;
    const [row] = await ctx.tx.select({ n: count() }).from(outboundMessages).where(and(eq(outboundMessages.channel, 'whatsapp'), or(
      and(eq(outboundMessages.status, 'sent'), gte(outboundMessages.sentAt, since)),
      and(inArray(outboundMessages.status, ['failed', 'queued']), gt(outboundMessages.attempts, 0), gte(outboundMessages.updatedAt, since)),
      withQueued ? and(eq(outboundMessages.status, 'queued'), eq(outboundMessages.attempts, 0)) : undefined,
    )));
    return row.n >= limit ? `This server's WhatsApp limit (${limit} messages in 24 hours) is reached` : null;
  }

  /** Why no email can be sent on this server, or null */
  emailOff(): string | null {
    return this.mail.kind === 'disabled' ? 'Email is turned off on this server (MAIL_TRANSPORT=disabled)' : null;
  }

  /** Why no WhatsApp message can be sent now (the switch, no transport, this month's limit, not connected), or null */
  async whatsappOff(ctx: Ctx): Promise<string | null> {
    return (await this.whatsappBlocked(ctx)) ?? this.whatsappWaiting();
  }

  /** WhatsApp Web set up but not connected just now: its messages wait (they are not dropped), or null */
  whatsappWaiting(): string | null {
    return this.whatsapp.unavailable?.() ?? null;
  }

  /** Why a WhatsApp message is not sent at all (the switch, no transport, this month's limit), or null */
  private async whatsappBlocked(ctx: Ctx): Promise<string | null> {
    if (this.whatsapp.kind === 'disabled') return this.whatsapp.offReason ?? 'WhatsApp is turned off on this server';
    const today = await this.dayLimitReached(ctx, true);
    if (today) return today;
    const { value: limit } = await this.settings.get<number>(ctx, WHATSAPP_MONTHLY_LIMIT);
    if (limit > 0 && (await this.whatsappThisMonth(ctx)) >= limit) return `This month's WhatsApp limit (${limit} messages) is reached`;
    return null;
  }

  /** Why a message on this channel is not sent at all now, or null */
  private async channelOff(ctx: Ctx, p: Planned): Promise<string | null> {
    return p.channel === 'email' ? this.emailOff() : this.whatsappBlocked(ctx);
  }

  /** Why this message can't reach anyone right now (not sent at all, or WhatsApp waiting to connect): then the email too */
  async cannotSendNow(ctx: Ctx, p: Planned): Promise<string | null> {
    return (await this.skipReason(ctx, p)) ?? (p.channel === 'whatsapp' ? this.whatsappWaiting() : null);
  }

  /**
   * Records the messages of a business event (in its transaction) and publishes one send event for each that is to go.
   * Run again for the same event (after a rollback), nothing is recorded twice.
   */
  private recipientOf(p: Planned): string {
    // A WhatsApp group's id stays as it is (it is not a phone number)
    return p.to ? (p.channel === 'email' ? p.to.trim().toLowerCase() : isWhatsAppGroupId(p.to) ? p.to.trim() : normalizePhone(p.to)) : '';
  }

  /** Why this message would not be sent now (recorded as skipped), or null */
  async skipReason(ctx: Ctx, p: Planned): Promise<string | null> {
    const to = this.recipientOf(p);
    return p.skip || (!to ? (p.channel === 'email' ? 'No email address' : 'No valid WhatsApp number') : null) || (await this.channelOff(ctx, p));
  }

  /** This server's allowed list on an email's to and cc (MAIL_ALLOWED_RECIPIENTS; empty: everyone) */
  guard(to: string, cc: string[]): Guarded {
    return guardRecipients({ to, cc }, this.env.MAIL_ALLOWED_RECIPIENTS);
  }

  async queue(ctx: Ctx, event: StoredEvent, companyId: string | null, planned: Planned[]): Promise<void> {
    for (const p of planned) {
      if (!(MESSAGE_PURPOSES as readonly string[]).includes(p.purpose)) throw new Error(`Unknown message purpose ${p.purpose}: add it to MESSAGE_PURPOSES`);
      const to = this.recipientOf(p);
      if (p.channel === 'whatsapp') checkShape(p.message, !!p.document);
      const cc = p.channel === 'email' ? [...new Set((p.cc ?? []).map((c) => c.trim().toLowerCase()).filter((c) => c && c !== to))] : [];
      const guarded = p.channel === 'email' && to ? this.guard(to, cc) : null;
      const skip = (await this.skipReason(ctx, p)) || (guarded?.nobody ? BLOCKED_MESSAGE : null);
      const [row] = await ctx.tx.insert(outboundMessages).values({
        tenantId: ctx.tenantId, companyId, channel: p.channel, eventId: event.id, eventType: event.type, docType: event.docType, docId: event.docId,
        purpose: p.purpose, recipient: to || '-', recipientKind: p.recipientKind, partyId: p.partyId ?? null, cc, blockedRecipients: guarded?.blocked ?? [],
        subject: p.channel === 'email' ? p.content.subject : p.message.template,
        attachments: p.channel === 'email' ? (p.attachments ?? []).filter((a) => a.kind === 'po_pdf').map(() => 'PDF') : p.document ? ['PDF'] : [],
        status: skip ? 'skipped' : 'queued', lastError: skip, createdBy: ctx.userId,
      }).onConflictDoNothing().returning({ id: outboundMessages.id });
      if (!row || skip) continue;
      const payload: DeliverPayload = p.channel === 'email'
        ? { messageId: row.id, email: { content: p.content, cc, replyTo: p.replyTo ?? null, attachments: p.attachments ?? [] }, link: p.link }
        : { messageId: row.id, whatsapp: { message: p.message, document: p.document ?? null }, link: p.link };
      await this.outbox.publish(ctx, { type: MESSAGE_DELIVER, docType: event.docType ?? undefined, docId: event.docId ?? undefined, payload: payload as unknown as Record<string, unknown> });
    }
  }

  /** The row's new state, in its own transaction at once (a send that went out is never forgotten by a rollback) */
  private async record(tenantId: string, id: string, set: Partial<typeof outboundMessages.$inferInsert>) {
    await this.db.forTenant(tenantId, (tx) => tx.update(outboundMessages).set({ ...set, updatedAt: new Date() }).where(and(eq(outboundMessages.id, id), eq(outboundMessages.status, 'queued'))));
  }

  /** Sends one queued message (the handler of MESSAGE.deliver) */
  async deliver(ctx: Ctx, event: StoredEvent): Promise<void> {
    const payload = event.payload as unknown as DeliverPayload;
    const [row] = await ctx.tx.select().from(outboundMessages).where(eq(outboundMessages.id, payload.messageId)).limit(1);
    // Gone out already, or stopped: nothing to do (never twice)
    if (!row || row.status !== 'queued') return;
    const attempts = row.attempts + 1;
    // WhatsApp Web not connected: the message waits (looked at again every minute, for a day), no attempt is used up
    const waiting = payload.whatsapp ? this.whatsappWaiting() : null;
    if (waiting) {
      await this.wait(ctx, row);
      return;
    }
    // Checked once more just before it goes (many may have waited together)
    const limit = payload.whatsapp ? await this.dayLimitReached(ctx, false) : null;
    if (limit) {
      await this.record(ctx.tenantId, row.id, { status: 'failed', lastError: limit });
      await this.afterFailure(ctx, row);
      return;
    }
    try {
      const stop = await this.stopReason(ctx, row, payload);
      if (stop) {
        await this.record(ctx.tenantId, row.id, { status: 'skipped', lastError: stop, attempts: row.attempts });
        return;
      }
      if (payload.whatsapp) row.recipient = await this.addressNow(ctx, row);
      const messageId = payload.email ? await this.sendEmail(ctx, row, payload.email) : await this.sendWhatsApp(ctx, row, payload.whatsapp as NonNullable<DeliverPayload['whatsapp']>);
      await this.record(ctx.tenantId, row.id, { status: 'sent', providerMessageId: messageId, sentAt: new Date(), attempts, lastError: null });
    } catch (error) {
      if (error instanceof Blocked) {
        await this.record(ctx.tenantId, row.id, { status: 'skipped', lastError: BLOCKED_MESSAGE, attempts: row.attempts });
        return;
      }
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      const temporary = error instanceof SendError ? error.temporary : !(error instanceof DomainError);
      const last = event.attempts + 1 >= MAX_ATTEMPTS;
      if (temporary && !last) {
        await this.record(ctx.tenantId, row.id, { attempts, lastError: message });
        // The outbox tries again later (5 s, 10 s, 20 s …)
        throw error;
      }
      this.logger.warn(`${row.channel} ${row.purpose} to ${row.recipient} failed: ${message}`);
      await this.record(ctx.tenantId, row.id, { status: 'failed', attempts, lastError: message });
      await this.afterFailure(ctx, row);
    }
  }

  /** A supplier's group or number as it is at the moment of sending (it may have changed while the message waited) */
  private async addressNow(ctx: Ctx, row: Row): Promise<string> {
    if (row.recipientKind !== 'supplier' || !row.partyId) return row.recipient;
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, row.partyId));
    const now = s && whatsappAddressOf(s)?.to;
    const to = now ? (isWhatsAppGroupId(now) ? now.trim() : normalizePhone(now)) : '';
    if (!to || to === row.recipient) return row.recipient;
    // Two messages of one event can't share an address (outbound_messages_once): the log keeps the old one then
    await this.record(ctx.tenantId, row.id, { recipient: to }).catch(() => undefined);
    return to;
  }

  /** Waits on its own event (one record however long): given up after a day */
  private async wait(ctx: Ctx, row: Row) {
    if (Date.now() - row.createdAt.getTime() >= WHATSAPP_WAIT_MS) {
      await this.record(ctx.tenantId, row.id, { status: 'failed', lastError: 'WhatsApp stayed disconnected for a day: not sent' });
      await this.afterFailure(ctx, row);
      return;
    }
    if (row.lastError !== WAITING_FOR_WHATSAPP) await this.record(ctx.tenantId, row.id, { lastError: WAITING_FOR_WHATSAPP });
    throw new Postpone(WAITING_FOR_WHATSAPP, WHATSAPP_RETRY_MS);
  }

  /** WhatsApp Web has no delivery reports: its own failure asks for the email instead, as Meta's report does */
  private async afterFailure(ctx: Ctx, row: Row) {
    if (row.channel !== 'whatsapp' || this.whatsapp.kind !== 'web') return;
    await this.outbox.publish(ctx, { type: WHATSAPP_SEND_FAILED, docType: row.docType ?? undefined, docId: row.docId ?? undefined, payload: { messageId: row.id } });
  }

  private async fromName(ctx: Ctx, companyId: string | null): Promise<string> {
    if (!companyId) return 'ERP';
    const [c] = await ctx.tx.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId));
    return c?.name || 'ERP';
  }

  private async sendEmail(ctx: Ctx, row: Row, email: NonNullable<DeliverPayload['email']>): Promise<string | null> {
    const attachments: OutgoingMail['attachments'] = [];
    for (const a of email.attachments) {
      if (a.kind === 'po_pdf') {
        const pdf = await this.pdfs.po(ctx, a.poId);
        attachments.push({ filename: pdf.fileName, content: pdf.content, contentType: 'application/pdf' });
      } else {
        const logo = await this.profiles.logo(ctx, a.fileId);
        if (logo) attachments.push({ filename: logo.mimeType === 'image/png' ? 'logo.png' : 'logo.jpg', content: logo.content, contentType: logo.mimeType, cid: 'logo' });
      }
    }
    // The allowed list once more, just before it goes (only allowed addresses ever reach the mail server)
    const g = this.guard(row.recipient, row.cc);
    if (g.nobody) throw new Blocked();
    const sent = await this.mail.send({
      from: { name: await this.fromName(ctx, row.companyId), address: this.mail.fromAddress as string },
      to: g.to[0], cc: g.cc, replyTo: email.replyTo, subject: email.content.subject, html: email.content.html, text: email.content.text, attachments,
    });
    return sent.messageId;
  }

  private async sendWhatsApp(ctx: Ctx, row: Row, wa: NonNullable<DeliverPayload['whatsapp']>): Promise<string | null> {
    let document: { content: Buffer; fileName: string; mimeType: string } | undefined;
    if (wa.document?.kind === 'po_pdf') {
      const pdf = await this.pdfs.po(ctx, wa.document.poId);
      document = { content: pdf.content, fileName: pdf.fileName, mimeType: 'application/pdf' };
    }
    // A group (WhatsApp Web) takes the message by its id
    const sent = await this.whatsapp.send({ to: row.recipient, ...(isWhatsAppGroupId(row.recipient) ? { groupId: row.recipient } : {}), language: this.env.WHATSAPP_TEMPLATE_LANGUAGE, ...wa.message, document });
    return sent.messageId;
  }

  /**
   * Why a queued message must not go out any more, or null; NotYet when it waits for the PO's own message (the
   * current app: a PO cancelled or held while its email waited is not sent; a notice goes only on a channel the PO
   * reached; a stopped link is never sent)
   */
  private async stopReason(ctx: Ctx, row: Row, payload: DeliverPayload): Promise<string | null> {
    // The agreement withdrawn while the message waited: it does not go
    if (row.channel === 'whatsapp' && row.recipientKind === 'supplier' && row.partyId) {
      const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, row.partyId));
      if (s && !whatsappAddressOf(s)) return NO_LONGER_AGREES;
    }
    if (payload.link) {
      const last = payload.link.linkPath.split('/').filter(Boolean).pop() as string;
      // A password link's token is <company>.<secret> (resetLinkPath): the secret is after the last dot
      const token = payload.link.kind === 'password' ? last.slice(last.lastIndexOf('.') + 1) : last;
      if (payload.link.kind === 'password') {
        const [l] = await ctx.tx.select({ usedAt: passwordTokens.usedAt, withdrawnAt: passwordTokens.withdrawnAt }).from(passwordTokens).where(eq(passwordTokens.tokenHash, hashOf(token))).limit(1);
        if (!l) return 'Its link is not known any more';
        if (l.usedAt || l.withdrawnAt) return 'Its link was stopped before the message went out';
      } else {
        const table = { rfq: rfqSupplierLinks, artwork: artworkTokens, process_step: processStepTokens, operator: operatorLinks }[payload.link.kind];
        const [l] = await ctx.tx.select({ revokedAt: table.revokedAt }).from(table).where(eq(table.tokenHash, hashOf(token))).limit(1);
        if (!l) return 'Its link is not known any more';
        if (l.revokedAt) return 'Its link was stopped before the message went out';
      }
    }
    // A replacement reminder that waited: not once the replacement is in (or the return was settled otherwise)
    if (row.docType === 'PR' && row.purpose === RETURN_REPLACEMENT_REMINDER && row.docId) {
      const [d] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, row.docId));
      if (d?.status !== 'replacement_pending') return 'The return is not waiting for a replacement any more';
    }
    if (row.docType === 'RFQ' && row.purpose === RFQ_INVITATION) {
      const [d] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, row.docId as string));
      if (d && ['cancelled', 'closed'].includes(d.status)) return `The RFQ was ${d.status} before the message went out`;
    }
    // A new deadline or a reopening tells the supplier to quote: not once the RFQ stopped taking quotes meanwhile
    if (row.docType === 'RFQ' && (row.purpose === RFQ_DEADLINE_PURPOSE || row.purpose === RFQ_REOPENED_PURPOSE)) {
      const [d] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, row.docId as string));
      if (d && d.status !== 'sent') return `The RFQ is ${d.status.replace(/_/g, ' ')}: it no longer waits for quotes`;
    }
    if (row.docType === 'PO' && row.docId) {
      const [po] = await ctx.tx.select({ onHold: purchaseOrders.onHold }).from(purchaseOrders).where(eq(purchaseOrders.id, row.docId));
      const [d] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, row.docId));
      if (!po || !d) return 'The PO is not there any more';
      if (row.purpose === PO_ORDER) {
        if (d.status === 'cancelled') return 'The PO was cancelled before it went out';
        if (po.onHold) return 'The PO was put on hold before it went out (send it again after resuming it)';
        return null;
      }
      if (row.purpose !== 'po_cancel_notice' && ['cancelled', 'closed', 'received'].includes(d.status)) return `The PO is ${d.status.replace(/_/g, ' ')}: nothing to tell any more`;
      if ((row.purpose === 'po_hold_notice' || row.purpose === 'po_hold_reminder') && !po.onHold) return 'The PO was resumed before the notice went out';
      if (row.purpose === 'po_resume_notice' && po.onHold) return 'The PO was put on hold again before the notice went out';
      if (row.purpose === 'po_delivery_reminder' && po.onHold) return 'The PO is on hold';
    }
    const first = FOLLOWS[row.purpose];
    if (!first || !row.docId) return null;
    const reached = await this.reached(ctx, row.docId, row.channel, row.partyId, first);
    if (reached.some((r) => r.status === 'sent')) return null;
    if (reached.some((r) => r.status === 'queued')) throw new NotYet('Waits for the first message to this party to go out');
    // An email in place of a WhatsApp notice: the first message reached them on WhatsApp
    if (row.channel === 'email' && (await this.reached(ctx, row.docId, 'whatsapp', row.partyId, first)).some((r) => r.status === 'sent')) return null;
    return 'The first message did not reach them this way, so this one is not sent';
  }

  /** The messages of a purpose for a document and party on a channel, newest first (where it reached them) */
  async reached(ctx: Ctx, docId: string, channel: string, partyId: string | null, purpose: string) {
    return ctx.tx.select().from(outboundMessages)
      .where(and(eq(outboundMessages.docId, docId), eq(outboundMessages.channel, channel), eq(outboundMessages.purpose, purpose), partyId ? eq(outboundMessages.partyId, partyId) : undefined))
      .orderBy(desc(outboundMessages.createdAt));
  }

  /** The channels a document's messages of a purpose went (or are going) out on: the latest of each */
  async reachedChannels(ctx: Ctx, docId: string, partyId: string | null, purpose: string): Promise<Row[]> {
    const out: Row[] = [];
    for (const channel of ['email', 'whatsapp']) {
      const [latest] = (await this.reached(ctx, docId, channel, partyId, purpose)).filter((r) => r.status === 'sent' || r.status === 'queued');
      if (latest) out.push(latest);
    }
    return out;
  }

  private logWhere(query: LogQuery) {
    if (query.status && !['queued', 'sent', 'failed', 'skipped'].includes(query.status)) throw new DomainError('status is queued, sent, failed or skipped', 422);
    return and(
      query.docId ? eq(outboundMessages.docId, query.docId) : undefined,
      query.status ? eq(outboundMessages.status, query.status) : undefined,
      query.channel ? eq(outboundMessages.channel, query.channel) : undefined,
      query.eventType ? eq(outboundMessages.eventType, query.eventType) : undefined,
    );
  }

  /** The log: what was sent to whom, when, how it went (newest first) */
  async list(ctx: Ctx, query: LogQuery & { page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const where = this.logWhere(query);
    const [{ n }] = await ctx.tx.select({ n: count() }).from(outboundMessages).where(where);
    const rows = await ctx.tx.select().from(outboundMessages).where(where).orderBy(desc(outboundMessages.createdAt), desc(outboundMessages.id)).limit(paging.limit).offset(paging.offset);
    return paged(rows.map(({ tenantId: _t, ...r }) => r), n, paging);
  }

  /** The whole log under the same filters, for the Excel export (at most `max` rows, newest first) */
  async all(ctx: Ctx, query: LogQuery, max: number) {
    return ctx.tx.select().from(outboundMessages).where(this.logWhere(query)).orderBy(desc(outboundMessages.createdAt), desc(outboundMessages.id)).limit(max + 1);
  }
}
