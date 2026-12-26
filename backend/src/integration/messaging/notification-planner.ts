import { Inject, Injectable } from '@nestjs/common';
import { rfqGroups } from '../../modules/purchasing/domain/rfq-groups';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { ENV, Env } from '../../config/env';
import { StoredEvent } from '../../core/events/event-dispatcher';
import { round2 } from '../../core/money/gst-engine';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { artworks, companies, documents, grnInspectionLines, grnInspections, grns, ordersReceived, outboxEvents, processStepRounds, processSteps, rfqs, suppliers, users } from '../../db/schema';
import { USER_PASSWORD_RESET, USER_WELCOME } from '../../modules/auth/passwords.service';
import { DebitNoteService } from '../../modules/receiving/debit-note.service';
import { paymentTermsLabelOf } from '../../modules/purchasing/terms-views';
import { supplierMailOf } from '../../modules/masters/address-contacts.service';
import { localToday } from '../../common/local-dates';
import { grnRejectReasons } from '../../modules/receiving/grn-reject-views';
import { PO_DELIVERY_REMINDER, poBuyerOf, PoService } from '../../modules/purchasing/po.service';
import { PR_REPLACEMENT_REMINDER, PR_RESEND, PR_REVIEWED, PurchaseReturnService } from '../../modules/receiving/purchase-return.service';
import { ExtensionAskedPayload, RFQ_EXTENSION_ASKED, RFQ_EXTENSION_REQUESTED } from '../../modules/purchasing/quote-extension.service';
import { RFQ_DEADLINE_CHANGED, RFQ_REOPENED, RfqService } from '../../modules/purchasing/rfq.service';
import { STEP_KINDS, StepKind } from '../../modules/process-steps/domain/process-step-rules';
import { CompanyProfile, CompanyProfileService } from '../company-profile.service';
import { AlertSetting, MAIL_ALERTS, MAIL_REPLY_TO } from '../integration-settings';
import * as T from '../mail/email-templates';
import { duration, qty } from '../mail/format';
import { Signer } from '../mail/letterhead';
import { PoViewLinkService } from '../po-view-links.service';
import * as W from '../whatsapp/whatsapp-templates';
import { PO_WHATSAPP_FAILED, PO_WHATSAPP_REPLY, RFQ_WHATSAPP_FAILED, RFQ_WHATSAPP_REPLY } from '../whatsapp/whatsapp-webhook';
import { AttachmentSpec, NO_LONGER_AGREES, NOTICE_WHATSAPP_FAILED, OPERATOR_LINK_PURPOSE, OutboundService, Planned, PO_ORDER, PURCHASE_RETURN, RETURN_REPLACEMENT_REMINDER, RFQ_DEADLINE_PURPOSE, RFQ_INVITATION, RFQ_REOPENED_PURPOSE, WHATSAPP_REPLY_ALERT, whatsappAddressOf } from './outbound.service';
import { ReminderPayload, RFQ_REMINDER, RFQ_REMINDER_PURPOSE, RfqReminderService } from './rfq-reminders.service';

/** The business events the mailer publishes itself (PO.delivery_reminder is the PO's own: PoService.remindDelivery) */
export const PO_RESEND = 'PO.resend';
export const PO_HOLD_REMINDER = 'PO.hold_reminder';
export { PO_DELIVERY_REMINDER };

const NO_URL = 'The public address for links (PUBLIC_APP_URL) is not set, so the link could not be sent';
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
type Payload = Record<string, unknown>;
type Supplier = typeof suppliers.$inferSelect;
type Po = Awaited<ReturnType<PoService['get']>>;

/**
 * Turns each business event into the messages it calls for (the current app's emails and WhatsApp messages), on the
 * company's letterhead, and hands them to the outbound service, in the event's own transaction. It only reads other
 * modules' records (through their services or tables); what it writes are its own (the message log, the PO links).
 * Who gets what follows the current app:
 *  - RFQ: the invited supplier gets its quote link (and WhatsApp when it agreed); reminded where it was reached, with
 *    the same link (by hand: the full RFQ email when it was never reached); a new deadline: the suppliers still asked,
 *    where each was reached, with the same live link (the full RFQ email to one never reached); reopened after the
 *    quotation review: the suppliers still asked, by email; withdrawn: told no quote is needed, where it was reached,
 *    never why; quoted / declined: the buyer who sent it and the purchase alert list.
 *  - PO: emailed (PDF attached, CC as given, the supplier's PO link) or sent on WhatsApp (PDF, the approved
 *    template; by email instead when WhatsApp can't reach the supplier); hold, resume, cancel and the reminders go
 *    where the PO reached it: the email to the address it was sent to (the delivery reminder with the order's CC),
 *    WhatsApp to the supplier's group or number as it is now (notices()).
 *  - Purchase return: the notice to the address the return gave (the supplier master's email; sent by email, or again
 *    by hand), no link (staff record the supplier's choice); a review after sending, where the notice reached it;
 *    the replacement reminder to the supplier's email.
 *  - Debit note: the supplier's email (the master's), as soon as it is raised.
 *  - Accounts: the user's own email (welcome with a link to set the password, the password reset link); never a
 *    password.
 *  - ArtWork: each recipient its own link (and reminders); the artwork alert list hears it went out and the
 *    client's decision; the client a copy of its decision.
 *  - Process steps: each recipient its link; the designer and the alert list hear the vendor's answer; the round's
 *    recipients hear the designer's decision on a die drawing.
 */
@Injectable()
export class NotificationPlanner {
  constructor(
    private readonly settings: SettingsService,
    private readonly profiles: CompanyProfileService,
    private readonly outbound: OutboundService,
    private readonly pos: PoService,
    private readonly rfqs: RfqService,
    private readonly debitNotes: DebitNoteService,
    private readonly returns: PurchaseReturnService,
    private readonly poLinks: PoViewLinkService,
    private readonly rfqReminders: RfqReminderService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** event type → how it is planned */
  readonly plans: Record<string, (ctx: Ctx, e: StoredEvent) => Promise<void>> = {
    'RFQ.quote_link': (ctx, e) => this.rfqLink(ctx, e),
    [RFQ_REMINDER]: (ctx, e) => this.rfqReminder(ctx, e),
    [RFQ_DEADLINE_CHANGED]: (ctx, e) => this.rfqDeadline(ctx, e),
    [RFQ_REOPENED]: (ctx, e) => this.rfqReopened(ctx, e),
    'RFQ.supplier_withdrawn': (ctx, e) => this.rfqWithdrawn(ctx, e),
    [RFQ_WHATSAPP_FAILED]: (ctx, e) => this.rfqWhatsAppFailed(ctx, e),
    [RFQ_WHATSAPP_REPLY]: (ctx, e) => this.whatsappReply(ctx, e),
    [PO_WHATSAPP_REPLY]: (ctx, e) => this.whatsappReply(ctx, e),
    // A WhatsApp-only PO Meta could not deliver: the order by email instead (the event says via email)
    [PO_WHATSAPP_FAILED]: (ctx, e) => this.poOrder(ctx, e, false),
    'RFQ.supplier_quoted': (ctx, e) => this.rfqResponse(ctx, e, 'quoted'),
    'RFQ.supplier_declined': (ctx, e) => this.rfqResponse(ctx, e, 'declined'),
    [RFQ_EXTENSION_REQUESTED]: (ctx, e) => this.rfqResponse(ctx, e, 'extension'),
    [RFQ_EXTENSION_ASKED]: (ctx, e) => this.extensionAsked(ctx, e),
    [NOTICE_WHATSAPP_FAILED]: (ctx, e) => this.noticeByEmail(ctx, e),
    'PO.send': (ctx, e) => this.poOrder(ctx, e, false),
    [PO_RESEND]: (ctx, e) => this.poOrder(ctx, e, true),
    'PO.hold': (ctx, e) => this.poNotice(ctx, e, 'held'),
    'PO.resume': (ctx, e) => this.poNotice(ctx, e, 'resumed'),
    [PO_HOLD_REMINDER]: (ctx, e) => this.poNotice(ctx, e, 'reminder'),
    'PO.cancel': (ctx, e) => this.poCancelled(ctx, e),
    [PO_DELIVERY_REMINDER]: (ctx, e) => this.poDeliveryReminder(ctx, e),
    'PR.send': (ctx, e) => this.returnNotice(ctx, e),
    [PR_RESEND]: (ctx, e) => this.returnNotice(ctx, e),
    [PR_REVIEWED]: (ctx, e) => this.returnReviewed(ctx, e),
    [PR_REPLACEMENT_REMINDER]: (ctx, e) => this.replacementReminder(ctx, e),
    'DN.create': (ctx, e) => this.debitNote(ctx, e),
    [USER_WELCOME]: (ctx, e) => this.account(ctx, e, 'welcome'),
    [USER_PASSWORD_RESET]: (ctx, e) => this.account(ctx, e, 'password_reset'),
    'AW.send_link': (ctx, e) => this.artworkLinks(ctx, e, false),
    'AW.reminder': (ctx, e) => this.artworkLinks(ctx, e, true),
    'AW.decision': (ctx, e) => this.artworkDecision(ctx, e),
    'PS.send_link': (ctx, e) => this.stepLinks(ctx, e),
    'PS.response': (ctx, e) => this.stepResponse(ctx, e),
    'PS.designer_action': (ctx, e) => this.stepReview(ctx, e),
    // An operator's phone link (manufacturing: OPERATOR_LINK)
    'OPERATOR.link': (ctx, e) => this.operatorLink(ctx, e),
  };

  /** The operator's personal link, to their mobile (Master › Employees), on WhatsApp only */
  private async operatorLink(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { personId: string; name: string; mobile: string; linkPath: string };
    const [d] = await ctx.tx.select({ companyId: documents.companyId }).from(documents).where(eq(documents.id, e.docId as string));
    await this.outbound.queue(ctx, e, d?.companyId ?? null, [{
      channel: 'whatsapp', to: p.mobile, recipientKind: 'internal', partyId: p.personId, purpose: OPERATOR_LINK_PURPOSE, skip: this.url(p.linkPath) ? null : NO_URL,
      message: W.operatorLink({ name: p.name, linkPath: p.linkPath }), link: { kind: 'operator', linkPath: p.linkPath },
    }]);
  }

  // ------------------------------------------------------------------ shared

  private url(linkPath: string | null | undefined): string | null {
    if (!linkPath || !this.env.PUBLIC_APP_URL) return null;
    return `${this.env.PUBLIC_APP_URL.replace(/\/+$/, '')}${linkPath}`;
  }

  private x(profile: CompanyProfile): T.Ctx {
    return { company: profile.letterhead, timeZone: profile.timeZone };
  }

  /** The logo goes with an email only when emails can't load it from a public address */
  private logo(profile: CompanyProfile): AttachmentSpec[] {
    return profile.logoFileId && !profile.logoIsUrl ? [{ kind: 'logo', fileId: profile.logoFileId }] : [];
  }

  private async user(ctx: Ctx, id: unknown): Promise<Signer | null> {
    if (typeof id !== 'string') return null;
    const [u] = await ctx.tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id)).limit(1);
    return u ?? null;
  }

  private async replyTo(ctx: Ctx, companyId: string, buyer: Signer | null): Promise<string | null> {
    const { value } = await this.settings.get<string | null>(ctx, MAIL_REPLY_TO, { companyId });
    return value || buyer?.email || null;
  }

  private async alerts(ctx: Ctx, companyId: string | null, area: keyof AlertSetting): Promise<string[]> {
    const { value } = await this.settings.get<AlertSetting>(ctx, MAIL_ALERTS, companyId ? { companyId } : {});
    return value[area] ?? [];
  }

  private async supplier(ctx: Ctx, id: string): Promise<Supplier> {
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, id));
    return s;
  }

  /**
   * Where a supplier's RFQ or PO email goes (report 2026-12-01 item 13): its active purchase contacts (the first as To,
   * the others copied), else its primary contact's email, else `fallback` (its own email: as before the contacts)
   */
  private mailOf(ctx: Ctx, s: Supplier, fallback: string | null = s.email || s.contactEmail): Promise<{ to: string | null; cc: string[] }> {
    return supplierMailOf(ctx, s.id, fallback);
  }

  /** WhatsApp only to a supplier that agreed to it (null: not on WhatsApp at all) */
  private waOf(s: Supplier): { to: string | null; skip: string | null } | null {
    // A supplier with a WhatsApp group: the group takes the message (WhatsApp Web), not the number
    const at = whatsappAddressOf(s);
    return at && { to: at.to, skip: at.to ? null : 'No WhatsApp number in the supplier master' };
  }

  /**
   * Where a later notice of an RFQ goes on WhatsApp (reminder, new deadline): the supplier's group or number as the
   * master has it now, not where the first message went (owner 2026-12-07: a changed group takes the reminder). A
   * supplier that no longer agrees gets nothing on WhatsApp (recorded as skipped on the address it was reached at)
   */
  private waNow(s: Supplier, reachedAt: string): { to: string | null; skip: string | null } {
    return this.waOf(s) ?? { to: reachedAt, skip: NO_LONGER_AGREES };
  }

  /**
   * A notice that follows a PO or RFQ, on the channels that reached the supplier: the email to the address it went to,
   * WhatsApp to the group or number as it is now. Reached only on WhatsApp, and WhatsApp can't be used now (or its
   * notice failed: `emailOnly`): the email instead, so "do not dispatch" is never left unsaid
   */
  private async notices(ctx: Ctx, e: StoredEvent, s: Supplier, first: string, email: (to: string | null, cc: string[]) => Planned, whatsapp: () => Omit<Extract<Planned, { channel: 'whatsapp' }>, 'channel' | 'to' | 'skip' | 'recipientKind' | 'partyId'>): Promise<Planned[]> {
    const reached = await this.outbound.reachedChannels(ctx, e.docId as string, s.id, first);
    const byEmail = reached.find((r) => r.channel === 'email');
    const byWhatsApp = reached.find((r) => r.channel === 'whatsapp');
    const planned: Planned[] = [];
    const emailOnly = !!(e.payload as Payload).emailOnly;
    if (byEmail && !emailOnly) planned.push(email(byEmail.recipient, byEmail.cc));
    if (byWhatsApp) {
      const wa: Planned = { channel: 'whatsapp', ...this.waNow(s, byWhatsApp.recipient), recipientKind: 'supplier', partyId: s.id, ...whatsapp() };
      if (!emailOnly) planned.push(wa);
      if (!byEmail && (emailOnly || (await this.outbound.cannotSendNow(ctx, wa)))) {
        const mail = await this.mailOf(ctx, s);
        planned.push(email(mail.to, mail.cc));
      }
    }
    return planned;
  }

  /** A notice that failed on WhatsApp: planned again from its own event, the email only */
  private async noticeByEmail(ctx: Ctx, e: StoredEvent) {
    const [was] = await ctx.tx.select().from(outboxEvents).where(eq(outboxEvents.id, (e.payload as { eventId: string }).eventId));
    if (!was) return;
    await this.plans[was.type]?.(ctx, { ...e, type: was.type, payload: { ...(was.payload as Payload), emailOnly: true } });
  }

  private party(s: { name: string; address?: string | null; city?: string | null; state?: string | null; pincode?: string | null; gstin?: string | null }): T.SupplierParty {
    return { name: s.name, address: s.address, city: s.city, state: s.state, pincode: s.pincode, gstin: s.gstin };
  }

  private internal(to: string[], purpose: string, content: T.EmailContent, attachments: AttachmentSpec[]): Planned[] {
    return [...new Set(to.map((t) => t.toLowerCase()))].map((address) => ({ channel: 'email' as const, to: address, recipientKind: 'internal', purpose, content, attachments }));
  }

  // ------------------------------------------------------------------ RFQ

  private async rfqHead(ctx: Ctx, rfqId: string) {
    const [r] = await ctx.tx.select({ companyId: rfqs.companyId, sentAt: rfqs.sentAt, sentBy: rfqs.sentBy }).from(rfqs).where(eq(rfqs.id, rfqId));
    return r;
  }

  private async rfqLink(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { number: string; supplierId: string; email: string | null; linkPath: string; quoteDeadline: string | null; paymentTerms: string | null; paymentTermsLabel?: string | null; deliveryTerms: string | null; lines: T.RfqLine[] };
    const rfq = await this.rfqHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const s = await this.supplier(ctx, p.supplierId);
    const buyer = await this.user(ctx, p.byUserId ?? rfq.sentBy);
    const url = this.url(p.linkPath);
    const link = { kind: 'rfq' as const, linkPath: p.linkPath };
    const planned: Planned[] = [{
      // To the address its link was issued for (its first purchase contact, else its own email), the other purchase contacts copied
      channel: 'email', to: p.email, cc: (await this.mailOf(ctx, s, p.email)).cc.filter((x) => x !== p.email?.toLowerCase()), recipientKind: 'supplier', partyId: s.id, purpose: RFQ_INVITATION, link, skip: url ? null : NO_URL,
      content: T.rfqInvitation(this.x(profile), {
        // The terms' words as the RFQ was sent (an event from before them: the master's words now)
        rfq: { number: p.number, date: rfq.sentAt ?? new Date(), quoteDeadline: p.quoteDeadline, paymentTermsLabel: str(p.paymentTermsLabel) ?? await paymentTermsLabelOf(ctx, p.paymentTerms), deliveryTerms: p.deliveryTerms, lines: p.lines },
        supplier: this.party(s), url: url ?? '', buyer,
      }),
      replyTo: await this.replyTo(ctx, rfq.companyId, buyer), attachments: this.logo(profile),
    }];
    const wa = this.waOf(s);
    if (wa) {
      planned.push({
        channel: 'whatsapp', to: wa.to, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_INVITATION, link, skip: wa.skip || (url ? null : NO_URL),
        message: W.rfqRequest({ supplierName: s.name, companyName: profile.letterhead.name, number: p.number, lines: p.lines, quoteDeadline: p.quoteDeadline, linkPath: p.linkPath, timeZone: profile.timeZone }),
      });
    }
    await this.outbound.queue(ctx, e, rfq.companyId, planned);
  }

  /** The RFQ as its messages show it (asked in the unit the suppliers quote in) */
  private async rfqFacts(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>): Promise<T.RfqFacts> {
    return {
      number: rfq.number, date: rfq.sentAt ?? new Date(), quoteDeadline: rfq.quoteDeadline, paymentTermsLabel: await paymentTermsLabelOf(ctx, rfq.paymentTerms), deliveryTerms: rfq.deliveryTerms,
      lines: rfqGroups(rfq.lines).map(({ first: l, askedQuantity }) => ({ itemName: l.itemName, specification: l.specification, quantity: askedQuantity, uom: l.askedUom })),
    };
  }

  /**
   * Each supplier reminded on the channels its RFQ reached it (sent), with its own live link: email to the address it
   * went to, WhatsApp to the supplier's group or number as it is now (waNow). By hand,
   * a supplier never reached (or reached only on WhatsApp, which can't be used now) gets the full RFQ email instead;
   * the automatic reminder only goes where it was reached
   */
  private async rfqReminder(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as unknown as ReminderPayload & { byUserId?: string };
    const rfq = await this.rfqs.get(ctx, e.docId as string);
    const head = await this.rfqHead(ctx, rfq.id);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = (await this.user(ctx, p.byUserId)) ?? (await this.user(ctx, head.sentBy));
    const facts = await this.rfqFacts(ctx, rfq);
    const replyTo = await this.replyTo(ctx, rfq.companyId, buyer);
    const planned: Planned[] = [];
    for (const r of p.reminders) {
      const s = await this.supplier(ctx, r.supplierId);
      const url = this.url(r.linkPath);
      const link = { kind: 'rfq' as const, linkPath: r.linkPath };
      const skip = url ? null : NO_URL;
      const reached = (await this.outbound.reachedChannels(ctx, rfq.id, s.id, RFQ_INVITATION)).filter((x) => x.status === 'sent');
      const byEmail = reached.find((x) => x.channel === 'email');
      const byWhatsApp = reached.find((x) => x.channel === 'whatsapp');
      let whatsAppFails = false;
      if (byWhatsApp) {
        const now = this.waNow(s, byWhatsApp.recipient);
        const wa: Planned = { channel: 'whatsapp', to: now.to, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_REMINDER_PURPOSE, link, skip: skip || now.skip, message: W.rfqReminder({ supplierName: s.name, number: rfq.number, quoteDeadline: rfq.quoteDeadline, linkPath: r.linkPath, timeZone: profile.timeZone }) };
        whatsAppFails = !!(await this.outbound.cannotSendNow(ctx, wa));
        planned.push(wa);
      }
      if (byEmail) {
        planned.push({ channel: 'email', to: byEmail.recipient, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_REMINDER_PURPOSE, link, skip, replyTo, attachments: this.logo(profile),
          content: T.rfqReminder(this.x(profile), { rfq: facts, supplier: this.party(s), url: url ?? '', buyer }) });
      } else if (!p.automatic && (!byWhatsApp || whatsAppFails)) {
        planned.push({ channel: 'email', ...(await this.mailOf(ctx, s)), recipientKind: 'supplier', partyId: s.id, purpose: RFQ_INVITATION, link, skip, replyTo, attachments: this.logo(profile),
          content: T.rfqInvitation(this.x(profile), { rfq: facts, supplier: this.party(s), url: url ?? '', buyer }) });
      }
    }
    await this.outbound.queue(ctx, e, rfq.companyId, planned);
  }

  /** The suppliers of the event still asked now (invited, not declined meanwhile), with their master record */
  private async stillAsked(ctx: Ctx, rfq: Awaited<ReturnType<RfqService['get']>>, ids: unknown) {
    const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    const out: Supplier[] = [];
    for (const id of wanted) {
      if (rfq.suppliers.some((x) => x.supplierId === id && x.status === 'invited' && x.response !== 'declined')) out.push(await this.supplier(ctx, id));
    }
    return out;
  }

  /**
   * A new deadline (the current app's notifyDeadline): each supplier still asked where it was reached, with its live
   * quote link (never a new one): WhatsApp (the approved rfq_deadline_changed) where the RFQ reached it there; the
   * email where it was emailed, else (never reached by email, and WhatsApp did not reach it or can't now) the full RFQ
   * email. The deadline and reason are the event's own (a later change has its own event)
   */
  private async rfqDeadline(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { number: string; previous: string | null; quoteDeadline: string; reason?: string | null; supplierIds: string[] };
    const rfq = await this.rfqs.get(ctx, e.docId as string);
    if (rfq.status !== 'sent') return;
    const head = await this.rfqHead(ctx, rfq.id);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = (await this.user(ctx, p.byUserId)) ?? (await this.user(ctx, head.sentBy));
    const facts = { ...(await this.rfqFacts(ctx, rfq)), quoteDeadline: p.quoteDeadline };
    const replyTo = await this.replyTo(ctx, rfq.companyId, buyer);
    const reason = str(p.reason);
    const planned: Planned[] = [];
    for (const s of await this.stillAsked(ctx, rfq, p.supplierIds)) {
      const linkPath = await this.rfqReminders.liveLink(ctx, rfq.id, s.id);
      const url = this.url(linkPath);
      const skip = !linkPath ? 'Its quote link does not work any more: send it the link again' : url ? null : NO_URL;
      const link = linkPath ? { kind: 'rfq' as const, linkPath } : undefined;
      const reached = await this.outbound.reachedChannels(ctx, rfq.id, s.id, RFQ_INVITATION);
      const byEmail = reached.find((x) => x.channel === 'email');
      const byWhatsApp = reached.find((x) => x.channel === 'whatsapp');
      let whatsAppFails = false;
      if (byWhatsApp) {
        const now = this.waNow(s, byWhatsApp.recipient);
        const wa: Planned = { channel: 'whatsapp', to: now.to, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_DEADLINE_PURPOSE, link, skip: skip || now.skip,
          message: W.rfqDeadline({ supplierName: s.name, number: rfq.number, quoteDeadline: p.quoteDeadline, reason, linkPath: linkPath ?? '/-/-', timeZone: profile.timeZone }) };
        whatsAppFails = !!(await this.outbound.cannotSendNow(ctx, wa));
        planned.push(wa);
      }
      if (byEmail) {
        planned.push({ channel: 'email', to: byEmail.recipient, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_DEADLINE_PURPOSE, link, skip, replyTo, attachments: this.logo(profile),
          content: T.rfqDeadlineChanged(this.x(profile), { rfq: facts, previous: p.previous, supplier: this.party(s), url: url ?? '', buyer, reason }) });
      } else if (!byWhatsApp || whatsAppFails) {
        planned.push({ channel: 'email', ...(await this.mailOf(ctx, s)), recipientKind: 'supplier', partyId: s.id, purpose: RFQ_INVITATION, link, skip, replyTo, attachments: this.logo(profile),
          content: T.rfqInvitation(this.x(profile), { rfq: facts, supplier: this.party(s), url: url ?? '', buyer }) });
      }
    }
    await this.outbound.queue(ctx, e, rfq.companyId, planned);
  }

  /**
   * Reopened after the quotation review (the current app's "Quotation Reopened" email; it has no WhatsApp template):
   * each supplier still asked, by email where the RFQ was emailed to it, else at its master's address, with its live
   * link, open for revision until the RFQ's deadline; one that had not quoted when it was sent back gets "The RFQ is
   * open again for your quotation" (the event's quotedIds; an older event without them: every one as quoted). Signed by
   * the buyer who sent the RFQ. A deadline already passed can't be quoted against: recorded as not sent (the buyer
   * changes the deadline, which tells the suppliers)
   */
  private async rfqReopened(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { number: string; quoteDeadline: string; supplierIds: string[]; quotedIds?: string[] };
    const quoted = (id: string) => !Array.isArray(p.quotedIds) || p.quotedIds.includes(id);
    const rfq = await this.rfqs.get(ctx, e.docId as string);
    if (rfq.status !== 'sent') return;
    const head = await this.rfqHead(ctx, rfq.id);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = (await this.user(ctx, head.sentBy)) ?? (await this.user(ctx, p.byUserId));
    const facts = { ...(await this.rfqFacts(ctx, rfq)), quoteDeadline: p.quoteDeadline };
    const replyTo = await this.replyTo(ctx, rfq.companyId, buyer);
    const passed = !p.quoteDeadline || p.quoteDeadline < localToday(profile.timeZone);
    const planned: Planned[] = [];
    for (const s of await this.stillAsked(ctx, rfq, p.supplierIds)) {
      const linkPath = await this.rfqReminders.liveLink(ctx, rfq.id, s.id);
      const url = this.url(linkPath);
      const skip = passed ? `The quote deadline ${p.quoteDeadline} has passed: change the deadline to let the suppliers revise (they are told of it then)`
        : !linkPath ? 'Its quote link does not work any more: send it the link again' : url ? null : NO_URL;
      const [byEmail] = (await this.outbound.reachedChannels(ctx, rfq.id, s.id, RFQ_INVITATION)).filter((x) => x.channel === 'email');
      planned.push({ channel: 'email', to: byEmail?.recipient ?? (await this.mailOf(ctx, s)).to, recipientKind: 'supplier', partyId: s.id, purpose: RFQ_REOPENED_PURPOSE, skip, replyTo, attachments: this.logo(profile),
        ...(linkPath ? { link: { kind: 'rfq' as const, linkPath } } : {}),
        content: T.rfqReopened(this.x(profile), { rfq: facts, supplier: this.party(s), url: url ?? '', buyer, quoted: quoted(s.id) }) });
    }
    await this.outbound.queue(ctx, e, rfq.companyId, planned);
  }

  /**
   * The buyer asked a supplier to extend its quotation (S5c): one email with its quote link (the new link the ask
   * issued), to where the RFQ reached it by email, else the supplier's own address
   */
  private async extensionAsked(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as unknown as ExtensionAskedPayload;
    const rfq = await this.rfqHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = (await this.user(ctx, p.byUserId ?? undefined)) ?? (await this.user(ctx, rfq.sentBy));
    const s = await this.supplier(ctx, p.supplierId);
    const url = this.url(p.linkPath);
    const [byEmail] = (await this.outbound.reachedChannels(ctx, e.docId as string, s.id, RFQ_INVITATION)).filter((x) => x.channel === 'email');
    await this.outbound.queue(ctx, e, rfq.companyId, [{
      channel: 'email', to: byEmail?.recipient ?? (await this.mailOf(ctx, s)).to, recipientKind: 'supplier', partyId: s.id, purpose: 'quote_extension_ask',
      link: { kind: 'rfq' as const, linkPath: p.linkPath }, skip: url ? null : NO_URL, replyTo: await this.replyTo(ctx, rfq.companyId, buyer), attachments: this.logo(profile),
      content: T.quoteExtensionAsk(this.x(profile), { number: p.number, quoteNumber: p.quoteNumber, validUntil: p.validUntil, supplier: this.party(s), url: url ?? '', buyer, note: p.reason }),
    }]);
  }

  private async rfqWithdrawn(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { number: string; supplierId: string; notifySupplier?: boolean };
    if (p.notifySupplier === false) return;
    const rfq = await this.rfqHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const s = await this.supplier(ctx, p.supplierId);
    const buyer = await this.user(ctx, p.byUserId ?? rfq.sentBy);
    const replyTo = await this.replyTo(ctx, rfq.companyId, buyer);
    const planned = await this.notices(ctx, e, s, RFQ_INVITATION,
      (to) => ({ channel: 'email', to, recipientKind: 'supplier', partyId: s.id, purpose: 'rfq_withdrawn', content: T.rfqWithdrawn(this.x(profile), { number: p.number, supplier: this.party(s), buyer }), replyTo, attachments: this.logo(profile) }),
      () => ({ purpose: 'rfq_withdrawn', message: W.rfqWithdrawn({ supplierName: s.name, number: p.number }) }));
    await this.outbound.queue(ctx, e, rfq.companyId, planned);
  }

  /** A supplier's answer on its link (a quote, a decline, a request to extend its quote's validity): the buyer and the purchase list */
  private async rfqResponse(ctx: Ctx, e: StoredEvent, what: 'quoted' | 'declined' | 'extension') {
    const p = e.payload as Payload & { number: string; supplierName: string; quoteNumber?: string; revision?: number; totalAmount?: number; reason?: string; validUntil?: string; requestedUntil?: string };
    const rfq = await this.rfqHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = await this.user(ctx, rfq.sentBy);
    const action = what === 'declined' ? 'declined' : what === 'extension' ? 'extension_requested' : (p.revision ?? 1) > 1 ? 'revised' : 'submitted';
    const content = T.buyerResponseAlert(this.x(profile), {
      number: p.number, supplierName: p.supplierName, action, total: what === 'quoted' ? p.totalAmount : null, reason: p.reason ?? null, quoteNumber: p.quoteNumber ?? null,
      validUntil: str(p.validUntil), requestedUntil: str(p.requestedUntil),
    });
    const to = [...(buyer?.email ? [buyer.email] : []), ...(await this.alerts(ctx, rfq.companyId, 'purchase'))];
    await this.outbound.queue(ctx, e, rfq.companyId, this.internal(to, 'rfq_response_alert', content, this.logo(profile)));
  }

  /**
   * The RFQ never reached the supplier: its WhatsApp message failed at Meta, it was never emailed (the current app's
   * onWhatsAppStatus): the full RFQ email instead, with the same live link
   */
  private async rfqWhatsAppFailed(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { supplierId: string; linkPath: string };
    const rfq = await this.rfqs.get(ctx, e.docId as string);
    if (rfq.status !== 'sent') return;
    const head = await this.rfqHead(ctx, rfq.id);
    const profile = await this.profiles.of(ctx, rfq.companyId);
    const buyer = await this.user(ctx, head.sentBy);
    const s = await this.supplier(ctx, p.supplierId);
    const url = this.url(p.linkPath);
    await this.outbound.queue(ctx, e, rfq.companyId, [{
      channel: 'email', ...(await this.mailOf(ctx, s)), recipientKind: 'supplier', partyId: s.id, purpose: RFQ_INVITATION, link: { kind: 'rfq', linkPath: p.linkPath }, skip: url ? null : NO_URL,
      replyTo: await this.replyTo(ctx, rfq.companyId, buyer), attachments: this.logo(profile),
      content: T.rfqInvitation(this.x(profile), { rfq: await this.rfqFacts(ctx, rfq), supplier: this.party(s), url: url ?? '', buyer }),
    }]);
  }

  /**
   * A supplier wrote on WhatsApp about an RFQ or a PO (the current app's alertBuyer): the RFQ's maker (as the current
   * app), or the PO's buyer (owner decision 2026-10-31: the buyer who sent its RFQ when it came from one, else the PO's
   * maker; never the reviewer who pressed Send for PO), and the purchase alert list, in the current app's words.
   * Nothing is sent to the supplier: the ERP sends no free-form replies
   */
  private async whatsappReply(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { number?: string; supplierName?: string; name?: string; from?: string; text?: string };
    const [d] = await ctx.tx.select({ companyId: documents.companyId, createdBy: documents.createdBy, number: documents.number }).from(documents).where(eq(documents.id, e.docId as string)).limit(1);
    if (!d) return;
    const profile = await this.profiles.of(ctx, d.companyId);
    const buyerId = e.type === PO_WHATSAPP_REPLY ? await poBuyerOf(ctx, e.docId as string) : d.createdBy;
    const [maker] = buyerId ? await ctx.tx.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, buyerId)).limit(1) : [];
    const to = [...(maker?.status === 1 && maker.email ? [maker.email] : []), ...(await this.alerts(ctx, d.companyId, 'purchase'))];
    const content = T.whatsappReplyAlert(this.x(profile), {
      number: str(p.number) ?? d.number ?? '-', supplierName: str(p.supplierName) ?? 'The supplier', name: str(p.name) ?? str(p.from) ?? '-', text: typeof p.text === 'string' ? p.text : '',
    });
    await this.outbound.queue(ctx, e, d.companyId, this.internal(to, WHATSAPP_REPLY_ALERT, content, this.logo(profile)));
  }

  // ------------------------------------------------------------------ PO

  /** The PO as its messages show it: its frozen supplier copy, its lines and amounts */
  private async poFacts(ctx: Ctx, po: Po): Promise<T.PoFacts> {
    const copy = (po.supplierSnapshot ?? {}) as Record<string, unknown>;
    return {
      number: po.number as string, sentAt: po.sentAt, deliveryDate: po.deliveryDate, paymentTermsLabel: await paymentTermsLabelOf(ctx, po.paymentTerms), totalAmount: po.totalAmount, taxableAmount: po.taxableAmount,
      cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: po.igstAmount, isInterState: po.isInterState, freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges,
      remarks: po.remarks,
      lines: po.lines.filter((l) => l.status !== 'cancelled').map((l) => ({ itemName: l.itemName, quantity: l.quantity, uom: l.uom, rate: l.rate, gstPercent: l.gstPercent, taxableAmount: l.taxableAmount, amount: l.amount })),
      supplier: { name: str(copy.name) || po.supplierName, address: str(copy.address), city: str(copy.city), pincode: str(copy.pincode), gstin: str(copy.gstin) },
    };
  }

  private async poContext(ctx: Ctx, e: StoredEvent) {
    const po = await this.pos.get(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, po.companyId, po.companySnapshot);
    const s = await this.supplier(ctx, po.supplierId);
    const [rfq] = po.rfqId ? await ctx.tx.select({ sentBy: rfqs.sentBy }).from(rfqs).where(eq(rfqs.id, po.rfqId)) : [];
    // Signed by whoever did it (the event's user), else the buyer who sent its RFQ
    const buyer = (await this.user(ctx, (e.payload as Payload).byUserId)) ?? (await this.user(ctx, rfq?.sentBy));
    return { po, profile, s, buyer, facts: await this.poFacts(ctx, po), replyTo: await this.replyTo(ctx, po.companyId, buyer) };
  }

  /**
   * Sent (or sent again): by email with the PDF and CC, or on WhatsApp with the PDF (the approved po_order template;
   * the email instead when WhatsApp can't reach the supplier, as the current app); the supplier's PO link in both
   */
  private async poOrder(ctx: Ctx, e: StoredEvent, resend: boolean) {
    const p = e.payload as Payload & { via?: string; cc?: string[]; note?: string | null };
    const via = p.via ?? 'manual';
    if (via === 'manual') return;
    const { po, profile, s, buyer, facts, replyTo } = await this.poContext(ctx, e);
    const linkPath = this.env.PUBLIC_APP_URL ? await this.poLinks.issue(ctx, po.id, s.id) : null;
    const url = this.url(linkPath);
    const copy = (po.supplierSnapshot ?? {}) as Record<string, unknown>;
    // The supplier's purchase contacts (the first as To, the others copied); none: the address the PO was frozen with at
    // send, else the contact's
    const mail = await this.mailOf(ctx, s, str(copy.email) || s.contactEmail);
    const emailTo = mail.to;
    const pdf: AttachmentSpec = { kind: 'po_pdf', poId: po.id };
    const emailed = resend && (await this.outbound.reached(ctx, po.id, 'email', s.id, PO_ORDER)).some((r) => r.status === 'sent');
    const email = (cc: string[]): Planned => ({
      channel: 'email', to: emailTo, recipientKind: 'supplier', partyId: s.id, purpose: PO_ORDER, cc: [...new Set([...mail.cc, ...cc.map((x) => x.toLowerCase())])].filter((x) => x !== emailTo), replyTo,
      content: T.poOrder(this.x(profile), { po: facts, url, buyer, resend: emailed, note: p.note ?? null }), attachments: [pdf, ...this.logo(profile)],
    });
    const planned: Planned[] = [];
    if (via === 'email') planned.push(email(p.cc ?? []));
    else {
      const wa = this.waOf(s);
      const message: Planned = {
        channel: 'whatsapp', to: wa?.to ?? null, recipientKind: 'supplier', partyId: s.id, purpose: PO_ORDER, document: pdf,
        skip: !wa ? `${s.name} has not agreed to WhatsApp messages` : wa.skip || (linkPath ? null : NO_URL),
        message: W.poOrder({ supplierName: facts.supplier.name, number: facts.number, companyName: profile.letterhead.name, totalAmount: po.totalAmount, deliveryDate: po.deliveryDate, note: p.note ?? null, linkPath: linkPath ?? '/-/-', timeZone: profile.timeZone }),
      };
      planned.push(message);
      if (await this.outbound.cannotSendNow(ctx, message)) planned.push(email([]));
    }
    await this.outbound.queue(ctx, e, po.companyId, planned);
  }

  /** Held / resumed / still held: where the PO reached the supplier, to the address it went to (never the reason) */
  private async poNotice(ctx: Ctx, e: StoredEvent, kind: T.HoldKind) {
    const p = e.payload as Payload & { notifySupplier?: boolean; heldAt?: string };
    if (p.notifySupplier === false) return;
    const { po, profile, s, buyer, facts, replyTo } = await this.poContext(ctx, e);
    const purpose = { held: 'po_hold_notice', resumed: 'po_resume_notice', reminder: 'po_hold_reminder' }[kind];
    const since = p.heldAt ?? po.heldAt;
    const planned = await this.notices(ctx, e, s, PO_ORDER,
      (to) => ({ channel: 'email', to, recipientKind: 'supplier', partyId: s.id, purpose, replyTo, content: T.poHoldNotice(this.x(profile), { po: facts, kind, since, buyer }), attachments: this.logo(profile) }),
      () => ({ purpose, message: W.poHoldNotice({ supplierName: facts.supplier.name, number: facts.number, companyName: profile.letterhead.name, kind, since, timeZone: profile.timeZone }) }));
    await this.outbound.queue(ctx, e, po.companyId, planned);
  }

  private async poCancelled(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { from?: string; reason?: string };
    if (p.from === 'draft') return;
    const { po, profile, s, buyer, facts, replyTo } = await this.poContext(ctx, e);
    const reason = p.reason ?? null;
    const planned = await this.notices(ctx, e, s, PO_ORDER,
      (to) => ({ channel: 'email', to, recipientKind: 'supplier', partyId: s.id, purpose: 'po_cancel_notice', replyTo, content: T.poCancelled(this.x(profile), { po: facts, reason, buyer }), attachments: this.logo(profile) }),
      () => ({ purpose: 'po_cancel_notice', message: W.poCancelled({ supplierName: facts.supplier.name, number: facts.number, companyName: profile.letterhead.name, reason }) }));
    await this.outbound.queue(ctx, e, po.companyId, planned);
  }

  /**
   * Goods still due after the delivery date (the buyer's "Remind supplier" on an overdue PO): where the PO reached the
   * supplier, the email with its CC and the buyer's note; WhatsApp (the approved po_delivery_reminder, no note) where
   * it reached it there. A PO handed over by hand reached nobody: nothing is sent (the buyer phones)
   */
  private async poDeliveryReminder(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { dueDate: string; daysLate: number; pending: { itemName: string; quantity: number; uom: string }[]; note?: string | null };
    const { po, profile, s, buyer, facts, replyTo } = await this.poContext(ctx, e);
    const planned = await this.notices(ctx, e, s, PO_ORDER,
      (to, cc) => ({ channel: 'email', to, cc, recipientKind: 'supplier', partyId: s.id, purpose: 'po_delivery_reminder', replyTo, content: T.poDeliveryReminder(this.x(profile), { po: facts, dueDate: p.dueDate, daysLate: p.daysLate, pending: p.pending, note: str(p.note), buyer }), attachments: this.logo(profile) }),
      () => ({ purpose: 'po_delivery_reminder', message: W.poDeliveryReminder({ supplierName: facts.supplier.name, number: facts.number, companyName: profile.letterhead.name, dueDate: p.dueDate, timeZone: profile.timeZone }) }));
    await this.outbound.queue(ctx, e, po.companyId, planned);
  }

  // ------------------------------------------------------------------ purchase returns

  /**
   * The return as its emails show it: the PO's frozen supplier, each line with what is still to go back at its
   * receipt value, the QC's reason (and its note); signed by whoever did it, else the buyer who sent the RFQ
   */
  private async returnContext(ctx: Ctx, e: StoredEvent) {
    const pr = await this.returns.get(ctx, e.docId as string);
    const po = await this.pos.get(ctx, pr.poId);
    const profile = await this.profiles.of(ctx, pr.companyId, po.companySnapshot);
    const s = await this.supplier(ctx, pr.supplierId);
    const [rfq] = po.rfqId ? await ctx.tx.select({ sentBy: rfqs.sentBy }).from(rfqs).where(eq(rfqs.id, po.rfqId)) : [];
    const buyer = (await this.user(ctx, (e.payload as Payload).byUserId)) ?? (await this.user(ctx, rfq?.sentBy));
    const [doc] = await ctx.tx.select({ createdAt: documents.createdAt }).from(documents).where(eq(documents.id, pr.id));
    const notes = new Map(pr.lines.length
      ? (await ctx.tx.select({ grnLineId: grnInspectionLines.grnLineId, note: grnInspectionLines.rejectionNote }).from(grnInspectionLines)
        .innerJoin(grnInspections, eq(grnInspections.id, grnInspectionLines.inspectionId)).innerJoin(grns, and(eq(grns.id, grnInspections.grnId), eq(grns.qcRound, grnInspections.round)))
        .where(inArray(grnInspectionLines.grnLineId, pr.lines.map((l) => l.grnLineId)))).map((r) => [r.grnLineId, r.note])
      : []);
    const copy = (po.supplierSnapshot ?? {}) as Record<string, unknown>;
    const rejectLabels = (await grnRejectReasons(ctx)).labels;
    const facts: T.ReturnFacts = {
      number: pr.number, date: doc.createdAt, poNumber: pr.poNumber, grnNumber: pr.grnNumber, promisedDate: pr.promisedDate,
      supplier: { name: str(copy.name) || s.name, address: str(copy.address), city: str(copy.city), pincode: str(copy.pincode), gstin: str(copy.gstin) },
      lines: pr.lines.map((l) => ({
        itemName: l.itemName, quantity: l.toReturn, uom: l.uom, rate: l.unitValue, gstPercent: l.gstPercent, taxableAmount: round2(l.toReturn * l.unitValue),
        reason: [rejectLabels[l.rejectionReason] || l.rejectionReason, notes.get(l.grnLineId)].filter(Boolean).join(': ') || '-',
      })),
      taxableAmount: pr.taxableAmount, cgstAmount: pr.cgstAmount, sgstAmount: pr.sgstAmount, igstAmount: pr.igstAmount, isInterState: pr.isInterState, totalAmount: pr.totalAmount,
    };
    return { pr, s, profile, buyer, facts, replyTo: await this.replyTo(ctx, pr.companyId, buyer) };
  }

  /** Sent by email (PR.send with via email) or emailed again (PR.resend): the notice to the address the return gave */
  private async returnNotice(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { via?: string; email?: string | null; note?: string | null };
    if (e.type === 'PR.send' && p.via !== 'email') return;
    const { pr, s, profile, buyer, facts, replyTo } = await this.returnContext(ctx, e);
    await this.outbound.queue(ctx, e, pr.companyId, [{
      channel: 'email', to: str(p.email), recipientKind: 'supplier', partyId: s.id, purpose: PURCHASE_RETURN, replyTo, attachments: this.logo(profile),
      content: T.purchaseReturnNotice(this.x(profile), { pr: facts, note: str(p.note), buyer }),
    }]);
  }

  /** Reviewed after it was sent: the supplier told what it is (no longer) asked to take back, where the notice reached it */
  private async returnReviewed(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { sentBefore?: boolean; summary?: string[]; toReturn?: boolean };
    if (!p.sentBefore) return;
    const { pr, s, profile, buyer, facts, replyTo } = await this.returnContext(ctx, e);
    const what = (Array.isArray(p.summary) ? p.summary.map(String) : []).join(', ');
    const note = p.toReturn
      ? `Updated: after our review we keep part of the rejected goods (${what}). Only the quantities below are to be returned.`
      : `Updated: after our review we keep the rejected goods (${what}). Nothing is to be returned; please disregard this return.`;
    const planned: Planned[] = (await this.outbound.reachedChannels(ctx, pr.id, s.id, PURCHASE_RETURN)).filter((r) => r.channel === 'email').map((r) => ({
      channel: 'email' as const, to: r.recipient, recipientKind: 'supplier', partyId: s.id, purpose: 'purchase_return_update', replyTo, attachments: this.logo(profile),
      content: T.purchaseReturnNotice(this.x(profile), { pr: facts, note, buyer }),
    }));
    await this.outbound.queue(ctx, e, pr.companyId, planned);
  }

  /** The replacement is due (or late, once the promised date has passed): to the address the return gave */
  private async replacementReminder(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { email?: string | null };
    const { pr, s, profile, buyer, facts, replyTo } = await this.returnContext(ctx, e);
    const late = !!pr.promisedDate && pr.promisedDate < localToday(profile.timeZone);
    const stillToCome = pr.lines.filter((l) => l.owed > 0).map((l) => `${qty(l.owed)} ${l.uom}`).join(', ') || '-';
    await this.outbound.queue(ctx, e, pr.companyId, [{
      channel: 'email', to: str(p.email), recipientKind: 'supplier', partyId: s.id, purpose: RETURN_REPLACEMENT_REMINDER, replyTo, attachments: this.logo(profile),
      content: T.replacementReminder(this.x(profile), { pr: facts, late, stillToCome, buyer }),
    }]);
  }

  // ------------------------------------------------------------------ debit notes

  /** Raised (the supplier settles rejected goods by debit note): the supplier is sent it, as the current app */
  private async debitNote(ctx: Ctx, e: StoredEvent) {
    const dn = await this.debitNotes.get(ctx, e.docId as string);
    const pr = await this.returns.get(ctx, dn.returnId);
    const po = await this.pos.get(ctx, dn.poId);
    const profile = await this.profiles.of(ctx, dn.companyId, po.companySnapshot);
    const s = await this.supplier(ctx, dn.supplierId);
    const [rfq] = po.rfqId ? await ctx.tx.select({ sentBy: rfqs.sentBy }).from(rfqs).where(eq(rfqs.id, po.rfqId)) : [];
    const buyer = (await this.user(ctx, (e.payload as Payload).byUserId)) ?? (await this.user(ctx, rfq?.sentBy));
    const [doc] = await ctx.tx.select({ createdAt: documents.createdAt }).from(documents).where(eq(documents.id, dn.id));
    const copy = dn.supplierSnapshot ?? {};
    const rejectLabels = (await grnRejectReasons(ctx)).labels;
    const facts: T.DebitNoteFacts = {
      number: dn.number, date: doc.createdAt, returnNumber: pr.number, poNumber: pr.poNumber,
      supplier: { name: str(copy.name) || s.name, address: str(copy.address), city: str(copy.city), state: str(copy.state), pincode: str(copy.pincode), gstin: str(copy.gstin) },
      lines: dn.lines.map((l) => {
        const code = l.returnLineId ? pr.lines.find((x) => x.id === l.returnLineId)?.rejectionReason ?? null : null;
        return { itemName: l.itemName, quantity: l.kind === 'charges' ? null : l.quantity, uom: l.uom, reason: (code && rejectLabels[code]) || code || '-', rate: l.unitValue, gstPercent: l.gstPercent, taxableAmount: l.taxableAmount };
      }),
      chargesAmount: dn.chargesAmount, taxableAmount: dn.taxableAmount, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, isInterState: dn.isInterState, totalAmount: dn.totalAmount,
    };
    await this.outbound.queue(ctx, e, dn.companyId, [{
      channel: 'email', to: s.email || s.contactEmail, recipientKind: 'supplier', partyId: s.id, purpose: 'debit_note',
      replyTo: await this.replyTo(ctx, dn.companyId, buyer), attachments: this.logo(profile), content: T.debitNoteNotice(this.x(profile), { dn: facts, buyer }),
    }]);
  }

  // ------------------------------------------------------------------ accounts

  /**
   * Users are the tenant's (no company): on its first company's letterhead. Welcome and reset carry the one-time link
   * to set a password (never a password: owner decision 2026-10-30); a link stopped meanwhile (used, replaced by a
   * newer one, the email changed, the user deactivated) is not sent
   */
  private async account(ctx: Ctx, e: StoredEvent, what: 'welcome' | 'password_reset') {
    const p = e.payload as Payload & { userId?: string; linkPath?: string; validMinutes?: number };
    const userId = str(p.userId) || e.docId;
    if (!userId) return;
    const [u] = await ctx.tx.select({ id: users.id, userName: users.userName, name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) return;
    const [c] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.status, 1)).orderBy(asc(companies.createdAt)).limit(1);
    if (!c) return;
    const profile = await this.profiles.of(ctx, c.id);
    const linkPath = str(p.linkPath);
    const url = this.url(linkPath);
    const validFor = duration(Number(p.validMinutes) || 0);
    const content = what === 'welcome'
      ? T.welcome(this.x(profile), { name: u.name, userName: u.userName, url: url ?? '', validFor })
      : T.passwordReset(this.x(profile), { name: u.userName || u.name, resetUrl: url ?? '', validFor });
    await this.outbound.queue(ctx, e, c.id, [{
      channel: 'email', to: u.email, recipientKind: 'user', partyId: u.id, purpose: what, content, attachments: this.logo(profile),
      skip: !linkPath ? 'No link to send' : url ? null : NO_URL, ...(linkPath ? { link: { kind: 'password' as const, linkPath } } : {}),
    }]);
  }

  // ------------------------------------------------------------------ ArtWork

  private async artworkHead(ctx: Ctx, id: string) {
    const [a] = await ctx.tx.select({ companyId: artworks.companyId, orderId: artworks.orderId }).from(artworks).where(eq(artworks.id, id));
    const [o] = await ctx.tx.select({ clientId: ordersReceived.clientId }).from(ordersReceived).where(eq(ordersReceived.id, a.orderId));
    return { ...a, clientId: o?.clientId ?? null };
  }

  private awFacts(p: Payload): T.ArtworkFacts {
    return { number: String(p.number), artworkNumber: str(p.artworkNumber), productName: str(p.productName) || 'Artwork', clientName: str(p.clientName) || 'Client', version: Number(p.version) || 1 };
  }

  private async artworkLinks(ctx: Ctx, e: StoredEvent, reminder: boolean) {
    const p = e.payload as Payload & { recipients: { email: string; kind: string; linkPath: string }[]; reminderNo?: number; driveLinks?: string[] };
    const head = await this.artworkHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, head.companyId);
    const aw = this.awFacts(p);
    const planned: Planned[] = p.recipients.map((r) => {
      const url = this.url(r.linkPath);
      const recipientName = r.kind === 'viewer' ? 'Viewer' : aw.clientName;
      return {
        channel: 'email' as const, to: r.email, recipientKind: r.kind, partyId: r.kind === 'client' ? head.clientId : null, purpose: reminder ? 'artwork_reminder' : 'artwork_link',
        link: { kind: 'artwork' as const, linkPath: r.linkPath }, skip: url ? null : NO_URL, attachments: this.logo(profile),
        content: reminder
          ? T.artworkReminder(this.x(profile), { aw, reminderNo: Number(p.reminderNo), recipientName, url: url ?? '' })
          : T.artworkLink(this.x(profile), { aw, recipientName, url: url ?? '', viewer: r.kind === 'viewer' }),
      };
    });
    if (!reminder) {
      const content = T.artworkSentInternal(this.x(profile), { aw, recipients: p.recipients.map((r) => r.email), driveLinks: Array.isArray(p.driveLinks) ? p.driveLinks.map(String) : [] });
      planned.push(...this.internal(await this.alerts(ctx, head.companyId, 'artwork'), 'artwork_sent_alert', content, this.logo(profile)));
    }
    await this.outbound.queue(ctx, e, head.companyId, planned);
  }

  private async artworkDecision(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { decision: string; email: string; clientName?: string | null; notes?: string | null; marks?: number; confirmTo?: string | null };
    const head = await this.artworkHead(ctx, e.docId as string);
    const profile = await this.profiles.of(ctx, head.companyId);
    // The order's figures (client and product) for the subject, as the ArtWork shows them
    const [o] = await ctx.tx.select({ artworkNumber: ordersReceived.artworkNumber }).from(ordersReceived).where(eq(ordersReceived.id, head.orderId));
    const names = await this.orderNames(ctx, head.orderId);
    const aw: T.ArtworkFacts = { number: String(p.number), artworkNumber: o?.artworkNumber ?? null, productName: names.productName, clientName: names.clientName, version: Number(p.version) || 1 };
    const planned = this.internal(await this.alerts(ctx, head.companyId, 'artwork'), 'artwork_decision_alert',
      T.artworkDecisionInternal(this.x(profile), { aw, decision: p.decision, notes: p.notes ?? null, by: p.email, signature: p.clientName ?? null, marks: Number(p.marks) || 0 }), this.logo(profile));
    if (p.confirmTo) {
      planned.push({ channel: 'email', to: p.confirmTo, recipientKind: 'client', partyId: head.clientId, purpose: 'artwork_decision_copy', attachments: this.logo(profile),
        content: T.artworkDecisionConfirmation(this.x(profile), { aw, decision: p.decision, notes: p.notes ?? null, recipientName: aw.clientName }) });
    }
    await this.outbound.queue(ctx, e, head.companyId, planned);
  }

  private async orderNames(ctx: Ctx, orderId: string): Promise<{ clientName: string; productName: string }> {
    const res = await ctx.tx.execute<{ client: string | null; product: string | null }>(sql`
      select c.name as client, p.name as product from orders_received o
      left join clients c on c.id = o.client_id left join products p on p.id = o.product_id where o.id = ${orderId}`);
    return { clientName: res.rows[0]?.client || 'Client', productName: res.rows[0]?.product || 'Artwork' };
  }

  // ------------------------------------------------------------------ process steps

  private async stepHead(ctx: Ctx, id: string, round?: number) {
    const [st] = await ctx.tx.select({ companyId: processSteps.companyId, kind: processSteps.kind, designerId: processSteps.designerId, supplierId: processSteps.supplierId }).from(processSteps).where(eq(processSteps.id, id));
    const rounds = await ctx.tx.select({ roundNo: processStepRounds.roundNo, snapshot: processStepRounds.snapshot }).from(processStepRounds).where(eq(processStepRounds.stepId, id)).orderBy(asc(processStepRounds.roundNo));
    const r = rounds.find((x) => x.roundNo === round) ?? rounds[rounds.length - 1];
    const snap = (r?.snapshot ?? {}) as { sheetNumber?: string; rows?: { productName?: string; sobNumber?: string }[] };
    return { ...st, kindLabel: STEP_KINDS[st.kind as StepKind]?.label ?? st.kind, sheetNumber: snap.sheetNumber ?? null, products: (snap.rows ?? []).map((x) => x.productName ?? ''), sobNumbers: (snap.rows ?? []).map((x) => x.sobNumber ?? '') };
  }

  private async stepLinks(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { round: number; vendorName?: string | null; fileName?: string | null; requirements?: string | null; recipients: { email: string; kind: string; linkPath: string }[] };
    const head = await this.stepHead(ctx, e.docId as string, p.round);
    const profile = await this.profiles.of(ctx, head.companyId);
    const step: T.StepFacts = { number: String(p.number), kindLabel: head.kindLabel, sheetNumber: str(p.sheetNumber) ?? head.sheetNumber, products: Array.isArray(p.products) ? p.products.map(String) : head.products, sobNumbers: Array.isArray(p.sobNumbers) ? p.sobNumbers.map(String) : head.sobNumbers };
    const planned: Planned[] = p.recipients.map((r) => {
      const url = this.url(r.linkPath);
      return {
        channel: 'email' as const, to: r.email, recipientKind: r.kind, partyId: r.kind === 'vendor' ? head.supplierId : null, purpose: 'process_step_link',
        link: { kind: 'process_step' as const, linkPath: r.linkPath }, skip: url ? null : NO_URL, attachments: this.logo(profile),
        content: T.processStepLink(this.x(profile), { step, vendorName: (r.kind === 'vendor' && p.vendorName) || 'Sir / Madam', url: url ?? '', fileName: p.fileName ?? null, requirements: p.requirements ?? null }),
      };
    });
    await this.outbound.queue(ctx, e, head.companyId, planned);
  }

  private async stepResponse(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { round: number; email: string; answer: string; message: string };
    const head = await this.stepHead(ctx, e.docId as string, p.round);
    const profile = await this.profiles.of(ctx, head.companyId);
    const designer = await this.user(ctx, head.designerId);
    const to = [...(designer?.email ? [designer.email] : []), ...(await this.alerts(ctx, head.companyId, 'processSteps'))];
    const step: T.StepFacts = { number: String(p.number), kindLabel: head.kindLabel, sheetNumber: head.sheetNumber, products: head.products, sobNumbers: head.sobNumbers };
    await this.outbound.queue(ctx, e, head.companyId, this.internal(to, 'process_step_response_alert', T.processStepResponseInternal(this.x(profile), { step, from: p.email, answer: p.answer, message: p.message }), this.logo(profile)));
  }

  private async stepReview(ctx: Ctx, e: StoredEvent) {
    const p = e.payload as Payload & { round: number; decision: string; comments?: string | null; fileUrl?: string | null; vendorName?: string | null; recipients: { email: string; kind: string }[] };
    const head = await this.stepHead(ctx, e.docId as string, p.round);
    const profile = await this.profiles.of(ctx, head.companyId);
    const step: T.StepFacts = { number: String(p.number), kindLabel: head.kindLabel, sheetNumber: str(p.sheetNumber) ?? head.sheetNumber, products: head.products, sobNumbers: head.sobNumbers };
    const planned: Planned[] = [...new Map(p.recipients.map((r) => [r.email, r])).values()].map((r) => ({
      channel: 'email' as const, to: r.email, recipientKind: r.kind, partyId: r.kind === 'vendor' ? head.supplierId : null, purpose: 'process_step_review', attachments: this.logo(profile),
      content: T.processStepDesignerAction(this.x(profile), { step, vendorName: (r.kind === 'vendor' && p.vendorName) || 'Sir / Madam', decision: p.decision, comments: p.comments ?? null, fileUrl: p.fileUrl ?? null }),
    }));
    await this.outbound.queue(ctx, e, head.companyId, planned);
  }
}
