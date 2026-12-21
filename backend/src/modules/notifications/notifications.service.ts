import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, parsePaging } from '../../common/paging';
import { Principal, scopesFor } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { EventDispatcher, StoredEvent } from '../../core/events/event-dispatcher';
import { Ctx } from '../../db/db.service';
import { artworks, artworkVersions, documents, notifications, processSteps, processStepRounds, users } from '../../db/schema';
import { poBuyerOf } from '../purchasing/po.service';
import { idOf } from '../../common/fields';
import { KINDS, NotificationRule, Recipient, RULES } from './domain/notification-rules';

const ACTIVE = 1;

/** Everyone's notifications and the ones addressed to no one (owner 2026-11-30: a right, was the Super Admin's) */
export const NOTIFICATION_READ_ALL = 'notification_read_all';

/**
 * The in-app inbox (the current app's Notifications): written only by the handlers of business events (each runs
 * once per event, in the event's transaction) and by "mark read". Everyone reads and marks their own; a holder of
 * notification_read_all for the whole tenant (every Super Admin holds it) sees everyone's (the unaddressed ones too),
 * may narrow it to one user's (the current app's user filter) and marks read one they see. Their own are theirs and
 * the ones addressed to no one: their unread badge counts those, and their "mark all read" marks those (owner
 * decisions 2026-10-30 and 2026-10-31); never another user's. Reading never writes.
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
    // Whoever holds a right (payload.right) at the document's plant: a role with it (or all rights) given for the whole
    // company, that company or that plant
    if (to === 'right_holders') {
      const right = typeof event.payload.right === 'string' ? event.payload.right : null;
      if (!right) return [];
      const [d] = await ctx.tx.select({ companyId: documents.companyId, plantId: documents.plantId }).from(documents).where(eq(documents.id, event.docId)).limit(1);
      const rows = (await ctx.tx.execute<{ user_id: string }>(sql`
        select distinct ur.user_id from user_roles ur join roles r on r.id = ur.role_id join users u on u.id = ur.user_id
        where r.status = 1 and u.status = 1 and (r.all_rights is false) and ${right} = any(r.permissions)
          and (ur.company_id is null or ur.company_id = ${d?.companyId ?? null}) and (ur.plant_id is null or ur.plant_id = ${d?.plantId ?? null})
        order by ur.user_id limit 50`)).rows;
      return rows.map((r) => r.user_id);
    }
    // A PO's buyer (the RFQ's sender when it came from one, else its maker); any other document's maker
    if (to === 'po_buyer') return this.active(ctx, [await poBuyerOf(ctx, event.docId)]);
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

  /** Holds notification_read_all for the whole tenant (a notification belongs to no company or plant) */
  private readsAll(who: Principal): boolean {
    return scopesFor(who, NOTIFICATION_READ_ALL) === 'all';
  }

  /** The rows a user sees and may mark read one at a time: their own; with notification_read_all everyone's */
  private visible(who: Principal) {
    return this.readsAll(who) ? undefined : eq(notifications.userId, who.userId);
  }

  /**
   * The caller's own: addressed to them; with notification_read_all also the ones addressed to no one (owner decision
   * 2026-10-31), never another user's
   */
  private own(who: Principal) {
    return this.readsAll(who) ? or(eq(notifications.userId, who.userId), isNull(notifications.userId)) : eq(notifications.userId, who.userId);
  }

  /**
   * The inbox, newest first: the caller's own; a Super Admin's everyone's (all=true says the same), or one user's
   * (userId, or the current app's userFilter). Filters: unread only, the kind (type), the document type
   */
  async list(ctx: Ctx, who: Principal, query: { userId?: string; userFilter?: string; all?: string; unreadOnly?: string; type?: string; docType?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const asked = query.userId || query.userFilter;
    const userId = asked ? idOf(asked, 'user') : undefined;
    const others = (userId && userId !== who.userId) || query.all === 'true';
    if (others && !this.readsAll(who)) throw new DomainError(`Other users' notifications need the right to see everyone's notifications (${NOTIFICATION_READ_ALL})`, 403);
    if (query.type && !(KINDS as readonly string[]).includes(query.type)) throw new DomainError(`The type is one of: ${KINDS.join(', ')}`, 422);
    const where = and(
      userId ? eq(notifications.userId, userId) : query.all === 'true' ? undefined : this.visible(who),
      query.unreadOnly === 'true' ? isNull(notifications.readAt) : undefined,
      query.type ? eq(notifications.kind, query.type) : undefined,
      query.docType ? eq(notifications.docType, query.docType) : undefined,
    );
    const rows = await ctx.tx.select({
      id: notifications.id, type: notifications.kind, message: notifications.message, readAt: notifications.readAt, createdBy: notifications.actor,
      recipientUserId: notifications.userId, recipientName: users.name, createdAt: notifications.createdAt, eventType: notifications.eventType,
      docType: notifications.docType, docId: notifications.docId, number: notifications.docNumber,
      // An ArtWork's product (the current app's list shows it): its order's
      productName: sql<string | null>`case when ${notifications.docType} = 'AW' then (select p.name from artworks a join orders_received o on o.id = a.order_id join products p on p.id = o.product_id where a.id = ${qualified(notifications.docId)}) end`,
    }).from(notifications).leftJoin(users, eq(users.id, notifications.userId)).where(where)
      .orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(notifications).where(where);
    return paged(rows.map((r) => ({ ...r, isRead: r.readAt !== null })), total, paging);
  }

  /**
   * How many of the caller's own are unread (the bell): a Super Admin's own and the Super Admins' (nobody named), not
   * everyone's they may list (owner decision 2026-10-31)
   */
  async unreadCount(ctx: Ctx, who: Principal) {
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(this.own(who), isNull(notifications.readAt)));
    return { unread: n };
  }

  /** One the caller sees marked read (once: marking it again changes nothing); another user's is not found */
  async markRead(ctx: Ctx, who: Principal, id: string) {
    await ctx.tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), this.visible(who), isNull(notifications.readAt)));
    const [row] = await ctx.tx.select({ id: notifications.id, readAt: notifications.readAt }).from(notifications).where(and(eq(notifications.id, id), this.visible(who))).limit(1);
    if (!row) throw new DomainError('Notification not found', 404);
    return { id: row.id, isRead: true, readAt: row.readAt };
  }

  /**
   * The caller's own marked read (owner decisions 2026-10-30 and 2026-10-31): never another user's (the current app
   * marks every user's, whoever asks); a Super Admin's own include the ones addressed to the Super Admins (nobody
   * named). A Super Admin still sees everyone's and marks one of them read by itself
   */
  async markAllRead(ctx: Ctx, who: Principal) {
    const done = await ctx.tx.update(notifications).set({ readAt: new Date() }).where(and(this.own(who), isNull(notifications.readAt))).returning({ id: notifications.id });
    return { marked: done.length };
  }
}
