import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ok } from '../common/http';
import { Ctx, DbService } from '../db/db.service';
import { Auth, RequirePermission, RightInService, SignedIn } from '../modules/auth/auth.guard';
import { Principal } from '../modules/auth/auth.service';
import { AuditService } from './audit/audit.service';
import { DocumentService } from './documents/documents.service';
import { OrgService } from './org/org.service';
import { SettingsService } from './settings/settings.service';

/**
 * The core's own endpoints: organisation structure, a document's flow and history, settings. Rights: the structure for
 * anyone signed in (the current app's location dropdown, every form picks a plant from it); a document's flow and
 * history for its readers (its type's read rights, DocumentType.readRights), every record's history with audit_read
 * for the whole tenant; settings read with settings_read (the current app's GET /inventory/settings/:key,
 * inventorySettings_read) and changed with settings_manage.
 */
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
  @SignedIn()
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

  /**
   * Where a document came from and what was made from it (document flow), for its readers: its type's read rights for
   * its company and plant (as the current app's MR connections, read with the MR's read rights)
   */
  @Get('documents/:id/flow')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights)")
  async flow(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Document flow', await this.run(who, async (ctx) => {
      const document = await this.docs.get(ctx, id);
      await this.docs.assertRead(ctx, who, document, `see the document flow of ${document.label}`);
      return { document, flow: await this.docs.flow(ctx, id) };
    }));
  }

  /**
   * Who changed what on a document or record, when and why (SAP: the change documents, from the document's display).
   * A business document's readers read its history (its type's read rights for its company and plant, owner decision
   * 2026-10-30: a reader of an MR sees the MR's history, not one of another plant); audit_read for the whole tenant
   * reads every record's, a user's or a master's too (they have no readers of their own here). Your own changes in
   * Audit Logs: GET /admin/audit/documents/:id (deletelogs_read).
   */
  @Get('documents/:id/changes')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), or audit_read for the whole tenant")
  async changes(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Change history', await this.run(who, async (ctx) => {
      await this.docs.assertHistoryRead(ctx, who, id, 'see the change history of');
      return this.audit.history(ctx, id);
    }));
  }

  @Get('settings/:key')
  @RequirePermission('settings_read')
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
