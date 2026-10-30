import { Controller, Get, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, SignedIn } from '../auth/auth.guard';
import { NotificationsService } from './notifications.service';

/**
 * The signed-in user's notifications (the current app's paths): one's own inbox needs no right (as the current app,
 * and as the approvals inbox); a Super Admin's view of everyone's is the service's. Reading runs in a read-only
 * transaction: only "mark read" writes
 */
@Controller('admin/notification')
export class NotificationsController {
  constructor(private readonly db: DbService, private readonly inbox: NotificationsService) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>, { read = false } = {}) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(read ? await readOnly(ctx) : ctx));
  }

  @Get()
  @SignedIn()
  async list(@Auth() who: Principal, @Query() query: { userId?: string; userFilter?: string; all?: string; unreadOnly?: string; type?: string; docType?: string; page?: string; limit?: string }) {
    return ok('Notifications fetched successfully', await this.run(who, (ctx) => this.inbox.list(ctx, who, query), { read: true }));
  }

  @Get('unread-count')
  @SignedIn()
  async unread(@Auth() who: Principal) {
    return ok('Unread notifications', await this.run(who, (ctx) => this.inbox.unreadCount(ctx, who), { read: true }));
  }

  @Patch('read-all')
  @SignedIn()
  async markAllRead(@Auth() who: Principal) {
    return ok('All notifications marked as read', await this.run(who, (ctx) => this.inbox.markAllRead(ctx, who)));
  }

  @Patch(':id/read')
  @SignedIn()
  async markRead(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Notification marked as read', await this.run(who, (ctx) => this.inbox.markRead(ctx, who, id)));
  }
}
