import { Get, Param, Query } from '@nestjs/common';
import { readOnly } from '../../common/read-only';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { changeLog, users } from '../../db/schema';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { AuditViewsService } from '../../modules/users/audit-views.service';
import { assertMayAskFor, auditScope, DELETELOGS_READ } from '../../modules/users/domain/audit-views';
import { DomainError } from '../../core/domain-error';
import { CompatController, CompatError, oldOk } from '../compat-http';
import { platformId } from '../compat-ids';
import { collectPages, mongoIds, oldListQuery } from '../compat-shapes';
import { dayOf as localDayOf } from '../inventory/shared';
import { ChangeView, docTypeOfModule, moduleNameOf, oldAuditDetail, oldAuditRow, platformAction } from './admin-shapes';

const NOT_FOUND = 'Audit log not found';

/**
 * A date the current app took (startDate / endDate, a day or an instant) as the platform's day, YYYY-MM-DD: an instant
 * by its local day (the shared dayOf), not its UTC date (an India midnight, 18:30Z, is that day, not the one before)
 */
const dayOf = (value: unknown): string | undefined => localDayOf(value) ?? undefined;

/**
 * The Audit Logs screen, as the current app's /admin/audit-logs routes (main:backend/modules/audit), on the platform's change
 * documents (AuditViewsService), with the platform's rights (the current app checked none): deletelogs_read, your own
 * changes; everyone's with audit_read for the whole tenant (asking for someone else's without it is refused, 403).
 *   GET /audit-logs          ?moduleName (the current app's module names: MaterialRequisition, User …), action (CREATE,
 *                            UPDATE, CANCEL, DELETE), userId, search, startDate / endDate, page, limit (up to 500):
 *                            newest first (the platform's order; ?sort is not read)
 *   GET /audit-logs/modules  the module names in the log (yours without audit_read)
 *   GET /audit-logs/:id      one change, with the fields' values before (previousData) and after (newData)
 * The platform's status changes (transition) and impersonations are UPDATE here, as the current app has four actions.
 */
@CompatController('audit-logs')
export class CompatAuditController {
  constructor(private readonly db: DbService, private readonly views: AuditViewsService) {}

  private read<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));
  }

  @Get()
  @RequirePermission(DELETELOGS_READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    const page = await this.read(who, async (ctx) => {
      const userId = typeof query.userId === 'string' && query.userId && !/^all( users)?$/i.test(query.userId) ? await platformId(ctx.tx, users, query.userId, 'User not found') : undefined;
      assertMayAskFor(who, userId);
      const filters = {
        docType: docTypeOfModule(query.moduleName), action: platformAction(query.action), userId, q: q.search,
        from: dayOf(query.startDate ?? query.fromDate), to: dayOf(query.endDate ?? query.toDate),
      };
      return collectPages({ page: q.page, limit: Math.min(q.limit, 500) }, (p, l) => this.views.list(ctx, auditScope(who), { ...filters, page: String(p), limit: String(l) }));
    });
    return oldOk('Audit logs retrieved successfully', mongoIds({ data: page.data.map((c) => oldAuditRow(c as ChangeView)), pagination: page.pagination }));
  }

  @Get('modules')
  @RequirePermission(DELETELOGS_READ)
  async modules(@Auth() who: Principal) {
    const types = await this.read(who, (ctx) => this.views.docTypes(ctx, auditScope(who)));
    return oldOk('Available modules retrieved successfully', [...new Set(types.map((t) => moduleNameOf(t.docType)))].sort());
  }

  @Get(':id')
  @RequirePermission(DELETELOGS_READ)
  async one(@Auth() who: Principal, @Param('id') id: string) {
    const change = await this.read(who, async (ctx) => this.views.one(ctx, auditScope(who), await platformId(ctx.tx, changeLog, id, NOT_FOUND))
      // One outside the caller's scope is not found either, in the current app's words
      .catch((e: unknown) => { throw e instanceof DomainError && e.httpStatus === 404 ? new CompatError(404, NOT_FOUND) : e; }));
    return oldOk('Audit log retrieved successfully', mongoIds(oldAuditDetail(change as ChangeView)));
  }
}
