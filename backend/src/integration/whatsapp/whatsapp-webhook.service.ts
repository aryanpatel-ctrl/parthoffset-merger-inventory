import type { StoredEvent } from '../../core/events/event-dispatcher';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx, DbService } from '../../db/db.service';
import { outboundMessages, outboxEvents, tenants } from '../../db/schema';
import { PO, PoService } from '../../modules/purchasing/po.service';
import { RFQ, RfqService } from '../../modules/purchasing/rfq.service';
import { NOTICE_WHATSAPP_FAILED, PO_ORDER, RFQ_DEADLINE_PURPOSE, RFQ_INVITATION } from '../messaging/outbound.service';
import { RFQ_REMINDER_PURPOSE, RfqReminderService } from '../messaging/rfq-reminders.service';
import {
  deliveryPatch, IncomingMessage, incomingText, PO_WHATSAPP_FAILED, PO_WHATSAPP_REPLY, RFQ_WHATSAPP_FAILED, RFQ_WHATSAPP_REPLY, StatusReport, webhookItems,
} from './whatsapp-webhook';
import { normalizePhone } from './whatsapp-transport';

type Row = typeof outboundMessages.$inferSelect;
/** The RFQ messages whose failed WhatsApp sends the email instead (the current app: invitation, reminder, deadline) */
const NOTICES = ['po_hold_notice', 'po_resume_notice', 'po_hold_reminder', 'po_cancel_notice', 'po_delivery_reminder', 'rfq_withdrawn'];
const RFQ_FALLBACK = [RFQ_INVITATION, RFQ_REMINDER_PURPOSE, RFQ_DEADLINE_PURPOSE];
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * What Meta's webhook delivers (the current app's whatsappMessaging.service.js handleWebhook), once its signature is
 * checked by the controller. One WhatsApp number serves every company of this server, so each item finds the company
 * whose message it is about:
 *  - a delivery report updates the message it names (outbound_messages, by Meta's message id): sent → delivered →
 *    read, or failed with Meta's reason. A WhatsApp-only RFQ message to a supplier still to answer, never emailed, or
 *    a PO never emailed, that failed: emailed instead, once (event RFQ.whatsapp_failed / PO.whatsapp_failed);
 *  - a supplier's message reaches the buyer of the RFQ or PO last sent to that number (event RFQ.whatsapp_reply /
 *    PO.whatsapp_reply: the inbox and an email); nothing is answered from the ERP (no free-form replies). The same
 *    message delivered twice by Meta is told once.
 * One item's failure is logged and never stops the others.
 */
@Injectable()
export class WhatsAppWebhookService {
  private readonly logger = new Logger('WhatsAppWebhook');

  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly rfqs: RfqService,
    private readonly pos: PoService,
    private readonly rfqReminders: RfqReminderService,
  ) {}

  private async activeTenants(): Promise<string[]> {
    return (await this.db.db.select({ id: tenants.id }).from(tenants).where(eq(tenants.status, 1))).map((t) => t.id);
  }

  /** Every report and message of one delivery; answers how many changed something */
  async handle(payload: unknown): Promise<{ statuses: number; replies: number }> {
    const { statuses, messages } = webhookItems(payload);
    const out = { statuses: 0, replies: 0 };
    for (const report of statuses) {
      try {
        if (await this.applyStatus(report)) out.statuses += 1;
      } catch (error) {
        this.logger.error(`WhatsApp delivery report ${String(report?.id)} not applied: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const { message, name } of messages) {
      try {
        if (await this.applyIncoming(message, name)) out.replies += 1;
      } catch (error) {
        this.logger.error(`WhatsApp message ${String(message?.id)} not recorded: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return out;
  }

  /** One delivery report: the message it names moves forward (never back) or is marked failed; not ours: nothing */
  private async applyStatus(report: StatusReport): Promise<boolean> {
    const id = str(report?.id);
    if (!id) return false;
    for (const tenantId of await this.activeTenants()) {
      const done = await this.db.inContext({ tenantId }, async (ctx) => {
        const [row] = await ctx.tx.select().from(outboundMessages)
          .where(and(eq(outboundMessages.channel, 'whatsapp'), eq(outboundMessages.providerMessageId, id))).limit(1).for('update');
        if (!row) return null;
        const patch = deliveryPatch(row, report);
        if (!patch) return false;
        await ctx.tx.update(outboundMessages).set({ ...patch, updatedAt: new Date() }).where(eq(outboundMessages.id, row.id));
        if (patch.status === 'failed') await this.emailInstead(ctx, row);
        return true;
      });
      if (done !== null) return done;
    }
    // Not one of ours (a test message sent from Meta's screen, another server's)
    return false;
  }

  /** A WhatsApp Web message that failed for good: the email instead, by the same rules as a Meta failure */
  async sendFailed(ctx: Ctx, event: StoredEvent): Promise<void> {
    const id = str((event.payload as { messageId?: unknown }).messageId);
    if (!id) return;
    const [row] = await ctx.tx.select().from(outboundMessages).where(eq(outboundMessages.id, id)).limit(1);
    if (row?.status === 'failed' && row.channel === 'whatsapp') await this.emailInstead(ctx, row);
  }

  /**
   * A WhatsApp message Meta could not deliver, sent only there: the email instead, once (this runs only when the
   * message turns failed). RFQ: its RFQ, reminder or new deadline to a supplier still asked that has not answered,
   * never emailed the RFQ, while the RFQ waits for quotes (the full RFQ email with the same live link). PO: the order
   * itself, never emailed, while the PO is sent and not on hold
   */
  private async emailInstead(ctx: Ctx, row: Row) {
    if (!row.docId || !row.partyId) return;
    const emailed = async (purpose: string) => (await ctx.tx.select({ id: outboundMessages.id }).from(outboundMessages)
      .where(and(eq(outboundMessages.docId, row.docId as string), eq(outboundMessages.partyId, row.partyId as string), eq(outboundMessages.channel, 'email'), eq(outboundMessages.purpose, purpose), inArray(outboundMessages.status, ['sent', 'queued'])))
      .limit(1)).length > 0;
    if (row.docType === RFQ && RFQ_FALLBACK.includes(row.purpose)) {
      const rfq = await this.rfqs.get(ctx, row.docId);
      const s = rfq.suppliers.find((x) => x.supplierId === row.partyId);
      if (rfq.status !== 'sent' || s?.status !== 'invited' || s.response !== 'pending' || (await emailed(RFQ_INVITATION))) return;
      const linkPath = await this.rfqReminders.liveLink(ctx, rfq.id, s.supplierId);
      if (!linkPath) return;
      await this.outbox.publish(ctx, { type: RFQ_WHATSAPP_FAILED, docType: RFQ, docId: rfq.id, payload: { number: rfq.number, supplierId: s.supplierId, linkPath, failedMessageId: row.id } });
    }
    // A hold, resume, reminder, cancel or withdrawal: the same notice by email, unless it went by email too
    if (NOTICES.includes(row.purpose) && row.eventId) {
      const [mailed] = await ctx.tx.select({ id: outboundMessages.id }).from(outboundMessages)
        .where(and(eq(outboundMessages.eventId, row.eventId), eq(outboundMessages.partyId, row.partyId), eq(outboundMessages.channel, 'email'), eq(outboundMessages.purpose, row.purpose), inArray(outboundMessages.status, ['sent', 'queued']))).limit(1);
      if (!mailed) await this.outbox.publish(ctx, { type: NOTICE_WHATSAPP_FAILED, docType: row.docType ?? undefined, docId: row.docId, payload: { eventId: row.eventId, failedMessageId: row.id } });
      return;
    }
    if (row.docType === PO && row.purpose === PO_ORDER) {
      const po = await this.pos.get(ctx, row.docId);
      if (po.status !== 'sent' || po.onHold || (await emailed(PO_ORDER))) return;
      await this.outbox.publish(ctx, { type: PO_WHATSAPP_FAILED, docType: PO, docId: po.id, payload: { number: po.number, via: 'email', cc: [], note: null, failedMessageId: row.id } });
    }
  }

  /**
   * A supplier's message: the RFQ or PO last sent on WhatsApp to that number (any company of this server), its buyer
   * told with what it wrote. An unknown number, or the same message again: nothing
   */
  private async applyIncoming(message: IncomingMessage, name: string | null): Promise<boolean> {
    const from = normalizePhone(message?.from);
    if (!from) return false;
    let latest: { tenantId: string; row: Row } | null = null;
    for (const tenantId of await this.activeTenants()) {
      const [row] = await this.db.inContext({ tenantId }, (ctx) => ctx.tx.select().from(outboundMessages)
        .where(and(eq(outboundMessages.channel, 'whatsapp'), eq(outboundMessages.recipient, from), inArray(outboundMessages.status, ['sent', 'failed']), inArray(outboundMessages.docType, [RFQ, PO])))
        .orderBy(desc(outboundMessages.createdAt)).limit(1));
      if (row?.docId && (!latest || row.createdAt.getTime() > latest.row.createdAt.getTime())) latest = { tenantId, row };
    }
    if (!latest) {
      this.logger.log(`A WhatsApp message from a number no RFQ or PO was sent to (${from}): not recorded`);
      return false;
    }
    const { tenantId, row } = latest;
    const messageId = str(message.id);
    const text = incomingText(message);
    return this.db.inContext({ tenantId }, async (ctx) => {
      const type = row.docType === RFQ ? RFQ_WHATSAPP_REPLY : PO_WHATSAPP_REPLY;
      if (messageId) {
        // Meta may deliver the same message again (a slow answer, a retry): told once
        await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`whatsapp-in:${messageId}`}))`);
        const [seen] = await ctx.tx.select({ id: outboxEvents.id }).from(outboxEvents)
          .where(and(inArray(outboxEvents.type, [RFQ_WHATSAPP_REPLY, PO_WHATSAPP_REPLY]), sql`${outboxEvents.payload}->>'messageId' = ${messageId}`)).limit(1);
        if (seen) return false;
      }
      let number: string;
      let supplierName: string;
      if (row.docType === RFQ) {
        const rfq = await this.rfqs.get(ctx, row.docId as string);
        number = rfq.number;
        supplierName = rfq.suppliers.find((s) => s.supplierId === row.partyId)?.name ?? name ?? from;
      } else {
        const po = await this.pos.get(ctx, row.docId as string);
        number = po.label;
        supplierName = str(po.supplierSnapshot?.name) ?? po.supplierName;
      }
      await this.outbox.publish(ctx, {
        type, docType: row.docType as string, docId: row.docId as string,
        payload: { number, supplierId: row.partyId, supplierName, name: name ?? from, from, text, messageId, notifyInternal: true },
      });
      return true;
    });
  }
}
