import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { AuditViewsService, ChangeQuery } from './audit-views.service';
import { AUDIT_READ, AuditScope, auditScope, DELETELOGS_READ, EVERYONES, WHOLE_LOG } from './domain/audit-views';

/**
 * Who changed what (the current app's Audit Logs screen, /admin/audit-logs), read only. Every route needs
 * deletelogs_read, that screen's right: with it you read your own changes; everyone's need audit_read for the whole
 * tenant as well (never a role's name), except on one document or record: its readers see everyone's changes on it
 * (owner decisions 2026-10-31, as its history, GET /admin/documents/:id/changes: a document's, a master's, a batch's
 * …). The counts are the whole log's: audit_read for the whole tenant.
 */
@Controller('admin/audit')
export class AuditController {
  constructor(
    private readonly db: DbService,
    private readonly views: AuditViewsService,
    private readonly docs: DocumentService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** Asking for someone else's changes by name is refused (not silently answered with your own) */
  private assertMayAskFor(who: Principal, userId?: string, scope: AuditScope = auditScope(who)) {
    if (typeof userId === 'string' && userId && userId.toLowerCase() !== who.userId && scope === 'own') throw new DomainError(EVERYONES, 403);
  }

  /** ?docType &docId &userId &action &from &to (YYYY-MM-DD, local days) &q &page &limit */
  @Get('changes')
  @RequirePermission(DELETELOGS_READ)
  async changes(@Auth() who: Principal, @Query() query: ChangeQuery) {
    this.assertMayAskFor(who, query?.userId);
    return ok('Changes', await this.run(who, (ctx) => this.views.list(ctx, auditScope(who), query || {})));
  }

  /** One change (the current app's audit-log detail) */
  @Get('changes/:id')
  @RequirePermission(DELETELOGS_READ)
  async change(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Change', await this.run(who, (ctx) => this.views.one(ctx, auditScope(who), id)));
  }

  /** One user's changes (the current app's user activity) */
  @Get('users/:id')
  @RequirePermission(DELETELOGS_READ)
  async byUser(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: ChangeQuery) {
    this.assertMayAskFor(who, id);
    return ok('Changes by the user', await this.run(who, (ctx) => this.views.list(ctx, auditScope(who), { ...query, userId: id })));
  }

  /**
   * One document's or record's changes, with who made them (the current app's document history). A business
   * document's readers (its type's read rights for its company and plant) see everyone's changes on it, and so do a
   * master's readers on the master (its read right: client_read for a client …) and a registered record's on it (a
   * batch's or reorder level's stock_read, a shipping label's shippingLabel_read, for its company or plant; owner
   * decisions 2026-10-31); anyone else their own, unless they hold audit_read for the whole tenant
   */
  @Get('documents/:id')
  @RequirePermission(DELETELOGS_READ)
  async byDocument(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: ChangeQuery) {
    return ok('Changes of the document', await this.run(who, async (ctx) => {
      const scope: AuditScope = auditScope(who) === 'all' || await this.docs.readsHistory(ctx, who, id) ? 'all' : 'own';
      this.assertMayAskFor(who, query?.userId, scope);
      return this.views.list(ctx, scope, { ...query, docId: id });
    }));
  }

  /** The document types in the log, for the filter (the current app's module list): those of your changes without audit_read */
  @Get('doc-types')
  @RequirePermission(DELETELOGS_READ)
  async docTypes(@Auth() who: Principal) {
    return ok('Document types', await this.run(who, (ctx) => this.views.docTypes(ctx, auditScope(who))));
  }

  /** ?from &to: counts by action, document type and user */
  @Get('statistics')
  @RequirePermission(AUDIT_READ)
  async statistics(@Auth() who: Principal, @Query() query: { from?: string; to?: string }) {
    if (auditScope(who) !== 'all') throw new DomainError(WHOLE_LOG, 403);
    return ok('Change statistics', await this.run(who, (ctx) => this.views.statistics(ctx, query || {})));
  }
}
