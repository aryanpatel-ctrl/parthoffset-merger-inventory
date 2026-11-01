import { Get, Param, Patch, Query } from '@nestjs/common';
import { readOnly } from '../../common/read-only';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, SignedIn } from '../../modules/auth/auth.guard';
import { Principal } from '../../modules/auth/auth.service';
import { NotificationsService } from '../../modules/notifications/notifications.service';
import { notifications } from '../../db/schema';
import { CompatController, oldOk } from '../compat-http';
import { platformId } from '../compat-ids';
import { collectPages, mongoIds } from '../compat-shapes';

type Row = {
  id: string; type: string; message: string; isRead: boolean; readAt: Date | null; createdBy: string | null; recipientUserId: string | null; recipientName: string | null;
  createdAt: Date; docType: string | null; docId: string | null; number: string | null; productName: string | null;
};

/** A notification as the current app's model (main:backend/modules/notification/models/notification.model.js) */
const oldNotification = (r: Row) => mongoIds({
  id: r.id,
  type: r.type,
  message: r.message,
  isRead: r.isRead,
  createdBy: r.createdBy ?? 'System',
  recipientUserId: r.recipientUserId ? { _id: r.recipientUserId, name: r.recipientName } : null,
  // An ArtWork's notification names its ArtWork (the current app populates artWorkId)
  artWorkId: r.docType === 'AW' && r.docId ? { _id: r.docId, artWorkNo: r.number, productName: r.productName } : null,
  docType: r.docType,
  docId: r.docId,
  createdAt: r.createdAt,
  updatedAt: r.readAt ?? r.createdAt,
});

/**
 * The bell and the Notifications screen, as the current app's /admin/notification routes (the app shell asks
 * GET /notification?unreadOnly=true on every page): the signed-in user's own inbox, a Super Admin's as the platform
 * decides it (NotificationsService). The current app answers its list as a plain array (data: [...]), not a page.
 */
@CompatController('notification')
export class CompatNotificationsController {
  constructor(private readonly db: DbService, private readonly inbox: NotificationsService) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>, { read = false } = {}) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(read ? await readOnly(ctx) : ctx));
  }

  @Get()
  @SignedIn()
  async list(@Auth() who: Principal, @Query() query: { userFilter?: string; unreadOnly?: string; page?: string; limit?: string }) {
    const page = await this.run(who, (ctx) => collectPages<Row>({ page: query.page, limit: query.limit ?? 500 }, (p, limit) => this.inbox.list(ctx, who, { ...query, page: String(p), limit: String(limit) })), { read: true });
    return oldOk('Notifications fetched successfully', page.data.map(oldNotification));
  }

  @Patch('read-all')
  @SignedIn()
  async markAllRead(@Auth() who: Principal) {
    return oldOk('All notifications marked as read', await this.run(who, (ctx) => this.inbox.markAllRead(ctx, who)));
  }

  @Patch(':id/read')
  @SignedIn()
  async markRead(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Notification marked as read', mongoIds(await this.run(who, async (ctx) => this.inbox.markRead(ctx, who, await platformId(ctx.tx, notifications, id, 'Notification not found')))));
  }
}
