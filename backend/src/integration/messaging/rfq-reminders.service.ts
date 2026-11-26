import { SettingsService } from '../../core/settings/settings.service';
import { RFQ_AUTO_REMINDER, RfqAutoReminderSetting } from '../integration-settings';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { hashOf } from '../../core/links/secrets';
import { Ctx } from '../../db/db.service';
import { companies, outboundMessages, outboxEvents, rfqSupplierLinks, scheduledReminders } from '../../db/schema';
import { endOfLocalDay } from '../../common/local-dates';
import { RFQ, RFQ_QUOTE_LINK, RfqService } from '../../modules/purchasing/rfq.service';
import { OutboundService, RFQ_INVITATION } from './outbound.service';

/** The integration module's own event: remind these suppliers of an RFQ (by hand, or the automatic round) */
export const RFQ_REMINDER = 'RFQ.reminder';
export const RFQ_REMINDER_PURPOSE = 'rfq_reminder';

/** A reminder by hand to the same supplier is refused within this time (double clicks, impatient retries) */
export const MANUAL_REMINDER_GAP_MS = 10 * 60 * 1000;
/**
 * The automatic reminder: once, in the last hours before the deadline, to suppliers reached long enough before (the
 * setting rfq.auto_reminder: 24 and 12 hours to start)
 */
const HOUR_MS = 60 * 60 * 1000;

export interface ReminderTarget { supplierId: string; linkPath: string }
export interface ReminderPayload { number: string; automatic: boolean; reminders: ReminderTarget[] }

type Rfq = Awaited<ReturnType<RfqService['get']>>;

/**
 * Reminders to the suppliers of an RFQ that have not answered (the current app's rfqCommunication sendReminders and
 * runAutoReminders). Each goes where the supplier was reached (email and / or WhatsApp), with the supplier's own quote
 * link as it was sent (still live: never a new one, so the link in the first email keeps working). By hand: a
 * supplier never reached gets the full RFQ email instead. The automatic one: once per RFQ and deadline, claimed in
 * scheduled_reminders first (two servers never send it twice); a new deadline may have its own.
 */
@Injectable()
export class RfqReminderService {
  constructor(
    private readonly rfqs: RfqService,
    private readonly outbox: OutboxService,
    private readonly outbound: OutboundService,
    private readonly settings: SettingsService,
  ) {}

  /** The tenant's automatic reminder timing, in milliseconds */
  private async timing(ctx: Ctx) {
    const { value } = await this.settings.get<RfqAutoReminderSetting>(ctx, RFQ_AUTO_REMINDER);
    return { window: (value?.hoursBefore ?? 24) * HOUR_MS, minAge: (value?.minHoursAfterInvite ?? 12) * HOUR_MS };
  }

  /**
   * The supplier's quote link as it was last sent, while it still works (null: stopped, replaced or expired). The raw
   * link is only in the event that announced it (RFQ.quote_link); its message row points at that event.
   */
  async liveLink(ctx: Ctx, rfqId: string, supplierId: string, now = new Date()): Promise<string | null> {
    const [m] = await ctx.tx.select({ eventId: outboundMessages.eventId }).from(outboundMessages)
      .where(and(eq(outboundMessages.docId, rfqId), eq(outboundMessages.partyId, supplierId), eq(outboundMessages.purpose, RFQ_INVITATION), eq(outboundMessages.eventType, RFQ_QUOTE_LINK)))
      .orderBy(desc(outboundMessages.createdAt)).limit(1);
    if (!m) return null;
    const [e] = await ctx.tx.select({ payload: outboxEvents.payload }).from(outboxEvents).where(eq(outboxEvents.id, m.eventId)).limit(1);
    const linkPath = (e?.payload as { linkPath?: unknown } | undefined)?.linkPath;
    if (typeof linkPath !== 'string') return null;
    const token = linkPath.split('/').filter(Boolean).pop() as string;
    const [l] = await ctx.tx.select({ expiresAt: rfqSupplierLinks.expiresAt }).from(rfqSupplierLinks)
      .where(and(eq(rfqSupplierLinks.tokenHash, hashOf(token)), eq(rfqSupplierLinks.rfqId, rfqId), eq(rfqSupplierLinks.supplierId, supplierId), isNull(rfqSupplierLinks.revokedAt))).limit(1);
    return l && l.expiresAt.getTime() > now.getTime() ? linkPath : null;
  }

  private async deadlineOf(ctx: Ctx, rfq: Pick<Rfq, 'companyId' | 'quoteDeadline'>): Promise<Date | null> {
    if (!rfq.quoteDeadline) return null;
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, rfq.companyId));
    return endOfLocalDay(rfq.quoteDeadline, c.timeZone);
  }

  /** The supplier's latest reminder (sent or going out) */
  private async lastReminder(ctx: Ctx, rfqId: string, supplierId: string): Promise<Date | null> {
    const [r] = await ctx.tx.select({ at: outboundMessages.createdAt }).from(outboundMessages)
      .where(and(eq(outboundMessages.docId, rfqId), eq(outboundMessages.partyId, supplierId), eq(outboundMessages.purpose, RFQ_REMINDER_PURPOSE), inArray(outboundMessages.status, ['sent', 'queued'])))
      .orderBy(desc(outboundMessages.createdAt)).limit(1);
    return r?.at ?? null;
  }

  /**
   * Reminds the suppliers that have not answered (the given ones, else all), by hand (rfq_send): only while the RFQ
   * waits for quotes and before its deadline. Answers who is reminded and why the others are not
   */
  async remind(ctx: Ctx, who: Principal, rfqId: string, input: { supplierIds?: unknown }) {
    const rfq = await this.rfqs.get(ctx, rfqId);
    assertCan(who, 'rfq_send', { companyId: rfq.companyId, plantId: rfq.plantId }, `remind the suppliers of ${rfq.number}`);
    const emailOff = this.outbound.emailOff();
    if (emailOff && (await this.outbound.whatsappOff(ctx))) throw new DomainError(emailOff, 409);
    if (rfq.status !== 'sent') throw new DomainError(`${rfq.number} is ${rfq.status.replace(/_/g, ' ')}: reminders go only while it waits for quotations`, 409);
    const deadline = await this.deadlineOf(ctx, rfq);
    if (!deadline || deadline.getTime() < Date.now()) throw new DomainError('The response deadline has passed. Extend the deadline first.', 409);
    let wanted: string[] | null = null;
    if (input.supplierIds !== undefined && input.supplierIds !== null) {
      if (!Array.isArray(input.supplierIds) || input.supplierIds.some((id) => typeof id !== 'string') || input.supplierIds.length > 100) throw new DomainError('supplierIds is a list of suppliers on the RFQ (at most 100)', 422);
      wanted = input.supplierIds.length ? input.supplierIds as string[] : null;
    }
    const targets = rfq.suppliers.filter((s) => (!wanted || wanted.includes(s.supplierId)) && s.status === 'invited' && s.response === 'pending');
    if (!targets.length) throw new DomainError('Every selected supplier has already responded', 409);
    const now = Date.now();
    const results: { supplierId: string; supplierName: string; queued: boolean; error?: string }[] = [];
    const reminders: ReminderTarget[] = [];
    for (const s of targets) {
      const last = await this.lastReminder(ctx, rfqId, s.supplierId);
      if (last && now - last.getTime() < MANUAL_REMINDER_GAP_MS) {
        results.push({ supplierId: s.supplierId, supplierName: s.name, queued: false, error: 'A reminder was sent a few minutes ago' });
        continue;
      }
      const linkPath = await this.liveLink(ctx, rfqId, s.supplierId);
      if (!linkPath) {
        results.push({ supplierId: s.supplierId, supplierName: s.name, queued: false, error: 'Its quote link does not work any more: send it the link again' });
        continue;
      }
      reminders.push({ supplierId: s.supplierId, linkPath });
      results.push({ supplierId: s.supplierId, supplierName: s.name, queued: true });
    }
    if (reminders.length) await this.publish(ctx, rfq, false, reminders);
    return { rfq: rfq.number, results, queued: reminders.length, refused: results.length - reminders.length };
  }

  private async publish(ctx: Ctx, rfq: Pick<Rfq, 'id' | 'number'>, automatic: boolean, reminders: ReminderTarget[]): Promise<string> {
    const payload: ReminderPayload = { number: rfq.number, automatic, reminders };
    return this.outbox.publish(ctx, { type: RFQ_REMINDER, docType: RFQ, docId: rfq.id, payload: payload as unknown as Record<string, unknown> });
  }

  /** The RFQs of this tenant that may need their automatic reminder now (deadline within 24 hours, waiting for quotes) */
  async autoCandidates(ctx: Ctx, now: Date): Promise<string[]> {
    const { window } = await this.timing(ctx);
    if (window <= 0) return [];
    const res = await ctx.tx.execute<{ id: string; quote_deadline: string; time_zone: string }>(sql`
      select r.id, r.quote_deadline::text as quote_deadline, c.time_zone from rfqs r
      join documents d on d.id = r.id join companies c on c.id = r.company_id
      where d.status = 'sent' and r.quote_deadline between (${now.toISOString()}::timestamptz - interval '2 days')::date and (${now.toISOString()}::timestamptz + interval '3 days')::date`);
    return res.rows.filter((r) => {
      const at = endOfLocalDay(r.quote_deadline, r.time_zone).getTime();
      return at > now.getTime() && at <= now.getTime() + window;
    }).map((r) => r.id);
  }

  /**
   * One RFQ's automatic reminder (the scheduler's): the suppliers that have not answered, were reached at least 12
   * hours ago and had no reminder in the last 12 hours. Only an RFQ with someone due uses up its one reminder for the
   * deadline (one whose suppliers were reached too recently is looked at again on a later run). Answers whether it
   * was sent (claimed here; false: nobody due, or another run had it)
   */
  async autoRemind(ctx: Ctx, rfqId: string, now: Date): Promise<boolean> {
    await ctx.tx.execute(sql`select id from documents where id = ${rfqId} for update`);
    const rfq = await this.rfqs.get(ctx, rfqId);
    if (rfq.status !== 'sent' || !rfq.quoteDeadline) return false;
    const [done] = await ctx.tx.select({ at: scheduledReminders.claimedAt }).from(scheduledReminders)
      .where(and(eq(scheduledReminders.kind, 'rfq_auto'), eq(scheduledReminders.docId, rfqId), eq(scheduledReminders.cycle, rfq.quoteDeadline))).limit(1);
    if (done) return false;
    const oldEnough = new Date(now.getTime() - (await this.timing(ctx)).minAge);
    const due: ReminderTarget[] = [];
    for (const s of rfq.suppliers.filter((x) => x.status === 'invited' && x.response === 'pending')) {
      const [reached] = await ctx.tx.select({ id: outboundMessages.id }).from(outboundMessages)
        .where(and(eq(outboundMessages.docId, rfqId), eq(outboundMessages.partyId, s.supplierId), eq(outboundMessages.purpose, RFQ_INVITATION), eq(outboundMessages.status, 'sent'), lte(outboundMessages.sentAt, oldEnough))).limit(1);
      if (!reached) continue;
      const [recent] = await ctx.tx.select({ id: outboundMessages.id }).from(outboundMessages)
        .where(and(eq(outboundMessages.docId, rfqId), eq(outboundMessages.partyId, s.supplierId), eq(outboundMessages.purpose, RFQ_REMINDER_PURPOSE), inArray(outboundMessages.status, ['sent', 'queued']), gte(outboundMessages.createdAt, oldEnough))).limit(1);
      if (recent) continue;
      const linkPath = await this.liveLink(ctx, rfqId, s.supplierId, now);
      if (linkPath) due.push({ supplierId: s.supplierId, linkPath });
    }
    if (!due.length) return false;
    const [claim] = await ctx.tx.insert(scheduledReminders).values({ tenantId: ctx.tenantId, kind: 'rfq_auto', docId: rfqId, cycle: rfq.quoteDeadline, reminderNo: 1, claimedAt: now })
      .onConflictDoNothing().returning({ docId: scheduledReminders.docId });
    if (!claim) return false;
    const eventId = await this.publish(ctx, rfq, true, due);
    await ctx.tx.update(scheduledReminders).set({ eventId }).where(and(eq(scheduledReminders.kind, 'rfq_auto'), eq(scheduledReminders.docId, rfqId), eq(scheduledReminders.cycle, rfq.quoteDeadline), eq(scheduledReminders.reminderNo, 1)));
    return true;
  }
}
