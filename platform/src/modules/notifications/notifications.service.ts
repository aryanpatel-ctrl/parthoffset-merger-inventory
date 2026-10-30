import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { EventDispatcher, StoredEvent } from '../../core/events/event-dispatcher';
import { Ctx } from '../../db/db.service';
import { artworks, artworkVersions, documents, notifications, processSteps, processStepRounds, users } from '../../db/schema';
import { idOf } from '../masters/domain/fields';
import { KINDS, NotificationRule, Recipient, RULES } from './domain/notification-rules';

const ACTIVE = 1;

/**
 * The in-app inbox (the current app's Notifications): written only by the handlers of business events (each runs
 * once per event, in the event's transaction) and by "mark read". Everyone reads their own; a Super Admin also the
 * ones nobody could be named for, and may look at another user's or everyone's (the current app's user filter),
 * marking read only their own and the unaddressed ones. Reading never writes.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly events: EventDispatcher) {}

  /** Each rule's event feeds the inbox (one handler per event type) */
  register(): void {
    for (const rule of RULES) this.events.on(rule.event, `notifications.inbox.${rule.event}`, (ctx, event) => this.fromEvent(ctx, rule, event));
  }

  /** Active users only: a notification for an inactive one goes to the Super Admins instead */
  private async active(ctx: Ctx, ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return [];
    const rows = await ctx.tx.select({ id: users.id }).from(users).where(and(inArray(users.id, wanted), eq(users.status, ACTIVE)));
    return wanted.filter((id) => rows.some((r) => r.id === id));
  }

  /** Who the event's notification is for (by its rule): the version's / ArtWork's designer, the step's designer, the document's maker */
  private async recipients(ctx: Ctx, to: Recipient, event: StoredEvent): Promise<string[]> {
    if (!event.docId) return [];
    if (to === 'artwork_designer') {
      const versionId = typeof event.payload.versionId === 'string' ? event.payload.versionId : null;
      const [v] = versionId ? await ctx.tx.select({ designerId: artworkVersions.designerId, createdBy: artworkVersions.createdBy }).from(artworkVersions).where(eq(artworkVersions.id, versionId)).limit(1) : [];
      const [a] = await ctx.tx.select({ designerId: artworks.designerId }).from(artworks).where(eq(artworks.id, event.docId)).limit(1);
      // The first that is an active user: the version's designer, the ArtWork's, who sent the version
      for (const candidate of [v?.designerId, a?.designerId, v?.createdBy]) {
        const [found] = await this.active(ctx, [candidate]);
        if (found) return [found];
      }
      return [];
    }
    if (to === 'step_designer') {
      const [s] = await ctx.tx.select({ designerId: processSteps.designerId, round: processSteps.currentRound }).from(processSteps).where(eq(processSteps.id, event.docId)).limit(1);
      if (!s) return [];
      const [r] = await ctx.tx.select({ sentBy: processStepRounds.sentBy }).from(processStepRounds).where(and(eq(processStepRounds.stepId, event.docId), eq(processStepRounds.roundNo, s.round))).limit(1);
      for (const candidate of [s.designerId, r?.sentBy]) {
        const [found] = await this.active(ctx, [candidate]);
        if (found) return [found];
      }
      return [];
    }
    const [d] = await ctx.tx.select({ createdBy: documents.createdBy }).from(documents).where(eq(documents.id, event.docId)).limit(1);
    return this.active(ctx, [d?.createdBy]);
  }

  /** An event's notifications, one per recipient (none named: one for the Super Admins); never twice for one event */
  async fromEvent(ctx: Ctx, rule: NotificationRule, event: StoredEvent): Promise<void> {
    const built = rule.build(event.payload ?? {});
    if (!built) return;
    const to = await this.recipients(ctx, rule.to, event);
    const [doc] = event.docId ? await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, event.docId)).limit(1) : [];
    const number = doc?.number ?? (typeof event.payload.number === 'string' ? event.payload.number : null);
    await ctx.tx.insert(notifications).values((to.length ? to : [null]).map((userId) => ({
      tenantId: ctx.tenantId, userId, eventId: event.id, eventType: event.type, kind: built.kind, message: built.message.slice(0, 2000), actor: built.actor?.slice(0, 300) ?? null,
      docType: event.docType, docId: doc ? event.docId : null, docNumber: number,
    }))).onConflictDoNothing();
  }

  /** The rows a user may mark read: their own, and for a Super Admin the unaddressed ones */
  private mine(who: Principal) {
    return who.superAdmin ? or(eq(notifications.userId, who.userId), isNull(notifications.userId)) : eq(notifications.userId, who.userId);
  }

  /**
   * The inbox, newest first: the caller's own (a Super Admin's with the unaddressed ones); a Super Admin may ask for
   * one user's (userId) or everyone's (all=true). Filters: unread only, the kind (type), the document type
   */
  async list(ctx: Ctx, who: Principal, query: { userId?: string; all?: string; unreadOnly?: string; type?: string; docType?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const userId = query.userId ? idOf(query.userId, 'user') : undefined;
    const others = (userId && userId !== who.userId) || query.all === 'true';
    if (others && !who.superAdmin) throw new DomainError('Only a Super Admin sees other users\' notifications', 403);
    if (query.type && !(KINDS as readonly string[]).includes(query.type)) throw new DomainError(`The type is one of: ${KINDS.join(', ')}`, 422);
    const where = and(
      query.all === 'true' ? undefined : userId && userId !== who.userId ? eq(notifications.userId, userId) : this.mine(who),
      query.unreadOnly === 'true' ? isNull(notifications.readAt) : undefined,
      query.type ? eq(notifications.kind, query.type) : undefined,
      query.docType ? eq(notifications.docType, query.docType) : undefined,
    );
    const rows = await ctx.tx.select({
      id: notifications.id, type: notifications.kind, message: notifications.message, readAt: notifications.readAt, createdBy: notifications.actor,
      recipientUserId: notifications.userId, recipientName: users.name, createdAt: notifications.createdAt, eventType: notifications.eventType,
      docType: notifications.docType, docId: notifications.docId, number: notifications.docNumber,
    }).from(notifications).leftJoin(users, eq(users.id, notifications.userId)).where(where)
      .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(notifications).where(where);
    return paged(rows.map((r) => ({ ...r, isRead: r.readAt !== null })), total, paging);
  }

  /** How many of the caller's are unread (a Super Admin's with the unaddressed ones) */
  async unreadCount(ctx: Ctx, who: Principal) {
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(this.mine(who), isNull(notifications.readAt)));
    return { unread: n };
  }

  /** One of the caller's marked read (once: marking it again changes nothing); another user's is not found */
  async markRead(ctx: Ctx, who: Principal, id: string) {
    await ctx.tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), this.mine(who), isNull(notifications.readAt)));
    const [row] = await ctx.tx.select({ id: notifications.id, readAt: notifications.readAt }).from(notifications).where(and(eq(notifications.id, id), this.mine(who))).limit(1);
    if (!row) throw new DomainError('Notification not found', 404);
    return { id: row.id, isRead: true, readAt: row.readAt };
  }

  /** All of the caller's marked read (never another user's) */
  async markAllRead(ctx: Ctx, who: Principal) {
    const done = await ctx.tx.update(notifications).set({ readAt: new Date() }).where(and(this.mine(who), isNull(notifications.readAt))).returning({ id: notifications.id });
    return { marked: done.length };
  }
}
