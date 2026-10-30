import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal, scopesFor } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { AuditViewsService, ChangeQuery } from './audit-views.service';

export const AUDIT_READ = 'audit_read';

/**
 * Who changed what. Everyone sees their own changes; everyone's need audit_read for the whole tenant (the change log
 * is the tenant's, across its companies). Reading never writes.
 */
@Controller('admin/audit')
export class AuditController {
  constructor(
    private readonly db: DbService,
    private readonly views: AuditViewsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The query as this user may ask it: someone else's changes only with audit_read for the whole tenant */
  private scoped(who: Principal, query: ChangeQuery): ChangeQuery {
    if (scopesFor(who, AUDIT_READ) === 'all') return query;
    if (query.userId && query.userId !== who.userId) {
      throw new DomainError(`You may see only your own changes: everyone's need the right ${AUDIT_READ} for the whole tenant`, 403);
    }
    return { ...query, userId: who.userId };
  }

  /** ?docType &docId &userId &action &from &to (YYYY-MM-DD, local days) &q &page &limit */
  @Get('changes')
  async changes(@Auth() who: Principal, @Query() query: ChangeQuery) {
    return ok('Changes', await this.run(who, (ctx) => this.views.list(ctx, this.scoped(who, query || {}))));
  }

  /** One user's changes (the current app's user activity) */
  @Get('users/:id')
  async byUser(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: ChangeQuery) {
    return ok('Changes by the user', await this.run(who, (ctx) => this.views.list(ctx, this.scoped(who, { ...query, userId: id }))));
  }

  /** One document's changes, with who made them (the current app's document history) */
  @Get('documents/:id')
  async byDocument(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: ChangeQuery) {
    return ok('Changes of the document', await this.run(who, (ctx) => this.views.list(ctx, this.scoped(who, { ...query, docId: id }))));
  }

  @Get('doc-types')
  @RequirePermission(AUDIT_READ)
  async docTypes(@Auth() who: Principal) {
    if (scopesFor(who, AUDIT_READ) !== 'all') throw new DomainError(`The change log needs the right ${AUDIT_READ} for the whole tenant`, 403);
    return ok('Document types', await this.run(who, (ctx) => this.views.docTypes(ctx)));
  }

  /** ?from &to: counts by action, document type and user */
  @Get('statistics')
  @RequirePermission(AUDIT_READ)
  async statistics(@Auth() who: Principal, @Query() query: { from?: string; to?: string }) {
    if (scopesFor(who, AUDIT_READ) !== 'all') throw new DomainError(`The change log needs the right ${AUDIT_READ} for the whole tenant`, 403);
    return ok('Change statistics', await this.run(who, (ctx) => this.views.statistics(ctx, query || {})));
  }
}
