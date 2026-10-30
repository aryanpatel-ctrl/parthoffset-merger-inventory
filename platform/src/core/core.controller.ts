import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ok } from '../common/http';
import { Ctx, DbService } from '../db/db.service';
import { Auth, RequirePermission } from '../modules/auth/auth.guard';
import { Principal } from '../modules/auth/auth.service';
import { AuditService } from './audit/audit.service';
import { scopesFor } from './authz/authz';
import { DomainError } from './domain-error';
import { DocumentService } from './documents/documents.service';
import { OrgService } from './org/org.service';
import { SettingsService } from './settings/settings.service';

/** The core's own endpoints: organisation structure, a document's flow and history, settings */
@Controller('admin')
export class CoreController {
  constructor(
    private readonly db: DbService,
    private readonly org: OrgService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('org/structure')
  async structure(@Auth() who: Principal) {
    return ok('Organisation structure', await this.run(who, (ctx) => this.org.structure(ctx)));
  }

  @Post('org/companies')
  @RequirePermission('org_manage')
  async createCompany(@Auth() who: Principal, @Body() body: { code: string; name: string; legalName?: string; gstin?: string; timeZone?: string; fyStartMonth?: number }) {
    return ok('Company created', await this.run(who, (ctx) => this.org.createCompany(ctx, body)));
  }

  @Post('org/plants')
  @RequirePermission('org_manage')
  async createPlant(@Auth() who: Principal, @Body() body: { companyId: string; code: string; name: string; address?: string }) {
    return ok('Plant created', await this.run(who, (ctx) => this.org.createPlant(ctx, body)));
  }

  @Post('org/storage-locations')
  @RequirePermission('org_manage')
  async createStorageLocation(@Auth() who: Principal, @Body() body: { plantId: string; code: string; name: string; kind?: string }) {
    return ok('Storage location created', await this.run(who, (ctx) => this.org.createStorageLocation(ctx, body)));
  }

  /** Where a document came from and what was made from it (document flow) */
  @Get('documents/:id/flow')
  async flow(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => ({ document: await this.docs.get(ctx, id), flow: await this.docs.flow(ctx, id) })));
  }

  /**
   * Who changed what on a document or record, when and why: everyone's changes, so the right audit_read for the whole
   * tenant (the change log is the tenant's). Anyone may otherwise read any record's history by its id, a user's too
   * (roles given, impersonations). Your own changes: GET /admin/audit/documents/:id (deletelogs_read).
   */
  @Get('documents/:id/changes')
  @RequirePermission('audit_read')
  async changes(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    if (scopesFor(who, 'audit_read') !== 'all') throw new DomainError('The change log needs the right audit_read for the whole tenant', 403);
    return ok('Change history', await this.run(who, (ctx) => this.audit.history(ctx, id)));
  }

  @Get('settings/:key')
  async getSetting(@Auth() who: Principal, @Param('key') key: string, @Query('companyId') companyId?: string, @Query('plantId') plantId?: string) {
    return ok('Setting', await this.run(who, (ctx) => this.settings.get(ctx, key, { companyId, plantId })));
  }

  @Put('settings/:key')
  @RequirePermission('settings_manage')
  async setSetting(@Auth() who: Principal, @Param('key') key: string, @Body() body: { value: unknown; companyId?: string; plantId?: string }) {
    await this.run(who, (ctx) => this.settings.set(ctx, key, body.value, { companyId: body.companyId, plantId: body.plantId }));
    return ok('Setting saved', await this.run(who, (ctx) => this.settings.get(ctx, key, { companyId: body.companyId, plantId: body.plantId })));
  }
}
